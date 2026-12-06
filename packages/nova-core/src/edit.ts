import { parseDocument, isMap, isSeq, YAMLSeq, Document } from 'yaml';
import { parseNote } from './parse.js';
import { splitFrontmatter } from './frontmatter.js';

/** Pure, deterministic content transforms. They never write anything: callers preview, confirm, then save. */
export type EditResult = { ok: true; content: string; changed: boolean } | { ok: false; reason: 'frontmatter-invalid' | 'inline-tag' | 'invalid-input' };

const same = (a: string, b: string): EditResult => ({ ok: true, content: b, changed: a !== b });

/** Add `[[title]]` under a "## Related" section (created when missing). Idempotent. */
export function addRelatedLink(content: string, title: string): string {
  if (content.includes(`[[${title}]]`)) return content;
  const item = `- [[${title}]]`;
  const m = /^## Related[ \t]*$/m.exec(content);
  if (!m) return `${content.replace(/\n*$/, '\n')}\n## Related\n${item}\n`;
  const after = content.slice(m.index + m[0].length);
  const next = /\n#{1,6}\s/.exec(after);
  const end = m.index + m[0].length + (next ? next.index : after.length);
  const head = content.slice(0, end).replace(/\n*$/, '\n');
  return `${head}${item}\n${content.slice(end).replace(/^\n*/, next ? '\n' : '')}`;
}

/** Append text at the end of the body (separated by a blank line). Idempotent when `text` is already the last block. */
export function appendText(content: string, text: string): EditResult {
  const t = text.replace(/\s+$/, '');
  if (!t) return { ok: false, reason: 'invalid-input' };
  if (content.replace(/\s+$/, '').endsWith(t)) return same(content, content);
  return same(content, `${content.replace(/\s*$/, content.trim() ? '\n\n' : '')}${t}\n`);
}

function withFrontmatter(content: string, edit: (doc: Document.Parsed | Document) => boolean | void): EditResult {
  const { raw, body, has } = splitFrontmatter(content);
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const nl = content.includes('\r\n') ? '\r\n' : '\n';
  const doc = has && raw.trim() ? parseDocument(raw) : new Document({});
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) return { ok: false, reason: 'frontmatter-invalid' };
  if (!doc.contents) doc.contents = doc.createNode({}) as never;
  if (edit(doc) === false) return same(content, content);
  const yaml = doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\n$/, '').replace(/\n/g, nl);
  const rest = has ? body : content;
  return same(content, `${bom}---${nl}${yaml}${nl}---${nl}${has ? '' : rest.startsWith('\n') ? '' : ''}${rest}`.replace(/^\uFEFF{2}/, '\uFEFF'));
}

const cleanTag = (t: string) => t.trim().replace(/^#/, '');

function listOf(doc: Document, key: string): string[] {
  const v = doc.get(key, true);
  if (isSeq(v)) return v.items.map((i) => String((i as { value?: unknown }).value ?? i));
  const s = doc.get(key);
  if (typeof s === 'string') return s.split(/[,\s]+/).filter(Boolean);
  return [];
}

function setList(doc: Document, key: string, values: string[]) {
  const seq = new YAMLSeq();
  for (const v of values) seq.items.push(doc.createNode(v) as never);
  seq.flow = values.length <= 6 && values.every((v) => v.length < 24);
  doc.set(key, seq);
}

/** Add a tag to the frontmatter `tags` list (no-op when the note already has it anywhere). */
export function addTag(content: string, tag: string): EditResult {
  const t = cleanTag(tag);
  if (!t || /\s/.test(t)) return { ok: false, reason: 'invalid-input' };
  if (parseNote('x.md', content).tags.includes(t)) return same(content, content);
  return withFrontmatter(content, (doc) => setList(doc, 'tags', [...listOf(doc, 'tags').map(cleanTag), t]));
}

/** Remove a tag from the frontmatter `tags` list. Tags written inline in the text are never touched. */
export function removeTag(content: string, tag: string): EditResult {
  const t = cleanTag(tag);
  const note = parseNote('x.md', content);
  if (!note.tags.includes(t)) return same(content, content);
  const { raw } = splitFrontmatter(content);
  const fm = raw ? parseDocument(raw) : null;
  const inFm = fm && !fm.errors.length ? (isSeq(fm.get('tags', true)) || typeof fm.get('tags') === 'string' ? listOf(fm as Document, 'tags').map(cleanTag).includes(t) : false) : false;
  if (!inFm) return { ok: false, reason: 'inline-tag' };
  return withFrontmatter(content, (doc) => {
    const rest = listOf(doc, 'tags').map(cleanTag).filter((x) => x !== t);
    if (rest.length) setList(doc, 'tags', rest);
    else doc.delete('tags');
  });
}

export type PropValue = string | number | boolean | string[];

/** Set a frontmatter property. An existing value is kept unless `overwrite` is true. */
export function setProperty(content: string, key: string, value: PropValue, opts: { overwrite?: boolean } = {}): EditResult {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_ -]*$/u.test(key)) return { ok: false, reason: 'invalid-input' };
  return withFrontmatter(content, (doc) => {
    if (doc.has(key) && !opts.overwrite) return false;
    if (JSON.stringify(doc.toJS()[key]) === JSON.stringify(value)) return false;
    doc.set(key, Array.isArray(value) ? doc.createNode(value) : value);
  });
}

/** Declare a typed relation (`type: "[[Target]]"`). Several targets become a list. Idempotent. */
export function addRelation(content: string, type: string, target: string): EditResult {
  if (!/^[a-z][a-z0-9-]*$/.test(type) || !target.trim() || /[\[\]|]/.test(target)) return { ok: false, reason: 'invalid-input' };
  const link = `[[${target.trim()}]]`;
  return withFrontmatter(content, (doc) => {
    const cur = doc.get(type, true);
    const existing = isSeq(cur) ? cur.items.map((i) => String((i as { value?: unknown }).value ?? i)) : typeof doc.get(type) === 'string' ? [String(doc.get(type))] : [];
    if (existing.includes(link)) return false;
    if (!existing.length) doc.set(type, link);
    else setList(doc, type, [...existing, link]);
  });
}

export interface ChangePreview {
  /** 1-based line where the change starts. */
  line: number;
  removed: string[];
  added: string[];
}

/** Minimal line diff (common prefix/suffix trimmed) for confirmation dialogs. */
export function previewChange(before: string, after: string): ChangePreview {
  const a = before.split('\n');
  const b = after.split('\n');
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { line: s + 1, removed: a.slice(s, a.length - e).slice(0, 40), added: b.slice(s, b.length - e).slice(0, 40) };
}
