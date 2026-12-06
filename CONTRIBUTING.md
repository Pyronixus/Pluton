# Contributing to Pluton

Thank you for contributing.

## Development setup

Requirements:
- Node.js 22.12 or newer (the Docker image uses Node 22)
- npm (the lockfile and npm workspaces are authoritative)
- Git
- Chromium for end-to-end tests; CI installs it with Playwright

### Windows

The monorepo uses npm workspaces. npm creates local workspace links for
`@pluton/nova-core`, `@pluton/server`, and `@pluton/web`; `npm ci` succeeded in
the current Windows environment. If your Windows installation reports `EPERM`
or `EACCES` while creating these links, enable **Settings → Privacy & security
→ For developers → Developer Mode**, or use a terminal permitted to create
symbolic links. This restriction depends on the local Windows configuration.

Do not work around this with `--install-links`, `--workspaces=false`, or by
removing workspaces. Those settings would change or bypass the monorepo
installation model.

```bash
npm ci
npm run dev
```

The web app runs on `http://localhost:5173`; the server runs on `http://localhost:8787`.

## Validation

From the repository root, install the locked dependencies and run the relevant checks:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run test:e2e
```

`npm run test:e2e` builds the application and runs `e2e/prepare-browser.mjs` before Playwright.
For a selected Playwright file, build first and prepare the browser before invoking `npx playwright test`.
The development server is Vite on port 5173 and the API server is on port 8787; Vite proxies API and
WebSocket requests to the latter. See [architecture](docs/ARCHITECTURE.md) and
[operations](docs/OPERATIONS.md) for runtime details.

Do not disable or delete tests to make a run pass. Document unrelated environment failures and include exact commands/results in `docs/PROGRESS.md` for larger changes.

## Changes

- Keep Markdown files as the vault source of truth.
- Keep `packages/nova-core` independent from DOM and Node APIs.
- Keep server and browser behavior aligned by using NOVA for shared parsing, graph, search, and intelligence behavior.
- Preserve offline behavior and reversible, confirmed writes.
- Use the existing locale catalog for new user-facing strings.
- Never add credentials, personal vault data, database files, or machine-local paths to commits.
- Keep changes focused and preserve the applicable license notices in [NOTICE](NOTICE).

## Pull requests

Include:
- a concise description of the behavior change;
- the relevant unit/e2e tests;
- validation commands and results;
- migrations or known compatibility limitations;
- screenshots for intentional UI changes.

The GitHub Actions workflow runs typecheck, unit tests, build, selected Playwright suites and a Docker
image build on Ubuntu. Passing locally does not replace checking the workflow result for a pull request.
