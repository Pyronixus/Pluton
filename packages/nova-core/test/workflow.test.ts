import { describe, expect, it } from 'vitest';
import { NovaIndex, TRIGGERS, globRe, matchesTrigger, planHasWrites, planWorkflow, validateWorkflow, workflowCatalog, type PlanEnv, type Workflow } from '../src/index';

const NOW = new Date('2026-12-01T10:00:00Z');
const base = (o: Record<string, unknown> = {}) => ({ schema: 1, id: 'wf', name: 'WF', enabled: true, revision: 1, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'add-tag', tag: 'x' }], ...o });
const wf = (o: Record<string, unknown> = {}) => {
  const r = validateWorkflow(base(o));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.workflow;
};
const errs = (o: unknown) => {
  const r = validateWorkflow(o);
  return r.ok ? [] : r.errors.map((e) => `${e.path}: ${e.message}`);
};

function env(files: Record<string, string>, mt: Record<string, number> = {}): PlanEnv {
  const index = new NovaIndex();
  for (const [p, c] of Object.entries(files)) index.upsert(p, c, mt[p] ?? NOW.getTime());
  return { index, now: NOW, read: async (p) => files[p], exists: (p) => p in files, mtime: (p) => mt[p] };
}

describe('validateWorkflow', () => {
  it('accepts a valid workflow and fills defaults', () => {
    const r = validateWorkflow({ schema: 1, id: 'a-b', name: ' N ', trigger: { type: 'manual' }, actions: [{ type: 'notice', message: 'hi' }] });
    expect(r.ok && r.workflow).toMatchObject({ id: 'a-b', name: 'N', enabled: false, revision: 1, conditions: [], description: '' });
  });
  it('rejects bad structure with precise paths', () => {
    expect(errs(null)).toEqual(['(root): must be a JSON object'.replace('(root)', '')]);
    expect(errs(base({ schema: 2 }))[0]).toContain('newer Pluton');
    expect(errs(base({ id: 'Bad Id' }))[0]).toContain('id');
    expect(errs(base({ trigger: { type: 'nope' } }))).toEqual(['trigger.type: unknown trigger "nope"']);
    expect(errs(base({ actions: [] }))[0]).toContain('actions');
    expect(errs(base({ actions: [{ type: 'add-tag' }] }))).toEqual(['actions[0].tag: required']);
    expect(errs(base({ actions: [{ type: 'add-tag', tag: 'a b' }] }))).toEqual(['actions[0].tag: invalid tag']);
    expect(errs(base({ actions: [{ type: 'add-tag', tag: 'a', extra: 1 }] }))).toEqual(['actions[0].extra: unknown parameter']);
    expect(errs(base({ conditions: [{ type: 'older-than-days', days: 0 }] }))[0]).toContain('between');
  });
  it('refuses destructive or unknown actions', () => {
    for (const t of ['delete-note', 'move-note', 'overwrite-note', 'run-shell']) expect(errs(base({ actions: [{ type: t }] }))[0]).toContain('unknown or unavailable action');
  });
  it('refuses paths escaping the vault', () => {
    for (const p of ['../x.md', '/abs.md', 'a/../../b.md', '.pluton/x.md', 'C:/x.md', 'noext']) expect(errs(base({ actions: [{ type: 'create-note', path: p }] })).length, p).toBe(1);
    expect(errs(base({ actions: [{ type: 'create-note', path: 'Inbox/x.md' }] }))).toEqual([]);
    expect(errs(base({ trigger: { type: 'note-created', folder: '../x' } })).length).toBe(1);
  });
  it('validates nested condition groups and limits depth', () => {
    expect(errs(base({ conditions: [{ type: 'any', conditions: [{ type: 'is-orphan' }, { type: 'not', conditions: [{ type: 'has-tag', tag: 'a' }] }] }] }))).toEqual([]);
    const deep = { type: 'all', conditions: [{ type: 'all', conditions: [{ type: 'all', conditions: [{ type: 'all', conditions: [{ type: 'is-orphan' }] }] }] }] };
    expect(errs(base({ conditions: [deep] })).join()).toContain('nest at most');
  });
  it('file name must match id', () => {
    const r = validateWorkflow(base(), { id: 'other' });
    expect(r.ok).toBe(false);
  });
  it('catalog lists everything and no destructive action', () => {
    const c = workflowCatalog();
    expect(c.actions.map((a) => a.type)).toEqual(expect.arrayContaining(['add-tag', 'create-note', 'notice']));
    expect(c.actions.every((a) => a.risk !== 'destructive')).toBe(true);
    expect(c.triggers.map((t) => t.type)).toContain('tag-added');
  });
});

describe('triggers', () => {
  const st = (tags: string[], props: Record<string, unknown> = {}) => ({ tags, props });
  it('match events', () => {
    expect(matchesTrigger(wf({ trigger: { type: 'note-created', folder: 'Inbox' } }), { type: 'created', path: 'Inbox/a.md' })).toBe(true);
    expect(matchesTrigger(wf({ trigger: { type: 'note-created', folder: 'Inbox' } }), { type: 'created', path: 'Other/a.md' })).toBe(false);
    expect(matchesTrigger(wf({ trigger: { type: 'note-modified' } }), { type: 'modified', path: 'a.md' })).toBe(true);
    const tagWf = wf({ trigger: { type: 'tag-added', tag: 'todo' } });
    expect(matchesTrigger(tagWf, { type: 'modified', path: 'a.md', prev: st([]), next: st(['todo']) })).toBe(true);
    expect(matchesTrigger(tagWf, { type: 'modified', path: 'a.md', prev: st(['todo']), next: st(['todo']) })).toBe(false);
    const propWf = wf({ trigger: { type: 'property-changed', key: 'status' } });
    expect(matchesTrigger(propWf, { type: 'modified', path: 'a.md', prev: st([], { status: 'a' }), next: st([], { status: 'b' }) })).toBe(true);
    expect(matchesTrigger(propWf, { type: 'modified', path: 'a.md', prev: st([], { status: 'a' }), next: st([], { status: 'a' }) })).toBe(false);
  });
  it('a disabled workflow never matches', () => {
    expect(matchesTrigger(wf({ enabled: false }), { type: 'manual', path: 'a.md' })).toBe(false);
    expect(Object.keys(TRIGGERS)).toContain('manual');
  });
});

describe('planWorkflow', () => {
  it('merges edits into one write with preview and never touches files itself', async () => {
    const e = env({ 'A.md': '# A\nbody' });
    const p = await planWorkflow(wf({ actions: [{ type: 'add-tag', tag: 'reviewed' }, { type: 'set-property', key: 'reviewed', value: '{{date}}' }] }), 'A.md', e);
    expect(p.matched).toBe(true);
    const w = p.operations[0];
    expect(w.kind).toBe('write');
    if (w.kind === 'write') {
      expect(w.after).toBe('---\ntags: [reviewed]\nreviewed: 2026-12-01\n---\n# A\nbody');
      expect(w.before).toBe('# A\nbody');
      expect(w.actions).toEqual(['add-tag', 'set-property']);
      expect(w.preview.added.length).toBeGreaterThan(0);
    }
    expect(planHasWrites(p)).toBe(true);
  });
  it('conditions decide; unmatched plans are empty', async () => {
    const e = env({ 'A.md': 'x #keep', 'B.md': 'y' });
    const w = wf({ conditions: [{ type: 'has-tag', tag: 'keep' }] });
    expect((await planWorkflow(w, 'A.md', e)).matched).toBe(true);
    expect((await planWorkflow(w, 'B.md', e)).operations).toEqual([]);
  });
  it('idempotent: second plan after applying has no write', async () => {
    const files: Record<string, string> = { 'A.md': 'x' };
    const e = env(files);
    const w = wf();
    const p1 = await planWorkflow(w, 'A.md', e);
    files['A.md'] = (p1.operations[0] as any).after;
    const e2 = env(files);
    const p2 = await planWorkflow(w, 'A.md', e2);
    expect(planHasWrites(p2)).toBe(false);
    expect(p2.operations[0]).toMatchObject({ kind: 'skip', reason: 'no-change' });
  });
  it('create-note plans a creation, never overwrites an existing note', async () => {
    const e = env({ 'A.md': 'x', 'Log/A.md': 'exists' });
    const w1 = wf({ actions: [{ type: 'create-note', path: 'Log/{{title}}-new.md', content: 'from {{path}}' }] });
    const p = await planWorkflow(w1, 'A.md', e);
    expect(p.operations).toEqual([{ kind: 'create', path: 'Log/A-new.md', content: 'from A.md' }]);
    const w2 = wf({ actions: [{ type: 'create-note', path: 'Log/A.md' }] });
    expect((await planWorkflow(w2, 'A.md', e)).operations[0]).toMatchObject({ kind: 'skip', reason: 'exists' });
    expect(errs(base({ actions: [{ type: 'create-note', path: '../{{title}}.md' }] })).length).toBe(1);
  });
  it('notice-only plans have no writes; invalid frontmatter is skipped, not corrupted', async () => {
    const e = env({ 'A.md': 'x', 'Bad.md': '---\n: : [\n---\nbody' });
    const n = await planWorkflow(wf({ actions: [{ type: 'notice', message: 'Hello {{title}}' }] }), 'A.md', e);
    expect(n.operations).toEqual([{ kind: 'notice', message: 'Hello A', path: 'A.md' }]);
    expect(planHasWrites(n)).toBe(false);
    const b = await planWorkflow(wf(), 'Bad.md', e);
    expect(b.operations[0]).toMatchObject({ kind: 'skip', reason: 'frontmatter-invalid' });
  });
  it('age, orphan, relation and nested conditions', async () => {
    const D = 86_400_000;
    const e = env({ 'Old.md': 'x', 'Linked.md': '[[Old2]]', 'Old2.md': 'y', 'Rel.md': '---\nparent: "[[Old]]"\n---\n' }, { 'Old.md': NOW.getTime() - 400 * D });
    const w = wf({ conditions: [{ type: 'older-than-days', days: 365 }, { type: 'any', conditions: [{ type: 'is-orphan' }, { type: 'has-relation', relation: 'parent' }] }] });
    expect((await planWorkflow(w, 'Old.md', e)).matched).toBe(false); // has a backlink via Rel.md? parent relation counts as link → not orphan
    expect((await planWorkflow(wf({ conditions: [{ type: 'not', conditions: [{ type: 'is-orphan' }] }] }), 'Linked.md', e)).matched).toBe(true);
    expect((await planWorkflow(wf({ conditions: [{ type: 'has-relation', relation: 'parent' }] }), 'Rel.md', e)).matched).toBe(true);
  });
});

describe('globRe', () => {
  it('is anchored, escapes regex metacharacters', () => {
    expect(globRe('Inbox/*.md').test('Inbox/a.md')).toBe(true);
    expect(globRe('Inbox/*.md').test('Inbox/sub/a.md')).toBe(false);
    expect(globRe('**/x.md').test('a/b/x.md')).toBe(true);
    expect(globRe('a.b').test('aXb')).toBe(false);
    expect(globRe('(a+)+').test('aaaaaaaaaaaaaaaaaaaaaaaa!')).toBe(false);
  });
});
export type { Workflow };
