# Historical technical audit

This file records the initial repository audit. It is retained for historical context and is not a current specification.

## Initial findings

- The project is an npm workspace containing NOVA, the Express server, and the React/Vite PWA.
- Markdown files are the vault source of truth.
- Browser state, generated indexes, settings, and server state have distinct persistence locations.
- NOVA replaces legacy derived search and graph indexes without replacing Markdown storage.
- Authentication, API-key scopes, path traversal protection, symlink checks, and private setup state require explicit security review.

## Known debt identified during the audit

- The legacy build and type errors were fixed before NOVA migration.
- The old DOM-based translation mechanism was replaced by typed locale catalogs, but some legacy strings remain.
- A secondary editor, typed relations, local graph, and identity work were planned and subsequently implemented.
- Windows test cleanup, Docker availability, and visual snapshot stability were identified as environment-sensitive validations.
- The historical audit remains subordinate to current code, tests, [PROGRESS.md](../PROGRESS.md), and the current operation and architecture guides.
