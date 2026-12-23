# V7-A1-06 — Rich responses live wiring: independent validation (SW-594)

Status: **VALIDATED — PASS_WITH_FINDINGS (2 LOW, non-blocking) · FIXTURE_TESTED
(real Chromium, synthetic fixture) · keychain-free**.
Branch `swarm/v7-a1-06-rich-responses-live-validation`, base
`899e6e8a2145e868369a0141367221deb00af8ad`.
Task `SW-594 / V7-A1-06 / WORKSPACE-RICH` — **independent validation only, no
source edits**.

Independent of w586: own synthetic fixture, own assertions, own 16-shot matrix.
New files only: this document, the new test file, `evidence.json`, 16 PNGs.

| New file | Purpose |
| --- | --- |
| `apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js` | 5 keychain-free static tests + 1 opt-in real-Chromium E2E |
| `reports/evidence/v7-a1-06-rich-live-validation/evidence.json` | machine-readable checks, 16 new screenshot sha256s, findings, pre-fix sensitivity |
| `reports/evidence/v7-a1-06-rich-live-validation/screenshots/v594-*.png` | 16 fresh shots: 1440 / 390 / 360 / 720×450 (200% equiv) × light/dark × EN/AR |

## Verdict

**PASS_WITH_FINDINGS** — every live assertion passed (6/6 test cases green on
the validated base, 0 failures), no blocking defect found. Two LOW findings:

- **F1 — evidence coverage (w586 live fixture, not a product bug).** The w586
  fixture's "Comparison" list is a flat `Key: value` list, so it renders as
  `# | Item` (correct per the renderer contract). w586's real `/v3` evidence
  therefore never exercised a real comparison list table. SW-594's independent
  fixture uses nested field lists and confirms live columns
  `# | Item | Cost | Latency | Notes`.
- **F2 — scroll drift observation.** A streaming patch can leave a scrolled-up
  `#v3-view` at `scrollTop 4` instead of exactly `0` (final run: before 0 →
  after 4, trace `[4,4,4,4,4,4,4,4]`, maxScroll 5160; **not** jumped to the
  bottom). Other runs settled at exactly 0. See "Findings".

## What was independently verified

| Requirement | Result | Evidence (`evidence.json` → `checks.*`) |
| --- | --- | --- |
| Real `/v3` (legacy local-owner mode, real HTTP, temp SQLite, dynamic loopback port) renders **every answer list as a table by default** | **PASS** — 13 parsed list blocks across 4 messages all have a table panel visible, original hidden, `aria-pressed=true`, `data-derived-from="list"`; 0 `.message-list` left outside a hidden original panel; every live list block id equals an independent node-side render of the same Markdown+per-message prefix; the server fallback `output_html` is byte-equal to that render | `boot` (listShapes, serverFallbackByteEqual) |
| **simple / steps / tasks / comparison** are source-derived only; no fabricated columns/values | **PASS** — live shapes: EN 9 lists (simple ×4 incl. details-nested, steps ×2 with start=3, tasks, comparison, single-item, flat `score:` list, nested); AR simple+steps; safety simple; CRLF simple. Expected hard-coded columns per shape: `# | Item`, `# | Step`, `# | Done | Item`, `# | Item | Cost | Latency | Notes`. Comparison columns are exactly `Cost`, `Latency`, `Notes`; no Score/Status/Progress/Rating headers or `data-col-key`; missing `Notes` for Option Alpha is an empty cell | `boot.listShapes`, static test |
| **Table/Original toggle** works per block, by mouse and keyboard, and persists across reload and restart | **PASS** — click Original flips only that block (`aria-pressed`, `hidden`, `data-rich-list-view`), localStorage `shall.rich.views.v1.blocks[id]='original'`, count 1; reload restores it and leaves the next block Table; Space on Table flips back; after a fresh `createApp` on the same SQLite + same port + same localStorage both the durable block and the streamed list block restore Original | `toggle`, `keyboardToggle`, `restart` |
| **Copy / export exact original Markdown** | **PASS** — for all 4 messages: clipboard `writeText` argument === `output_text` (captured with a page-level spy; readText equal too), 4 downloads byte-equal (`Buffer.compare === 0`), including CRLF + trailing hard-break spaces (72 bytes; CRLF preserved); suggested names `V594-EN-all-lists.md` / `V594-CRLF-exact.md` …; Copy table TSV === DOM-derived TSV (4 rows) and toast | `copyExport` |
| **Mixed Arabic/English exact strings**, `dir`/`lang`, `<bdi>`, no manual reversal or control chars | **PASS** — both documented strings byte-exact as rendered text; AR-first `dir=rtl lang=ar`; EN-first `dir=ltr`; 2 `<bdi>` in each; `bidiControls=false`; AR heading/para/list/table rtl; inline code computed `direction:ltr; unicode-bidi:isolate`; `bdi` computed `unicode-bidi:isolate`; AR derived-table cell exact | `bidi` |
| **Safe sanitizer / no executable HTML / no approval controls / no external fetch** | **PASS** — hostile `<script>`, `<img onerror>`, `<iframe>`, `<div onclick>`, `<button data-approve>` stay escaped literal text; DOM has 0 script/iframe/img/object/embed/form, 0 `on*` attributes, 0 `[data-approve]`, 0 javascript:/data:/vbscript: hrefs, 5 buttons all `type=button` and all renderer view/copy controls, 0 approval/confirm/execute labels, `window.__pwned` undefined; all 1336 recorded requests stay on 127.0.0.1, no `example.invalid` request; rich helper has no fetch/XHR/WebSocket and no imports; rich.css has no `url()`/`@import` | `safety`, `diagnostics` |
| **Streaming partial chunks**: no duplicate rows/messages, no selection loss, no jump to bottom | **PASS with F2** — 5 messages stable; chunk1 unclosed fence → `data-incomplete="true"`, same output node, marker once; chunk2 fence closed → 3-row derived table, incomplete 0, same node, marker once; toggled Original survives an appended snapshot (same block id, view original, rows 3); selection in another message survives an update; selection intersecting the stream defers the replacement (old html/text retained) and applies when the selection collapses; scrolled-up view does not jump to bottom (F2: 4px drift, max 5160); composer draft+focus survive a poll; unchanged poll leaves `innerHTML` identical | `streaming`, `selection`, `scroll` |
| **Long table** | **PASS** — 12-row authored table default expanded (12 visible, "Show fewer rows", `aria-expanded=true`); collapse → 8 visible, "Show all rows", `aria-expanded=false`; expand → 12 | `longTable` |
| **Layout 1440 / 390 / 360 / 720×450, light/dark, EN/AR, 200% zoom equivalent** | **PASS** — 16 states × {pageOverflow, viewOverflow, outOfViewport, clippedCells} all **0**; desktop `table` / `table-layout:fixed` / sticky header; ≤680 px `display:block`, `thead display:none`, labelled cards; AR documents `dir=rtl`; every state still has 13/13 list blocks default Table. All 16 screenshots visually inspected | `layout`, `screenshots`, `visualInspection` |
| **w586 evidence hashes** | **PASS** — recomputed all 64 `SHA256SUMS.txt` entries; 60 PNGs (24 before + 36 after); directory PNG set equals SHA list; embedded hashes in `capture-before.json` (24), `capture-after.json` (28) and `browser-e2e.json` (8) total 60, all match files and cover each PNG exactly once; README carries recomputed hashes; all after measurements are zero-overflow while the pre-fix baseline reports escaping (`before` sensitivity); w586 diagnostics all empty | `legacyEvidenceAudit` |
| **Pre-fix sensitivity** | **PASS (the new test fails on the unwired base)** — same test file copied unchanged into a `git archive` of `899e6e8a^1` (`3de4bf41…`) fails fast: `the /v3 client wires all four assistant responses into rich output containers — 0 !== 4`; passes at validated base | `prefixSensitivity` |

Additional independent invariants: every list block id matches a node-side
`renderRichResponse` call (per-message prefix); the API `output_text` is
byte-equal to the fixture; `output_html` server fallback byte-equal to that
render; block ids unique; 13 list sections (9 EN incl. one inside `details`, 2
AR, 1 safety, 1 CRLF); server-served `/v3/rich.css`, `/v3/render/index.js` and
`/v3/richResponses.js` are byte-equal to the worktree sources and unknown paths
return 404.

## Findings

### F1 (LOW, evidence coverage — w586 fixture, not a product defect)

`apps/local-runtime/test/rich-live-fixture.js` calls its section "Comparison"
but the source is a flat list:

```
- Latency: 120 ms
- Reliability: 99.9%
- Region: Dubai
- Owner: release-captain@example.invalid
```

Per the renderer contract that is `simple` → `# | Item` (rows show
`Latency: 120 ms`, …). `reports/evidence/.../after-desktop-dark-1440-checks-table.png`
confirms the live output. w586's live E2E only checks table counts, so the w586
evidence never proves comparison columns live (only the renderer unit tests
do). SW-594 verifies them live with a nested field-list fixture: columns
`# | Item | Cost | Latency | Notes`, rows 2, missing value empty, numeric
alignment unchanged. **Recommendation:** rename the w586 fixture section to
"Key labels (flat)" or add a real nested comparison list to it; do not change
product code.

### F2 (LOW, scroll observation — exact-zero claim is timing sensitive)

Host CSS has `.view { scroll-behavior: smooth }`. In the final SW-594 run,
after `#v3-view` was scrolled to `scrollTop 0` with an instant scroll, one
streaming snapshot left `scrollTop 4` (`postPatchTrace` all 4 for 800 ms);
`maxScroll` was 5160 so the reader remained near the top and **was not** forced
to the bottom. Earlier runs of the same assertions read exactly 0. The likely
mechanism is scroll anchoring / smooth programmatic scroll restoration: the
client stores `scrollBefore` then assigns `el.scrollTop = scrollBefore`, which
is animated by the host's smooth scroll when the DOM patch moved the position
a few px in the same frame. **Recommendation:** restore with
`el.scrollTo({ top: scrollBefore, behavior: 'instant' })` (or qualify the
claim). The user-visible contract (no jump to bottom) holds; only the literal
"stays 0" wording is flaky. This validation intentionally asserts
`scrollAfter.top <= 16` and records exact equality separately
(`checks.scroll.exactZero: false`, `driftPx: 4`).

## Pre-fix sensitivity (actual run)

- `git archive 899e6e8a^1` (`3de4bf4125fd87c09c313f4f20a68eb6060a471c`) extracted to a
  temp dir; the new test file copied unchanged; `node_modules` symlinked to the
  main checkout (same renderer source) and the w586 evidence dir symlinked.
- Run only the live test with `SHALL_V7_A1_06_RICH_VALIDATION_E2E=1`.
- Result: **FAIL as expected**, ~1.15 s, `AssertionError: the /v3 client wires
  all four assistant responses into rich output containers — 0 !== 4` at the
  first post-load wiring check. Same test file at `899e6e8a` → **PASS**.
- Static pre-fix marker test additionally shows the old client has none of the
  `/v3/render` import, `renderRichResponse`, `createRichController`,
  `data-copy-markdown` or `data-export-markdown` wiring.
- Temp checkout deleted afterwards.

## Commands and results (targeted, keychain-free — never root `npm test`)

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js` | **5 pass, 1 skipped** (live is opt-in) |
| `SHALL_V7_A1_06_RICH_VALIDATION_E2E=1 SHALL_V7_A1_06_RICH_VALIDATION_EVIDENCE=reports/evidence/v7-a1-06-rich-live-validation/evidence.json SHALL_V7_A1_06_RICH_VALIDATION_SCREENSHOT_DIR=reports/evidence/v7-a1-06-rich-live-validation/screenshots node --test apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js` | **6 pass, 0 fail**, ~28.7 s (Chromium 161.0.8219.4, Node v24.15.0, macOS arm64) |
| `node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring.test.js` (re-run of w586 static) | **7/7 pass** (after local `node_modules/@shall/*` symlinks — see note) |
| `node --test packages/shall-render/test/*.test.js` | **77/77 pass** |
| `SHALL_V7_A1_06_RICH_LIVE_E2E=1 node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js` (w586 live baseline) | **1/1 pass**, ~17.5 s |
| `node scripts/secret-scan.mjs` | **passed: 2195 tracked text files, 0 findings** |
| `git diff --check` | clean |

Worktree note: the assigned worktree has no own `node_modules`; imports of
`@shall/shall-render` resolve through the main checkout's parent
`node_modules` symlinks. To remove ambiguity this validation created
**gitignored** `node_modules/@shall/*` symlinks inside the worktree pointing at
this worktree's own `packages/*` and `apps/*`. Before that, w586's
`import.meta.resolve('@shall/shall-render/rich.css')` assertion returned the
main-repo path and that one test failed; after the symlinks the same w586 test
is 7/7 and all SW-594 tests resolve worktree sources. Nothing in
`node_modules/` is committed.

## Limits / not claimed

- **Chromium 161.0.8219.4 headless only** (Playwright 1.66.1 via playwright-core).
  No Firefox/Safari, no real iOS/Android. 200% zoom is the 720×450 CSS-px
  viewport equivalent, not OS/browser zoom or text-only zoom.
- **No real screen-reader / axe-core pass.** ARIA attributes/roles, keyboard
  activation, focus ring, `bdi`/`dir`/`lang` and computed `unicode-bidi` were
  observed; full assistive-technology accessibility remains open.
- **No fresh contrast calculation** in this slice: light/dark/AR/EN were
  visually inspected and w586's measured ratios are unchanged code, but this
  validation does not independently re-derive contrast ratios.
- **Model/streaming path simulated, not provider-driven:** `output_text` in
  the temp SQLite was set to deterministic chunks (same method as w586); the
  `/v3` polling path is real, but no provider/model call was made (0).
  Server-sent provider streaming is out of scope.
- **Full root `npm test` and any Keychain/SecureStore/credentials test were
  NOT run** (per instruction). All `SHALL_*` env vars cleared for the E2E;
  legacy local-owner mode, temp SQLite, synthetic fixture only.
- **localStorage is per origin/device.** Restart persistence is proven for the
  same SQLite file + same port + same browser profile; no cross-device sync
  exists or is claimed. No server-side display-state persistence was added.
- **Screenshot framing:** shots are scrolled to the target derived list block
  (not page-top). The sticky composer covers the lower viewport by design at
  720×450/phone; this is overlap, not clipped table cells (`clippedCells=0` in
  all 16 states). No clipping or horizontal overflow was observed in any of
  the 16 screenshots. Existing w586 PNGs: 8 of 60 visually spot-checked, all
  60 hashes + 4 support files recomputed.
- **F2 scroll exactness:** the "stays at scrollTop 0" phrase is not
  deterministically reproducible; see F2. "No jump to bottom" is verified.
- The test's `auditLegacyEvidence()` asserts the w586 evidence snapshot is
  unchanged; if w586 evidence is intentionally regenerated, this audit's
  hard-coded 60/64 counts need reviewing.
- Non-reflow/zoom 400%, print styles, midnight/high-contrast and reduced-motion
  were not re-run by this slice (w586 claims those); they are outside the
  requested 1440/360/390 light/dark AR/EN/200% matrix.

## Reproduce

```bash
node --test apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js

SHALL_V7_A1_06_RICH_VALIDATION_E2E=1 \
SHALL_V7_A1_06_RICH_VALIDATION_EVIDENCE=reports/evidence/v7-a1-06-rich-live-validation/evidence.json \
SHALL_V7_A1_06_RICH_VALIDATION_SCREENSHOT_DIR=reports/evidence/v7-a1-06-rich-live-validation/screenshots \
node --test apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js
```

`evidence.json` records the test-file sha256 it was produced from, the fixture
message sha256s, every screenshot sha256/byte size, layout metrics for 16
states, all checks, the pre-fix sensitivity result, findings and limits.
