import type { NovaIndex } from './index-engine.js';
import { cosine } from './intel.js';
import { cmp } from './text.js';
import type { Diagnostic } from './types.js';

export type HealthCategory = 'links' | 'relations' | 'duplicates' | 'structure' | 'stale';
export type HealthSeverity = 'error' | 'warning' | 'info';
export type HealthCode =
  | 'orphan-note'
  | 'broken-link'
  | 'unresolved-relation'
  | 'self-relation'
  | 'relation-cycle'
  | 'relation-contradiction'
  | 'duplicate-title'
  | 'duplicate-alias'
  | 'probable-duplicate'
  | 'empty-note'
  | 'untitled-note'
  | 'oversized-note'
  | 'no-headings'
  | 'tag-variants'
  | 'property-type-mismatch'
  | 'invalid-frontmatter'
  | 'stale-note'
  | 'stale-status';

export interface HealthIssue {
  /** Stable id, used to ignore an issue. */
  id: string;
  category: HealthCategory;
  code: HealthCode;
  severity: HealthSeverity;
  /** Note concerned ('' for vault-wide issues). */
  path: string;
  /** Other notes involved (duplicates, cycle members…). */
  related?: string[];
  params?: Record<string, string | number | string[]>;
}

export interface HealthReport {
  generatedAt: number;
  notes: number;
  /** 0..100 — see `scoreOf`. */
  score: number;
  counts: Record<HealthCategory, number>;
  issues: HealthIssue[];
  ignored: number;
}

export interface HealthOptions {
  now: number;
  /** Notes untouched for this many days may be reported stale. Default 365. */
  staleDays?: number;
  ignore?: ReadonlySet<string>;
  mtimes?: ReadonlyMap<string, number>;
  /** Cap per code so a huge vault gives a usable report. Default 200. */
  maxPerCode?: number;
}

const DAY = 86_400_000;
const toMs = (t: number) => (t > 0 && t < 1e11 ? t * 1000 : t);
const SEV_WEIGHT: Record<HealthSeverity, number> = { error: 3, warning: 1.5, info: 0.5 };
const WIP = new Set(['draft', 'wip', 'todo', 'in-progress', 'in progress', 'brouillon', 'en cours', 'borrador', 'entwurf', 'bozza', 'rascunho']);
const UNTITLED = /^(untitled|sans titre|sin título|sin titulo|unbenannt|senza titolo|sem título|sem titulo)( \d+)?$/i;

const normTitle = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const normTag = (t: string) => t.toLowerCase().replace(/[-_\s]/g, '').replace(/s$/, '');

/** Score: 100 minus the severity-weighted issue load relative to vault size (floor 0). */
export function scoreOf(issues: readonly Pick<HealthIssue, 'severity'>[], notes: number): number {
  const load = issues.reduce((s, i) => s + SEV_WEIGHT[i.severity], 0);
  return Math.max(0, Math.round(100 * (1 - load / (notes * 1.5 + 10))));
}

export function analyzeHealth(index: NovaIndex, opts: HealthOptions): HealthReport {
  const issues: HealthIssue[] = [];
  const paths = index.paths();
  const push = (i: Omit<HealthIssue, 'id'> & { key?: string }) => {
    const { key, ...rest } = i;
    issues.push({ ...rest, id: `${i.code}:${i.path}${key ? ':' + key : ''}` });
  };
  const age = (p: string) => {
    const m = opts.mtimes?.get(p) ?? index.get(p)!.mtime;
    return m ? Math.floor((opts.now - toMs(m)) / DAY) : -1;
  };

  // ---- links
  for (const p of index.orphans()) if (index.get(p)!.words > 0) push({ category: 'links', code: 'orphan-note', severity: 'info', path: p });
  for (const b of index.brokenLinks()) push({ category: 'links', code: 'broken-link', severity: 'warning', path: b.path, params: { target: b.target }, key: b.target });

  // ---- diagnostics → relations / structure
  const diag = (d: Diagnostic) => {
    if (d.code === 'unresolved-relation') push({ category: 'relations', code: 'unresolved-relation', severity: 'warning', path: d.path, params: { key: d.key ?? '', target: d.target ?? '' }, key: `${d.key}:${d.target}` });
    else if (d.code === 'self-relation') push({ category: 'relations', code: 'self-relation', severity: 'warning', path: d.path, params: { key: d.key ?? '' }, key: d.key });
    else if (d.code === 'frontmatter-invalid') push({ category: 'structure', code: 'invalid-frontmatter', severity: 'error', path: d.path, params: { message: d.message } });
  };
  for (const d of index.diagnostics()) diag(d);

  // ---- relation coherence
  const reg = index.relationTypes;
  const explicit = new Map<string, { type: string; to: string }[]>();
  for (const r of index.allRelations()) if (r.to && r.to !== r.from) (explicit.get(r.from) ?? explicit.set(r.from, []).get(r.from)!).push({ type: r.type, to: r.to });
  for (const [from, list] of explicit) {
    for (const r of list) {
      const inv = reg.inverseOf(r.type);
      // A states X→B while also stating inverse(X)→B (e.g. parent: B and child: B)
      if (inv !== r.type && list.some((o) => o.to === r.to && o.type === inv) && from < r.to) push({ category: 'relations', code: 'relation-contradiction', severity: 'warning', path: from, related: [r.to], params: { a: r.type, b: inv }, key: `${r.type}:${r.to}` });
      // B states the same non-symmetric type back to A (parent↔parent) → incoherent direction
      const sym = inv === r.type;
      if (!sym && from < r.to && (explicit.get(r.to) ?? []).some((o) => o.to === from && o.type === r.type)) push({ category: 'relations', code: 'relation-contradiction', severity: 'warning', path: from, related: [r.to], params: { a: r.type, b: r.type }, key: `mutual:${r.type}:${r.to}` });
    }
  }
  // cycles in directional types (parent, part-of, depends-on, any user type with an inverse)
  const types = new Set<string>();
  for (const l of explicit.values()) for (const r of l) if (reg.inverseOf(r.type) !== r.type) types.add(r.type);
  for (const type of [...types].sort(cmp)) {
    const next = (n: string) => (explicit.get(n) ?? []).filter((r) => r.type === type).map((r) => r.to);
    const state = new Map<string, number>();
    const stack: string[] = [];
    const reported = new Set<string>();
    const visit = (n: string) => {
      state.set(n, 1);
      stack.push(n);
      for (const m of next(n)) {
        if (state.get(m) === 1) {
          const cyc = stack.slice(stack.indexOf(m));
          if (cyc.length > 2) {
            const key = [...cyc].sort(cmp).join('|');
            if (!reported.has(key)) {
              reported.add(key);
              push({ category: 'relations', code: 'relation-cycle', severity: 'warning', path: [...cyc].sort(cmp)[0], related: cyc, params: { type }, key: `${type}:${key}` });
            }
          }
        } else if (!state.has(m)) visit(m);
      }
      stack.pop();
      state.set(n, 2);
    };
    for (const n of [...explicit.keys()].sort(cmp)) if (!state.has(n)) visit(n);
  }

  // ---- duplicates
  const byTitle = new Map<string, string[]>();
  for (const p of paths) {
    const t = normTitle(index.get(p)!.title);
    if (t) (byTitle.get(t) ?? byTitle.set(t, []).get(t)!).push(p);
  }
  const dupPairs = new Set<string>();
  for (const [t, ps] of byTitle) {
    if (ps.length > 1) {
      push({ category: 'duplicates', code: 'duplicate-title', severity: 'warning', path: ps[0], related: ps.slice(1), params: { title: index.get(ps[0])!.title }, key: t });
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) dupPairs.add(`${ps[i]}\u0000${ps[j]}`);
    }
  }
  const owners = new Map<string, string>();
  for (const p of paths) for (const a of [index.get(p)!.title, ...index.get(p)!.aliases]) {
    const k = normTitle(a);
    if (k && !owners.has(k)) owners.set(k, p);
  }
  for (const p of paths) for (const a of index.get(p)!.aliases) {
    const o = owners.get(normTitle(a));
    if (o && o !== p && !dupPairs.has(`${o}\u0000${p}`) && !dupPairs.has(`${p}\u0000${o}`)) push({ category: 'duplicates', code: 'duplicate-alias', severity: 'warning', path: p, related: [o], params: { alias: a }, key: a });
  }
  // probable duplicates: very similar content profile AND similar title (or near-identical content)
  const sample = paths.length > 3000 ? paths.slice(0, 3000) : paths;
  const tokens = new Map(sample.map((p) => [p, new Set(normTitle(index.get(p)!.title).split(' ').filter(Boolean))]));
  const bucket = new Map<string, string[]>();
  for (const p of sample) for (const [t] of (index.get(p)!.terms ?? []).slice(0, 3)) (bucket.get(t) ?? bucket.set(t, []).get(t)!).push(p);
  for (const group of bucket.values()) {
    if (group.length > 60) continue;
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const [a, b] = group[i] < group[j] ? [group[i], group[j]] : [group[j], group[i]];
      const k = `${a}\u0000${b}`;
      if (dupPairs.has(k)) continue;
      if (index.get(a)!.words < 30 || index.get(b)!.words < 30) continue;
      const sim = cosine(index, a, b);
      if (sim < 0.8) continue;
      const ta = tokens.get(a)!;
      const tb = tokens.get(b)!;
      const inter = [...ta].filter((x) => tb.has(x)).length;
      const jac = inter / Math.max(1, ta.size + tb.size - inter);
      if (sim >= 0.93 || (sim >= 0.8 && jac >= 0.5)) {
        dupPairs.add(k);
        push({ category: 'duplicates', code: 'probable-duplicate', severity: 'info', path: a, related: [b], params: { similarity: Math.round(sim * 100) }, key: b });
      }
    }
  }

  // ---- structure
  for (const p of paths) {
    const r = index.get(p)!;
    if (r.words === 0 && r.links.length === 0 && !r.relations.length) push({ category: 'structure', code: 'empty-note', severity: 'info', path: p });
    if (UNTITLED.test(r.title.trim())) push({ category: 'structure', code: 'untitled-note', severity: 'info', path: p });
    if (r.words > 8000) push({ category: 'structure', code: 'oversized-note', severity: 'info', path: p, params: { words: r.words } });
    else if (r.words > 1500 && r.headings.length === 0) push({ category: 'structure', code: 'no-headings', severity: 'info', path: p, params: { words: r.words } });
  }
  const variants = new Map<string, Map<string, number>>();
  for (const { tag, count } of index.tags()) {
    const k = normTag(tag);
    (variants.get(k) ?? variants.set(k, new Map()).get(k)!).set(tag, count);
  }
  for (const [k, m] of variants) if (m.size > 1) push({ category: 'structure', code: 'tag-variants', severity: 'info', path: '', params: { tags: [...m.keys()].sort(cmp) }, key: k });
  const typeByKey = new Map<string, Map<string, string[]>>();
  for (const p of paths) for (const [k, t] of Object.entries(index.get(p)!.propTypes)) {
    const m = typeByKey.get(k) ?? typeByKey.set(k, new Map()).get(k)!;
    (m.get(t) ?? m.set(t, []).get(t)!).push(p);
  }
  for (const [k, m] of typeByKey) {
    if (m.size < 2) continue;
    const sorted = [...m].sort((a, b) => b[1].length - a[1].length);
    for (const [t, ps] of sorted.slice(1)) for (const p of ps.slice(0, 20)) push({ category: 'structure', code: 'property-type-mismatch', severity: 'info', path: p, params: { key: k, type: t, expected: sorted[0][0] }, key: k });
  }

  // ---- stale
  const staleDays = opts.staleDays ?? 365;
  const recentlyTouched = (p: string) => {
    const a = age(p);
    return a >= 0 && a <= 90;
  };
  for (const p of paths) {
    const a = age(p);
    if (a < 0) continue;
    const r = index.get(p)!;
    const status = String(r.props.status ?? '').toLowerCase();
    if (WIP.has(status) && a >= 90) push({ category: 'stale', code: 'stale-status', severity: 'info', path: p, params: { status, days: a } });
    else if (a >= staleDays && index.backlinks(p).some(recentlyTouched)) push({ category: 'stale', code: 'stale-note', severity: 'info', path: p, params: { days: a } });
  }

  // ---- finalize
  const cap = opts.maxPerCode ?? 200;
  const perCode = new Map<string, number>();
  const kept: HealthIssue[] = [];
  let ignored = 0;
  const sevRank = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || cmp(a.code, b.code) || cmp(a.path, b.path) || cmp(a.id, b.id));
  const counts: Record<HealthCategory, number> = { links: 0, relations: 0, duplicates: 0, structure: 0, stale: 0 };
  for (const i of issues) {
    if (opts.ignore?.has(i.id)) {
      ignored++;
      continue;
    }
    counts[i.category]++;
    const n = (perCode.get(i.code) ?? 0) + 1;
    perCode.set(i.code, n);
    if (n <= cap) kept.push(i);
  }
  const live = issues.filter((i) => !opts.ignore?.has(i.id));
  return { generatedAt: opts.now, notes: paths.length, score: scoreOf(live, paths.length), counts, issues: kept, ignored };
}
