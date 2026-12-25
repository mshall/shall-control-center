# P0-CI-MERGE-GATE — deterministic Local CI evidence + mandatory local merge gate

**Status:** BUILT · FIXTURE_TESTED (local pure core + real temp git + local CLI).
**Tree:** `tree-5b69afa374319480` (parent session `session-a7d34f07-38e5-4c38-acc8-cba035174500`).
**Worker:** `w781-ci-merge-gate` · **Branch:** `swarm/p0-ci-evidence-merge-gate` · **Base HEAD:** `b800ec80eea22e75787d773997adb7e9e7099a75`.
**Date:** 2026-12-25 · **Mode:** local-only, synthetic local git temp repositories, no network / GitHub API / push / PR / fetch / credentials / Keychain / provider / full L4.

This workstream adds one bounded P0 vertical: deterministic Local CI evidence bound to an exact candidate commit/tree/base/config/lockfile/runtime/toolchain, and a fail-closed merge gate that a local controlled integrator must pass before the target ref can advance.

---

## 1. Deliverables

| File | Role | Lines |
|---|---|---:|
| `packages/shall-product/src/localCIEvidenceGate.js` | Pure deterministic Local CI evidence schema/build/validate + policy + `evaluateLocalCIMergeGate` + `verifyLocalCIMergeGateDecision` | 1020 |
| `packages/shall-product/src/integrationQueue.js` | Additive optional `mergeGate` hook in `integrateCandidate` (only after combined checks pass, before the candidate is marked integrated / the base advances) | +83 / −1 |
| `apps/local-runtime/src/localCIMergeGateIntegrator.js` | Real local git adapter: reads live ref/tree, evaluates the gate, fast-forwards only on pass, re-reads the target tip and re-evaluates before the ref update | 388 |
| `scripts/local/ci-evidence-gate.mjs` | Local-only CLI: `seal`, `validate`, `digest`, `gate` (JSON in/out, exit 0 pass / 1 reject / 2 usage) | 138 |
| `packages/shall-product/test/localCIEvidenceGate.test.js` | 17 pure gate tests (all required rejection classes + positive) | 597 |
| `packages/shall-product/test/integrationQueueMergeGate.test.js` | 5 queue-hook tests (allow / reject / throw / malformed / not called on failed checks / real gate as callback) | 327 |
| `apps/local-runtime/test/local-ci-merge-gate-real-git.test.js` | 9 real temp-git tests (gated merge, stale evidence, base drift, tree mismatch, TOCTOU, failed train isolation, dirty worktree, update-ref CAS path, artifact/log observation) | 457 |

No `app.js` / `v3-client.js` / pin / R01 edits. No edits to w776-owned `goals.js`, `evidenceGate.js`, `goalEvidenceGate.js`, `lifecycleRuntime.js`, `lifecycleEvidenceAdapter.js`.

---

## 2. Evidence record (`shall.localCI.evidence.v1`, version 1)

`createLocalCIEvidence(input)` normalises and **deep-freezes** a record and appends
`digest = sha256:<hex>` over the canonical (sorted-key) JSON of the body excluding
`digest` itself. `validateLocalCIEvidence(record)` recomputes the digest and checks
the shape; it returns `{ valid, code, message? }`.

Required fields (exact names):

| Group | Fields |
|---|---|
| Identity | `schema`, `version`, `evidenceId`, `policyId`, `policyVersion` |
| Binding | `repoId`, `branch`, `commitSha`, `treeHash`, `baseSha`, `candidateId` (nullable), `mergeTrainId` (nullable) |
| Producer / device | `deviceId`, `os`, `architecture` (`arm64`, `x86_64`, …) |
| Runtime | `runtimeVersions` (object, must contain `node`), `toolchainVersions` (object, may be `{}`) |
| Inputs | `lockfileHashes` (non-empty map, no empty), `configHashes` (non-empty map, no empty) |
| Suite | `suiteId`, `startedAt`, `endedAt` (valid ISO; `endedAt >= startedAt`) |
| Outcomes | `outcomes: { pass, fail, skip }` non-negative integers; must equal the `checks` counts |
| Checks | `checks: [{ id, category, status, mandatory }]`; `category ∈ test\|security\|architecture\|build`, `status ∈ pass\|fail\|skip`, `mandatory` defaults to `true` |
| Integrity | `artifactHashes` (non-empty `name → sha256:<hex>` map), `logDigest` (`sha256:<hex>`) |
| Optional | `blockingFindings` (array; any entry blocks) |

`outcomes` may be omitted in the builder input and is then derived from `checks`; explicit
counts that disagree with `checks` are rejected (`evidence/outcomes_inconsistent`).
Skipped non-mandatory checks are allowed; a mandatory `skip` is never a pass.

### Evidence freshness / invalidation

Every submitted record is checked against the current candidate on every evaluation:
repo, branch, commit SHA, tree hash, base SHA, candidate id, merge train, config hashes,
lockfile hashes, runtime versions, toolchain versions, policy id/version, self digest,
artifact/log digests and freshness. **Any mismatch rejects the whole decision.**
If an input changes (e.g. lockfile, runtime, config, base), old evidence can no longer pass.

---

## 3. Policy (`shall.localCI.mergePolicy.v1`)

`createLocalCIPolicy(input)` / `normalizeLocalCIPolicy(input)` fill conservative defaults and freeze the policy.

| Field | Default / rule |
|---|---|
| `policyId` (required), `version` (default 1) | identity bound into evidence, authorization and the decision |
| `requiredTests`, `requiredSecurityChecks` | arrays; **must each be non-empty** (`policy/invalid` otherwise) |
| `requiredArchitectures` | default `['arm64', 'x86_64']`; pass `[]` only to explicitly disable architecture coverage |
| `requiredArchitectureChecks` | array (default `[]`) |
| `requiredSuites` | array (default `[]`) |
| `freshness.maxEvidenceAgeMs` | default 6 h; positive finite required when supplied |
| `freshness.maxFutureSkewMs` | default 60 s |
| `review.minimumApprovals` | default 1 |
| `review.requiredReviewers`, `review.requiredRoles` | arrays (default `[]`) |
| `review.prohibitSelfApproval` | default `true` |
| `ownership.requiredOwnerId`, `requiredTaskId`, `requiredBranch` | optional exact constraints; `allowedStatuses` default `['active']` |
| `mergeAuthorization.authorizedActors`, `authorizedRoles` | at least one must be non-empty (`policy/invalid` otherwise); `prohibitSelfAuthorization` default `true` |
| `requiredRuntimeVersions`, `requiredToolchainVersions` | exact version pins (default `{}`) |
| `expectedConfigHashes`, `expectedLockfileHashes` | optional exact digest pins (default `{}`) |

Required checks are evaluated **per required architecture**. Evidence on `arm64` never
counts for `x86_64`: each required architecture must have valid evidence, and each
required test/security/architecture check must pass in a record for that architecture.
Multiple valid records for one architecture are unioned (e.g. split suites),
deterministically and order-independently.

---

## 4. Gate (`evaluateLocalCIMergeGate`) and decision

Two call shapes are supported:

```js
evaluateLocalCIMergeGate({ candidate, evidenceSet, policy, requirements, now });
evaluateLocalCIMergeGate(candidate, evidenceSet, policy, requirements);
```

`now` is **required** (ISO string, Date or epoch ms) and must be supplied explicitly — the
gate never reads a clock. `requirements` may carry `reviews`, `ownership`,
`authorization`, `blockingFindings`, `observedArtifactHashes`, `observedLogDigest`,
and/or `now`. Reviews/ownership/authorization default to `candidate.reviews`,
`candidate.ownership`, `candidate.mergeAuthorization`.

`evidenceSet` may be an array, `{ records: [...] }`, or one record. Duplicate
`evidenceId`s are rejected.

Candidate fields: `candidateId`, `repoId`, `branch`, `commitSha`, `treeHash`, `baseSha`,
`targetTipSha` (live observed target tip — must equal `baseSha`), optional `mergeTrainId`,
`taskId`, `configHashes`, `lockfileHashes`, `runtimeVersions`, `toolchainVersions`,
`ownership`, `reviews`, `mergeAuthorization`, `blockingFindings`.

The returned decision is **deep-frozen** and deterministic:

```jsonc
{
  "schema": "shall.localCI.mergeGateDecision.v1", "version": 1,
  "decision": "pass" | "reject", "allowed": true | false,
  "code": "local_ci_merge_gate/passed" | "local_ci_merge_gate/rejected",
  "findingCodes": ["..."], "findings": [{ "code": "...", "message": "...", "details": {} }],
  "acceptedEvidenceIds": ["..."], "coverage": { "arm64": {...}, "x86_64": {...} },
  "binding": { "repoId": "...", "commitSha": "...", "treeHash": "...", "baseSha": "...",
                "targetTipSha": "...", "policyDigest": "...", "evidenceDigest": "...",
                "configDigest": "...", "lockfileDigest": "...", "runtimeDigest": "...",
                "toolchainDigest": "...", "suites": [], "architectures": [] },
  "bindingDigest": "sha256:...", "policyDigest": "...", "candidateDigest": "...",
  "evidenceDigest": "...", "evaluatedAt": "ISO"
}
```

`verifyLocalCIMergeGateDecision(previousDecision, input)` re-evaluates and returns
`{ holds }` only if the fresh decision is still a pass with the same `bindingDigest`.

### What rejects (representative finding codes)

| Requirement | Rejection findings include |
|---|---|
| explicit clock | `gate/now_required` |
| target unchanged (no TOCTOU) | `target/base_moved`, `candidate/target_tip_unobserved` |
| evidence present / well formed | `evidence/missing`, `evidence/invalid_set`, `evidence/invalid*`, `evidence/duplicate_id` |
| exact binding | `evidence/repo_mismatch`, `evidence/branch_mismatch`, `evidence/commit_mismatch`, `evidence/tree_mismatch`, `evidence/base_mismatch`, `evidence/candidate_mismatch`, `evidence/train_mismatch`, `evidence/config_mismatch`, `evidence/lockfile_mismatch`, `evidence/runtime_mismatch`, `evidence/toolchain_mismatch`, `evidence/policy_mismatch` |
| policy pins | `candidate/runtime_policy_mismatch`, `candidate/toolchain_policy_mismatch`, `candidate/config_policy_mismatch`, `candidate/lockfile_policy_mismatch` |
| freshness | `evidence/stale`, `evidence/future_dated` |
| integrity | `evidence/digest_missing`, `evidence/digest_mismatch`, `evidence/outcomes_inconsistent`, `evidence/invalid_artifact_digest`, `evidence/invalid_log_digest`, `evidence/artifact_digest_mismatch`, `evidence/log_digest_mismatch` |
| mandatory checks | `evidence/required_test_missing`, `evidence/required_security_missing`, `evidence/required_architecture_check_missing`, `evidence/mandatory_skipped`, `evidence/check_failed`, `evidence/outcomes_failed`, `evidence/required_suite_missing`, `evidence/architecture_missing` |
| blocking findings | `findings/blocking`, `evidence/blocking_findings` |
| ownership | `ownership/missing`, `ownership/inactive`, `ownership/invalid`, `ownership/conflict`, `ownership/duplicate`, `ownership/branch_mismatch`, `ownership/task_mismatch`, `ownership/owner_mismatch` |
| reviews | `reviews/insufficient`, `reviews/self_approval`, `reviews/changes_requested`, `reviews/required_reviewer_missing`, `reviews/required_role_missing`, `reviews/invalid` |
| merger authorization | `authorization/missing`, `authorization/invalid`, `authorization/unauthorized`, `authorization/self_authorization`, `authorization/stale_commit`, `authorization/stale_base`, `authorization/policy_mismatch`, `authorization/expired` |

### Explicitly not accepted

`verbalConfirmation`, `llmConfirmation`, `approvedByLLM`, `approvalText` or any other
narrative field is **never inspected** and can never satisfy reviews, authorization,
tests or evidence. Only structured, exact-bound records satisfy the gate.

---

## 5. Integration with the existing integration path

### 5.1 `integrationQueue.js` — additive `mergeGate` hook (wired + tested here)

`integrateCandidate({ ..., mergeGate })` now accepts an optional callback. It is invoked
**after `runCombinedChecks` reports a pass and before the candidate is marked
`integrated` / `advanceBaseMutable` runs**. The callback receives a frozen view:

```js
{ candidate: { candidateId, candidateSha, baseSha, integratedSha, changedFiles,
               requiredChecks, checks, attempt },
  repository, targetBranch, baseSha, integratedSha, checks, requiredChecks,
  now, writerId, token, attempt }
```

Only an explicit `{ allowed: true }` result proceeds. Any other result — missing,
false, rejected decision object, malformed value, or a thrown error — blocks the
candidate:

- `candidate.status = 'conflict'`, `candidate.integrated === null`;
- `candidate.validation.stage === 'local_ci_merge_gate'`;
- `outcome.kind === 'local_ci_merge_gate_rejected'`, diagnostic code
  `local_ci_merge_gate_rejected` plus `diagnostic.mergeGate.findingCodes`;
- the target base is **not advanced** and the disposable workspace is disposed.

The hook is never called when combined checks fail. Passing a non-function `mergeGate`
throws `integration_queue/invalid_merge_gate`. Omitting `mergeGate` keeps every existing
queue behaviour byte-for-byte (all 14 existing integrationQueue tests still pass).
`integrationQueue` stays pure: the callback is caller-supplied; the core does not read
git, files, network or a clock.

### 5.2 Real git controlled integrator (`apps/local-runtime/src/localCIMergeGateIntegrator.js`)

Exports:

- `integrateLocalCICandidate({ repoRoot, branch, candidate, evidenceSet, policy, requirements, now, repoId?, gitBinary?, beforeRefUpdate? })`
- `collectLocalCICandidateContext({ repoRoot, branch, commitSha })` → `{ repoId, branch, commitSha, treeHash, baseSha, targetTipSha }`
- `deriveLocalCIRepoId({ repoRoot, commitSha })` → stable `sha256:` of the commit-graph root(s), shared across clones/devices
- `LocalCIMergeGateIntegratorError`

Flow (all local, argv-only `git`, `shell:false`, `GIT_TERMINAL_PROMPT=0`, bounded timeout):

1. Read the live target ref tip (`refs/heads/<branch>`), candidate commit and candidate tree from git.
2. Reject if the declared `candidate.treeHash` does not equal the actual commit tree (`precheck`, `candidate_tree_hash_mismatch`).
3. Bind live facts into a fresh candidate (caller-supplied `targetTipSha` is never trusted); repo id derives from git roots unless an explicit trusted `repoId` is passed. Candidate `repoId` must match if present.
4. Evaluate the pure gate with `now`. A reject returns `{ status:'rejected', stage:'gate', decision }`; target is untouched.
5. Require fast-forward: candidate commit must descend from the exact target tip; otherwise reject `candidate/not_fast_forward` (rebase + new evidence is required for the new commit/tree).
6. Optional `beforeRefUpdate` hook (test/telemetry). Then re-read the live target tip. If it changed, re-evaluate and reject with stage `toctou` (`target/base_moved`), target untouched.
7. Re-evaluate the gate at the second live snapshot; the decision must pass with the same `bindingDigest`.
8. Update the target only if its checkout is clean and HEAD matches: `git merge --ff-only <candidateSha>` for a clean checked-out worktree, else atomic compare-and-swap `git update-ref refs/heads/<branch> <candidateSha> <oldTip>`. Dirty target worktree is refused untouched (`target_worktree_dirty`).
9. Read the ref back and verify `refs/heads/<branch> === candidateSha` and `refs/heads/<branch>^{tree} === candidate.treeHash`; return `{ status:'merged', mergedSha === candidateSha, mergedTreeHash, treeMatchesCandidate: true, targetShaBefore, targetShaAfter, updatedVia, gateDecision }`.

There is no push/fetch/PR, no force update, no ref rewinding, no merge commit and no
network. Concurrency safety rests on git's atomic compare-and-swap ref update and the
clean-worktree re-verification; there is no additional cross-process file lock.

### 5.3 Real temp-git tests (9, all synthetic)

`apps/local-runtime/test/local-ci-merge-gate-real-git.test.js` proves:

- a gated candidate is fast-forward merged to **exactly** its commit SHA and tree hash; target tree = candidate tree; no leftover worktrees; `git status` clean;
- stale evidence rejects before any ref movement; the failed change stays on its own branch and never reaches the target tree/worktree;
- target base movement after evidence was produced rejects (`target/base_moved`);
- a declared tree hash that differs from the real commit tree is rejected at precheck;
- target movement during the gate-to-ref-update window (`beforeRefUpdate` hook) rejects at stage `toctou` and preserves the raced owner commit;
- failed train isolation: candidate A passes and merges; stale sibling B rejects, main stays on A, B's content absent;
- dirty target worktree is refused untouched (owner's uncommitted file preserved);
- a non-checked-out target branch advances via exact `update-ref` compare-and-swap and leaves detached HEAD alone;
- resealed artifact tampering fails independent observation (`evidence/artifact_digest_mismatch`); matching observed hashes let the same candidate merge.

---

## 6. GitHub Actions trigger audit (read-only, no edits)

Read-only inspection of `.github/workflows/` at base HEAD `b800ec80`:

| File | `on:` trigger | manual only |
|---|---|---:|
| `ci.yml` | `workflow_dispatch` | yes |
| `ci-hygiene.yml` | `workflow_dispatch` | yes |
| `security.yml` | `workflow_dispatch` | yes |
| `release.yml` | `workflow_dispatch` (+ owner approval inputs) | yes |

`node scripts/ci/verify-workflow-triggers.mjs --json` → exit 0, `ok: true`,
`mode: "local-first-dormant"`, `expectedEvent: "workflow_dispatch"`,
`violations: []`, all four `manualOnly: true`. No `push`, `pull_request`,
`pull_request_target`, `schedule`, `release`, `workflow_run`, `create`,
`repository_dispatch`, `workflow_call`, cron or automatic trigger was found.

**No workflow edits were made and none are needed.** No hosted run was triggered, no
GitHub API/CLI call made, and no external status was published. The trigger verifier was
also run unchanged in the focused test bundle (`v10-local-workflow-triggers.test.js`, 9 pass).

---

## 7. Capability register / existing implementations reviewed

Read before building (read-only): `docs/implementation/CAPABILITY_GAP_REGISTER_2026-12-25.{md,json}`,
`docs/implementation/capability-gap-2026-12-25/{A-orchestration,C-compute-git-platform}.md` and their JSON.

- **Capability 38 — Local CI & Engineering Productivity** (state 4, P2): existing L0–L4 pipeline, budget wrapper, exit codes 0/1/2/3, security scan, workflow trigger validator, per-command durationMs, `scripts/ci/run-budgeted-tests.mjs`. Reused as the suite/test runner contract; this work adds the commit-bound evidence record + gate, not another runner. Audit gaps (no caching, no p50/p95 aggregation, no persisted reports, no local merge train, 170 skips) remain out of this bounded vertical.
- **Capability 10 — Intelligent Git Orchestration** (state 4, P1): reused `integrationQueue.js` (writer lease, CAS ref update, base drift, combined checks, diagnostics; RU-C-06) and referenced `lifecycleIntegration.js` (RU-C-06's real local git adapter). No second queue was created.
- **Duplication guards**: DUP-14 (integrationQueue + lifecycleIntegration), DUP-15 (local CI/reporting runners), RU-C-07 says extend pipeline/CI scripts rather than fork a new runner; RU-A-04 says the existing `evidenceGate`/verificationDossier remains the one verification authority for goals/lifecycle. This module is a **pre-merge Local CI entry gate** with its own commit-bound Local CI evidence schema, not a goal/lifecycle completion verdict. `evidenceGate.js`, `goals.js`, `goalEvidenceGate.js`, `lifecycleRuntime.js` were not edited (w776-owned).
- `releaseProvenance.js` / update signing gates were read for digests/binding conventions only; not modified.

---

## 8. Remaining hooks (not done here — honest limits)

1. **`apps/local-runtime/src/lifecycleIntegration.js` `integrate` is still ungated by default.** Exact hook:
   - at lines **1132–1135**, the `integrateCandidate({...})` call (with `requiredChecks` on line 1134) is where a `mergeGate` callback can be passed (after combined checks, before `result` returns);
   - if a pass decision must be enforced, call the pure gate (with the real candidate commit/tree read via `gitOut(repoRoot, ['rev-parse', `${candidateAfter.candidateSha}^{tree}`])`, exact `baseShaBefore`, and live `readTargetRef`) and return a non-allow result;
   - the callback rejection path inside `integrateCandidate` leaves the prior persisted "integrating" claim as the saved state (the in-memory `result.state` is not persisted), so this caller must persist a requeue/conflict from that pre-claim `state` and persist the rejection summary, then return without calling `updateTargetRef` at line **1173**;
   - when base drift causes a rebase, the candidate commit SHA changes, so evidence must be re-produced for the new commit/tree; the callback must reject stale evidence. Existing lifecycle merges can be non-fast-forward, so wiring this path also needs either a fast-forward-only constraint or evidence bound to the exact integrated commit/tree (the controlled integrator here is fast-forward only).
2. **`apps/local-runtime/src/app.js` (w777-owned) `v7Integration = createV7LifecycleIntegration({...})` at line 7220** — pass a trusted, owner-configured Local CI gate provider/policy + evidence lookup/store (and an owner-only ingestion route/store for sealed Local CI evidence). The actor must come from the authenticated owner/session, never from an LLM or request narrative. Not edited (ownership).
3. **No HTTP route / UI / persistence / automatic evidence generation** for Local CI evidence or decisions was added.
4. **No pipeline report ingestion adapter** (`scripts/local/pipeline.mjs` report → evidence) was added; callers can build evidence with `createLocalCIEvidence` from the run's factual checks/outcomes. No caching, p50/p95, or report persistence.
5. **Authenticity boundary:** evidence `digest` proves self-consistency only (it is not a signature; a malicious producer could re-seal). `deviceId`, `os`, `architecture`, runtime/toolchain values and artifact/log hashes are caller-supplied observations — the adapter reads git commit/tree from the real repo and optionally compares `requirements.observedArtifactHashes`/`observedLogDigest`, but there is no hardware/TEE/device-signature attestation or KMS/Keychain signing. Reviews and merge authorization are structured records; real principal binding depends on the app wiring in (2).
6. **Scope limits:** local-only, synthetic fixtures, no full L4, no network/GitHub/PR/push/fetch, no KMS/Keychain. No capability-register state promotion was attempted; this evidence is at the workstream commit (lead may update the register).

---

## 9. Verification run (local, 2026-12-25)

```bash
node --test packages/shall-product/test/localCIEvidenceGate.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js
# 31 tests / 31 pass / 0 fail (17 pure + 5 queue hook + 9 real git)

node --test packages/shall-product/test/integrationQueue.test.js \
  packages/shall-product/test/releaseProvenance.test.js \
  apps/local-runtime/test/v10-local-pipeline.test.js \
  apps/local-runtime/test/v10-local-workflow-triggers.test.js \
  packages/shall-product/test/localCIEvidenceGate.test.js \
  packages/shall-product/test/integrationQueueMergeGate.test.js \
  apps/local-runtime/test/local-ci-merge-gate-real-git.test.js
# 107 tests / 107 pass / 0 fail / 0 skipped

node --test packages/shall-product/test/executionPolicy.test.js \
  packages/shall-product/test/egressPolicy.test.js \
  packages/shall-product/test/permissions.test.js
# 41 tests / 41 pass / 0 fail

node scripts/ci/verify-workflow-triggers.mjs --json   # exit 0, ok:true, violations:[]
node scripts/secret-scan.mjs                         # exit 0, 2652 tracked text files, 0 findings (after staging this change)
git diff --check                                     # clean
```

CLI smoke (local temp files, no network): `seal` → `validate` exit 0 valid; `gate` with
sealed evidence → exit 0 `pass`; `gate` without evidence → exit 1 reject with `evidence/missing`.

Files changed: see §1. Full local commit contains only this workstream's files and the
additive `integrationQueue.js` hook.
