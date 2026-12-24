# V10 UX-RICH — Rich responses UX slice: stream-stable block state, focus, Arabic export

Status: **BUILT · FIXTURE_TESTED (Node + 1 lightweight Chromium proof, 4 screenshots) · LOCAL_ONLY**
Task: `UX-RICH-RESPONSES` · branch `swarm/ux-rich-responses` · base `11f90ecbcee6b10e9b398b0608d044b86f965766`.
Local-only slice: no push/PR/merge/fetch/gh, no credentials/Keychain/live device/network/deploy, zero spend,
synthetic fixture only. Keychain-free tests only; the full `npm test` and the heavy L4 browser matrix were not run.

## Scope (exclusive ownership)

| Changed | Why |
| --- | --- |
| `apps/local-runtime/src/richResponses.js` | message-ordinal block ids, preference translation, focus keys, Unicode filename |
| `apps/local-runtime/src/richResponseRoutes.js` | server fallback uses the same stabilised ids as the browser |
| `apps/local-runtime/test/rich-live-fixture.js` | fixture now exercises real comparison/steps/task/RTL-date shapes (W594-F1) |
| `apps/local-runtime/test/v10-ux-rich-responses.test.js` | new focused Node tests (12) |
| `apps/local-runtime/test/v10-ux-rich-responses-browser.test.js` | new opt-in, lightweight Chromium proof + 4 screenshots |
| `apps/local-runtime/test/v7-a1-06-rich-*.test.js` | updated for stable ids; settle wait for help-hook decoration |
| `reports/evidence/v10-ux-rich-responses/**` | evidence.json + 4 PNGs |
| this document | record |

Not edited: `v3-client.js`, `v3-style.css`, `workspace*`, `help*`, `promptQueue*`, `package.json`, workflows,
ledger/CP/R01, `packages/shall-render/**`.

## The 4 real gaps fixed

### A — content-hash block ids reset per-block UI state on every streamed chunk (major)

`@shall/shall-render` ids are `prefix-<fnv(content)>`. Every appended chunk changes the hash, so after each
streaming snapshot the list block got a new `data-block-id` / `data-rich-block` / `aria-controls` values:

- the stored **Table / Original** choice (keyed by block id + `data-rich-block`) no longer matched — the reader's
  Original choice snapped back to Table on the next poll;
- `captureRichFocus()` returned a key containing the old block id, so `restoreRichFocus()` after
  `out.innerHTML = …` could not find the control — keyboard focus dropped to `<body>`;
- `data-expanded` and any `aria-pressed` state baked into the snapshot were reset.

Fix (`richResponses.js`, `richResponseRoutes.js`):

- `richBlockId(prefix, index)` → `<messagePrefix>-b<N>` (1-based).
- `richStabilizeBlockIds(rendered, prefix)` rewrites the renderer's id attributes and every reference that embeds
  one (`id`, `data-block-id`, `data-rich-block`, `aria-controls`, …; `-table`, `-panel-table`,
  `-panel-original` suffixes included) to message-ordinal ids. Only id-bearing attributes are touched; text is
  byte-identical. Nested entries use a structural suffix (`…-b2-i1c1`, `…-b2-k1`) so a child list appearing
  inside an earlier block does not renumber the top-level blocks after it.
- `renderRichMessageOutput` passes a remembered preference through the renderer by translating stable-id keys
  back to the renderer's content-hash keys (second pass only when a stable preference exists). Pre-fix
  content-hash keys are still honoured for unchanged content; the stable key wins when both exist.
- `renderPromptOutputHtml` (server fallback) uses the same stabilisation, so server `output_html` and the
  browser render of the same row are byte-equal.

Evidence: `v10-ux-rich-responses.test.js` V10-A (stable ids across appended rows/blocks; nested child does not
renumber; DOM ids unique; every `aria-controls`/`data-rich-block` resolves; server==browser; Original/default
preferences; legacy hash key; text untouched). Real Chromium: a streamed list toggled to Original, then its row
count grew 2→3 — same `data-block-id` (`msg-…-b3`), `data-rich-list-view="original"`, localStorage stored
`original`, activeElement back on the Original toggle in the same block.

### B — focus capture/restore only covered view/action buttons that carry `data-rich-block`

`data-rich-action="copy-cell"` buttons have no `data-rich-block` (one per row), so `richFocusKey` returned null;
`<summary>`, the scrollable table region (`tabindex=0`), and links were not restorable either. After a
streaming repaint, keyboard focus was lost for all of them.

Fix: `richFocusKey` resolves the block through the nearest `[data-block-id]` and covers copy-cell (block +
accessible label), details `summary`, `data-rich-table` region, and links; `restoreRichFocus` scans
`[data-rich-view-button], [data-rich-action], summary, a[href], [data-rich-table], [tabindex]`. Elements without
`closest()` (older DOM shims) keep working through their direct `data-rich-block`.

Evidence: V10-B fake-DOM round trips for every control type, plus the Chromium proof: after the row-2 copy-cell
was clicked, a further streaming append restored focus to exactly `Copy cell: row 2, Item` inside the same
block.

### C — Arabic titles lost their words in the `.md` export filename

`richMarkdownFilename` replaced everything outside ASCII with `-`, so an Arabic-titled response exported as
`shall-response-<id>.md` (or `.md`-ish fallbacks). Fix: Unicode letters/digits/marks are kept (NFC-normalised),
path separators / control / bidi-format chars become `-`, leading/trailing `.`/`-` are trimmed, length is capped
at 80 **code points** (no split surrogates), Windows device names are prefixed, fallback uses the sanitised
message id. ASCII behaviour and `.md` single-extension unchanged.
Evidence: V10-C — `'ملخص التشغيل — العربية أولًا'` → `'ملخص-التشغيل-العربية-أولًا.md'`; traversal, newline, bidi
override, `CON`, `...`, long-title and NFC cases.

### D — fixture did not prove the shapes it described (W594 finding F1)

The old “Comparison” section was a flat `Key: value` list (renders `# | Item`). The fixture now carries:

- a real nested **comparison** list → `# | Item | Cost | Latency | Notes` (Local / Cloud / Hybrid; missing
  `Notes` stays empty; numeric Cost + Latency align end);
- **compact steps** → `# | Step` (3 rows, ordered);
- a **task checklist** → `# | Done | Item` (source says checked → checked readonly checkbox; third row open);
- the old flat list renamed **Key labels (flat)** and still `# | Item` (no invented columns);
- an added RTL line with date + path + ratio + currency (`راجع 2026-12-24 المسار src/app.ts: النسبة 47/50 (94%)، والتكلفة $12.50.`)
  — decoded text byte-exact, `dir="rtl"`, `<bdi dir="ltr" lang="en">src/app.ts</bdi>` isolated; both old exact
  mixed-direction lines and the 12-row authored table are unchanged.
Evidence: V10-D (models + rendered HTML: no `score/status/progress/rating/priority` column, checked state only
from source, RTL decoded equals source, no bidi control chars).

## Post-audit revision — independent w674 (`PASS_WITH_FINDINGS` on `65fb73bf`)

Fixed on top, same branch (only owned rich helper + focused tests):

- **F2 (Low) duplicate focus keys** — copy-cell / link keys now end with a zero-based ordinal among controls
  with the same attribute inside the closest block:
  `action:copy-cell|<block>|<aria-label>|<ordinal>`, `link|<block>|<href>|<ordinal>`. Two identical rows,
  identical copy-cell labels or identical links can no longer collide. Test: V10-B duplicate round-trip
  captures the second control and restores the second (not the first) after a repaint.
- **F3 (Low) surrogate-splitting length caps** — the 80-code-point name cap and the 40-code-point id fallback
  are now applied to `Array.from()` code-point arrays (joined afterwards), so a Deseret astral letter at the
  boundary is kept whole. Lone surrogates in a title/id are removed (`\p{Cs}` is in `\p{C}`) and the test
  asserts `.isWellFormed()`.
- **F4 (Low) dotted Windows device names** — the device guard now checks the stem before the FIRST dot:
  `CON.txt` → `_CON.txt.md`, `NUL.tar.gz` → `_NUL.tar.gz.md`, `COM1.foo` → `_COM1.foo.md`,
  `LPT9.log` → `_LPT9.log.md`; `console.txt` stays `console.txt.md`.
- **F1 (Medium, cross-owner)** — legacy prefs reset in the live v3-client controller is not edited here
  (Lead/w668 handles). This helper still honours a pre-fix content-hash preference while content matches;
  the stable key wins when both exist.

After the revision, only focused Node tests + secret scan were re-run (L4 was active; no browser run).

## Commands and results (all local, keychain-free)

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v10-ux-rich-responses.test.js apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js` | **26 pass, 0 fail, 2 skipped** (opt-in E2Es), 28 tests, ~0.9 s (post-audit re-run) |
| `SHALL_V10_UX_RICH_E2E=1 SHALL_V10_UX_RICH_EVIDENCE=reports/evidence/v10-ux-rich-responses/evidence.json SHALL_V10_UX_RICH_SCREENSHOT_DIR=reports/evidence/v10-ux-rich-responses/screenshots node --test apps/local-runtime/test/v10-ux-rich-responses-browser.test.js` | **1 pass**, ~9.5 s, Chromium 161.0.8219.4; no page/console errors, no request off loopback |
| `SHALL_V7_A1_06_RICH_LIVE_E2E=1 node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js` | **1 pass**, ~18.6 s (existing rich E2E, updated fixture) |
| `node --test apps/local-runtime/test/v3-product-api.test.js apps/local-runtime/test/v7-e3-fixes.test.js apps/local-runtime/test/integration-wiring.test.js` | **14 pass, 0 fail** (other `output_html` consumers unaffected) |
| `node scripts/secret-scan.mjs` | passed: 2367 tracked text files, 0 findings |
| `git diff --check` | clean |

> **Pre-existing help-hook race (not introduced here):** at base `11f90ec` the existing
> `v7-a1-06-rich-live-wiring-browser.test.js` fails at the unchanged-poll `innerHTML` equality: the v1.4.2 help
> hooks inject a `?` button after every rich view / copy-table / expand button via a 40 ms sweep after a
> streaming `innerHTML` replacement. I confirmed the same failure on the stashed base; the test now waits 160 ms
> after the chunk-2 render for that one-time decoration before snapshotting HTML. The rich helper is not the
> cause and the underlying behaviour (help triggers) is outside this slice's file ownership.

## Screenshots (fresh, synthetic fixture, no credentials)

`reports/evidence/v10-ux-rich-responses/screenshots/` — all 1440×900 / 390×844, `docOverflow 0`,
`viewOverflow 0`, comparison headers `# | Item | Cost | Latency | Notes` in every state.

| State | File | sha256 |
| --- | --- | --- |
| desktop-1440 light | `v10-ux-rich-desktop-1440-light.png` | `53310d47ba508b9585ff052eb35841932ddfcbfcde8dfafeef00361d5fefc698` |
| desktop-1440 dark | `v10-ux-rich-desktop-1440-dark.png` | `e17acb8a63740393924ce3f8c477cce881ed9e66c6fe9f6884d938ee587caa51` |
| phone-390 light | `v10-ux-rich-phone-390-light.png` | `861f199de5ed414e45d791e219daf92e062b9703b1b60e1cf88b553bc51b6b5c` |
| phone-390 dark | `v10-ux-rich-phone-390-dark.png` | `c5cb191dff9f369936c1135112785a93521239d46dd4df3b3ea017b9c691a9bb` |

Visually inspected: the comparison table shows bold item names, end-aligned Cost/Latency, an empty `Notes`
cell for Cloud lane; phone rows stack into labelled cards (`ITEM/COST/LATENCY/NOTES`, numeric `#` chip); dark
theme contrast is readable; no horizontal overflow. Observation: the v1.4.2 help hooks add a `?` trigger after
**each** toolbar button (`Table ? Original ? Copy table ?`), which is repetitive chrome in every list toolbar.
That is `v3-client.js` `HELP_HOOK_SPECS` (~line 32828), not in this slice's ownership; reported to the lead.

## Limits / not claimed

- No change to the renderer's default (every list stays a Table with its toolbar); no renderer/CSS edits here.
- Stable ids are stable for append-only streaming and structural-path-stable for nested children; inserting a
  brand-new block **before** existing blocks renumbers the later blocks (expected for ordinal ids).
- A remembered view keyed only by a pre-fix content-hash id is honoured while that content hash still matches;
  after the content changes the stable-id key is the source of truth.
- `renderRichMessageOutput` runs the renderer twice only when a stable preference exists; the default path is a
  single render.
- Not run: full `npm test`, L4 heavy browser matrix, the 16-shot `v7-a1-06-rich-live-validation` opt-in E2E, a
  real screen-reader pass. No live model, network, deploy, Keychain or credentials were used.
- `/api/v1/prompts` listing in `promptQueueOperations.js` still calls `renderMarkdownSafe(output_text)` with the
  default `rich` prefix (content-hash ids) — outside this slice's ownership; the v3 chat path reads the
  conversation messages route in `app.js` (`renderPromptOutputHtml`) and is covered above.
