# W865 — usageCoverage transparency UI (W863 residual)

> **Status:** COMPLETE (local UI wiring) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w865-usage-coverage-ui` · **Branch:** `swarm/wire-outcome-usage-coverage-ui`
> **Worktree:** `.worktrees/worker-865-usage-coverage-ui` · **Base HEAD:** `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (verified)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/outcome-usage-coverage-ui-r248/`](../../../reports/evidence/outcome-usage-coverage-ui-r248/README.md)
> **Labels:** BUILT · FIXTURE_TESTED (pure renderer + shared VM harness) · SYNTHETIC_LIVE_SMOKE (Chromium, in-memory SQLite, loopback) · LOCAL_ONLY

## 1. Answer first

**The existing Outcome Economics view now renders the w863 `usageCoverage`
contract.** When the already-loaded `/api/v1/outcome-economics/analytics` or
`/usage` response is partial (`partial:true`, `invalidRows>0`, `truncated:true`,
or analytics `dataLimitations.invalidUsageRows` / `usageRowsTruncated`), one
visible, text-labelled notice appears at the top of the Outcome Economics
view. It shows the server's coverage counts/flags, explains that invalid rows
are excluded and remain stored (not repaired, deleted or guessed), bounds and
escapes server warnings, and leaves all existing figures and layout intact.

Clean (`partial:false`, `invalidRows:0`, `truncated:false`), missing or
malformed-without-signal coverage renders **no notice** and leaves the legacy
view unchanged. No new fetch, polling timer, mutation, endpoint, token value,
attribution or secret is introduced. Arabic/RTL labels and 390 px mobile were
verified; numeric/code tokens and English server warnings are LTR-isolated.

## 2. Contract consumed (from W863, unchanged)

`usageCoverage` on `/analytics` and `/usage` (also `/joins`, not read by this UI):

| Field | Use in the notice |
|---|---|
| `table` | not displayed (static `resource_usage` context is in the copy) |
| `totalRows`, `usableRows`, `invalidRows`, `includedRows`, `maxRows` | shown unchanged as integer cards; a non-integer / negative / non-number / missing field is "not reported", never coerced or summed |
| `truncated`, `partial` | shown as LTR `true` / `false` code flags (unknown when malformed) |
| `warnings` | up to 4 unique strings, each escaped and char-clipped at 600; remainder count shown |
| `note` | not dumped into the notice (the static field contract already lives in the API) |

`analytics.dataLimitations.invalidUsageRows` / `usageRowsTruncated` are a
second trigger when `usageCoverage` is missing or malformed. The existing
`dataLimitations.note` partial sentences are deduplicated (see §3.2).

## 3. Implementation

### 3.1 Pure renderer block — `apps/local-runtime/src/v3-client.js`

Marked `// W865-USAGE-COVERAGE-UI-BEGIN` … `// W865-USAGE-COVERAGE-UI-END`
(immediately above `loadOutcomes`, after the W834 token-accounting block). It
references only `esc` and standard JS built-ins, so tests slice and execute
the real block in a VM.

- `outcomeUsageCoverageModel(analytics, usage)` — returns `null` for clean /
  missing / malformed-without-signal data. Otherwise selects the coverage
  object that triggered the notice (analytics first, then usage), reads only
  server fields, merges warnings (dedupe + slice(0, 4) + 600-char clip) and
  notes dataLimitations-only signals (`limitationsInvalidExtra`,
  `limitationsTruncatedExtra`). If only `dataLimitations` flags fired and no
  coverage warnings exist, the server's `usageCoverage.*` sentences from
  `dataLimitations.note` become the warning list (not lost, still escaped and
  bounded).
- `outcomeUsageCoverageHtml(analytics, usage, { locale })` — pure string
  renderer. Returns `''` unless partial. Emits:
  - `<div class="card oe-uc" id="oe-usage-coverage" data-oe-usage-coverage="partial" role="status" aria-live="polite" aria-labelledby=…>`;
  - text badge `Warning · partial data` / `تحذير · بيانات جزئية` plus `<h3>Usage coverage is partial</h3>` (not colour-only);
  - a `<dl class="oe-uc-stats">` with `data-oe-uc-field` for `totalRows`,
    `usableRows`, `invalidRows`, `includedRows`, `maxRows`, `partial`,
    `truncated`; counts as `dir="ltr"` `<span class="oe-uc-num" data-oe-uc-value="…">`
    (`number.toLocaleString('en-US')`), flags as `dir="ltr"` `<code data-oe-uc-flag>`;
  - the exclusion / stored-legacy / not-guessed note, the truncation note
    (only when signalled), and dataLimitations-only extra notes;
  - bounded server warnings `<ul class="oe-uc-warning-list" dir="ltr">` with
    `<li data-oe-uc-warning="1">escaped text</li>`, a warning count, and
    `… and N more server warning(s) not shown.`
- `outcomeLimitationsNoteText(analytics, usage)` — when the notice is shown,
  drops only the duplicate partial sentences from `dataLimitations.note`
  (sentences containing `usageCoverage.invalidRows` / `usageCoverage.truncated`
  or equal to a shown warning). The baseline note is kept; clean data returns
  the original string verbatim.
- `OE_UC_AR` + `oeUcText` — Arabic labels for the whole notice; warnings stay
  English server strings in `dir="ltr"` under the Arabic `تحذيرات الخادم`
  heading. `OE_UC_WARNING_LIMIT=4`, `OE_UC_WARNING_MAX_CHARS=600`.

### 3.2 Wiring — `loadOutcomes()`

```js
const coverageNoticeHtml = outcomeUsageCoverageHtml(a, uData, { locale: currentLocale() });
const limitationsNote = outcomeLimitationsNoteText(a, uData);
…
${coverageNoticeHtml}
<div class="setting-grid" …>…KPIs…</div>
…
<div class="muted small" data-oe-limitations-note="1">${esc(limitationsNote)}</div>
```

The call sits after the existing `Promise.all([...analytics, outcomes, usage])`
— no new fetch or timer. `uData` is the `/usage` body already loaded by the
same view, so a partial `/usage` coverage triggers the notice even if the
analytics coverage is absent or clean. All dynamic strings pass through
`esc()`.

### 3.3 CSS — `apps/local-runtime/src/v3-style.css`

Appended W865 block: `.oe-uc` surface (theme `color-mix` vars only),
responsive `.oe-uc-stats` grid (`auto-fit minmax(128px,1fr)` → 2 columns at
≤620 → 1 column at ≤380), wrapping `overflow-wrap:anywhere`, logical
`padding-inline-start`, `unicode-bidi:isolate` for numeric/code tokens, and
no fixed colours. No existing rule changed.

## 4. Tests

| Command (abridged) | Result | Evidence |
|---|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/w865-usage-coverage-ui.test.js` | **17 tests, 17 pass, 0 fail** | `w865-pure-flow-tests.txt` |
| `SHALL_W865_USAGE_COVERAGE_UI_E2E=1 … node --test … w865-usage-coverage-ui-live-e2e.test.js` | **1 test, 1 pass, 0 fail**, 5 screenshots, 0 page/console/HTTP errors | `w865-live-e2e.txt`, `live-smoke.json`, PNGs |
| 13 related Outcome/Token/Budget API+UI/service files (`v5-swarm-wiring-ui`, `w834-token-accounting-ui`, `w844-budget-forecast-ui`, `w863-outcome-reader-resilience`, `v5-outcome-economics-api`, `v5-swarm-wiring-api`, `w833-token-accounting-api`, `w842-budget-forecast-api`, `w857-new-surfaces-adversarial-audit`, `w860-budget-token-audit-fixes`, `outcomeEconomics`, `tokenAccounting`, `budgetForecast`) | **205 tests, 205 pass, 0 fail** | `related-tests.txt` |
| 7 pin/validation files (probe, no pin edits) | 63 tests, 54 pass, **6 expected stale-pin failures**, 3 skipped | `w678-pin-probe.txt` |
| `node --check` on v3-client + both new test files | OK | `node-check.txt` |
| `node scripts/secret-scan.mjs` | passed — 4091 tracked text files, 0 findings | `secret-scan.txt` |
| `git diff --check` | clean | `diff-check.txt` |

### 4.1 New W865 tests (17)

Pure renderer (`esc` stub, real W865 block sliced from v3-client.js):

- partial invalidRows coverage: visible notice, all counts/flags, exclusion +
  stored-legacy note, one deduplicated warning from identical analytics +
  usage warnings, no token value/attribution, no `dataLimitations.note` dump;
- `invalidRows>0` alone triggers with `partial:false` reported faithfully;
- truncated-only: included/usable/maxRows, truncated note, no invalid note;
- zero vs missing: 0 displays as 0, missing/malformed → "not reported", no
  derived totals; malformed counts never render NaN / `[object Object]`;
- analytics `dataLimitations` fallback with no/malformed usageCoverage;
- hostile warnings: escaped tags, 4-item bound, 600-char clip, dedupe,
  remainder count; hostile non-warning fields cannot inject HTML;
- Arabic RTL labels with LTR numbers/code/flags and LTR warnings; English
  locale stays LTR;
- clean / missing / malformed-without-signal → no notice, note unchanged;
- `outcomeLimitationsNoteText` removes only duplicate partial sentences and
  keeps the baseline; clean returns verbatim.

Shared VM harness + mocked fetch (`_v3-client-harness.js`, real client source):

- partial analytics + usage coverage shows the notice, exact counts, and all
  existing KPI/cost/token/outcome values are unchanged; the alert offers no
  token/attribution; `dataLimitations.note` partial sentence appears once;
  responses are not mutated; exactly one GET each to analytics/outcomes/usage,
  no further request after 120 ticks, no non-GET outcome-economics call;
- clean, missing and zero-valued coverage → no notice, legacy layout intact;
- partial `/usage` coverage alone (analytics coverage absent) → notice with
  `/usage` counts;
- analytics `dataLimitations` flags without coverage → notice + fallback
  notes (counts stay "not reported", never invented), duplicate sentences
  removed;
- hostile warnings / hostile `dataLimitations.note` escaped in the real view,
  list bounded;
- Arabic locale flow renders `lang="ar" dir="rtl"` notice with Arabic labels
  and `dir="ltr"` numbers.

### 4.2 Live Chromium smoke (opt-in, synthetic)

`w865-usage-coverage-ui-live-e2e.test.js` boots a fresh in-memory runtime on a
dynamic `127.0.0.1` port and drives real `/v3?view=outcomes` pages for three
synthetic projects (4 direct-SQL poisoned legacy rows + 2 valid usage + 1
outcome; clean 1 row; truncated 1001 rows). It asserts API↔DOM count equality,
no raw 2^53 / poisoned attribution / evidence in the page, no valid token
values inside the notice, `role=status`, one warning occurrence, one GET per
endpoint (no polling in 900 ms), Arabic RTL + LTR numbers, 390 px zero
document/notice scroll, clean no-notice, truncated stats, and zero page /
console / HTTP errors. See `live-smoke.json` and the 5 labelled PNGs in the
evidence directory.

**Limits:** synthetic in-memory SQLite only — not a real ledger, provider
invoice or full L4 run; no external network, credentials, production data or
spend; not pushed/PR'd/merged.

## 5. Expected pin failures (w678 refresh — not edited here)

Running the 7 pin/validation files touched by v3-client stats produced **6
expected stale-pin failures in 5 files** (all v3-client sha256/bytes; one also
the H08 inventory line pin): `v10-h08-help-ui-inventory-validation.test.js`
(SW-527 validation evidence), `v10-help-new-ui-triggers.test.js` (SW-527 pins),
`v10-help-pwr-v145-independent.test.js` (AUDIT-01 bytes; AUDIT-09 H08 digest),
`v10-qa01-faultlab-wiring-independent-audit.test.js` (W653 static contract),
`v10-qa01-permission-rehearsal-wiring-independent-audit.test.js`
(W650/W652/W678VanthorWave2 current pin). No pin, R01 or manifest edit was
made. Detailed text in `w678-pin-probe.txt`.

## 6. Files

| File | What |
|---|---|
| `apps/local-runtime/src/v3-client.js` | W865 pure renderer block + `loadOutcomes` wiring + note dedupe (only product JS edit) |
| `apps/local-runtime/src/v3-style.css` | W865 notice CSS appended (+28 lines) |
| `apps/local-runtime/test/w865-usage-coverage-ui.test.js` | new: 17 pure-renderer + VM-harness tests |
| `apps/local-runtime/test/w865-usage-coverage-ui-live-e2e.test.js` | new: opt-in Chromium smoke against real temp runtime |
| `docs/implementation/workstreams/w865-usage-coverage-ui.md` | this report |
| `reports/evidence/outcome-usage-coverage-ui-r248/*` | README, live-smoke.json, 5 screenshots, test/evidence text, summary.json, stats |

No `app.js`, backend/service, token-accounting, budget-forecast, UI-pin, R01
or other wave doc/test was edited.

## 7. Stats / hashes for the w678 pin refresh

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `apps/local-runtime/src/v3-client.js` | **39,782** | **3,276,905** | `197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310` |
| `apps/local-runtime/src/v3-style.css` | **2,799** | **228,853** | `106d491127962fa1e7d559eab5a6ea2968b9a9e117a9ba9816eac936f612db0d` |

Before this wave (HEAD `974ae35d`): v3-client **39,602 lines / 3,264,255 B /
`b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe`**; v3-style
**2,771 lines / 226,928 B /
`0bfebe5eda38fdf20218fb20cb90ceeed17526cd8768f18d7a1720895211c2f2`**.
`git diff --numstat`: v3-client.js +181/−1 (net +180), v3-style.css +28/−0.
**No pins / R01 edits** — w678 must refresh `v3ClientSha256` / bytes / lines
literals and the H08 inventory line pin.

## 8. Residual limits

- The notice is a pure read of already-loaded payloads. It does not re-fetch,
  repair or delete legacy rows; excluded rows remain stored and are only
  counted/reported. It makes no claim about why a row is invalid beyond the
  server's fixed warning text.
- Malformed `usageCoverage` without a true partial signal is treated as clean
  (no warning); malformed counts inside a signalled coverage show "not
  reported" instead of a guessed number.
- Server warnings are English fixed strings; in the Arabic notice they are
  isolated in an explicit `dir="ltr"` list (labels/status are Arabic).
- The surrounding legacy Outcome Economics page retains its pre-existing
  mixed English copy (outside this block); this wave did not localise it.
- This is a bounded synthetic Chromium smoke and local VM/pure test evidence,
  not a full L4 run and not merged/pushed.
