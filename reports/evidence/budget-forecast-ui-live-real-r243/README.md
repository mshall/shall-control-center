# W846 — budget forecast UI live real-route evidence (round 243)

Branch `swarm/budget-forecast-ui-live-real` at HEAD `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5`.
Collected 2026-12-26 (Asia/Dubai). Local-only; temp file SQLite + temp dataDir + loopback test
IdP + loopback Chromium. No production data, credentials, provider call or external network.

**What this is:** the W844 "Budget forecast" card inside Settings → V7 Controls → "Budget &
hard limits" rendered against the **real W842 route** (`GET /api/v1/v7/budget/forecast`) in a
real `createApp` runtime, with stored budgets + measured usage in the active budget authority.
**No Playwright route was installed for the forecast path.** Page forecast GETs are observed at
the server fetch boundary and equal the page requests (1:1), and a direct owner probe is
deep-equal to the page response view.

## Files

| File | Contents |
|---|---|
| `live-smoke.json` | Main legacy-budget-ledger evidence: contract, requests/serverHits (5 UI GETs + 4 probes), response digests, UI-vs-view equality, flow/state checks, auth gates, error classification |
| `unified-live-smoke.json` | Unified SpendingAuthority variant (`v7UnifiedSpending:true`) |
| `negative-control-404.json` | Separate runtime with a server-level 404 on the forecast route only -> section-local error; main OK assertion would fail |
| `desktop-1440-budget-forecast-live-real-ok-en.png` | REAL legacy OK view, EN, 1440×900 |
| `desktop-1440-budget-forecast-live-real-ok-ar.png` | REAL legacy OK view, Arabic RTL, 1440×900 |
| `mobile-390-budget-forecast-live-real-ok-ar.png` | REAL legacy OK view, Arabic RTL, 390×844 |
| `desktop-1440-budget-forecast-live-real-empty-en.png` | REAL `no_budget` empty project on the same backend |
| `desktop-1440-budget-forecast-live-real-no-project-en.png` | owner, Settings URL without projectId -> blocked `no_project`, no GET |
| `desktop-1440-budget-forecast-live-real-unified-ok-en.png` | REAL unified-spending OK view |
| `desktop-1440-budget-forecast-live-real-negative-404.png` | server-level 404 control: section-local error |

## Main numbers (from `live-smoke.json`)

- `ok: true`; branch/head above; started 2026-12-26T06:31:24Z, finished 06:31:38Z.
- Route `GET /api/v1/v7/budget/forecast?projectId=p_w846_live_budget_main` only param
  `projectId`; every UI hit: **200**, `cache-control: no-store`, `content-type:
  application/json`, owner session cookie present, envelope `ok:true`, schema
  `shall.budgetForecast.api.v1`.
- **UI forecast GETs 5 = server hits 5** (`pageEqualsServerUi: true`): Settings open,
  Refresh click, Refresh keyboard Enter, Arabic reload, empty project. Probes: 4
  (owner 200, non-owner 403, signed-out 401, owner unknown-project 404).
- Main OK response: **78,648 bytes**, sha256
  `dfc9adaaa6a3480a64415eef3b39a6e9694e76dc203f6fbc216ebce95ab895eb`; identical for the 4
  main-project UI hits and the direct owner probe (deep-equal view, same digest).
- Empty project response: 6,781 bytes, sha256
  `816fbb1fd15f3b1a7ba385df16a7221b7acca12941fceac7a5744330b7c91c3d` -> `200 no_budget`,
  0 forecasts, 0 cards, 0 KPIs, reasons `no_budget_for_project`.
- Unified variant: 34,936 bytes, sha256
  `95dadfd76664c661fbcb53f1dbaac5beb3482bceeca29b5c556b1a72a6d8e2ee`; authority
  `unified-spending`; 4 forecasts, 1 budget, 3 UI GETs = 3 server hits.
- Negative control: 404 `w846/negative-control-404`, sha256
  `1b2105b613409752a036faddccd376c7b275d3e0fa94fb15b652d4eb4383b152`.

### Contract highlights (legacy main)

- authority: `legacy-budget-ledger`, unifiedSpendingEnabled false, currency USD, timezone UTC.
- availability: `ok`; `forecastCounts {total:10, ok:9, insufficient_data:1, period_ended:0,
  empty_period:0}`; `applicableBudgetCount 3`; `reasons:['no_measured_records']`.
- 10 forecasts (3 stored budget nodes, never summed), 3 budgets, 2 unsupported (timeMs),
  alerts `triggeredCount 12` / `count 50` / triggered list 12, 5 fixed thresholds,
  source `otherProjectUsageRowsExcluded 1`.
- Seeded numbers visible in the real view: alpha dailyMinor limit 150 / spent 100 / projected
  200 / TTE 21 600 000 ms; alpha monthlyMinor spent 3900 / projected 4741 / remaining 6100;
  beta monthlyMinor limit 3000 / spent 3900 / projected 4741 / remaining -900 / TTE 0.
- Real `insufficient_data` forecast (Kiritimati daily window): reasons `['no_measured_records']`,
  projectedPeriodEndSpend null, confidence null, exhaustion reason `no_forecast`.

### UI-vs-view equality

`uiViewEquality.en` and `.ar`: 10 cards, 12 alert items, 5 thresholds, 2 unsupported compared;
AR numbers digit-signature identical to EN; same card identities. 6 cards in the main grid,
one closed `<details>` "Show all 10 forecast items (4 more)" with the remaining 4; 80 KPI rows.
No raw store keys (`workforce_settings`, `v7.runtime.state.v1`, `v7.spending.state.v1`,
`stateSchema`), no other-project label/spend, no raw usage note in the card.

### Flow

- Refresh click: 1 -> 2, exactly one extra GET; Enter (focus on `bf-refresh`): 2 -> 3, exactly
  one extra GET; 1500 ms idle after each, no more. Total 3 UI GETs for main project before the
  AR reload (4) and empty project (5).
- 79 signed-in-window requests, all GET, **0 mutation requests**; no polling after 1200 ms idle.
- AR: `htmlDir=rtl`, section `lang=ar dir=rtl`, Arabic title/advisory, Refresh «تحديث»,
  period `<time dir="ltr">`.
- Mobile 390×844 (AR): sectionScroll 0, docScroll 0, left 29 / right 361, Refresh 38px high
  and visible, KPI grid 2 columns, 10 cards.
- Gates: non-owner UI blocked by the existing V7 owner gate (`[data-v7-owner-only-blocked]`,
  0 forecast page GETs, 0 server hits added, no budget forecast section); non-owner direct
  403 `authz/route-not-wired`; signed-out direct 401 `auth/not-signed-in`; signed-out UI is
  the sign-in landing with 0 forecast GETs; no-project owner gets `data-bf-blocked="no_project"`
  with 0 GETs added.
- Errors: 0 page errors, 0 forecast-route errors, 0 unexpected server/console errors.
  Baseline: `GET /api/v1/updates/status` 503 x4 + one navigation-aborted
  `plugins/adapters/status` (`ERR_ABORTED`) recorded separately.

## Screenshot digests (sha256)

| Screenshot | sha256 |
|---|---|
| `desktop-1440-budget-forecast-live-real-ok-en.png` | `14ca30ec9bb885a2c0c064290cedf29fec2640a891f1bfcf594515679f84dfd6` |
| `desktop-1440-budget-forecast-live-real-ok-ar.png` | `afb6885a0a7081b4cdde3eff8b30918a54781bd3c35306f30b424063f50b8d8a` |
| `mobile-390-budget-forecast-live-real-ok-ar.png` | `8e18aea2bff3aad8902538a53c2b8fe691ec292e74041fe87ff62d8e66a07073` |
| `desktop-1440-budget-forecast-live-real-empty-en.png` | `9db4d212de743b7022bbb3a15dbb04249824f67cf2b59967d21a493ee282c1e9` |
| `desktop-1440-budget-forecast-live-real-no-project-en.png` | `c63f0e04ad371a76cd1cc90104a295a7421a5ac14a31c60079c30a0f1925655e` |
| `desktop-1440-budget-forecast-live-real-unified-ok-en.png` | `0089984c94416c706555dc235d495f58046510bdd8f973d7ebddcd0ef3db6b09` |
| `desktop-1440-budget-forecast-live-real-negative-404.png` | `ce197ccc0d47332ad825da88c9f561ae7b4b16b0d58a97d366120f08698295f0` |

## Regenerate

```bash
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1 \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-live-real-r243 \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/live-smoke.json \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/negative-control-404.json \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_UNIFIED_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/unified-live-smoke.json \
node --test apps/local-runtime/test/w846-budget-forecast-ui-live-real-live-e2e.test.js
```

Default (no env flag) skips all 3 tests. Full narrative:
`docs/implementation/workstreams/w846-budget-forecast-ui-live-real.md`.
