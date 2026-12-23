# V7-A1-06 (SW-586) — rich responses live wiring: rendered evidence

Synthetic only: every message is invented in
`apps/local-runtime/test/rich-live-fixture.js`; no owner data, no Keychain /
SecureStore, no credential, no model/provider call (`modelCalls: 0`).
The "after" set is the real `/v3` shell (real `v3-client.js`, real
`app.js` routes, real SQLite, real Chromium via Playwright 1.66.1), not a
mockup. The "before" set is the identical fixture on the untouched base
commit `bab8b14c4f2c13286a39b132fbb76c54e1c0929e`.

## Reproduce

```bash
# unmodified base (for comparison): git stash/checkout base, then
node reports/evidence/v7-a1-06-rich-live-wiring/capture.mjs --label before

# this branch
node reports/evidence/v7-a1-06-rich-live-wiring/capture.mjs --label after

SHALL_V7_A1_06_RICH_LIVE_E2E=1 \
SHALL_V7_A1_06_RICH_LIVE_E2E_EVIDENCE=reports/evidence/v7-a1-06-rich-live-wiring/browser-e2e.json \
SHALL_V7_A1_06_RICH_LIVE_E2E_SCREENSHOT_DIR=reports/evidence/v7-a1-06-rich-live-wiring/screenshots \
node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js
```

## Files

| File | sha256 | What |
| --- | --- | --- |
| `capture.mjs` | `05832f530f9adcafaa450a34a7456c56c5a857d374ff11a0bca4e9a4e22954ff` | reusable screenshot + measurement capture (in-memory/temp SQLite, dynamic port) |
| `capture-before.json` | `e3e5c831af8f6ea50816440f5d47796bc3d6f68756e9d6dece1d014e8bd11e29` | baseline measurements (24 PNG) — no rich CSS, inert/unstyled controls, shared `rich-*` block ids |
| `capture-after.json` | `686477137109835a0270fb12bb49495d9aa4c45175c5b0f79d2a47c9e9d3d7fe` | after measurements + keyboard interactions (28 + 8 PNG) |
| `browser-e2e.json` | `1d107be5a0e62c20daf5b235f9c2aa13c9779cda189800209513cb3da8ac5689` | live Chromium E2E checks (stream/selection/scroll/bidi/layout/themes/restart) |
| `SHA256SUMS.txt` | `284d1d8c4a63a0ccaa3bbfa4bf51afbb932b5e4a72870130fc3dbdfdb6d21344` | sha256 for every PNG + the files above |

`SHA256SUMS.txt` is the authoritative list (60 PNGs, 24 `before-*` +
36 `after-*`); each capture JSON also carries per-screenshot `sha256` +
byte size in its `screenshots[]` array, and `browser-e2e.json` in `shots[]`.

## Read these pairs first (before → after)

| Surface | Before | After |
| --- | --- | --- |
| Desktop 1440 light, derived list-table | `screenshots/before-desktop-light-1440-derived-list.png` | `screenshots/after-desktop-light-1440-derived-list.png` |
| Desktop 1440 dark, checks table | `screenshots/before-desktop-dark-1440-checks-table.png` | `screenshots/after-desktop-dark-1440-checks-table.png` |
| Phone 390 light, stacked list cards | `screenshots/before-phone-390-light-derived-list.png` | `screenshots/after-phone-390-light-derived-list.png` |
| Arabic / RTL 1440, Arabic message | `screenshots/before-desktop-ar-rtl-1440-ar-message.png` | `screenshots/after-desktop-ar-rtl-1440-ar-message.png` |
| 200% zoom equivalent 720×450 | `screenshots/before-zoom-200-equivalent-720x450-table.png` | `screenshots/after-zoom-200-equivalent-720x450-table.png` |
| High contrast + forced colors | `screenshots/before-high-contrast-forced-colors-1440-table.png` | `screenshots/after-high-contrast-forced-colors-1440-table.png` |

Interaction evidence (after only): `after-keyboard-toggle-original-list.png`
(focus ring on **Original** after Enter, original nested list shown),
`after-after-reload-remembered-original.png`, `after-keyboard-copy-table-toast-1440.png`,
`after-keyboard-copy-markdown-toast-1440.png`,
`after-streaming-unclosed-fence.png` (partial markdown: incomplete code block),
`after-streaming-complete.png`, `after-layout-phone390.png`,
`after-layout-phone360.png`, `after-layout-zoom200.png`.

## Headline measurements (from `capture-after.json` / `browser-e2e.json`)

| Check | Result |
| --- | --- |
| page overflow (`documentElement.scrollWidth - clientWidth`) | **0** at 1440, 1024, 720 (200% equiv), 390, 360 |
| transcript view overflow (`#v3-view`) | **0** at all five widths |
| rich content escaping viewport (outside scrollable wrappers) | **0** |
| clipped table cells (`scrollWidth/Height > client`) | **0** |
| table display | desktop `table` / fixed layout, ≤680 px `block`, `thead none` |
| min sampled text contrast | light **4.75**, dark **6.23**, high-contrast **13.99** (capture) / **11.27** (E2E) |
| reduced motion | `prefers-reduced-motion: reduce` matches; copy-cell transition **0s** |
| block ids | unique across two identical-content messages; per-message prefix (`msg-…`) |
| toggle | defaults to **Table**; mouse + keyboard (Space/Enter) flips; stored `shall.rich.views.v1`; restored after reload/restart |
| copy table | clipboard TSV === DOM-derived TSV (no button chrome) |
| copy Markdown | clipboard === `output_text` byte-for-byte (EN 2355 chars, AR message too) |
| export .md | download bytes === `output_text`; filename `EN-release-readout.md` |
| long table (12 rows) | default expanded (12 visible); collapse → 8 visible + "Show all rows"; expand → 12 |
| bidi | exact Arabic-first + English-first strings; `dir=rtl/ltr`, `lang=ar`, `<bdi>`, no bidi control chars; code stays LTR+isolate |
| streaming | unclosed fence → `data-incomplete="true"`; closed → normal; 3 messages (no repeated rows), same output container node; unchanged poll → identical innerHTML |
| selection | survives a poll and a streaming update in another message; a selection intersecting the streamed output defers replacement until collapsed, then applies |
| scroll | scrolled-up reader stays at `scrollTop 0` while a chunk arrives; composer draft + focus survive polls |
| replay after restart | same SQLite file restored through a fresh `createApp`: 3 messages, 7 tables, remembered Original view from localStorage, rich CSS |
| diagnostics | 0 page errors, 0 console errors, 0 failed HTTP requests |

## Known gaps (not claimed)

- No real screen-reader pass (VoiceOver/NVDA) and no axe-core run; see the
  workstream doc for the honest accessibility boundary. Chromium 161 only;
  200% zoom is a 720×450 CSS-px viewport equivalent, not every browser's zoom.
- Contrast is a sampled computed-style approximation (canvas colour parsing +
  alpha compositing) on 7–11 text targets — not an exhaustive audit.
- The Progress view exposes criteria/evidence only (no model-output surface to
  re-render). The queue/prompt-list `output_html` payload still uses the
  renderer's default prefix (`promptQueueOperations.js` is outside this slice)
  and is not mounted in the shell DOM.
