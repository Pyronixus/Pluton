# Architecture

## Components

```text
Browser (React / Vite PWA)
  ├─ IndexedDB cache and offline write queue
  ├─ NOVA web worker for local indexing and graph/search work
  └─ HTTP API + authenticated WebSocket
        ↓
Node.js server (Express)
  ├─ auth, files, search, settings, Git, shares, workflows and NOVA routes
  ├─ vault filesystem watcher and realtime events
  └─ NOVA core + derived search/file indexes
        ↓
Markdown vault (source of truth)       DATA_DIR (settings and server state)
```

The browser UI is built into `server/public`; the same server serves the single-page app and API.
In development, Vite serves the UI on port 5173 and proxies API, authentication, share and WebSocket
requests to the server on port 8787.

## Packages

- `packages/nova-core` is pure TypeScript shared by server and browser. It parses notes and their
  frontmatter, resolves links, and computes search, relations, graph, suggestions and diagnostics.
  The index is derived; the Markdown vault remains authoritative.
- `server` contains the Express API, authentication and filesystem services. It watches the vault
  for changes, refreshes indexes and broadcasts authorized realtime events.
- `web` contains the React interface, editor, IndexedDB persistence, service worker and Web Workers.
- `sample-vault` contains example notes only; replace it with a private vault for real use.

## State and persistence

| Location | Contents | Source of truth? |
|---|---|---|
| `VAULT_PATH` (Docker: `/vault`) | Notes, attachments, trash and `.pluton/` metadata | Yes |
| `DATA_DIR` (Docker: `/data`) | Server settings, auth material, API-key metadata, AI secrets/journal, workflow history/undo, derived index cache | Mixed; back up all of it |
| Browser IndexedDB | Cached text notes, tree/UI state and pending operations | Device-local working copy; not a server backup |
| Browser Cache Storage | App shell and recently viewed supported attachments | Disposable cache |

NOVA's snapshot and browser indexes are rebuildable. Settings, API/AI credentials, histories and the
vault's `.pluton/` configuration are not merely disposable indexes. See [backup and restore](OPERATIONS.md#backup-and-restore).

## Request and indexing flow

The server loads settings and initializes authentication, NOVA and file indexes before it listens
for requests. Note writes update the vault and indexes; filesystem events cover external changes.
The browser reads from its local cache when possible, fetches files as needed, and updates the cache
and local index. This shared core keeps server and browser knowledge operations aligned.

NOVA and its query language are documented in [NOVA.md](NOVA.md). Authentication boundaries,
API-key scopes and endpoints are in [AUTH.md](AUTH.md) and [API.md](API.md).
