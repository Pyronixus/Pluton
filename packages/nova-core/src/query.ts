/**
 * NOVA query language (used by search and table views, identical on server and browser).
 *
 *   word  prefix*  "exact phrase"   AND is implicit; `OR` (uppercase) separates alternatives
 *   -word  -"phrase"  -tag:x        exclusion
 *   tag:x  #x  path:x  title:x  heading:x  alias:x      (value may be "quoted")
 *   [key]  [key:value]  [key!=value]  [key~part]  [key>5]  [key<=2026-01-31]   frontmatter properties
 */
export type TextField = 'title' | 'path' | 'headings' | 'tags' | 'aliases';
export type PropOp = 'exists' | 'eq' | 'ne' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte';

export type Clause =
  | { kind: 'text'; text: string; neg: boolean; phrase: boolean; field?: TextField }
  | { kind: 'prop'; key: string; op: PropOp; value: string; neg: boolean };

export interface ParsedQuery {
  /** Union of alternatives; each alternative is an AND of clauses. */
  alternatives: Clause[][];
}

const FIELD_MAP: Record<string, TextField> = {
  tag: 'tags',
  tags: 'tags',
  title: 'title',
  path: 'path',
  heading: 'headings',
  alias: 'aliases',
  aliases: 'aliases',
};

const OP_MAP: Record<string, PropOp> = {
  ':': 'eq',
  '=': 'eq',
  '!=': 'ne',
  '~': 'contains',
  '>': 'gt',
  '>=': 'gte',
  '<': 'lt',
  '<=': 'lte',
};

function parseProp(inner: string, neg: boolean): Clause | null {
  const m = /^\s*([^:=!<>~\s][^:=!<>~]*?)\s*(?:(>=|<=|!=|[:=><~])\s*(.*?))?\s*$/.exec(inner);
  if (!m) return null;
  const key = m[1];
  if (!m[2]) return { kind: 'prop', key, op: 'exists', value: '', neg };
  return { kind: 'prop', key, op: OP_MAP[m[2]], value: m[3] ?? '', neg };
}

export function parseQuery(query: string): ParsedQuery {
  const alternatives: Clause[][] = [[]];
  const push = (c: Clause | null) => {
    if (c) alternatives[alternatives.length - 1].push(c);
  };
  const s = query;
  let i = 0;
  const n = s.length;
  const readQuoted = (): string => {
    // s[i] === '"'
    const end = s.indexOf('"', i + 1);
    const v = end === -1 ? s.slice(i + 1) : s.slice(i + 1, end);
    i = end === -1 ? n : end + 1;
    return v;
  };
  while (i < n) {
    if (/\s/.test(s[i])) {
      i++;
      continue;
    }
    let neg = false;
    if (s[i] === '-' && i + 1 < n && !/\s/.test(s[i + 1])) {
      neg = true;
      i++;
    }
    if (s[i] === '[') {
      const end = s.indexOf(']', i);
      const inner = end === -1 ? s.slice(i + 1) : s.slice(i + 1, end);
      i = end === -1 ? n : end + 1;
      push(parseProp(inner, neg));
      continue;
    }
    if (s[i] === '"') {
      const text = readQuoted().trim();
      if (text) push({ kind: 'text', text, neg, phrase: true });
      continue;
    }
    const fm = /^(\w+):/.exec(s.slice(i, i + 24));
    if (fm && FIELD_MAP[fm[1].toLowerCase()]) {
      i += fm[0].length;
      let value: string;
      let phrase = false;
      if (s[i] === '"') {
        value = readQuoted();
        phrase = /\s/.test(value);
      } else {
        const st = i;
        while (i < n && !/\s/.test(s[i])) i++;
        value = s.slice(st, i);
      }
      const field = FIELD_MAP[fm[1].toLowerCase()];
      if (field === 'tags') value = value.replace(/^#/, '');
      value = value.trim();
      if (value) push({ kind: 'text', text: value, neg, phrase, field });
      continue;
    }
    const st = i;
    while (i < n && !/\s/.test(s[i])) i++;
    const tok = s.slice(st, i);
    if (!neg && tok === 'OR') {
      if (alternatives[alternatives.length - 1].length) alternatives.push([]);
      continue;
    }
    if (tok.length > 1 && tok[0] === '#') push({ kind: 'text', text: tok.slice(1), neg, phrase: false, field: 'tags' });
    else if (tok) push({ kind: 'text', text: tok, neg, phrase: false });
  }
  return { alternatives: alternatives.filter((a) => a.length) };
}

/** Positive free-text terms (for highlighting). Operators, exclusions and property filters are dropped. */
export function queryTerms(query: string): string[] {
  const out: string[] = [];
  for (const alt of parseQuery(query).alternatives) {
    for (const c of alt) {
      if (c.kind === 'text' && !c.neg && c.text.length >= 2) out.push(c.text);
    }
  }
  return [...new Set(out)];
}

const num = (v: string): number | null => {
  const t = v.trim();
  return t !== '' && Number.isFinite(Number(t)) ? Number(t) : null;
};

function scalars(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.flatMap(scalars);
  if (typeof v === 'object') return [];
  return [String(v)];
}

/** Evaluate a property clause against a note's stored frontmatter values. */
export function matchProp(props: Record<string, unknown>, c: Extract<Clause, { kind: 'prop' }>): boolean {
  const key = Object.keys(props).find((k) => k.toLowerCase() === c.key.toLowerCase());
  const vals = key === undefined ? [] : scalars(props[key]).map((x) => x.trim());
  let ok: boolean;
  const want = c.value.trim().toLowerCase();
  switch (c.op) {
    case 'exists':
      ok = vals.some((v) => v !== '');
      break;
    case 'eq':
      ok = vals.some((v) => v.toLowerCase() === want);
      break;
    case 'ne':
      ok = vals.length > 0 && !vals.some((v) => v.toLowerCase() === want);
      break;
    case 'contains':
      ok = vals.some((v) => v.toLowerCase().includes(want));
      break;
    default: {
      const wn = num(c.value);
      ok = vals.some((v) => {
        const vn = num(v);
        const [a, b] = wn !== null && vn !== null ? [vn, wn] : [v.toLowerCase(), want];
        return c.op === 'gt' ? a > b : c.op === 'gte' ? a >= b : c.op === 'lt' ? a < b : a <= b;
      });
    }
  }
  return c.neg ? !ok : ok;
}
