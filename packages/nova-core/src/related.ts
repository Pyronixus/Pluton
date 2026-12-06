import type { NovaIndex } from './index-engine.js';
import { cmp } from './text.js';
import type { RelatedReason, RelatedSuggestion } from './types.js';

/**
 * Deterministic "related notes" discovery. No AI, no network: pure graph/tag signals.
 * Candidates exclude the note itself and notes it is already directly connected to.
 * `mentions-title` is only available where the index keeps sources (browser worker).
 */
export function relatedNotes(index: NovaIndex, path: string, limit = 8): RelatedSuggestion[] {
  const me = index.get(path);
  if (!me) return [];
  const direct = new Set([...index.outgoing(path), ...index.backlinks(path)]);
  const myTags = new Set(me.tags);
  const mentioned = new Set(index.canMention ? index.mentions(me.title, path) : []);

  // neighbours at distance 1 (undirected) and, per candidate, the nodes that bridge to it
  const bridges = new Map<string, Set<string>>();
  for (const n of direct) {
    for (const m of [...index.outgoing(n), ...index.backlinks(n)]) {
      if (m === path || direct.has(m)) continue;
      (bridges.get(m) ?? bridges.set(m, new Set()).get(m)!).add(n);
    }
  }

  // notes sharing a typed relation target with me (e.g. same parent)
  const sharedRel = new Map<string, { type: string; via: string }>();
  for (const r of index.relationsOf(path).outgoing) {
    if (!r.to) continue;
    for (const inc of index.relationsOf(r.to).incoming) {
      if (inc.from !== path && !direct.has(inc.from) && inc.viaType === r.type) {
        sharedRel.set(inc.from, { type: r.type, via: r.to });
      }
    }
  }

  const out: RelatedSuggestion[] = [];
  for (const p of index.paths()) {
    if (p === path || direct.has(p)) continue;
    const rec = index.get(p)!;
    let score = 0;
    const reasons: RelatedReason[] = [];
    const shared = rec.tags.filter((t) => myTags.has(t));
    if (shared.length) {
      score += 3 * Math.min(shared.length, 3);
      reasons.push({ code: 'shared-tags', tags: shared.slice(0, 3) });
    }
    if (mentioned.has(p)) {
      score += 4;
      reasons.push({ code: 'mentions-title' });
    }
    const via = bridges.get(p);
    if (via) {
      score += 2.5 + Math.min(via.size - 1, 4) * 0.5;
      reasons.push({ code: 'two-hops', via: [...via].sort(cmp).slice(0, 3) });
    }
    const sr = sharedRel.get(p);
    if (sr) {
      score += 3;
      reasons.push({ code: 'shares-relation', type: sr.type, via: sr.via });
    }
    if (score > 0) out.push({ path: p, title: rec.title, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score || cmp(a.title, b.title) || cmp(a.path, b.path)).slice(0, limit);
}
