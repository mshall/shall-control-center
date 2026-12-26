# W829 — Merge-train Mission view: real-route live Chromium evidence

**Status:** BUILT · FIXTURE_TESTED · LIVE-LOCAL REAL-ROUTE EVIDENCED — local-only; not merged.
**Task:** `MISSION-UI-LIVE-REAL-BACKEND` P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w829-mission-live-real` · **Branch:** `swarm/mission-ui-live-real-backend` ·
**HEAD:** `e9bf83ccd8a72f2059fba75742e675766d7e52de` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/external
network; temp file SQLite + fresh temp dataDir + loopback test IdP + loopback Chromium only;
no full L4; no pins/R01 edits; **no product edits**.

This closes the W827 residual: the W827 live smoke answered the mission-view GET with a
Playwright route fulfilment because the W826 backend route was not merged into that worktree.
At this HEAD the W826 route (`registerMergeTrainMissionViewRoute` →
`integration.mergeTrainMissionView`) is in `app.js` and the W827 UI reads it. The W829 live
suite installs **no** Playwright route for the mission-view path and compares the real JSON
response field by field to the DOM.

## What landed (new test/evidence/docs only)

- `apps/local-runtime/test/w829-merge-train-mission-ui-real-fixture.js` — new shared fixture:
  W826 persisted-fixture logic (real pure integration-queue functions + persisted integration
  doc + persisted lifecycle run docs), parameterised on an explicit clock, plus one valid
  persisted delivery-evidence authorisation so the view's delivery-evidence section renders its
  real `valid` state (W826 only seeded the composed review authorisation, leaving delivery
  evidence honestly pending).
- `apps/local-runtime/test/w829-merge-train-mission-ui-real-live-e2e.test.js` — new opt-in live
  Chromium suite: **2 tests** (main real-route evidence; separate server-level 404 negative
  control). Default is skipped; run with `SHALL_W829_MERGE_TRAIN_UI_REAL_E2E=1`.
- `reports/evidence/merge-train-mission-ui-real-r238/` — new evidence (below).
- `docs/implementation/workstreams/w829-merge-train-mission-ui-real-live.md` — this document.
- `docs/implementation/workstreams/merge-train-mission-ui.md` — pointer to this follow-up only.

No edits to `app.js`, `lifecycleIntegration.js`, `mergeTrainProviderRoutes.js`, `v3-client.js`,
`v3-style.css`, `packages/shall-product/*`, pins or R01. No new pin drift is introduced.

## How the live evidence proves the real backend is used

`withLiveStack()` creates `createApp({ dbPath: temp file SQLite, dataDir: temp dir,
autoStartScheduler: false, authTestIdp: loopback IdP, v7Now: () => fixedNow,
v7HostResourceFacts: () => ({}), v7MergeTrainProvider: test producer seam })`, serves it on a
dynamic `127.0.0.1` port and signs in through the existing loopback test IdP (owner linked by
the test's `AccountMigrationService` setup).

The suite **never calls `page.route`**. It wraps the `@hono/node-server` `fetch` handler to
observe every request whose pathname is `/api/v1/v7/local-ci/merge-train/mission-view` at the
server boundary (method, query, session-cookie presence, accept, status, cache-control,
content-type, bytes, body sha256, envelope `ok`). Documented counts are 1:1 between page
mission-view GETs and observed server hits (4:4), every hit status 200 with `no-store`,
`application/json`, cookie present and empty query.

Seeded fixture (all synthetic, explicit clock): real pure queue `createIntegrationQueueState` /
`enqueueCandidate` for 3 candidates, then the persisted
`V7_INTEGRATION_SETTINGS_KEY` doc with queue + bindings + `mergeTrain` last run +
`mergeTrainDeliveryPendingSeals` (1 valid + 1 invalid) + `mergeTrainReviewAuthorizations` +
`mergeTrainDeliveryEvidenceAuthorizations`; lifecycle run docs for the merged run (`pass`),
the isolated run (no verdict → `not_evaluated`) and an unreferenced `fail` run that must not be
counted. The provider is a test seam object whose producer functions throw if invoked (none
are invoked); `providerConfigured` therefore reflects the configured test seam.

## Verified (final evidence run)

`reports/evidence/merge-train-mission-ui-real-r238/live-smoke.json` (`ok:true`; started
`2026-12-26T02:54:00.735Z`, finished `2026-12-26T02:54:07.766Z`; Chromium `161.0.8219.4`).

| Check | Result |
|---|---|
| Settings → V7 Mission Control, signed-in owner | 1 mission-view GET on open; section `state=ready`, `Read-only`, only one button (`#v3-v7mt-refresh`, `type=button`, `Refresh`) |
| Provider / mode vs response | `provider configured`; missing producers `none reported`; `w781-governed-always`; `w781GovernedAlways:true`; `localCIGateMode governed`; `lifecycleEvidencePolicy governed`; `lifecycleEvidenceRequired:true` |
| Queue vs response | digest `sha256:fc59fa3e…e50f` rendered; counts `{queued:1, integrating:0, integrated:1, conflict:1, rejected:0, unknown:0}` match; candidates in response order |
| Candidate branches | `cand_w829_merged` integrated → `feature/w829-merged`; `cand_w829_iso` queued → `feature/w829-iso`; `cand_w829_conflict` conflict → honest `branch not reported (queue target main)` fallback (response `branch:null`) |
| Composed review | `state valid`; authorizationId `mtra_w829_synthetic`; TTL `3,600,000 ms` rendered as `1.0 h remaining (3,600,000 ms)`; 3 authorized candidates; queue digest matches `yes` |
| Delivery evidence (new valid fixture state) | `state valid`; `mtdel_w829_synthetic` / `mtra_w829_synthetic`; criterion mappings 2; negative controls 3; 2 authorized candidates; TTL `3,600,000 ms`; both matches `yes` |
| Pending seals | `state invalid`; `count 2 · valid 1 · invalid 1`; `mtpend_w829_invalid` → `invalid` with `pending_seal_missing_binding` + `pending_seal_schema_invalid`; `mtpend_w829_valid` → `structurally_valid`; `validationScope: structural_only` |
| Last run | `blocked`, train `train_w829_1`, stop reason `round_limit`, `rounds 1 · CI runs 2`; counts `{merged:1, isolated:1, deferred:0, delivered:1, deliveryPending:0}` |
| Evidence gate | `available`; `total 2`; verdicts `{pass:1, fail:0, not_evaluated:1, unknown:0}` (unreferenced `fail` excluded); no fabricated zeros |
| Alerts vs response | 5: `critical:pending_seals_invalid`, `warning:isolated_candidates`, `warning:last_run_blocked`, `warning:pending_seals_present`, `warning:queue_conflicts` (order matches response) |
| Blockers vs response | 2: `critical:pending_seals_invalid`, `warning:queue_candidates_conflict` (`count 1`, needed text rendered) |
| No unavailable / unreachable | `unavailable:false`, `blocked:false`, `sectionError:false`, no `unavailable` / `unreachable` / "not supported by this runtime" / "could not be reached" text in the section |
| Request count | initial `1` → Refresh click `2` → Enter on focused Refresh `3` → RTL Refresh `4`; 4 page GETs ↔ 4 server hits |
| No polling | after settings open, **1200 ms** idle stayed at `1`; after two explicit refresh reads, a further **1000 ms** idle stayed at `3` |
| Mutation audit | after sign-in observation began: 43 requests observed, **0 non-GET**, **0 other merge-train route** requests |
| Response determinism | all four 200 responses identical: 7624 bytes, sha256 `50936aae51143138fee7a809c0103a03f9eded77a92d033c9279623fa679b85c`; owner direct probe (outside page) 200, same digest, deep-equal view |
| Page errors | **0** page errors, 0 request failures; console/server only pre-existing baseline `503 /api/v1/updates/status` (1 each, excluded) |
| RTL / Arabic | `lang="ar" dir="rtl"`; `للقراءة فقط`; Arabic section/queue labels; state/candidate ids/counts/alerts/blockers/verdicts/seals still equal response |
| Mobile 390×844 | `#v3-view` overflow 0, document 0, section 0, merge-train block 0; card width 366 ≤ viewport 390 |
| Secrets | sentinel and writer-lease fencing token absent from response, DOM text, evidence JSON and backend-view.json |

Auth gate evidence (real loopback sessions):

- **Owner** 200; 1 mission-view page GET, 1 server hit; direct owner probe 200.
- **Signed-in non-owner** (row/account/session created by the real runtime services): Settings →
  V7 Mission Control shows the owner-only blocked note
  (`data-v7m-owner-only-blocked="1"`: "This account is signed in but is not the instance
  owner… no request was sent."), `data-v7mt-*` nodes 0, **0** mission-view page requests, **0**
  server mission-view hits during that session. Direct non-owner route probe **403**
  `authz/route-not-wired`.
- **Signed-out** browser context: sign-in landing only, **0** mission-view page requests;
  direct route probe **401** `auth/not-signed-in`.

## Negative control (separate runtime, separate evidence)

`reports/evidence/merge-train-mission-ui-real-r238/negative-control.json` (`ok:true`): a second
temp runtime installs a **server-level 404** for the mission-view path (no Playwright route; the
main evidence runtime has no such wrapper). The signed-in owner opens Settings and gets one
mission-view request → 404; the merge-train section shows its own error box
(`data-v7m-error="mergeTrainMission"`, kind `unsupported`, status `404`, "not supported by this
runtime (404)"), **no** view fields render and no candidate/seal IDs leak. `state` is `null`,
so the main `state === 'ready'` assertion is false — the main evidence assertions genuinely
fail if the real W826 route is absent/404. 0 page errors. This negative control is not mixed
into the main evidence.

## Commands and results

```bash
# new live suite (real route + negative control): 2 tests / 2 pass (~8.6s)
SHALL_W829_MERGE_TRAIN_UI_REAL_E2E=1 \
SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_SCREENSHOT_DIR=reports/evidence/merge-train-mission-ui-real-r238 \
SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_EVIDENCE=reports/evidence/merge-train-mission-ui-real-r238/live-smoke.json \
SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/merge-train-mission-ui-real-r238/negative-control.json \
node --test apps/local-runtime/test/w829-merge-train-mission-ui-real-live-e2e.test.js

# default (opt-in env unset): 2 tests / 0 pass / 2 skipped
node --test apps/local-runtime/test/w829-merge-train-mission-ui-real-live-e2e.test.js

# w827 pure (12) + w827 flow via v7-mission-ui (9) + w826 route (2): 23 tests / 23 pass
node --test apps/local-runtime/test/w827-merge-train-mission-ui.test.js \
  apps/local-runtime/test/v7-mission-ui.test.js \
  apps/local-runtime/test/w826-merge-train-mission-view-wiring.test.js

# W823 pure view projection: 31 tests / 31 pass
node --test packages/shall-product/test/mergeTrainMissionView.test.js

node scripts/secret-scan.mjs   # passed: 3371 tracked text files, 0 findings (current tree only)
git diff --check               # clean
```

## Evidence files (`reports/evidence/merge-train-mission-ui-real-r238/`)

- `live-smoke.json` — main evidence: requests, server hits, response digests, field-vs-UI
  checks, auth gate, screenshot digests, limits.
- `backend-view.json` — the actual captured 200 response envelope (`ok`, schema, full `view`).
- `desktop-1440-merge-train-view-real-en.png` — desktop EN at the top of the section
  (sha256 `e94bb9e5…30b220`).
- `desktop-1440-merge-train-view-real-rtl-ar.png` — desktop AR/RTL (`aa18d0c9…97614b`).
- `mobile-390-merge-train-view-real-rtl-ar.png` — mobile 390 AR/RTL (`1938e8d9…51f46d`).
- `desktop-1440-merge-train-non-owner-blocked.png` — signed-in non-owner blocked note, no view
  state (`170f0312…014a0`).
- `desktop-1440-merge-train-negative-control-404.png` — separate 404 negative-control UI.
- `negative-control.json` — separate negative-control evidence.

## Limits / remaining

- Headless Chromium 1440×900 desktop + 390×844 mobile viewport emulation only; no physical
  device, native WKWebView or screen-reader pass is claimed.
- Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port; seeded
  synthetic governed fixture with a test provider seam. No production/live data, no real git
  or CI run, no external network, no credentials or spend; no full L4.
- Read-only only: no review/run/delivery-evidence action is exercised or offered. No
  pin/R01 edits (these are not needed for this test/evidence/docs-only change).
- This does not claim an end-to-end real governed git delivery flow; W813/W820 cover those and
  the W826 route tests cover auth/query/method/no-write/negative-mode behaviour.
- Maybe remaining for the integrator: merge this branch; optional pin refresh is unaffected
  because no product file changed here.
