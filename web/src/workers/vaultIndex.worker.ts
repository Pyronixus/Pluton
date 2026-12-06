import { NovaIndex, analyzeHealth, connectionsFor, rediscover, relatedNotes, type LocalGraphOptions, type NovaOptions, type TableOptions } from '@pluton/nova-core';

/**
 * Browser adapter around the shared NOVA core (same code as the server).
 * `keepSources` lets the worker answer match contexts, mentions and folder moves offline.
 */
const nova = new NovaIndex({ keepSources: true });

type Msg =
  | { id: number; op: 'configure'; options: Partial<NovaOptions> }
  | { id: number; op: 'bulk'; docs: { path: string; content: string }[] }
  | { id: number; op: 'upsert'; path: string; content: string }
  | { id: number; op: 'remove'; path: string }
  | { id: number; op: 'move'; from: string; to: string }
  | { id: number; op: 'backlinks'; path: string }
  | { id: number; op: 'tags' }
  | { id: number; op: 'search'; query: string; limit: number }
  | { id: number; op: 'matches'; query: string; paths: string[]; matchCase: boolean; phrase: boolean }
  | { id: number; op: 'graph'; relations?: boolean }
  | { id: number; op: 'localGraph'; path: string; options: LocalGraphOptions }
  | { id: number; op: 'mentions'; title: string; exclude: string }
  | { id: number; op: 'relations'; path: string }
  | { id: number; op: 'related'; path: string; limit: number }
  | { id: number; op: 'table'; options: TableOptions }
  | { id: number; op: 'properties' }
  | { id: number; op: 'suggest'; path: string; limit: number; exclude: string[] }
  | { id: number; op: 'rediscover'; now: number; context: string[]; limit: number; seed: number; exclude: string[]; mtimes: [string, number][] }
  | { id: number; op: 'health'; now: number; ignore: string[]; mtimes: [string, number][] }
  | { id: number; op: 'stats' };

function handle(m: Msg): unknown {
  switch (m.op) {
    case 'configure':
      nova.configure(m.options);
      return nova.size;
    case 'bulk':
      for (const d of m.docs) nova.upsert(d.path, d.content);
      return nova.size;
    case 'upsert':
      nova.upsert(m.path, m.content);
      return nova.size;
    case 'remove':
      nova.remove(m.path, { prefix: true });
      return nova.size;
    case 'move':
      nova.move(m.from, m.to);
      return nova.size;
    case 'backlinks':
      return nova.backlinks(m.path);
    case 'tags':
      return nova.tags();
    case 'search':
      return nova.search(m.query, m.limit);
    case 'matches': {
      const terms = m.phrase ? [m.query.trim()].filter((t) => t.length >= 2) : nova.queryTerms(m.query);
      return m.paths.slice(0, 80).map((p) => nova.matchesFor(p, terms, { caseSensitive: m.matchCase }));
    }
    case 'graph':
      return nova.graph({ relations: m.relations });
    case 'localGraph':
      return nova.localGraph(m.path, m.options);
    case 'mentions':
      return nova.mentions(m.title, m.exclude);
    case 'relations':
      return { ...nova.relationsOf(m.path), diagnostics: nova.diagnostics(m.path) };
    case 'related':
      return relatedNotes(nova, m.path, m.limit);
    case 'suggest':
      return connectionsFor(nova, m.path, { limit: m.limit, exclude: new Set(m.exclude) });
    case 'rediscover':
      return rediscover(nova, { now: m.now, context: m.context, limit: m.limit, seed: m.seed, exclude: new Set(m.exclude), mtimes: new Map(m.mtimes) });
    case 'health':
      return analyzeHealth(nova, { now: m.now, ignore: new Set(m.ignore), mtimes: new Map(m.mtimes) });
    case 'table':
      return nova.table(m.options);
    case 'properties':
      return nova.properties();
    case 'stats':
      return nova.size;
  }
}

self.onmessage = (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    (self as unknown as Worker).postMessage({ id: m.id, result: handle(m) });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id: m.id, error: String(e) });
  }
};
