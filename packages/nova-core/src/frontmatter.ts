import { parse as parseYaml } from 'yaml';

const FM_RE = /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export interface FrontmatterResult {
  data: Record<string, unknown>;
  body: string;
  /** Raw YAML text ('' when no frontmatter block). */
  raw: string;
  /** Set when a block exists but is not valid YAML / not a mapping. */
  error?: string;
}

/** Split `---` frontmatter from the body without parsing it. */
export function splitFrontmatter(source: string): { raw: string; body: string; has: boolean } {
  const m = FM_RE.exec(source);
  if (!m) return { raw: '', body: source, has: false };
  return { raw: m[1] ?? '', body: source.slice(m[0].length), has: true };
}

/** Parse frontmatter (YAML 1.2 core schema; dates stay strings). Never throws. */
export function parseFrontmatter(source: string): FrontmatterResult {
  const { raw, body, has } = splitFrontmatter(source);
  if (!has) return { data: {}, body, raw: '' };
  try {
    const v = parseYaml(raw);
    if (v === null || v === undefined) return { data: {}, body, raw };
    if (typeof v !== 'object' || Array.isArray(v)) {
      return { data: {}, body, raw, error: 'Frontmatter must be a YAML mapping' };
    }
    return { data: v as Record<string, unknown>, body, raw };
  } catch (e) {
    return { data: {}, body, raw, error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}
