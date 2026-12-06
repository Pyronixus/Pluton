import type { MatchContext, NoteMatches } from './types.js';

function shiftRanges(untrimmed: string, ranges: [number, number][]): [number, number][] {
  const lead = untrimmed.length - untrimmed.replace(/^\s+/, '').length;
  const trimmedLen = untrimmed.trim().length;
  return ranges.map(([s, l]) => [Math.max(0, s - lead), l] as [number, number]).filter(([s]) => s < trimmedLen);
}

/** Find every occurrence of `terms` in `body`, grouped into context windows. */
export function matchesInBody(
  path: string,
  body: string,
  terms: string[],
  opts: { caseSensitive?: boolean; maxContexts?: number } = {},
): NoteMatches {
  const needles = terms.map((t) => (opts.caseSensitive ? t : t.toLowerCase())).filter(Boolean);
  if (!needles.length) return { path, count: 0, contexts: [] };
  const hay = opts.caseSensitive ? body : body.toLowerCase();
  const raw: { start: number; len: number }[] = [];
  for (const n of needles) {
    for (let i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + n.length)) raw.push({ start: i, len: n.length });
  }
  if (!raw.length) return { path, count: 0, contexts: [] };
  raw.sort((a, b) => a.start - b.start || b.len - a.len);
  const occ: { start: number; len: number }[] = [];
  let lastEnd = -1;
  for (const o of raw) {
    if (o.start >= lastEnd) {
      occ.push(o);
      lastEnd = o.start + o.len;
    }
  }
  const PAD = 32;
  const MERGE_GAP = 64;
  const MAX = opts.maxContexts ?? 20;
  const contexts: MatchContext[] = [];
  let group: { start: number; len: number }[] = [];
  const flush = () => {
    if (!group.length || contexts.length >= MAX) {
      group = [];
      return;
    }
    const winStart = Math.max(0, group[0].start - PAD);
    const last = group[group.length - 1];
    const winEnd = Math.min(body.length, last.start + last.len + PAD);
    const text = body.slice(winStart, winEnd).replace(/[\n\r\t]/g, ' ');
    const ranges = group.map((o) => [o.start - winStart, o.len] as [number, number]);
    contexts.push({ text: text.trim(), ranges: shiftRanges(text, ranges), pre: winStart > 0, post: winEnd < body.length });
    group = [];
  };
  for (const o of occ) {
    const g = group[group.length - 1];
    if (g && o.start - (g.start + g.len) > MERGE_GAP) flush();
    group.push(o);
  }
  flush();
  return { path, count: occ.length, contexts };
}
