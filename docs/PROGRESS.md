# Pluton preparation report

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
