# V7-A1-06 — Rich responses live wiring (SW-586)

Status: **BUILT · FIXTURE_TESTED (real Chromium, synthetic fixtures) · keychain-free**.
Branch `swarm/v7-a1-06-rich-responses-live-wiring`, base
`bab8b14c4f2c13286a39b132fbb76c54e1c0929e`. Renders every model response
through the shared rich renderer **by default**; no extra model/provider call.

Evidence: `reports/evidence/v7-a1-06-rich-live-wiring/` (`README.md`,
`capture-before.json`, `capture-after.json`, `browser-e2e.json`,
`SHA256SUMS.txt`, 60 PNGs under `screenshots/`).

## Scope

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | rich live wiring: imports, CSS link, per-message render + controller, preferences, incremental transcript, copy/export Markdown |
| `apps/local-runtime/src/v3-style.css` | remove conflicting fixed-dark code colors; diff colors now owned by rich.css; message actions wrap |
| `apps/local-runtime/src/app.js` | **3 existing lines only, still 16,276 lines**: import helper, spread public static paths, one registration call, per-run server fallback prefix |
| `packages/shall-render/package.json` | additive export `"./rich.css": "./src/rich.css"` |
| `apps/local-runtime/src/richResponseRoutes.js` (new) | allow-listed static serving + `renderPromptOutputHtml(run)` |
| `apps/local-runtime/src/richResponses.js` (new) | browser-safe helpers (prefix, render injection, filename, selection, focus) |
| `apps/local-runtime/test/rich-live-fixture.js` (new) | disposable synthetic fixture + seed helpers |
| `apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js` (new) | 7 keychain-free static/pure tests |
| `apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js` (new) | opt-in live-Chromium E2E (1 big test, 11 phases) |
| `reports/evidence/v7-a1-06-rich-live-wiring/**` (new) | capture script, before/after screenshots + measurements + E2E evidence |

**Untouched**: help content (`docs/help/**`, help modules), restore / account /
workspaceTree modules, DB schema, providers/gateway, Keychain/SecureStore.
No server-side persistence was added for display state.

## What the wiring does

1. **Serve the assets.** `richResponseRoutes.js` reads the 10 shall-render
   source modules + `rich.css` + `richResponses.js` once at load and serves
   them (constant allow-list, no request-derived path): `/v3/rich.css`,
   `/v3/richResponses.js`, `/v3/render/{index,schema,parse,render,inline,escape,text,ids,list-table,preferences}.js`.
   All paths are in `authPublicPaths` via `...RICH_RESPONSE_STATIC_PATHS`.
   The client appends `<link id="v3-rich-styles" rel="stylesheet" href="/v3/rich.css">`
   at module boot, i.e. **after** `/v3/style.css` so rich rules win the cascade.
   CSP `style-src 'self'` admits it; `script-src 'self'` admits the ES modules.

2. **Render per message through the real package.** The client statically
   imports `renderRichResponse`, `createViewPreferences`, `createRichController`
   from `/v3/render/index.js` and calls
   `renderRichResponse(m.output_text, { blockIdPrefix: richMessagePrefix(m.id),
   viewPreferences: richPreferences().snapshot() })`. Each response gets a
   stable prefix `msg-<sanitized slug>-<7-char FNV hash>` (max 48 chars, valid
   for the renderer's regex; hash over the full raw id so ids that differ only
   in stripped characters still differ). The server fallback `output_html`
   for `/api/v1/conversations/:id/messages` uses the same helper prefix.
   `m.output_html` remains only a fallback if the client renderer is absent or
   throws. The original `output_text` is never mutated.

3. **Preferences + one delegated controller per message.** A single
   `createViewPreferences(window.localStorage)` instance (key
   `shall.rich.views.v1`) is shared with one `createRichController` per
   message output container (attached to `<div class="rich-response"
   data-rich-output="<id>" data-rich-prefix="<prefix>">`). The container
   survives streaming content updates, so the controller persists across
   snapshots; `applyPreferences()` runs after each update. Table/Original,
   copy cell/table and expand/collapse work via the controller's delegated
   listener. A host clipboard adapter adds the **"Copied to clipboard."**
   toast (existing `role="status" aria-live="polite"`), with a hidden-textarea
   `execCommand` fallback when the async clipboard API is unavailable.
   `destroy()` is called before a wholesale rebuild/route change.

4. **Incremental / streamed transcript (no flicker, repeated rows or
   selection loss).** `renderChat()` keeps a per-message memo:
   `{ node, skeleton, outputKey }`. On every poll:
   - message list / order / goal strip / route key changed → one full
     rebuild (controllers destroyed + rebound);
   - metadata skeleton changed (badge, time, status, …) → replace only that
     message node (`outerHTML`), rebind its controller;
   - only `output_text` changed → replace **only** that output container's
     `innerHTML` (same node, same controller), then `applyPreferences()`;
   - nothing changed → **zero DOM writes**.
   Blocks ids are content-derived so unchanged blocks/flows keep their ids
   and their stored preference. New chunks are complete safe snapshots
   (unclosed fences → `data-incomplete="true"`); the previous snapshot is
   replaced, never appended.
   If the current non-collapsed selection intersects the node that would be
   replaced, the update is **deferred** (`richChatPendingRefresh`); a one-time
   `selectionchange` listener re-runs `renderChat()` when the selection
   collapses. Focus on a rich control is described/restored across a patch.
   Scrolling: existing near-bottom detection (`< 140 px`) follows the stream;
   a scrolled-up reader gets `scrollTop` restored to its prior value instead
   of being jumped to the bottom. The composer (outside `#v3-view`) keeps
   draft and focus.

5. **Copy / export the original Markdown.** Each assistant message with
   `output_text` now offers **Copy Markdown** and **Export .md** in its
   `message-actions` row (`data-copy-markdown` / `data-export-markdown`,
   native `<button type="button">`, keyboard activatable). Copy writes
   `m.output_text` byte-for-byte via the clipboard (legacy textarea fallback);
   Export downloads `richMarkdownFilename(title,id)` with `text/markdown`.
   No HTML-to-text round-trip: CRLF, spacing and the exact source survive.

6. **Host CSS.** The rich stylesheet is loaded after the host sheet. The old
   fixed-dark chat colours (`#12161c/#1a2029/#e5edf5/...`) were replaced with
   theme tokens (`var(--surface-2)/var(--text)/var(--muted)`); diff-line
   light/dark colours are now owned by `.rich-response .diff-*` in rich.css.
   `.message-actions` wraps now that it carries two more buttons. Host heading
   typography (Georgia) and the rest of the shell styling remain the host's.
   rich.css itself is logical-only (asserted: no `text-align:left/right`,
   no `padding-left/right`, no `url()/@import` in code).

7. **Compatibility with the VM test harnesses.** Those harnesses strip static
   imports, so `richResponsesAvailable()` checks `typeof` for the imports and
   falls back to the verbatim legacy string
   ``output = `<div dir="auto" class="rich-response">${m.output_html || esc(m.output_text)}</div>`;``.
   All 17 `v65-queue-goals-ui` VM tests pass again unchanged.

## Verification (targeted, keychain-free — never root `npm test`)

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js` | **7 / 7 pass** (prefix, real-renderer output + remembered view, fallbacks, static routes, wiring contract, CSS/export, scope) |
| `SHALL_V7_A1_06_RICH_LIVE_E2E=1 node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js` | **1 / 1 pass**, ~16.6 s, Chromium 161.0.8219.4 |
| `node --test packages/shall-render/test/*.test.js` | **77 / 77 pass** |
| `node --test apps/local-runtime/test/v65-queue-goals-ui.test.js` (VM fallback) | **17 / 17 pass** |
| `node --test .../v64-account-ui.test.js .../v3-product-api.test.js .../integration-wiring.test.js .../v7-e3-fixes.test.js .../v62-prompt-queue.test.js .../v7-a1-06-workspace-tree-ui.test.js` | **42 / 42 pass** |
| `node --test .../v10-r02-isolated-restore-wiring.test.js .../v7-offline-outbox-http-disk-validation.test.js .../v65-settings-registry.test.js .../v65-sidebar-ui.test.js .../v65-plugin-update-api.test.js .../v65-shell-quick-controls.test.js .../v62-rich-editor.test.js` | **60 / 60 pass** |
| `node scripts/secret-scan.mjs` | **passed**: 2186 tracked text files, 0 findings |
| `git diff --check` | clean |

No Keychain/SecureStore/credentials test was run: the browser test uses legacy
local-owner mode (auth unconfigured), temp-file SQLite and a dynamic loopback
port; all `SHALL_*` env vars are cleared for its duration.

### Live Chromium checks (`browser-e2e.json` `checks.*`)

- **boot**: CSS loaded after host sheet, `table-layout: fixed`, toolbar styled,
  2 rich outputs, `data-rich-prefix` = deterministic per-message prefix,
  unique namespaced block ids across identical-content messages; 0 page overflow.
- **toggle**: default `table`; mouse click → `original` + `aria-pressed`;
  `shall.rich.views.v1` stored; reload → restored; keyboard Space → table.
- **copyTable**: clipboard TSV === DOM-derived TSV (4 rows); toast.
- **copyExport**: clipboard === `output_text` (EN 2355 chars, AR exact too);
  `.md` export bytes === `output_text`, filename `EN-release-readout.md`.
- **longTable**: 12 rows expanded by default; collapse → 8 visible +
  "Show all rows"/`aria-expanded=false`; expand → 12 visible.
- **bidi**: Arabic-first/English-first strings decoded **exactly**; `dir`,
  `lang=ar`, `<bdi>`, no bidi control chars; inline/table code computed
  `direction: ltr`, `unicode-bidi: isolate`.
- **layout** (1440×900, 1024×768, 720×450 200% equiv, 390×844, 360×800):
  page overflow 0, view overflow 0, content escaping 0, clipped cells 0;
  desktop `table`+sticky header; ≤680 px `block`, `thead none`, labelled cards.
- **themes**: light min sampled contrast 4.75:1, dark 6.23:1,
  high-contrast 11.27:1 (capture: 13.99); different light/dark pairs.
- **reducedMotion**: `prefers-reduced-motion: reduce` matches; copy-cell
  computed transition 0s.
- **streaming**: chunk 1 (unclosed fence) → `data-incomplete="true"`, same
  output container node, 3 messages, chunk text occurs once; chunk 2 →
  incomplete 0, 2 derived rows; unchanged poll → identical innerHTML.
- **selection / selectionDeferred**: selection in message 1 survives a stream
  update in message 3 (same DOM node); a selection intersecting the streaming
  output leaves the old snapshot in place until it collapses, then the
  deferred render applies (via `selectionchange`).
- **scroll**: `scrollTop` stays 0 while a chunk arrives for a scrolled-up
  reader; composer draft + focus survive polls.
- **replayAfterRestart**: new `createApp` on the same SQLite file + same port:
  3 messages / 7 tables / rich CSS replayed; remembered **Original** view
  still restored from localStorage; streamed message replay complete.
- **diagnostics**: 0 page errors, 0 console errors, 0 failed HTTP requests.

### Before / after evidence

`reports/evidence/v7-a1-06-rich-live-wiring/README.md` indexes the pairs and
the `SHA256SUMS.txt`. Baseline = unmodified base `bab8b14c`; the before set
shows unstyled native buttons, visible `List as table` caption, unisolated
tables at 360/390 px and the same default block id (`rich-…`) across both
messages. After = real `/v3` at the same fixture: rich toolbar, fixed-layout
tables, stacked labelled phone cards, light/dark tokens, Arabic RTL and
isolated bidi, 200% zoom equivalent, focus ring, copy toast, streaming
incomplete fence/complete states, restart replay.

## Known gaps / not claimed

- **Screen-reader / axe**: no real VoiceOver/NVDA pass and no axe-core run.
  Claimed only: renderer-emitted ARIA attributes/roles, keyboard activation of
  toggle/copy/export controls in Chromium, focus visibility, a polite
  `role="status"` toast, `<bdi>`/`dir`/`lang` isolation and computed contrast
  samples. A full assistive-technology audit remains open.
- **Chromium only** (161.0.8219.4 headless); no Safari/Firefox, no real
  iOS/Android. 200% zoom is a 720×450 CSS-px viewport equivalent, not an OS
  zoom sweep across engines.
- Contrast is an approximation (canvas colour parse + alpha compositing) over
  7–11 text targets per theme, not an exhaustive audit.
- **Progress / mobile**: the Progress view in this build exposes criteria and
  evidence, not model output, so there is no model-response surface to change
  there; the phone layout is the 360/390 px `/v3` client. The queue /
  prompt-list `output_html` payload (`promptQueueOperations.js`, outside this
  slice's scope) still uses the renderer default `rich` id prefix and is not
  mounted into the shell DOM; `/api/v1/conversations/:id/messages` is prefixed.
- The rich response keeps **both** list views in the DOM (table visible,
  original `hidden`); `textContent` of the wrapper therefore contains both.
  Screen readers should ignore `hidden` nodes; plain-prose responses keep
  `textContent === output_text`.
- VM harnesses with stripped imports intentionally take the legacy fallback
  (no rich CSS/controller there); the real browser path is what is wired.
- No CSV/XLSX export, sorting/filtering, syntax highlighting, real Mermaid/math
  rendering or streaming DOM diffing beyond the snapshot patch described above
  (these remain renderer-core roadmap items).
