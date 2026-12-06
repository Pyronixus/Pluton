# Workflows (Step 4)

JSON files in `<vault>/.pluton/workflows/<id>.json`, **schema 1**. `id` matches `^[a-z0-9][a-z0-9-]{0,59}$`. Edited from **Automations** (ribbon) or by hand; validated on every save.

```json
{
  "schema": 1, "id": "tag-inbox", "name": "Tag inbox notes", "description": "",
  "enabled": true, "revision": 1,
  "trigger": { "type": "note-created", "folder": "Inbox" },
  "conditions": [ { "type": "missing-tag", "tag": "inbox" } ],
  "actions": [ { "type": "add-tag", "tag": "inbox" } ]
}
```
`revision` is incremented by the server on each save (send `ifRevision` to detect concurrent edits).

## Triggers
`manual` · `note-created {folder?}` · `note-modified {folder?}` · `tag-added {tag}` · `property-changed {key}`. No scheduled trigger yet.

## Conditions (all must hold)
`has-tag` · `missing-tag` · `in-folder` · `path-glob` (glob, never a user regex) · `title-contains` · `prop-exists` · `prop-missing` · `prop-equals` · `is-orphan` · `backlinks-at-least`. The live list with parameters: `GET /api/workflows/catalog`.

## Actions
`add-tag` · `remove-tag` (frontmatter only) · `set-property` · `add-relation` · `add-link` · `append-text` (≤5000 chars) · `create-note` · `notice`. Risk levels: `none`, `modify`, `create`. **Destructive actions do not exist**: an unknown or destructive type is rejected at validation. Paths outside the vault are rejected. YAML comments and key order are preserved.

## Execution model
- **Manual run** (note or vault scope, ≤500 notes): preview (exact diff + `digest`) → explicit confirmation → write. The digest must still match, otherwise `409 stale-preview`.
- **Event triggers** (file watcher) never write: they create **proposals** (≤200 pending) to approve or reject. `notice`-only workflows run immediately.
- Loop guard: events on a path Pluton wrote itself in the last 15 s are ignored.
- Every run is logged (`data/workflow-history.jsonl`) and undoable (pre-run content in `data/workflow-undo/`, last 50).
- A workflow can be disabled, edited, deleted; each save keeps the previous revision.
- Extensible registries `TRIGGERS` / `CONDITIONS` / `ACTIONS` in `nova-core/src/workflow.ts`; a new entry is automatically validated, listed in the catalog and planned.
