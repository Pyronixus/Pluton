import type { Diagnostic } from './types.js';

/** Version of `.pluton/nova.json`. Newer files are rejected (older app must not misread them). */
export const NOVA_CONFIG_VERSION = 1;

export interface RelationTypeDef {
  name: string;
  /** Name of the inverse relation (shown on the target note). */
  inverse?: string;
  /** Same type in both directions (e.g. "related"). */
  symmetric?: boolean;
  label?: string;
  description?: string;
}

export interface NovaConfig {
  version: number;
  relationTypes: RelationTypeDef[];
}

export const BUILTIN_RELATION_TYPES: readonly RelationTypeDef[] = [
  { name: 'parent', inverse: 'child' },
  { name: 'child', inverse: 'parent' },
  { name: 'related', symmetric: true },
  { name: 'depends-on', inverse: 'required-by' },
  { name: 'required-by', inverse: 'depends-on' },
  { name: 'part-of', inverse: 'has-part' },
  { name: 'has-part', inverse: 'part-of' },
  { name: 'supports', inverse: 'supported-by' },
  { name: 'supported-by', inverse: 'supports' },
  { name: 'contradicts', symmetric: true },
  { name: 'cites', inverse: 'cited-by' },
  { name: 'cited-by', inverse: 'cites' },
];

/** Frontmatter keys that never define relations (Obsidian/Markdown conventions). */
export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  'tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass', 'title', 'publish', 'permalink',
]);

const TYPE_RE = /^[a-z][a-z0-9-]{0,39}$/;

/** Normalize a frontmatter key into a relation type, or null if it is not a valid name. */
export function normalizeRelationType(key: string): string | null {
  const t = key.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return TYPE_RE.test(t) ? t : null;
}

export class RelationRegistry {
  private defs = new Map<string, RelationTypeDef>();

  constructor(extra: readonly RelationTypeDef[] = []) {
    for (const d of BUILTIN_RELATION_TYPES) this.defs.set(d.name, d);
    for (const d of extra) {
      if (this.defs.has(d.name)) continue; // built-ins are not redefinable
      this.defs.set(d.name, d);
      // Auto-declare the reverse side so inverse lookups are symmetric.
      if (d.inverse && !this.defs.has(d.inverse)) this.defs.set(d.inverse, { name: d.inverse, inverse: d.name });
    }
  }

  get(name: string): RelationTypeDef | undefined {
    return this.defs.get(name);
  }

  /** Type to display on the TARGET note for a relation of `name` written on the source. */
  inverseOf(name: string): string {
    const d = this.defs.get(name);
    if (!d) return name;
    if (d.symmetric) return name;
    return d.inverse ?? name;
  }

  all(): RelationTypeDef[] {
    return [...this.defs.values()];
  }
}

/**
 * Validate the content of `.pluton/nova.json`. Never throws; invalid entries are dropped
 * and reported so the caller can surface them. Unknown future versions are rejected whole.
 */
export function parseNovaConfig(json: unknown): { config: NovaConfig; errors: Diagnostic[] } {
  const errors: Diagnostic[] = [];
  const empty: NovaConfig = { version: NOVA_CONFIG_VERSION, relationTypes: [] };
  const err = (message: string) => errors.push({ code: 'config-invalid', path: '.pluton/nova.json', message });

  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    err('nova.json must be a JSON object');
    return { config: empty, errors };
  }
  const o = json as Record<string, unknown>;
  const version = o.version === undefined ? NOVA_CONFIG_VERSION : o.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    err('"version" must be a positive integer');
    return { config: empty, errors };
  }
  if (version > NOVA_CONFIG_VERSION) {
    err(`nova.json version ${version} is newer than supported (${NOVA_CONFIG_VERSION}); ignored`);
    return { config: empty, errors };
  }
  const out: RelationTypeDef[] = [];
  const raw = o.relationTypes;
  if (raw !== undefined && !Array.isArray(raw)) err('"relationTypes" must be an array');
  const seen = new Set<string>(BUILTIN_RELATION_TYPES.map((d) => d.name));
  for (const [i, item] of (Array.isArray(raw) ? raw : []).entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      err(`relationTypes[${i}] must be an object`);
      continue;
    }
    const d = item as Record<string, unknown>;
    const name = typeof d.name === 'string' ? normalizeRelationType(d.name) : null;
    if (!name || name !== d.name) {
      err(`relationTypes[${i}].name must match ${TYPE_RE} (lowercase, digits, hyphens)`);
      continue;
    }
    if (seen.has(name)) {
      err(`relationTypes[${i}].name "${name}" is already defined (built-in types cannot be redefined)`);
      continue;
    }
    let inverse: string | undefined;
    if (d.inverse !== undefined) {
      const inv = typeof d.inverse === 'string' ? normalizeRelationType(d.inverse) : null;
      if (!inv || inv !== d.inverse || inv === name) {
        err(`relationTypes[${i}].inverse is invalid`);
        continue;
      }
      inverse = inv;
    }
    seen.add(name);
    const def: RelationTypeDef = { name };
    if (inverse) def.inverse = inverse;
    if (d.symmetric === true) def.symmetric = true;
    if (typeof d.label === 'string') def.label = d.label;
    if (typeof d.description === 'string') def.description = d.description;
    out.push(def);
  }
  return { config: { version, relationTypes: out }, errors };
}
