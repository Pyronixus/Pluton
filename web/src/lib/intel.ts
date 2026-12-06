import { create } from 'zustand';
import { remote } from './remote';
import { useStore } from './store';
import type { TreeNode } from './remote';

/** Client mirror of the user's decisions on suggestions / health issues (server is authoritative; local copy serves offline). */
type Decision = { status: 'dismissed' | 'snoozed' | 'accepted'; at: number; until?: number };
interface IntelState {
  decisions: Record<string, Decision>;
  ignored: Record<string, number>;
  loaded: boolean;
  load: () => Promise<void>;
  decide: (id: string, status: Decision['status'] | 'reset', days?: number) => void;
  ignore: (id: string, ignored: boolean) => void;
}

const KEY = 'pluton-intel-v1';
const read = (): Pick<IntelState, 'decisions' | 'ignored'> => {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { decisions: j.decisions ?? {}, ignored: j.ignored ?? {} };
  } catch {
    return { decisions: {}, ignored: {} };
  }
};
const persist = (s: Pick<IntelState, 'decisions' | 'ignored'>) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ decisions: s.decisions, ignored: s.ignored }));
  } catch {
    /* quota / private mode */
  }
};

export const useIntel = create<IntelState>((set, get) => ({
  ...read(),
  loaded: false,
  load: async () => {
    try {
      const s = await remote.intelState();
      const next = { decisions: s.suggestions as Record<string, Decision>, ignored: s.healthIgnored };
      persist(next);
      set({ ...next, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  decide: (id, status, days = 7) => {
    const d = { ...get().decisions };
    const now = Date.now();
    if (status === 'reset') delete d[id];
    else d[id] = { status, at: now, ...(status === 'snoozed' ? { until: now + days * 86_400_000 } : {}) };
    persist({ decisions: d, ignored: get().ignored });
    set({ decisions: d });
    void remote.intelDecide(id, status, days).catch(() => {});
  },
  ignore: (id, ignored) => {
    const m = { ...get().ignored };
    if (ignored) m[id] = Date.now();
    else delete m[id];
    persist({ decisions: get().decisions, ignored: m });
    set({ ignored: m });
    void remote.intelIgnore(id, ignored).catch(() => {});
  },
}));

export function hiddenIds(now = Date.now()): string[] {
  return Object.entries(useIntel.getState().decisions)
    .filter(([, d]) => d.status !== 'snoozed' || (d.until ?? 0) > now)
    .map(([id]) => id);
}

/** Flat path → mtime(ms) for notes, taken from the file tree (the worker index has no mtimes). */
export function treeMtimes(): [string, number][] {
  const out: [string, number][] = [];
  const walk = (n: TreeNode) => {
    if (n.type === 'file' && n.mtime) out.push([n.path, n.mtime]);
    n.children?.forEach(walk);
  };
  const tree = (useStore.getState() as unknown as { tree?: TreeNode | TreeNode[] }).tree;
  if (Array.isArray(tree)) tree.forEach(walk);
  else if (tree) walk(tree);
  return out;
}
