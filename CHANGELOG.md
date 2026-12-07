# Changelog

All notable changes to Pluton will be documented in this file.

## Unreleased (package version 1.0.0)

- Search and navigation polish: localized search controls, sort options, pluralized counts, empty and failure feedback across all six languages. Older query responses can no longer replace newer results. Bookmark and recent-file actions use typed translations and keyboard-accessible buttons.
- Orbit accessibility: tabs support arrow, Home, and End navigation; the panel has tab semantics, the note action is a real button, and loading feedback is localized and announced.
- Quick Capture: complete translation across all six languages and an optional source-note wikilink. The draft is saved locally before it is cleared. Fixed missing-file (404) reads and capturing a new Inbox note.
- Offline reliability: atomic synchronization conflict resolution preserves the remote copy and moves any concurrent local edit into the conflict copy. Modification stamps are strictly increasing, and the server mtime cache is invalidated after writes. Added bounded retries for atomic settings renames on Windows.
- Performance: GraphView, TableView and CanvasView load on demand with accessible, localized loading states. Added `npm run check:i18n` to validate all six catalogs.
- Self-hosted Markdown vault with an IndexedDB cache, background synchronization, offline editing and conflict copies.
- Progressive Web App, keyboard-driven editor, command palette, canvases, graph, table, tags, backlinks and full-text search.
- NOVA shared knowledge core for Markdown parsing, search, relations, graph, health diagnostics and suggestions.
- Orbit note rediscovery and link suggestions, with previews and reversible decisions.
- Optional Ollama and OpenAI-compatible AI providers, disabled by default and governed by provider consent.
- Validated workflows with previews, explicit confirmation, event proposals, history, undo and revisions.
- Git remote synchronization, optional Git LFS patterns, share links, trash, and a scoped REST agent API.
- Interface locale catalogs for French, English, German, Spanish, Italian and Portuguese; some legacy screens still use the legacy translation layer.
- Docker packaging and GitHub Actions checks. See [PROGRESS.md](docs/PROGRESS.md) for actual local validation results and known limitations.
- Security maintenance: upgraded `simple-git` to 4.2.0, Zod to 4.6.7, KaTeX to 0.19.1,
  Mermaid to 12.4.1, Vite to 8.4.1, Vitest to 5.1.2 and Playwright to 1.65.2.
