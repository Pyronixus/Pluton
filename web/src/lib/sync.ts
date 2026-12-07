import {
  allNotes,
  countOps,
  deleteNoteIfClean,
  deleteOp,
  finalizeWrite,
  getNote,
  listOps,
  putNote,
  putNoteIfClean,
  resolveWriteConflict,
  type OutboxOp,
} from './idb';
import { canTry, markDown, markUp, resetBreaker, useNet } from './net';
import { ApiError, isNetworkError, remote, type TreeNode } from './remote';
import { flattenFiles, hashText, TEXT_FILE_RE } from './treeOps';
import { setTree } from './localTree';
import { indexRemove, indexUpsert } from './vaultIndex';


export type SyncEvent =
  | { type: 'synced' }
  | { type: 'reconnected' }
  | { type: 'conflict'; path: string; copy: string }
  | { type: 'dropped'; message: string };

const listeners = new Set<(e: SyncEvent) => void>();
export function onSyncEvent(fn: (e: SyncEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (e: SyncEvent) => listeners.forEach((fn) => fn(e));

const BASE_DELAY = 2000;
const MAX_DELAY = 30000;
let running = false;
let rerun = false;
let timer: number | undefined;
let retryDelay = BASE_DELAY;

export function kick(delay = 0): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void cycle(), delay);
}

function scheduleRetry(): void {
  kick(retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_DELAY);
}

const isoDay = () => new Date().toISOString().slice(0, 10);

function conflictPath(path: string, taken: Map<string, number>): string {
  const m = /^(.*?)(\.[^./]+)?$/.exec(path);
  const stem = m?.[1] ?? path;
  const ext = m?.[2] ?? '';
  let candidate = `${stem} (conflict ${isoDay()})${ext}`;
  for (let i = 2; taken.has(candidate); i++) candidate = `${stem} (conflict ${isoDay()} ${i})${ext}`;
  return candidate;
}

const asText = (r: unknown): string =>
  typeof r === 'string' ? r : ((r as { content?: string } | null)?.content ?? '');

async function runWrite(op: Extract<OutboxOp, { type: 'write' }>, serverMtimes: Map<string, number>): Promise<boolean> {
  const note = await getNote(op.path);
  if (!note || !note.pending) {
    if (op.id !== undefined) await deleteOp(op.id);
    return false;
  }
  const serverMtime = serverMtimes.get(op.path);
  if (serverMtime !== undefined && serverMtime !== note.mtime) {
    const serverText = asText(await remote.read(op.path));
    if (serverText === note.content) {
      await finalizeWrite(op.id!, op.path, note.updated, hashText(note.content), serverMtime);
      return false;
    }
    if (hashText(serverText) !== note.baseHash) {
      const copy = conflictPath(op.path, serverMtimes);
      await remote.write(copy, note.content);
      serverMtimes.set(copy, Date.now());
      const serverHash = hashText(serverText);
      const resolution = await resolveWriteConflict(op.id!, op.path, note.updated, {
        path: op.path,
        content: serverText,
        mtime: serverMtime,
        baseHash: serverHash,
        updated: Date.now(),
        pending: false,
      }, {
        path: copy,
        content: note.content,
        mtime: 0,
        baseHash: hashText(note.content),
        updated: Date.now(),
        pending: false,
      });
      const savedCopy = await getNote(copy);
      if (savedCopy) indexUpsert(copy, savedCopy.content);
      if (resolution !== 'removed') indexUpsert(op.path, serverText);
      emit({ type: 'conflict', path: op.path, copy });
      return resolution !== 'removed';
    }
  }
  await remote.write(op.path, note.content);
  await finalizeWrite(op.id!, op.path, note.updated, hashText(note.content), 0);
  return true;
}

async function runOp(op: OutboxOp, serverMtimes: Map<string, number>): Promise<boolean> {
  try {
    switch (op.type) {
      case 'write':
        return await runWrite(op, serverMtimes);
      case 'mkdir':
        await remote.createFolder(op.path);
        break;
      case 'remove':
        await remote.remove(op.path);
        break;
      case 'rename':
        await remote.rename(op.path, op.to);
        break;
    }
  } catch (e) {
    if (isNetworkError(e) || (e instanceof ApiError && e.status === 401)) throw e;
    if (!(e instanceof ApiError && (e.status === 404 || e.status === 409))) {
      emit({ type: 'dropped', message: `Sync skipped "${op.path}": ${(e as Error).message}` });
    }
  }
  if (op.id !== undefined) await deleteOp(op.id);
  return false;
}

async function cycle(): Promise<void> {
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  useNet.setState({ syncing: true });
  try {
    const ops = await listOps();
    useNet.setState({ pending: ops.length });
    if (!ops.length) {
      retryDelay = BASE_DELAY;
      return;
    }
    if (!canTry() || useNet.getState().authRequired) {
      scheduleRetry();
      return;
    }
    const server = await remote.tree();
    markUp();
    const mtimes = new Map(flattenFiles(server).map((f) => [f.path, f.mtime ?? 0] as const));
    const written: string[] = [];
    for (const op of ops) {
      if (await runOp(op, mtimes)) written.push(op.path);
      useNet.setState({ pending: await countOps() });
    }
    retryDelay = BASE_DELAY;
    if ((await countOps()) === 0) {
      const fresh = await remote.tree();
      const byPath = new Map(flattenFiles(fresh).map((f) => [f.path, f.mtime ?? 0] as const));
      for (const p of written) {
        const n = await getNote(p);
        const m = byPath.get(p);
        if (n && !n.pending && m) await putNote({ ...n, mtime: m });
      }
      setTree(fresh);
      emit({ type: 'synced' });
      void pullChanged(fresh);
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      useNet.setState({ authRequired: true });
    } else if (isNetworkError(e)) {
      markDown();
      scheduleRetry();
    } else {
      scheduleRetry();
    }
  } finally {
    running = false;
    useNet.setState({ syncing: false, pending: await countOps().catch(() => 0) });
    if (rerun) {
      rerun = false;
      kick(50);
    }
  }
}

let pulling = false;

/** Background mirror of the server vault into IndexedDB (changed/new text files only). */
export async function pullChanged(server: TreeNode): Promise<void> {
  if (pulling) return;
  pulling = true;
  try {
    const files = flattenFiles(server).filter((f) => TEXT_FILE_RE.test(f.path) && (f.size ?? 0) < 5_000_000);
    const known = new Map((await allNotes()).map((n) => [n.path, n] as const));
    const todo = files.filter((f) => {
      const n = known.get(f.path);
      return !n || (!n.pending && n.mtime !== (f.mtime ?? 0));
    });
    const present = new Set(files.map((f) => f.path));
    if ((await countOps()) === 0) {
      for (const n of known.values()) {
        if (n.pending || n.mtime === 0 || present.has(n.path)) continue;
        await deleteNoteIfClean(n.path);
        indexRemove(n.path);
      }
    }
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < todo.length) {
        const f = todo[i++];
        if (!canTry()) return;
        try {
          const content = asText(await remote.read(f.path));
          const stored = await putNoteIfClean({
            path: f.path,
            content,
            mtime: f.mtime ?? 0,
            baseHash: hashText(content),
            updated: Date.now(),
            pending: false,
          });
          if (stored) indexUpsert(f.path, content);
        } catch (e) {
          if (isNetworkError(e)) {
            markDown();
            return;
          }
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  } finally {
    pulling = false;
  }
}

async function probe(): Promise<void> {
  const s = useNet.getState();
  if (!s.online) return;
  if (s.reachable) {
    if (s.pending > 0 && !s.syncing && !s.authRequired) kick();
    return;
  }
  try {
    await remote.authStatus();
    if (markUp()) emit({ type: 'reconnected' });
    kick();
  } catch (e) {
    if (isNetworkError(e)) markDown();
  }
}

export function resumeAfterLogin(): void {
  useNet.setState({ authRequired: false, loginOpen: false });
  resetBreaker();
  kick();
}

/** Start connectivity tracking + the outbox flush loop. Returns a stop function. */
export function startSync(): () => void {
  void navigator.storage?.persist?.().catch(() => false);
  void countOps().then((n) => useNet.setState({ pending: n }));
  const goOnline = () => {
    useNet.setState({ online: true });
    resetBreaker();
    void probe();
  };
  const goOffline = () => useNet.setState({ online: false });
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      resetBreaker();
      void probe();
    }
  };
  window.addEventListener('online', goOnline);
  window.addEventListener('offline', goOffline);
  document.addEventListener('visibilitychange', onVisible);
  const interval = window.setInterval(() => void probe(), 15000);
  kick(500);
  return () => {
    window.removeEventListener('online', goOnline);
    window.removeEventListener('offline', goOffline);
    document.removeEventListener('visibilitychange', onVisible);
    window.clearInterval(interval);
    window.clearTimeout(timer);
  };
}
