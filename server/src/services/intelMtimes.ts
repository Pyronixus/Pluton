import { nova } from './nova.js';

/** Modification stamps NOVA recorded at indexing time (file mtime on the server). */
export function fileMtimes(): ReadonlyMap<string, number> {
  return nova.mtimes();
}
