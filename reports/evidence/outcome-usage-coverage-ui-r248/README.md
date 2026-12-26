# W865 — usageCoverage UI evidence (round 248)

> **Status:** COMPLETE (local) · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w865-usage-coverage-ui` · **Branch:** `swarm/wire-outcome-usage-coverage-ui`
> **Worktree:** `.worktrees/worker-865-usage-coverage-ui` · **Base HEAD:** `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (verified)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Labels:** BUILT · FIXTURE_TESTED (pure renderer + shared VM harness) · SYNTHETIC_LIVE_SMOKE (Chromium, loopback, in-memory SQLite) · LOCAL_ONLY
> **Scope:** only `apps/local-runtime/src/v3-client.js` + `apps/local-runtime/src/v3-style.css` edited in the product; new tests / this evidence / one new doc otherwise.
> No push / PR / fetch / `gh`, no Kiorly, no full L4, no credentials, no external network, no spend, no pins/R01 edits.

## Result

The existing Outcome Economics view now reads the w863 `usageCoverage` on the
already-loaded `/analytics` and `/usage` responses and renders one visible,
text-labelled notice when coverage is partial:

- triggers: `partial: true`, `invalidRows > 0`, `truncated: true` on either
  `usageCoverage`, or `analytics.dataLimitations.invalidUsageRows > 0` /
  `usageRowsTruncated: true`;
- shows the server's `totalRows`, `usableRows`, `invalidRows`,
  `includedRows`, `maxRows`, `partial`, `truncated` unchanged (integer
  formatted, unknown/malformed → "not reported", never summed/estimated);
- states that invalid rows are excluded and not counted, that stored legacy
  invalid rows remain stored and are not repaired/deleted/guessed, and that
  missing rows were not estimated;
- shows at most 4 deduplicated server warnings (each char-clipped at 600 and
  escaped via `esc()`), with a remainder count;
- removes only the duplicate server partial sentences from
  `dataLimitations.note` while the notice is shown (baseline note kept);
- renders Arabic/RTL labels with `dir="ltr"` counts/code and LTR server
  warnings, and uses logical CSS properties; mobile 390 has no overflow;
- clean (`partial:false` / `invalidRows:0` / `truncated:false`), missing or
  malformed coverage with no signal renders nothing and leaves the legacy
  layout unchanged;
- no new fetch, timer or mutation: the notice is derived synchronously from
  the three Outcome Economics responses the view already loads (plus the
  existing owner token-accounting section load).

## Evidence files

| File | What |
|---|---|
| `w865-pure-flow-tests.txt` | **17 tests, 17 pass, 0 fail** — pure renderer block + shared VM harness flows |
| `w865-live-e2e.txt` | **1 test, 1 pass, 0 fail** — opt-in live Chromium smoke (5.4 s) |
| `live-smoke.json` | machine-readable live run: seeded counts, API coverage values, DOM checks, request list, errors |
| `desktop-1440-outcome-usage-coverage-partial-en.png` | **SYNTHETIC** partial project (4 poisoned legacy rows), EN 1440×900 |
| `desktop-1440-outcome-usage-coverage-partial-ar.png` | **SYNTHETIC** partial project, Arabic RTL 1440×900 (numbers LTR, warnings LTR) |
| `mobile-390-outcome-usage-coverage-partial-ar.png` | **SYNTHETIC** partial project, Arabic RTL, 390×844, no horizontal overflow |
| `desktop-1440-outcome-usage-coverage-clean-en.png` | **SYNTHETIC** clean project — no notice, legacy layout |
| `desktop-1440-outcome-usage-coverage-truncated-en.png` | **SYNTHETIC** 1001-valid-row project — truncated=true, included 1000, maxRows 1000 |
| `related-tests.txt` | **205 tests, 205 pass, 0 fail** — Outcome / Token / Budget API+UI + service tests |
| `w678-pin-probe.txt` | 7 pin/validation files: 63 tests, 54 pass, **6 expected stale-pin failures**, 3 skipped |
| `stats-hashes.txt` | line/byte/sha256 before and after for the w678 pin refresh |
| `node-check.txt` | `node --check` OK on v3-client.js and both new test files |
| `secret-scan.txt` | secret scan passed: 4091 tracked text files, 0 findings |
| `diff-check.txt` | `git diff --check` clean (empty) |
| `summary.json` | machine-readable result summary |

## Live smoke (what was actually driven)

`w865-usage-coverage-ui-live-e2e.test.js` (opt-in env
`SHALL_W865_USAGE_COVERAGE_UI_E2E=1`) starts a fresh in-memory runtime with a
temp data dir on a dynamic `127.0.0.1` port, seeds synthetic rows in three
projects and drives Chromium through the real Outcome Economics URL:

| Project | Seeded | API `usageCoverage` | DOM result |
|---|---|---|---|
| partial | 2 valid usage, 1 verified outcome, 4 direct-SQL legacy invalid rows (2^53, text, fractional, overflowing amount) | total 6 · usable 2 · invalid 4 · included 2 · max 1000 · partial true · truncated false | notice, 1 warning, 1 `could not be normalized` occurrence (duplicate note sentence removed), poison values/attribution absent |
| clean | 1 valid usage, 0 invalid | partial false, invalid 0, truncated false | **no** notice; Cost classes + Token accounting baseline untouched |
| truncated | 1001 valid usage rows | usable 1001 · included 1000 · max 1000 · truncated true · partial true | notice, truncated note, invalid note absent, numbers 1,001 / 1,000 / 1,000 |

Live assertions recorded in `live-smoke.json`: notice inside `#v3-view`, role
`status` + `aria-live=polite`, text badge, count values == API values, no raw
2^53, no `w865-poison-*` attribution/evidence anywhere in the page, no valid
token values inside the notice, legacy KPI/cost-class/token/outcome sections
still present, one analytics/outcomes/usage GET each and one token-accounting
GET, no further outcome-economics request after 900 ms (no polling), Arabic
`html dir=rtl` + notice `lang=ar dir=rtl`, LTR numbers, 390 px `docScroll=0`
and `noticeScroll=0`, 1440 px no overflow; 0 page errors, 0 console errors,
0 HTTP >= 400 responses.

This is a synthetic in-memory bounded UI smoke, **not** a full L4 run and not a
real ledger. No production/provider data, no credentials, no external network.

## Commands

```bash
# opt-in live Chromium smoke (writes this evidence directory again)
SHALL_W865_USAGE_COVERAGE_UI_E2E=1 \
SHALL_W865_USAGE_COVERAGE_UI_E2E_SCREENSHOT_DIR=reports/evidence/outcome-usage-coverage-ui-r248 \
SHALL_W865_USAGE_COVERAGE_UI_E2E_EVIDENCE=reports/evidence/outcome-usage-coverage-ui-r248/live-smoke.json \
node --test --test-reporter=spec apps/local-runtime/test/w865-usage-coverage-ui-live-e2e.test.js

# pure renderer + shared VM harness flow tests
node --test --test-reporter=spec apps/local-runtime/test/w865-usage-coverage-ui.test.js

# related suite (205 tests)
node --test --test-reporter=spec \
  apps/local-runtime/test/{v5-swarm-wiring-ui,w834-token-accounting-ui,w844-budget-forecast-ui,w863-outcome-reader-resilience,v5-outcome-economics-api,v5-swarm-wiring-api,w833-token-accounting-api,w842-budget-forecast-api,w857-new-surfaces-adversarial-audit,w860-budget-token-audit-fixes}.test.js \
  packages/shall-product/test/{outcomeEconomics,tokenAccounting,budgetForecast}.test.js

node --check apps/local-runtime/src/v3-client.js
node scripts/secret-scan.mjs
git diff --check
```

## Expected stale pins (w678 refresh, not edited here)

6 failures in 5 of the 7 pin/validation files probed are stale `v3-client.js`
sha256 / bytes pins (one also the H08 inventory line pin): see
`w678-pin-probe.txt` and `stats-hashes.txt`. No pin, R01 or manifest file was
edited. New values for the pin refresh:

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `apps/local-runtime/src/v3-client.js` | 39782 | 3276905 | `197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310` |
| `apps/local-runtime/src/v3-style.css` | 2799 | 228853 | `106d491127962fa1e7d559eab5a6ea2968b9a9e117a9ba9816eac936f612db0d` |

Before this wave (HEAD `974ae35d`): v3-client **39602 lines / 3264255 B /
`b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe`**;
v3-style **2771 lines / 226928 B /
`0bfebe5eda38fdf20218fb20cb90ceeed17526cd8768f18d7a1720895211c2f2`**.

## Limits / residual

- Synthetic fixtures only; no real ledger, provider invoice, secret or
  external network was read. Not a full L4 run; not merged/pushed.
- The notice is bilingual (EN/AR) and RTL-safe; the surrounding legacy Outcome
  Economics page keeps its existing mixed EN copy outside this block.
- Server warnings are English fixed strings; in the RTL notice they are
  isolated in an explicit `dir="ltr"` list so bidi does not reorder them.
- A malformed `usageCoverage` with no `partial:true` / `invalidRows>0` /
  `truncated:true` signal is treated as clean (no warning); malformed counts
  inside a signalled coverage are shown as "not reported", never guessed.
- If only `analytics.dataLimitations` signals fire, the server's
  `usageCoverage.*` partial sentences are surfaced as the warning list and
  counts from a missing coverage object stay "not reported".
- No `app.js` / backend / token-accounting / budget-forecast file was edited;
  no new endpoint or fetch was added.
