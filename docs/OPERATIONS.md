# Installation and operations

## Requirements

- Node.js 22.12 or newer and npm for a direct installation (the Docker image uses Node 22).
- Git is needed only for Git remote synchronization.
- Docker Engine with Docker Compose v2 for the container installation.

The first-run administrator account has no default password. On first start, use the one-time setup
token printed in the server log to set a password of at least eight characters. Keep that token
private. Setting `PLUTON_PASSWORD` before starting skips the setup screen; protect the environment
file and remove the variable if it is no longer needed. See [AUTH.md](AUTH.md) for recovery and
upgrade behavior.

## Direct installation

Run these commands from the repository root:

```sh
npm ci
npm run build
npm start
```

Open `http://localhost:8787`. To develop the UI and server together, run `npm run dev`; Vite is at
`http://localhost:5173` and the API server at `http://localhost:8787`.

On Windows, npm creates local workspace links; `npm ci` succeeded in the current Windows
environment. If your installation reports `EPERM` or `EACCES` on a workspace symlink, enable
Windows Developer Mode or use a terminal with permission to create symbolic links rather than
changing the workspace configuration. More detail is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Windows portable release

Each successful push to `main` runs all CI checks and creates a separate GitHub Release linked to
that commit. The release includes a Windows x64 ZIP containing Pluton and its Node.js runtime, a
link to the published Docker image, quick-start instructions for both, and a source ZIP for that
commit.

For the portable ZIP, extract it and run `Start-Pluton.cmd`; no separate Node.js installation is
needed. The launcher opens Pluton in the browser at `http://127.0.0.1:8787` and prints the first-run
setup token in the server window.

The vault and server settings are stored under `%LOCALAPPDATA%\Pluton`, separately from the
application folder so they survive replacing the application during an update. The folder picker is
limited to the current Windows user profile. Git must be installed separately to use Git
synchronization.


## Docker

Install Docker Engine and Compose v2 first. Create a host folder for your vault, then copy and edit
the example environment file:

```powershell
New-Item -ItemType Directory -Force .\my-vault
Copy-Item .env.example .env
```

```sh
mkdir -p ./my-vault
cp .env.example .env
```

Set `VAULT_HOST_PATH=./my-vault` in `.env`, and optionally set a strong `PLUTON_PASSWORD`. Keep the
file private; `.env` is ignored by Git. Start the container:

```sh
docker compose up -d --build
docker compose logs pluton
```

Visit `http://localhost:8787`. With an empty password variable, retrieve the one-time setup token
from the private container log. Compose mounts the vault at `/vault` and persists server state in
the named `pluton-data` volume at `/data`. The default vault path is the bundled `sample-vault`.

### GitHub Container Registry

The GitHub Actions workflow builds the Docker image for pull requests but does not publish it.
After the full CI job succeeds, pushes to `main` publish
`ghcr.io/pyronixus/pluton:latest`, `:main` and a commit-specific `:sha-...` tag. Pushing a version tag
such as `v1.2.3` publishes that version tag and its commit-specific tag. The image is an artifact to
run on your own Docker host; GitHub Actions and GHCR do not run the Pluton server. You can also use
**Actions → CI → Run workflow** on `main` to publish manually.

Pull the latest image with:

```sh
docker pull ghcr.io/pyronixus/pluton:latest
```

The first published package may be private. To allow unauthenticated pulls, change its visibility
to **Public** in the repository owner's GitHub Packages settings. Keep vault and `/data` storage
persistent when running the image; see the Compose configuration above for the required mounts and
security settings.

To expose Pluton only to the local machine behind a TLS reverse proxy, set `HTTP_BIND=localhost`
in Docker Compose or `HOST=localhost` for a direct install. Review `TRUST_PROXY` against the proxy
topology. Do not expose a public deployment without TLS, authentication and protected persistent
storage.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Server HTTP port |
| `HOST` | `localhost` | Server bind address |
| `VAULT_PATH` | `./sample-vault` | Direct-install vault path |
| `DATA_DIR` | `./data` | Persistent server settings and state |
| `ALLOWED_ROOTS` | unset | Comma-separated roots the folder picker may browse |
| `PLUTON_PASSWORD` | unset | Optional initial/recovery password |
| `TRUST_PROXY` | `true` | Express proxy trust setting; configure for your actual network topology |
| `PLUTON_WATCH` | `auto` | `auto` or `polling` vault watch mode |
| `PLUTON_WORKFLOW_DEBOUNCE_MS` | `1500` | Workflow file-event debounce |
| `NODE_OPTIONS` | not set by the direct install | Optional Node runtime flags |

Docker Compose additionally reads `VAULT_HOST_PATH`, `HTTP_BIND` and `HTTP_PORT` from `.env`; it
sets container paths, `HOST`, `PORT` and `NODE_ENV` itself. `.env.example` is the canonical
deployment template. Git, API-key, share and AI-provider settings are managed in the UI and stored
under `DATA_DIR`.

For large Linux vaults, the native watcher may need a higher `fs.inotify.max_user_watches` limit.
`PLUTON_WATCH=polling` is a fallback that can use more CPU.

## Backup and restore

Back up **both** the complete vault directory and `DATA_DIR` (or the Docker `/data` volume). Stop
Pluton before taking a filesystem-level copy so settings and histories are consistent. Encrypt and
restrict access to backups: they can contain notes, authentication material, API-key metadata,
provider credentials and workflow history. A Git remote is useful history/synchronization, not a
complete backup of server state.

To restore, stop Pluton, restore the vault and data directory from the same backup set, preserve
their paths or update `VAULT_PATH`/`DATA_DIR`, then start Pluton and verify login and note access.
The browser's IndexedDB cache is separate and is not a reliable backup. The in-app ZIP export
contains text notes stored on that device; the export reports text notes listed in the tree that
have not yet been cached. It does not replace a full server backup of attachments, settings or
server state.

## Git remote sync

Git sync is optional and configured in Settings. It can initialize/clone a repository, commit vault
changes, pull and push to the configured remote, and use Git LFS when installed. HTTPS credentials
and remote URLs are sensitive: use a narrowly scoped token, never paste it into a public issue or
commit, and keep `DATA_DIR` private. Review conflict/status information before relying on
automation. Git sync does not mirror app settings or replace the backup procedure above.

## Updates

1. Read the release notes and check compatibility requirements.
2. Make and verify a backup of the vault and `DATA_DIR`.
3. Stop the running server/container.
4. Update the source from a trusted release/repository, then run `npm ci` and `npm run build` for a
   direct deployment, or `docker compose up -d --build` for Docker.
5. Start Pluton and verify `/healthz`, login, vault access and any enabled integrations.

For Docker, `docker compose down` removes the container/network but keeps the named data volume
unless explicitly asked to remove volumes; never use volume-removal flags as part of a routine
update. No hosted updater or automatic application migration service is provided.
