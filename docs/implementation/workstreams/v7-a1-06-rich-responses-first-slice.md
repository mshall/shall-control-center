# V7-A1-06 — Rich responses first slice (SW-579)

Status: **BUILT · FIXTURE_TESTED · UNWIRED (UI next slice)**.
Branch `swarm/v7-a1-06-rich-responses-first-slice`, base `9eaffc95`.
Scope: `packages/shall-render/src/**`, tests under `packages/shall-render/test/**`, this document.
No changes to `apps/local-runtime/src/app.js`, `v3-client.js`, shell/help/restore or any Keychain/SecureStore path.

This is a **pure renderer-core slice**. It gives every model/mode/history/mobile the same default rich
output and the APIs the host needs, but the application chrome is **not wired** (see
"UI integration contract — next slice"). Until the host loads `src/rich.css` and creates a
`createRichController`, the new toggle/copy/expand buttons in `output_html` are inert and unstyled.

No model call is made anywhere in this package. The renderer is synchronous, deterministic and
model/provider agnostic; there is no per-model/per-mode code path.

---

## 1. What the default renderer now does

`renderMarkdownSafe(markdown, options)` / `renderBlocksToHtml(input, options)` keep their signatures and
now produce, by default:

- **Every list as an accessible table** (`listTables: true` default; no length threshold — a 1-item list is
  still a table). The original list markup is emitted **alongside** in a hidden panel, so a per-block
  **Table / Original** toggle is a pure attribute flip (`hidden` + `aria-pressed` + `data-rich-list-view`).
- A **deterministic id for every block** (`id` + `data-block-id`, e.g. `rich-3fa599fc6e7ebfd0`), derived
  only from block content (FNV-1a 32-bit ×2) plus an occurrence suffix for duplicate content. Never time,
  randomness, DOM or model output. `blockIdPrefix` namespaces ids per message.
- **Per-container direction detection** with `dir="rtl"|"ltr"` and best-effort `lang="ar"|"he"|"en"` on
  headings, paragraphs, list items, table headers/cells (authored and derived) and callout titles.
- **`<bdi>` isolation** for opposite-direction literal runs and link labels; inline code/math keep
  `dir="ltr"` and isolate via CSS `unicode-bidi: isolate`. No string is reversed or rewritten.
- **Numbered sections**: heading blocks level ≥ 2 carry `data-section-number="1"`, `"1.1"`, `"2"` … and CSS
  renders the number through `::before` (not in the text payload). Source numbering already present in
  heading text is left alone; `h1` is not numbered.
- **`details`** (native `<details>`/`<summary>`, closed by default) and **citations / source links**
  (`role="doc-endnotes"`, linked `[^id]` references) as additive shared semantic blocks.
- **Table chrome**: `role="region"`, `tabindex="0"`, aria-label, `<caption class="rich-visually-hidden">`,
  `scope="col"`/`scope="row"`, `data-label` on every body cell, percent `<colgroup>` (never pixel widths),
  per-cell copy button with an accessible label, copy-table button, and a collapse/expand button for
  tables with more than 8 data rows (default **expanded** — nothing is clipped by default).
- **Rich CSS** in `packages/shall-render/src/rich.css`: semantic tokens mapped to host
  `--bg/--surface/--text/--muted/--line/--accent`, light/dark (`[data-theme]` + `prefers-color-scheme`
  fallback only when the host has not set a theme), Arabic/Latin line heights, sticky header, phone
  stacked labeled rows at ≤680 px, logical CSS only (no physical left/right padding/alignment), 200%/400%
  zoom-friendly reflow, focus-visible outlines, print rules. No `url()`, `@import`, remote fonts or scripts.
- **Safe sanitization unchanged and extended**: the output is still built only from fixed tags; raw HTML
  is never interpreted (including a literal `<details>` tag), links keep the http/https/mailto allow-list,
  task checkboxes stay `disabled readonly`, and the only buttons are view/copy/expand controls —
  no approval/confirm/submit/model-control UI exists.

### Deliberately unchanged

Headings/paragraphs/callouts/code/diff/math/mermaid/rawHtml/thematic-break rendering keeps its semantics
and safety model. Math and Mermaid remain escaped **deferred source placeholders** (`data-renderer="deferred"`).
No images, syntax highlighting, streaming DOM patching, sorting/filtering or server calls were added.

---

## 2. Public API added (exported from `src/index.js`; typed in `src/index.d.ts`)

| Export | Purpose |
| --- | --- |
| `computeBlockIds(input, { blockIdPrefix }?)` | `[{ id, type, path }]` for Markdown / blocks / document (includes nested blocks). |
| `assignBlockIds(blocks, { prefix }?)` | Internal-friendly `{ idsByBlock: WeakMap, entries }`; same ids as the renderer uses. |
| `blockContentHash(block)`, `normalizeBlockIdPrefix(prefix)` | Helpers for the above. |
| `renderRichResponse(markdown, options?)` | `{ html, markdown, blocks, blockIds }` — **`markdown` is the byte-exact original** for copy/export. |
| `deriveListTable(listBlock)`, `deriveColumnWidths(model)`, `isNumericCellText(text)` | Pure list→table model used by the renderer. |
| `detectDirection(text)`, `detectLanguage(text)`, `directionAttributes(text)` | First-strong direction (Markdown/code/URL-aware) and dominant-script language. |
| `escapeWithBidiIsolation(text, baseDirection)`, `inlinePlainText(text)`, `stripMarkdownForDirection(text)` | Bidi isolation / plain-text helpers. |
| `createViewPreferences(storage?, { key }?)` | Persistent per-block `table|original` map + default view; tolerant of blocked/corrupt storage. |
| `createRichController(root, options?)` | Delegated DOM controller for toggle, copy cell/table, expand/collapse; restores remembered views. |
| `richCellText(cell)`, `richTableToTsv(table)` | Copy helpers (plain text / TSV). |
| `RICH_VIEWS`, `RICH_VIEW_STORAGE_KEY` (`shall.rich.views.v1`), `DEFAULT_RICH_VIEW` | Constants. |

New `RenderOptions` (all optional; defaults in parentheses):

| Option | Default | Effect |
| --- | --- | --- |
| `listTables` | `true` | Tables-by-default for lists; `false` restores legacy list-only markup (`data-block="list"` on `<ol>/<ul>`). |
| `viewPreferences` | `{}` | `{ [blockId]: 'table' \| 'original' }` **or** a `prefs.snapshot()` object `{ defaultView, blocks }`. |
| `defaultListView` | `'table'` | Initial view for blocks without a stored preference. |
| `blockIdPrefix` | `'rich'` | Namespace for block ids (`/^[A-Za-z][A-Za-z0-9_-]{0,47}$/`, invalid → `rich`). For multi-message pages the next slice should pass a per-message prefix. |
| `numberedSections` | `true` | Set `data-section-number` on heading blocks (text untouched). |

Existing options `wrap` and `numericAlignment` are unchanged (`numericAlignment` still opt-in for authored tables;
derived comparison columns auto-align purely numeric source columns to the end).

---

## 3. List → table contract

Derived table model (`deriveListTable`):

| Kind (`data-list-kind`) | When | Columns |
| --- | --- | --- |
| `simple` | flat unordered list without task state | `#`, `Item` |
| `steps` | ordered list without task state | `#`, `Step` (source `start` honoured: 4, 5, …) |
| `tasks` | any flattened row has a source checkbox state | `#`, `Done`, `Item`/`Step` |
| `comparison` | every item has exactly one child field list and every field item is `Key: value`; ≥2 distinct keys | `#`, `Item`, then **only** the literal source field labels in first-seen order |

- Row numbers: top-level ordinal (`start + index` for ordered, 1-based otherwise); nested list items become
  flatten-in-order rows numbered hierarchically (`2`, `2.1`, `2.2`, `3`, `3.1`), with `data-depth` and
  `rich-depth-N` classes (CSS indentation for depth 1–5; deeper still marked). Rows are never sorted.
- Task state: `Done` cell contains a `disabled readonly` checkbox only for rows whose source `checked` is a
  boolean; plain rows have an empty state cell. `aria-label="Completed task"|"Incomplete task"`; original list
  keeps `data-checked` + `.task-item`.
- Non-list child blocks of an item (paragraph, code, …) stay inside that row's cell (`div.rich-cell-extra`).
- Comparison columns are **only** labels found in source. Missing field values render as an **empty** cell
  (never `N/A`, `0` or a dash). A flat list with text like `score: high` stays `# | Item` — it never invents a
  `Score`/`Status`/`Progress`/`Rating` column. Numeric columns (all non-empty values numeric by the same
  heuristic as authored tables) get `cell-numeric align-right` + `data-cell-kind="numeric" data-align="right"`.
- The original list is kept in the `original` panel (nested lists stay real nested lists, not tables).

---

## 4. Per-block Table / Original toggle + remembered preference

Rendered shape for a list block (ids shown as `<id>`):

```html
<section class="rich-block rich-list-block" data-block="list" id="<id>" data-block-id="<id>"
         data-list-kind="simple|steps|tasks|comparison" data-rich-list-view="table" dir="…">
  <div class="rich-block-toolbar" role="group" aria-label="List display and tools" dir="ltr" lang="en">
    <button type="button" class="rich-view-button" data-rich-view-button="table"
            data-rich-block="<id>" aria-pressed="true" aria-controls="<id>-panel-table <id>-panel-original">Table</button>
    <button type="button" class="rich-view-button" data-rich-view-button="original" … aria-pressed="false">Original</button>
    <button type="button" class="rich-action-button rich-table-tool" data-rich-action="copy-table"
            data-rich-block="<id>" aria-controls="<id>-table" aria-label="Copy table">Copy table</button>
    <!-- only when rows > 8 -->
    <button type="button" … data-rich-action="expand" aria-controls="<id>-table" aria-expanded="true"
            data-rich-expanded-label="Show fewer rows" data-rich-collapsed-label="Show all rows">Show fewer rows</button>
  </div>
  <div class="rich-list-view" data-rich-panel="table" id="<id>-panel-table"> …table-wrap(<id>-table)… </div>
  <div class="rich-list-view" data-rich-panel="original" id="<id>-panel-original" hidden> …original list… </div>
</section>
```

- SSR default: table panel visible, original panel `hidden`, `aria-pressed="true"` on Table.
- Initial view per block: `{ viewPreferences: { [id]: 'original' } }` (or a snapshot object). It flips
  `data-rich-list-view`, the `hidden` attributes and `aria-pressed` accordingly; invalid values fall back to
  the default.
- Authored tables get a `<section class="rich-block rich-table-block" data-block="table" …>` wrapper with a
  toolbar (copy table; expand when >8 body rows) around `<div class="table-wrap rich-table-wrap" id="<id>-table"
  data-rich-table="authored" …>`; the table tag itself remains exactly `<table class="message-table">`.
- `createViewPreferences(storage?)`: `getView(id)` (remembered or default), `getStoredView(id)`,
  `setView(id, 'table'|'original')`, `getDefaultView()`, `setDefaultView(view)`, `clearBlock`, `clear`,
  `snapshot() → { defaultView, blocks }`. Key: `shall.rich.views.v1`. Any Storage-like object works;
  absent/throwing/corrupt storage degrades to in-memory defaults (private mode safe).
- `createRichController(root, { preferences, storage?, clipboard?, document?, onError? })` attaches one
  delegated `click` listener to `root`; exposes `applyPreferences()`, `setView(id, view, {remember})`,
  `getView(id)`, `toggleView(id)`, `setExpanded(id, bool)`, `toggleExpanded(id)`, `copyText`, `copyCell`,
  `copyTable(id)`, `activate(button)`, `handleClick(event)`, `destroy()`, `preferences`.
  Copy returns `Promise<boolean>` (false when clipboard unavailable); copy-table is TSV in DOM order, header
  row included; copy-cell is the visible value text (checkbox → its aria-label).
- No innerHTML/eval in the controller; it only changes attributes, `hidden`, text labels and reads
  `textContent`. `destroy()` removes the listener (call on teardown/innerHTML replacement or keep the root).

---

## 5. Copy / export preservation

- `renderRichResponse(markdown).markdown === markdown` byte-for-byte (including CRLF); `.html` equals
  `renderMarkdownSafe(markdown)`; `.blockIds` equals `computeBlockIds(markdown)`.
- Prose/quote/code literal text keeps its exact decoded characters; only markdown syntax becomes markup.
- Copy table = TSV from the DOM text of `th/td` in DOM order; copy cell = visible `.rich-cell-value` text;
  both exclude button chrome. Original Markdown is available from `renderRichResponse` for export.
- The Original panel contains the un-transformed list markup (including `start`, nested lists, task
  `data-checked`), so "copy original" can be satisfied from the exact markdown or that view.

---

## 6. Semantic blocks, parser extensions

- **Details** — directive (no raw HTML interpretation):
  `:::details[Summary text]` … `:::`, also `:::details Summary text`; summary defaults to `Details`.
  Closing fence length ≥ opening; nested `:::details` and `:::` inside code fences are handled; an
  unclosed directive at EOF yields `{ type:'details', incomplete:true }` (streaming-safe). Block:
  `{ type:'details', summary, blocks, incomplete?, open? }` (`open:true` opens; default closed).
  Rendered `<details class="rich-details" data-block="details" …><summary …>…</summary><div class="rich-details-body">…`.
- **Citations / source links** — top-level single-line definitions `[^id]: inline Markdown` (outside fences)
  become a trailing `{ type:'citations', items:[{id,text}] }` block; prose references `[^id]` resolve to
  `<sup class="citation-ref"><a href="#cite-N" role="doc-noteref" aria-label="Citation N">[N]</a></sup>` only
  when the id is defined (otherwise literal). Definition order numbers them; definitions are removed from
  prose. A citations block renders `<section class="rich-citations" data-block="citations" role="doc-endnotes"
  aria-label="Sources" …>` + `<h2 class="rich-citations-title">Sources</h2>` (optional `title`) +
  `<ol class="rich-citation-list"><li id="cite-N" class="rich-citation">…links use the same allow-list…</li>`.
- **Validation**: `BLOCK_TYPES` now includes `details` and `citations`; new error codes
  `invalid_details`, `invalid_citations` with JSON paths (missing/non-array `blocks`/`items`, whitespace in
  `id`, wrong-typed flags). Details nesting counts toward `MAX_NESTING_DEPTH`.
- **Numbered headings** as described in §1. Heading text/`textContent` is untouched.

---

## 7. Bidi — exact behavior and evidence

Rule: `detectDirection` strips inline code spans, link targets, bare URLs, citation markers, HTML-looking
tags and emphasis/heading markers, then applies first-strong (Unicode P2/P3), default `ltr`.
`detectLanguage` counts Arabic/Hebrew/Latin letters (marked as best-effort heuristic) and emits `lang` only
when one script is ≥1.5× the others; mixed strings usually get `dir` only.

Exact test strings (byte lengths 70 / 62 code units as measured):

```
"تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣."
→ <p … dir="rtl" lang="ar">تم دمج <bdi dir="ltr" lang="en">PR #128</bdi> في
  <bdi dir="ltr" lang="en">release/v2.4</bdi> — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.</p>
  decoded text === input (asserted strict equal); no U+202D/U+202E injected.

"DeepSeek خلّص الخطوة ٢ من ٥ في src/app.ts، والتكلفة USD 12.50."
→ dir="ltr" (no lang); <bdi dir="rtl" lang="ar">خلّص الخطوة ٢ من ٥ في</bdi> and
  <bdi dir="rtl" lang="ar">والتكلفة</bdi>; decoded text === input.
```

Also tested: `` `npm run test` ثم أعد المحاولة. `` (inline code keeps `dir="ltr"`, not wrapped in bdi),
`Deploy with أحمد and ليلى before 18:00 UTC.` (names isolated, rest ltr), a 61-character URL inside an Arabic
sentence (isolated as one LTR `<bdi>` incl. `&` → `&amp;`, decoded exact), link label inside Arabic
paragraph (`<a …><bdi>label</bdi></a>`, href sanitized/escaped), nested numbering mixed direction per
row (`data-depth`, row numbers ltr tabular), fenced code with Arabic/numbers byte-literal and `dir="ltr"`,
authored mixed table cells each with own `dir`/`lang`, and headings/list items per item direction.

CSS is logical only: `text-align: start|end`, `padding-inline-start`, `margin-inline-end`,
`border-inline-start`, `inset-inline-end`; no `text-align: left/right`, no `padding-left/right`; bdi/code
`unicode-bidi: isolate`; no `direction: rtl` override. No text is reversed or rewritten anywhere — only
markup/attributes are added.

---

## 8. Test evidence (keychain-free, targeted)

Run from the repo root (never root `npm test`):

```bash
node --test packages/shall-render/test/*.test.js
```

Result on 2026-12-23: **77 tests, 77 pass, 0 fail, 0 skipped** (Node v24.15.0; Chromium 161.0.8219.4 via
the repo's `playwright-core` for the browser smoke). No application server, database, Keychain, SecureStore
or credential path is touched by these tests. `rich-browser.test.js` auto-skips with an explicit reason if
`playwright-core` is unavailable.

| File | Tests | Coverage |
| --- | --- | --- |
| `test/rich-response.test.js` (new) | 10 | Full HTML snapshot for short list→table default; single-item list; legacy opt-out; nested steps order/numbering/depth/checkbox state; comparison columns/no fabrication/missing cells/numeric alignment; Table/Original viewPreferences (map + snapshot); deterministic ids/prefix/duplicates/nested ids; a11y attrs + tools + expand threshold; CSS token/logical/no-fetch assertions; details/citations/numbered sections; sanitizer/no approval controls/attribute escaping; renderRichResponse markdown exactness. |
| `test/bidi.test.js` (new) | 8 | Exact decoded mixed strings (Arabic-first + English-first), per-container direction/lang (heading, paragraph, list item, derived & authored cells), English + Arabic names, long URL, inline code, link label, nested numbering, mixed fenced code, detection helpers, logical CSS. |
| `test/preferences.test.js` (new) | 5 | Preference store (persist/reload/corrupt/throwing/no storage/default view/clear), controller apply/toggle/persist + restore on fresh DOM, expand/collapse, copy cell/table TSV/checkbox, delegated click + destroy (fake selector-aware DOM). |
| `test/semantic-blocks.test.js` (new) | 8 | Details parsing/nesting/fences/unclosed; footnote extraction/fences/quotes/duplicates; citation rendering/order/undefined refs; validation codes/paths/depth; directive escaping/determinism. |
| `test/rich-browser.test.js` (new, optional) | 1 | Real Chromium: 1200 → 640 (200% zoom equivalent) → 390 → 320 px; measured page overflow 0, per-wrapper overflow 0, clipped cells 0 at all four widths; sticky `thead th` computed `position: sticky; top: 0px`; phone `thead display:none`, `td display:block`, card border, `::before content: attr(data-label)`; live Original click flips hidden/aria-pressed; preference persisted in `localStorage`; fresh render uses remembered view; copy/view controls expose aria attributes; zero console/page errors. |
| `test/render.test.js` (updated) | 16 | Same intents as before, expectations updated for detected `dir/lang`, ids, tables-by-default, table chrome, bdi and the new stable snapshot. |
| `test/security.test.js` (updated) | 8 | Same security intents; bdi-wrapped link labels + caption direction updated. |
| `test/parse.test.js` (unchanged) | 16 | Parser regression. |
| `test/schema.test.js` (unchanged) | 5 | Schema regression. |

Browser smoke diagnostics recorded by the test run (Chromium 161):

```
desktop (1200): viewport 1200, docOverflow 0, wrappers [1154,1154,1154,1126] overflow 0, clippedCells 0
zoom200 (640):  viewport 640,  docOverflow 0, wrappers [614,614,614,586] overflow 0, clippedCells 0
phone (390):    viewport 390,  docOverflow 0, wrappers [364,364,364,336] overflow 0, clippedCells 0
narrow (320):   viewport 320,  docOverflow 0, wrappers [294,294,294,266] overflow 0, clippedCells 0
```

Secret scan over the commit diff for cloud access keys, private keys, personal-access tokens, API keys,
passwords and bearer tokens: **0 matches**; `keychain|SecureStore|keytar`: **0 matches**;
`git diff --check`: clean.

---

## 9. UI integration contract — next slice (lead / shell / v3-client owner)

**Not done here** (files outside this slice's ownership). To turn the default into the visible UX:

1. **Ship the CSS.** Include `packages/shall-render/src/rich.css` in the web asset build (or read it and
   inject a `<style data-shall-rich>` once). It is scoped to `.rich-response` and `.message-blocks`. The
   existing v3 client already wraps rendered output in `<div dir="auto" class="rich-response">…</div>`;
   alternatively pass `{ wrap: true }` to get `<div class="message-blocks">`. Load it after/alongside host
   styles — our `.rich-response .message-table …` selectors outrank the current `.message-table` shell rules,
   but replace any physical `text-align: left`/left padding in host table CSS with logical properties so the
   RTL experience matches. `package.json` was intentionally not edited here (strict scope): add
   `"./rich.css": "./src/rich.css"` to `exports` when the package owner touches it.
2. **Namespace block ids per message.** Use a valid prefix (regex `^[A-Za-z][A-Za-z0-9_-]{0,47}$`, invalid →
   `rich`): e.g. `blockIdPrefix: 'msg-' + String(message.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)`
   (hash if you need a longer/stable slug). Without a unique prefix two messages with identical content get
   the same DOM `id`s and share preference keys. `computeBlockIds()` / `renderRichResponse().blockIds`
   gives the ids for tests/tools.
3. **Create one controller per message root after each innerHTML replacement** (cached by message id):

   ```js
   import { renderMarkdownSafe, renderRichResponse, createViewPreferences, createRichController }
     from '@shall/shall-render';

   const prefs = createViewPreferences(window.localStorage); // key shall.rich.views.v1

   // server/pre-render path: renderMarkdownSafe(markdown, opts) (or renderRichResponse(markdown, opts).html)
   function richHtml(message) {
     return renderMarkdownSafe(message.output_text, {
       blockIdPrefix: messagePrefix(message),
       viewPreferences: prefs.snapshot(),   // { defaultView, blocks } accepted directly
     });
   }

   // DOM insertion (existing markup pattern)
   bubble.innerHTML = `<div dir="auto" class="rich-response">${richHtml(message)}</div>`;
   controller?.destroy();
   controller = createRichController(bubble, { preferences: prefs, onError: console.warn });
   controller.applyPreferences();          // restores remembered per-block Table/Original
   ```

   The controller is a **single delegated click listener** on the container; keep it attached while the
   container lives (if only inner content is re-rendered, call `applyPreferences()` again rather than
   re-creating; a replaced container needs a new controller). Call `destroy()` on message unmount/route
   change. For streaming snapshots, re-apply after each `innerHTML` replacement.
4. **No server-side persistence is needed** for display preference: ids are deterministic on server and
   client, so the same block maps to the same localStorage entry. `prefs.snapshot()` can be passed to the
   server renderer as `viewPreferences` if you want SSR to start in the remembered view (otherwise the
   controller flips it after hydration). Optionally pass `defaultListView: prefs.getDefaultView()` instead
   of the snapshot.
5. **Call sites using `renderMarkdownSafe`** (`apps/local-runtime/src/app.js` ~11362,
   `src/promptQueueOperations.js` ~491) need no signature change; to keep exact original Markdown for
   copy/export use `renderRichResponse(output_text)` and store `.markdown` alongside `.html` if desired.
   Existing stored `output_html` is not migrated (it will lack the new chrome until re-rendered).
6. **Copy feedback** is the host's choice: `controller.copyCell/copyTable/activate` return a
   `Promise<boolean>`; the controller itself sets no toast. `navigator.clipboard` requires a secure context
   (localhost qualifies); pass `clipboard`/`onError` for custom handling. `data-rich-action="copy-cell"`
   buttons are empty glyph buttons positioned via CSS (`::before "⧉"`) with aria-label/title.
7. **Do not strip attribute hooks** when post-processing `output_html`: required selectors are
   `[data-rich-list-view]`, `[data-rich-panel]`, `[data-rich-view-button]`, `[data-rich-action]`,
   `[data-rich-table]`, `.rich-cell-value`, `data-block-id`, `aria-controls`/`aria-pressed`/`aria-expanded`.
8. **Acceptance for the wired slice**: axe/real-screen-reader pass; light/dark/midnight/high-contrast and
   en/ar at 200% zoom in the real shell; mobile stacked cards; focus order; copy toast; persistence across
   reload/history; no `.rich-table-tool` visible while Original is selected (CSS already hides them).
9. **Do not** add any approval/confirm/submit control around these buttons; the renderer deliberately
   emits only `type="button"` view/copy/expand controls and read-only task checkboxes. All AI-generated
   actions remain subject to server-side authorization as before.

---

## 10. Limits / known gaps (honest scope)

- **UI is unwired** (see §9): loading CSS + controller into shell/v3-client/app is the next slice. Until
  then new buttons are inert/unstyled and `rich.css` is not served. `package.json` exports untouched.
- No axe/screen-reader/VoiceOver audit; browser smoke is Chromium 161 only (desktop/mobile viewports via
  Chromium emulation, not real iOS/Android). No independent contrast computation; callout/diff light+dark
  values are explicit pairs, main surfaces inherit host tokens.
- `prefers-color-scheme` dark tokens apply only when the host has no `data-theme`; host attribute themes
  (`dark`, `midnight`, `high-contrast`) are covered by attribute selectors.
- List→table is intentionally conservative: **comparison** detection requires a nested single field list
  with `Key: value` items for every top-level item and ≥2 distinct labels. Other multi-field shapes stay
  `# | Item` (never heuristic column invention). Nested rows are flattened with hierarchical numbers +
  `data-depth` (no collapsible tree); CSS indents depth 1–5.
- `data-label` / column keys / aria copy labels use plain-text approximation of inline Markdown (strips
  emphasis/code markers); visible cells keep rich inline markup.
- Heading numbering is DOM-order based (counters across details/quotes too), skips a heading whose text
  already starts with `N.`/`N.N`; use `numberedSections:false` to disable. It is emitted via CSS `::before`
  so copy/text payload stays source-only.
- Footnotes are single-line **top-level** definitions outside fenced code; definitions inside blockquotes
  stay literal; duplicate ids keep the first; a definitions scan also sees plain lines inside `:::details`.
  No multi-line footnotes, back-references or named citation styles. Assigned numbers follow definition
  order, not first-reference order.
- Details use the `:::details[...]` directive; raw HTML `<details>` remains escaped text by design.
- With JavaScript disabled: the table view, content and all labels are complete; the Original panel stays
  hidden and toggle/copy/expand buttons do nothing (progressive enhancement requires the controller).
- Ids are content-addressed: editing a block changes its id and its stored view preference; duplicate
  content gets a `-2` suffix. Hand-built blocks reusing the exact same object twice in one array would
  collapse to one WeakMap id (parser output never does this).
- No CSV/XLSX export, column sort/filter/search, line selection, syntax highlighting, image/diagram/math
  rendering, link previews, or streaming DOM patching. Expand/collapse applies only above 8 data rows and
  defaults to expanded (no default clipping). Copy-table is TSV without CSV quoting (cells flatten
  tabs/newlines).
- Preferences live in `localStorage` per origin/device — no cross-device sync, no server storage. Storage
  failures fall back to memory.
- Browser test depends on the repo's `playwright-core` + Chromium; it skips explicitly when unavailable
  and is not a substitute for the host-level accessibility matrix.
