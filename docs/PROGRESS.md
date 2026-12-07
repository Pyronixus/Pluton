# Pluton preparation report

## 2026-12-07 - Product Excellence Sprint

### Status and changes

- Target repository checked under `Documents/code/React/Pluton`: local branch present and initial working tree clean. Work was performed only in this copy.
- Added deferred loading for GraphView, TableView, and CanvasView with an accessible, translated loading state. Mermaid and KaTeX were already deferred; PixiJS was already loaded when the graph opened.
- Quick Capture is translated across all six languages. The “Link source note” keyboard option adds an optional wikilink to the captured entry; the draft is cleared only after confirmed local persistence.
- Atomic IndexedDB conflict resolution: if an edit arrives while the conflict is being sent, the remote copy remains at its original path and the newest local version is transferred to the conflict copy, then synchronized separately. Modification stamps continue to increase even when two writes occur in the same millisecond.
- Server writes now invalidate the mtime cache immediately so the next tree detects a remote modification without waiting for a watcher.
- Reading a missing note path now returns a generic 404 after safe resolution instead of allowing ENOENT to become a 500.
- Atomic settings writes include bounded retries for transient Windows EPERM/EACCES/EBUSY locks.
- Added `npm run check:i18n`, which checks missing/extra keys and `{…}` variables across all six catalogs. Result: 335 aligned keys.

### Sprint verification

| Check | Result |
|---|---|
| `npm ci` | Passed; 870 packages added. npm audit reports four known moderate vulnerabilities; no automatic fix was applied. |
| `npm run check:i18n` | Passed: 335 keys aligned across six languages. |
| `npm run typecheck` | Passed for NOVA, server, and web. |
| `npm test` | Passed: 306 tests across 23 files. |
| `npm run build` | Passed. The two specialized-chunk warning remains below. |
| E2E source-link capture | Passed in Chrome against a temporary synthetic vault. |
| E2E global graph | Passed after deferred loading against a synthetic vault. |
| E2E concurrent conflict | Passed: the remote remains at the original, the local copy contains both edits, and synchronization succeeds. |
| E2E local graph | Passed against a synthetic vault. |
| `git diff --check` | Passed; no remote change or publication. |

The entry chunk decreased from 581.29 KB (176.57 KB gzip) to 473.77 KB (144.02 KB gzip) in the pre/post-sprint builds. The build still reports the CodeMirror (1.58 MB) and ELK (1.50 MB) chunks; no real or comparative startup benchmark was performed. NOVA, Orbit, backups, and synchronization outside conflict resolution were not redesigned.

### Remaining limitations

- Historical screens still use the legacy i18n bridge in some places; the complete interface-string migration has not been completed.
- Backup restores and GitHub Actions remain unverified locally, as noted in the previous preparation report.
- Moderate npm advisories from the Workbox toolchain remain to be reviewed; no risky update or override was applied.
- Playwright E2E scenarios for capture, concurrent conflicts, and graphs were executed; the complete E2E suite was not.
- No GitHub change, commit, push, release, migration, or user-vault test was performed.

Last verification: 2026-12-06, Windows, Node.js 22.23.2, npm 10.9.8.

## General state

Pluton is a self-hosted Markdown vault application with a Node.js server, a React PWA, and the NOVA knowledge core. The repository contains substantial implementation and CI configuration, but this report is not a release certification.

No commit, push, remote configuration, or GitHub publication was performed.

## Implemented features

- Server-side Markdown vault with React PWA, editor, search, graph, tags, tables, canvas, trash, and version history.
- IndexedDB cache and queued offline operations. Only content mirrored or loaded on a device is available offline.
- NOVA shared between server and browser: links, relations, search, graph, diagnostics, and suggestions.
- Orbit uses NOVA for rediscovery and connection suggestions.
- Workflows with validation, preview, confirmation, event proposals, revisions, history, and undo.
- Scoped API keys, public shares, optional Git remote synchronization, and optional consent-controlled AI providers.

## Verification results

| Check | Result |
|---|---|
| `npm ci` | Passed; 884 packages installed. |
| `npm run typecheck` | Passed. |
| `npm test` | Passed: 304 tests across 22 files. |
| `npm run build` | Passed: NOVA, web PWA, and server builds. |
| `node e2e/prepare-browser.mjs` | Passed. |
| Playwright targeted tests | Dialog, editor, automation, and visual captures were tested separately. Dialog, automation, and visual captures pass. The editor scenario passes until Windows fixture cleanup, where `EBUSY` remains possible. |
| Internal Markdown links | 68 internal links checked; no missing target or heading anchor. |
| Secret exclusions | `.env`, `data/`, vault folders, `node_modules/`, build output, and Playwright output are excluded by repository rules. |
| Docker | Passed: Docker Desktop 4.101.0 and Engine 29.10.1. `docker compose config` passed, image `pluton:publication-check` built successfully, and a temporary container passed `/healthz` and `/auth/status`. |
| GitHub Actions | Configuration inspected; workflow not executed locally. |
| Production dependency audit | Passed: 0 vulnerabilities. |

## Dependency status

- `simple-git` upgraded to 4.2.0.
- `zod` upgraded to 4.6.7.
- `katex` upgraded to 0.19.1.
- `mermaid` upgraded to 12.4.1.
- Vite upgraded to 8.4.1.
- Vitest upgraded to 5.1.2.
- Playwright upgraded to 1.65.2.

The full audit still reports four moderate PWA build-tool advisories (`glob` and `minimatch`). They are in the Workbox build chain, not production server routes or authentication. The proposed downgrade to `vite-plugin-pwa@1.1.0` is incompatible with Vite 8. Unsafe overrides were rejected. Details are in [SECURITY.md](../SECURITY.md#dependency-audit-status).

## Remaining blockers

- Windows Playwright cleanup: `EBUSY` while removing a temporary vault directory.
- Backup restore and GitHub Actions are not locally verified.
- 4 moderate development-tool advisories remain in PWA/Workbox.
- Third-party license inventory has not been generated from the complete distributed asset set.
- GitHub repository metadata and private vulnerability reporting have not been configured.

## Publication conclusion

**Ready with one explicit exception.** Production dependencies are clear, Docker Compose/build/container smoke tests pass, English documentation is complete, and build/typecheck/test surfaces pass. The only unresolved technical exception is intermittent Windows `EBUSY` during Playwright temporary-directory cleanup. GitHub publication remains exclusively the maintainer's action.

## 2026-12-07 - Product Excellence Sprint 2

- Search is translated through the typed catalogs in all six locales. Results use locale-aware plural forms, and users can distinguish no matches from a failed search. A request sequence guard prevents an older response from replacing results for a newer query.
- Bookmarks and Recent use typed translations for their headings, empty states, context-menu actions, and notifications. Row actions are native buttons with accessible labels and visible keyboard focus.
- Orbit tabs support Left/Right Arrow, Home, and End navigation with roving focus. The tab panel is labelled, suggestion titles are native buttons, and the loading state is translated and announced to assistive technology.
- `npm run check:i18n`: passed, 365 keys aligned across six locales. `npm run typecheck`: passed. `npm test`: passed, 308 tests across 23 files. `npm run build`: passed. Focused Playwright search and Orbit keyboard tests: 2 passed against synthetic vaults. `git diff --check`: passed.
- The web entry chunk is 483.08 KB (146.38 KB gzip). CodeMirror (1.58 MB) and ELK (1.50 MB) remain specialized large chunks; no chunking change was made.
- This sprint did not change NOVA indexing algorithms, backup restoration, or other historical legacy-translation screens. The existing moderate Workbox toolchain advisories remain open. No user vault, GitHub service, or remote repository operation was used.
- See [MASTERCLASS-REPORT.md](MASTERCLASS-REPORT.md) for scope, verification, limitations, and the recommended next step.
