import * as data from './data';
import * as vi from './vaultIndex';
import { remote } from './remote';

export * from './remote';

/** Server API with an offline-first layer for notes, tree, links and workspace state. */
export const api = {
  ...remote,
  tree: data.loadTree,
  read: data.readNote,
  write: data.writeNote,
  createFolder: data.createFolder,
  rename: data.renamePath,
  copy: data.copyPath,
  remove: data.removePath,
  resolve: data.resolveLink,
  backlinks: vi.backlinks,
  tags: vi.tags,
  search: vi.search,
  searchMatches: vi.searchMatches,
  graph: vi.graph,
  getUiState: data.getUiState,
  putUiState: data.putUiState,
};
