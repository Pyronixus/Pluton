# Orbit — rediscover and connect notes

Orbit is Pluton's interface for finding useful connections in an existing vault. It does not keep a
second index or run a separate recommendation engine: its deterministic suggestions and rediscovery
results are computed from the shared [NOVA](NOVA.md) index.

## What it does

- **For this note** suggests currently unlinked notes using signals such as shared terms, graph
  neighbours, tags, properties, relations and title mentions. Suggestions include structured reasons.
- **Rediscover** resurfaces forgotten notes, orphans, neglected hubs and notes related to a supplied
  context. Results rotate deterministically rather than requiring an AI provider.
- **Vault health** reports broken links, relation and structure issues, duplicates and staleness;
  it is a separate NOVA view, available from the health panel.

Orbit's browser panel shows previews and lets the user accept, dismiss or snooze suggestions.
Link edits are previewed and can be undone through the editor. Rediscovery and ordinary suggestions
work without AI or network access when the relevant vault content is cached locally.

## Optional AI

AI is not needed for Orbit's core results and is disabled by default. When explicitly configured,
allowed and consented to, supported AI actions can explain a proposed connection or re-rank results.
Non-loopback provider URLs require explicit consent. AI routes are session-only; API keys cannot call
them. Review the [AI data-handling details](API.md#ai-optional-session-only--never-reachable-with-an-api-key)
before enabling a remote provider.

## Related documentation

- [NOVA suggestions, rediscovery and diagnostics](NOVA.md#intelligence-step-4)
- [API endpoints and decision state](API.md#intelligence-step-4)
- [Interface behavior](UX.md#step-4--intelligence)
