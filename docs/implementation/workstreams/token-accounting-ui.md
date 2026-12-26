# W834 — Token accounting UI: read-only card in Outcome Economics

**Status:** BUILT · FIXTURE_TESTED · LIVE-LOCAL SYNTHETIC SMOKE — **not merged**, no full L4.
**Task:** WIRE-TOKEN-ACCOUNTING-UI P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w834-token-accounting-ui` · **Branch:** `swarm/wire-token-accounting-ui` ·
**Base HEAD:** `101038f285673de2d0bd5ae6b75b280d528c5b09` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic tests and a bounded loopback live smoke only; no full L4; no pins/R01 edits.

## What landed

The existing **Outcome Economics** view now contains a real, read-only **Token accounting**
card. It is not a new dashboard or navigation entry: it is rendered inside the same
`loadOutcomes()` view, uses its project scope, and follows its owner/session access rules.
The only new control is one keyboard-accessible `Refresh` button.

Files (within this worker's exclusive scope):

- `apps/local-runtime/src/v3-client.js` — W834 renderer block, gate/loader, Refresh hook,
  mount in `loadOutcomes`, and the legacy mixed-provenance in/out token line replaced by a
  pointer to the new section
- `apps/local-runtime/src/v3-style.css` — `.oe-ta*` block (theme variables only, logical
  properties, 620 px responsive breakpoint)
- `apps/local-runtime/test/w834-token-accounting-ui.test.js` — 19 pure + static + VM flow tests
- `apps/local-runtime/test/w834-token-accounting-ui-live-e2e.test.js` — opt-in live Chromium
  smoke (synthetic w833-shaped view via Playwright route)
- `reports/evidence/token-accounting-ui-r239/` — live-smoke JSON + 3 screenshots
- this document

No edits were made to `app.js`, backend/services, package code, pins, R01, or any other
worker's files.

## API contract consumed (w833, branch `swarm/wire-token-accounting-api`)

```
GET /api/v1/outcome-economics/token-accounting?projectId=<id>[&windowDays=1..90][&until=<ISO>]
  owner-only (signed-in non-owner 403 authz/route-not-wired, signed-out 401);
  auth-unconfigured legacy local runtime = local owner (same as adjacent outcome-economics);
  cache-control: no-store; GET only.
  200 -> { ok:true, schema:'shall.tokenAccounting.api.v1', view:{...} }
  400 -> token_accounting/invalid_query | token_accounting/project_required
  404 -> token_accounting/project_not_found
```

`view` fields rendered (all optional / tolerant shapes):

- `schema`, `generatedAt`, `scope {projectId, workspaceId}`
- `window {from,to,field,bounds,windowDays}` — inclusive window on `recordedAt`; the UI does
  **not** send `from`/`to`/`cutoff` (server-computed from `windowDays` default 30)
- `source {table,totalRows,usableRows,invalidRows,totalRowsInWindow,includedRows,truncated,
  rowsOutsideWindow,excluded{beforeFrom,afterTo,afterCutoff,undated}}`
- `recordsWithCounts`, `recordsWithoutTokenCounts`, `provenance {measured,estimated,unavailable}`
- `provenanceSemantics {appRecorded,providerReported,measured,estimated,unavailable,note}`
- `totals {records,byProvenance,measured,estimated,unavailable,combined,overlapRiskRecords,
  warnings}` where each bucket carries numeric fields + per-bucket `fieldCoverage`
- `fieldCoverage[field] = {recordsWithValue,recordsWithoutValue,available}`
- `groups` (byTask/byStatus/byProvider/byModel/byDevice/byOverhead/byTaskType/byStage/byAgent/
  byPeriod) — bounded to 6 rows per dimension with a "showing N of M" line
- `tokensPerSuccessfulTask` (`ok` value, else `insufficient_data` reasons — never 0)
- `limitations[]`, `notes[]`

Not consumed: any DSH session log, harness turn usage, provider API, or invoice. The copy
says this surface reports Vanthor app-recorded usage only and excludes harness/model-turn
usage outside the app.

## Honesty / accessibility rules implemented

- **Empty ledger** (0 included rows): exact copy **"No provider token usage recorded (0 rows)"**
  and no token metric grid or chart. An empty window over scanned rows says
  "No usage rows in this window (0 of N scanned rows included)" instead of claiming an empty DB.
- **Rows but no token counts**: an alert ("No token counts recorded… unavailable — not zero")
  and no metric grid.
- **Provenance is never merged**: measured / estimated / unavailable / combined buckets are
  separate blocks; combined is labelled "display only".
  Measured is labelled app-recorded, **provider-reported: no** (semantics from the payload).
- **cached / reasoning** (`cachedInputTokens`, `reasoningTokens`) are shown as
  **"Unavailable — not recorded"** when the coverage says `recordsWithValue === 0` or the
  value is null. A missing value is never rendered as 0. A real recorded zero requires
  `available:true` coverage. An ambiguous zero without coverage reads unavailable.
  Recorded values show "recorded on N of M records".
- **Truncated** (`source.truncated === true`) shows a `role="status"` alert and "not complete".
- **Owner/session gate** — `outcomeTokenAccountingAccess()`:
  `authContentAllowed()` (not blocked/locked) + `ownerOnlyUiAllowed()` (signed-in
  non-owner excluded) + phase `signed_in` (with user) or `local` (legacy local owner);
  `pending` reads as "checking". Blocked states send **no** request and render a text
  notice. This matches the Outcome Economics view's own access path (which also requires
  the project `cost` authority on its analytics call).
- **On-demand only** — exactly one same-origin GET with `method:'GET', cache:'no-store',
  credentials:'same-origin'` on view open (after the main view paints) and one more on
  Refresh. No interval/timeout/polling in the block. A Refresh while loading is ignored.
- **Section-local errors** — a 404/403/401/other failure (or schema mismatch) renders inside
  `#oe-ta-body`; the Outcome Economics view stays intact and a later Refresh can recover.
- **Escaping** — every dynamic value goes through `esc()`; no raw payload is dumped.
- **Bilingual / RTL** — English and Arabic label maps; the section carries `lang="ar"
  dir="rtl"` in Arabic; CSS uses logical properties and `text-align:start`.
- **Mobile** — 620 px breakpoint collapses the meta definition lists; KPIs use
  `repeat(auto-fit, minmax(128px, 1fr))`; the 390 px smoke measured 2 KPI columns,
  `section scrollWidth - clientWidth === 0`, and a 38 px Refresh target.

## Verification (this worktree)

```
node --check apps/local-runtime/src/v3-client.js                               # OK
node --test apps/local-runtime/test/w834-token-accounting-ui.test.js          # 19/19 pass
SHALL_W834_TOKEN_ACCOUNTING_UI_E2E=1 ... node --test \
  apps/local-runtime/test/w834-token-accounting-ui-live-e2e.test.js           # 1/1 pass
node --test apps/local-runtime/test/v5-outcome-economics-api.test.js \
  apps/local-runtime/test/v5-swarm-wiring-api.test.js                         # 7/7 pass
node --test apps/local-runtime/test/v7-mission-ui.test.js \
  apps/local-runtime/test/w827-merge-train-mission-ui.test.js \
  apps/local-runtime/test/w827-merge-train-mission-ui-live-e2e.test.js        # 21 pass, 1 opt-in skip
node --test apps/local-runtime/test/*ui*.test.js                              # 620 pass, 35 skip, 2 fail
node --test <7 files referencing v3ClientSha256>                              # 54 pass, 3 skip, 6 fail
node scripts/secret-scan.mjs                                                   # 0 findings
git diff --check                                                               # OK
```

The only failing tests are the pre-existing **pin hash validation** assertions that compare
`v3-client.js` hashes/bytes/line counts against recorded pin snapshots (SW-527, AUDIT-01/09,
W653, W650/W652/W678). They are expected after a v3-client edit and are the lead's pin
refresh; **no pin file was edited here**.

Environment note: this worktree had no `node_modules/`. For the API/UI/e2e suites I copied
the main checkout's `node_modules/` (gitignored) and added two `@shall` workspace symlinks
(`shall-marketplace`, `shall-commercial-terms`) that the copied, slightly stale directory
lacked. Nothing tracked was changed by this; without it the API tests fail at import
(`ERR_MODULE_NOT_FOUND`), not on product behaviour.

## Live Chromium smoke (synthetic, opt-in)

`reports/evidence/token-accounting-ui-r239/live-smoke.json` plus
`desktop-1440-token-accounting-en.png`, `desktop-1440-token-accounting-ar.png`,
`mobile-390-token-accounting-ar.png`.

- Fresh in-memory local runtime + temp data dir + loopback port; **no** auth configured
  (legacy local owner); one synthetic workspace/project in the in-memory DB.
- The w833 route is not merged into this worktree, so `/token-accounting` is answered by a
  Playwright `route.fulfill` with a **synthetic** w833-shaped
  `shall.tokenAccounting.api.v1` view (labelled `synthetic:true`). The adjacent
  analytics/outcomes/usage endpoints are the real runtime responses for the empty
  in-memory project.
- `routeCalls = 3` total: view open (1) → keyboard Refresh via focused button + Enter (2)
  → locale reload with `localStorage shall.v3.locale=ar` (3). No polling; Refresh did not
  re-read analytics/outcomes/usage.
- Checks: measured input `1,000`, "recorded on 5 of 5 records", cached + reasoning both
  `data-oe-ta-unavailable="1"` ("Unavailable — not recorded", no value node), combined
  bucket separate, truncated `no`, included rows `10`, windowDays `30`;
  Arabic `html[dir=rtl]`, section `lang="ar" dir="rtl"`, Arabic labels and `تحديث` button;
  1440 → `section scrollWidth-clientWidth = 0`; 390 → section fits 12…378, no scroll,
  Refresh visible at 38 px; zero page/console/HTTP≥400 errors.

## Stats / hashes for pin refresh (no pins edited)

| file | base lines / bytes | new lines / bytes | base sha256 | new sha256 |
|---|---:|---:|---|---|
| `apps/local-runtime/src/v3-client.js` | 35,910 / 3,016,237 | 36,574 / 3,061,370 | `cf8c6f58bb5d66e62365369fff0c7080dbfab1b01943f0b273d7db182b251d85` | `813fe132abb0f2cfbd6452a7077c51cd6c3f070a01bfa6158f28fb8fde47770e` |
| `apps/local-runtime/src/v3-style.css` | 2,498 / 204,670 | 2,538 / 207,443 | `cbbc638dfd502c99aebb162829bb7462f8cb96ba1c00790c94d2534fc55789c4` | `f6f4aac95cf7cc5b9265979af90404bf2104c0b9ee2dc05d1bf41d584a65d7de` |

`v3-client.js` delta = +664 lines / +45,133 bytes; `v3-style.css` delta = +40 lines / +2,773 bytes.
New tests: `w834-token-accounting-ui.test.js` (668 lines, sha256
`c65211c2ac15de4c1b1e89f3512949b8c45dc5fe28aa08827abe05b73ec16d74`),
`w834-token-accounting-ui-live-e2e.test.js` (370 lines, sha256
`fe439b1a371f069cfe21b5a112603f049fd9f2752924e80c2f2f9fafc65397b5`).

## Residual / not done

- Not merged; integration/pin refresh/ledger is the lead's job. The w833 route is on
  `swarm/wire-token-accounting-api` (`e5903dbb130714a2a7e0916a3303d254de62636e`) and is not
  in this worktree; the live smoke therefore used the synthetic route.
- No full L4; no signed-in-owner live browser path (owner/non-owner/signed-out/pending gates
  are covered by VM flow tests; the live smoke used the legacy local-owner mode the
  adjacent Outcome Economics routes use).
- `v3-client.js` is >36k lines; this change is additive (+664) and bounded to the Outcome
  Economics block and one click hook.
- Possible follow-up: a `windowDays` selector (7/30/90) was not added — the server default
  30 is shown; adding a selector would be a new fetch trigger and is out of this wave.
