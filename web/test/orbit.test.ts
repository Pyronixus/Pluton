import { describe, expect, it } from 'vitest';
import { NovaIndex, connectionsFor, rediscover } from '@pluton/nova-core';
import { addRelatedLink } from '../src/lib/orbit';

// Orbit owns no engine: it consumes NOVA's connectionsFor / rediscover. Guard that contract.
const idx = new NovaIndex({ keepSources: true });
const files: Record<string, string> = {
  'Pivot.md': '---\ntags: [x]\n---\n[[Friend]]',
  'Friend.md': '[[Fof]]',
  'Fof.md': 'something',
  'Tagged.md': '#x',
  'Mentioner.md': 'I talk about Pivot all day',
  'Old.md': 'lonely and old note content here',
};
const NOW = Date.UTC(2026, 10, 28);
for (const [p, c] of Object.entries(files)) idx.upsert(p, c, p === 'Old.md' ? NOW - 400 * 86_400_000 : NOW);

describe('Orbit on top of NOVA', () => {
  it('suggests shared-tag, two-hop and mention notes for the active note, never direct links', () => {
    const s = connectionsFor(idx, 'Pivot.md');
    const paths = s.map((x) => x.path);
    expect(paths).toContain('Tagged.md');
    expect(paths).toContain('Fof.md');
    expect(paths).toContain('Mentioner.md');
    expect(paths).not.toContain('Friend.md');
    expect(paths).not.toContain('Pivot.md');
    expect(s.every((x) => x.reasons.length > 0)).toBe(true);
  });
  it('without context, surfaces forgotten notes', () => {
    expect(rediscover(idx, { now: NOW }).map((x) => x.path)).toContain('Old.md');
  });
  it('typed frontmatter relations count as direct links (not re-suggested)', () => {
    const i = new NovaIndex();
    i.upsert('A.md', '---\nparent: "[[B]]"\n---\n');
    i.upsert('B.md', '');
    expect(connectionsFor(i, 'A.md', { minScore: 0 }).map((x) => x.path)).not.toContain('B.md');
  });
  it('addRelatedLink is the shared core transform', () => {
    expect(addRelatedLink('x', 'Y')).toBe('x\n\n## Related\n- [[Y]]\n');
  });
});
