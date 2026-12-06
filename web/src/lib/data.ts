import { ApiError, isNetworkError, remote, type TreeNode } from './remote';
import {
  addOp,
  allNotes,
  countOps,
  getMeta,
  getNote,
  moveNotesLocal,
  putNoteIfClean,
  removeNotesLocal,
  saveNoteLocal,
  setMeta,
} from './idb';
import { getTree, loadCachedTree, setTree, touchTree } from './localTree';
import { canTry, markDown, markUp, useNet } from './net';
import { kick, pullChanged } from './sync';
import { indexMove, indexRemove, indexUpsert } from './vaultIndex';
import {
  addFileNode,
  addFolderNode,
  emptyRoot,
  flattenFiles,
  hashText,
  removeNode,
  renameNode,
  resolveInTree,
  TEXT_FILE_RE,
  treeFromPaths,
  treeHas,
} from './treeOps';

const unavailable = (e: unknown): boolean => isNetworkError(e) || (e instanceof ApiError && e.status === 401);

async function attempt<T>(fn: () => Promise<T>): Promise<T> {
  if (!canTry()) throw new ApiError('Offline', 0);
  try {
    const r = await fn();
    markUp();
    return r;
  } catch (e) {
    if (isNetworkError(e)) markDown();
    else if (e instanceof ApiError && e.status === 401) useNet.setState({ authRequired: true });
    throw e;
  }
}

/** Run against the server only when nothing is queued (keeps ordering); otherwise report not-done. */
async function tryDirect<T>(run: () => Promise<T>): Promise<{ done: true; value: T } | { done: false }> {
  if ((await countOps()) > 0 || !canTry()) return { done: false };
  try {
    return { done: true, value: await attempt(run) };
  } catch (e) {
    if (unavailable(e)) return { done: false };
    throw e;
  }
}

const currentTree = (): TreeNode => getTree() ?? emptyRoot();

async function queued(op: Parameters<typeof addOp>[0]): Promise<void> {
  await addOp(op);
  useNet.setState({ pending: await countOps() });
  kick(300);
}

const asText = (r: unknown): string =>
  typeof r === 'string' ? r : ((r as { content?: string } | null)?.content ?? '');

export async function loadTree(): Promise<TreeNode> {
  await loadCachedTree();
  if ((await countOps()) === 0) {
    try {
      const server = await attempt(() => remote.tree());
      setTree(server);
      void pullChanged(server);
      return server;
    } catch (e) {
      if (!unavailable(e)) throw e;
    }
  } else {
    kick();
  }
  let tree = getTree();
  if (!tree) {
    tree = treeFromPaths((await allNotes()).map((n) => n.path));
    setTree(tree);
  }
  return tree;
}

export async function readNote(path: string): Promise<{ path: string; content: string }> {
  await loadCachedTree();
  const note = await getNote(path);
  const node = treeHas(getTree(), path);
  if (note && (note.pending || (node && note.mtime !== 0 && (node.mtime ?? 0) === note.mtime) || !canTry())) {
    return { path, content: note.content };
  }
  try {
    const content = asText(await attempt(() => remote.read(path)));
    const stored = await putNoteIfClean({
      path,
      content,
      mtime: node?.mtime ?? 0,
      baseHash: hashText(content),
      updated: Date.now(),
      pending: false,
    });
    if (stored) indexUpsert(path, content);
    return { path, content };
  } catch (e) {
    if (unavailable(e) && note) return { path, content: note.content };
    if (unavailable(e)) throw new ApiError('Not available offline', 0);
    throw e;
  }
}

export async function writeNote(path: string, content: string): Promise<{ ok: true }> {
  await loadCachedTree();
  const pending = await saveNoteLocal(path, content);
  useNet.setState({ pending });
  indexUpsert(path, content);
  const node = treeHas(getTree(), path);
  if (node) {
    node.size = content.length;
    node.mtime = Date.now();
    touchTree();
  } else {
    setTree(addFileNode(currentTree(), path, content.length, Date.now()));
  }
  kick(600);
  return { ok: true };
}

export async function createFolder(path: string): Promise<{ ok: true }> {
  await loadCachedTree();
  const r = await tryDirect(() => remote.createFolder(path));
  if (!r.done) await queued({ type: 'mkdir', path });
  setTree(addFolderNode(currentTree(), path));
  return { ok: true };
}

export async function renamePath(from: string, to: string): Promise<{ ok: true }> {
  await loadCachedTree();
  const r = await tryDirect(() => remote.rename(from, to));
  await moveNotesLocal(from, to);
  indexMove(from, to);
  setTree(renameNode(currentTree(), from, to));
  if (!r.done) await queued({ type: 'rename', path: from, to });
  return { ok: true };
}

export async function removePath(path: string): Promise<{ ok: true; trashed?: string; deleted?: string }> {
  await loadCachedTree();
  const r = await tryDirect(() => remote.remove(path));
  await removeNotesLocal(path);
  indexRemove(path);
  setTree(removeNode(currentTree(), path));
  if (r.done) return r.value;
  await queued({ type: 'remove', path });
  return { ok: true };
}

export async function copyPath(from: string, to: string): Promise<{ ok: true }> {
  await loadCachedTree();
  const r = await tryDirect(() => remote.copy(from, to));
  if (r.done) return { ok: true };
  const src = treeHas(getTree(), from);
  if (!src) throw new ApiError('Not found', 404);
  if (src.type === 'file') {
    await writeNote(to, (await readNote(from)).content);
    return { ok: true };
  }
  await createFolder(to);
  for (const f of flattenFiles(src)) {
    if (!TEXT_FILE_RE.test(f.path)) continue;
    await writeNote(`${to}${f.path.slice(from.length)}`, (await readNote(f.path)).content);
  }
  return { ok: true };
}

export async function resolveLink(target: string): Promise<{ path: string | null }> {
  await loadCachedTree();
  const local = resolveInTree(getTree(), target);
  if (local) return { path: local };
  try {
    return await attempt(() => remote.resolve(target));
  } catch (e) {
    if (unavailable(e)) return { path: null };
    throw e;
  }
}

export async function getUiState(): Promise<any> {
  const local = await getMeta<any>('uistate');
  if (local && (await getMeta<boolean>('uistate-dirty'))) return local;
  try {
    const s = await attempt(() => remote.getUiState());
    await setMeta('uistate', s);
    return s;
  } catch (e) {
    if (unavailable(e) && local) return local;
    throw e;
  }
}

export async function putUiState(state: any, clientId: string): Promise<{ ok: true }> {
  await setMeta('uistate', state);
  try {
    await attempt(() => remote.putUiState(state, clientId));
    await setMeta('uistate-dirty', false);
  } catch (e) {
    if (!unavailable(e)) throw e;
    await setMeta('uistate-dirty', true);
  }
  return { ok: true };
}
