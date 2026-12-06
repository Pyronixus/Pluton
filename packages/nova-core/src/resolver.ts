import { baseName, cmp, stripNoteExt } from './text.js';

const depth = (p: string) => p.split('/').length;

/** Shortest path wins, then lexicographic: identical on server and browser. */
function best(paths: Iterable<string>): string | undefined {
  let out: string | undefined;
  for (const p of paths) {
    if (out === undefined || depth(p) < depth(out) || (depth(p) === depth(out) && cmp(p, out) < 0)) out = p;
  }
  return out;
}

/**
 * Resolves wikilink targets to note paths.
 * Order: full path > partial path (suffix) > note name > frontmatter alias.
 * Ambiguity is resolved deterministically (shortest path, then alphabetical).
 */
export class LinkResolver {
  private byPathKey = new Map<string, string>(); // "folder/note" (lower, no ext) -> path
  private byName = new Map<string, Set<string>>(); // "note" (lower) -> paths
  private byAlias = new Map<string, Set<string>>(); // alias (lower) -> paths
  private aliasesOf = new Map<string, string[]>();
  private cache = new Map<string, string | null>();

  add(path: string, aliases: readonly string[] = []): void {
    this.remove(path);
    this.byPathKey.set(stripNoteExt(path).toLowerCase(), path);
    const name = stripNoteExt(baseName(path)).toLowerCase();
    (this.byName.get(name) ?? this.byName.set(name, new Set()).get(name)!).add(path);
    const al = aliases.map((a) => a.trim().toLowerCase()).filter(Boolean);
    this.aliasesOf.set(path, al);
    for (const a of al) (this.byAlias.get(a) ?? this.byAlias.set(a, new Set()).get(a)!).add(path);
    this.cache.clear();
  }

  remove(path: string): void {
    const key = stripNoteExt(path).toLowerCase();
    if (this.byPathKey.get(key) === path) this.byPathKey.delete(key);
    const name = stripNoteExt(baseName(path)).toLowerCase();
    const set = this.byName.get(name);
    if (set) {
      set.delete(path);
      if (!set.size) this.byName.delete(name);
    }
    for (const a of this.aliasesOf.get(path) ?? []) {
      const s = this.byAlias.get(a);
      if (s) {
        s.delete(path);
        if (!s.size) this.byAlias.delete(a);
      }
    }
    this.aliasesOf.delete(path);
    this.cache.clear();
  }

  resolve(target: string): string | undefined {
    const t = stripNoteExt(target.trim().replace(/^\/+/, '')).toLowerCase();
    if (!t) return undefined;
    const hit = this.cache.get(t);
    if (hit !== undefined) return hit ?? undefined;
    const r = this.compute(t);
    this.cache.set(t, r ?? null);
    return r;
  }

  private compute(t: string): string | undefined {
    if (t.includes('/')) {
      const exact = this.byPathKey.get(t);
      if (exact) return exact;
      const name = t.slice(t.lastIndexOf('/') + 1);
      const suffix = '/' + t;
      const cands = [...(this.byName.get(name) ?? [])].filter((p) => ('/' + stripNoteExt(p).toLowerCase()).endsWith(suffix));
      return best(cands);
    }
    const byName = this.byName.get(t);
    if (byName?.size) return best(byName);
    const byAlias = this.byAlias.get(t);
    return byAlias?.size ? best(byAlias) : undefined;
  }

  has(path: string): boolean {
    return this.aliasesOf.has(path);
  }
}
