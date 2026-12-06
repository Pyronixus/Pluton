// Raw fetch wrapper around the Pluton server API (no offline logic — see api.ts).

export interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  ext?: string;
  size?: number;
  mtime?: number;
  ctime?: number;
  children?: TreeNode[];
}

export interface TrashItem {
  name: string;
  path: string; // includes the .trash/ prefix
  original: string; // where it restores to
  ext: string;
  size: number;
  mtime: number;
}

export interface ShareRecord {
  id: string;
  path: string;
  enabled: boolean;
  createdAt: string;
  hasPassword?: boolean;
}

export interface SearchHit {
  path: string;
  title: string;
  score: number;
  tags: string[];
  snippet: string;
}

export interface MatchContext {
  text: string;
  ranges: [number, number][];
  pre: boolean;
  post: boolean;
}

export interface NoteMatches {
  path: string;
  count: number;
  contexts: MatchContext[];
}

export type { Relation, RelatedSuggestion, Diagnostic, TableOptions, TableResult, LocalGraph, LocalGraphOptions } from '@pluton/nova-core';

export interface GitCommit {
  hash: string;
  date: string;
  message: string;
  author: string;
}

const REQUEST_TIMEOUT_MS = 8000;

async function req<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const { headers: optHeaders, signal, ...rest } = opts;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  signal?.addEventListener('abort', () => ctrl.abort());
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...rest,
      signal: ctrl.signal,
      // headers MUST be merged last — spreading ...opts after a `headers` literal
      // would drop Content-Type whenever a caller passes its own headers.
      headers: { 'Content-Type': 'application/json', ...(optHeaders ?? {}) },
    });
  } catch {
    throw new ApiError('Network unreachable', 0);
  } finally {
    window.clearTimeout(timer);
  }
  if (res.status === 401) {
    throw new ApiError('Unauthorized', 401);
  }
  if (!res.ok) {
    // A dev/edge proxy with no upstream answers 500 with a non-JSON body; the API itself always answers JSON.
    if (res.status === 500 && !(res.headers.get('content-type') ?? '').includes('json')) {
      throw new ApiError('Network unreachable', 0);
    }
    let msg = res.statusText;
    let code: string | undefined;
    let details: unknown;
    try {
      const j = await res.json();
      msg = j.error ?? msg;
      code = j.code;
      details = j.details;
    } catch {
      /* ignore */
    }
    throw new ApiError(msg, res.status, code, details);
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? res.json() : (res.text() as unknown)) as Promise<T>;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public details?: unknown) {
    super(message);
  }
}

/** True when the failure means "server not reachable" (offline, down, proxy error, timeout). */
export function isNetworkError(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504);
}

export const remote = {
  // auth
  authStatus: () => req<{ setupRequired: boolean }>('/auth/status'),
  setup: (token: string, password: string) =>
    req<{ ok: true }>('/auth/setup', { method: 'POST', body: JSON.stringify({ token, password }) }),
  login: (password: string) =>
    req<{ ok: true }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => req<{ ok: true }>('/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    req<{ ok: true }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  me: () => req<{ authenticated: boolean }>('/auth/me'),

  // files
  tree: () => req<TreeNode>('/api/files/'),
  read: (path: string) =>
    req<{ path: string; content: string }>(`/api/files/content?path=${encodeURIComponent(path)}`),
  write: (path: string, content: string) =>
    req<{ ok: true }>('/api/files/content', { method: 'PUT', body: JSON.stringify({ path, content }) }),
  createFolder: (path: string) =>
    req<{ ok: true }>('/api/files/folder', { method: 'POST', body: JSON.stringify({ path }) }),
  rename: (from: string, to: string) =>
    req<{ ok: true }>('/api/files/rename', { method: 'PATCH', body: JSON.stringify({ from, to }) }),
  copy: (from: string, to: string) =>
    req<{ ok: true }>('/api/files/copy', { method: 'POST', body: JSON.stringify({ from, to }) }),
  remove: (path: string) =>
    req<{ ok: true; trashed?: string; deleted?: string }>(
      `/api/files/?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    ),
  // trash
  listTrash: () => req<{ items: TrashItem[] }>('/api/files/trash'),
  restoreTrash: (path: string) =>
    req<{ ok: true; restored: string }>('/api/files/trash/restore', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  deleteTrashItem: (path: string) =>
    req<{ ok: true }>(`/api/files/trash/item?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  emptyTrash: () => req<{ ok: true }>('/api/files/trash', { method: 'DELETE' }),
  uploadUrl: () => '/api/files/upload',
  upload: async (file: File, dir = 'attachments') => {
    const fd = new FormData();
    fd.append('dir', dir);
    fd.append('file', file);
    const res = await fetch('/api/files/upload', { method: 'POST', credentials: 'include', body: fd }).catch(() => {
      throw new ApiError('Network unreachable', 0);
    });
    if (!res.ok) throw new ApiError((await res.json().catch(() => ({}))).error ?? 'Upload failed', res.status);
    return res.json() as Promise<{ ok: true; path: string; size: number }>;
  },
  rawUrl: (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`,

  // search & links
  // limit omitted → server returns every match (panel renders them incrementally)
  search: (q: string, limit?: number) =>
    req<{ hits: SearchHit[] }>(
      `/api/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`,
    ),
  // per-note highlighted match contexts for the given paths (lazy, batched);
  // phrase=true matches the whole query as one needle (unlinked mentions)
  searchMatches: (query: string, paths: string[], matchCase = false, phrase = false) =>
    req<{ matches: NoteMatches[] }>('/api/search/matches', {
      method: 'POST',
      body: JSON.stringify({ query, paths, matchCase, phrase }),
    }),
  tags: () => req<{ tags: { tag: string; count: number }[] }>('/api/tags'),
  properties: () =>
    req<{ properties: { key: string; type: string; count: number }[] }>('/api/properties'),
  propertyTypes: () => req<{ types: Record<string, string> }>('/api/property-types'),
  setPropertyType: (key: string, type: string) =>
    req<{ types: Record<string, string> }>('/api/property-types', {
      method: 'POST',
      body: JSON.stringify({ key, type }),
    }),
  novaRelations: (path: string) =>
    req<{
      outgoing: import('@pluton/nova-core').Relation[];
      incoming: import('@pluton/nova-core').Relation[];
      diagnostics: import('@pluton/nova-core').Diagnostic[];
    }>(`/api/nova/relations?path=${encodeURIComponent(path)}`),
  novaTable: (o: import('@pluton/nova-core').TableOptions) => {
    const p = new URLSearchParams();
    if (o.query) p.set('q', o.query);
    if (o.columns?.length) p.set('columns', o.columns.join(','));
    if (o.sort) {
      p.set('sort', o.sort.key);
      p.set('dir', o.sort.dir);
    }
    if (o.limit) p.set('limit', String(o.limit));
    return req<import('@pluton/nova-core').TableResult>(`/api/nova/table?${p}`);
  },
  novaRelated: (path: string, limit = 8) =>
    req<{ related: import('@pluton/nova-core').RelatedSuggestion[] }>(
      `/api/nova/related?path=${encodeURIComponent(path)}&limit=${limit}`,
    ),
  backlinks: (path: string) =>
    req<{ backlinks: string[] }>(`/api/backlinks?path=${encodeURIComponent(path)}`),
  resolve: (target: string) =>
    req<{ path: string | null }>(`/api/resolve?target=${encodeURIComponent(target)}`),
  /** `relations: true` adds typed edges (`edge.type`); the default is plain links only. */
  graph: (relations = false) =>
    req<{
      nodes: { id: string; label: string; kind: 'note' | 'attachment' | 'unresolved'; tags: string[] }[];
      edges: { source: string; target: string; type?: string }[];
    }>(`/api/graph${relations ? '?relations=1' : ''}`),
  novaLocalGraph: (path: string, o: import('@pluton/nova-core').LocalGraphOptions = {}) => {
    const p = new URLSearchParams({ path, depth: String(o.depth ?? 1) });
    if (o.hideTypes?.length) p.set('hide', o.hideTypes.join(','));
    if (o.links === false) p.set('links', '0');
    return req<import('@pluton/nova-core').LocalGraph>(`/api/nova/local-graph?${p}`);
  },

  // ---- intelligence (Étape 4) ----
  novaSuggestions: (path: string, limit = 10) =>
    req<{ path: string; suggestions: import('@pluton/nova-core').Suggestion[] }>(`/api/nova/suggestions?path=${encodeURIComponent(path)}&limit=${limit}`),
  novaRediscover: (context: string[], limit = 12) =>
    req<{ suggestions: import('@pluton/nova-core').Suggestion[] }>(`/api/nova/rediscover?context=${encodeURIComponent(context.join(','))}&limit=${limit}`),
  novaHealth: () => req<{ report: import('@pluton/nova-core').HealthReport }>('/api/nova/health'),
  intelState: () => req<{ suggestions: Record<string, { status: string; at: number; until?: number }>; healthIgnored: Record<string, number> }>('/api/intel/state'),
  intelDecide: (id: string, status: 'dismissed' | 'snoozed' | 'accepted' | 'reset', days?: number) =>
    req<{ ok: true }>('/api/intel/decisions', { method: 'POST', body: JSON.stringify({ id, status, days }) }),
  intelIgnore: (id: string, ignored: boolean) => req<{ ok: true }>('/api/intel/health/ignore', { method: 'POST', body: JSON.stringify({ id, ignored }) }),
  intelApply: (b: { type: 'add-link'; from: string; to: string; confirm?: boolean; hash?: string; suggestionId?: string }) =>
    req<{ path: string; changed: boolean; hash?: string; preview: import('@pluton/nova-core').ChangePreview }>('/api/intel/apply', { method: 'POST', body: JSON.stringify(b) }),
  aiConfig: () => req<AiView>('/api/intel/ai/config'),
  aiSetConfig: (patch: unknown) => req<AiView>('/api/intel/ai/config', { method: 'PUT', body: JSON.stringify(patch) }),
  aiConsent: (provider: string, granted: boolean) => req<AiView>('/api/intel/ai/consent', { method: 'POST', body: JSON.stringify({ provider, granted }) }),
  aiTest: (provider: string) => req<{ ok: boolean; reply: string }>('/api/intel/ai/test', { method: 'POST', body: JSON.stringify({ provider }) }),
  aiJournal: () => req<{ entries: AiJournalEntry[] }>('/api/intel/ai/journal'),
  aiClearJournal: () => req<{ ok: true }>('/api/intel/ai/journal', { method: 'DELETE' }),
  aiExplain: (from: string, to: string, lang: string) => req<{ text: string }>('/api/intel/ai/explain', { method: 'POST', body: JSON.stringify({ from, to, lang }) }),
  aiRerank: (path: string) => req<{ suggestions: import('@pluton/nova-core').Suggestion[] }>('/api/intel/ai/rerank', { method: 'POST', body: JSON.stringify({ path }) }),
  aiReviewDuplicate: (from: string, to: string, lang: string) => req<{ verdict: 'duplicate' | 'different' | 'unsure'; reason: string }>('/api/intel/ai/review-duplicate', { method: 'POST', body: JSON.stringify({ from, to, lang }) }),

  wfList: () => req<{ workflows: WfEntry[]; pending: number }>('/api/workflows'),
  wfCatalog: () => req<import('@pluton/nova-core').WorkflowCatalog>('/api/workflows/catalog'),
  wfSave: (id: string, wf: unknown, ifRevision?: number) => req<import('@pluton/nova-core').Workflow>(`/api/workflows/${id}${ifRevision !== undefined ? `?ifRevision=${ifRevision}` : ''}`, { method: 'PUT', body: JSON.stringify(wf) }),
  wfVersions: (id: string) => req<{ versions: { revision: number; workflow: import('@pluton/nova-core').Workflow }[] }>(`/api/workflows/${id}/versions`),
  wfDelete: (id: string) => req<{ ok: true }>(`/api/workflows/${id}`, { method: 'DELETE' }),
  wfPreview: (id: string, scope: 'note' | 'vault', path?: string) => req<WfPreview>(`/api/workflows/${id}/preview`, { method: 'POST', body: JSON.stringify({ scope, path }) }),
  wfRun: (id: string, scope: 'note' | 'vault', path: string | undefined, digest: string) => req<WfRun>(`/api/workflows/${id}/run`, { method: 'POST', body: JSON.stringify({ scope, path, digest, confirm: true }) }),
  wfProposals: () => req<{ proposals: WfProposal[] }>('/api/workflows/proposals'),
  wfApprove: (id: string, digest: string) => req<WfRun>(`/api/workflows/proposals/${id}/approve`, { method: 'POST', body: JSON.stringify({ digest, confirm: true }) }),
  wfReject: (id: string) => req<{ ok: true }>(`/api/workflows/proposals/${id}/reject`, { method: 'POST' }),
  wfHistory: () => req<{ runs: WfRun[] }>('/api/workflows/history'),
  wfUndo: (runId: string) => req<{ restored: string[]; skipped: string[] }>(`/api/workflows/history/${runId}/undo`, { method: 'POST' }),
  reindex: () => req<{ ok: true }>('/api/reindex', { method: 'POST' }),

  // ui state (workspace persistence, shared across browsers)
  getUiState: () => req<any>('/api/uistate/'),
  putUiState: (state: any, clientId: string) =>
    req<{ ok: true }>('/api/uistate/', {
      method: 'PUT',
      headers: { 'X-Client-Id': clientId },
      body: JSON.stringify(state),
    }),

  // settings
  getSettings: () => req<any>('/api/settings/'),
  putSettings: (patch: any) => req<any>('/api/settings/', { method: 'PUT', body: JSON.stringify(patch) }),
  browse: (dir?: string) =>
    req<{ dir: string; parent: string; roots: string[]; folders: { name: string; path: string }[] }>(
      `/api/settings/browse${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`,
    ),

  // git
  gitStatus: () => req<any>('/api/git/status'),
  gitInit: () => req<any>('/api/git/init', { method: 'POST' }),
  gitClone: () => req<any>('/api/git/clone', { method: 'POST' }),
  gitPull: () => req<{ message: string }>('/api/git/pull', { method: 'POST' }),
  gitCommit: (message?: string) =>
    req<{ message: string }>('/api/git/commit', { method: 'POST', body: JSON.stringify({ message }) }),
  gitPush: () => req<{ message: string }>('/api/git/push', { method: 'POST' }),
  gitSync: (message?: string) =>
    req<{ ok: boolean; log: string[] }>('/api/git/sync', { method: 'POST', body: JSON.stringify({ message }) }),
  gitLog: (path: string) =>
    req<{ commits: GitCommit[] }>(`/api/git/log?path=${encodeURIComponent(path)}`),
  gitShow: (hash: string, path: string) =>
    req<{ content: string }>(`/api/git/show?hash=${encodeURIComponent(hash)}&path=${encodeURIComponent(path)}`),

  // api keys
  listKeys: () => req<{ keys: any[] }>('/api/keys/'),
  createKey: (name: string, scopes: string[]) =>
    req<{ key: string; record: any }>('/api/keys/', { method: 'POST', body: JSON.stringify({ name, scopes }) }),
  revokeKey: (id: string) => req<{ ok: boolean }>(`/api/keys/${id}`, { method: 'DELETE' }),

  // public shares
  listShares: () => req<{ shares: ShareRecord[] }>('/api/shares/'),
  createShare: (path: string) =>
    req<{ share: ShareRecord }>('/api/shares/', { method: 'POST', body: JSON.stringify({ path }) }),
  setShareEnabled: (id: string, enabled: boolean) =>
    req<{ share: ShareRecord }>(`/api/shares/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  deleteShare: (id: string) => req<{ ok: true }>(`/api/shares/${id}`, { method: 'DELETE' }),
  // password = null clears the share's password
  setSharePassword: (id: string, password: string | null) =>
    req<{ share: ShareRecord }>(`/api/shares/${id}`, { method: 'PATCH', body: JSON.stringify({ password }) }),
  // NOTE: the public-facing /share/<id> page is fully server-rendered (SSR) —
  // the SPA never fetches /public/shares/* itself.

};

export interface AiView {
  enabled: boolean;
  providers: Record<'ollama' | 'openai', { enabled: boolean; baseUrl: string; model: string; embedModel: string; hasKey: boolean; dataLeaves: boolean; consent: boolean; consentAt: number | null }>;
  features: Record<string, { provider: 'ollama' | 'openai' | null }>;
  featureInfo: Record<string, { id: string; sends: string; kind: string }>;
}
export interface AiJournalEntry { at: number; feature: string; provider: string; model: string; remote: boolean; paths: string[]; chars: number; ok: boolean; ms: number; error?: string }
export interface WfEntry { id: string; workflow: import('@pluton/nova-core').Workflow | null; errors: { path: string; message: string }[] }
export interface WfPreview { workflowId: string; revision: number; scope: 'note' | 'vault'; plans: import('@pluton/nova-core').Plan[]; digest: string; affected: number; truncated: boolean }
export interface WfProposal { id: string; at: number; workflowId: string; revision: number; name: string; path: string; trigger: string; plan: import('@pluton/nova-core').Plan; digest: string }
export interface WfRun { id: string; at: number; workflowId: string; revision: number; name: string; mode: string; results: { kind: string; path: string; status: string; reason?: string }[]; notices: string[]; undone?: boolean; undoable: boolean }
