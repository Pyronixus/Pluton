import { getMeta, setMeta } from './idb';
import type { TreeNode } from './remote';

let tree: TreeNode | null = null;
let timer: number | undefined;

function schedulePersist(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (tree) void setMeta('tree', tree);
  }, 1000);
}

export const getTree = (): TreeNode | null => tree;

export function setTree(next: TreeNode): void {
  tree = next;
  schedulePersist();
}

/** Persist after an in-place mutation of a node. */
export function touchTree(): void {
  schedulePersist();
}

export async function loadCachedTree(): Promise<TreeNode | null> {
  if (!tree) tree = (await getMeta<TreeNode>('tree')) ?? null;
  return tree;
}
