/**
 * Visual language of relation types — the ONE place that decides how a type looks, shared by the
 * local graph (SVG) and the global graph (Pixi). Relations themselves always come from NOVA.
 */
export type RelFamily = 'hierarchy' | 'dependency' | 'related' | 'evidence' | 'conflict' | 'citation' | 'custom' | 'link';

const FAMILY_OF: Record<string, RelFamily> = {
  parent: 'hierarchy',
  child: 'hierarchy',
  'part-of': 'hierarchy',
  'has-part': 'hierarchy',
  'depends-on': 'dependency',
  'required-by': 'dependency',
  related: 'related',
  supports: 'evidence',
  'supported-by': 'evidence',
  contradicts: 'conflict',
  cites: 'citation',
  'cited-by': 'citation',
};

/** Stroke patterns (SVG dasharray, px). Distinct per family so colour is never the only cue. */
const DASH: Record<RelFamily, number[]> = {
  hierarchy: [],
  dependency: [7, 4],
  related: [1.5, 3.5],
  evidence: [],
  conflict: [8, 3, 1.5, 3],
  citation: [3, 3],
  custom: [],
  link: [],
};
const WIDTH: Record<RelFamily, number> = {
  hierarchy: 2.2,
  dependency: 1.8,
  related: 1.8,
  evidence: 1.4,
  conflict: 1.8,
  citation: 1.6,
  custom: 1.6,
  link: 1.1,
};

export interface RelStyle {
  family: RelFamily;
  /** CSS custom property holding the colour (resolved per theme). */
  cssVar: string;
  /** `var(--…)` ready for inline styles. */
  color: string;
  dash: number[];
  /** SVG `stroke-dasharray` value ('' = solid). */
  dasharray: string;
  width: number;
}

function hash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h;
}

/** Style of a relation type; `undefined` (a plain link) gets the neutral link style. */
export function relationStyle(type?: string): RelStyle {
  const family: RelFamily = !type ? 'link' : (FAMILY_OF[type] ?? 'custom');
  const cssVar =
    family === 'link' ? '--rel-link' : family === 'custom' ? `--rel-custom-${(hash(type!) % 6) + 1}` : `--rel-${family}`;
  const dash = DASH[family];
  return { family, cssVar, color: `var(${cssVar})`, dash, dasharray: dash.join(' '), width: WIDTH[family] };
}

/** Resolved colour (e.g. "#6cb2ff") of a style under the current theme — for canvas/WebGL renderers. */
export function resolveColor(style: RelStyle, el: Element = document.documentElement): string {
  return getComputedStyle(el).getPropertyValue(style.cssVar).trim() || '#7388a3';
}

/** Every distinct style key in a set of edge types, in a stable display order (links last). */
export function sortTypes(types: Iterable<string>): string[] {
  const order = Object.keys(FAMILY_OF);
  return [...new Set(types)].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || a.localeCompare(b);
  });
}
