# V7.1 P0-05 — w359 integration fix slice: shared-resource conflict audit + release, real queueDigest, owner approval digest (SW-366)

**Status:** **BUILT · FIXTURE_TESTED — PARTIAL (integration fix slice; local git only).**
**Task:** SW-366 / P0-05 · **Branch:** `swarm/v7-p005-integration-fixes` · **Base:** `d45c8d2c9f28230f6c4a985366bf5022dac71c52`
**Worktree:** `.worktrees/worker-366-integration-fixes` · **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 (Darwin)

**Directives/existing evidence read:** `docs/implementation/workstreams/v7-p005-integration-queue-runtime.md` (w359 F1/F2/G1), `docs/implementation/workstreams/v7-p001-integration.md`, `docs/implementation/workstreams/v7-p005-integration-queue.md`, `packages/shall-product/src/integrationQueue.js`, `apps/local-runtime/src/lifecycleIntegration.js`, the owner integration routes in `app.js`, `apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js`, `apps/local-runtime/test/v7-p001-integration.test.js`.

> **Verdict for the Lead:** all three w359 findings are addressed inside the existing P0-05 local integration slice. A shared-resource conflict is now a **durable blocked outcome** (candidate diagnostic + `candidate_conflict` queue event + correlation-linked `integration_blocked` lifecycle event) instead of a thrown 409; the status view returns the real deterministic `integrationQueueDigest`; an owner-only confirmed `release-resources` route frees an integrated holder's holds; and an **opt-in** integration-specific single-use owner approval digest binds candidate/base/changed files/checks, is consumed in the same persisted write as the claim (before any git operation), and is audited. The approval gate is **DEFAULT OFF** (`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1` / `v7RequireIntegrationApproval: true`); default-off behavior is still owner-authenticated integrate. No migration, no pure-queue change, no `v3-client`, no push.

## 1. Scope (files changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/lifecycleIntegration.js` | **modified** — F1 resource-conflict blocked outcome via the pure `integrateCandidate` path; F2 `integrationQueueDigest`; G1 `approve` + digest-bound single-use approval validation/consumption; `releaseResources`; additive `approvals`/`audit` records and optional `binding.approval`; status exposes `queueDigest`, `approvalDigest`, `approval`, `approvalRequired`, `audit`. |
| `apps/local-runtime/src/app.js` | **modified** — `v7RequireIntegrationApproval` createApp option/env (`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL === '1'`, default OFF); passes `requireApproval` to the adapter; adds owner-only `POST .../integration/approve` and `POST .../integration/release-resources` routes (kept app.js under its 16,277-line shrink budget: 16,276 lines). |
| `apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js` | **modified only in the w359 defect-assertion block** (Lead-confirmed): F2 now asserts a real/stable/changeable `queueDigest`; F1 block now asserts the durable blocked diagnostic/events, the confirmed owner-only release path, and the requeued-candidate retry. All other w359 assertions/negative controls are intact. |
| `apps/local-runtime/test/v7-p005-integration-fixes.test.js` | **NEW** — 3 FIXTURE_TESTED runtime tests (below). |
| `docs/implementation/workstreams/v7-p005-integration-fixes.md` | **NEW** — this handoff. |

No change to `packages/shall-product/src/integrationQueue.js` (pure queue already had `integrateCandidate`'s shared-resource blocked outcome and `releaseCandidateResources`), no migration/table, no `lifecycleRuntime.js`, no UI/`v3-client`, no package/lockfile. The only additive persistence is JSON inside the existing `v7.lifecycle.integration.state` settings row.

## 2. F1 — durable shared-resource conflict + owner release

### 2.1 Conflict is a blocked outcome, not a thrown 409

Previously `integrate` pre-claimed via `claimCandidate`, which throws `integration_queue/resource_conflict` before any state is saved. Now the adapter catches that specific error from the pre-claim, leaves the pure state untouched (no claim, no attempt increment, no workspace), and calls the existing pure `integrateCandidate` resource pre-check, which returns its designed `outcome.status: 'blocked'`, `kind: 'shared_resource_conflict'` and:

- candidate becomes `status: 'conflict'` with `candidate.conflict = { code: 'shared_resource_conflict', message, candidateId, candidateSha, baseSha, at, targetBranchUnchanged: true, ownerEditsPreserved: true, resources: [{resourceKey, holderCandidateId, holderStatus, holderCandidateSha, acquiredAt, ownershipToken}], diagnostics: [{code:'shared_resource_held', resourceKey, holderCandidateId, holderStatus}], resolution: { status: 'blocked_awaiting_owner', choices: [owner_repair_and_requeue, reject_candidate, leave_blocked] } }`;
- a `candidate_conflict` queue event with `code: 'shared_resource_conflict'`, `baseSha`, `candidateSha`, `integratedSha: null`, `failedChecks: []`, `releasedResourceKeys: []`, `requiredChoices`;
- HTTP **200** with `integrationStatus: 'blocked'`, `outcome` (same shape as rebase/merge/combined-check blocks), `workspaceDisposed: true`; the target ref/base/worktree/unrelated queue state/active writer lease are untouched (owner may release the lease with the normal lease route);
- a lifecycle `integration_blocked` event through `recordIntegrationAttempt` with `code: 'shared_resource_conflict'`, `message`, `resources`, `resourceKeys`, `resolution`, `diagnostic`, candidate/base SHAs, and the run's `correlationId` (plus `integration.lastOutcome`). `doc.queue` is saved before the event.

**No `candidate_claimed` event / no attempt increment is deliberate:** the pure core blocks a shared-resource conflict *before* claiming (design §7/§8), so nothing was claimed. A caller must not treat the blocked 200 as delivery: `integrationStatus !== 'integrated'`, no `integratedSha`, no `integration_delivered`, lifecycle stays `ready_for_integration` with `delivery: null`. The writer lease remains held by the current writer token until the owner releases it via the existing `lease` route.

### 2.2 Owner-only, confirmed `release-resources`

Route: `POST /api/v1/v7/lifecycle/runs/:runId/integration/release-resources`
Body: `{ confirm: true, reason?: <=500 chars }` (unknown fields rejected). It is behind the central auth gate and `requireOwner`; **scope is exactly the run's bound candidate** — a `candidateId` in the body is rejected (`integration/invalid-body-field`), so it cannot be redirected to another candidate.

- calls the pure `releaseCandidateResources(state, {repository,targetBranch,candidateId, now, reason})` — releases all of that candidate's holds; appends the pure `candidate_resources_released` queue event (`candidateId`, `resourceKeys`, `reason`);
- when something was released, appends `doc.audit` entry `integration_resources_released` with `runId`, `correlationId`, `candidateId`, `resourceKeys`, `reason`, `actorUserId`, then saves the queue + audit in one settings write;
- returns `released: string[]` (plus `releasedResourceKeys`), idempotent no-op (`released: []`, no state/audit write) when nothing is held;
- allowed after delivery (an integrated candidate keeps holding its declared resources by design) and for non-integrating candidates; the pure core refuses while the candidate is `integrating` (`integration_queue/candidate_integrating`, 409) with no state change;
- missing `confirm:true` → 400 `integration/confirmation-required`; signed-out 401; verified non-owner 403; `run.stop` refused 409; unbound run 409 `integration/not-enqueued`.

### 2.3 Path out of blocked

After the owner releases the integrated holder's resource (or the holder is otherwise requeued/rejected respecting pure rules), the blocked consumer is `conflict` and cannot silently retry (`integration/candidate-blocked`); the owner explicitly `requeue`s it, then a normal `integrate` with the still-valid lease token rebases it on the current target base, re-runs the run's + accumulated real combined checks, and can deliver. This is asserted end-to-end in test 1 (a different-file candidate D rebases onto delivered C, both checks pass, D integrates and holds the released resource).

## 3. F2 — real `integrationQueueDigest`

`buildStatus` imports the pure `integrationQueueDigest` and returns `queueDigest: integrationQueueDigest(doc.queue)` for bound **and** unbound run status views (the deterministic whole persisted integration queue state — exactly what the pure snapshot exposes, so it can be compared/digested directly). Observed:

- is `sha256:<64 hex>` after enqueue and equals `integrationQueueDigest(persistedQueueState)`;
- changes after enqueue → integrate, after a shared-resource conflict, after a release, after requeue/delivery;
- is identical across an idempotent delivery replay and across status reads.

## 4. G1 — integration-specific owner approval digest (opt-in, default OFF)

### 4.1 Gate

- createApp option **`v7RequireIntegrationApproval`** or env **`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1`** → adapter `requireApproval: true`.
- **Default OFF** preserves the existing owner-authenticated integrate contract and all prior tests/callers. When OFF, status still exposes the digest and `approvalRequired: false`; approving/consuming is still supported if an `approvalId` is supplied, and a supplied `approvalId` is always validated (never silently ignored).
- When ON, `integrate` requires an unexpired single-use approval bound to the exact current digest, else 409 `integration/approval-required` with `details.digest`.

### 4.2 Approval route

`POST /api/v1/v7/lifecycle/runs/:runId/integration/approve` (owner-only, central auth gate)
Body: `{ confirm: true, ttlMs?, reason?, expectedDigest? }`; `ttlMs` default 15 min, max 24 h; `expectedDigest` if supplied must equal the current digest (409 `integration/approval-digest-mismatch` otherwise). Only a `ready_for_integration` run with a bound, **queued** candidate can be approved (`integration/candidate-not-approvable`, `integration/not-enqueued`, `integration/run-not-ready`, `integration/already-delivered`).

Issuing an approval supersedes the run's previous unconsumed, non-superseded approval (`supersededAt`), so only one live approval exists per run. The response includes `approvalId`, `digest`, `issuedAt`, `expiresAt`, `approval` (candidate/base/changed files/required check names, `issuedBy`, `consumedAt: null`) and the status view. A `doc.audit` entry `integration_approval_issued` records run/correlation/candidate/approval/digest/expiry/superseded ids/actor.

### 4.3 Digest input (canonical sorted-key JSON, SHA-256, prefix `sha256:`)

Schema `shall.v7Lifecycle.integration.approval.v1`, over: `runId`, `candidateId`, `candidateSha`, `candidateBaseSha`, `targetBaseSha` (persisted target queue base), `repository`, `targetBranch`, `changedFiles` (sorted), `requiredChecks` (sorted `{name, argv, expectExitCode}` — this run's declared checks merged with all previously accumulated checks for the same target), and the reviewed `bundle` (`{name, sha256}` sorted). The digest is exposed as `status.approvalDigest` and recomputed at integrate time immediately before claim. Test 2 proves each of candidate SHA, candidate base, target base, changed files, required checks and reviewed bundle changes the digest.

### 4.4 Consumption / validation order

In `integrate`, after lease/writer/dirty-target/base-drift/candidate-bundle guards and immediately before the claim, the reported digest is recomputed. If an `approvalId` is supplied: missing (`integration/approval-not-found`), wrong run/candidate (`integration/approval-wrong-scope`), consumed (`integration/approval-consumed`), superseded (`integration/approval-superseded`), expired at `at >= expiresAt` (`integration/approval-expired`), or digest mismatch (`integration/approval-stale`, with `approvedDigest`/`digest`) all fail 409 **without** claim/workspace/ref/queue/lifecycle mutation. A valid unconsumed approval is marked `consumedAt`/`consumedBy` and stored on `doc.bindings[runId].approval` in the **same saveDoc as the persisted claim state**, before any git operation; the lifecycle `integration_integrating` event includes `approval: {approvalId, digest}`; `doc.audit` gets `integration_approval_consumed` with the run correlation id and actor.

Crash-resume: the same candidate/token/writer resuming an already-approved `integrating` claim with the same consumed approval id is allowed (it is the same consumed attempt, not a new consumption). After an owner lease release → requeue, or any new claim, the consumed approval is rejected (`integration/approval-consumed`) and a fresh approval is required. Idempotent delivery replay returns the existing integrated result without re-consuming or mutating, as before.

## 5. Persistence (no migration)

Existing row `workforce_settings.key = 'v7.lifecycle.integration.state'`, existing schema/version unchanged. Purely additive object fields, tolerated missing on old docs: `doc.approvals` (map approvalId → approval record), `doc.audit` (append-only up to 2,000 records, run/correlation-carrying approval/release decisions; queue state transitions stay in the pure queue `events`), optional `doc.bindings[runId].approval` (consumed approval ref). Status returns run-scoped `audit` (last 100), latest `approval`, current `approvalDigest`, `approvalRequired`, and `queueDigest`.

## 6. Tests / observed results (this worktree)

Run in `apps/local-runtime` unless noted.

| Command | Observed |
|---|---|
| `node --test --test-reporter=spec test/v7-p005-integration-fixes.test.js` (NEW) | **3 tests / 3 pass / 0 fail** (~36.4 s) |
| `node --test --test-reporter=spec test/v7-p005-integration-queue-runtime.test.js` (w359, defect assertions minimally updated) | **3 tests / 3 pass / 0 fail** (~51.4 s) |
| `node --test --test-reporter=spec test/v7-p001-integration.test.js` | **4 tests / 4 pass / 0 fail** (~70.8 s) — gate OFF legacy contract unchanged |
| `node --test test/v7-p005-integration-queue-runtime.test.js` + new file + `test/v7-p001-integration.test.js` + `packages/shall-product/test/integrationQueue.test.js` + `test/v7-p108-lifecycle-evidence-gate.test.js` + `test/v7-p002-mission-extraction.test.js` | all pass (pure queue 14, p108-lifecycle-evidence-gate 14, mission extraction 7) |
| Root `npm test` final rerun | **exit 1** — 26 workspace summaries, aggregate **3640 tests / 3578 pass / 4 fail / 58 skipped**; local-runtime **1618 / 1558 pass / 4 fail / 56 skipped**; all 4 failures are the untouched, pre-existing boundary-validation file (see §6.1) |
| `npm run secret-scan` (after staging the scoped files) | **exit 0** — `secret scan passed: 1621 tracked text files, 0 findings (current tree only)` |

### 6.1 Full suite / secret scan / baseline note

- **Root `npm test` first run:** exit 1. Failures: 4 pre-existing `test/v7-boundary-independent-validation.test.js` failures + 1 `v6.4 owner migration` `fetch ECONNRESET` flake (passes alone: 14/14) + 1 `v7-p002-mission-extraction` app.js line-budget failure caused by my initial 9 added app.js lines. I compressed the app.js additions to **16,276 lines (<16,277)**; mission-extraction alone now **7/7 pass**. I re-ran the **baseline boundary file with my tracked edits stashed at d45c8d2**: still **20 tests / 16 pass / 4 fail** (same four), then restored the stash — so those four are pre-existing on the base, not introduced here.
- **Final root `npm test` rerun after the app.js compression:** **exit 1**, 26 workspace summaries, aggregate **3640 tests / 3578 pass / 4 fail / 58 skipped**; the only failures are the 4 pre-existing `test/v7-boundary-independent-validation.test.js` tests listed above (no failure in any touched file/slice). local-runtime workspace alone: **1618 tests / 1558 pass / 4 fail / 56 skipped**. The previously seen `v6.4 owner migration` `fetch failed / ECONNRESET` did not recur in the final rerun (and passed alone 14/14 when observed). New SW-366 tests (3), updated w359 tests (3) and v7-p001-integration (4) all show ✔ in the full run. The suite rewrote only the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` snapshot; it was restored to HEAD and is not in the change.
- **Secret scan:** run after staging the five scoped files → `npm run secret-scan` exit 0: `secret scan passed: 1621 tracked text files, 0 findings (current tree only)`.

## 7. Honest limits / what this is NOT

1. **Approval gate is opt-in and default OFF.** Enforcement only exists when `SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1` or the createApp option is true. With it OFF the effective authorization remains the existing owner-authenticated integrate + lifecycle Run authorization. Enabling it changes the contract for callers (must approve + send `approvalId`). No new UI/v3-client shows/collects approvals; only the owner JSON route/status exists.
2. **Approval store is local JSON, not a signed/tamper-evident ledger.** Any DB writer can alter it; `issuedBy`/`consumedBy` are audit fields, not cryptographic signatures. No P0-03 policy engine/ledger integration.
3. **One approval per claim.** Consumption happens with the persisted claim (before git work). A later lease release/requeue or base-drift-requeue requires a fresh approval; the digest changes on base/check/candidate change. Crash resuming the exact in-flight claim with the same token/writer/approved approval id is permitted as the same attempt. Delivery replay is the existing idempotent read-back.
4. **Approval covers the pre-rebase candidate + current target base**; a rebase inside `integrateCandidate` produces a new candidate SHA on that exact approved base (content otherwise identical candidate patch). The digest is not recomputed over the post-rebase SHA mid-attempt.
5. **Release-resources releases all holds of that run's bound candidate only** (no subset selector, no cross-run candidateId override); confirmation is `confirm:true` + optional reason. No automatic post-delivery release/timer. Holding resource scope/owner rules are the pure queue's.
6. **F1 behavior change:** shared-resource conflict now returns **200 blocked** (like rebase/merge/combined-check conflicts) instead of 409. A resource-blocked candidate is never claimed (attempts unchanged, no `candidate_claimed`); the writer lease stays until explicitly released. The w359 test's defect assertions were updated accordingly per Lead.
7. **`queueDigest` is the whole pure integration state digest**, not a per-target-only digest (the pure function's contract); it therefore reflects changes to any target queue in the same settings doc.
8. Still local-only real git: temp SQLite loops through the existing migrations, loopback IdP, deterministic scripted local model, real `git`/`node --test` child processes; no provider/LLM claim, no push/PR/external CI. Pre-existing limits (single process, no mid-check heartbeat, no cross-process CAS, no rollback) remain.
9. **Pre-existing base failures:** the untouched `v7-boundary-independent-validation.test.js` fails 4 tests at d45c8d2 as well (see §6.1). Not fixed here (outside scope) and not claimed green.

## 8. Rollback

All changes are additive within the listed files. Revert `lifecycleIntegration.js` and `app.js` (option/`requireApproval` pass-through, two route registrations), restore the w359 test defect block, delete the new test and this doc. Persisted `approvals`/`audit`/`binding.approval`/`approvalId` fields are inert unknown JSON for the old code (loadDoc ignores extras); no schema/table to undo. Delivered local refs remain ordinary git commits. `packages/shall-product/src/integrationQueue.js` is unchanged.
