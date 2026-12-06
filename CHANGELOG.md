# Changelog

All notable changes to Pluton will be documented in this file.

## Unreleased (package version 1.0.0)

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
