import { describe, expect, it } from 'vitest';
import { NovaIndex, matchProp, parseQuery, queryTerms } from '../src/index';

function build(files: Record<string, string>, opts = {}) {
  const idx = new NovaIndex(opts);
  for (const [p, c] of Object.entries(files)) idx.upsert(p, c);
  return idx;
}
const paths = (idx: NovaIndex, q: string) => idx.search(q).map((h) => h.path).sort();

describe('parseQuery', () => {
  it('parses words, phrases, negation, fields, #tags, OR', () => {
    const q = parseQuery('alpha "exact phrase" -beta tag:x #y path:"my dir" OR gamma');
    expect(q.alternatives).toHaveLength(2);
    expect(q.alternatives[0]).toEqual([
      { kind: 'text', text: 'alpha', neg: false, phrase: false },
      { kind: 'text', text: 'exact phrase', neg: false, phrase: true },
      { kind: 'text', text: 'beta', neg: true, phrase: false },
      { kind: 'text', text: 'x', neg: false, phrase: false, field: 'tags' },
      { kind: 'text', text: 'y', neg: false, phrase: false, field: 'tags' },
      { kind: 'text', text: 'my dir', neg: false, phrase: true, field: 'path' },
    ]);
    expect(q.alternatives[1]).toEqual([{ kind: 'text', text: 'gamma', neg: false, phrase: false }]);
  });
  it('parses property clauses and operators', () => {
    const c = parseQuery('[status:draft] [due<=2026-01-31] [n>5] [x] [t~foo bar] -[done:true] [a!=b]').alternatives[0];
    expect(c.map((x) => x.kind === 'prop' && [x.key, x.op, x.value, x.neg])).toEqual([
      ['status', 'eq', 'draft', false],
      ['due', 'lte', '2026-01-31', false],
      ['n', 'gt', '5', false],
      ['x', 'exists', '', false],
      ['t', 'contains', 'foo bar', false],
      ['done', 'eq', 'true', true],
      ['a', 'ne', 'b', false],
    ]);
  });
  it('is tolerant: empty, unterminated quote/bracket, lone dash, lone OR', () => {
    expect(parseQuery('').alternatives).toEqual([]);
    expect(parseQuery('   ').alternatives).toEqual([]);
    expect(parseQuery('"open phrase').alternatives[0][0]).toMatchObject({ phrase: true, text: 'open phrase' });
    expect(parseQuery('[key:val').alternatives[0][0]).toMatchObject({ kind: 'prop', key: 'key', value: 'val' });
    expect(parseQuery('- a').alternatives[0].map((c: any) => c.text)).toEqual(['-', 'a']);
    expect(parseQuery('OR a OR').alternatives).toHaveLength(1);
  });
  it('queryTerms keeps only positive free text', () => {
    expect(queryTerms('alpha -beta "two words" tag:xy [p:v] OR gamma q')).toEqual(['alpha', 'two words', 'xy', 'gamma']);
  });
});

describe('search v2', () => {
  const idx = build({
    'a.md': '---\nstatus: draft\npriority: 3\ndue: 2026-02-01\ndone: false\ntags: [work]\n---\nknowledge graph for the team',
    'b.md': '---\nstatus: done\npriority: 10\ndue: 2025-12-31\ndone: true\ntags: [work, urgent]\n---\nknowledge about cooking',
    'c.md': 'graph theory and the knowledge graph',
    'd.md': '# Heading Alpha\nplain note about cats',
    'Notes/e.md': 'in a folder: cats',
  });
  it('AND is implicit between words', () => {
    expect(paths(idx, 'knowledge graph')).toEqual(['a.md', 'c.md']);
    expect(paths(idx, 'knowledge')).toEqual(['a.md', 'b.md', 'c.md']);
  });
  it('OR unions alternatives', () => {
    expect(paths(idx, 'cooking OR cats')).toEqual(['Notes/e.md', 'b.md', 'd.md']);
  });
  it('exclusion removes notes', () => {
    expect(paths(idx, 'knowledge -graph')).toEqual(['b.md']);
    expect(paths(idx, 'knowledge -tag:urgent')).toEqual(['a.md', 'c.md']);
  });
  it('exact phrases are checked in the body when sources are available', () => {
    const kept = build({ 'x.md': 'the quick brown fox', 'y.md': 'brown quick the fox' }, { keepSources: true });
    expect(paths(kept, '"quick brown"')).toEqual(['x.md']);
    expect(paths(kept, 'fox -"quick brown"')).toEqual(['y.md']);
  });
  it('phrases without bodies degrade to all-words (never lose true matches)', () => {
    const nobody = build({ 'x.md': 'the quick brown fox', 'y.md': 'brown quick the fox' });
    expect(paths(nobody, '"quick brown"')).toEqual(['x.md', 'y.md']);
  });
  it('searchAsync verifies phrases by loading bodies on demand', async () => {
    const files: Record<string, string> = { 'x.md': 'the quick brown fox', 'y.md': 'brown quick the fox' };
    const nobody = build(files);
    const hits = await nobody.searchAsync('"quick brown"', { readBody: async (p) => files[p] });
    expect(hits.map((h) => h.path)).toEqual(['x.md']);
    const neg = await nobody.searchAsync('fox -"quick brown"', { readBody: async (p) => files[p] });
    expect(neg.map((h) => h.path)).toEqual(['y.md']);
  });
  it('phrases match titles/headings without needing the body', () => {
    expect(paths(idx, '"heading alpha"')).toEqual(['d.md']);
  });
  it('field operators combine with free text', () => {
    expect(paths(idx, 'tag:work knowledge')).toEqual(['a.md', 'b.md']);
    expect(paths(idx, '#urgent')).toEqual(['b.md']);
    expect(paths(idx, 'path:notes cats')).toEqual(['Notes/e.md']);
  });
  it('property filters: equality, contains, numeric and date comparison, existence, negation', () => {
    expect(paths(idx, '[status:draft]')).toEqual(['a.md']);
    expect(paths(idx, '[status~ra]')).toEqual(['a.md']);
    expect(paths(idx, '[priority>5]')).toEqual(['b.md']);
    expect(paths(idx, '[priority>=3]')).toEqual(['a.md', 'b.md']);
    expect(paths(idx, '[due<2026-01-01]')).toEqual(['b.md']);
    expect(paths(idx, '[done:true]')).toEqual(['b.md']);
    expect(paths(idx, '-[done:true] [status]')).toEqual(['a.md']);
    expect(paths(idx, '[status!=draft]')).toEqual(['b.md']);
    expect(paths(idx, '[nothing]')).toEqual([]);
  });
  it('property filters compose with text, tags and OR', () => {
    expect(paths(idx, 'knowledge [status:done]')).toEqual(['b.md']);
    expect(paths(idx, '[status:draft] OR [status:done]')).toEqual(['a.md', 'b.md']);
    expect(paths(idx, 'tag:work [priority<5]')).toEqual(['a.md']);
  });
  it('exclusion-only and empty queries behave', () => {
    expect(paths(idx, '-knowledge')).toEqual(['Notes/e.md', 'd.md']);
    expect(idx.search('')).toEqual([]);
  });
  it('property keys are case-insensitive; numbers compare numerically not lexically', () => {
    expect(paths(idx, '[PRIORITY>9]')).toEqual(['b.md']); // "10" > "9" numerically
  });
  it('matchProp handles list values', () => {
    expect(matchProp({ tags: ['a', 'B'] }, { kind: 'prop', key: 'tags', op: 'eq', value: 'b', neg: false })).toBe(true);
  });
  it('props survive snapshot round-trips', () => {
    const b = new NovaIndex();
    expect(b.restore(JSON.parse(JSON.stringify(idx.toSnapshot())))).toBe(true);
    expect(paths(b, '[priority>5]')).toEqual(['b.md']);
  });
  it('does not store nested objects or oversized values', () => {
    const i = build({ 'n.md': `---\nobj:\n  a: 1\nlong: ${'x'.repeat(900)}\nok: fine\n---\n` });
    const props = i.get('n.md')!.props;
    expect(props.obj).toBeUndefined();
    expect((props.long as string).length).toBe(500);
    expect(props.ok).toBe('fine');
  });
});

describe('table view', () => {
  const idx = build({
    'a.md': '---\nstatus: draft\npriority: 3\ntags: [work]\n---\nx',
    'b.md': '---\nstatus: done\npriority: 10\n---\nx',
    'c.md': '---\nstatus: draft\n---\nx',
    'd.md': 'no props',
  });
  it('lists every note with default columns', () => {
    const t = idx.table();
    expect(t.total).toBe(4);
    expect(t.columns).toEqual(['title', 'tags', 'mtime']);
  });
  it('filters with a NOVA query and picks property columns', () => {
    const t = idx.table({ query: '[status:draft]', columns: ['title', 'priority', 'status'] });
    expect(t.rows.map((r) => r.path)).toEqual(['a.md', 'c.md']);
    expect(t.rows[0].values).toEqual({ title: 'a', priority: 3, status: 'draft' });
    expect(t.rows[1].values.priority).toBeUndefined();
  });
  it('sorts numerically, descending, with empty values always last', () => {
    expect(idx.table({ columns: ['priority'], sort: { key: 'priority', dir: 'desc' } }).rows.map((r) => r.path)).toEqual(['b.md', 'a.md', 'c.md', 'd.md']);
    expect(idx.table({ columns: ['priority'], sort: { key: 'priority', dir: 'asc' } }).rows.map((r) => r.path)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
  });
  it('sorts text and can sort by a column that is not displayed', () => {
    expect(idx.table({ columns: ['title'], sort: { key: 'status', dir: 'asc' } }).rows.map((r) => r.path)).toEqual(['b.md', 'a.md', 'c.md', 'd.md']); // done < draft; no status last
  });
  it('limit keeps total', () => {
    const t = idx.table({ limit: 2 });
    expect(t.rows).toHaveLength(2);
    expect(t.total).toBe(4);
  });
  it('supports built-in columns', () => {
    const i = new NovaIndex();
    i.upsert('f/n.md', '#t1', 42);
    expect(i.table({ columns: ['path', 'tags', 'mtime'] }).rows[0].values).toEqual({ path: 'f/n.md', tags: ['t1'], mtime: 42 });
  });
});
