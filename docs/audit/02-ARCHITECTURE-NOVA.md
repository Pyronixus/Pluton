# Historical NOVA architecture plan

This file is a historical planning document. The current implementation is documented in [NOVA.md](../NOVA.md).

## Original goals

- Create a pure TypeScript knowledge core with no DOM or Node-specific dependencies.
- Reuse the same parsing, resolution, search, graph, and relation behavior on the server and in browser workers.
- Keep Markdown and frontmatter authoritative.
- Treat indexes and snapshots as derived, rebuildable state.
- Separate NOVA from Orbit: NOVA is the engine; Orbit is a rediscovery and connection interface.

## Migration direction

The implemented architecture introduced `packages/nova-core`, server and browser adapters, typed relations,
incremental mutations, snapshot persistence, query language support, health analysis, and intelligence views.

Older cache formats may be ignored or rebuilt. No note migration or Markdown rewrite is required for the NOVA index.
