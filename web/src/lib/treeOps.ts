import type { TreeNode } from './remote';

export const TEXT_FILE_RE = /\.(md|markdown|txt|json|csv|canvas|css|js|ya?ml)$/i;

export const emptyRoot = (): TreeNode => ({ name: '', path: '', type: 'folder', children: [] });

/** FNV-1a content fingerprint (length-prefixed) — change detection, not security. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const extOf = (n: string) => (n.includes('.') ? n.slice(n.lastIndexOf('.')).toLowerCase() : '');

function sortChildren(children: TreeNode[]): TreeNode[] {
  return children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1));
}

/** Immutable update of the folder at `dir`, creating missing folders on the way. */
function updateFolder(root: TreeNode, dir: string, fn: (children: TreeNode[]) => TreeNode[]): TreeNode {
  const segs = dir ? dir.split('/') : [];
  const walk = (node: TreeNode, i: number): TreeNode => {
    if (i === segs.length) return { ...node, children: fn([...(node.children ?? [])]) };
    const path = segs.slice(0, i + 1).join('/');
    const children = [...(node.children ?? [])];
    const idx = children.findIndex((c) => c.path === path && c.type === 'folder');
    const child: TreeNode =
      idx >= 0 ? children[idx] : { name: segs[i], path, type: 'folder', children: [] };
    const next = walk(child, i + 1);
    if (idx >= 0) children[idx] = next;
    else children.push(next);
    return { ...node, children: sortChildren(children) };
  };
  return walk(root, 0);
}

export function treeHas(root: TreeNode | null, path: string): TreeNode | null {
  if (!root || !path) return null;
  let node: TreeNode = root;
  for (const seg of path.split('/')) {
    const next: TreeNode | undefined = node.children?.find((c) => c.name === seg);
    if (!next) return null;
    node = next;
  }
  return node;
}

export function addFileNode(root: TreeNode, path: string, size: number, mtime: number): TreeNode {
  const name = baseName(path);
  return updateFolder(root, parentOf(path), (children) => {
    if (children.some((c) => c.path === path)) return children;
    children.push({ name, path, type: 'file', ext: extOf(name), size, mtime, ctime: mtime });
    return sortChildren(children);
  });
}

export function addFolderNode(root: TreeNode, path: string): TreeNode {
  return updateFolder(root, path, (children) => children);
}

export function removeNode(root: TreeNode, path: string): TreeNode {
  return updateFolder(root, parentOf(path), (children) => children.filter((c) => c.path !== path));
}

function retarget(node: TreeNode, from: string, to: string): TreeNode {
  const path = node.path === from ? to : `${to}${node.path.slice(from.length)}`;
  return {
    ...node,
    path,
    name: baseName(path),
    ...(node.children ? { children: node.children.map((c) => retarget(c, from, to)) } : {}),
  };
}

export function renameNode(root: TreeNode, from: string, to: string): TreeNode {
  const node = treeHas(root, from);
  if (!node) return root;
  const moved = retarget(node, from, to);
  const without = removeNode(root, from);
  return updateFolder(without, parentOf(to), (children) => sortChildren([...children.filter((c) => c.path !== to), moved]));
}

export function flattenFiles(root: TreeNode | null): TreeNode[] {
  const out: TreeNode[] = [];
  const stack: TreeNode[] = root ? [...(root.children ?? [])] : [];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === 'file') out.push(n);
    else if (n.children) stack.push(...n.children);
  }
  return out;
}

/** Rebuild a tree from known note paths (last-resort when no cached tree exists). */
export function treeFromPaths(paths: string[]): TreeNode {
  let root = emptyRoot();
  for (const p of paths) root = addFileNode(root, p, 0, Date.now());
  return root;
}

/** Wikilink resolution against a tree: full path, path without ext, or basename (shortest wins). */
export function resolveInTree(root: TreeNode | null, target: string): string | null {
  const t = target.split('#')[0].split('|')[0].trim().replace(/^\/+/, '').toLowerCase();
  if (!t) return null;
  const files = flattenFiles(root);
  const strip = (s: string) => s.replace(/\.(md|markdown)$/i, '');
  let best: string | null = null;
  const consider = (p: string) => {
    if (best === null || p.length < best.length) best = p;
  };
  for (const f of files) {
    const lp = f.path.toLowerCase();
    if (lp === t || strip(lp) === strip(t)) return f.path;
  }
  for (const f of files) {
    const lb = f.name.toLowerCase();
    if (lb === t || strip(lb) === strip(t)) consider(f.path);
  }
  return best;
}
