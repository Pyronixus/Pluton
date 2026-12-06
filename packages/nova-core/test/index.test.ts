import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { NovaIndex, relatedNotes } from '../src/index';

const FIX = path.join(__dirname, 'fixtures');

function loadVault(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const abs = path.join(d, e);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (/\.md$/i.test(e)) out.set(path.relative(dir, abs).split(path.sep).join('/'), readFileSync(abs, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

function build(files: Record<string, string> | Map<string, string>, opts = {}): NovaIndex {
  const idx = new NovaIndex(opts);
  for (const [p, c] of files instanceof Map ? files : Object.entries(files)) idx.upsert(p, c);
  return idx;
}

describe('parity with the legacy index (sample vault baseline)', () => {
  const baseline = JSON.parse(readFileSync(path.join(FIX, 'legacy-baseline.json'), 'utf8'));
  const idx = build(loadVault(path.join(FIX, 'sample-vault')));

  it('graph nodes and edges are identical', () => {
    const g = idx.graph();
    const norm = (n: any) => ({ ...n, tags: [...n.tags].sort() });
    expect(g.nodes.map(norm).sort((a, b) => a.id.localeCompare(b.id))).toEqual(baseline.graph.nodes.map(norm));
    expect(g.edges.sort((a, b) => (a.source + a.target).localeCompare(b.source + b.target))).toEqual(baseline.graph.edges);
  });
  it('tag counts are identical', () => {
    const key = (t: any) => `${t.tag}:${t.count}`;
    expect(idx.tags().map(key).sort()).toEqual(baseline.tags.map(key).sort());
  });
  it('backlinks are identical', () => {
    for (const [p, expected] of Object.entries(baseline.backlinks)) expect(idx.backlinks(p)).toEqual(expected);
  });
  it('search results contain the same notes', () => {
    for (const [q, expected] of Object.entries(baseline.search) as [string, { path: string }[]][]) {
      expect(idx.search(q).map((h) => h.path).sort()).toEqual(expected.map((h) => h.path).sort());
    }
  });
  it('property list is identical', () => {
    expect(idx.properties()).toEqual(baseline.props);
  });
});

describe('link resolution', () => {
  const idx = build({
    'A/Note.md': '',
    'B/Deep/Note.md': '',
    'Top.md': '---\naliases: [Nickname, "Other Name"]\n---\n',
    'Folder/Sub/Target.md': '',
    'Other/Sub/Target.md': '',
  });
  it('prefers full path, then shortest path for ambiguous names (deterministic)', () => {
    expect(idx.resolve('B/Deep/Note')).toBe('B/Deep/Note.md');
    expect(idx.resolve('Note')).toBe('A/Note.md');
    expect(idx.resolve('Note.md')).toBe('A/Note.md');
  });
  it('resolves partial paths by suffix and is case-insensitive', () => {
    expect(idx.resolve('Sub/Target')).toBe('Folder/Sub/Target.md');
    expect(idx.resolve('deep/NOTE')).toBe('B/Deep/Note.md');
  });
  it('resolves aliases after names', () => {
    expect(idx.resolve('nickname')).toBe('Top.md');
    expect(idx.resolve('Other Name')).toBe('Top.md');
  });
  it('a real note name wins over an alias with the same text', () => {
    const i = build({ 'X.md': '---\naliases: [Y]\n---\n', 'Y.md': '' });
    expect(i.resolve('Y')).toBe('Y.md');
  });
  it('returns undefined for unknown or empty targets', () => {
    expect(idx.resolve('Nope')).toBeUndefined();
    expect(idx.resolve('')).toBeUndefined();
  });
  it('re-resolves after removal and re-add', () => {
    const i = build({ 'A/Note.md': '', 'B/Note.md': '' });
    expect(i.resolve('Note')).toBe('A/Note.md');
    i.remove('A/Note.md');
    expect(i.resolve('Note')).toBe('B/Note.md');
    i.upsert('Note.md', '');
    expect(i.resolve('Note')).toBe('Note.md');
  });
});

describe('backlinks, graph and health', () => {
  const idx = build({
    'a.md': '[[b]] [[missing]] ![[pic.png]] [[Alias One]]',
    'b.md': 'links back [[a]]',
    'c.md': 'alone',
    'd.md': '---\naliases: [Alias One]\n---\n',
  });
  it('backlinks go through aliases', () => {
    expect(idx.backlinks('d.md')).toEqual(['a.md']);
    expect(idx.backlinks('a.md')).toEqual(['b.md']);
  });
  it('graph has unresolved and attachment nodes', () => {
    const g = idx.graph();
    expect(g.nodes.find((n) => n.id === 'unresolved:missing')?.kind).toBe('unresolved');
    expect(g.nodes.find((n) => n.id === 'attachment:pic.png')?.kind).toBe('attachment');
    expect(g.edges).toContainEqual({ source: 'a.md', target: 'd.md' });
  });
  it('orphans and brokenLinks', () => {
    expect(idx.orphans()).toEqual(['c.md']);
    expect(idx.brokenLinks()).toEqual([{ path: 'a.md', target: 'missing' }]);
  });
  it('updates incrementally on upsert/remove', () => {
    const i = build({ 'a.md': '[[b]]', 'b.md': '' });
    expect(i.backlinks('b.md')).toEqual(['a.md']);
    i.upsert('a.md', 'no link');
    expect(i.backlinks('b.md')).toEqual([]);
    i.upsert('c.md', '[[b]]');
    expect(i.backlinks('b.md')).toEqual(['c.md']);
    i.remove('c.md');
    expect(i.backlinks('b.md')).toEqual([]);
  });
  it('ignores non-markdown paths', () => {
    const i = new NovaIndex();
    expect(i.upsert('x.png', 'bin')).toBeNull();
    expect(i.size).toBe(0);
  });
  it('removes a whole folder by prefix without touching siblings', () => {
    const i = build({ 'f/a.md': '', 'f/b.md': '', 'fx.md': '' });
    i.remove('f', { prefix: true });
    expect(i.paths()).toEqual(['fx.md']);
  });
});

describe('typed relations', () => {
  const files = {
    'Project.md': '# P',
    'Task1.md': '---\nparent: "[[Project]]"\ndepends-on: ["[[Task2]]"]\nrelated: "[[Idea]]"\n---\n',
    'Task2.md': '---\nparent: "[[Project]]"\n---\n',
    'Idea.md': '',
    'Bad.md': '---\nparent: "[[Ghost]]"\nrelated: "[[Bad]]"\n---\n',
  };
  const idx = build(files);
  it('outgoing relations are explicit and resolved', () => {
    const { outgoing } = idx.relationsOf('Task1.md');
    expect(outgoing.map((r) => [r.type, r.to, r.explicit])).toEqual([
      ['depends-on', 'Task2.md', true],
      ['parent', 'Project.md', true],
      ['related', 'Idea.md', true],
    ]);
  });
  it('incoming relations use the inverse type', () => {
    const { incoming } = idx.relationsOf('Project.md');
    expect(incoming.map((r) => [r.type, r.from, r.viaType, r.explicit])).toEqual([
      ['child', 'Task1.md', 'parent', false],
      ['child', 'Task2.md', 'parent', false],
    ]);
    expect(idx.relationsOf('Task2.md').incoming[0]).toMatchObject({ type: 'required-by', from: 'Task1.md' });
    expect(idx.relationsOf('Idea.md').incoming[0]).toMatchObject({ type: 'related', from: 'Task1.md' }); // symmetric
  });
  it('relations also count as links (backlinks, graph)', () => {
    expect(idx.backlinks('Project.md')).toEqual(['Bad.md'].filter(() => false).concat(['Task1.md', 'Task2.md']));
    expect(idx.graph().edges).toContainEqual({ source: 'Task1.md', target: 'Project.md' });
  });
  it('validates: unresolved and self relations are reported', () => {
    const codes = idx.diagnostics('Bad.md').map((d) => `${d.code}:${d.target}`).sort();
    expect(codes).toEqual(['self-relation:Bad', 'unresolved-relation:Ghost']);
  });
  it('honours custom relation types and inverses', () => {
    const i = build({ 'Mentor.md': '---\nmentors: "[[Student]]"\n---\n', 'Student.md': '' }, {
      relationTypes: [{ name: 'mentors', inverse: 'mentored-by' }],
    });
    expect(i.relationsOf('Student.md').incoming[0]).toMatchObject({ type: 'mentored-by', viaType: 'mentors' });
  });
  it('allRelations lists every explicit relation', () => {
    expect(idx.allRelations().length).toBe(6);
  });
});

describe('search', () => {
  const idx = build({
    'Notes/Ideas.md': '---\ntags: [idea]\naliases: [Brainstorm]\nstatus: sparkling\n---\n# Ideas\nbuild a knowledge graph',
    'Zettel.md': 'about zettelkasten #zk',
    'Café.md': 'Un café à Paris #économie',
  });
  it('finds by body, title, tag, heading, alias and path fields', () => {
    expect(idx.search('knowledge').map((h) => h.path)).toEqual(['Notes/Ideas.md']);
    expect(idx.search('title:ideas')[0].path).toBe('Notes/Ideas.md');
    expect(idx.search('tag:idea')[0].path).toBe('Notes/Ideas.md');
    expect(idx.search('heading:ideas')[0].path).toBe('Notes/Ideas.md');
    expect(idx.search('alias:brainstorm')[0].path).toBe('Notes/Ideas.md');
    expect(idx.search('path:notes')[0].path).toBe('Notes/Ideas.md');
  });
  it('finds Unicode tags', () => {
    expect(idx.search('tag:économie')[0].path).toBe('Café.md');
  });
  it('honours the indexFrontmatter option', () => {
    expect(idx.search('sparkling').map((h) => h.path)).toEqual(['Notes/Ideas.md']);
    const off = build({ 'a.md': '---\nstatus: sparkling\n---\nx' }, { indexFrontmatter: false });
    expect(off.search('sparkling')).toEqual([]);
  });
  it('honours prefix and fuzzy options at runtime', () => {
    idx.configure({ prefix: false, fuzzy: 0 });
    expect(idx.search('knowl')).toEqual([]);
    idx.configure({ prefix: true });
    expect(idx.search('knowl').length).toBe(1);
    idx.configure({ fuzzy: 0.2 });
  });
  it('limit works and empty query returns nothing', () => {
    expect(idx.search('a', 1).length).toBeLessThanOrEqual(1);
    expect(idx.search('   ')).toEqual([]);
  });
  it('matchesFor uses supplied body, or stored source when kept', () => {
    expect(idx.matchesFor('x.md', ['graph'], {}, 'the graph is a graph').count).toBe(2);
    const kept = build({ 'a.md': '---\nx: graph\n---\nbody graph' }, { keepSources: true });
    expect(kept.matchesFor('a.md', ['graph']).count).toBe(1); // frontmatter excluded
    expect(idx.matchesFor('Zettel.md', ['zettel']).count).toBe(0); // no source kept, no body given
  });
  it('mentions needs kept sources', () => {
    const kept = build({ 'a.md': 'talks about Zettelkasten', 'Zettelkasten.md': '' }, { keepSources: true });
    expect(kept.mentions('Zettelkasten', 'Zettelkasten.md')).toEqual(['a.md']);
    expect(idx.mentions('Zettel', 'x')).toEqual([]);
  });
});

describe('move (keepSources)', () => {
  it('re-keys a note and a folder, keeping frontmatter-derived data', () => {
    const i = build({ 'old/a.md': '---\ntags: [t]\naliases: [Al]\n---\n[[b]]', 'b.md': '' }, { keepSources: true });
    i.move('old', 'new');
    expect(i.paths()).toEqual(['b.md', 'new/a.md']);
    expect(i.get('new/a.md')!.tags).toEqual(['t']);
    expect(i.resolve('Al')).toBe('new/a.md');
    expect(i.backlinks('b.md')).toEqual(['new/a.md']);
    expect(i.search('tag:t')[0].path).toBe('new/a.md');
  });
});

describe('snapshot', () => {
  const files = loadVault(path.join(FIX, 'sample-vault'));
  it('round-trips without losing search, links or aliases', () => {
    const a = build({ ...Object.fromEntries(files), 'Al.md': '---\naliases: [Zed]\n---\n', 'L.md': '[[Zed]]' });
    const snap = JSON.parse(JSON.stringify(a.toSnapshot()));
    const b = new NovaIndex();
    expect(b.restore(snap)).toBe(true);
    expect(b.size).toBe(a.size);
    expect(b.search('graph').map((h) => h.path)).toEqual(a.search('graph').map((h) => h.path));
    expect(b.backlinks('Al.md')).toEqual(['L.md']);
    expect(b.graph()).toEqual(a.graph());
  });
  it('rejects a wrong schema version or garbage, leaving a usable empty/untouched index', () => {
    const b = build({ 'keep.md': 'x' });
    expect(b.restore({ schemaVersion: 999, records: [], mini: {} })).toBe(false);
    expect(b.size).toBe(1);
    expect(b.restore('garbage')).toBe(false);
  });
  it('keeps mtimes for host reconciliation', () => {
    const a = new NovaIndex();
    a.upsert('a.md', 'x', 123);
    const b = new NovaIndex();
    b.restore(JSON.parse(JSON.stringify(a.toSnapshot())));
    expect(b.mtimes().get('a.md')).toBe(123);
  });
});

describe('relatedNotes (deterministic)', () => {
  const idx = build({
    'Me.md': '---\ntags: [x, y]\nparent: "[[Hub]]"\n---\n[[Friend]]',
    'Hub.md': '',
    'Sibling.md': '---\nparent: "[[Hub]]"\n---\n',
    'Friend.md': '[[Fof]]',
    'Fof.md': '',
    'Tagged.md': '#x #y',
    'Unrelated.md': 'nothing',
  });
  it('ranks by signals, explains reasons, excludes direct links and self', () => {
    const r = relatedNotes(idx, 'Me.md');
    const byPath = Object.fromEntries(r.map((s) => [s.path, s]));
    expect(byPath['Tagged.md'].reasons[0]).toEqual({ code: 'shared-tags', tags: ['x', 'y'] });
    expect(byPath['Fof.md'].reasons[0]).toMatchObject({ code: 'two-hops', via: ['Friend.md'] });
    expect(byPath['Sibling.md'].reasons.map((x) => x.code).sort()).toEqual(['shares-relation', 'two-hops']); // same parent Hub
    expect(byPath['Sibling.md'].score).toBeGreaterThan(byPath['Fof.md'].score);
    expect(r.map((s) => s.path)).not.toContain('Me.md');
    expect(r.map((s) => s.path)).not.toContain('Friend.md');
    expect(r.map((s) => s.path)).not.toContain('Unrelated.md');
  });
  it('is stable across calls', () => {
    expect(relatedNotes(idx, 'Me.md')).toEqual(relatedNotes(idx, 'Me.md'));
  });
  it('unknown note → empty', () => {
    expect(relatedNotes(idx, 'Nope.md')).toEqual([]);
  });
});

describe('typed graph edges', () => {
  const idx = build({
    'Project.md': '',
    'Task.md': '---\nparent: "[[Project]]"\nrelated: ["[[Idea]]"]\ndepends-on: "[[Ghost]]"\n---\nsee [[Project]] and [[Idea]] and [[Plain]]',
    'Idea.md': '',
    'Plain.md': '![[pic.png]]',
  });
  it('default graph is unchanged: untyped edges only', () => {
    const g = idx.graph();
    expect(g.edges.every((e) => e.type === undefined)).toBe(true);
    expect(g.edges).toContainEqual({ source: 'Task.md', target: 'Project.md' });
  });
  it('with relations, a typed edge replaces the plain link it duplicates (each connection once)', () => {
    const g = idx.graph({ relations: true });
    const fromTask = g.edges.filter((e) => e.source === 'Task.md');
    expect(fromTask).toContainEqual({ source: 'Task.md', target: 'Project.md', type: 'parent' });
    expect(fromTask).not.toContainEqual({ source: 'Task.md', target: 'Project.md' });
    expect(fromTask).toContainEqual({ source: 'Task.md', target: 'Idea.md', type: 'related' });
    expect(fromTask).toContainEqual({ source: 'Task.md', target: 'Plain.md' }); // plain link stays plain
  });
  it('typed relations to missing notes point at an unresolved node, with their type', () => {
    const g = idx.graph({ relations: true });
    expect(g.edges).toContainEqual({ source: 'Task.md', target: 'unresolved:ghost', type: 'depends-on' });
    expect(g.nodes.find((n) => n.id === 'unresolved:ghost')?.kind).toBe('unresolved');
  });
  it('several relation types between the same two notes are all kept', () => {
    const i = build({ 'A.md': '---\nparent: "[[B]]"\nrelated: "[[B]]"\n---\n', 'B.md': '' });
    expect(i.graph({ relations: true }).edges.filter((e) => e.source === 'A.md').map((e) => e.type).sort()).toEqual(['parent', 'related']);
  });
  it('node set is identical with and without relations', () => {
    expect(idx.graph({ relations: true }).nodes.map((n) => n.id).sort()).toEqual(idx.graph().nodes.map((n) => n.id).sort());
  });
});

describe('localGraph', () => {
  const idx = build({
    'Center.md': '---\nparent: "[[Up]]"\n---\n[[Near1]] [[Near2]] ![[pic.png]]',
    'Up.md': '[[Far]]',
    'Near1.md': '[[Deep]]',
    'Near2.md': '',
    'Far.md': '',
    'Deep.md': '[[Deeper]]',
    'Deeper.md': '',
    'Stranger.md': '',
  });
  const ids = (g: ReturnType<NovaIndex['localGraph']>) => g.nodes.map((n) => n.id);
  it('depth 1 = direct neighbours in both directions, centre at depth 0, attachments excluded', () => {
    const g = idx.localGraph('Center.md');
    expect(ids(g)).toEqual(['Center.md', 'Near1.md', 'Near2.md', 'Up.md']);
    expect(g.nodes.find((n) => n.id === 'Center.md')!.depth).toBe(0);
    expect(g.nodes.every((n) => n.id === 'Center.md' || n.depth === 1)).toBe(true);
    expect(ids(g)).not.toContain('attachment:pic.png');
    expect(g.edges).toContainEqual({ source: 'Center.md', target: 'Up.md', type: 'parent' });
  });
  it('depth 2 and 3 grow the neighbourhood with the right hop distances', () => {
    const d2 = idx.localGraph('Center.md', { depth: 2 });
    expect(ids(d2)).toEqual(['Center.md', 'Near1.md', 'Near2.md', 'Up.md', 'Deep.md', 'Far.md']);
    expect(d2.nodes.find((n) => n.id === 'Far.md')!.depth).toBe(2);
    expect(ids(idx.localGraph('Center.md', { depth: 3 }))).toContain('Deeper.md');
    expect(ids(idx.localGraph('Center.md', { depth: 99 }))).toEqual(ids(idx.localGraph('Center.md', { depth: 3 }))); // clamped
  });
  it('follows incoming connections too (backlinks)', () => {
    expect(ids(idx.localGraph('Far.md'))).toEqual(['Far.md', 'Up.md']);
  });
  it('hiding a relation type removes its edges and stops traversal through it', () => {
    const g = idx.localGraph('Center.md', { depth: 2, hideTypes: ['parent'] });
    expect(ids(g)).not.toContain('Up.md');
    expect(ids(g)).not.toContain('Far.md');
    expect(g.edges.some((e) => e.type === 'parent')).toBe(false);
  });
  it('plain links can be switched off, keeping only typed relations', () => {
    const g = idx.localGraph('Center.md', { links: false });
    expect(ids(g)).toEqual(['Center.md', 'Up.md']);
    expect(g.edges.every((e) => e.type !== undefined)).toBe(true);
  });
  it('is empty for unknown notes; isolated notes give just themselves', () => {
    expect(idx.localGraph('Nope.md').nodes).toEqual([]);
    expect(ids(idx.localGraph('Stranger.md', { depth: 3 }))).toEqual(['Stranger.md']);
  });
  it('caps the neighbourhood and says so', () => {
    const files: Record<string, string> = { 'Hub.md': Array.from({ length: 30 }, (_, i) => `[[N${i}]]`).join(' ') };
    for (let i = 0; i < 30; i++) files[`N${i}.md`] = '';
    const g = build(files).localGraph('Hub.md', { maxNodes: 10 });
    expect(g.nodes).toHaveLength(10);
    expect(g.truncated).toBe(true);
    expect(g.edges.every((e) => ids(g).includes(e.source) && ids(g).includes(e.target))).toBe(true);
  });
  it('is deterministic', () => {
    expect(idx.localGraph('Center.md', { depth: 3 })).toEqual(idx.localGraph('Center.md', { depth: 3 }));
  });
});
