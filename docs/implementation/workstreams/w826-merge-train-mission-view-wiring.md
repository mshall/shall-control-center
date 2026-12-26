# W826 — Merge-train Mission Control view: owner read route + server-derived inputs

**Status:** BUILT · FIXTURE_TESTED — new owner-only read route wired; 2 new synthetic
e2e tests pass; focused W805/W808/W813/W821/W787/W823 regressions pass.
**Task:** `WIRE-MERGE-TRAIN-MISSION-VIEW-BACKEND` P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w826-mission-view-wire` · **Branch:** `swarm/wire-merge-train-mission-view-backend` ·
**Base HEAD:** `e3d06c62` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic temp SQLite + loopback IdP only; no full L4; no pins/R01 edits; no `v3-client.js` edit.

**Files changed (4 source + 1 new test + this doc):**

- `apps/local-runtime/src/lifecycleIntegration.js` — new read-only
  `mergeTrainMissionView({ actor })` method (owner check, explicit-now composition, safe
  server-derived inputs); original `mergeTrainStatus()` unchanged.
- `apps/local-runtime/src/mergeTrainProviderRoutes.js` — new
  `registerMergeTrainMissionViewRoute(app, { integration, actorFor, errorFor })` registrar.
- `apps/local-runtime/src/app.js` — same-line import + registrar call (line count stays
  exactly **16148**; no direct static route added; original merge-train route literals untouched).
- `packages/shall-product/src/index.js` — additive `export * from './mergeTrainMissionView.js'`
  (W827 may import `buildMergeTrainMissionView` from the package root or just use the route).
- `apps/local-runtime/test/w826-merge-train-mission-view-wiring.test.js` — new 2-test e2e.
- this document.

---

## 1. Route contract

`GET /api/v1/v7/local-ci/merge-train/mission-view`

| property | behaviour |
|---|---|
| auth | existing central `/api/v1/v7/local-ci/` owner-only branch (signed-out **401** `auth/not-signed-in`; signed-in non-owner **403** `authz/route-not-wired`) + handler re-checks the verified owner actor from `v7LcActor(c)` (never the body) |
| method | **GET only** — POST/PUT/PATCH/DELETE are not registered → **404** (owner); the shared central gate still answers 401/403 for anon/non-owner first |
| query | **strict**: any query string → **400** `{error, code:'merge_train/unknown_query'}`; the raw query value is never echoed |
| request body | not read; none accepted by contract |
| cache | `cache-control: no-store` (set at handler entry, also on the 400/403 handler responses) |
| success 200 | `{ ok:true, schema:'shall.missionControl.mergeTrainView.v1', view }` where `schema === MERGE_TRAIN_MISSION_VIEW_SCHEMA` and `view` is the frozen `buildMergeTrainMissionView` output |
| effects | none: no write, no body, no network, no filesystem side effect; only reads the persisted integration doc + lifecycle run docs |
| clock | `options.now = nowIso()` from the same injected `now` closure as `v7NowFn` (`createApp({ v7Now })`); `view.now` is that explicit ISO time and all TTL math uses it (test asserts exact `ttlRemainingMs`) |

The original `GET /api/v1/v7/local-ci/merge-train/status` is **unchanged** and remains
back-compatible/token-free. Per-candidate branch, pending seals and verdicts are supplied only
to the view's private copy of the status.

## 2. Server-derived optional inputs (why the view is honest/complete)

`mergeTrainMissionView({ actor })` in `lifecycleIntegration.js`:

1. **Pending seals** — only when `doc.mergeTrainDeliveryPendingSeals` is a persisted array.
   Whitelisted structural fields only: `schema`, `pendingId`, `status`, `trainId`, `round`,
   `candidateId`, `runId`, `appliedCommitSha`, `appliedTreeHash`, `parentSha`,
   `sourceCommitSha`, `sourceTreeHash`, `queueDigestBefore`, `gateCapturedAt`,
   `authorizationExpiresAt`, `authorizationApprovedAt`.
   Never copied: `options`, `checks`, `criterionChecks`, `authorizationId`, `reviewAuthorizationId`,
   `actorUserId`, policy/config digests, `suiteId`, `ciLogDigest`, tokens. Non-record entries
   become `null` (still counted + `invalid` by the pure validator).
   Absent field ⇒ view stays `pendingSeals.exposed:false / state:'unavailable' / count:null`
   (`pending_seals_not_exposed`) — never a fake zero.
2. **Per-candidate branch** — for each status queue candidate, look up `doc.bindings` by
   `candidateId` (requires matching `repository` + `targetBranch`), read the persisted lifecycle
   run `prDraft.branch ?? execution.branch` via `lifecycle.getRun(runId)`, and add it as the
   additive `candidate.branch` on the private status copy. Only a persisted non-empty string is
   used; no `lifecycle/<candidateId>` (or any other) synthetic branch is invented; no binding /
   no persisted branch ⇒ `branch:null` (UI should show `targetBranch`).
3. **Run summaries / evidenceGate verdicts** — from `lastRun.candidates` where
   `disposition` is `merged` or `isolated`, plus `lastRun.delivered` / `deliveryPending` run ids.
   Unique, sorted, capped at `MERGE_TRAIN_MISSION_VIEW_LIMITS.maxRunSummaries` (50). For each
   run id only a readable persisted lifecycle doc (`lifecycle.getRun`) counts: the summary is
   `{ runId, evidenceGate:{ verdict } }` (verdict whitelisted `/^[a-z][a-z0-9_-]*$/`, ≤64 chars)
   or `evidenceGate:null` when that run has no persisted verdict (→ `not_evaluated`). No readable
   persisted doc at all ⇒ `runSummaries` is omitted ⇒ the pure view keeps
   `evidenceGate.state:'unavailable'` + the info alert — never an assumed pass.
   The test seeds an unreferenced run with verdict `fail` and proves it is **not** counted.

All bounds still belong to the pure W823 module (`maxSeals 50`, `maxRunSummaries 50`,
`maxInputBytes 512 KiB` fail-closed status_oversized, etc.). Its output is deep-frozen and the
view is `readOnly:true, actionsAvailable:false`.

## 3. Tests (new file)

`apps/local-runtime/test/w826-merge-train-mission-view-wiring.test.js` — 2 tests:

1. **Auth + governed seeded view e2e** (loopback IdP, temp SQLite, no real git):
   anon 401; signed-in non-owner 403 (even with a query); owner 200; `no-store`; envelope/schema;
   seeded governed fixture via the real pure queue functions + persisted integration doc and
   lifecycle docs: exact queue digest/counts; branches from persisted runs
   (`feature/w826-merged`, `feature/w826-iso`) and `null` for an unbound candidate;
   composed-review TTL from injected now; pendingSeals count 2 / valid 1 / invalid 1 with
   structural validation codes; lastRun counts + evidenceGate `pass 1 / not_evaluated 1` (the
   unreferenced `fail` is excluded); alerts/blockers from the real data; no raw sentinel/
   fencing token/options/checks/criterionChecks/actorUserId in the response; original GET
   status unchanged; strict query 400 (no echo) for several params; owner POST/PUT/PATCH/DELETE
   404; deterministic repeat; SQLite footprint unchanged (counts + workforce_settings digest;
   the shared session resolver's `last_seen_at` update is excluded).
2. **Honesty modes**: default governed + no provider → `provider_missing` critical alert +
   `provider_unconfigured` blocker with `missingProducers:['admission','ciRunner','gateInputFor']`
   and missing/count-null pendingSeals; explicit `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat`
   → `governed_compat_mode` warning, `lifecycleEvidenceCompat:true`, deliveryEvidence
   `not_required`, no delivery-evidence blocker, w781 gate still as reported; a lastRun that
   references a non-existent lifecycle run → `evidenceGate.state:'unavailable'` with zero
   verdict counts (no fabricated pass) and missing pendingSeals stays unavailable.

Commands run (all in this worktree):

```bash
node --test apps/local-runtime/test/w826-merge-train-mission-view-wiring.test.js
# 2 tests / 2 pass
node --test packages/shall-product/test/mergeTrainMissionView.test.js \
  apps/local-runtime/test/w805-merge-train-routes-app.test.js \
  apps/local-runtime/test/w787-local-ci-merge-gate-wiring.test.js
# 44 tests / 44 pass
node --test apps/local-runtime/test/w805-merge-train-runtime.test.js \
  apps/local-runtime/test/w808-merge-train-provider.test.js \
  apps/local-runtime/test/w808-merge-train-provider-app.test.js
# 19 tests / 19 pass
node --test apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js \
  apps/local-runtime/test/w813-merge-train-governed-evidence.test.js \
  apps/local-runtime/test/w820-governed-merge-train-audit.test.js
# 17 tests / 17 pass (includes the W821 F1/F2/F3 audit-fix coverage)
node --test apps/local-runtime/test/w822-context-backup-extraction.test.js \
  apps/local-runtime/test/w815-game-studio-extraction.test.js \
  apps/local-runtime/test/w817-previews-extraction.test.js \
  apps/local-runtime/test/v7-routing-team-extraction.test.js
# all pass — app.js line-count/direct-route/effective-route digests unchanged
node scripts/secret-scan.mjs
git diff --check
```

**Pin note (not edited, per no pins/R01 scope):** `app.js` content changed (same 16148 lines), so
the historical app-sha assertions in `v7-help-pwr-v144.test.js` (2 tests) and
`v10-help-pwr-v145-independent.test.js` (2 tests) still expect the previous sha
`c7e429d428d7e9df8401cb37db9fd3eb347e6d91a068cf64cee9b6c0dc4223df`; all 4 fail only on that sha
(actual new sha in the commit report). Extraction route/line pins pass unchanged. The integrator's
pin-refresh step should update those sha pins.

## 4. Remaining work / limits

- **UI wiring is w827 (separate):** read `GET …/merge-train/mission-view` and render
  `body.view` read-only (alerts/blockers, pendingSeals states, lastRun/evidenceGate verdicts,
  candidate branch or fallback `targetBranch`). No `v3-client.js`/UI change here.
- Pending-seal validation is **structural only** — not "safe to reconcile"; the server still
  verifies real git tree/parent/ancestry + policy/config/review bindings at delivery.
- No live target-tip/git verification in the view; no fabricated progress/percent/ETA.
- Full L4 and pin/R01 refresh are out of scope (no pins/R01 edited). No real git flow is needed
  for the new tests (synthetic persisted fixtures); real governed flows remain covered by the
  focused W808/W813/W820(W821) tests above.
