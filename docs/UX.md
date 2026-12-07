# Interface — Step 3 (views, panes, language)

## New / changed
| Feature | Where | Notes |
|---|---|---|
| **Table view** | tab `Table`, `Ctrl/⌘+Shift+Y`, palette, URL `/table` | Notes as rows, frontmatter properties as columns; NOVA query filter; sortable; add/remove columns; `Ctrl/⌘`-click opens to the side. Works offline (browser index) |
| **Relations panel** | right sidebar tab, palette (“Show relations”) | Typed relations declared in the note, inverse relations pointing to it, frontmatter issues, and related notes with the reasons shown |
| **Swap panes** | button in the side pane, `Ctrl/⌘+Shift+X` | The side note becomes the editable main note and the previous one moves to the side (unsaved edits are saved first). The side pane stays a read-only preview |
| **Search operators** | search panel, options (sliders icon) | Phrases, `-exclude`, `OR`, `tag:` `path:` `title:` `heading:` `alias:`, `[property]` filters |
| **Language** | Settings → Appearance | Automatic (system language) or a fixed choice; remembered in this browser |

## Step 3B
- **Two independent editors.** The side pane is a real editor (own undo history, `Mod+B`, cursor). One document per path: the same note in both panes mirrors one content and is written once. `Mod+S` saves both; closing/swapping panes saves first; writes are serialised per path (a keystroke typed during a save is never lost). Limit: non-Markdown notes stay read-only in the side pane.
- **Local graph** (right sidebar tab): neighbourhood of the main note, depth 1–3, type filters, click = open (`Ctrl/⌘` = side), keyboard accessible SVG. **Global graph**: edges coloured/dashed per relation type, legend and filters in the panel (settings persisted, defaults migrated). Colour is never the only cue (stroke pattern + label).
- **Shortcuts changed** (AltGr/AZERTY-safe): Table `Mod+Shift+Y`, swap panes `Mod+Shift+X`; Relations = palette only.
- **Identity** (`web/src/styles/identity.css`, loaded last): tokens `--sp-*` (4 px scale), `--pl-r-*` (6/8/12), `--pl-elev-*`, `--pl-dur-*`, `--pl-focus-ring`, `--pl-danger*`; component kit `pl-btn · pl-input · pl-chip · pl-menu · pl-panel · pl-row` (grouped with the legacy classes `.btn`, `.text-input`, `.context-menu`, `.modal`, `.tree-row`… — no class renamed). One keyboard-only focus ring; both themes (`pluton` dark, `aube` light); `prefers-reduced-motion` and `forced-colors` honoured; status bar no longer overlaps content.
- **Icons**: 68 monochrome `currentColor` SVGs (grid 24, stroke 1.75), same file names.
- **Modals** close with Esc, trap and restore focus (`lib/modalA11y.ts`).
- **Tests**: `npm run test:e2e` (build + Playwright). Visual references are local (`VISUAL=record npx playwright test e2e/visual.spec.ts`).

## Product sprint — Quick Capture and view loading

- **Quick Capture with context**: open capture with `Mod+Shift+K` or `Mod+Shift+N`. Choose Inbox or today's note; enable **Link source note** to add a wikilink to the open Markdown note below the captured entry. The draft stays local and is cleared only after IndexedDB confirms the write. Labels and feedback are translated in all six languages.
- **Deferred views**: the global graph, NOVA tables and canvases load on first open, with an accessible loading state. The rest of the workspace remains immediately available.
- i18n check: `npm run check:i18n` compares keys and interpolation placeholders across all six catalogs.

## Internationalization (infrastructure)
- `web/src/lib/i18nCore.ts` — pure logic: locale detection (`fr-CA` → `fr`), `{name}` interpolation, plurals via `Intl.PluralRules` (`{count, plural, one {# note} other {# notes}}`).
- `web/src/lib/locales/{en,fr,es,de,it,pt}.ts` — typed catalogs. `en.ts` defines the keys; the other five are `Record<MessageKey,string>`, so a missing key **fails the TypeScript build**; tests also check placeholder parity.
- `useT()` (components) / `t()` (handlers); the language switches live, `<html lang>` follows.
- **Not done yet**: the screens that existed before Step 3 still use English literals translated by the legacy dictionary
  (`legacyDictionary.ts` + a DOM pass in `i18n.ts`, 16–58 entries per language). Migrating them to `t()` and removing the DOM pass is Step 5.
  New UI added in Step 3 is fully translated in all six languages.

## Adding a language
1. Add the code to `LOCALES`/`LOCALE_NAMES` (`i18nCore.ts`). 2. Create `locales/<code>.ts` typed `Record<MessageKey,string>`. 3. Register it in `i18n.ts`. The build and `i18n.test.ts` tell you what is missing.

## Step 4 — Intelligence
- **Orbit** (right bar): *For this note* — suggestions with a relevance meter and translated reasons; the link preview is applied to the editor buffer (undoable), never written blindly; **Ignore** / **Later** (7 days); **Explain with AI** only if allowed. *Rediscover* — forgotten, orphan, neglected-hub and context notes.
- **Vault health** (ribbon, activity icon): score, category filters, explained issues, ignore/restore; works offline; **Check with AI** for probable duplicates when allowed.
- **Automations** (ribbon, lightning icon; badge = pending proposals): list (enable/disable, run, edit, delete), form + JSON editor, preview before running, confirmation, proposals, history, undo. Format: [WORKFLOWS.md](WORKFLOWS.md).
- **Settings → Intelligence**: master switch (off by default), Ollama and OpenAI-compatible providers (URL, models, key never shown again), connection test (no note content), per-provider consent when data leaves the machine, per-feature provider, usage journal. Controls respond immediately and roll back on server error.
- Command palette: `health`, `workflows`, `rediscover` (no dedicated shortcuts). All strings exist in the 6 languages.
