# W844 — WIRE-BUDGET-FORECAST-UI (IMM-08 budget forecast card, P1)

> **Status:** FIXTURE_TESTED · **Tree:** `tree-5b69afa374319480` · **Task:** `WIRE-BUDGET-FORECAST-UI` P1 (IMM-08)
> **Worktree / branch:** `.worktrees/worker-844-budget-forecast-ui` · `swarm/wire-budget-forecast-ui`
> **Base HEAD:** `9759b620be73af43089201d6e45ac8f40134a6b0` (includes W842 budget forecast API)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Scope:** LOCAL-ONLY. No push/PR/fetch/gh, no Kiorly, zero spend/credentials/external network,
> no full L4, no pins/R01 edits. Owned files this wave: `apps/local-runtime/src/v3-client.js` +
> `apps/local-runtime/src/v3-style.css` only. New tests/docs/evidence only otherwise. **No
> `app.js`/backend edits.**
> **Evidence labels:** BUILT · FIXTURE_TESTED (synthetic in-memory snapshots + loopback Chromium,
> see §5); LIVE real-backend `no_budget` only.

## 1. Placement and interaction

A read-only **Budget forecast** card (`#v3-budget-forecast`, `data-bf="section"`) is mounted **inside
the existing V7 Controls → “Budget & hard limits” section** (inside
`v7SectionShell('budget', …)`, after the ledger content). No new dashboard, no new settings
section, no new settings nav entry, no new `data-settings-section`, no change to
`SETTINGS_SEARCH_SECTIONS` / `SETTINGS_NAV_IDS` / `SETTINGS_PANEL_IDS` (15 / 20 / 3) or to the
settings search keyword index.

| Piece | Behaviour |
|---|---|
| Route | Same-origin `GET /api/v1/v7/budget/forecast?projectId=<state.projectId>` — strict projectId only; server defaults for window/method apply (`all` + `elapsed_average`). Success validated as `{ ok:true, schema:'shall.budgetForecast.api.v1', view }` with a valid availability status. |
| Request options | `method: 'GET'`, `cache: 'no-store'`, `credentials: 'same-origin'`, `accept: 'application/json'`. One fetch call site (`api(BUDGET_FORECAST_PATH …)`), no raw fetch/XHR/sendBeacon, no mutation literal (`POST`/`PUT`/`PATCH`/`DELETE`) in the block. |
| When it fetches | One GET on the **Settings view open** (`loadCurrentView` settings branch, after `loadSettingsV7`), and one more ONLY on the explicit **Refresh** button (`data-bf-refresh` → `refreshBudgetForecast()`) via the delegated `handleViewClick`. While a request is in flight the loader returns false (no duplicate). No timer/polling: the block contains no `setTimeout`/`setInterval`, and an idle window after Refresh sends nothing. V7 Controls' existing 15 s poll does **not** re-fetch the forecast (repaint reads state only). Settings re-render/search does not re-fetch. |
| Access gate | `budgetForecastAccess()` mirrors the adjacent Outcome Economics token card + V7 Controls owner read: `authContentAllowed()` (signed-out/locked/pending blocked) and `ownerOnlyUiAllowed()` (signed-in non-owner blocked), then a non-empty `state.projectId` is required. Signed-in instance owner, legacy local single owner, and older signed-in runtime without `isInstanceOwner` keep owner behaviour. Blocked states send **no** request and show an explanatory `data-bf-blocked="…"` note. |
| Request/local state | `budgetForecastUi` {loading, loaded, loadedAt, loadedProjectId, requestSeq, view, error, blocked}. Stale response sequence numbers are ignored (`requestSeq`); `auth/epoch-changed` doesn't paint. |
| Refresh | Native `<button type="button" id="bf-refresh" data-bf-refresh="1" aria-label="Refresh budget forecast">Refresh</button>`; disabled while loading or access-blocked; enabled for an allowed idle owner. Focus + Enter was exercised in the live Chromium smoke. |
| Errors | Section-local only (`#bf-body`): 400, 401, 403, 404 (`budget_forecast/project_not_found` distinguished), 500, 503 and unexpected-shape map to fixed text with HTTP status + error code; the V7 Controls budget ledger/section and the rest of Settings stay rendered. Refresh recovers after an error; the view is cleared on an error so old numbers are not kept next to a failure. |

`state.projectId` comes from the single authoritative navigation route getter. A real
`switchProject` while on Settings re-enters the view (`loadCurrentView`) and therefore sends exactly
one new GET for the new project id — same "section view open" rule. If the loaded view's project
does not match the current selection before that (e.g. an in-flight mismatch), the body shows an
honest `data-bf-stale` note and does **not** paint the old project's numbers.

## 2. Rendered contract (availability FIRST)

The body starts with the availability banner (before authority context and forecasts):

| `view.availability.status` | Rendered |
|---|---|
| `ok` | `Availability: OK — projection available` + forecast counts + budgets covering the project, then context + forecast cards. |
| `no_budget` | `No budget` — “No stored budget in the active authority covers this project. No forecast was computed and no limit or spend number is shown.” **No forecast cards, no KPI numbers, no money amount, no chart.** |
| `insufficient_data` | `Insufficient data` — budgets apply but no forecast has enough measured usage; reasons shown; **no forecast cards/KPIs/chart**; never a placeholder zero. |
| `unavailable` | `Unavailable` — budgets apply but no stored limit is forecastable under the query; the unsupported reason(s), e.g. `unit_not_supported`, are shown as unavailable; **no forecast cards/KPIs/chart**. |

For `ok` the card also shows (all dynamic text via `esc()`):

- **Authority + scope**: authority kind label `Unified spending authority (unified-spending)` or
  `Legacy budget ledger (legacy-budget-ledger)` (never combined/summed), currency, timezone,
  projectId, workspaceId, generatedAt, query (window/method/minimumSamples/confidenceSampleTarget/
  budgetId/rateWindowMs), units, and the explicit **project-slice** note: only usage rows whose
  `scope.projectId` equals the selected project are counted; other projects' usage is excluded and a
  shared cap may exhaust earlier.
- **Counts**: `availability.forecastCounts` (total/ok/insufficient_data/period_ended/empty_period),
  `availability.applicableBudgetCount`; source counts (stored/applicable/forecasted budgets, project
  usage rows, other-project/unattributable excluded, malformed usage/budgets, usageKinds,
  `source.truncated`) live in a details block. Raw store keys, authority state schema and raw ledger
  rows are **not** shown.
- **Per forecast (bounded)**: first **6** cards in the main list, all remaining cards in one
  no-fetch `<details data-bf-more>` (“Show all N forecast items (M more)”). Each card shows budget
  label/id/scope (type:id), `coversProjectAs` (whole project / project slice) + `sharedCap`, window,
  metric + unit, status text label, period start/end as UTC instants (`<time dir="ltr">`), reset
  timezone, **limit**, **spent (measured)**, **remaining**, **projected period-end spend**,
  **projected over/under** (over by / under by / exactly at limit / not projected), **time to
  exhaustion** (at + duration; zero; zero burn rate; period ended; no forecast; not reported),
  **confidence** (level, score, samples n/target, `heuristic` true/false as returned + drivers),
  method, included measured records, `exhaustsBeforePeriodEnd`, reasons, warnings.
  - `costCents` is formatted from minor units to whole unit + `(N minor units)` for the returned
    2-minor-digit currency only. No currency/rate/FX lookup or conversion. Token limits use
    integer `tokens`. A missing/unsupported unit shows “unavailable — unsupported unit”.
  - Missing fields are “not reported” / “not projected” (never `0`, `NaN`, `undefined`).
  - Two budget nodes / forecasts are never summed.
- **Alerts**: heading + `data-bf-advisory="1"` with the explicit text
  **“advisory only — no automatic stop”** (also in Arabic), the response's `advisoryOnly` value,
  triggered/evaluated counts, a text-labelled severity + alert-id label for each triggered entry
  (budget + forecast metric/window, threshold % for ratio alerts), `triggeredTruncated` note, and a
  details list of the five fixed thresholds. No triggered alert renders a button or action. If
  `advisoryOnly !== true`, the card still states no automatic action and says the response did not
  confirm it.
- **Unsupported** (`view.unsupported`): budget id, metric, window, unit and converted reason text
  for `unit_not_supported` (timeMs is unavailable, never converted),
  `currency_minor_units_not_supported` (“currency does not use 2 minor-unit digits; shown
  unavailable, no conversion”), `budget_currency_mismatch` (no FX conversion),
  `invalid_reset_timezone`, `forecast_failed` (+ code). The unsupported list never becomes a
  forecast card.
- **Limitations/notes** in a details block (escaped, `dir="auto"` per line); `source.truncated`
  also gets a visible role=status notice above the context.
- **No chart is drawn in any state** (no canvas/svg/chart marker in the view HTML); this is a
  text/KPI card.
- **Locale/RTL**: EN default; Arabic section `lang="ar" dir="rtl"` with Arabic labels (statuses,
  fields, reasons, errors, advisory). UTC instants and ids keep `dir="ltr"` spans. CSS uses
  `border-inline-start`, `padding-inline-start`, logical grid column collapse and a `max-width:
  620px` (plus 380px) breakpoint; theme variables only (no literal colours).

## 3. Files

- `apps/local-runtime/src/v3-client.js` — new marked block `// W844-BUDGET-FORECAST-UI-BEGIN … END`
  + 4 additive integration points (budget `v7SectionShell` content, settings-open loader call,
  delegated `data-bf-refresh` click branch). No other behaviour changed.
- `apps/local-runtime/src/v3-style.css` — appended W844 CSS block (theme variables, logical
  properties, 620/380px breakpoints).
- `apps/local-runtime/test/w844-budget-forecast-ui.test.js` — **25 tests** (17 pure/static +
  8 VM flow).
- `apps/local-runtime/test/w844-budget-forecast-ui-live-e2e.test.js` — opt-in Chromium smoke
  (default skipped).
- `reports/evidence/budget-forecast-ui-r242/` — live-smoke JSON + 4 viewport screenshots.
- this doc.

No `app.js`, no backend, no other source file, no pin/R01 edit.

## 4. Tests

### 4.1 New VM/pure suite — `node --test apps/local-runtime/test/w844-budget-forecast-ui.test.js`

**25 / 25 pass**. Slices the marked block for pure renderer assertions and drives the real
v3-client.js through `_v3-client-harness.js` with a mocked fetch boundary. The view fixtures are
built by the **real W842 builder** (`buildBudgetForecastView`) from synthetic local snapshots.

Coverage: all four availability states (no fake numbers, no forecast cards/KPIs/charts when not
ok); availability first ordering; authority unified/legacy, currency/timezone, project scope +
slice note, budget/forecast counts; every per-forecast field (label/id/scope/metric+unit/window/
period UTC/limit/spent/remaining/projected/over-under/exhaustion/confidence heuristic/method/
records/reasons/warnings); over/under and every exhaustion reason; missing projection never zero;
alerts advisory-only wording + counts + labels + severity + truncation + thresholds + advisoryOnly
false; unsupported timeMs + currency minor units/mismatch (no conversion/symbol); `source.truncated`
notice; 6-card bound with details remainder; hostile escaping across labels/ids/reasons/notes/
alerts/confidence; Arabic RTL labels + LTR times; missing/partial fields; raw internals absent;
401/403/404/503/400/500 + blocked notes; envelope validation; static contracts (one GET site, no
timer, no mutation, no external URL, mounted in existing budget section, settings 15/20/3
unchanged, CSS theme/logical/mobile).

Flow: Settings open = exactly one owner GET (exact path/query/options); Refresh = exactly one more;
no polling after idle; search re-render no re-fetch; blocked sessions (non-owner / signed out /
locked / pending / no project) send zero; non-owner Settings open sends zero; 404 → 503 →
recovery sequence stays section-local and recovers; unexpected shape section-local + recovery;
project switch reloads one GET for the new projectId and mismatched loaded view is stale-only;
only GETs on the route; refresh button enabled/text-labelled.

### 4.2 Opt-in live Chromium smoke — `w844-budget-forecast-ui-live-e2e.test.js` (1 / 1 pass)

```
SHALL_W844_BUDGET_FORECAST_UI_E2E=1 \
SHALL_W844_BUDGET_FORECAST_UI_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-r242 \
SHALL_W844_BUDGET_FORECAST_UI_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-r242/live-smoke.json \
node --test apps/local-runtime/test/w844-budget-forecast-ui-live-e2e.test.js
```

Temp in-memory runtime + temp dataDir + dynamic loopback port. Real backend checks: fresh project →
real `GET /api/v1/v7/budget/forecast?projectId=…` → **200**, `cache-control: no-store`, schema
`shall.budgetForecast.api.v1`, `availability.status: no_budget`, `forecasts.length: 0`; the real
Settings page renders the card inside `[data-v7-section="budget"]` with zero forecast cards/KPIs,
no fabricated amount, 1440px no overflow.

**Synthetic (explicitly labelled):** a Playwright route answers the same URL with a synthetic
w842-shaped view built by the real builder for the OK / Arabic / mobile states. Checks: OK
availability, 8 cards (6 first page + details remainder), budget label, advisory wording, period
UTC, heuristic; keyboard focus + Enter Refresh adds exactly one GET and no more after an idle
window; Arabic reload → `dir=rtl`, section `lang=ar`, Arabic title + advisory, Refresh=«تحديث»,
UTC `<time dir="ltr">`; 390px → section scroll 0, document scroll 0, section inside viewport,
Refresh visible 38px touch height, KPI grid 2 columns. No page errors; no HTTP ≥400 on the forecast
route; only GETs.

### 4.3 Existing suites run (all pass unless noted)

- `w834-token-accounting-ui.test.js` + `w841-help-review-ui.test.js` → **47/47 pass**
- `v7-controls-ui.test.js` → **7/7 pass**
- `v10-p010-release-provenance-ui.test.js`, `v5-swarm-wiring-ui.test.js`,
  `v5-outcome-economics-api.test.js`, `v10-p101-design-token-conformance.test.js`
  → **15 pass, 0 fail, 2 skipped (live opt-ins)**
- broader settings/budget batch (16 files): `v65-settings-ux`, `v65-settings-registry`,
  `v65-rtl-settings-ui`, `v7-schedules-ui`, `v7-mission-ui`, `v7-remote-ui`,
  `v7-context-backup-ui`, `v10-p108-context-quality-ui`, `v10-p108-project-health-ui`,
  `v10-stop-control-ui`, `v64-capture-ui-polish`, `v64-shares-ui`, `v64-my-shares`,
  `v10-w761-owner-only-load-gating`, `w842-budget-forecast-api`, `v10-p010-release-provenance-ui`
  — all pass after linking workspace packages locally (see §6).
- `w842-budget-forecast-api.test.js` → **13/13 pass** (unchanged).
- `node --check apps/local-runtime/src/v3-client.js` + both new test files → OK.
- `git diff --check` → clean. Secret scan → see §6.

**Expected pin failures (not edited here — w678/R01 refresh):** 4 pin assertions in
`v7-help-pwr-v144.test.js`, `v10-h08-help-ui-inventory-validation.test.js`,
`v10-help-pwr-v145-independent.test.js`, `v10-high-findings-ledger-validation.test.js` now see the
new v3-client bytes/lines/hash and fail until the lead refreshes them.

## 5. Evidence — `reports/evidence/budget-forecast-ui-r242/`

| File | What it is |
|---|---|
| `live-smoke.json` | machine-readable run: realBackendNoBudget, syntheticOk flags, requests, checks, screenshots, errors |
| `desktop-1440-budget-forecast-real-no-budget-en.png` | **REAL** empty-project backend `no_budget` in the real Settings view (1440×900) |
| `desktop-1440-budget-forecast-synthetic-ok-en.png` | **SYNTHETIC** w842-shaped OK view, EN (1440×900) |
| `desktop-1440-budget-forecast-synthetic-ok-ar.png` | **SYNTHETIC** OK view, Arabic RTL (1440×900) |
| `mobile-390-budget-forecast-synthetic-ok-ar.png` | **SYNTHETIC** OK view, Arabic RTL, 390×844 |

## 6. Stats / hashes for the w678 pin refresh

| File | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| `apps/local-runtime/src/v3-client.js` | **38,588** | **3,190,513** | `b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904` |
| `apps/local-runtime/src/v3-style.css` | **2,684** | **219,195** | `2ab9cd176d02099dc1fad6c4ead0547febec084fbe46aa746ad3b778ff6d1f01` |

Before this wave (HEAD `9759b620`): v3-client **37,728 lines / 3,130,037 B /**
`5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24`**; v3-style **2,630 lines /
215,442 B / `6ee5c03e62096d98b1a1448bed3c2e22a3cd734e2fe864e55ccdf8f1455e38ff`**.
`git diff --stat`: v3-client.js +861/−1 (net +860), v3-style.css +54 (append-only).
**No pins/R01 edits made here** — w678 must refresh its `v3ClientSha256` / bytes / lines literals.
`app.js` is unchanged (sha256 `36df9448…` from W842's doc).

## 7. Limits / residual

- The Chromium OK/RTL/mobile evidence uses a **synthetic** w842-shaped view (built by the real
  builder); the **real** route was exercised live only for the empty-project `no_budget` state.
  Residual rerun: seed a real legacy/unified budget + measured usage in a temp runtime and repeat
  the Chromium smoke with no route interception (W842's own contract tests already cover the view
  shape end to end). This is a coverage residual, not a known defect.
  **Residual closed by W846** (`w846-budget-forecast-ui-live-real.md`, evidence
  `reports/evidence/budget-forecast-ui-live-real-r243/`): real legacy AND unified
  SpendingAuthority budgets + measured usage seeded through the real services; OK / AR / mobile /
  empty / gates / 404 negative-control run through real Chromium with NO Playwright route for
  `/api/v1/v7/budget/forecast`; page GETs == server hits (5 = 5) and the direct owner probe view
  is deep-equal to the page response view.
- No full L4; no push/PR/fetch/gh; no production data, credentials, provider call or pricing/FX
  lookup. No mutation endpoint is called by this card.
- Limits inherited from W842: only the active authority is shown (legacy ledger or unified
  spending, never merged); each budget node is its own slice and must not be summed; only
  `measured` usage contributes; timeMs and non-2-minor-digit currencies are explicit unsupported
  entries; forecast is a linear-to-period-end heuristic (confidence `heuristic: true`); alerts are
  fixed advisory thresholds and never enforce.
- Contract-supplied `limitations`/`notes` strings remain the English contract text (shown in a
  `<details>` with `dir="auto"`); all static labels/statuses are EN+AR.
- Local env only: untracked worktree `node_modules/@shall/*` symlinks were created so the real
  runtime/Playwright smoke could resolve the branch's workspace packages (`node_modules` is
  gitignored; not committed). No repo dependency change.
