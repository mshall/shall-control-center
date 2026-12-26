# W820 — independent adversarial audit of the governed composed-delivery merge train (W813)

**Status:** VERIFIED AUDIT — **FAIL** (2 real claim gaps: F1 High, F2 Medium; F3 Low
local-persisted-state tamper observation). The default governed happy path and
the tested adversarial caller inputs are real and fail closed.
**Task:** `GOVERNED-MERGE-TRAIN-INDEPENDENT-AUDIT` · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w820-governed-train-audit` · **Branch:** `swarm/governed-merge-train-independent-audit` ·
**HEAD audited:** `b467ecc05a4fc34d23835e6bbee9db89a77a645a` ·
**W813 commit audited:** `5cb12cbaed82ca2d173d1a537fabbcf7f2efe1f6` · **Date:** 2026-12-26.

**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic temp git + loopback IdP only; no full L4; no pins/R01 edits; **no product code or
existing test was modified** (new audit test/evidence/report only).

**Files added:**
- `apps/local-runtime/test/w820-governed-merge-train-audit.test.js` (8 independent tests)
- `reports/evidence/governed-merge-train-audit-r235/` (per-scenario JSON + test-run logs + `summary.json`)
- this report

---

## 1. Verdict

**FAIL** on the w813 claims as written, because two genuine claim gaps are reproducible through
the real governed path, and one persisted-state assumption does not hold:

| # | Severity | Finding | Repro |
|---|---|---|---|
| **F1** | **High** | A delivery-evidence TTL expiry **after** the pre-merge governed gate passed (and after the w781 gate moved the target ref) prevents the post-train seal, leaving the ref advanced and the lifecycle run **permanently** `ready_for_integration` (`deliveryPending: governed_delivery_seal_missing`) | `W820-A3` |
| **F2** | **Medium** | A criterion that declares a **non-zero expected exit** can name the **same trusted command** as its own mandatory negative control; the full governed train still delivers with `evidenceGate.verdict: pass` | `W820-A4` |
| **F3** | **Low** | `mergeTrainDeliverySeals[].appliedTreeHash` is stored but never revalidated at delivery/reconciliation; a tampered persisted seal tree is delivered with `evidenceGate.verdict: pass` (local DB write only, not an HTTP-caller bypass) | `W820-A5` |

The happy path is real and the adversarial **caller** inputs tested fail closed. The FAIL is
about the two claim gaps above (`blocked gate can never leave the branch advanced while the run
stays ready_for_integration` is false on the train path; "mandatory negative control" is not
required to be a distinct command), not a general failure of the governed workflow.

## 2. What was verified working (default `governed`, NO compat)

`W820-A2` drives real `createApp` routes with real temp git, real `node --test` CI on the
composed disposable worktree, real lifecycle/queue SQLite and loopback IdP, with
`SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE` explicitly unset.

* `runtime.v7Lifecycle.evidenceGatePolicy === 'governed'` and
  `runtime.v7Integration.localCIMergeGateMode === 'governed'`;
  GET status returns `evidenceGatePolicy: governed`, `mergeTrainGate: w781-governed-always`,
  `deliveryEvidence.requiredForGovernedDelivery: true`.
* Owner composed review → owner delivery-evidence mapping (2 test criteria, 6 negative controls,
  exact queue digest/review/candidate entries) → real train → **1 CI round, 1 ciRun, 2 candidates
  merged, 2 lifecycle runs delivered**, both `evidenceGate.verdict: 'pass'`,
  `optionsSource: 'argument'`, report digest recorded.
* The composed worktree's `node --test` really ran: the changed candidate tests append to an
  independent temp marker file from inside the disposable worktree; the marker contained `A`,`B`
  after the run.
* Target tree = composed commit tree: `rev-parse refs/heads/main^{tree}` equals the last applied
  composed commit's `appliedTreeHash`; both composed commits are ancestors of the tip; the real
  target files match the candidates; target worktree clean; one worktree.
* Checks are measured: each delivery carries `criterion:<runId>:task-impl:crit-tests` with
  `passed:true`; queue candidate integrated checks and seals agree; seal test version equals
  `mergeTrainTestVersion(normalizeMergeTrainCiConfig(config).unit)`;
  negative-control outcomes all `failed` with `exitCode:1`; seal `ciLogDigest` is a sha256.
* Tampered persisted authorization `entries[0].treeHash` → 409
  `merge_train/lifecycle_delivery_evidence_required`, blocker
  `delivery_evidence_candidate_changed`, no ref movement. Tampered `baseSha` →
  `delivery_evidence_base_changed`.
* Policy v2 → 409 `merge_train/composed_review_required` (review digest binding); restoring v1
  returns the governed pass.
* Replay → 200 `idempotent:true`, 0 CI runs, same digest, ref unchanged.

Metrics from `w820-happy-governed.json` (run of 2026-12-26): train phase **700 ms**,
ciRuns **1**, rounds **1**, delivered **2**, seals **2**, replay **96 ms**, test duration
**2120 ms**; 19/19 adversarial delivery-evidence bodies rejected before any ref movement.

### Static inspection answers

* **Default governed path depends on compat anywhere in the app route?** No.
  `createApp` constructs `createV7LifecycleRuntime` without an `evidenceGatePolicy` option
  (`apps/local-runtime/src/app.js:7252-7257`); the ONLY policy read is
  `apps/local-runtime/src/lifecycleRuntime.js:211-214` (`SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE`,
  default `governed`). No route accepts a gate policy/mode; `app.js`, the provider route module
  and `lifecycleIntegration.js` have no other reference to that env var.
* **Can the w781 gate be bypassed by the provider?** No compat/mode branch exists in
  `localMergeTrainGit.js`, `localCIMergeGateIntegrator.js` or
  `integrationQueueMergeTrainAdapter.js`; `runLocalMergeTrain` passes no
  `localCIGateProvider`/mode into the train engine; status is `w781-governed-always`. The
  provider supplies gate input (evidence/reviews), but `integrateLocalCICandidate` always
  evaluates the w781 gate and can reject (observed: W820-A6 gate_input isolation).
* **Can evidence helpers mark a criterion pass without an actual measured command pass?** No
  for a measured pass bit: `buildAttemptDeliveryEvidence` requires
  `measured.pass === true && measured.status === 'pass' && measured.exitCode === criterion.expectedExitCode
  && !timedOut && !outputLimitExceeded` (`mergeTrainDeliveryEvidence.js:306-308`). W820-A1
  checks a "lying" pass:true/status:pass with exit 1 → `passed:false`, and unmeasured command →
  error + false. Caveat: mapping semantics remain explicit owner trust (below).
* **Are bindingFacts / negativeControls real?** Yes, derived server-side from the composed
  applied tree (also `git rev-parse appliedCommitSha^{tree}` re-verified in the pre-merge gate
  wrapper, `lifecycleIntegration.js:2630`), trusted CI config/policy digests, the persisted
  lifecycle changed files, the measured exit codes and measured end timestamps. They are
  supplied options to the unchanged adapter (the adapter itself does not recompute them).
* **Does `recordIntegrationDelivered` re-evaluate the same gate?** Yes, in the governed branch:
  `lifecycleRuntime.js:1751-1755` calls the same `evaluateDeliveryEvidenceGate` with the seal's
  options on the prospective delivered document, and only stores `doc.evidenceGate` on pass.
  This is also the mechanism behind F1 (new `now`/TTL is part of that re-evaluation; the seal
  inputs are re-derived only at seal time).
* **Queue checks/digests aligned?** Yes in the observed run: candidate integrated checks equal
  delivery check names; returned `queueDigest` == `queueDigestAfter` and the binding's
  `mergeTrain.queueDigestAfter`; `queueBaseSha` == tip.
* **Owner mapping semantic caveat honestly documented?** Yes — w813 doc §3.1 explicitly says the
  mapping is an explicit owner decision, not an automatic judge, and unmapped/unmeasured
  criteria are never marked pass.

## 3. Findings (details + reproduction + exact lines)

### F1 — High — post-gate TTL expiry wedges delivery after the target ref advanced

**Where (at `b467ecc0`):**
- `apps/local-runtime/src/lifecycleIntegration.js:2685-2688` — `governedGateInputFor` returns
  its gate input once the prospective IMM-02 gate passes (evidence authorization live at this
  instant).
- `apps/local-runtime/src/localMergeTrainGit.js:497` — the engine calls
  `integrateLocalCICandidate`; the w781 gate passes and the target ref is updated.
- `apps/local-runtime/src/lifecycleIntegration.js:2840-2851` — the post-train seal derivation
  runs AFTER the train returned and calls
  `findActiveDeliveryEvidenceAuthorization(nextDoc, { ..., nowMs: clockMs() }, { checkEntries: false })`.
  With the same authorization now expired, it yields `null` and the loop `continue`s — **no
  draft, no seal**.
- `apps/local-runtime/src/lifecycleIntegration.js:3027-3045` — the delivery loop throws no
  error for this: it pushes `deliveryPending: governed_delivery_seal_missing` and `continue`s.
- `apps/local-runtime/src/lifecycleIntegration.js:2107-2108` — `submitDeliveryEvidence`
  requires a queued candidate (`merge_train/no_queued_candidates`); after the merge there are
  none (candidate is `integrated`, queue base = tip). `submitDeliveryEvidence` and
  `reviewMergeTrain` can therefore never re-bind. Replays skip the governed preflight
  (`queuedIds.length > 0` guard at 2526-2561) and still find no seal.

**Reproduction (`W820-A3`, ~1.3 s, deterministic):** default governed app, real CI,
single candidate. Evidence `ttlMs = 10 min`, review `ttlMs = 2 h`. Submit evidence; the
pre-merge gate passes while live. A sanctioned provider `beforeRefUpdate` hook (the documented
test/telemetry hook) advances the synthetic clock by 1 h after the gate passed and before the
ref update. Then:
```
POST …/merge-train/run -> 200
  mergedCandidates: [cand]
  delivered: []
  deliveryPending: [{ reason: 'governed_delivery_seal_missing' }]
  train.status: completed, train.tipShaAfter == live ref (ADVANCED)
  run.status: 'ready_for_integration', delivery: null
  mergeTrainDeliverySeals: []            // no seal
  queued candidates remaining: 0
replay -> 200 idempotent:true, ciRuns 0, delivered [], same deliveryPending
```
Evidence: `reports/evidence/governed-merge-train-audit-r235/w820-finding-F1-ttl-wedge.json`.

**Impact/severity:** reachable from ordinary TTL timing (CI runtime approaching TTL or a short
TTL like 10 min); deterministic in the test. It does not bypass the w781 gate or the IMM-02
gate at the moment of merge — both passed while the authorization was live — but it breaks the
stated invariant that a blocked delivery gate can never leave the branch advanced while the run
is undelivered, and the state is unrecoverable through the public API (manual DB surgery
needed). **High (F1)**: deterministic, permanent lifecycle/queue/target inconsistency, no
attacker required.

**Possible direction (NOT applied, product read-only):** seal the gate-time derived evidence
before the ref move (or capture the gate-time authorization/options snapshot and use it at
delivery), so delivery does not re-derive from a later clock; or make post-merge reconciliation
able to create the seal from the already-passed gate facts rather than a fresh TTL check.

### F2 — Medium — criterion command may equal its own mandatory negative control

**Where:**
- `apps/local-runtime/src/mergeTrainDeliveryEvidence.js:174-176` — a criterion's trusted
  command is only checked for `command.expectExitCode === criterion.expectedExitCode`.
- `apps/local-runtime/src/mergeTrainDeliveryEvidence.js:197-199` — the negative-control command
  is only checked for `command.expectExitCode !== 0`. There is no check that
  `negativeControls[].commandId !== criteria[].commandId`.
- `mergeTrainDeliveryEvidence.js:306-308` / `330-333` — the same measured exit (1) becomes a
  passing criterion check (because the criterion declared expectExitCode 1) and a "failed"
  negative control outcome at the same time.

**Reproduction (`W820-A4`):** criterion `crit-tests` declared `expectExitCode: 1` with trusted
command `neg-test-c` (`node --test c.test.mjs`, expectExitCode 1, the intentionally failing
fixture). Mapping: `criteria[crit-tests] → neg-test-c` **and**
`negativeControls[crit-tests] → neg-test-c`. The route accepts it; the real governed train
merges + delivers the run with `evidenceGate.verdict: 'pass'`; the seal's negative control for
that criterion is `merge-train-ci:neg-test-c`, outcome `failed`, exitCode 1 — i.e. the
criterion's own failing test is accepted as the mandatory negative control.
Evidence: `w820-finding-F2-self-negative-control.json`.

**Impact/severity:** the mandatory "negative control" guarantee is weakened for non-zero
expectExit criteria (an unusual but valid declaration): no distinct control command can be
required to prove the check detects a defect. Owner mapping is explicit trust, but the server
claims every criterion needs a negative control that can detect failures; here it is the same
command. **Medium (F2)**. Direction: reject `commandId` equality between a criterion mapping
and its negative control, or require a distinct registered negative-control command.

### F3 — Low — persisted seal tree binding is not revalidated at delivery

**Where:**
- `apps/local-runtime/src/lifecycleIntegration.js:3027-3045` — reconciliation looks up a seal by
  `schema + runId + appliedCommitSha` and compares only the `checks` array to the queue
  candidate's checks.
- `apps/local-runtime/src/lifecycleIntegration.js:3066-3078` — `recordIntegrationDelivered` is
  passed `evidenceGate: governedSeal.options`; `seal.appliedTreeHash`, `seal.parentSha` and the
  `seal.source*` fields are not used at delivery. The final gate reads integration state from
  the queue (`readIntegrationStateSnapshot`) and never compares the seal tree to
  `git rev-parse <appliedCommitSha>^{tree}`.

**Reproduction (`W820-A5`):** simulate the documented crash window by making one
`recordIntegrationDelivered` call throw (ref advanced, seal persisted, run
`ready_for_integration`). Then:
1. tamper `seal.checks[0].passed` → replay **refuses** (`governed_delivery_seal_mismatch`,
   delivered 0, ref unchanged) — good;
2. restore, tamper only `seal.appliedTreeHash = 'f'*40` → replay **delivers** the run:
   `status: delivered`, `evidenceGate.verdict: 'pass'` although the seal tree no longer equals
   the real composed git tree (`9b63e…`). The untouched `seal.options.bindingFacts…git:tree`
   still holds the real tree, showing the gate never cross-checks the seal tree field.

Evidence: `w820-finding-F3-seal-tree-tamper.json`.

**Impact/severity:** requires a write to the persisted integration doc (same local trust
domain as the lifecycle DB); not reachable from an HTTP caller and the w781 gate at merge time
was untouched. Defense-in-depth claim gap only. **Low (F3)**. Direction: recompute the applied
tree at reconciliation (or store/verify a digest over the seal fields), or ignore stored tree
fields and derive them from git.

## 4. Adversarial coverage map

| Required attempt | Covered by | Observed result |
|---|---|---|
| extra body fields/booleans/pass claims (`allPassed`, `verdict`, reviewer/policy/command, `passed:true` row) | W820-A2 e2e (19 cases) | 400 fixed codes; caller field names never echoed |
| non-owner / anon / CSRF | W820-A2 | 401 / 403 / 403 |
| oversized body / malformed shape / `confirm:false` / bad TTL | W820-A2 | 413 / 400 fixed codes |
| path traversal `commandId`, unknown commandId/criterionId | W820-A1 + A2 | 400 `delivery_evidence_mapping_invalid` / `unknown_command` / `unknown_criterion` |
| stale queueDigest; review auth mismatch; wrong writer token | W820-A2 | 409 fixed codes; token/details not echoed |
| stale/wrong base, policy, review, config, actor, candidate set/tree, TTL | W820-A1 pure blockers + A2 e2e (tampered auth tree/base; policy v2) | blockers / 409 before ref move |
| replay / partial replay | W820-A2 replay (idempotent, 0 CI); w813 e2e #2 (one of two merges) | no ref/delivery churn; partial = only passing candidate delivered |
| tampered persisted authorization (tree mismatch) | W820-A2 | 409 `lifecycle_delivery_evidence_required` + `delivery_evidence_candidate_changed` |
| tampered persisted seal tree | **W820-A5 → F3** | checks array refused; tree field NOT revalidated |
| negative control exits 0 unexpectedly | W820-A8 e2e + A1 derivation; w813 #3 | CI fails; isolated `ci`; ref unchanged; no delivery |
| failing criterion | W820-A7 e2e + A1 derivation; w813 #2 | isolated `ci`/`ci_failed`; no ref movement/delivery |
| skipped/unrun criterion | W820-A1 (unmeasured command → error + `passed:false`; missing mapping → `unmapped` + no options usage; incomplete coverage 400) | never marked pass |
| command contract mismatch (command expectExitCode vs criterion; config digest binding) | W820-A1 + A2 | 400 `command_expectation_mismatch`; config digest blocker |
| mapping duplicate / missing criteria / missing negative control | W820-A1 + A2 | 400 `duplicate_mapping` / `incomplete_criteria` / `missing_negative_control` |
| negative control pointed at exit-0 command | W820-A1 + A2 | 400 `negative_control_expects_success` |
| review not independently passed | W820-A6 e2e (persisted review identity = implementer) | isolated `gate_input`/`gate_input_invalid`, ref unchanged, no delivery |
| mapped test command expectExit mismatch | W820-A1 + A2 | 400 `command_expectation_mismatch` |
| missing delivery evidence under governed | W820-A2 | 409 `merge_train/lifecycle_delivery_evidence_required` + missingProducers/blockerCodes before CI/ref |

## 5. Tests run actually on this worktree (2026-12-26, node v24.15.0)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/w820-governed-merge-train-audit.test.js` | **8 / 8 pass**, 8.87 s |
| `node --test …/w813-merge-train-delivery-evidence.test.js …/w813-merge-train-governed-evidence.test.js …/w808-merge-train-provider.test.js …/w808-merge-train-provider-app.test.js` | **15 / 15 pass**, 6.91 s |
| `node --test …/w805-merge-train-runtime.test.js …/w805-merge-train-routes-app.test.js …/integration-queue-merge-train-adapter.test.js` | **28 / 28 pass**, 10.36 s |
| `node --test apps/local-runtime/test/imm02-lifecycle-evidence-gate-enforcement.test.js` | **5 / 5 pass**, 2.67 s |

Logs are in `reports/evidence/governed-merge-train-audit-r235/` (`w820-audit-test-run.txt`,
`w813-w808-related-tests.txt`, `w805-adapter-related-tests.txt`,
`imm02-lifecycle-gate-enforcement-tests.txt`); machine summary is `summary.json`.

## 6. Residual limits / honest non-claims

* Owner criterion→trusted-command mapping is semantic trust, as w813 doc §3.1 says; a
  deliberately dishonest owner mapping (e.g. mapping a test criterion to a trivial always-0
  trusted command) is out of scope and is not what F2 is about (F2 uses a declared expect-1
  criterion matching the trusted command contract).
* Delivery-evidence authorization is explicitly NOT single-use (w813 doc §3.7); W820-A1
  asserts zero blockers twice. Not reported as a finding.
* Persisted JSON docs are unkeyed/un-signed (the adapter's own NOTES say hashes are tamper
  evidence, not signatures); F3 requires local DB write. No remote caller route reaches it.
* `recordIntegrationDelivered` re-evaluates the same `evaluateDeliveryEvidenceGate` with the
  seal options and a fresh integration-state snapshot; the adversarial tests here exercised
  the complete default-governed happy/failure paths, not concurrent writers.
* No new multi-round (>1) stress beyond the existing w813 bisected-failure test; no full L4.
* Regression tests outside the listed suites were not re-run (no product code changed by this
  workstream; the worktree's only tracked additions are the audit test + evidence + this doc).

---

## 7. W821 fix follow-up (2026-12-26)

F1 / F2 / F3 were fixed on branch `swarm/governed-merge-train-audit-fixes` at base `a2df9276`
by W821. This section is an addendum only; the audit above is kept as the original FAIL
record.

* **F1** — the governed gate now persists a concurrency-safe **gate-time pending seal
  snapshot** (`mergeTrainDeliveryPendingSeals[]`, schema
  `shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1`) after the prospective IMM-02 gate
  passes while the authorization is live and BEFORE the w781 gate / ref update. The post-train
  seal is finalized from that snapshot with no wall-clock TTL re-read (exact trainId / round /
  applied commit / tree / parent / source / queue digest / policy / review / actor / checks /
  options / captured-at-gate window). `runLocalMergeTrain` also reconciles a pending snapshot
  after the ref moved but before the post-train seal write, verifying the real git
  tree/parent/ancestry against the live target ref. A ref that does not contain the applied
  commit (crash before the ref move) never delivers. `W820-A3` now asserts `delivered.length
  === 1`, no `deliveryPending`, run `delivered` with `evidenceGate.verdict:'pass'`, seal
  tree/parent equal to real git, pending consumed, replay idempotent/0 CI.
* **F2** — a negative-control `commandId` that equals any criterion `commandId` in the
  submission (own criterion or cross-criterion) is rejected 400 with
  `merge_train/delivery_evidence_negative_control_reuses_criterion_command`; the owner route
  persists no authorization and the run is refused before CI/ref move. A distinct registered
  negative-control command still delivers. `W820-A4` now expects the rejection and the
  distinct-command success; the pure F2 block in `W820-A1` expects the rejection instead of
  acceptance.
* **F3** — before a seal/pending is used at delivery or reconciliation the real git object
  `appliedCommitSha` is re-read: its tree must equal `appliedTreeHash`, its first parent must
  equal `parentSha`, and it must be an ancestor of the live target tip. Mismatch fails closed
  with `governed_delivery_seal_git_mismatch` and no delivery (run stays `ready_for_integration`).
  `W820-A5` now refuses tampered `appliedTreeHash` and `parentSha` in addition to `checks`,
  then restores the exact doc and asserts legitimate reconciliation still delivers.

New W821 regressions: W813 pure F2 distinct-command test; W813 e2e crash reconciliation from a
pending snapshot (zero extra CI, pending tree tamper refused) and ref-check (crash before ref
move never delivers). Full write-up, invariants and test counts:
`docs/implementation/workstreams/w821-governed-merge-train-audit-fixes.md`.
