# NOVA — the knowledge core

NOVA (*Network of Organized Knowledge & Adaptive Intelligence*) is Pluton's shared knowledge engine.
It lives in `packages/nova-core` (pure TypeScript, no DOM, no Node APIs) and runs **unchanged** in the
server and in the browser worker, so both always compute the same links, tags, graph and search results.
It is separate from **Orbit**, the note-rediscovery feature, which is kept as is and reads NOVA's graph.

## Principles
- **Markdown files are the source of truth.** NOVA is a *derived, rebuildable* index. Deleting
  `data/nova-snapshot.json` (or running *Reindex*) loses nothing.
- **No lock-in.** Relations are plain YAML frontmatter; other Markdown editors read them as normal properties.
- **Deterministic and offline.** Nothing in NOVA needs AI, a network or a subscription.
- **Incremental.** One changed note = one re-parse.

## What it indexes
Per Markdown note: title (frontmatter `title`, else file name), `aliases`, tags (body `#tag` + frontmatter),
wikilinks/embeds (body **and** frontmatter), headings, frontmatter property types, typed relations, a snippet,
and full text (MiniSearch). Code blocks and inline code are ignored for links, tags and headings.

### Link resolution (identical on server and browser)
Order: full path → partial path (suffix) → note name → frontmatter alias. Case-insensitive.
Ambiguous names resolve deterministically: shortest path, then alphabetical.

### Tags
Unicode letters/digits/marks, `_`, `-` and nested `/` (`#economy`, `#project/2026`). A number alone (`#2024`) is not a tag.

## Typed relations (frontmatter only)
The **frontmatter key is the relation type**; the value holds quoted wikilinks:

```yaml
---
parent: "[[Project X]]"
depends-on:
  - "[[Design]]"
  - "[[API|the API]]"
related: "[[Idea]]"
---
```

- Values **must be quoted** (`"[[Note]]"`). Unquoted `[[Note]]` is read by YAML as a nested list; NOVA reports an `unquoted-wikilink` diagnostic.
- Key → type: lower-cased, spaces/underscores become `-` (`Depends On` → `depends-on`). Valid names: `[a-z][a-z0-9-]{0,39}`; otherwise an `invalid-relation-type` diagnostic.
- Reserved keys never define relations: `tags`, `tag`, `aliases`, `alias`, `cssclasses`, `cssclass`, `title`, `publish`, `permalink`.
- Relation targets also count as ordinary links (graph, backlinks).
- The target note sees the **inverse** automatically (`parent` ⇒ `child`), without any change to its file.

Built-in types: `parent`↔`child`, `related` (symmetric), `depends-on`↔`required-by`, `part-of`↔`has-part`,
`supports`↔`supported-by`, `contradicts` (symmetric), `cites`↔`cited-by`. Unknown keys still work (no inverse).

### Custom types — `<vault>/.pluton/nova.json` (optional, versioned)
```json
{ "version": 1, "relationTypes": [ { "name": "mentors", "inverse": "mentored-by", "label": "Mentors" } ] }
```
- `version` (integer, current = **1**). A file with a *newer* version is ignored entirely (reported, never misread).
- Entries must be valid and unique; built-in types cannot be redefined. Invalid entries are dropped and reported by `/api/nova/health`.
- Missing file = built-ins only. A broken file never prevents indexing.

### Validation (`diagnostics`)
`frontmatter-invalid`, `invalid-relation-type`, `unquoted-wikilink`, `self-relation`, `unresolved-relation`, `config-invalid`.

## Query language (search and table filters)
One language, implemented once in `nova-core/src/query.ts`, used by the search panel, `/api/search`, the Table view and the API.

| Syntax | Meaning |
|---|---|
| `word other` | all words (AND); prefix/fuzzy per `search.*` settings |
| `"exact phrase"` | phrase (title/aliases/headings/path, and body) |
| `a OR b` | union of alternatives (`OR` in capitals) |
| `-word`, `-"phrase"`, `-tag:x`, `-[prop:v]` | exclusion |
| `tag:x`, `#x` · `path:x` · `title:x` · `heading:x` · `alias:x` | field filters (value may be `"quoted"`) |
| `[key]` | property exists |
| `[key:value]`, `[key=value]`, `[key!=value]` | equals (case-insensitive; lists: any element) |
| `[key~text]` | contains |
| `[key>5]`, `[key>=5]`, `[key<2026-01-31]`, `[key<=…]` | numeric comparison, else date/text comparison |

Phrases in bodies: the browser index keeps note text and checks them directly; the server loads candidate bodies from disk on demand
(`searchAsync`). Without body text available, a phrase degrades to "all words present" (it never drops a true match).
Property filters use bounded scalar / list frontmatter values stored in the index (nested objects and values over 500 characters are not stored).

## Table view
`GET /api/nova/table?q=&columns=title,status,priority&sort=priority&dir=desc&limit=500` returns `{ columns, rows: [{ path, title, values }], total }`.
Built-in columns: `title`, `path`, `tags`, `mtime`; any frontmatter key otherwise. Empty values always sort last; numbers sort numerically.
In the app: tab **Table** (`Ctrl/⌘+Shift+Y`, `/table` URL). Filter, columns and sort are remembered per browser.

## Related notes
`GET /api/nova/related` ranks notes by shared tags, two-hop neighbours, shared relation targets (e.g. same parent) and, in the
browser, unlinked mentions of the title. Every suggestion carries machine-readable `reasons`. Notes already directly linked are excluded.

## Persistence and versioning
| Artifact | Version field | Rebuildable | Notes |
|---|---|---|---|
| `data/nova-snapshot.json` | `schemaVersion` (**2**; v1 caches are ignored and rebuilt) | yes | Cache. Ignored if version, vault path or `indexFrontmatter` differ; reconciled with file mtimes at boot (changed/new/deleted files are re-read) |
| `.pluton/nova.json` | `version` (1) | n/a (user file) | See above |
| `data/qmd-index.json` | – | – | Legacy cache, no longer used. Safe to delete |

## HTTP API
Session: `/api/nova/*` · API key (`read`): `/api/v1/nova/*`.
`entity?path=`, `relations?path=`, `relation-types`, `related?path=&limit=`, `health`. See [API.md](API.md).

### Typed graph and local graph (Step 3B)
- `NovaIndex.graph({ relations: true })` — edges carry a `type`; a typed relation replaces the plain link it duplicates (6 built-in types + `link`). Without the option the graph is unchanged.
- `NovaIndex.localGraph(path, { depth 1–3, hideTypes, links, maxNodes })` — undirected neighbourhood of a note; same data on server and in the browser worker (ops `graph{relations}`, `localGraph`).
- HTTP: `GET /api/graph?relations=1` · `GET /api/nova/local-graph?path=&depth=&hide=&links=` (mirrored under `/api/v1/nova/…`).
- The UI never recomputes relations: NOVA stays the single source of truth (`web/src/lib/relationStyle.ts` only maps a type to colour + stroke pattern + arrow + label).

## Behaviour changes versus the previous index (intentional)
0. (Step 3) Several search words are now combined with **AND** (previously OR); use `a OR b` for the old behaviour.
1. Links/tags/headings inside code blocks and inline code are no longer indexed.
2. Wikilinks in frontmatter values now count as links (graph, backlinks).
3. Tags accept non-ASCII letters.
4. Aliases resolve in wikilinks and are searchable (`alias:`).
5. Ambiguous note names resolve deterministically (shortest path) instead of "last file read wins".
6. `search.indexFrontmatter`, `search.fuzzy` and `search.prefix` are now honoured by both server and browser.
7. Folder rename in the browser index keeps frontmatter-derived data (tags, aliases).
8. Agent API writes now update the index incrementally (not a full rebuild) and trigger auto-commit like the web app.

## Intelligence (Step 4)
Orbit, Health and Workflows are **views of NOVA**: no second index. Schema version **3** (older caches are rebuilt).
- `terms.ts` — multilingual tokenisation (6 stop-word lists); `noteTermProfile` keeps 32 weighted terms (body, title ×2, headings ×1.5, tags ×3); `NoteRecord.terms` / `words`. `NovaIndex.revision` increments on each mutation and keys the caches.
- `intel.ts` — `connectionsFor(index, path)`: tf-idf content similarity, graph proximity (Adamic-Adar), rarity-weighted shared tags and properties, sibling typed relations, title mention (worker); structured reasons; already-linked notes excluded. `rediscover(index, {now, context, mtimes, seed, exclude})`: forgotten, orphan, neglected hubs, context-relevant; deterministic rotation by seed. The tf-idf model is cached per `index.revision`.
- `health.ts` — `analyzeHealth`: orphans, broken links, relation problems (unresolved, self, cycles, contradictions), duplicates (title, alias, probable content; content check samples the first 3000 notes), structure (empty, untitled, too long, no headings, tag variants, inconsistent property types, invalid frontmatter), staleness. `scoreOf` → 0–100. Ignored issues are keyed by id.
- `edit.ts` — pure text transforms (`addRelatedLink`, `appendText`, `addTag`, `removeTag`, `setProperty`, `addRelation`, `previewChange`) preserving YAML. Used by Orbit (editor buffer) and workflows.
- `workflow.ts` — see [WORKFLOWS.md](WORKFLOWS.md). `ai.ts` — provider contracts, `AI_FEATURES`, `isLoopbackUrl`, `cosineDense`; the default registry is empty and providers (Ollama, OpenAI-compatible) are implemented server-side in `services/ai.ts`, off by default, with consent for non-loopback hosts. Endpoints: [API.md](API.md#intelligence-step-4).

## Tests
`npm test` — `packages/nova-core/test` (parsing, relations, resolver, index, search, snapshot, related, parity with the legacy index on the sample vault),
`server/test` (adapter, snapshot reconciliation, HTTP routes, auth), `web/test` (Orbit on the NOVA graph, store documents, icons), `e2e/*.spec.ts` (Playwright, real Chromium: `npm run test:e2e`).
