import type { NovaIndex } from './index-engine.js';
import { cmp } from './text.js';

/** ---- Types ---------------------------------------------------------------- */

export type SuggestionReason =
  | { code: 'shared-terms'; terms: string[]; similarity: number }
  | { code: 'common-neighbours'; via: string[] }
  | { code: 'shared-tags'; tags: string[] }
  | { code: 'shared-property'; key: string; value: string }
  | { code: 'shares-relation'; type: string; via: string }
  | { code: 'mentions-title' }
  | { code: 'semantic'; similarity: number }
  | { code: 'context'; via: string }
  | { code: 'forgotten'; days: number }
  | { code: 'orphan' }
  | { code: 'neglected-hub'; backlinks: number; days: number };

export interface Suggestion {
  /** Stable id (kind + endpoints): decisions (accept/ignore/snooze) are keyed on it. */
  id: string;
  kind: 'link' | 'rediscover';
  /** Context note the suggestion is made for (kind 'link'). */
  from?: string;
  path: string;
  title: string;
  /** 0..1 */
  score: number;
  /** 0..100, rounded `score`. */
  relevance: number;
  reasons: SuggestionReason[];
  /** What accepting would do. NEVER applied without the user's confirmation. */
  action?: { type: 'add-link'; from: string; to: string };
}

export interface ConnectionOptions {
  limit?: number;
  /** Candidates below this score are dropped. Default 0.22. */
  minScore?: number;
  /** Ids to leave out (ignored / snoozed). */
  exclude?: ReadonlySet<string>;
}

export interface RediscoverOptions {
  now: number;
  limit?: number;
  /** Notes the user is working with (active note first). */
  context?: string[];
  /** Overrides `record.mtime` (browser: tree mtimes). */
  mtimes?: ReadonlyMap<string, number>;
  /** Changes the rotation of near-equal candidates (e.g. day number). */
  seed?: number;
  exclude?: ReadonlySet<string>;
  minScore?: number;
}

const DAY = 86_400_000;
const toMs = (t: number) => (t > 0 && t < 1e11 ? t * 1000 : t);

/** ---- Model (cached per index revision) ------------------------------------ */

interface Model {
  rev: number;
  n: number;
  vec: Map<string, Map<string, number>>;
  inverted: Map<string, string[]>;
  tagDf: Map<string, number>;
  propDf: Map<string, number>;
  idf: Map<string, number>;
}

const cache = new WeakMap<NovaIndex, Model>();
const MAX_POSTING = 400;

function model(index: NovaIndex): Model {
  const hit = cache.get(index);
  if (hit && hit.rev === index.revision) return hit;
  const paths = index.paths();
  const n = paths.length;
  const df = new Map<string, number>();
  const tagDf = new Map<string, number>();
  const propDf = new Map<string, number>();
  for (const p of paths) {
    const r = index.get(p)!;
    for (const [t] of r.terms ?? []) df.set(t, (df.get(t) ?? 0) + 1);
    for (const t of r.tags) tagDf.set(t, (tagDf.get(t) ?? 0) + 1);
    for (const [k, v] of Object.entries(r.props)) for (const x of propValues(v)) propDf.set(`${k}\u0000${x}`, (propDf.get(`${k}\u0000${x}`) ?? 0) + 1);
  }
  const idf = new Map<string, number>();
  for (const [t, d] of df) idf.set(t, Math.log(1 + n / d));
  const vec = new Map<string, Map<string, number>>();
  const inverted = new Map<string, string[]>();
  for (const p of paths) {
    const r = index.get(p)!;
    const v = new Map<string, number>();
    let norm = 0;
    for (const [t, w] of r.terms ?? []) {
      const x = w * (idf.get(t) ?? 0);
      v.set(t, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, x] of v) v.set(t, x / norm);
    vec.set(p, v);
    for (const t of v.keys()) {
      if ((df.get(t) ?? 0) > Math.max(30, n * 0.25)) continue; // too common to discriminate
      const a = inverted.get(t) ?? inverted.set(t, []).get(t)!;
      if (a.length < MAX_POSTING) a.push(p);
    }
  }
  const m: Model = { rev: index.revision, n, vec, inverted, tagDf, propDf, idf };
  cache.set(index, m);
  return m;
}

function propValues(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : [v];
  return arr.filter((x): x is string => typeof x === 'string' && x.length >= 2 && x.length <= 60 && !/^\d{4}-\d{2}-\d{2}/.test(x)).map((x) => x.toLowerCase());
}

function neighbours(index: NovaIndex, p: string): Set<string> {
  return new Set([...index.outgoing(p), ...index.backlinks(p)]);
}

/** ---- Pair scoring ----------------------------------------------------------- */

const W = { content: 0.45, neighbours: 0.3, tags: 0.3, props: 0.08, relation: 0.15, mention: 0.2 };

export function cosine(index: NovaIndex, a: string, b: string): number {
  const m = model(index);
  const va = m.vec.get(a);
  const vb = m.vec.get(b);
  if (!va || !vb) return 0;
  const [s, l] = va.size <= vb.size ? [va, vb] : [vb, va];
  let dot = 0;
  for (const [t, x] of s) dot += x * (l.get(t) ?? 0);
  return dot;
}

function pair(index: NovaIndex, a: string, b: string, nbA: Set<string>, mentions: ReadonlySet<string>): { score: number; reasons: SuggestionReason[] } {
  const m = model(index);
  const ra = index.get(a)!;
  const rb = index.get(b)!;
  const reasons: SuggestionReason[] = [];
  let score = 0;

  // 1. content: tf-idf cosine over each note's term profile
  const sim = cosine(index, a, b);
  if (sim >= 0.12) {
    const va = m.vec.get(a)!;
    const vb = m.vec.get(b)!;
    const shared = [...va].filter(([t]) => vb.has(t)).sort((x, y) => y[1] * vb.get(y[0])! - x[1] * vb.get(x[0])! || cmp(x[0], y[0]));
    score += W.content * Math.min(1, sim / 0.5);
    reasons.push({ code: 'shared-terms', terms: shared.slice(0, 4).map(([t]) => t), similarity: Math.round(sim * 100) / 100 });
  }

  // 2. graph: common neighbours weighted Adamic–Adar (rare hubs count more)
  const nbB = neighbours(index, b);
  const common = [...nbA].filter((z) => nbB.has(z) && z !== a && z !== b);
  if (common.length) {
    const aa = common.reduce((s, z) => s + 1 / Math.log(2 + neighbours(index, z).size), 0);
    score += W.neighbours * Math.min(1, aa / 1.2);
    reasons.push({ code: 'common-neighbours', via: common.sort(cmp).slice(0, 3) });
  }

  // 3. tags, rarer tags weigh more
  const sharedTags = rb.tags.filter((t) => ra.tags.includes(t));
  if (sharedTags.length) {
    const rarity = sharedTags.reduce((s, t) => s + Math.log(1 + m.n / (m.tagDf.get(t) ?? 1)), 0) / Math.log(1 + m.n);
    score += W.tags * Math.min(1, rarity);
    reasons.push({ code: 'shared-tags', tags: sharedTags.slice(0, 3) });
  }

  // 4. identical (uncommon) property values: same project / type / author…
  for (const [k, v] of Object.entries(ra.props)) {
    if (k === 'tags' || k === 'aliases') continue;
    const other = propValues(rb.props[k]);
    const hit = propValues(v).find((x) => other.includes(x) && (m.propDf.get(`${k}\u0000${x}`) ?? 0) <= Math.max(3, m.n * 0.2));
    if (hit) {
      score += W.props;
      reasons.push({ code: 'shared-property', key: k, value: hit });
      break;
    }
  }

  // 5. same typed-relation target (siblings)
  for (const r of index.relationsOf(a).outgoing) {
    if (!r.to) continue;
    const inc = index.relationsOf(r.to).incoming.find((x) => x.from === b && x.viaType === r.type);
    if (inc) {
      score += W.relation;
      reasons.push({ code: 'shares-relation', type: r.type, via: r.to });
      break;
    }
  }

  // 6. text of one mentions the title of the other (worker only)
  if (mentions.has(b)) {
    score += W.mention;
    reasons.push({ code: 'mentions-title' });
  }
  return { score: Math.min(1, score), reasons };
}

function toSuggestion(index: NovaIndex, from: string, to: string, score: number, reasons: SuggestionReason[]): Suggestion {
  return {
    id: `link:${from}>${to}`,
    kind: 'link',
    from,
    path: to,
    title: index.get(to)!.title,
    score: Math.round(score * 1000) / 1000,
    relevance: Math.round(score * 100),
    reasons,
    action: { type: 'add-link', from, to },
  };
}

/** Candidate generation: shared rare terms, shared tags, two-hop neighbours, sibling relations, mentions. */
function candidates(index: NovaIndex, path: string, nb: Set<string>, mentions: ReadonlySet<string>): Set<string> {
  const m = model(index);
  const c = new Map<string, number>();
  const bump = (p: string, w: number) => c.set(p, (c.get(p) ?? 0) + w);
  for (const [t, w] of m.vec.get(path) ?? []) for (const p of m.inverted.get(t) ?? []) if (p !== path) bump(p, w);
  const top = [...c].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, 250).map(([p]) => p);
  const out = new Set(top);
  for (const n of nb) for (const x of neighbours(index, n)) if (x !== path) out.add(x);
  const tags = new Set(index.get(path)!.tags);
  if (tags.size) for (const p of index.paths()) if (index.get(p)!.tags.some((t) => tags.has(t))) out.add(p);
  for (const r of index.relationsOf(path).outgoing) if (r.to) for (const inc of index.relationsOf(r.to).incoming) out.add(inc.from);
  for (const p of mentions) out.add(p);
  for (const p of nb) out.delete(p);
  out.delete(path);
  return out;
}

/** ---- Public: connections for a note ---------------------------------------- */

/**
 * Notes worth connecting to `path`: ranked by a blend of content similarity (tf-idf),
 * graph proximity, tags, properties, relations and title mentions. Every result carries
 * structured reasons. Notes already linked (either direction) are never proposed.
 */
export function connectionsFor(index: NovaIndex, path: string, opts: ConnectionOptions = {}): Suggestion[] {
  if (!index.has(path)) return [];
  const nb = neighbours(index, path);
  const me = index.get(path)!;
  const mentions = new Set(index.canMention ? index.mentions(me.title, path) : []);
  const out: Suggestion[] = [];
  const min = opts.minScore ?? 0.18;
  for (const p of candidates(index, path, nb, mentions)) {
    if (!index.has(p)) continue;
    const { score, reasons } = pair(index, path, p, nb, mentions);
    if (score < min) continue;
    const s = toSuggestion(index, path, p, score, reasons);
    if (!opts.exclude?.has(s.id)) out.push(s);
  }
  return out.sort((a, b) => b.score - a.score || cmp(a.title, b.title) || cmp(a.path, b.path)).slice(0, opts.limit ?? 10);
}

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
};

/** ---- Public: rediscovery ----------------------------------------------------- */

/**
 * Forgotten, orphaned or neglected-but-important notes, boosted when they relate to the
 * notes the user is working with now. Rotates deterministically with `seed`.
 */
export function rediscover(index: NovaIndex, opts: RediscoverOptions): Suggestion[] {
  const ctx = (opts.context ?? []).filter((p) => index.has(p)).slice(0, 4);
  const ctxSet = new Set(ctx);
  const rel = new Map<string, { score: number; via: string }>();
  for (const c of ctx) {
    for (const s of connectionsFor(index, c, { limit: 40, minScore: 0.15 })) {
      const prev = rel.get(s.path);
      if (!prev || s.score > prev.score) rel.set(s.path, { score: s.score, via: c });
    }
  }
  const min = opts.minScore ?? 0.2;
  const out: Suggestion[] = [];
  for (const p of index.paths()) {
    if (ctxSet.has(p)) continue;
    const r = index.get(p)!;
    if (r.words < 5 && !(r.links.length)) continue;
    const mt = opts.mtimes?.get(p) ?? r.mtime;
    const days = mt ? Math.max(0, Math.floor((opts.now - toMs(mt)) / DAY)) : 0;
    const back = index.backlinks(p).length;
    const orphan = back === 0 && index.outgoing(p).length === 0;
    const reasons: SuggestionReason[] = [];
    let score = 0;
    if (days >= 30) {
      score += 0.3 * Math.min(1, days / 365);
      reasons.push({ code: 'forgotten', days });
    }
    if (orphan) {
      score += 0.25;
      reasons.push({ code: 'orphan' });
    }
    if (back >= 2 && days >= 60) {
      score += 0.3 * Math.min(1, back / 8);
      reasons.push({ code: 'neglected-hub', backlinks: back, days });
    }
    const c = rel.get(p);
    if (c) {
      score += 0.55 * c.score + 0.1;
      reasons.unshift({ code: 'context', via: c.via });
    }
    if (!reasons.length) continue;
    score += 0.08 * hash(`${p}|${opts.seed ?? 0}`);
    score = Math.min(1, score);
    if (score < min) continue;
    const id = `rediscover:${p}`;
    if (opts.exclude?.has(id)) continue;
    out.push({ id, kind: 'rediscover', path: p, title: r.title, score: Math.round(score * 1000) / 1000, relevance: Math.round(score * 100), reasons });
  }
  return out.sort((a, b) => b.score - a.score || cmp(a.title, b.title) || cmp(a.path, b.path)).slice(0, opts.limit ?? 12);
}
