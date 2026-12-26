# W844 — Budget forecast UI evidence (r242)

**Task:** `WIRE-BUDGET-FORECAST-UI` P1 / IMM-08 · **Tree:** `tree-5b69afa374319480`
**Branch:** `swarm/wire-budget-forecast-ui` · **Base HEAD:** `9759b620`
**Mode:** local-only; temp in-memory runtime; synthetic local snapshot; no production data,
credentials, provider call, spend or external network.

| Artefact | Source of the forecast view |
|---|---|
| `desktop-1440-budget-forecast-real-no-budget-en.png` | **REAL** W842 route (`/api/v1/v7/budget/forecast`) on an empty project → `200`, `availability.status: no_budget`, zero forecasts. |
| `desktop-1440-budget-forecast-synthetic-ok-en.png` | **SYNTHETIC** w842-shaped `shall.budgetForecast.api.v1` view built by the real W842 builder from a local snapshot, fulfilled through a Playwright route (explicitly labelled synthetic). |
| `desktop-1440-budget-forecast-synthetic-ok-ar.png` | same **SYNTHETIC** view, Arabic locale reload (`dir=rtl`, `lang=ar`). |
| `mobile-390-budget-forecast-synthetic-ok-ar.png` | same **SYNTHETIC** view at 390×844, Arabic RTL. |
| `live-smoke.json` | machine-readable checks/requests/screenshots for the opt-in live Chromium run. |

The OK/RTL/mobile screenshots are **not** real backend data. A residual live rerun with a real
seeded budget/usage snapshot remains (documented in
`docs/implementation/workstreams/w844-budget-forecast-ui.md` §7).

Run:

```
SHALL_W844_BUDGET_FORECAST_UI_E2E=1 \
SHALL_W844_BUDGET_FORECAST_UI_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-r242 \
SHALL_W844_BUDGET_FORECAST_UI_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-r242/live-smoke.json \
node --test apps/local-runtime/test/w844-budget-forecast-ui-live-e2e.test.js
```

Verified in the smoke: card inside the existing `[data-v7-section="budget"]` / Settings view; one
GET on Settings open + one on keyboard Enter Refresh; no polling; `no_budget` shows zero cards and
zero KPIs; OK shows 8 cards (6 + details remainder), advisory-only wording, heuristic confidence;
Arabic RTL with LTR UTC instants; 390px zero section/document overflow, Refresh visible at 38px.
