# W805 — Integration Queue ↔ Local Merge Train runtime wiring

**Status:** BUILT · FIXTURE_TESTED (real temp git + real pure integration queue +
real lifecycle runtime/integration service on temp SQLite + real w781 gate/store
+ loopback IdP; a **trusted server-side provider is injected in tests**).
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/wire-merge-train-runtime` · **Base HEAD:** `bb5af912`.
**Worker:** `w805-wire-merge-train` · **Date:** 2026-12-26 · **Mode:** local-only (no push/PR/fetch/network/credentials/provider/full L4).
**Files changed:** `apps/local-runtime/src/lifecycleIntegration.js`, `apps/local-runtime/src/app.js`; new tests `apps/local-runtime/test/w805-merge-train-runtime.test.js` (10) and `apps/local-runtime/test/w805-merge-train-routes-app.test.js` (1); this document. No pins/R01 edits, no migration, no adapter/queue/gate edits.

---

## 1. What is now wired

### 1.1 Lifecycle service — `createV7LifecycleIntegration().runLocalMergeTrain(body, { actor })`

* Loads the **persisted** `v7.lifecycle.integration.state` doc (`doc.queue`), the same
  pure queue snapshot the w802 adapter consumes.
* Resolves the target repo root/canonical repository exactly like `enqueue`
  (realpath, `rev-parse --show-toplevel == repoRoot`, `normalizeRepository`,
  `normalizeTargetBranch`), requires the target queue to exist and asserts the
  **current writer lease** (`assertQueueWriterAuthority`) before the train runs.
* Calls `runIntegrationQueueMergeTrain` (w802) → `runLocalMergeTrain` (real git,
  real composed commits, injected CI, real w781 `evaluateLocalCIMergeGate` through
  `integrateLocalCICandidate`, TOCTOU re-check, FF/CAS ref update) →
  `applyIntegrationQueueMergeTrainOutcome` (real pure queue transitions).
* Re-verifies trusted git facts before delivering: the queue's integrated SHA equals
  the train's `appliedCommitSha`, the composed commit exists, its tree equals the
  attested train tree, and it is contained by the observed target tip.
* **Persists the returned queue state atomically** with the merged bindings, target
  checks and a bounded sanitised audit entry in ONE
  `workforce_settings['v7.lifecycle.integration.state']` upsert. The doc
  schema/version are unchanged. Additive fields only:
  `doc.mergeTrain` (last-run summary, bounded) and
  `doc.bindings[runId].mergeTrain` (`schema`,`trainId`,`round`,`appliedCommitSha`,
  `mergedSha`,`gateBindingDigest`,`trainTipShaAfter`,`observedTargetTipSha`,`queueDigestAfter`).
* **Projects merged candidates onto lifecycle delivery**: for every merged lifecycle
  candidate it calls `lifecycle.recordIntegrationDelivered(runId, { actor, delivery })`
  with the exact composed commit as `integratedSha`, the queue's projected
  `merge-train:ci` + `merge-train:local-ci-gate` checks and the applied base.
  When the queue rebased/re-composed a candidate (`stateCandidate.candidateSha`
  changed) it first records `integration_integrating` via
  `recordIntegrationAttempt` so the lifecycle doc's candidateSha/baseSha equal the
  queue's integrated record. It **never calls the per-candidate `integrate()`** for
  train candidates. Reconciliation loops over every integrated candidate so a
  crash between the queue write and the run delivery is repaired on replay.
* Adds `integration_blocked` lifecycle events (sanitised codes only, deduplicated
  per trainId/round) for isolated/deferred/invalid/incomplete candidates; skipped
  (already settled) candidates and merged candidates are untouched.
* `doc.targetChecks[target]` accumulates the merged runs' criterion checks (same as
  the single-candidate integrate path); queue `merge-train:*` checks are never
  written there (they are attestation-only projections).
* `mergeTrainStatus({ actor })` — owner-only read view: provider configured/missing,
  gate mode, `queueDigest`, per-queue candidates/status/base/sanitised writer lease
  (no ownership token), and `lastRun` summary.

Progress/race guard: a per-service `mergeTrainInFlight` boolean rejects a second
in-process train with `merge_train/in_progress`; after the awaited run the persisted
queue digest must still equal `outcome.queueDigestBefore` or the result is not
persisted (`merge_train/queue_changed_during_run`).

### 1.2 Owner-only HTTP routes (central auth gate, same branch as w787 Local CI)

| Method + path | Body / result |
|---|---|
| `POST /api/v1/v7/local-ci/merge-train/run` | Strict body **16 KiB**: exactly `{ repository, targetBranch, writerId, token }`. Unknown field → 400 `merge_train/invalid_body_field` (content-free message, no echo). Actor is always the verified session principal. Calls `runLocalMergeTrain`. |
| `GET /api/v1/v7/local-ci/merge-train/status` | Owner-only `mergeTrainStatus()`: configured/missing producers, queue digest, sanitised queue candidates/lease, `lastRun`. |

* Central auth gate already covers `/api/v1/v7/local-ci/*` (owner-only branch):
  signed-out **401**, signed-in non-owner **403**, cross-site/Origin fence **403**;
  handlers re-derive actor with `v7LcActor(c)`.
* Bodies: declared/actual > 16 KiB → 413 `local_ci/body_too_large`, invalid JSON →
  400 `merge_train/invalid_json`, non-object → 400. No arbitrary commands, policy,
  evidence, reviews, authorization, runner or writer override field exists; those are
  **server-side provider inputs only**.
* `createApp({ v7MergeTrainProvider })` passes a trusted provider into
  `createV7LifecycleIntegration({ mergeTrainProvider })`. Absent → fail closed.

### 1.3 Trusted server-side provider contract (`mergeTrainProvider`, never request data)

```js
{
  admission(ctx),        // required: function({candidate,queue,repository,targetBranch,runId,binding,run,actor}) -> facts|null
                         //           or a map keyed by candidateId
  ciRunner(ctx),         // required: deterministic local CI for the exact composed commit worktree
  gateInputFor(ctx),     // required: {evidenceSet, candidate?, requirements?} bound to ctx.commitSha/treeHash/baseSha/trainId
  policy?,               // optional: () => policy | policy; default localCIGateProvider.getPolicy()
  config?, commitDate?, beforeRefUpdate?, evidenceDir?, maxRounds?, keepWorktrees?,
  queueDepth?, resourceAvailability?, historicalFailureRates?, conflictProbability?, repoId?
}
```
`admission` receives the real lifecycle run/binding context added by the wrapper.
Nothing is defaulted: missing admission facts → planner deferral; missing
reviews/authorization → the real w781 gate rejects. No policy is invented.

### 1.4 Failure behaviour (all before any ref movement where possible)

| Condition | Code | Side effect |
|---|---|---|
| no provider / missing producer | 409 `merge_train/provider_unconfigured` + `details.missingProducers` (e.g. `['admission','ciRunner','gateInputFor']`) | none |
| no owner policy | 409 `merge_train/policy_missing` `{missingProducers:['owner_policy']}` | none |
| writer lease absent/wrong/expired | adapter/queue code e.g. `integration_queue_merge_train/writer_unauthorized`; **details stripped** so the current lease token is never echoed | none |
| governed IMM-02 evidence gate | 409 `merge_train/lifecycle_evidence_gate_precheck_unavailable` | none |
| invalid body | 400 `merge_train/invalid_body*`, 413 `local_ci/body_too_large`, 400 `merge_train/invalid_json` | none |
| CI fail | queue candidate `conflict` (`combined_check_failed`), no delivery, blocked event | target unchanged |
| w781 gate reject | queue candidate `conflict` (`local_ci_merge_gate_rejected`), no delivery, blocked event | target unchanged |
| compose conflict | conflict candidate isolated; other candidates may merge; only merged runs delivered | per-candidate |
| stale target during CI | stale round not mapped; fresh round re-plans on the raced tip; queue base = raced tip | per engine |
| replay after success | all candidates skipped; 0 CI/gate calls, same digest, same events; `idempotent:true` | none |

**The merge train is always w781-governed**: `runLocalMergeTrain` always calls
`integrateLocalCICandidate` with evidence + policy + requirements; the
`localCIMergeGateMode='compat'` single-candidate opt-out is not consulted by this
path (a train with a provider always goes through the w781 gate). The single
candidate `integrate()` path (w787) is untouched and still fails closed.

---

## 2. Tests (all real temp git, synthetic files; no network)

New: `apps/local-runtime/test/w805-merge-train-runtime.test.js` — 10 service tests:
happy 2-candidate train via persisted queue + delivery of both runs; replay
idempotency + no double delivery via single `integrate()`; w781 gate rejection
(empty evidence set) leaves ref unchanged / conflict / no delivery; deterministic
CI failure (`combined_check_failed`, no gate call); real cherry-pick conflict
partial merge; target race during CI → stale round then fresh round on raced tip;
missing provider + missing policy + governed IMM-02 precheck fail-closed; wrong
token/writer and strict-body validation with no token/sentinel echo.

New: `apps/local-runtime/test/w805-merge-train-routes-app.test.js` — 1 e2e app test
through `createApp` + loopback test IdP: anon 401, non-owner 403, CSRF/origin 403,
owner status, strict body/size, enqueue both runs (lease release between),
wrong-lease 409, no-policy 409, owner PUT policy through existing w787 route,
direct single-candidate `integrate` still governed/blocked (`evidence/missing`,
target unchanged), **POST merge-train route succeeds with injected trusted
provider**, target/queue/lifecycle delivery/bindings/audit verified, replay
idempotent, GET status, post-train single integrate cannot double-deliver.

Commands / results (worktree root, 2026-12-26):

```bash
node --test \
  apps/local-runtime/test/w805-merge-train-runtime.test.js \
  apps/local-runtime/test/w805-merge-train-routes-app.test.js \
  apps/local-runtime/test/integration-queue-merge-train-adapter.test.js \
  apps/local-runtime/test/w787-local-ci-merge-gate-wiring.test.js \
  apps/local-runtime/test/w787-local-ci-evidence-store.test.js
# 45 tests / 45 pass / 0 fail   (11 new + 17 adapter + 17 w787)
```
Also run clean: merge-train & related gate suites 86 pass (incl.
`localMergeTrain.test.js` 20 + `local-merge-train-real-git.test.js` 21 = 41);
w787 app route + lifecycle/goal suites 50 pass / 1 opt-in browser-E2E skip / 0 fail;
`app.test.js` 19, auth route/runtime/sessions 4/11/5, security matrix 11 → 50 pass;
goal evidence/policy 20 pass; `node scripts/secret-scan.mjs` 0 findings;
`git diff --check` clean.

---

## 3. Honest limits / remaining producers

1. **No production composed-candidate producer exists.** Default
   `createApp` has `v7MergeTrainProvider = null` → the route fails closed with
   `merge_train/provider_unconfigured` listing missing `admission`, `ciRunner`,
   `gateInputFor`. Tests inject a trusted provider via `createApp({ v7MergeTrainProvider })`.
   The still-missing owner producers are exactly: (a) admission facts derived from
   trusted owner review/eligibility records, (b) a real local CI runner for the
   composed disposable worktree, (c) `gateInputFor` sealing w781 evidence for
   `candidateId=mergeTrainId=trainId`, `commitSha=ctx.commitSha`, `treeHash`,
   `baseSha` with review/authorization receipts bound to that composed commit.
   The existing w787 evidence POST/policy store can hold such evidence but there is
   no pre-compose sealing flow for a not-yet-created composed commit; no
   `owner reviews composed candidate` UI/store exists. Nothing is fabricated.
2. **IMM-02 governed lifecycle delivery evidence-gate precheck is not available
   for composed commits.** `runLocalMergeTrain` fails closed with
   `merge_train/lifecycle_evidence_gate_precheck_unavailable` when
   `lifecycle.evidenceGatePolicy` is not `compat`, before any CI/ref movement.
   The w787 local CI gate itself stays governed (the train always calls the w781
   gate via `integrateLocalCICandidate`; `localCIMergeGateMode=compat` cannot be
   used to bypass the train gate). This is the same orthogonal compat setting the
   w787 single-candidate app test uses; governed delivery for trains needs a
   prospective-delivery gate check for composed commits (not built).
3. **`doc.delivery.integratedSha` per merged run = that candidate's applied composed
   commit** (not the final train tip). `recordIntegrationDelivered` forces
   `verifiedRefSha === integratedSha`; the real final target tip is verified as an
   ancestor and recorded in `binding.mergeTrain.trainTipShaAfter` /
   `observedTargetTipSha`. For a run whose composed commit is an ancestor (not the
   live tip), the single-candidate `integrate()` returns
   `integration/integrated-ref-mismatch`; it never re-runs CI or records a second
   delivery. Replay after success is an idempotent no-op.
4. **Crash window.** If the queue/ref persistence succeeds but a
   `recordIntegrationDelivered` call fails (e.g. run stopped concurrently), the
   queue stays integrated and the run stays ready; the result reports
   `deliveryPending`. A replay reconciles by delivering at the same applied SHA;
   no cross-store transaction is claimed. If another writer changes the persisted
   queue during the awaited train, the result is not persisted
   (`merge_train/queue_changed_during_run`); the ref may already have moved
   (same class as the adapter's documented crash window).
5. **Concurrency**: one in-process train at a time (`merge_train/in_progress`) plus
   the existing queue writer lease and git CAS; no cross-process lock beyond that.
6. **No candidate-subset body field**; the owner admission provider decides which
   queued candidates are admissible (returning null → `admission_missing` defer).
7. **No production UI, no scheduler, no pins/R01 refresh, no migration.** Additive
   JSON fields only. `mergeTrainStatus.lastRun` is the **last invocation** (so an
   idempotent replay shows empty `mergedCandidates` and `idempotent:true`); the
   first run response carries the merged candidates.
