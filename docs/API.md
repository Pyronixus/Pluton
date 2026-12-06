# Pluton Agent API (`/api/v1`)

REST API for AI agents to interact with the vault. Authenticated with an **API key**
created in **Settings → API Keys**. Pass it as either header:

```
Authorization: Bearer plk_xxx
X-API-Key: plk_xxx
```

Scopes: `read`, `write`, `search`. Rate limit: configurable (default 120 req/min/key).
All `{path}` values are vault-relative (URL-encode slashes are fine, e.g. `Notes/Ideas.md`).

## Endpoints

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/api/v1/health` | – | Liveness check |
| GET | `/api/v1/notes?offset=&limit=` | read | List markdown notes (paginated) |
| GET | `/api/v1/notes/{path}` | read | Read a note + parsed metadata |
| PUT | `/api/v1/notes/{path}` | write | Create/overwrite a note (`{ "content": "..." }`) |
| PATCH | `/api/v1/notes/{path}` | write | Append (`{ "append": "..." }`) |
| DELETE | `/api/v1/notes/{path}` | write | Move note to trash |
| GET | `/api/v1/search?q=&limit=` | search | Full-text search |
| GET | `/api/v1/backlinks?path=` | read | Notes linking to a path |
| GET | `/api/v1/tags` | read | All tags with counts |
| GET | `/api/v1/nova/entity?path=` | read | Note + links, backlinks, typed relations, diagnostics |
| GET | `/api/v1/nova/relations?path=` | read | Typed relations (`outgoing` declared, `incoming` = inverse view) + `diagnostics` |
| GET | `/api/v1/nova/relation-types` | read | Known relation types and their inverses |
| GET | `/api/v1/nova/related?path=&limit=` | read | Related-note suggestions with explicit reasons |
| GET | `/api/v1/nova/health` | read | Orphans, broken links, relation diagnostics |
| GET | `/api/v1/nova/table?q=&columns=&sort=&dir=&limit=` | read | Notes as rows (see NOVA.md, query language) |

The same NOVA endpoints exist for the web session under `/api/nova/*`. See [NOVA.md](NOVA.md).

## Examples

```bash
KEY=plk_your_key_here
BASE=http://localhost:8787/api/v1

# list notes
curl -H "X-API-Key: $KEY" "$BASE/notes?limit=10"

# read a note
curl -H "X-API-Key: $KEY" "$BASE/notes/Welcome.md"

# create / update a note
curl -X PUT -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"content":"# From the agent\n\nHello vault."}' \
  "$BASE/notes/Agent/Generated.md"

# append
curl -X PATCH -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"append":"\n- a new bullet"}' "$BASE/notes/Agent/Generated.md"

# search (fielded queries supported: tag:, path:, title:)
curl -H "X-API-Key: $KEY" "$BASE/search?q=tag:idea%20graph&limit=5"

# backlinks
curl -H "X-API-Key: $KEY" "$BASE/backlinks?path=Welcome.md"
```

## Response shapes

```jsonc
// GET /notes/{path}
{
  "path": "Welcome.md",
  "content": "...",
  "title": "Welcome to Pluton",
  "frontmatter": { "tags": ["welcome"] },
  "tags": ["welcome", "getting-started"],
  "links": ["Notes/Ideas"],
  "aliases": [],
  "relations": [{ "type": "parent", "target": "Projects", "key": "parent" }]
}

// GET /search
{ "query": "graph", "hits": [
  { "path": "Notes/Ideas.md", "title": "Ideas", "score": 4.2, "tags": ["idea"], "snippet": "..." }
] }
```

## Intelligence (Step 4)

Everything below is deterministic (no AI needed) unless marked **AI**. Session endpoints (`/api/…`) need the web login; the `/api/v1/nova/…` mirrors need an API key with scope `read`.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/nova/suggestions?path=&limit=&all=` | session · `/api/v1` key `read` | Connection suggestions for a note: `relevance` 0–100 + structured `reasons` (`shared-terms`, `common-neighbours`, `shared-tags`, `shared-property`, `shares-relation`, `mentions-title`, `semantic`). Already-linked notes are excluded; dismissed/accepted/snoozed ids are hidden unless `all=1`. `limit` 1–50 (default 10). |
| GET | `/api/nova/rediscover?context=&limit=` | session · `/api/v1` key `read` | Notes with reason `forgotten`, `orphan`, `neglected-hub` or `context` (`context` = up to 4 comma-separated paths). Deterministic rotation. `limit` 1–50 (default 12). |
| GET | `/api/nova/health` | session · `/api/v1` key `read` | Historical fields (orphans, broken links, relation diagnostics) + `report`: `score` 0–100 and typed issues with codes `broken-link`, `orphan-note`, `unresolved-relation`, `self-relation`, `relation-cycle`, `relation-contradiction`, `duplicate-title`, `duplicate-alias`, `probable-duplicate`, `empty-note`, `untitled-note`, `oversized-note`, `no-headings`, `tag-variants`, `property-type-mismatch`, `invalid-frontmatter`, `stale-note`, `stale-status`. |
| GET | `/api/intel/state` | session | Decisions (`dismissed`/`snoozed`/`accepted`) and ignored health issues, from `<vault>/.pluton/intel-state.json`. |
| POST | `/api/intel/decisions` | session | `{ id, status: dismissed|snoozed|accepted|reset, days? }` (`days` 1–365, default 7, snooze only). |
| POST | `/api/intel/health/ignore` | session | `{ id, ignored }` — ignore / restore a health issue. |
| POST | `/api/intel/apply` | session | `{ type: "add-link", from, to }` → preview `{ path, changed, hash, preview }`; with `confirm: true` and the same `hash` the link is written. `409 stale-preview` if the note changed. Nothing is written without `confirm`. |

### AI (optional, session only — never reachable with an API key)

All off by default. A call is allowed only if: master switch on → feature mapped to a provider → provider enabled and configured → **consent given for that URL** when the host is not loopback (a LAN Ollama counts as remote). The journal (`data/ai-journal.jsonl`) stores feature, provider, scope, size and outcome — never note content. Keys live in `data/ai-secrets.json` (mode 0600) and are never returned (`hasKey` only).

| Method | Path | Description |
|--------|------|-------------|
| GET / PUT | `/api/intel/ai/config` | View / update `{ enabled, providers: { ollama, openai }, features }`. Features: `suggest.explain`, `suggest.embeddings`, `health.review`. |
| POST | `/api/intel/ai/consent` | `{ provider, granted }`. |
| POST | `/api/intel/ai/test` | `{ provider }` — sends a fixed one-word prompt; no note content. |
| GET / DELETE | `/api/intel/ai/journal?limit=` | Read (≤500) / clear the journal. |
| GET | `/api/intel/ai/journal/export?format=json` | Download all available entries in a JSON envelope: `{ version, format, exportedAt, entries }`. |
| GET | `/api/intel/ai/journal/export?format=jsonl` | Download all available entries as JSON Lines, one sanitized journal entry per line. |
| POST | `/api/intel/ai/explain` | **AI** `{ from, to }` — short explanation of a suggested link (≤800-char excerpts). |
| POST | `/api/intel/ai/rerank` | **AI** `{ path }` — semantic re-ranking of suggestions (embeddings). |
| POST | `/api/intel/ai/review-duplicate` | **AI** `{ from, to }` — opinion on a probable duplicate. |

Errors: `{ error, code }` — `403 consent-required`, `409 disabled` / `feature-not-allowed` / `provider-disabled` / `not-configured`, `502 unavailable` / `bad-response`, `504 timeout`.

Exports require a valid web session and use `Cache-Control: no-store`. Journal entries contain only
the recorded timestamp, feature, provider, model, local/remote flag, note paths, character count,
result, duration, and optional error code. Older entries missing newer fields remain exportable;
missing values are normalized. No note body, prompt, provider response, API key, or provider
credential is included.

### Workflows (session only) — format in [WORKFLOWS.md](WORKFLOWS.md)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/workflows` · `/catalog` · `/history` · `/proposals` | List · triggers/conditions/actions with params and risk · run history · pending proposals. |
| PUT | `/api/workflows/:id` | Create/update `{ …workflow, ifRevision? }`. `422 invalid-workflow` (+ `details` with paths), `409 revision-conflict`. Previous revision kept in `.pluton/workflows/.history/`. |
| DELETE | `/api/workflows/:id` | Delete. |
| GET | `/api/workflows/:id/versions` | Saved revisions. |
| GET | `/api/workflows/history/export?format=json|jsonl` | Download the complete available run history as a JSON envelope or JSON Lines. |
| GET | `/api/workflows/versions/export?format=json|jsonl` | Download all valid archived revisions as a JSON envelope or JSON Lines. |
| POST | `/api/workflows/:id/preview` | `{ scope: note|vault, path? }` → plan + `digest`. Writes nothing. |
| POST | `/api/workflows/:id/run` | `{ scope, path?, confirm: true, digest }`. `400 confirmation-required`, `409 stale-preview`. |
| POST | `/api/workflows/proposals/:id/approve` · `/reject` | Event-triggered runs are only **proposals**; approval needs the proposal `digest` (`409` if the note or workflow changed). |
| POST | `/api/workflows/history/:runId/undo` | Restore the pre-run content (last 50 runs; `404 not-undoable`). |
