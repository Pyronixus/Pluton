import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface NoteRecord {
  path: string;
  content: string;
  /** Server mtime this copy was last synced with (0 = never synced). */
  mtime: number;
  /** Hash of the last content known to be on the server. */
  baseHash: string;
  /** Local modification stamp. */
  updated: number;
  /** True while a local write has not reached the server. */
  pending: boolean;
}

export type OutboxOp =
  | { id?: number; type: 'write'; path: string }
  | { id?: number; type: 'mkdir'; path: string }
  | { id?: number; type: 'remove'; path: string }
  | { id?: number; type: 'rename'; path: string; to: string };

interface PlutonDB extends DBSchema {
  notes: { key: string; value: NoteRecord };
  outbox: { key: number; value: OutboxOp; indexes: { byPath: string } };
  meta: { key: string; value: unknown };
}

let dbPromise: Promise<IDBPDatabase<PlutonDB>> | null = null;

export function db(): Promise<IDBPDatabase<PlutonDB>> {
  dbPromise ??= openDB<PlutonDB>('pluton', 1, {
    upgrade(d) {
      d.createObjectStore('notes', { keyPath: 'path' });
      const ob = d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      ob.createIndex('byPath', 'path');
      d.createObjectStore('meta');
    },
  });
  return dbPromise;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('meta', key)) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put('meta', value, key);
}

export async function getNote(path: string): Promise<NoteRecord | undefined> {
  return (await db()).get('notes', path);
}

export async function putNote(rec: NoteRecord): Promise<void> {
  await (await db()).put('notes', rec);
}

export async function allNotes(): Promise<NoteRecord[]> {
  return (await db()).getAll('notes');
}

export async function listOps(): Promise<OutboxOp[]> {
  return (await db()).getAll('outbox');
}

export async function countOps(): Promise<number> {
  return (await db()).count('outbox');
}

export async function addOp(op: OutboxOp): Promise<void> {
  await (await db()).add('outbox', op);
}

export async function deleteOp(id: number): Promise<void> {
  await (await db()).delete('outbox', id);
}

/** Keys of every note at `path` or nested under it (`path/…`). */
export async function notePathsUnder(path: string): Promise<string[]> {
  const d = await db();
  const keys = (await d.getAllKeys('notes')) as string[];
  const prefix = `${path}/`;
  return keys.filter((k) => k === path || k.startsWith(prefix));
}

/**
 * Atomically store a note and make sure a `write` op is queued for it.
 * One transaction on both stores so a concurrent flush cannot drop the op.
 */
export async function saveNoteLocal(path: string, content: string): Promise<number> {
  const d = await db();
  const tx = d.transaction(['notes', 'outbox'], 'readwrite');
  const prev = await tx.objectStore('notes').get(path);
  await tx.objectStore('notes').put({
    path,
    content,
    mtime: prev?.mtime ?? 0,
    baseHash: prev?.baseHash ?? '',
    // Keep this stamp strictly increasing so an in-flight save cannot mistake a newer
    // same-millisecond edit for the snapshot it started with.
    updated: Math.max(Date.now(), (prev?.updated ?? 0) + 1),
    pending: true,
  });
  const ops = await tx.objectStore('outbox').index('byPath').getAll(path);
  if (!ops.some((o) => o.type === 'write')) await tx.objectStore('outbox').add({ type: 'write', path });
  const n = await tx.objectStore('outbox').count();
  await tx.done;
  return n;
}

/**
 * Atomically reconcile an outbox write that found a remote conflict. Preserve a newer
 * local edit at the original path and leave its queued write in place for the next pass.
 */
export async function resolveWriteConflict(
  opId: number,
  path: string,
  sentUpdated: number,
  serverCopy: NoteRecord,
  conflictCopy: NoteRecord,
): Promise<'resolved' | 'newer-copied' | 'removed'> {
  const d = await db();
  const tx = d.transaction(['notes', 'outbox'], 'readwrite');
  const notes = tx.objectStore('notes');
  const current = await notes.get(path);
  await notes.put(conflictCopy);
  if (!current) {
    await tx.objectStore('outbox').delete(opId);
    await tx.done;
    return 'removed';
  }
  if (current.updated === sentUpdated) {
    await notes.put(serverCopy);
    await tx.objectStore('outbox').delete(opId);
    await tx.done;
    return 'resolved';
  }
  // Keep the remote version at the original path. Move the newer local snapshot to
  // the conflict note and queue that path so edits made while the first copy was in
  // flight replace its older snapshot without overwriting the remote version.
  await notes.put({ ...conflictCopy, content: current.content, updated: current.updated, pending: true });
  const outbox = tx.objectStore('outbox');
  const queued = await outbox.index('byPath').getAll(conflictCopy.path);
  if (!queued.some((op) => op.type === 'write')) await outbox.add({ type: 'write', path: conflictCopy.path });
  await notes.put(serverCopy);
  await outbox.delete(opId);
  await tx.done;
  return 'newer-copied';
}

/** Move note records (and queued write ops) from `from` (file or folder) to `to`. */
export async function moveNotesLocal(from: string, to: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['notes', 'outbox'], 'readwrite');
  const keys = (await tx.objectStore('notes').getAllKeys()) as string[];
  const prefix = `${from}/`;
  const remap = (p: string): string => (p === from ? to : `${to}/${p.slice(prefix.length)}`);
  for (const k of keys) {
    if (k !== from && !k.startsWith(prefix)) continue;
    const rec = await tx.objectStore('notes').get(k);
    if (!rec) continue;
    await tx.objectStore('notes').delete(k);
    await tx.objectStore('notes').put({ ...rec, path: remap(k) });
  }
  for (const op of await tx.objectStore('outbox').getAll()) {
    if (op.type === 'write' && (op.path === from || op.path.startsWith(prefix))) {
      await tx.objectStore('outbox').put({ ...op, path: remap(op.path) });
    }
  }
  await tx.done;
}

/** Delete note records and queued write ops at/under `path`. */
export async function removeNotesLocal(path: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['notes', 'outbox'], 'readwrite');
  const prefix = `${path}/`;
  for (const k of (await tx.objectStore('notes').getAllKeys()) as string[]) {
    if (k === path || k.startsWith(prefix)) await tx.objectStore('notes').delete(k);
  }
  for (const op of await tx.objectStore('outbox').getAll()) {
    if (op.type === 'write' && (op.path === path || op.path.startsWith(prefix)) && op.id !== undefined) {
      await tx.objectStore('outbox').delete(op.id);
    }
  }
  await tx.done;
}

/** Mark a flushed write as synced unless the note changed while it was in flight. */
export async function finalizeWrite(
  opId: number,
  path: string,
  sentUpdated: number,
  sentHash: string,
  serverMtime: number,
): Promise<void> {
  const d = await db();
  const tx = d.transaction(['notes', 'outbox'], 'readwrite');
  const rec = await tx.objectStore('notes').get(path);
  if (!rec) {
    await tx.objectStore('outbox').delete(opId);
  } else if (rec.updated === sentUpdated) {
    await tx.objectStore('notes').put({ ...rec, pending: false, baseHash: sentHash, mtime: serverMtime || rec.mtime });
    await tx.objectStore('outbox').delete(opId);
  } else {
    await tx.objectStore('notes').put({ ...rec, baseHash: sentHash });
  }
  await tx.done;
}

/** Store a pulled server copy unless a local edit is pending for it. */
export async function putNoteIfClean(rec: NoteRecord): Promise<boolean> {
  const d = await db();
  const tx = d.transaction('notes', 'readwrite');
  const cur = await tx.store.get(rec.path);
  const write = !cur?.pending;
  if (write) await tx.store.put(rec);
  await tx.done;
  return write;
}

export async function deleteNoteIfClean(path: string): Promise<void> {
  const d = await db();
  const tx = d.transaction('notes', 'readwrite');
  const cur = await tx.store.get(path);
  if (cur && !cur.pending) await tx.store.delete(path);
  await tx.done;
}
