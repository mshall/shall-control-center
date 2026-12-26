# W846 — Budget forecast UI: real-route live Chromium evidence

**Status:** BUILT · LIVE-LOCAL REAL-ROUTE EVIDENCED — local-only; not merged.
**Task:** `BUDGET-FORECAST-UI-LIVE-REAL` P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w846-budget-live-real` · **Branch:** `swarm/budget-forecast-ui-live-real` ·
**HEAD:** `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/external
network; temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port +
loopback Chromium only; no full L4; no pins/R01 edits; **no product edits**.

This closes the W844 residual: the W844 live smoke used a Playwright route fulfilment (a
synthetic w842-shaped view built by the real builder) for the OK / Arabic / mobile states; the
real W842 route was exercised only for the empty-project `no_budget` state. At this HEAD the
W842 route (`registerBudgetForecastRoute` → `budgetForecastApi.js`) is wired and the W844 card
calls it. The W846 live suite installs **no Playwright route** for the forecast path and
compares the real JSON response field by field to the DOM.

## What landed (new test/evidence/docs only)

- `apps/local-runtime/test/w846-budget-forecast-ui-live-real-fixture.js` — new synthetic
  fixture. Seeds three projects and **actual stored budgets + measured usage in the ACTIVE
  budget authority** through the runtime's own services:
  - legacy default (`legacy-budget-ledger`): `runtime.v7Runtime.budget.setLimit(...)` plus
    `runtime.v7Runtime.ledger.recordUsage(...)` / `resolveUnknown(...)`; three project budgets
    for the main project (alpha: daily+monthly cost/tokens/timeMs; beta: second node, never
    summed; extra: `Pacific/Kiritimati` reset-zonetimezone -> a real `insufficient_data`
    forecast with `reasons:['no_measured_records']`), an empty project, and one other-project
    budget + usage that must stay excluded.
  - unified (`unified-spending`, `v7UnifiedSpending: true`): `runtime.v7Spending.setBudget(...)`
    (same call as `POST /api/v1/v7/spending/budgets`) then real
    `authority.reserve(...)` + `authority.reconcile(...)` measured usage.
  - The forecast view is **computed by the real route from these stored rows**; the fixture
    never writes or mutates forecast output.
- `apps/local-runtime/test/w846-budget-forecast-ui-live-real-live-e2e.test.js` — new opt-in
  live Chromium suite: **3 tests** (legacy main evidence, unified SpendingAuthority evidence,
  separate server-level 404 negative control). Default is skipped; run with
  `SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1`.
- `reports/evidence/budget-forecast-ui-live-real-r243/` — new evidence (below).
- this document + the evidence `README.md`.
- one additive pointer in `docs/implementation/workstreams/w844-budget-forecast-ui.md` §7
  marking the residual closed (docs only).

No edits to `app.js`, `budgetForecastApi.js`, `v3-client.js`, `v3-style.css`,
`packages/shall-product/*`, pins or R01. No existing test was edited. **No product bug was
found**; no v3-client fix was needed (w847's ownership untouched).

## How the live evidence proves the real backend is used

`withLiveStack()` creates `createApp({ dbPath: temp file SQLite, dataDir: temp dir,
autoStartScheduler: false, authTestIdp: loopback IdP, v7Now: () => fixedNow, ... })` with auth
configured, serves it on a dynamic `127.0.0.1` port, links the bootstrap owner to the loopback
IdP subject and signs in through the real browser sign-in flow. `v7Now` is fixed at
`2026-12-26T12:00:00.000Z` so windows/projections are deterministic.

The suite **never calls `page.route`**. It wraps the `@hono/node-server` `fetch` handler to
observe every request whose pathname is `/api/v1/v7/budget/forecast` at the server boundary
(method, query, session-cookie presence, accept, probe flag, status, cache-control,
content-type, bytes, body sha256, envelope `ok`). Counts are 1:1 between page forecast GETs
and observed server hits.

Main legacy run (`live-smoke.json`, `ok:true`, 2026-12-26T06:31:24Z → 06:31:38Z):

| Measure | Result |
|---|---|
| Page forecast GETs | **5** -> open, Refresh click, Refresh Enter, Arabic reload, empty project |
| UI server hits | **5** (same 5; `pageEqualsServerUi:true`) |
| Direct probes (x-w846-probe) | **4** -> owner 200, non-owner 403, signed-out 401, owner unknown-project 404 |
| Main OK response | **200**, `cache-control: no-store`, `content-type: application/json`, session cookie seen, `?projectId=p_w846_live_budget_main` (only param), `bytes 78648` |
| Main OK digest | sha256 `dfc9adaaa6a3480a64415eef3b39a6e9694e76dc203f6fbc216ebce95ab895eb` (identical for the 4 main UI hits + owner probe) |
| Empty project | sha256 `816fbb1fd15f3b1a7ba385df16a7221b7acca12941fceac7a5744330b7c91c3d`, 6781 bytes, 200 `no_budget` |
| Direct owner probe | 200, same bytes/sha256 -> `assert.deepEqual(probeJson.view, pageView)` **passes** (`deepEqualView:true`) |
| Signed-in window requests | **79**, all **GET** -> 0 mutation requests |
| Error classification | 0 page errors, 0 forecast-route errors, 0 unexpected server/console errors |

`evidence.contract`: `schema shall.budgetForecast.api.v1`; envelope keys `ok, schema, view`;
`authority.kind legacy-budget-ledger`, `unifiedSpendingEnabled false`, currency `USD`,
timezone `UTC`; `availability.status ok`; `forecastCounts {total:10, ok:9,
insufficient_data:1, period_ended:0, empty_period:0}`; `applicableBudgetCount 3`;
`forecasts 10`; `budgets 3`; `unsupported 2` (timeMs, never converted); alerts
`triggeredCount 12` / evaluated `count 50` / `triggered.length 12`.
The real view carries the seeded numbers: alpha dailyMinor limit 150, spent 100, projected
200, TTE 21 600 000 ms, over budget; alpha monthlyMinor spent 3900, projected 4741, remaining
6100; beta monthlyMinor limit 3000, spent 3900, projected 4741, remaining -900, TTE 0;
`source.otherProjectUsageRowsExcluded 1`; other-project label/spend/note absent from the
response. The real `insufficient_data` forecast (Kiritimati daily window) has
`reasons:['no_measured_records']`, `projectedPeriodEndSpend:null`, `confidence:null`,
`timeToExhaustionReason:'no_forecast'`.

## UI-vs-real-view equality (DOM snapshot -> backend view)

`assertSnapshotMatchesView()` compares a DOM snapshot against the parsed real response for the
same project: availability + counts text, availability reasons, authority kind attr/label,
currency, timezone, project/workspace ids, generatedAt, query text + units, slice note, then
every forecast card in view order (label, metric/window/status attributes + labels, covers,
sharedCap, limit, spent, remaining, projected period-end, over/under, time-to-exhaustion,
confidence level/score/samples/heuristic/drivers, period start/end `datetime` with
`dir="ltr"`, timezone, exhaustsBeforePeriodEnd, method, included records, reasons, warnings),
the advisory alert list (counts, id, severity, budget label, forecastMetric, window,
threshold %, advisory wording), the 5 policy thresholds, the unsupported list, source counts +
usageKinds, limitations/notes counts, and asserts no raw store keys (`workforce_settings`,
`v7.runtime.state.v1`, `v7.spending.state.v1`, `stateSchema`), raw usage note, other-project
label or spend appear in the card.

- EN: **10** cards, **12** alerts, 5 thresholds, 2 unsupported compared (`uiViewEquality.en`).
- AR: same 10 cards / 12 alerts / 5 thresholds / 2 unsupported compared (`uiViewEquality.ar`);
  numbers digit-signature identical to EN for every KPI (`numbersEqualEn:true`) and same card
  identities (`cardsEqualEn:true`).
- Real `insufficient_data` card: `projected` = "not projected", over/under = "not projected",
  exhaustion = "not projected — no forecast", confidence = "not reported" (never a fabricated
  0), per-card reasons chip `no_measured_records`, availability shows the reason chip.
- Bounded list: 6 cards in the main grid + one closed `<details>` "Show all 10 forecast items
  (4 more)" holding the other 4 (10 rendered cards total, 80 KPI rows).
- Unsupported: heading "Unsupported limits (2)", both `unit_not_supported` timeMs entries
  shown, never a forecast card.
- No `NaN` / `undefined` in the card text.

## Flow / state checks (main run)

| Check | Result |
|---|---|
| Settings open | exactly 1 forecast GET (`?projectId=…`, GET, same-origin, cookie present, accept application/json) |
| Refresh click | 1 -> 2, **exactly one extra GET**, digest equals first; 1500 ms idle, no more |
| Keyboard focus + Enter | `document.activeElement.id === 'bf-refresh'`; 2 -> 3, **exactly one extra GET**; 1500 ms idle, no more |
| After idle | no polling; 79 signed-in-window requests, methods `["GET"]`, 0 mutations |
| Arabic reload | `htmlDir rtl`, section `lang=ar dir=rtl`, Arabic title/advisory, Refresh «تحديث», period `<time dir="ltr">`, numbers equal EN |
| Mobile 390x844 (AR) | `sectionScroll 0`, `docScroll 0`, left 29 right 361 within 390, Refresh 38px high & visible, KPI grid 2 columns, 10 cards |
| Empty project (same backend) | real 200 `no_budget`, 0 cards, 0 KPIs, reasons `no_budget_for_project`, no `0.00 USD`, one new GET only |
| No-project (owner, Settings URL without projectId) | `data-bf-blocked="no_project"`, 0 forecast GETs added, no view |
| Non-owner UI (signed-in engineer) | owner gate blocks before any GET: 0 forecast page requests, 0 server hits added, `[data-v7-owner-only-blocked="1"]`, no budget forecast section |
| Non-owner direct | 403 `authz/route-not-wired`, `no-store`, no `view`, no spend/metric leak |
| Signed-out direct | 401 `auth/not-signed-in`, `no-store`, no `view` |
| Signed-out UI | sign-in landing, 0 forecast GETs, no budget forecast section |
| Owner unknown project | 404 `budget_forecast/project_not_found`, no `view` |
| Baseline | `GET /api/v1/updates/status` 503 x4 (pre-existing, unrelated) and one navigation-aborted `plugins/adapters/status` (ERR_ABORTED) recorded; 0 page errors, 0 unexpected server/console errors |

Baseline 503s are classified in `errorClassification`; the suite fails on any other server or
console error.

## Unified SpendingAuthority variant (`unified-live-smoke.json`)

Same real route with `v7UnifiedSpending:true`; budget + usage seeded via
`v7Spending.setBudget` and real `authority.reserve/reconcile`.

- `authority.kind unified-spending`, `unifiedSpendingEnabled true`, availability `ok`,
  `forecastCounts {total:4, ok:4}`, 1 applicable budget, 4 forecasts, 0 unsupported.
- `uiServerHits 3` = page forecast GETs 3 (`pageEqualsServerUi:true`): open, Refresh click,
  Arabic reload; digest `95dadfd76664c661fbcb53f1dbaac5beb3482bceeca29b5c556b1a72a6d8e2ee`
  (34936 bytes) identical for all 3.
- UI-vs-view EN/AR equality: 4 cards, 3 alerts, 5 thresholds compared; AR numbers equal EN;
  authority text "Unified spending authority (unified-spending)".
- 0 mutation requests, 0 page errors, 0 forecast/unexpected server errors (2 baseline
  updates/status 503s recorded).

## Negative control (`negative-control-404.json`)

A **separate** temp runtime with a server-level 404 simulation on the forecast route only
(observed fetch wrapper, no Playwright route; everything else real). Signed-in owner opens
Settings and gets:

- `[data-bf-error="1"]` `data-bf-error-status="404"` `data-bf-error-code="w846/negative-control-404"`;
  text "Could not read the budget forecast. The budget forecast is unavailable on this runtime
  (HTTP 404). Other V7 Controls sections are unaffected. HTTP 404 · w846/negative-control-404".
- No `[data-bf="view"]`, 0 cards, 0 KPIs; still inside `[data-v7-section="budget"]`; the
  budget section heading "Budget & hard limits" and the rest of the Settings sections stay
  rendered (10 sibling blocks).
- The main OK assertion **would fail** on this control (`mainOkAssertionWouldFail.wouldPass
  false`: availability null, 0 cards, no view). This is the negative-control proof that the
  main assertions discriminate the OK view from an error.

## Tests run

| Command | Result |
|---|---|
| `SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1` + evidence/screenshot env, `node --test apps/local-runtime/test/w846-budget-forecast-ui-live-real-live-e2e.test.js` | **3 / 3 pass**, 20.96 s (`ok` x3) |
| same file without the env flag | **3 skipped** (opt-in default) |
| `node --test apps/local-runtime/test/w844-budget-forecast-ui.test.js` | **25 / 25 pass** |
| `node --test apps/local-runtime/test/w842-budget-forecast-api.test.js` | **13 / 13 pass** |
| `node --test apps/local-runtime/test/w834-token-accounting-ui.test.js` | **19 / 19 pass** |
| `node --test apps/local-runtime/test/w841-help-review-ui.test.js` | **28 / 28 pass** |
| `node --test apps/local-runtime/test/v7-controls-ui.test.js` | **7 / 7 pass** |
| `node --test apps/local-runtime/test/v10-w761-owner-only-load-gating.test.js` | **2 / 2 pass** |
| combined 5-file related batch (w844, w842, w834, w841, v7-controls-ui) | **92 / 92 pass** |
| `node --check` on both new test files | OK |
| `node scripts/secret-scan.mjs` | see §6 |
| `git diff --check` | clean |

Run command:

```bash
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1 \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-live-real-r243 \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/live-smoke.json \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/negative-control-404.json \
SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_UNIFIED_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/unified-live-smoke.json \
node --test apps/local-runtime/test/w846-budget-forecast-ui-live-real-live-e2e.test.js
```

Local worktree setup (untracked, gitignored): `node_modules` was copied from the main checkout
and two new workspace package symlinks (`@shall/shall-marketplace`,
`@shall/shall-commercial-terms`) were added so the runtime and Playwright resolve. No repo
dependency change.

## Evidence — `reports/evidence/budget-forecast-ui-live-real-r243/`

| File | What it is |
|---|---|
| `live-smoke.json` | main legacy OK evidence: contract, requests/serverHits (5 UI + 4 probes), digests, UI-vs-view equality, checks, auth gates, error classification |
| `unified-live-smoke.json` | unified SpendingAuthority variant evidence |
| `negative-control-404.json` | separate server-level 404 negative control |
| `desktop-1440-budget-forecast-live-real-ok-en.png` | REAL legacy OK view, EN (1440×900) |
| `desktop-1440-budget-forecast-live-real-ok-ar.png` | REAL legacy OK view, Arabic RTL (1440×900) |
| `mobile-390-budget-forecast-live-real-ok-ar.png` | REAL legacy OK view, Arabic RTL, 390×844 |
| `desktop-1440-budget-forecast-live-real-empty-en.png` | REAL `no_budget` empty project on the same backend |
| `desktop-1440-budget-forecast-live-real-no-project-en.png` | owner, no project -> blocked `no_project` |
| `desktop-1440-budget-forecast-live-real-unified-ok-en.png` | REAL unified-spending OK view |
| `desktop-1440-budget-forecast-live-real-negative-404.png` | server-level 404 control: section-local error |
| `README.md` | evidence index + digest table |

EN screenshot sha256 `14ca30ec…`, AR `afb6885a…`, mobile `8e18aea2…`, empty `9db4d212…`,
no-project `c63f0e04…`, unified `0089984c…`, negative `ce197ccc…` (full digests in the JSON
`screenshotDigests` and the README).

## Section stats

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `w846-budget-forecast-ui-live-real-fixture.js` | 209 | 10,935 | `b50ac8694a28de4b68d1f12b60931d5137a79cde7a0bef911ba97e98ab76a0fa` |
| `w846-budget-forecast-ui-live-real-live-e2e.test.js` | 1,619 | 102,615 | `ff9d267da4dec93101acb052ceb43b2de5df1f2f7db3bccff6c892f8ad423340` |

## Limits / residual

- Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical
  device or screen-reader pass claimed.
- Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port +
  synthetic projects and synthetic stored budgets/usage. No production data, provider API,
  invoice, DSH log, external network, credential or spend.
- Clock fixed via `v7Now` at 2026-12-26T12:00:00Z for deterministic windows; `generatedAt`
  equals that instant in both page response and direct probe (deep-equal).
- The live OK view uses the default legacy-budget-ledger authority; unified-spending is the
  separate variant in the same suite. Other authorities (no active authority / corrupted
  state) are not part of this evidence.
- `limitations`/`notes` contract text stays English in AR (inherited W844/W842).
- One navigation-aborted `plugins/adapters/status` request (`ERR_ABORTED`) is recorded in
  `requestFailures`; it is a browser navigation abort, not an error response.
- No full L4; no push/PR/fetch/gh; no pin/R01 edits; no product code edits.
- The W844 live smoke (`w844-budget-forecast-ui-live-e2e.test.js`, synthetic OK) is unchanged
  and remains as historical fixture-tested evidence; W846 supersedes its OK/RTL/mobile proof.
