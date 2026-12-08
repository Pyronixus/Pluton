<div align="center">

<img src="web/public/icons/icon-192.png" width="96" alt="Pluton" />

# Pluton

**An offline-first, keyboard-driven knowledge base.**
Plain Markdown files, a glacial dark interface, and a local cache that keeps working when the connection drops.

</div>

---

## What is Pluton?

Pluton is a self-hosted note-taking app. Your vault is a folder on the server. The browser mirrors
text files into IndexedDB as they are loaded and synchronizes queued edits in the background; only
content already cached on a device is available offline.

- **Offline-first** — read, write, search and browse cached content without a connection. Changes queue up and sync on reconnect; detected concurrent edits are kept as a `(conflict date)` copy.
- **Installable PWA** — service worker + manifest; works like a desktop app.
- **Fast** — search, backlinks, tags and graph run from a local index in Web Workers.
- **Keyboard-first** — command palette, quick capture, silence mode, tab and panel navigation.
- **Orbit** — resurfaces old, orphaned or related notes so you can link them back in.
- **Portable** — Markdown + wikilinks + JSON Canvas; export the text notes cached on a device as a `.zip`.

Also included: Live Preview editor (CodeMirror 6), canvas boards, properties, callouts, math, Mermaid,
optional Git remote sync with LFS, public share links, version history, trash, and a REST agent API.

## Documentation

- [Full documentation index](docs/README.md)
- [Installation, configuration, backups and updates](docs/OPERATIONS.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Offline cache and synchronization](docs/SYNC.md)
- [NOVA knowledge core](docs/NOVA.md) · [Orbit rediscovery](docs/ORBIT.md)
- [Agent API](docs/API.md) · [Authentication](docs/AUTH.md) · [Workflows](docs/WORKFLOWS.md)
- [Interface and accessibility notes](docs/UX.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [Current project status](docs/PROGRESS.md)

## Quick start

Requires **Node ≥ 22.12** (and `git` for vault sync).

```bash
npm ci
npm run build
npm start            # http://localhost:8787
```

Development (server on :8787, web dev server on :5173, proxied):

```bash
npm ci
npm run dev          # open http://localhost:5173
```

There is **no default password**. On first start Pluton prints a one-time **setup token** in the
server log (and stores it in `<data>/setup-token`); enter it in the browser to choose your password.
Alternatively set `PLUTON_PASSWORD` to skip the setup step. See [the authentication guide](docs/AUTH.md).

Tests: `npm test` (Vitest). `npm run typecheck` and `npm run build` build the shared core first.

### Docker

See [Docker installation and operations](docs/OPERATIONS.md#docker) for setup, persistence and updates.

### Windows portable release

Each successful push to `main` creates a GitHub Release linked to that commit, with a Windows x64
ZIP containing its own Node runtime and quick-start instructions for the ZIP and Docker image.
Extract the ZIP and run `Start-Pluton.cmd`; Node.js does not need to be installed. Your vault and
settings are kept under `%LOCALAPPDATA%\Pluton`. Git must be installed separately only if you use
Git synchronization. See [installation and operations](docs/OPERATIONS.md#windows-portable-release).

## Keyboard shortcuts

`Mod` = Ctrl on Windows/Linux, ⌘ on macOS. Press **F1** in the app for the full, searchable list.

| Action | Shortcut |
|---|---|
| Command palette / quick open | `Mod+P` / `Mod+O` |
| Quick capture (Inbox or today's note) | `Mod+Shift+K` |
| Silence mode | `Mod+Shift+M` (`Esc` to leave) |
| Search · Graph · Orbit | `Mod+Shift+F` · `Mod+Shift+G` · `Mod+Shift+O` |
| Left / right sidebar | `Mod+\` or `Mod+Shift+L` · `Mod+Shift+B` |
| Next / previous tab | `Mod+Alt+→` / `Mod+Alt+←` |
| Back / forward | `Alt+←` / `Alt+→` |
| New note · today's note · save | `Mod+N` · `Mod+Shift+D` · `Mod+S` |
| Wikilink around selection · toggle task | `Mod+K` · `Mod+Enter` |

In the palette: `↵` opens, `Mod+↵` opens to the side, `Shift+↵` creates a note, `>` filters commands.

## How offline works

```
UI ─► api.ts ─┬─► IndexedDB  (notes, tree, sync queue)  ◄── source of truth in the browser
              ├─► sync.ts    (FIFO queue, backoff, conflict copies)
              └─► Web Workers (search/backlinks/tags/graph index · graph layout)
Service Worker: app shell + attachments cache
```

- Reads use the local copy when available; the server is contacted to fetch uncached files and check for changes.
- Writes land locally first and are flushed in order; a failed request never loses data.
- If a note changed on the server while you edited offline, your version is saved as `Name (conflict YYYY-MM-DD).md`.
- Text files are mirrored as they are loaded; attachments (images, PDFs…) are cached after viewing. Uploading needs a connection.
- **Settings → Backup & Import** exports every note on the device as a zip and imports zips or `.md` files without overwriting.

## Configuration

Docker (`.env`, read by `docker-compose.yml`):

| Var | Default | Description |
|---|---|---|
| `VAULT_HOST_PATH` | `./sample-vault` | Host folder mounted at `/vault` |
| `HTTP_BIND` / `HTTP_PORT` | `localhost` / `8787` | Published interface and port |
| `PLUTON_PASSWORD` | – | Login/recovery password (no first-run setup step when set) |
| `PLUTON_WATCH` | `auto` | File watching: `auto` or `polling` |
| `TRUST_PROXY` | `true` | Proxy trust for HTTPS cookie detection |

Server (for direct `npm start` deployments; Docker sets its own paths):

| Var | Default | Description |
|---|---|---|
| `PORT` | `8787` | HTTP port |
| `HOST` | `localhost` | Server bind address |
| `VAULT_PATH` | `./sample-vault` | Notes folder |
| `DATA_DIR` | `./data` | `settings.json` and index |
| `ALLOWED_ROOTS` | – | Roots the vault picker may browse |
| `PLUTON_PASSWORD` | – | Login/recovery password (no first-run setup step when set) |
| `TRUST_PROXY` | `true` | Express proxy trust setting; configure for your actual proxy topology |
| `PLUTON_WATCH` | `auto` | `auto` or `polling` vault watch mode |
| `PLUTON_WORKFLOW_DEBOUNCE_MS` | `1500` | Workflow file-event debounce |
| `NODE_OPTIONS` | Unset (Docker sets 4 GB) | Optional Node runtime flags |

Git remote, API-key metadata, share links and theme live in **Settings** and are stored in `data/settings.json`.
Provider credentials are stored separately in `data/ai-secrets.json`; AI journal and workflow history
are also in `data/`. Per-vault metadata (e.g. property types) lives in `<vault>/.pluton/`.
Back up both the vault and `DATA_DIR`; see [operations](docs/OPERATIONS.md#backup-and-restore).

Behind a reverse proxy, bind to loopback (`HTTP_BIND=localhost` in Docker Compose or
`HOST=localhost` for a direct install) and terminate TLS in front of `http://localhost:8787`.
For large vaults raise `fs.inotify.max_user_watches` (e.g. `524288`) instead of using polling.

## Themes

**Pluton** (deep glacial dark, default) and **Aube** (light). Tokens are defined in
`web/src/styles/pluton.css`; the palette comes from the app icon.

## Agent API

REST API for AI agents, authenticated with API keys created in **Settings → API Keys**.
See [docs/API.md](docs/API.md).

## Project layout

```
packages/nova-core/   NOVA: shared knowledge core (parsing, links, relations, search) — used by server AND browser worker
server/   Express + TypeScript API (routes, services, middleware)
web/      React + Vite PWA (components, lib, workers, styles) — built into server/public
docs/     API.md, NOVA.md, AUTH.md, UX.md, audit/
sample-vault/   example notes
```

Stack: Node 22.12+ · Express · React 18 · Vite · CodeMirror 6 · PixiJS · d3-force · MiniSearch · IndexedDB (`idb`) · Workbox · simple-git.

## Security notes

- The password is scrypt-hashed (min. 8 characters); the JWT secret is generated on first run. There is no default password; first-run setup needs a one-time token.
- API keys are hashed at rest, scoped (`read`/`write`/`search`) and rate-limited.
- File paths are guarded against traversal; the vault picker is confined to `ALLOWED_ROOTS`.
- Git credentials and API-key metadata live in `data/settings.json`; AI provider credentials live in
  `data/ai-secrets.json`. Keep all of `/data` private.
- Notes cached in the browser are stored unencrypted on that device.

## License

[MIT](LICENSE). Pluton is derived from the open-source [WebObsidian](https://github.com/xnohat/WebObsidian)
project by xnohat. Attribution and third-party licensing context are summarized in [NOTICE](NOTICE).

## Contributing and security

- See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and validation.
- See [SECURITY.md](SECURITY.md) to report vulnerabilities privately.

## Known limits

- AI providers are optional and disabled by default. Non-loopback provider URLs require explicit consent.
- No real AI provider or Docker engine was used for release validation unless the corresponding command is recorded in `docs/PROGRESS.md`.
- The browser stores an unencrypted IndexedDB cache of vault content; use device encryption and backups for sensitive notes.
- Full interface migration to typed catalogs is still completed incrementally; legacy DOM translations remain for older screens.
- No published release, hosted service, or managed cloud storage is implied by this repository. This is self-hosted software; operators provide their own server, backups, TLS and any Git remote.
