# Offline cache and synchronization

Pluton is offline-first for content already present in the browser, not a promise that every vault
file is downloaded to every device. The server-side Markdown vault remains authoritative.

## Browser cache

- Text notes are copied into IndexedDB as the browser fetches them. The background sync process also
  downloads changed/new text files from the server; currently it skips individual text files at or
  above 5 MB.
- The local NOVA index powers cached-note search, links, tags and graph views without a live server.
- The service worker caches the application shell and supported attachments after they are viewed.
  It does not make uploads or uncached server data available offline.
- IndexedDB and Cache Storage are unencrypted browser storage. Browser quota, eviction, clearing
  site data or device loss can remove the local copy. Keep server-side backups.

## Queued changes

Note edits and supported file operations are recorded locally first. The client flushes queued work
in order when it can reach the server, with exponential retry backoff. Signing out or losing the
browser profile does not transfer a pending queue to another device; reconnect and allow pending
changes to sync before clearing browser storage.

When a note changed on the server since the browser's base copy and also differs from the local
edit, Pluton preserves the local edit in a sibling file named like
`Note (conflict YYYY-MM-DD).md` and refreshes the original from the server. Review and merge both
copies manually. This protects that detected case; it is not a general-purpose collaborative editor
or a substitute for backups.

## Git remote synchronization is separate

The optional Git integration operates on the server's vault, not on the browser's IndexedDB queue.
It can commit, pull and push a configured Git remote and supports Git LFS patterns when Git LFS is
installed. Configure it under Settings only after backing up the vault. Git sync is not enabled by
default and is not required for local/offline use. See [operations](OPERATIONS.md#git-remote-sync).

For endpoint details, see [API.md](API.md); for data locations and architecture, see
[ARCHITECTURE.md](ARCHITECTURE.md).
