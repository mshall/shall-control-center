# W837 — Token accounting UI: real-route live Chromium evidence

**Status:** BUILT · LIVE-LOCAL REAL-ROUTE EVIDENCED — local-only; not merged.
**Task:** `TOKEN-UI-LIVE-REAL-BACKEND` P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w837-token-live-real` · **Branch:** `swarm/token-ui-live-real-backend` ·
**HEAD:** `b73b56384cf3c8003d768f23c3655aaa376b384c` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/external
network; temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port +
loopback Chromium only; no full L4; no pins/R01 edits; **no product edits**.

This closes the W834 residual: the W834 live smoke answered the token-accounting GET with a
Playwright route fulfilment (a synthetic w833-shaped view) because the W833 backend route was
not merged into that worktree. At this HEAD the W833 route
(`registerTokenAccountingRoute` in `app.js` → `tokenAccountingApi.js`) is in `app.js` and the
W834 UI calls it. The W837 live suite installs **no** Playwright route for the token-accounting
path and compares the real JSON response field by field to the DOM.

## What landed (new test/evidence/docs only)

- `apps/local-runtime/test/w837-token-accounting-ui-real-fixture.js` — new shared synthetic
  fixture: three projects seeded on the real runtime SQLite DB; `resource_usage` rows written
  through the app-owned `OutcomeEconomicsService.recordUsage(...)` validation/insert path
  (workspace = `runtime.bootstrap.workspaceId`; the minimal project SQL shape matches W833).
- `apps/local-runtime/test/w837-token-accounting-ui-real-live-e2e.test.js` — new opt-in live
  Chromium suite: **2 tests** (main real-route evidence; separate server-level 404 negative
  control). Default is skipped; run with `SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E=1`.
- `reports/evidence/token-accounting-ui-real-r240/` — new evidence (below).
- `docs/implementation/workstreams/w837-token-accounting-ui-real-live.md` — this document.

No edits to `app.js`, `tokenAccountingApi.js`, `v3-client.js`, `v3-style.css`,
`packages/shall-product/*`, pins or R01. No product code was changed; no existing test was
edited. The merge state of the W833 route and W834 UI at this HEAD was sufficient — **no
product bug was found**.

## How the live evidence proves the real backend is used

`withLiveStack()` creates `createApp({ dbPath: temp file SQLite, dataDir: temp dir,
autoStartScheduler: false, authTestIdp: loopback IdP, v7Now: () => fixedNow })` with auth
configured, serves it on a dynamic `127.0.0.1` port, links the bootstrap owner to the
loopback IdP subject and signs in through the real browser sign-in flow.

The suite **never calls `page.route`**. It wraps the `@hono/node-server` `fetch` handler to
observe every request whose pathname is `/api/v1/outcome-economics/token-accounting` at the
server boundary (method, query, session-cookie presence, accept, status, cache-control,
content-type, bytes, body sha256, envelope `ok`). Documented counts are 1:1 between page
token-accounting GETs and observed server hits (7:7 for UI calls); every UI hit is status 200,
`no-store`, `application/json`, cookie present, and asks for the project selected in the
Outcome Economics view. Three out-of-band direct probes (owner 200, non-owner 403,
signed-out 401) are recorded separately with `probe:true`.

The response is parsed from the server-observed body and compared against DOM text for every
number: window/scope, source counts, records with/without counts, provenance counts, all
bucket metric cells + coverage notes, unavailability, groups, limitations/notes counts, and
`tokensPerSuccessfulTask`. `evidence.contract` records the real response contract keys
(`ok, schema, view`; `shall.tokenAccounting.api.v1`; view/source/totals/bucket/group keys).

### Synthetic seed (fixed clock; explicit `v7Now`)

| Project | Rows | What the live run checks |
|---|---|---|
| `p_w837_token_live_populated` | 11 total: **9 in window**, 2 out of window (40/45 days old) | measured 4 / estimated 2 / unavailable 3; recordsWithCounts 6, recordsWithoutTokenCounts 3; measured in 3,110 / out 1,555 / total 4,665; estimated 5,000 / 400 / 5,400; combined 8,110 / 1,955 / 10,065 (display only); `cachedInputTokens` + `reasoningTokens` **Unavailable — not recorded** (coverage 0); groups (byProvider openai 3, anthropic 2, ollama 2, unattributed 2; 6 UTC-day groups; device/overhead unknown only); limitations/notes real and present |
| `p_w837_token_live_empty` | 0 | exact **“No provider token usage recorded (0 rows)”**; **no metric grid / bucket / group table**; no fake zeros |
| `p_w837_token_live_many` | **1,200** in window, same UTC day | UI shows included rows **1,200**, recordsWithCounts 1,200, truncated **no**, total 3,600 (1,200 in + 2,400 out), byProvider openai 600 / anthropic 600, one byPeriod bucket with 1,200 — bounded proof of no LIMIT-1000 cut in the live view |

Rows are synthetic fixture data (`W837 synthetic ... resource_usage row #n`) recorded through
`runtime.outcomeEconomics.recordUsage(...)`; no production data, provider API, invoice or DSH
session log is read.

## Verified (final evidence run)

`reports/evidence/token-accounting-ui-real-r240/live-smoke.json` (`ok:true`; started
`2026-12-26T04:31:03.874Z`, finished `2026-12-26T04:31:13.920Z`; Chromium `161.0.8219.4`;
branch/head above; `now` fixed at window `2026-11-26T04:31:03.874Z → 2026-12-26T04:31:03.874Z`,
`windowDays 30`, `generatedAt 2026-12-26T04:31:03.874Z`).

| Check | Result |
|---|---|
| Outcome Economics open (signed-in owner) | 1 real token-accounting GET; `#oe-ta-section` inside `#v3-view`; `data-oe-ta="view"` rendered; `Read-only`; `Refresh` type=button; 1:1 page GET ↔ server hit; **status 200**, `cache-control: no-store`, `application/json`, session cookie present, `ok:true`, schema match |
| Page project selection | URL `projectId` = picker `#v3-project-select` value = DOM `[data-oe-ta-scope-project]` text = card scope = request query projectId (`p_w837_token_live_populated`); the real picker lists all three seeded projects |
| Populated values vs response | measured Input 3,110 / Output 1,555 / Total 4,665 (recorded on 4 of 4); estimated 5,000 / 400 / 5,400; combined 8,110 / 1,955 / 10,065 (**display only**, recorded on 6 of 9); source totalRows 11, usable 11, invalid 0, rows in window 9, included 9, rows outside 2, truncated no; records with counts 6 / without 3; provenance measured 4 / estimated 2 / unavailable 3; overlap-risk 0 |
| Unavailable coverage | measured + combined `cachedInputTokens` and `reasoningTokens` both `data-oe-ta-unavailable="1"`, text “Unavailable — not recorded”, **no numeric value node**; fieldCoverage 0 |
| Groups / limitations | both native `<details>` opened by a real click: 10 non-empty group dimensions, 23 group rows, 15 limitation list items + 4 note list items; row keys/counts/measured & estimated totals/no-token-count match the response; opening details issues no request |
| Refresh click | +1 real GET only (2 total); no analytics/outcomes/usage reload; DOM still equals the same response |
| Keyboard Enter on focused Refresh | +1 real GET only (3 total); `document.activeElement.id === 'oe-ta-refresh'` before Enter; no analytics reload |
| No polling | 1,200 ms idle after open stayed at 1; after the two explicit refreshes + 1,000 ms stayed at 3 |
| Empty project via real picker | picker selection switches URL/projectId to `p_w837_token_live_empty`; 1 GET 200; exact empty copy + `data-oe-ta-empty="1"`; **metricCount 0 / bucketCount 0 / groupCount 0** |
| 1,200-row project via real picker | URL/projectId = `p_w837_token_live_many`; 1 GET 200; included rows 1,200; total rows 1,200; truncated “no”; recordsWithCounts 1,200; totals 1,200 / 2,400 / 3,600; groups 600/600 |
| Back to populated + Arabic | re-select populated → same deterministic response digest; `localStorage shall.v3.locale='ar'` + reload → 1 GET, `html[dir=rtl]`, section `lang="ar" dir="rtl"`, view `lang="ar" dir="rtl"`, Arabic title/labels / `تحديث`; numbers still equal the response; Arabic unavailable text present |
| Mobile 390×844 (AR/RTL) | document scroll 0, `#v3-view` scroll 0, section scroll 0, section box 12…378 inside 390, all 10 table-wrap scroll deltas 0, Refresh visible 38 px high |
| Requests (signed-in observation window) | 105 observed requests, **0 non-GET**; token-accounting page GETs 7 ↔ server hits 7; other Outcome Economics GETs 15 (3 endpoints × 5 view loads, expected for project switches/reload); no mutation requests |
| Errors | 0 page errors; 0 console errors; 0 unexpected HTTP ≥400; 1 baseline `net::ERR_ABORTED` for the in-flight `/api/v1/plugins/adapters/status` read on navigation (pre-existing, recorded, not token-accounting); no failed token-accounting request |
| Response determinism | populated GETs #1,#2,#3,#6,#7 identical: **107,416 bytes, sha256 `92762bead9dae1391ee4b0fcc1e2bf0680d6b8b774b0ef290fb85b82bd9837c7`**; empty `7db1fb8a…d0ef` (10,607 bytes); many `dd7547e1…297f` (61,634 bytes). Direct owner probe (outside page, same cookie) 200 with the same populated digest and deep-equal view |
| Screenshots | 8 page captures, sha256 recorded in `live-smoke.json` (`screenshotDigests`): EN top + scrolled (groups/limits open), empty, 1,200-row, AR/RTL top + scrolled, mobile top + scrolled |

Auth-gate evidence (real loopback sessions):

- **Owner (signed-in instance owner, loopback test IdP)** — 7 UI token-accounting GETs over the
  whole session, all 200; direct owner probe 200 with the same digest.
- **Signed-in non-owner** (row + org member + real account/session services) — navigates to the
  Outcome Economics URL; real `/api/v1/outcome-economics/analytics` returns 403
  (`membership role does not permit cost on this project`), the view shows “Could not load this
  view”, **no token-accounting section**, **0 token-accounting page GETs / 0 server hits**.
  Direct non-owner route probe **403 `authz/route-not-wired`**, no `view`.
- **Signed-out browser context** — sign-in landing only, **0 token-accounting GETs**; direct
  probe **401 `auth/not-signed-in`**, no `view`.

The main live run uses **auth-configured** mode (signed-in owner). The legacy local-owner
(auth unconfigured) UI flow is covered by the W834 existing opt-in live smoke (synthetic route)
and the W834 VM flow tests; it was not re-run here.

## Negative control (separate runtime, separate evidence)

`reports/evidence/token-accounting-ui-real-r240/negative-control.json` (`ok:true`, Chromium
`161.0.8219.4`): a second temp runtime installs a **server-level 404** for the token-accounting
path (no Playwright route; the main runtime has no such wrapper). The signed-in owner opens
Outcome Economics and gets one token-accounting request → 404. The card renders its own error
box inside the otherwise intact Outcome Economics page (`Cost classes` still present):
`data-oe-ta-error="1"`, `data-oe-ta-error-status="404"`,
`data-oe-ta-error-code="w837/negative-control-404"`, text “Could not read token accounting.
Token accounting is unavailable on this runtime (HTTP 404). Other Outcome Economics sections are
unaffected.” `viewPresent:false`, `metricCount:0`, `bucketCount:0`, `empty:false`; the main
“view rendered / metrics match” assertion cannot hold (`mainReadyAssertionWouldFail:true`);
0 page errors. Not mixed into the main evidence.

## Commands and results

```bash
# new live suite (real route + negative control): 2 tests / 2 pass (~12 s)
SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E=1 \
SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_SCREENSHOT_DIR=reports/evidence/token-accounting-ui-real-r240 \
SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_EVIDENCE=reports/evidence/token-accounting-ui-real-r240/live-smoke.json \
SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/token-accounting-ui-real-r240/negative-control.json \
node --test apps/local-runtime/test/w837-token-accounting-ui-real-live-e2e.test.js

# default (opt-in env unset): 2 tests / 0 pass / 2 skipped
node --test apps/local-runtime/test/w837-token-accounting-ui-real-live-e2e.test.js

# W833 route: 7 tests / 7 pass
node --test apps/local-runtime/test/w833-token-accounting-api.test.js

# W834 pure/static/VM: 19 tests / 19 pass
node --test apps/local-runtime/test/w834-token-accounting-ui.test.js

# W834 existing live, opt-in env unset: 1 skipped (default opt-in gate)
node --test apps/local-runtime/test/w834-token-accounting-ui-live-e2e.test.js

node scripts/secret-scan.mjs   # passed: 0 findings (tracked text files, current tree only)
git diff --check               # clean
```

## Evidence files (`reports/evidence/token-accounting-ui-real-r240/`)

- `live-smoke.json` — main evidence: requests, server hits, response digests, contract, real
  values, checks, auth gate, screenshot digests, limits.
- `backend-view-populated.json`, `backend-view-empty.json`, `backend-view-many.json` — the
  actual captured 200 response envelopes (`ok`, schema, full `view`).
- `negative-control.json` — separate negative-control evidence.
- `desktop-1440-token-accounting-real-en.png` (+ `-en-scroll2.png`) — populated EN, top of card
  and scrolled with Groups + Limitations/notes opened.
- `desktop-1440-token-accounting-real-empty-en.png` — empty project (0-row message, no grid).
- `desktop-1440-token-accounting-real-1200-en.png` — 1,200-row project (included 1,200,
  truncated no).
- `desktop-1440-token-accounting-real-rtl-ar.png` (+ `-rtl-ar-scroll2.png`) — Arabic/RTL.
- `mobile-390-token-accounting-real-rtl-ar.png` (+ `-rtl-ar-scroll2.png`) — mobile 390 AR/RTL.
- `desktop-1440-token-accounting-negative-control-404.png` — separate 404 negative control.

## Limits / remaining

- Headless Chromium 1440×900 desktop + 390×844 mobile viewport emulation only; no physical
  device, native WKWebView or screen-reader pass is claimed.
- Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port; projects
  and `resource_usage` rows are synthetic and seeded through the app-owned
  `OutcomeEconomicsService.recordUsage`. No production data, provider API, invoice, DSH session
  log, external network, credential or spend; no full L4.
- Read-only only: no mutation request is made; the token-accounting contract is GET-only and
  `cache-control: no-store` was asserted on every observed response.
- The 1,200-row seed is bounded (one small project); it proves the live view's count at that
  size, not unlimited scale.
- Auth mode is auth-configured signed-in instance owner via loopback IdP; the legacy
  local-owner (auth unconfigured) real-route browser flow is not separately re-run (W834's
  existing live smoke and VM flow cover the legacy UI gate).
- No pin/R01 edits, no product edits. Integration is the lead's job.
