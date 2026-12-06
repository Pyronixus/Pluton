import { describe, expect, it } from 'vitest';
import { NovaIndex, analyzeHealth, connectionsFor, rediscover, noteTermProfile, scoreOf } from '../src/index';

const NOW = Date.UTC(2026, 11, 1);
const D = 86_400_000;
const lorem = (w: string, n = 40) => Array.from({ length: n }, (_, i) => `${w}${i % 5 === 0 ? '' : ''} ${w}`).join(' ');

function vault(files: Record<string, string>, mt: Record<string, number> = {}, keepSources = false) {
  const i = new NovaIndex({ keepSources });
  for (const [p, c] of Object.entries(files)) i.upsert(p, c, mt[p] ?? NOW);
  return i;
}

describe('term profile', () => {
  it('weights title/headings/tags and drops stop words and code', () => {
    const t = noteTermProfile('Photosynthesis', ['Chloroplast'], ['biology'], 'the plant and the light\n```\nsecretcode\n```\nplant');
    const names = t.map(([x]) => x);
    expect(names).toContain('photosynthesis');
    expect(names).toContain('plant');
    expect(names).not.toContain('the');
    expect(names).not.toContain('secretcode');
    expect(t.length).toBeLessThanOrEqual(32);
  });
});

describe('connectionsFor', () => {
  const idx = vault({
    'Quantum.md': '# Quantum\nqubit entanglement superposition decoherence qubit entanglement',
    'Qubits.md': '# Qubits\nqubit entanglement superposition gates decoherence noise',
    'Cooking.md': '# Cooking\nrecipe flour butter oven sugar',
    'Hub.md': '[[Quantum]] [[Other]]',
    'Other.md': 'misc stuff',
    'Sibling.md': '[[Hub]] topic words',
  });
  it('finds content-similar notes without any link or tag, with explained reasons', () => {
    const s = connectionsFor(idx, 'Quantum.md');
    const q = s.find((x) => x.path === 'Qubits.md')!;
    expect(q).toBeTruthy();
    const r = q.reasons.find((x) => x.code === 'shared-terms') as { terms: string[] };
    expect(r.terms).toEqual(expect.arrayContaining(['qubit']));
    expect(q.relevance).toBeGreaterThan(20);
    expect(q.action).toEqual({ type: 'add-link', from: 'Quantum.md', to: 'Qubits.md' });
    expect(s.find((x) => x.path === 'Cooking.md')).toBeUndefined();
  });
  it('never suggests a note already linked either way, nor itself', () => {
    const s = connectionsFor(idx, 'Quantum.md', { minScore: 0 }).map((x) => x.path);
    expect(s).not.toContain('Hub.md');
    expect(s).not.toContain('Quantum.md');
  });
  it('uses graph proximity (common neighbours)', () => {
    const s = connectionsFor(idx, 'Quantum.md', { minScore: 0 });
    expect(s.find((x) => x.path === 'Sibling.md')?.reasons.some((r) => r.code === 'common-neighbours')).toBe(true);
  });
  it('is deterministic and honours exclusions', () => {
    const a = connectionsFor(idx, 'Quantum.md');
    expect(connectionsFor(idx, 'Quantum.md')).toEqual(a);
    expect(connectionsFor(idx, 'Quantum.md', { exclude: new Set(['link:Quantum.md>Qubits.md']) }).map((x) => x.path)).not.toContain('Qubits.md');
  });
  it('cache follows index changes', () => {
    const i = vault({ 'A.md': 'alpha beta gamma delta', 'B.md': 'unrelated' });
    expect(connectionsFor(i, 'A.md').length).toBe(0);
    i.upsert('B.md', 'alpha beta gamma delta epsilon', NOW);
    expect(connectionsFor(i, 'A.md').map((x) => x.path)).toContain('B.md');
  });
  it('shared rare property values and sibling relations count', () => {
    const i = vault({
      'A.md': '---\nproject: Zeus\nparent: "[[Root]]"\n---\nx',
      'B.md': '---\nproject: Zeus\nparent: "[[Root]]"\n---\ny',
      'Root.md': 'root',
    });
    const r = connectionsFor(i, 'A.md', { minScore: 0 })[0];
    expect(r.path).toBe('B.md');
    expect(r.reasons.map((x) => x.code)).toEqual(expect.arrayContaining(['shared-property', 'shares-relation']));
  });
});

describe('rediscover', () => {
  const idx = vault(
    {
      'Old.md': lorem('ancient', 20),
      'Orphan.md': lorem('lonely', 20),
      'Fresh.md': '[[Hub]] ' + lorem('fresh', 20),
      'Hub.md': lorem('hub', 20) + ' [[Fresh]]',
      'Cited.md': lorem('cited', 20),
      'A.md': '[[Cited]] ' + lorem('a', 10),
      'B.md': '[[Cited]] ' + lorem('b', 10),
      'Ctx.md': lorem('ancient', 20),
    },
    { 'Old.md': NOW - 500 * D, 'Cited.md': NOW - 200 * D },
  );
  it('surfaces forgotten, orphaned and neglected-hub notes with reasons', () => {
    const r = rediscover(idx, { now: NOW });
    const by = (p: string) => r.find((x) => x.path === p)!;
    expect(by('Old.md').reasons.map((x) => x.code)).toContain('forgotten');
    expect(by('Orphan.md').reasons.map((x) => x.code)).toContain('orphan');
    expect(by('Cited.md').reasons.map((x) => x.code)).toContain('neglected-hub');
    expect(r.find((x) => x.path === 'Fresh.md')).toBeUndefined();
  });
  it('boosts notes related to the working context', () => {
    const r = rediscover(idx, { now: NOW, context: ['Ctx.md'] });
    expect(r[0].path).toBe('Old.md');
    expect(r[0].reasons[0]).toEqual({ code: 'context', via: 'Ctx.md' });
    expect(r.find((x) => x.path === 'Ctx.md')).toBeUndefined();
  });
  it('rotates deterministically with the seed and honours exclusions', () => {
    expect(rediscover(idx, { now: NOW, seed: 1 })).toEqual(rediscover(idx, { now: NOW, seed: 1 }));
    expect(rediscover(idx, { now: NOW, exclude: new Set(['rediscover:Old.md']) }).map((x) => x.path)).not.toContain('Old.md');
  });
  it('mtimes override record mtime', () => {
    const r = rediscover(idx, { now: NOW, mtimes: new Map([['Fresh.md', NOW - 400 * D]]) });
    expect(r.map((x) => x.path)).toContain('Fresh.md');
  });
});

describe('analyzeHealth', () => {
  const body = (w: string) => Array.from({ length: 60 }, () => w).join(' ');
  const idx = vault(
    {
      'Orphan.md': 'alone note',
      'Broken.md': 'see [[Nowhere]] and [[Ok]]',
      'Ok.md': 'fine [[Broken]]',
      'Rel.md': '---\nrelated: "[[Ghost]]"\nparent: "[[Rel]]"\n---\nx',
      'x/Same.md': '# Same title\ncontent a',
      'y/Same.md': '# Same title\ncontent b',
      'Dup1.md': body('mitochondria energy cell') + ' alpha',
      'Dup2.md': body('mitochondria energy cell') + ' alpha',
      'Empty.md': '',
      'Untitled 2.md': 'hello world',
      'T1.md': '#Project-Alpha',
      'T2.md': '#projectalpha',
      'Cy1.md': '---\nparent: "[[Cy2]]"\n---\n',
      'Cy2.md': '---\nparent: "[[Cy3]]"\n---\n',
      'Cy3.md': '---\nparent: "[[Cy1]]"\n---\n',
      'Both1.md': '---\nparent: "[[Both2]]"\nchild: "[[Both2]]"\n---\n',
      'Both2.md': 'x',
      'Wip.md': '---\nstatus: draft\n---\ntodo',
      'Old.md': 'old but referenced',
      'Ref.md': '[[Old]]',
      'P1.md': '---\nrating: 3\n---\n',
      'P2.md': '---\nrating: 4\n---\n',
      'P3.md': '---\nrating: high\n---\n',
    },
    { 'Wip.md': NOW - 200 * D, 'Old.md': NOW - 500 * D },
  );
  const rep = analyzeHealth(idx, { now: NOW });
  const has = (code: string, path?: string) => rep.issues.some((i) => i.code === code && (!path || i.path === path));
  it('detects links problems', () => {
    expect(has('orphan-note', 'Orphan.md')).toBe(true);
    expect(rep.issues.find((i) => i.code === 'broken-link')?.params).toEqual({ target: 'Nowhere' });
    expect(has('orphan-note', 'Empty.md')).toBe(false);
  });
  it('detects relation problems', () => {
    expect(has('unresolved-relation', 'Rel.md')).toBe(true);
    expect(has('self-relation', 'Rel.md')).toBe(true);
    expect(has('relation-cycle')).toBe(true);
    expect(has('relation-contradiction', 'Both1.md')).toBe(true);
  });
  it('detects duplicates (title, content)', () => {
    expect(rep.issues.find((i) => i.code === 'duplicate-title')?.related?.length).toBe(1);
    const d = rep.issues.find((i) => i.code === 'probable-duplicate')!;
    expect([d.path, ...d.related!].sort()).toEqual(['Dup1.md', 'Dup2.md']);
  });
  it('detects structure problems', () => {
    expect(has('empty-note', 'Empty.md')).toBe(true);
    expect(has('untitled-note', 'Untitled 2.md')).toBe(true);
    expect(rep.issues.find((i) => i.code === 'tag-variants')?.params?.tags).toEqual(['Project-Alpha', 'projectalpha'].sort().map((x) => x));
    expect(rep.issues.find((i) => i.code === 'property-type-mismatch')?.path).toBe('P3.md');
  });
  it('detects stale notes', () => {
    expect(has('stale-status', 'Wip.md')).toBe(true);
    expect(has('stale-note', 'Old.md')).toBe(true);
  });
  it('ignores issues by id and scores 0..100', () => {
    const id = rep.issues.find((i) => i.code === 'orphan-note')!.id;
    const r2 = analyzeHealth(idx, { now: NOW, ignore: new Set([id]) });
    expect(r2.issues.some((i) => i.id === id)).toBe(false);
    expect(r2.ignored).toBe(1);
    expect(r2.score).toBeGreaterThanOrEqual(rep.score);
    expect(rep.score).toBeGreaterThanOrEqual(0);
    expect(rep.score).toBeLessThanOrEqual(100);
    expect(scoreOf([], 100)).toBe(100);
    expect(analyzeHealth(vault({ 'A.md': '[[B]] some real content here', 'B.md': '[[A]] more real content here' }), { now: NOW }).score).toBe(100);
  });
});
