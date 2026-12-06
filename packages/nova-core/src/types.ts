/** Version of the in-memory/snapshot data layout. Bump when NoteRecord/snapshot changes. */
export const NOVA_SCHEMA_VERSION = 3;

export type PropType = 'text' | 'list' | 'number' | 'checkbox' | 'date' | 'datetime';

/** A typed relation as written in a note's frontmatter (target not yet resolved). */
export interface RawRelation {
  /** Normalized relation type (e.g. "depends-on"). */
  type: string;
  /** Wikilink target as written (no alias, no heading). */
  target: string;
  /** Frontmatter key the relation came from. */
  key: string;
}

export type DiagnosticCode =
  | 'frontmatter-invalid'
  | 'invalid-relation-type'
  | 'unquoted-wikilink'
  | 'self-relation'
  | 'unresolved-relation'
  | 'config-invalid';

export interface Diagnostic {
  code: DiagnosticCode;
  path: string;
  message: string;
  key?: string;
  target?: string;
}

/** Full parse of one Markdown note. Pure function of (path, raw). */
export interface ParsedNote {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  /** Wikilink/embed targets (body + frontmatter), alias/heading stripped. Code is ignored. */
  links: string[];
  relations: RawRelation[];
  headings: string[];
  frontmatter: Record<string, unknown>;
  propTypes: Record<string, PropType>;
  /** Body without frontmatter. */
  body: string;
  snippet: string;
  diagnostics: Diagnostic[];
}

/** What the index keeps per note (no body, no raw frontmatter). JSON-serializable. */
export interface NoteRecord {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  links: string[];
  relations: RawRelation[];
  headings: string[];
  propTypes: Record<string, PropType>;
  /** Scalar / list-of-scalar frontmatter values (bounded size) for property queries and table views. */
  props: Record<string, unknown>;
  snippet: string;
  /** Bounded weighted term profile (derived; content similarity). */
  terms: [string, number][];
  /** Body word count. */
  words: number;
  diagnostics: Diagnostic[];
  /** Opaque change stamp supplied by the host (file mtime on the server). */
  mtime: number;
}

export interface Relation {
  type: string;
  from: string;
  /** Resolved note path, or null when the target does not exist. */
  to: string | null;
  /** Target as written in the source note. */
  target: string;
  /** true = written in `from`'s frontmatter; false = derived inverse view. */
  explicit: boolean;
  /** For derived inverses: the type actually written in the source note. */
  viaType?: string;
}

export interface GraphNode {
  id: string;
  label: string;
  kind: 'note' | 'attachment' | 'unresolved';
  tags: string[];
}
export interface GraphEdge {
  source: string;
  target: string;
  /** Typed relation (frontmatter key, normalized), when this edge comes from one. Absent = plain link. */
  type?: string;
}
export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface SearchHit {
  path: string;
  title: string;
  score: number;
  tags: string[];
  snippet: string;
}

export interface MatchContext {
  text: string;
  /** [start, length] offsets into `text`. */
  ranges: [number, number][];
  pre: boolean;
  post: boolean;
}
export interface NoteMatches {
  path: string;
  count: number;
  contexts: MatchContext[];
}

export type RelatedReason =
  | { code: 'shared-tags'; tags: string[] }
  | { code: 'mentions-title' }
  | { code: 'two-hops'; via: string[] }
  | { code: 'shares-relation'; type: string; via: string };

export interface RelatedSuggestion {
  path: string;
  title: string;
  score: number;
  reasons: RelatedReason[];
}

export interface TableOptions {
  /** NOVA query restricting the rows (empty = every note). */
  query?: string;
  /** Columns: built-ins `title`, `path`, `tags`, `mtime`, or any frontmatter key. */
  columns?: string[];
  sort?: { key: string; dir: 'asc' | 'desc' };
  limit?: number;
}
export interface TableRow {
  path: string;
  title: string;
  values: Record<string, unknown>;
}
export interface TableResult {
  columns: string[];
  rows: TableRow[];
  /** Rows matching before `limit`. */
  total: number;
}

export interface GraphOptions {
  /** Emit typed relations as typed edges (a typed edge replaces the plain link it duplicates). */
  relations?: boolean;
}

export interface LocalGraphOptions {
  /** Hops from the centre note (1–3). Default 1. */
  depth?: number;
  /** Relation types to leave out (also stops traversal through them). */
  hideTypes?: string[];
  /** Include plain links (wikilinks/embeds). Default true. */
  links?: boolean;
  /** Safety cap on the number of nodes. Default 150. */
  maxNodes?: number;
}

export interface LocalGraphNode extends GraphNode {
  /** Hops from the centre note. */
  depth: number;
}

export interface LocalGraph {
  center: string;
  nodes: LocalGraphNode[];
  edges: GraphEdge[];
  /** true when `maxNodes` cut the neighbourhood short. */
  truncated: boolean;
}
