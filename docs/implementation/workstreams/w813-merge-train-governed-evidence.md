# W813 — governed composed-delivery evidence for the Local Merge Train

**Status:** BUILT · FIXTURE_TESTED — real temp git repo, real `node --test` CI on the
composed disposable worktree, real lifecycle runtime/queue (temp SQLite), loopback
test IdP, **default `governed` IMM-02 lifecycle delivery evidence gate (no
`SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat`)**, w781 Local CI gate still governed.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/merge-train-governed-evidence` ·
**Base HEAD:** `45f42ad8` · **Worker:** `w813-composed-governed-evidence` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network,
synthetic temp git/loopback IdP/tests only, no full L4, no pins/R01 edits, **no `app.js` edit**.

**Files changed:**
`apps/local-runtime/src/mergeTrainDeliveryEvidence.js` (NEW pure helpers),
`apps/local-runtime/src/mergeTrainProviderRoutes.js` (owner route inside the existing
registrar), `apps/local-runtime/src/mergeTrainProviderRuntime.js` (trusted CI command
descriptor for the evidence workflow), `apps/local-runtime/src/lifecycleIntegration.js`
(owner workflow + prospective governed precheck + post-train seals), 
`apps/local-runtime/src/lifecycleRuntime.js` (read-only prospective composition override +
check names on `recordIntegrationAttempt`), 
`apps/local-runtime/test/w805-merge-train-runtime.test.js` (one assertion updated to the new
fail-closed code), new tests
`apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js` (3) and
`apps/local-runtime/test/w813-merge-train-governed-evidence.test.js` (3), this document.

**Extraction note:** the new route is registered inside the existing
`registerMergeTrainReviewRoute(app, { integration, actorFor, errorFor })` registrar, so
`app.js` is byte-unchanged. It sits under the same central owner-only
`/api/v1/v7/local-ci/` auth branch (anon 401, non-owner 403, CSRF/Origin fence 403) and uses
the shared strict 16 KiB `readMergeTrainBody` reader.

---

## 1. What became operational

Before W813 the default governed train failed with 409
`merge_train/lifecycle_evidence_gate_precheck_unavailable` before any CI. The blocker was
that the IMM-02 adapter needs a prospective *delivered* lifecycle doc with:

* composed `candidateSha` / `baseSha` (a train cherry-picks new commits; the persisted run
  still holds the pre-compose candidate),
* delivery checks named `criterion:<runId>:<taskId>:<criterionId>` matching the persisted
  post-train queue candidate's `integrated.checks`,
* `bindingFacts.dependencies` + `bindingFacts.dataset`,
* a mandatory negative control for **every** declared criterion,
* supplied test versions,
* and the post-train pure queue state to cross-check delivery.

W813 closes these with a real server-owned owner workflow + a pre-merge, pre-ref-move gate
evaluation on the prospective composed state. All inputs are derived from trusted server
facts or the ACTUAL measured CI result of the exact composed attempt; no request boolean,
verdict, command, argv, policy, reviewer or identity is accepted.

### 1.1 Owner delivery-evidence route

`POST /api/v1/v7/local-ci/merge-train/delivery-evidence` (registered in
`mergeTrainProviderRoutes.js`, no `app.js` change). Strict 16 KiB JSON body (exact
allowlist; unknown field → 400 `merge_train/invalid_body_field`, value never echoed):

```jsonc
{
  "repository": "/abs/local/git/root", "targetBranch": "main",
  "writerId": "<current queue writer>", "token": 7,       // current writer lease
  "confirm": true,
  "expectedQueueDigest": "sha256:<current integration queue digest>",
  "expectedReviewAuthorizationId": "mtrev_<live composed-review id>",
  "ttlMs": 1800000,                                         // optional, default 30m, max 24h
  "criteria": [                                            // EVERY declared TEST criterion
    { "runId": "lr_…", "taskId": "task-impl", "criterionId": "crit-tests", "commandId": "unit" }
  ],
  "negativeControls": [                                    // EVERY declared criterion (test + artifact)
    { "runId": "lr_…", "taskId": "task-impl", "criterionId": "crit-artifact-0", "commandId": "neg-a" }
  ]
}
```

* `commandId` must name a command in the **trusted, server-owned merge-train CI config**
  (`deliveryEvidenceConfig()` on the real provider). Request never supplies argv/commands.
* A criterion command's trusted `expectExitCode` must equal the criterion's declared
  expected exit code (default 0).
* Every declared test criterion of every queued lifecycle run must be mapped exactly once;
  unknown/duplicate/missing mappings are 400
  (`merge_train/delivery_evidence_{unknown_criterion,duplicate_mapping,incomplete_criteria}`).
* Every declared criterion (test **and** `artifact_sha256`) needs exactly one mandatory
  negative-control mapping (`…_missing_negative_control`). A negative-control CI command
  must be a registered trusted command with a **non-zero** expected exit code
  (`…_negative_control_expects_success`); otherwise it cannot actually fail.
* No `passed`, `allPassed`, `verdict`, `command`, `argv`, `policy`, `reviewer` or identity
  field exists. `explicit mapping` is the only caller decision: which trusted CI command
  exercises each predeclared criterion. Full automatic mapping from arbitrary acceptance
  criteria to CI commands is not claimed — the owner must give an honest explicit mapping
  (documented limit, never a claim that an unrun criterion passed).

The server persists an authorization record in the additive integration doc field
`mergeTrainDeliveryEvidenceAuthorizations[]` (bounded 25, live kept) + audit entry
`merge_train_delivery_evidence_approved`:

```jsonc
{ "schema": "shall.v7Lifecycle.mergeTrain.deliveryEvidence.v1",
  "authorizationId": "mtevd_<hex>", "actorUserId": "<verified owner>", "role": "owner",
  "repository": "…", "targetBranch": "main", "baseSha": "<live target tip>",
  "queueDigest": "sha256:…", "policyId": "…", "policyVersion": 1, "policyDigest": "sha256:…",
  "reviewAuthorizationId": "mtrev_…", "configDigest": "sha256:…", "suiteId": "…",
  "approvedAt": "…", "expiresAt": "…",
  "entries": [{ "candidateId": "…", "candidateSha": "…", "treeHash": "…",
                "candidateBaseSha": "…", "runId": "lr_…" }],
  "criteria": [{ "runId", "taskId", "criterionId", "commandId" }],
  "negativeControls": [{ "runId", "taskId", "criterionId", "commandId" }],
  "source": "owner-explicit-merge-train-delivery-evidence" }
```

It is bound to the exact queue digest, base, policy digest, live composed-review id,
candidate entries (candidate sha + git tree + runId), trusted CI config digest/suite,
verified owner, and TTL. Any change invalidates it (see §1.3/§1.5). The route returns the
authorization record so the owner can see exactly what was recorded. `GET …/merge-train/status`
adds `deliveryEvidence: { requiredForGovernedDelivery, latest: {authorizationId, reviewAuthorizationId,
queueDigest, baseSha, policyDigest, configDigest, approvedAt, expiresAt, candidateIds,
criterionMappingCount, negativeControlCount} }`.

### 1.2 Provider preflight (before ANY CI or ref work)

After the existing owner composed-review preflight, governed mode calls
`findActiveDeliveryEvidenceAuthorization` with the exact queue digest / live tip / policy
digest / composed-review id / config digest+suite / queued candidate entries / actor / now.
If no live authorization matches, the route fails **409
`merge_train/lifecycle_delivery_evidence_required`** with
`details.missingProducers: ['lifecycle_delivery_evidence_authorization']`,
`details.blockerCodes: [ … exact binding failure codes … ]` (e.g.
`delivery_evidence_authorization_missing`, `…_expired`, `…_queue_changed`,
`…_base_changed`, `…_policy_changed`, `…_review_changed`, `…_config_changed`,
`…_candidate_set_changed`, `…_candidate_changed`) and
`requiredAction: POST /api/v1/v7/local-ci/merge-train/delivery-evidence`. No CI, no gate
call, no ref movement. Explicit `compat` keeps the legacy path exactly (all W808 compat
tests pass unchanged).

If the trusted provider has no trusted CI command config (e.g. an injected W805 test
provider), governed fails closed **409 `merge_train/delivery_evidence_unavailable`**
`missingProducers: ['merge_train_delivery_evidence_config']` before CI/ref.

### 1.3 Gate-time derivation from the ACTUAL measured CI result (post-CI, pre-merge)

`gateInputFor` is wrapped: after the trusted CI runner measured the composed attempt and
before the w781 gate can move the ref, the wrapper derives (pure helper
`buildAttemptDeliveryEvidence` in `mergeTrainDeliveryEvidence.js`):

* **criterion checks** — for each declared test criterion, look up its mapped trusted CI
  command (`ciResult.commands[]`, exact id+category) and set `passed: true` only when
  `measured.pass === true && measured.status === 'pass' && measured.exitCode === criterion.expectedExitCode
  && !timedOut && !outputLimitExceeded`. A failed/missing/unmeasured command is `passed: false`
  (never skipped-as-pass) and/or an explicit derivation error.
  Check name = `criterion:<runId>:<taskId>:<criterionId>`.
* **negative controls** — for every declared criterion (artifact + test), the mapped
  trusted command's ACTUAL measured exit code becomes the outcome: non-zero → `'failed'`
  (required), zero → `'passed'` (gate rejects `negative_control_did_not_fail`), timeout →
  `'missing'`. They are mandatory declarations in the gate plan; a missing mapping fails
  derivation. They are not fabricated from a boolean.
* **test versions** — deterministic `merge-train-ci:<commandId>:sha256:<digest of the
  trusted command definition>` (from server config; not caller-supplied).
* **binding facts** — from the exact composed candidate tree the engine measured and the
  current policy/config hashes: `dependencies = {git:tree, merge-train:ci-config,
  merge-train:policy, merge-train:suite}`, `dataset = {git:tree, lifecycle:changed-files}`.
  `declaredChangedFiles` = the persisted lifecycle binding's changed files (the adapter
  still compares them to the actual integrated diff).
* **delivery checks** — the union the queue candidate will attest:
  `merge-train:ci` + `merge-train:local-ci-gate` + measured criterion checks.

For each applied entry in the attempt the wrapper builds the **prospective composed
candidate state**: candidate `candidateSha` (the queue candidate sha if no rebase occurred,
otherwise the applied composed commit), `baseSha = entry.parentSha`, `integratedSha =
entry.appliedCommitSha`, `integrated.checks = delivery checks`, updated binding
`candidateSha/baseSha/integratedSha/verifiedRefSha`, and the composed tree verified by real
git (`git rev-parse <appliedCommitSha>^{tree}` must equal the attested `appliedTreeHash` —
otherwise blocker `delivery_evidence_composed_tree_mismatch`). It then calls the unchanged
read-only `lifecycle.checkDeliveryEvidenceGate(runId, { delivery, evidenceGate, integrationState:
prospectiveState, prospective: {candidateSha, baseSha, checks} })` — the **same**
`evaluateLifecycleEvidenceGate` pure plan/evaluate path, with the new read-only
`prospective` override on the lifecycle runtime (candidateSha/baseSha/checks only; never
status, plan, evidence, receipts or delivery).

Any derivation error or gate blocker aborts `gateInputFor` (the engine isolates the
candidate at stage `gate_input` with detail `merge_train/governed_delivery_gate_blocked:<codes>`)
**before the w781 gate can move the ref**. No pass → no ref move.

### 1.4 After the real merge: same governed gate passes at delivery

Once the train returns with actual merged candidates, in the same integration-doc write:

1. A **delivery seal** (`mergeTrainDeliverySeals[]`, bounded 50, schema
   `shall.v7Lifecycle.mergeTrain.deliverySeal.v1`) is persisted for each merged candidate,
   bound to the actual `trainId` + round + appliedCommitSha + appliedTreeHash + parentSha
   + source commit/tree + queueDigestBefore/After + gateBindingDigest + measured checks +
   the exact gate options + CI log digest + authorization/review ids + actor.
2. The post-train pure queue candidate's `integrated.checks` is rebuilt (immutably) as the
   existing train checks + the measured criterion checks. The queue digest is recomputed
   and used consistently (lastRun summary / binding.mergeTrain.queueDigestAfter / audit /
   returned queueDigest).
3. `recordIntegrationAttempt` accepts a server-derived `checks` **names** array, so the
   prospective delivered lifecycle doc's `integration.checks` equals the union names (the
   unchanged adapter requires the integration check set == delivery check set == queue
   candidate integrated check set).
4. `recordIntegrationDelivered(runId, { actor, delivery: { …, checks: stateCandidate.integrated.checks },
   evidenceGate: seal.options })` runs the **same governed IMM-02 gate** again (same options,
   same delivery, now with the persisted post-train state) and passes before `doc.evidenceGate`
   is recorded. There is no bypass/oscillation: the pre-merge prospective evaluation and the
   final delivery evaluation use the same options/checks facts.
5. Idempotent replay keeps working: no queued candidates → preflight skips governed-evidence
   check → train does zero CI/ref work → already-delivered runs untouched; the persisted
   seals allow crash-window reconciliation to find the same options for an integrated-but-
   not-yet-delivered run.

### 1.5 Failure behaviour (all before any ref movement)

| Condition | Result |
|---|---|
| governed, no live delivery-evidence authorization | 409 `merge_train/lifecycle_delivery_evidence_required` + `missingProducers`, `blockerCodes`; no CI/ref |
| injected trusted provider with no trusted CI config | 409 `merge_train/delivery_evidence_unavailable` `missingProducers: ['merge_train_delivery_evidence_config']`; no CI/ref |
| authorization expired / queue digest changed / base changed / policy digest changed / review id changed / config digest changed / candidate sha-tree or set changed / actor changed | 409 `merge_train/lifecycle_delivery_evidence_required` with the exact `delivery_evidence_*` blocker code |
| review missing/stale (incl. policy change digest) | existing 409 `merge_train/composed_review_required` (review is checked first; also fails closed) |
| delivery-evidence body missing confirm / stale digest / wrong writer token / unknown field / >16 KiB / non-JSON / non-object | 400 `merge_train/confirmation_required` / 409 `merge_train/queue_changed_review_required` / 409 `…writer_unauthorized` (details stripped) / 400 `merge_train/invalid_body_field` / 413 `local_ci/body_too_large` / 400 `merge_train/invalid_json` / 400 `merge_train/invalid_body` |
| unknown criterion / duplicate mapping / incomplete test-criterion coverage / unknown command / command expectation mismatch / missing negative control / negative-control command expects success | 400 `merge_train/delivery_evidence_*` |
| mapped criterion's real CI command fails / exits wrong code | CI result fail → candidate isolated `ci_failed` (stage `ci`), no ref move for it, no delivery |
| negative-control trusted command unexpectedly exits 0 | real CI fails (expected non-zero exit) → candidate(s) isolated `ci_failed`, target unchanged, no delivery |
| composed tree attested ≠ real git tree of applied commit | pre-merge `gate_input_invalid` isolation detail `…delivery_evidence_composed_tree_mismatch`, no ref move |
| any prospective governed gate blocker (missing negative control outcome, failed criterion check, tampered/binding mismatch, wrong reviewer, etc.) | pre-merge `gate_input_invalid` isolation with `…governed_delivery_gate_blocked:<blockerCodes>`, no ref move |
| all governed gates pass | real merge → lifecycle `delivered` with `evidenceGate.verdict = 'pass'` (reportDigest stored) |

### 1.6 Existing contracts

* `mergeTrainProvider` contract fields unchanged (`admission`, `ciRunner`, `gateInputFor`,
  `policy`, optional `preflight`/`describe` + additive `deliveryEvidenceConfig()` used only
  by this workflow). W805 injected provider seam still wins over the default provider.
* W808 compat app/service tests pass unchanged (9 tests) because `compat` skips the W813
  governed path entirely and keeps the prior check/queue shapes.
* w781 Local CI gate stays governed always (`mergeTrainGate: 'w781-governed-always'`); no
  policy/evidence/requirement inputs were added to the run/review routes.
* `GET …/merge-train/status` is additive only.
* `app.js` is not edited; direct/effective route-table pins are unchanged
  (`v7-routing-team-extraction` 5/5 passes).

---

## 2. Tests

### New — `apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js` (3, pure)

1. mapping allowlist/coverage: unknown command/criterion, duplicate, incomplete test
   criteria, missing negative control, negative control that expects success, request
   `passed` boolean row field rejected; gate criterion id/check name construction.
2. authorization blockers: exact queue/base/policy/review/config/suite/actor/candidate
   set/candidate tree/TTL changes invalidate (`delivery_evidence_*` codes).
3. actual measured CI derivation: criterion check true only from measured exit code;
   measured failure → `passed:false`; unmeasured command → error + false; negative control
   outcome from measured exit (`failed` required; unexpected 0 → `passed` which the gate
   rejects); test version from trusted command digest; binding facts use exact tree/config/
   policy hashes; changed files declared from the lifecycle binding.

### New — `apps/local-runtime/test/w813-merge-train-governed-evidence.test.js` (3, REAL e2e via `createApp`)

No `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE` env is set (governed default). Real temp git,
real `node --test` CI on composed worktrees, real lifecycle/queue SQLite, loopback IdP,
real `createApp` default provider, real routes.

1. **Happy governed flow + fail-closed negatives**: asserted `evidenceGatePolicy === 'governed'`
   and `localCIMergeGateMode === 'governed'`; missing delivery evidence → 409
   `lifecycle_delivery_evidence_required` with blockerCodes before any ref move; route
   401/403/CSRF; 413 oversized; strict body injection (`allPassed`/`verdict`) → 400 no echo;
   missing confirm; stale digest; wrong token no details echo; unknown command/criterion;
   incomplete negative controls; review-id mismatch; valid mapping 200 (2 test criteria, 6
   negative controls, exact entries/review/queue digest); pure binding blockers for
   queue/base/policy/review/candidate-set/TTL; tampered persisted candidate tree → 409
   `delivery_evidence_candidate_changed` no ref move (then restored); policy change (v2)
   invalidates (409 review bound), restore v1; tampered `checkDeliveryEvidenceGate` delivery
   → `allowed:false` with blockers; **actual governed run**: 2 candidates merged, 1 CI run,
   ref advanced to composed commit, real files/content/clean tree/one worktree, both runs
   delivered with `evidenceGate.verdict === 'pass'`, `optionsSource:'argument'`,
   reportDigest, `criterion:<runId>:…` checks on delivery and on the queue candidate,
   merges only via train (no single integrate), seals persisted bound to actual trainId;
   replay 200 `idempotent:true`, 0 CI, same digest/ref; final status still governed and
   exposes `deliveryEvidence.latest`.
2. **Failed criterion check under governed**: candidate B's composed `node --test` fails;
   only candidate A merges + delivers (with governed evidenceGate pass); B isolated
   `ci_failed`/`ci`, conflicts, not delivered, its content not landed; A's composed commit
   is an ancestor of the tip; target advanced for A only.
3. **Negative control unexpectedly passes**: base `neg-b.test.mjs` always exits 0 while the
   trusted config expects exit 1 → real CI fails; zero merged, zero delivered, tip unchanged,
   both runs still `ready_for_integration`, candidates isolated at stage `ci`
   (`ci_failed`).

### Commands / results (worktree root, 2026-12-26)

```bash
node --test \
  apps/local-runtime/test/w813-merge-train-delivery-evidence.test.js \
  apps/local-runtime/test/w813-merge-train-governed-evidence.test.js \
  apps/local-runtime/test/w808-merge-train-provider.test.js \
  apps/local-runtime/test/w808-merge-train-provider-app.test.js \
  apps/local-runtime/test/w805-merge-train-runtime.test.js \
  apps/local-runtime/test/w805-merge-train-routes-app.test.js \
  apps/local-runtime/test/integration-queue-merge-train-adapter.test.js \
  apps/local-runtime/test/w787-local-ci-merge-gate-wiring.test.js \
  apps/local-runtime/test/w787-local-ci-evidence-store.test.js \
  packages/shall-product/test/localMergeTrain.test.js \
  apps/local-runtime/test/local-merge-train-real-git.test.js \
  packages/shall-product/test/localCIEvidenceGate.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js \
  packages/shall-product/test/integrationQueue.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js
# 146 tests / 146 pass / 0 fail
#   new w813 6 (3 pure + 3 governed e2e) + w808 9 + w805 11 + adapter 17 + w787 17
#   + merge-train/gate/queue/product suites
```

```bash
node --test \
  apps/local-runtime/test/w787-local-ci-routes-app.test.js \
  apps/local-runtime/test/v7-p001-lifecycle.test.js \
  apps/local-runtime/test/v7-p001-integration.test.js \
  apps/local-runtime/test/imm02-lifecycle-evidence-gate-enforcement.test.js \
  apps/local-runtime/test/v7-p108-lifecycle-evidence-gate.test.js \
  apps/local-runtime/test/app.test.js
# 46 tests / 46 pass / 0 fail  (read-only prospective override + recordIntegrationAttempt
#   checks did not regress IMM-02 gate enforcement, single integrate, app, W787 routes)

node --test apps/local-runtime/test/v7-routing-team-extraction.test.js   # 5 / 5 pass
node scripts/secret-scan.mjs     # passed: 3082 tracked text files, 0 findings
git diff --check                 # clean
```

One W805 service assertion was updated (not weakened): its governed-mode fixture uses an
injected provider without a trusted CI config, so the old broad
`merge_train/lifecycle_evidence_gate_precheck_unavailable` is now the specific fail-closed
409 `merge_train/delivery_evidence_unavailable` with `missingProducers:
['merge_train_delivery_evidence_config']`; CI/gate calls and ref remain zero/unchanged.

---

## 3. Honest limits / residual (what is NOT claimed)

1. **Criterion mapping is an explicit owner mapping, not an automatic judge.** The owner
   must state which trusted CI command actually exercises each predeclared test criterion
   and which registered negative-control command actually fails for each criterion. The
   server verifies command existence, expected exit code, coverage and derives the result
   from the measured exit code/pass of that command — it cannot know semantically that the
   command truly tests the criterion. Unmapped/unmeasured criteria are never marked pass.
2. **Negative controls are real registered CI commands, not a separate control harness.**
   They must be in the trusted CI config with a non-zero `expectExitCode` and must really
   exit non-zero. A negative control that passes is caught (real CI fails if the config
   expects failure, or the gate rejects `negative_control_did_not_fail` when outcome is
   `passed`). No arbitrary test-injection tooling is built.
3. **Test versions are the trusted CI command contract digest**, not an external runner
   version or command output receipt beyond the CI runner's measured fields.
4. **Prospective composition is modelled from the engine's applied-entry facts** (supplied
   `sourceCommitSha`/`parentSha`/`appliedCommitSha`/`appliedTreeHash` + the persisted queue
   candidate). It is exact for the tested single-round and bisected-round paths; a future
   engine change that silently changes candidate rebase identity would fail closed at the
   final gate (deliveryPending) rather than deliver silently. The crash-window
   reconciliation via persisted seals is implemented but has no dedicated W813 crash test
   (W805's compat restart test still passes); multi-candidate round >1 is only covered by
   the bisected failure-path test.
5. **Binding facts `dataset` is the exact composed git tree + lifecycle changed-file set**
   in this local-only setup (no external dataset id exists); dependencies are the real
   git tree / trusted CI config / policy digests. No dataset is invented.
6. **Legacy per-run `v7.lifecycle.evidenceGate.options.<runId>` rows are untouched**; the
   train passes its exact options explicitly (`evidenceGate`) for the pre-merge prospective
   check and at delivery, and stores them inside the train seal. This avoids the stale
   per-run options row being reusable for a different composed candidate. Single-candidate
   integrate's persisted-options path is unchanged.
7. **The delivery-evidence authorization is not single-use**: it stays valid until its TTL
   or a bound state change; queue digest change after the train makes it non-live. Replay
   is idempotent (no queued candidates → no evidence check). No cross-process lock beyond
   the existing writer lease/in-process train guard.
8. **No UI, no scheduler, no push/PR/fetch, no network, no provider/credential, no full L4,
   no pins/R01 refresh, no migration, no app.js edit.** Additive JSON fields only
   (`mergeTrainDeliveryEvidenceAuthorizations`, `mergeTrainDeliverySeals`).
9. **No claim of full automatic mapping/independent reviewer production.** w781 owner
   policy still decides self-review/self-authorization; defaults still prohibit them. The
   lifecycle independent reviewer is the persisted lifecycle review identity (unchanged).

---

## 4. Operational matrix (after W813)

| Configuration | Result |
|---|---|
| no CI config | 409 `merge_train/provider_unconfigured` (unchanged) |
| CI config + no policy | 409 `merge_train/policy_missing` before CI |
| CI config + policy + no composed review | 409 `merge_train/composed_review_required` before CI |
| + review, governed default, no delivery evidence | 409 `merge_train/lifecycle_delivery_evidence_required` (+ missingProducers/blockerCodes) before CI/ref |
| + valid owner delivery-evidence mapping bound to exact queue/review/config/TTL, owner policy allows single-owner self review/auth, host arch/runtimes match | **real composed `node --test` CI → prospective governed IMM-02 precheck passes → w781 gate → ref merge → lifecycle `delivered` with `evidenceGate.verdict: pass`** |
| same but criterion test fails / negative control passes / tree or evidence binding mismatch / gate blocker | 200 isolation at `ci` or `gate_input` with blocker codes; no ref movement for that candidate; no delivery |
| same but explicit `SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat` | legacy W808 path unchanged (not governed delivery) |

The default governed composed-delivery path is now **operational in the tested
single-owner local runtime** (real temp git, real CI, real loopback IdP, real lifecycle and
queue). It requires the owner's explicit trusted-command mapping above.

---

## 5. W821 hardening addendum (2026-12-26)

The W820 independent audit (F1/F2/F3) findings were fixed on branch
`swarm/governed-merge-train-audit-fixes` (base `a2df9276`); see
`docs/implementation/workstreams/w821-governed-merge-train-audit-fixes.md`.

* F1: a gate-time pending seal snapshot (`mergeTrainDeliveryPendingSeals[]`, schema
  `shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1`) is persisted AFTER the prospective
  IMM-02 gate passes while the authorization is live and BEFORE the w781 gate / ref update.
  The post-train seal is finalized from that snapshot without re-reading the TTL; crash
  reconciliation uses the pending/seal + real git verification. Delivery evidence of §1.4 is
  unchanged otherwise; seals additionally carry `gateCapturedAt` / `authorizationExpiresAt`.
* F2: a criterion `commandId` may not also appear as a negative-control `commandId` in the
  submission (`merge_train/delivery_evidence_negative_control_reuses_criterion_command`, 400).
* F3: before seal/pending use, the real git tree and first parent of `appliedCommitSha` are
  re-read and must equal `appliedTreeHash` / `parentSha` and the commit must be an ancestor of
  the live target tip; mismatch → `governed_delivery_seal_git_mismatch`, no delivery.
