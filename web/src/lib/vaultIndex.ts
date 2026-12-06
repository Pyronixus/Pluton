import { create } from 'zustand';
import { allNotes } from './idb';
import { getTree, loadCachedTree } from './localTree';
import { canTry, markDown } from './net';
import { isNetworkError, remote, type NoteMatches, type SearchHit, type TreeNode } from './remote';
import { flattenFiles } from './treeOps';

const MD_RE = /\.(md|markdown)$/i;

/** Bumped (throttled) whenever the local index changes, so panels can refresh without watching note content. */
export const useIndexVersion = create<{ version: number }>(() => ({ version: 0 }));
let bumpTimer: number | undefined;
function bump(): void {
  window.clearTimeout(bumpTimer);
  bumpTimer = window.setTimeout(() => useIndexVersion.setState((s) => ({ version: s.version + 1 })), 300);
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/vaultIndex.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const w = waiting.get(ev.data.id);
      if (!w) return;
      waiting.delete(ev.data.id);
      if (ev.data.error) w.reject(new Error(ev.data.error));
      else w.resolve(ev.data.result);
    };
  }
  return worker;
}

function call<T>(msg: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, ...msg });
  });
}

/** Apply the user's search settings (fuzzy/prefix/frontmatter) when reachable; defaults otherwise. */
async function configureFromSettings(): Promise<void> {
  if (!canTry()) return;
  try {
    const s = await remote.getSettings();
    const sr = s?.search;
    if (sr) await call<number>({ op: 'configure', options: { fuzzy: sr.fuzzy, prefix: sr.prefix, indexFrontmatter: sr.indexFrontmatter } });
  } catch {
    /* offline or not authenticated yet: keep defaults */
  }
}

let ready = false;
let booting = false;
let indexedCount = 0;
const touched = new Map<string, string | null>();
let bootPromise: Promise<void> | null = null;

/** Load every cached markdown note into the worker index. Idempotent. */
export function bootIndex(): Promise<void> {
  bootPromise ??= (async () => {
    booting = true;
    await loadCachedTree();
    await configureFromSettings();
    const docs = (await allNotes()).filter((n) => MD_RE.test(n.path)).map((n) => ({ path: n.path, content: n.content }));
    for (let i = 0; i < docs.length; i += 100) {
      indexedCount = await call<number>({ op: 'bulk', docs: docs.slice(i, i + 100) });
    }
    booting = false;
    for (const [path, content] of touched) {
      indexedCount = content === null ? await call<number>({ op: 'remove', path }) : await call<number>({ op: 'upsert', path, content });
    }
    touched.clear();
    ready = true;
    bump();
  })();
  return bootPromise;
}

export function indexUpsert(path: string, content: string): void {
  if (!MD_RE.test(path)) return;
  if (booting) touched.set(path, content);
  void call<number>({ op: 'upsert', path, content }).then((n) => {
    indexedCount = n;
    bump();
  });
}

export function indexRemove(path: string): void {
  if (booting) touched.set(path, null);
  void call<number>({ op: 'remove', path }).then((n) => {
    indexedCount = n;
    bump();
  });
}

export function indexMove(from: string, to: string): void {
  void call<number>({ op: 'move', from, to }).then((n) => {
    indexedCount = n;
    bump();
  });
}

let mdCountTree: TreeNode | null = null;
let mdCount = 0;

/** Local index answers when it covers the whole vault (or we are offline). */
function useLocal(): boolean {
  if (!ready) return false;
  if (!canTry()) return true;
  const tree = getTree();
  if (!tree) return true;
  if (tree !== mdCountTree) {
    mdCountTree = tree;
    mdCount = flattenFiles(tree).filter((f) => MD_RE.test(f.path)).length;
  }
  return indexedCount >= mdCount;
}

async function localFirst<T>(local: () => Promise<T>, server: () => Promise<T>): Promise<T> {
  if (useLocal()) return local();
  try {
    return await server();
  } catch (e) {
    if (isNetworkError(e)) {
      markDown();
      if (ready) return local();
    }
    throw e;
  }
}

export const backlinks = (path: string) =>
  localFirst(
    async () => ({ backlinks: await call<string[]>({ op: 'backlinks', path }) }),
    () => remote.backlinks(path),
  );

export const tags = () =>
  localFirst(
    async () => ({ tags: await call<{ tag: string; count: number }[]>({ op: 'tags' }) }),
    () => remote.tags(),
  );

export const search = (query: string, limit?: number) =>
  localFirst(
    async () => ({ hits: await call<SearchHit[]>({ op: 'search', query, limit: limit ?? 0 }) }),
    () => remote.search(query, limit),
  );

export const searchMatches = (query: string, paths: string[], matchCase = false, phrase = false) =>
  localFirst(
    async () => ({ matches: await call<NoteMatches[]>({ op: 'matches', query, paths, matchCase, phrase }) }),
    () => remote.searchMatches(query, paths, matchCase, phrase),
  );

export type GraphPayload = Awaited<ReturnType<typeof remote.graph>>;

export const graph = (relations = false) =>
  localFirst(
    () => call<GraphPayload>({ op: 'graph', relations }),
    () => remote.graph(relations),
  );

/** Neighbourhood of a note (NOVA computes it; offline too). */
export const localGraph = (path: string, options: import('@pluton/nova-core').LocalGraphOptions = {}) =>
  localFirst(
    () => call<Awaited<ReturnType<typeof remote.novaLocalGraph>>>({ op: 'localGraph', path, options }),
    () => remote.novaLocalGraph(path, options),
  );

/** Notes whose text mentions `title` (any case), excluding `exclude`. Local index only. */
export async function mentions(title: string, exclude: string): Promise<string[]> {
  if (!ready) return [];
  return call<string[]>({ op: 'mentions', title, exclude });
}

/** Typed relations of a note (declared in its frontmatter + inverse view of others'). */
export const relations = (path: string) =>
  localFirst(
    () => call<Awaited<ReturnType<typeof remote.novaRelations>>>({ op: 'relations', path }),
    () => remote.novaRelations(path),
  );

/** Deterministic related-note suggestions with explicit reasons. */
export const related = (path: string, limit = 8) =>
  localFirst(
    async () => ({ related: await call<Awaited<ReturnType<typeof remote.novaRelated>>['related']>({ op: 'related', path, limit }) }),
    () => remote.novaRelated(path, limit),
  );

/** Notes as rows (a second view over the same knowledge). Local index first, server otherwise. */
export const table = (options: Parameters<typeof remote.novaTable>[0]) =>
  localFirst(
    () => call<Awaited<ReturnType<typeof remote.novaTable>>>({ op: 'table', options }),
    () => remote.novaTable(options),
  );

/** Frontmatter keys used in the vault, with their dominant type. */
export const properties = () =>
  localFirst(
    async () => ({ properties: await call<{ key: string; type: string; count: number }[]>({ op: 'properties' }) }),
    () => remote.properties(),
  );

/** NOVA suggestions for a note (contextual connections), explained. Offline-capable. */
export const suggest = (path: string, limit: number, exclude: string[]) =>
  localFirst(
    async () => ({ path, suggestions: await call<import('@pluton/nova-core').Suggestion[]>({ op: 'suggest', path, limit, exclude }) }),
    () => remote.novaSuggestions(path, limit),
  );

/** Rediscovery of forgotten / orphaned / context-relevant notes. */
export const rediscoverNotes = (o: { now: number; context: string[]; limit: number; seed: number; exclude: string[]; mtimes: [string, number][] }) =>
  localFirst(
    async () => ({ suggestions: await call<import('@pluton/nova-core').Suggestion[]>({ op: 'rediscover', ...o }) }),
    () => remote.novaRediscover(o.context, o.limit),
  );

export const healthReport = (o: { now: number; ignore: string[]; mtimes: [string, number][] }) =>
  localFirst(
    async () => ({ report: await call<import('@pluton/nova-core').HealthReport>({ op: 'health', ...o }) }),
    () => remote.novaHealth(),
  );
