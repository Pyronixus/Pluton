import MiniSearch from 'minisearch';
import { parseNote, linkKey } from './parse.js';
import { RelationRegistry, type RelationTypeDef } from './relations.js';
import { LinkResolver } from './resolver.js';
import { matchesInBody } from './searchutil.js';
import { matchProp, parseQuery, queryTerms as extractTerms, type Clause, type ParsedQuery } from './query.js';
import { splitFrontmatter } from './frontmatter.js';
import { baseName, cmp, stripNoteExt } from './text.js';
import { countWords, noteTermProfile } from './terms.js';
import {
  NOVA_SCHEMA_VERSION,
  type Diagnostic,
  type GraphData,
  type GraphEdge,
  type GraphNode,
  type GraphOptions,
  type LocalGraph,
  type LocalGraphNode,
  type LocalGraphOptions,
  type NoteMatches,
  type NoteRecord,
  type ParsedNote,
  type PropType,
  type Relation,
  type SearchHit,
  type TableOptions,
  type TableResult,
  type TableRow,
} from './types.js';

export interface NovaOptions {
  /** Keep every note's source text in memory (browser worker). Enables mentions() and move() without content. */
  keepSources?: boolean;
  fuzzy?: number;
  prefix?: boolean;
  /** Also index frontmatter values (except tags/aliases, indexed separately). */
  indexFrontmatter?: boolean;
  relationTypes?: readonly RelationTypeDef[];
}

interface SearchDoc {
  id: string;
  title: string;
  aliases: string;
  headings: string;
  tags: string;
  path: string;
  meta: string;
  body: string;
}

export interface NovaSnapshot {
  schemaVersion: number;
  records: NoteRecord[];
  mini: unknown;
}

const FIELDS = ['title', 'aliases', 'headings', 'tags', 'path', 'meta', 'body'];
const BOOST = { title: 4, aliases: 3, headings: 2, tags: 3 };
const MAX_BODY = 100_000;
const MAX_PHRASE_CANDIDATES = 400;
const ATTACHMENT_RE =
  /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif|pdf|mp4|webm|mov|mkv|mp3|wav|ogg|m4a|flac|zip|docx?|xlsx?|pptx?)$/i;
const MD_RE = /\.(md|markdown)$/i;

function newMini(): MiniSearch<SearchDoc> {
  return new MiniSearch<SearchDoc>({
    fields: FIELDS,
    storeFields: ['title', 'path'],
    // Auto-vacuum has crashed on very large vaults (deferred task); the index is cheap to rebuild.
    autoVacuum: false,
  });
}

/**
 * NovaIndex — the single knowledge index, used verbatim by the server and the browser worker.
 * It is DERIVED data: it can always be rebuilt from the Markdown files.
 */
export class NovaIndex {
  private opts: Required<Pick<NovaOptions, 'keepSources' | 'fuzzy' | 'prefix' | 'indexFrontmatter'>>;
  private registry: RelationRegistry;
  private resolver = new LinkResolver();
  private mini = newMini();
  private records = new Map<string, NoteRecord>();
  private sources = new Map<string, string>();
  private reverse: Map<string, Set<string>> | null = null;
  private relReverse: Map<string, Relation[]> | null = null;

  constructor(options: NovaOptions = {}) {
    this.opts = {
      keepSources: options.keepSources ?? false,
      fuzzy: options.fuzzy ?? 0.2,
      prefix: options.prefix ?? true,
      indexFrontmatter: options.indexFrontmatter ?? true,
    };
    this.registry = new RelationRegistry(options.relationTypes ?? []);
  }

  /** Update runtime options. `indexFrontmatter` only affects notes indexed afterwards. */
  configure(patch: Partial<NovaOptions>): void {
    if (patch.fuzzy !== undefined) this.opts.fuzzy = patch.fuzzy;
    if (patch.prefix !== undefined) this.opts.prefix = patch.prefix;
    if (patch.indexFrontmatter !== undefined) this.opts.indexFrontmatter = patch.indexFrontmatter;
    if (patch.relationTypes) {
      this.registry = new RelationRegistry(patch.relationTypes);
      this.relReverse = null;
    }
  }

  get relationTypes(): RelationRegistry {
    return this.registry;
  }

  // ---- mutation ---------------------------------------------------------

  /** Index (or re-index) one Markdown note. Non-Markdown paths are ignored. */
  upsert(path: string, source: string, mtime = 0): ParsedNote | null {
    if (!MD_RE.test(path)) return null;
    const note = parseNote(path, source);
    this.drop(path);
    const rec: NoteRecord = {
      path,
      title: note.title,
      aliases: note.aliases,
      tags: note.tags,
      links: note.links,
      relations: note.relations,
      headings: note.headings,
      propTypes: note.propTypes,
      props: sanitizeProps(note.frontmatter),
      snippet: note.snippet,
      terms: noteTermProfile(note.title, note.headings, note.tags, note.body),
      words: countWords(note.body),
      diagnostics: note.diagnostics,
      mtime,
    };
    this.records.set(path, rec);
    this.resolver.add(path, note.aliases);
    this.mini.add(this.toDoc(note));
    if (this.opts.keepSources) this.sources.set(path, source);
    this.invalidate();
    return note;
  }

  /** Remove a note, or (with `{ prefix: true }`) every note under a folder. */
  remove(path: string, opts: { prefix?: boolean } = {}): void {
    const targets = opts.prefix
      ? [...this.records.keys()].filter((p) => p === path || p.startsWith(path + '/'))
      : [path];
    for (const p of targets) this.drop(p);
    this.invalidate();
  }

  /**
   * Move a note or folder. Reads the stored source (needs `keepSources`) unless the host
   * re-upserts the moved files itself (server: it reads them from disk).
   */
  move(from: string, to: string): void {
    if (!this.opts.keepSources) return;
    const prefix = from + '/';
    for (const p of [...this.records.keys()]) {
      if (p !== from && !p.startsWith(prefix)) continue;
      const src = this.sources.get(p);
      const mtime = this.records.get(p)?.mtime ?? 0;
      this.drop(p);
      if (src !== undefined) this.upsert(p === from ? to : `${to}/${p.slice(prefix.length)}`, src, mtime);
    }
    this.invalidate();
  }

  clear(): void {
    this.mini = newMini();
    this.records.clear();
    this.sources.clear();
    this.resolver = new LinkResolver();
    this.invalidate();
  }

  private drop(path: string): void {
    if (this.mini.has(path)) this.mini.discard(path);
    this.records.delete(path);
    this.sources.delete(path);
    this.resolver.remove(path);
  }

  private rev = 0;
  /** Increases on every mutation; derived models cache against it. */
  get revision(): number {
    return this.rev;
  }

  private invalidate(): void {
    this.rev++;
    this.reverse = null;
    this.relReverse = null;
  }

  private toDoc(note: ParsedNote): SearchDoc {
    let meta = '';
    if (this.opts.indexFrontmatter) {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(note.frontmatter)) {
        if (k === 'tags' || k === 'aliases' || k === 'title') continue;
        collectText(v, parts);
      }
      meta = parts.join(' ');
    }
    return {
      id: note.path,
      title: note.title,
      aliases: note.aliases.join(' '),
      headings: note.headings.join(' '),
      tags: note.tags.join(' '),
      path: note.path,
      meta,
      body: note.body.length > MAX_BODY ? note.body.slice(0, MAX_BODY) : note.body,
    };
  }

  // ---- inspection -------------------------------------------------------

  get size(): number {
    return this.records.size;
  }
  has(path: string): boolean {
    return this.records.has(path);
  }
  get(path: string): NoteRecord | undefined {
    return this.records.get(path);
  }
  paths(): string[] {
    return [...this.records.keys()].sort(cmp);
  }
  /** Modification stamp supplied at upsert time, for host-side reconciliation. */
  mtimes(): Map<string, number> {
    return new Map([...this.records].map(([p, r]) => [p, r.mtime]));
  }

  // ---- links ------------------------------------------------------------

  resolve(target: string): string | undefined {
    return this.resolver.resolve(target);
  }

  private reverseLinks(): Map<string, Set<string>> {
    if (this.reverse) return this.reverse;
    const rev = new Map<string, Set<string>>();
    for (const [src, rec] of this.records) {
      for (const t of rec.links) {
        const dest = this.resolver.resolve(t);
        if (!dest || dest === src) continue;
        (rev.get(dest) ?? rev.set(dest, new Set()).get(dest)!).add(src);
      }
    }
    return (this.reverse = rev);
  }

  /** Notes that link to `path` (body links, embeds, and frontmatter relations). */
  backlinks(path: string): string[] {
    return [...(this.reverseLinks().get(path) ?? [])].sort(cmp);
  }

  /** Resolved notes that `path` links to. */
  outgoing(path: string): string[] {
    const rec = this.records.get(path);
    if (!rec) return [];
    const out = new Set<string>();
    for (const t of rec.links) {
      const d = this.resolver.resolve(t);
      if (d && d !== path) out.add(d);
    }
    return [...out].sort(cmp);
  }

  /**
   * The knowledge graph. By default only plain links (identical to previous versions).
   * With `{ relations: true }` frontmatter relations become typed edges, and replace the
   * plain link they duplicate — so every connection appears exactly once.
   */
  graph(opts: GraphOptions = {}): GraphData {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const seenNode = new Set<string>();
    const seenEdge = new Set<string>();
    const addNode = (n: GraphNode) => {
      if (seenNode.has(n.id)) return;
      seenNode.add(n.id);
      nodes.push(n);
    };
    const addEdge = (source: string, target: string, type?: string) => {
      if (source === target) return;
      const k = `${source}\u0000${target}\u0000${type ?? ''}`;
      if (seenEdge.has(k)) return;
      seenEdge.add(k);
      edges.push(type ? { source, target, type } : { source, target });
    };
    const paths = this.paths();
    for (const rel of paths) {
      const r = this.records.get(rel)!;
      addNode({ id: rel, label: stripNoteExt(baseName(rel)), kind: 'note', tags: r.tags });
    }
    const targetId = (target: string): string => {
      const dest = this.resolver.resolve(target);
      if (dest) return dest;
      if (ATTACHMENT_RE.test(target)) {
        const id = `attachment:${target.toLowerCase()}`;
        addNode({ id, label: baseName(target), kind: 'attachment', tags: [] });
        return id;
      }
      const id = `unresolved:${linkKey(target)}`;
      addNode({ id, label: target, kind: 'unresolved', tags: [] });
      return id;
    };
    for (const source of paths) {
      const rec = this.records.get(source)!;
      const typed = new Map<string, string[]>(); // lower-cased raw target -> relation types
      if (opts.relations) {
        for (const r of rec.relations) {
          const k = r.target.toLowerCase();
          const list = typed.get(k) ?? typed.set(k, []).get(k)!;
          if (!list.includes(r.type)) list.push(r.type);
        }
      }
      for (const target of rec.links) {
        const id = targetId(target);
        const types = typed.get(target.toLowerCase());
        if (types) for (const t of types) addEdge(source, id, t);
        else addEdge(source, id);
      }
    }
    return { nodes, edges };
  }

  /**
   * Neighbourhood of one note: breadth-first over connections in both directions, up to
   * `depth` hops. Relation types can be hidden and plain links switched off; hidden edges
   * are not traversed. Attachments are left out. Nodes carry their hop distance.
   */
  localGraph(path: string, opts: LocalGraphOptions = {}): LocalGraph {
    const depth = Math.min(Math.max(Math.trunc(opts.depth ?? 1) || 1, 1), 3);
    const maxNodes = Math.max(opts.maxNodes ?? 150, 1);
    const hide = new Set(opts.hideTypes ?? []);
    const withLinks = opts.links !== false;
    if (!this.records.has(path)) return { center: path, nodes: [], edges: [], truncated: false };

    const g = this.graph({ relations: true });
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const keep = (e: GraphEdge) => {
      if (byId.get(e.source)?.kind === 'attachment' || byId.get(e.target)?.kind === 'attachment') return false;
      return e.type ? !hide.has(e.type) : withLinks;
    };
    const edges = g.edges.filter(keep);
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      (adj.get(e.source) ?? adj.set(e.source, []).get(e.source)!).push(e.target);
      (adj.get(e.target) ?? adj.set(e.target, []).get(e.target)!).push(e.source);
    }
    const dist = new Map<string, number>([[path, 0]]);
    let frontier = [path];
    let truncated = false;
    for (let d = 1; d <= depth && !truncated; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const nb of [...(adj.get(id) ?? [])].sort(cmp)) {
          if (dist.has(nb)) continue;
          if (dist.size >= maxNodes) {
            truncated = true;
            break;
          }
          dist.set(nb, d);
          next.push(nb);
        }
        if (truncated) break;
      }
      frontier = next;
    }
    const nodes: LocalGraphNode[] = [...dist]
      .map(([id, d]) => ({ ...byId.get(id)!, depth: d }))
      .sort((a, b) => a.depth - b.depth || cmp(a.id, b.id));
    return { center: path, nodes, edges: edges.filter((e) => dist.has(e.source) && dist.has(e.target)), truncated };
  }

  // ---- typed relations ---------------------------------------------------

  private incomingRelations(): Map<string, Relation[]> {
    if (this.relReverse) return this.relReverse;
    const rev = new Map<string, Relation[]>();
    for (const [src, rec] of this.records) {
      for (const r of rec.relations) {
        const dest = this.resolver.resolve(r.target);
        if (!dest || dest === src) continue;
        const list = rev.get(dest) ?? rev.set(dest, []).get(dest)!;
        list.push({ type: this.registry.inverseOf(r.type), from: src, to: dest, target: r.target, explicit: false, viaType: r.type });
      }
    }
    for (const list of rev.values()) list.sort((a, b) => cmp(a.type, b.type) || cmp(a.from, b.from));
    return (this.relReverse = rev);
  }

  /** Typed relations of a note: those it declares, and the inverse view of those pointing at it. */
  relationsOf(path: string): { outgoing: Relation[]; incoming: Relation[] } {
    const rec = this.records.get(path);
    const outgoing: Relation[] = (rec?.relations ?? []).map((r) => ({
      type: r.type,
      from: path,
      to: this.resolver.resolve(r.target) ?? null,
      target: r.target,
      explicit: true,
    }));
    outgoing.sort((a, b) => cmp(a.type, b.type) || cmp(a.target, b.target));
    return { outgoing, incoming: this.incomingRelations().get(path) ?? [] };
  }

  /** Every explicit typed relation in the vault. */
  allRelations(): Relation[] {
    const out: Relation[] = [];
    for (const path of this.paths()) out.push(...this.relationsOf(path).outgoing);
    return out;
  }

  // ---- health -----------------------------------------------------------

  /** Notes with no resolved link in or out. */
  orphans(): string[] {
    const rev = this.reverseLinks();
    return this.paths().filter((p) => !rev.has(p) && this.outgoing(p).length === 0);
  }

  /** Links whose target is neither a note nor an attachment. */
  brokenLinks(): { path: string; target: string }[] {
    const out: { path: string; target: string }[] = [];
    for (const path of this.paths()) {
      for (const t of this.records.get(path)!.links) {
        if (!this.resolver.resolve(t) && !ATTACHMENT_RE.test(t)) out.push({ path, target: t });
      }
    }
    return out;
  }

  /** Parse-time diagnostics plus index-level ones (self/unresolved relations). */
  diagnostics(path?: string): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const p of path ? [path] : this.paths()) {
      const rec = this.records.get(p);
      if (!rec) continue;
      out.push(...rec.diagnostics);
      for (const r of rec.relations) {
        const dest = this.resolver.resolve(r.target);
        if (!dest) {
          out.push({ code: 'unresolved-relation', path: p, key: r.key, target: r.target, message: `"${r.key}": target "${r.target}" does not exist` });
        } else if (dest === p) {
          out.push({ code: 'self-relation', path: p, key: r.key, target: r.target, message: `"${r.key}": a note cannot relate to itself` });
        }
      }
    }
    return out;
  }

  // ---- tags / properties -------------------------------------------------

  tags(): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const rec of this.records.values()) for (const t of rec.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || cmp(a.tag, b.tag));
  }

  /** Vault-wide frontmatter keys with their dominant type. Built-in list keys always offered. */
  properties(): { key: string; type: PropType; count: number }[] {
    const count = new Map<string, number>();
    const types = new Map<string, Map<PropType, number>>();
    for (const k of ['tags', 'aliases', 'cssclasses']) {
      count.set(k, 0);
      types.set(k, new Map([['list', 1]]));
    }
    for (const rec of this.records.values()) {
      for (const [k, t] of Object.entries(rec.propTypes)) {
        count.set(k, (count.get(k) ?? 0) + 1);
        const tm = types.get(k) ?? types.set(k, new Map()).get(k)!;
        tm.set(t, (tm.get(t) ?? 0) + 1);
      }
    }
    return [...count]
      .map(([key, c]) => {
        let best: PropType = 'text';
        let bn = 0;
        for (const [t, n] of types.get(key) ?? []) if (n > bn) { bn = n; best = t; }
        return { key, type: best, count: c };
      })
      .sort((a, b) => b.count - a.count || cmp(a.key, b.key));
  }

  // ---- search -----------------------------------------------------------

  // ---- query -------------------------------------------------------------

  private miniSearch(text: string, fields: string[] | undefined, phrase: boolean, exact: boolean): Map<string, number> {
    const opts: Record<string, unknown> = { combineWith: 'AND', boost: BOOST };
    opts.prefix = exact ? false : this.opts.prefix;
    opts.fuzzy = exact ? 0 : this.opts.fuzzy;
    if (phrase) {
      opts.prefix = false;
      opts.fuzzy = 0;
    }
    if (fields) opts.fields = fields;
    const out = new Map<string, number>();
    for (const r of this.mini.search(text, opts)) out.set(r.id as string, r.score);
    return out;
  }

  /** true/false when decidable, undefined when the needed body text is not available. */
  private phraseIn(path: string, c: Extract<Clause, { kind: 'text' }>, bodyOf: (p: string) => string | undefined): boolean | undefined {
    const rec = this.records.get(path);
    if (!rec) return false;
    const needle = c.text.toLowerCase();
    const hay = (f: string) => f.toLowerCase().includes(needle);
    const field = c.field;
    if (field === 'title') return hay(rec.title);
    if (field === 'path') return hay(path);
    if (field === 'headings') return rec.headings.some(hay);
    if (field === 'aliases') return rec.aliases.some(hay);
    if (field === 'tags') return rec.tags.some(hay);
    if (hay(rec.title) || hay(path) || rec.headings.some(hay) || rec.aliases.some(hay)) return true;
    const body = bodyOf(path);
    return body === undefined ? undefined : hay(body);
  }

  private evalAlternative(alt: Clause[], bodyOf: (p: string) => string | undefined): Map<string, number> {
    let scores: Map<string, number> | null = null;
    const intersect = (m: Map<string, number>) => {
      if (!scores) {
        scores = new Map(m);
        return;
      }
      const next = new Map<string, number>();
      for (const [p, sc] of scores) {
        const o = m.get(p);
        if (o !== undefined) next.set(p, sc + o);
      }
      scores = next;
    };
    for (const c of alt) {
      if (c.kind !== 'text' || c.neg) continue;
      const fields = c.field ? [c.field] : undefined;
      let m = this.miniSearch(c.text, fields, c.phrase, false);
      if (c.phrase) {
        const kept = new Map<string, number>();
        for (const [p, sc] of m) if (this.phraseIn(p, c, bodyOf) !== false) kept.set(p, sc);
        m = kept;
      }
      intersect(m);
    }
    const universe = (): Map<string, number> => new Map([...this.records.keys()].map((p) => [p, 1]));
    if (!scores) scores = universe();
    const result: Map<string, number> = scores;
    for (const c of alt) {
      if (c.kind === 'prop') {
        for (const p of [...result.keys()]) if (!matchProp(this.records.get(p)?.props ?? {}, c)) result.delete(p);
      } else if (c.neg) {
        if (c.phrase) {
          for (const p of [...result.keys()]) if (this.phraseIn(p, c, bodyOf) === true) result.delete(p);
        } else {
          for (const p of this.miniSearch(c.text, c.field ? [c.field] : undefined, false, true).keys()) result.delete(p);
        }
      }
    }
    return result;
  }

  /** Paths matching a parsed query, best first. Phrases are verified against `bodyOf` when it can supply text. */
  private evaluate(parsed: ParsedQuery, bodyOf: (p: string) => string | undefined): [string, number][] {
    const merged = new Map<string, number>();
    for (const alt of parsed.alternatives) {
      for (const [p, sc] of this.evalAlternative(alt, bodyOf)) merged.set(p, Math.max(merged.get(p) ?? 0, sc));
    }
    return [...merged].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
  }

  private bodyFn(extra?: (p: string) => string | undefined): (p: string) => string | undefined {
    return (p) => extra?.(p) ?? this.bodyOf(p);
  }

  /**
   * Search with the NOVA query language (see query.ts). `limit <= 0` returns every match.
   * Phrases are checked in title/aliases/headings/path always, and in the body when it is
   * available (stored sources, or `bodyOf`); otherwise they fall back to "all words present".
   */
  search(query: string, limit = 0, bodyOf?: (path: string) => string | undefined): SearchHit[] {
    const hits = this.evaluate(parseQuery(query), this.bodyFn(bodyOf));
    const picked = limit > 0 ? hits.slice(0, limit) : hits;
    return picked.map(([path, score]) => {
      const rec = this.records.get(path);
      return { path, title: rec?.title ?? path, score, tags: rec?.tags ?? [], snippet: rec?.snippet ?? '' };
    });
  }

  /** Like `search`, but loads bodies on demand (server: the index does not hold note text). */
  async searchAsync(
    query: string,
    opts: { limit?: number; readBody: (path: string) => Promise<string | undefined> },
  ): Promise<SearchHit[]> {
    return this.search(query, opts.limit ?? 0, await this.preloadBodies(query, opts.readBody));
  }

  private async preloadBodies(query: string, readBody: (p: string) => Promise<string | undefined>): Promise<(p: string) => string | undefined> {
    const parsed = parseQuery(query);
    const phrases = parsed.alternatives.flat().filter((c): c is Extract<Clause, { kind: 'text' }> => c.kind === 'text' && c.phrase);
    const bodies = new Map<string, string>();
    if (phrases.length && !this.opts.keepSources) {
      const cands = new Set<string>();
      for (const c of phrases) for (const p of this.miniSearch(c.text, c.field ? [c.field] : undefined, true, true).keys()) cands.add(p);
      for (const p of [...cands].slice(0, MAX_PHRASE_CANDIDATES)) {
        const b = await readBody(p).catch(() => undefined);
        if (b !== undefined) bodies.set(p, b);
      }
    }
    return (p) => bodies.get(p);
  }

  queryTerms(query: string): string[] {
    return extractTerms(query);
  }

  // ---- table view --------------------------------------------------------

  /** Like `table`, but loads bodies on demand for phrase verification (server). */
  async tableAsync(opts: TableOptions, readBody: (path: string) => Promise<string | undefined>): Promise<TableResult> {
    return this.table(opts, await this.preloadBodies(opts.query ?? '', readBody));
  }

  private cell(rec: NoteRecord, col: string): unknown {
    if (col === 'title') return rec.title;
    if (col === 'path') return rec.path;
    if (col === 'tags') return rec.tags;
    if (col === 'mtime') return rec.mtime;
    const key = Object.keys(rec.props).find((k) => k.toLowerCase() === col.toLowerCase());
    return key === undefined ? undefined : rec.props[key];
  }

  /** Notes as rows with chosen columns — a second view over the same knowledge. */
  table(opts: TableOptions = {}, bodyOf?: (path: string) => string | undefined): TableResult {
    const columns = opts.columns?.length ? opts.columns : ['title', 'tags', 'mtime'];
    const q = (opts.query ?? '').trim();
    const ordered: string[] = q ? this.evaluate(parseQuery(q), this.bodyFn(bodyOf)).map(([p]) => p) : this.paths();
    let rows: TableRow[] = ordered.map((p) => {
      const rec = this.records.get(p)!;
      return { path: p, title: rec.title, values: Object.fromEntries(columns.map((c) => [c, this.cell(rec, c)])) };
    });
    if (opts.sort) {
      const { key, dir } = opts.sort;
      const sign = dir === 'desc' ? -1 : 1;
      const keyOf = (r: TableRow): unknown => (key in r.values ? r.values[key] : this.cell(this.records.get(r.path)!, key));
      rows = rows
        .map((r, i) => ({ r, i, v: keyOf(r) }))
        .sort((a, b) => {
          const am = a.v === undefined || a.v === null || a.v === '' || (Array.isArray(a.v) && !a.v.length);
          const bm = b.v === undefined || b.v === null || b.v === '' || (Array.isArray(b.v) && !b.v.length);
          if (am || bm) return am && bm ? a.i - b.i : am ? 1 : -1; // empty values always last
          const an = typeof a.v === 'number' ? a.v : Number.NaN;
          const bn = typeof b.v === 'number' ? b.v : Number.NaN;
          const c = Number.isFinite(an) && Number.isFinite(bn) ? an - bn : cmp(sortText(a.v), sortText(b.v));
          return c * sign || a.i - b.i;
        })
        .map((x) => x.r);
    }
    const total = rows.length;
    return { columns, rows: opts.limit && opts.limit > 0 ? rows.slice(0, opts.limit) : rows, total };
  }

  /** Match contexts for a note. `body` overrides the stored source (host reads it from disk). */
  matchesFor(path: string, terms: string[], opts: { caseSensitive?: boolean; maxContexts?: number } = {}, body?: string): NoteMatches {
    const text = body ?? this.bodyOf(path);
    if (text === undefined) return { path, count: 0, contexts: [] };
    return matchesInBody(path, text, terms, opts);
  }

  private bodyOf(path: string): string | undefined {
    const src = this.sources.get(path);
    return src === undefined ? undefined : splitFrontmatter(src).body;
  }

  /** Notes whose text mentions `title` (needs `keepSources`). */
  mentions(title: string, exclude: string): string[] {
    const needle = title.trim().toLowerCase();
    if (needle.length < 3) return [];
    const out: string[] = [];
    for (const p of this.paths()) {
      if (p === exclude) continue;
      const body = this.bodyOf(p);
      if (body !== undefined && body.toLowerCase().includes(needle)) out.push(p);
    }
    return out;
  }

  get canMention(): boolean {
    return this.opts.keepSources;
  }

  // ---- snapshot ----------------------------------------------------------

  /** Serializable cache. Safe to discard: the index is always rebuildable from the files. */
  toSnapshot(): NovaSnapshot {
    return { schemaVersion: NOVA_SCHEMA_VERSION, records: [...this.records.values()], mini: this.mini.toJSON() };
  }

  /** Restore a snapshot. Returns false (index untouched) if the layout version differs or data is unusable. */
  restore(snap: unknown): boolean {
    try {
      const s = snap as NovaSnapshot;
      if (!s || s.schemaVersion !== NOVA_SCHEMA_VERSION || !Array.isArray(s.records) || !s.mini) return false;
      const mini = MiniSearch.loadJSON<SearchDoc>(JSON.stringify(s.mini), {
        fields: FIELDS,
        storeFields: ['title', 'path'],
        autoVacuum: false,
      });
      if (mini.documentCount !== s.records.length) return false;
      this.clear();
      this.mini = mini;
      for (const rec of s.records) {
        this.records.set(rec.path, rec);
        this.resolver.add(rec.path, rec.aliases);
      }
      this.invalidate();
      return true;
    } catch {
      this.clear();
      return false;
    }
  }
}

function collectText(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number') out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) collectText(x, out);
}

function sortText(v: unknown): string {
  return (Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase();
}

/** Keep only scalar / list-of-scalar values, bounded, so the index stays small. */
function sanitizeProps(fm: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const scalar = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
  const cut = (v: string | number | boolean) => (typeof v === 'string' && v.length > 500 ? v.slice(0, 500) : v);
  for (const [k, v] of Object.entries(fm)) {
    if (scalar(v)) out[k] = cut(v);
    else if (Array.isArray(v) && v.every(scalar)) out[k] = v.slice(0, 50).map(cut);
  }
  return out;
}
