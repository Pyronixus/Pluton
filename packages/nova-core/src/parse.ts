import { parseFrontmatter } from './frontmatter.js';
import { normalizeRelationType, RESERVED_KEYS } from './relations.js';
import { baseName, maskCode, stripNoteExt } from './text.js';
import type { Diagnostic, ParsedNote, PropType, RawRelation } from './types.js';

const WIKILINK_RE = /!?\[\[([^\]\n]+?)\]\]/g;
/** `#tag` preceded by start/whitespace; Unicode letters/digits/marks, `_`, `-`, nested `/`. */
const TAG_RE = /(?:^|\s)#([\p{L}\p{N}\p{M}_\-/]+)/gu;
const HEADING_RE = /^#{1,6}\s+(.+?)\s*$/gm;
const SNIPPET_LEN = 280;

/** `[[Target|alias#heading]]` inner text → bare target ('' if none). */
export function linkTarget(inner: string): string {
  return inner.split('|')[0].split('#')[0].trim();
}

/** Normalize a link target to the form used for note-name lookups. */
export function linkKey(target: string): string {
  return stripNoteExt(target.trim().replace(/^\/+/, '')).toLowerCase();
}

function inferPropType(key: string, v: unknown): PropType {
  if (key === 'tags' || key === 'aliases' || key === 'cssclasses') return 'list';
  if (Array.isArray(v)) return 'list';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'checkbox';
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return 'datetime';
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'date';
  }
  return 'text';
}

/** Flatten a frontmatter value into its string leaves (arrays flattened, objects skipped). */
function stringLeaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) stringLeaves(x, out);
  return out;
}

function toStringList(v: unknown, splitCommas: boolean): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => (x === null || x === undefined ? [] : [String(x)])).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return (splitCommas ? v.split(/[,]+/) : [v]).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'number') return [String(v)];
  return [];
}

function extractTags(maskedBody: string, fm: Record<string, unknown>): string[] {
  const tags = new Set<string>();
  for (const m of maskedBody.matchAll(TAG_RE)) {
    const t = m[1].replace(/\/+$/, '');
    if (t && /[^\p{N}]/u.test(t)) tags.add(t); // "#2024" is not a tag
  }
  const raw = fm.tags ?? fm.tag;
  const list = typeof raw === 'string' ? raw.split(/[,\s]+/) : toStringList(raw, false);
  for (const t of list) {
    const c = t.trim().replace(/^#/, '');
    if (c) tags.add(c);
  }
  return [...tags];
}

function extractRelations(path: string, fm: Record<string, unknown>, diagnostics: Diagnostic[]): RawRelation[] {
  const out: RawRelation[] = [];
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(fm)) {
    if (RESERVED_KEYS.has(key.toLowerCase())) continue;
    if (Array.isArray(value) && value.some((x) => Array.isArray(x))) {
      diagnostics.push({
        code: 'unquoted-wikilink',
        path,
        key,
        message: `"${key}": unquoted [[wikilink]] is read by YAML as a nested list; write "[[Note]]" with quotes`,
      });
      continue;
    }
    const targets: string[] = [];
    for (const s of stringLeaves(value)) {
      for (const m of s.matchAll(WIKILINK_RE)) {
        const t = linkTarget(m[1]);
        if (t) targets.push(t);
      }
    }
    if (!targets.length) continue;
    const type = normalizeRelationType(key);
    if (!type) {
      diagnostics.push({
        code: 'invalid-relation-type',
        path,
        key,
        message: `"${key}" cannot be used as a relation type (use lowercase letters, digits and hyphens)`,
      });
      continue;
    }
    for (const target of targets) {
      const k = `${type}\u0000${target.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ type, target, key });
    }
  }
  return out;
}

/** Parse a Markdown note into everything NOVA indexes. Pure; never throws. */
export function parseNote(path: string, source: string): ParsedNote {
  const diagnostics: Diagnostic[] = [];
  const fmr = parseFrontmatter(source);
  if (fmr.error) diagnostics.push({ code: 'frontmatter-invalid', path, message: fmr.error });
  const fm = fmr.data;
  const body = fmr.body;
  const masked = maskCode(body);

  const links = new Set<string>();
  for (const m of masked.matchAll(WIKILINK_RE)) {
    const t = linkTarget(m[1]);
    if (t) links.add(t);
  }
  const relations = extractRelations(path, fm, diagnostics);
  // Frontmatter wikilinks are real links too (graph, backlinks), as in other editors.
  for (const r of relations) links.add(r.target);
  for (const s of Object.entries(fm).flatMap(([k, v]) => (RESERVED_KEYS.has(k.toLowerCase()) ? [] : stringLeaves(v)))) {
    for (const m of s.matchAll(WIKILINK_RE)) {
      const t = linkTarget(m[1]);
      if (t) links.add(t);
    }
  }

  const headings: string[] = [];
  for (const m of masked.matchAll(HEADING_RE)) headings.push(m[1]);

  const propTypes: Record<string, PropType> = {};
  for (const [k, v] of Object.entries(fm)) propTypes[k] = inferPropType(k, v);

  const fmTitle = typeof fm.title === 'string' && fm.title.trim() ? fm.title : undefined;
  const aliases = [...new Set(toStringList(fm.aliases ?? fm.alias, true))];

  return {
    path,
    title: fmTitle ?? stripNoteExt(baseName(path)),
    aliases,
    tags: extractTags(masked, fm),
    links: [...links],
    relations,
    headings,
    frontmatter: fm,
    propTypes,
    body,
    snippet: body.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_LEN),
    diagnostics,
  };
}
