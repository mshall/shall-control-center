# V7.1 P0-05 — pure deterministic integration queue core (no runtime wiring)

**Status:** **BUILT · FIXTURE_TESTED — pure core only, NOT WIRED; P0-05 service slice only.**
**Branch:** `swarm/v7-p005-integration-queue` · **Base:** `22d363c` · **Task:** `v71-p0-05` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-267-integration-queue` (work only there; no merge/rebase/push).
**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-05 (one writer per target branch, canonical paths/resources, ownership tokens, stale-writer fail-closed, disposable workspace, combined checks on the exact candidate, requeue on base change, conflict diagnostics/choices), plus the V7-B4-01 lease/resource context in `V7_REQUIREMENTS_REGISTER.md` and the P0-01 handoff limits in `docs/implementation/workstreams/v7-p001-lifecycle.md`.

> **Evidence label:** FIXTURE_TESTED. All injected operations, checks and workspaces used by the tests are deterministic in-memory fakes. No real git command, filesystem write, network, database, process, UI, installed app, real repository or real agent was involved. This is not MERGED and not a live integration service.

## 1. Scope files (only these three new files)

| File | Change |
|---|---|
| `packages/shall-product/src/integrationQueue.js` | **NEW** — pure deterministic state machine, canonical identities, writer lease, shared-resource holds, candidate lifecycle, injected workspace validation, diagnostics, snapshots. |
| `packages/shall-product/test/integrationQueue.test.js` | **NEW** — 14 focused tests with an in-memory disposable-workspace fake. |
| `docs/implementation/workstreams/v7-p005-integration-queue.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` export change, no runtime wiring, no route, no scheduler, no database/migration, no UI/client, no lifecycle import, no dependency change, no package-lock change. Parallel work on `app.js` / `lifecycleRuntime.js` is untouched.

## 2. What this slice actually is

A pure, immutable, clock-injected and id-free (IDs caller-supplied or content-hash-derived) server-side model for an integration queue keyed by **canonical repository + canonical target branch**:

- enqueue a candidate with base SHA, candidate SHA, canonical changed files, declared shared-resource keys and author;
- one writer lease per target branch with a strictly monotonic ownership token, heartbeat extension, expiry and fail-closed stale-writer rejection;
- claim a queued candidate (attaining its exclusive shared-resource holds), heartbeat, release or expire the lease, requeue or reject;
- simulate a disposable integration workspace entirely through injected operations: create workspace, rebase when the base drifted, merge, run combined checks, dispose;
- validate that the check result names the exact current candidate SHA, base SHA and integrated commit SHA before any target-base change; a mismatched echo requeues instead of integrating;
- detect a combined failure after two individually green candidates meet in one integrated commit (`combined_check_failed`, `semantic: true`), keep the target unchanged and return structured diagnostics plus owner/repair choices;
- advance the observed target base only after exact-candidate validation passes; drift requeues queued/integrating candidates, releases their resource holds and forces rebase + combined checks again;
- never rewind to a previously observed base, never reject/requeue an integrated candidate, never accept a merge produced on a different base, and never silently resolve a conflict;
- deterministic deep-frozen state, strictly increasing per-queue event sequence and stable SHA-256 state digest.

It is **not** a scheduler, database, HTTP service, git driver or merge executor. Those are deliberately future wiring work (see §12).

## 3. State model

`createIntegrationQueueState()` → frozen `{ schema: 'shall.integrationQueue.state.v1', version: 1, queues: {} }`.

Each `state.queues[targetKey]` (where `targetKey = <canonicalRepository>#<canonicalTargetBranch>`) holds:

| Field | Meaning |
|---|---|
| `target` | `{repository, targetBranch}` canonical. |
| `seq` / `events[]` | Per-queue event counter; event `seq` is strictly `1..N` (`events[i].seq === i+1`) and `queue.seq === events.length`. Events carry no secrets. |
| `baseSha`, `baseGeneration`, `baseHistory[]` | Last observed/verified target base; every change increments generation and appends history. |
| `writerLease` | `null` or `{token, writerId, acquiredAt, lastHeartbeatAt, expiresAt, leaseMs, candidateId}`. |
| `nextOwnershipToken` | Monotonic token source, incremented on every acquisition; tokens are never reused. |
| `candidateOrder[]`, `candidates{}` | FIFO enqueue order and candidate records. |
| `resourceHolders{}` | Canonical resourceKey → `{candidateId, acquiredAt, ownershipToken}`; one holder maximum. |

Candidate record (`schema: 'shall.integrationQueue.candidate.v1'`): `id`, `queueKey`, `title`, `submittedSha`, `candidateSha` (current, may be a rebased commit), `baseSha` (current base it targets), `originBaseSha`, `changedFiles[]` (canonical sorted unique), `resourceKeys[]` (canonical sorted unique), `author {id,name}`, `status` (`queued | integrating | integrated | conflict | rejected`), timestamps, `attempts`, `requeueCount`, `lastRequeueReason/At`, `needsRebase`, `activeAttempt` (`{token,writerId,attempt,startedAt,baseShaAtStart,candidateShaAtStart}` or null), `validation` (`passed|failed|stale` details or null), `conflict` (latest diagnostic or null), `integrated` (`{candidateSha,baseSha,integratedSha,checks,verifiedAt,writerId,token,attempt}`), `rejected`, `rebases[]`.

Every transition returns a **new deeply frozen state**; the input state is never mutated. Object identity of unrelated queues is preserved (tests assert strict reference equality where untouched).

## 4. Public API (all from `packages/shall-product/src/integrationQueue.js`)

All state-changing functions take an explicit `now` (ISO string, `Date` or epoch milliseconds) — there is no wall-clock fallback. They return `{ state, ...result }`; `IntegrationQueueError.code` is the stable machine code (all start `integration_queue/`).

### Identity helpers

| Export | Purpose |
|---|---|
| `normalizeRepository(value)` | Canonical repo identity: https/http/ssh/git URL, scp-style `git@host:owner/repo.git`, `host/owner/repo`, `owner/repo`, absolute local path, `file://` URL. Lower-cases host; strips schemes/userinfo/`.git` for remote spellings; strips trailing slashes and collapses `.`/`..`; case-folds paths for `github.com`, `gitlab.com`, `bitbucket.org`; preserves path case for generic hosts and local paths. Rejects query/fragment, passwords, unsupported schemes and remote `file://` hosts. |
| `normalizeTargetBranch(value)` | Accepts `main` or `refs/heads/main`; rejects other ref namespaces and invalid git branch syntax. |
| `normalizeRepoPath(value)` | Repository-relative POSIX path: backslashes → `/`, collapse `//` and `.`/`..` (never escaping root), Unicode NFC, reject absolute paths, trailing/leading whitespace, control characters and any `.git` segment. Case preserved. |
| `normalizeChangedFiles(list)` | Non-empty array → canonical sorted unique frozen array. |
| `normalizeResourceKey(raw)` / `normalizeResourceKeys(list)` | Canonical shared-resource keys (see §7). Accepts `<kind>:<value>` strings or `{kind, value}`; aliases canonicalised; rejects unknown kinds/invalid ports. |
| `integrationTargetKey({repository,targetBranch})` | Canonical queue key. |

### Queue / candidate transitions

| Export | Inputs (besides `state`) | Effect |
|---|---|---|
| `createIntegrationQueueState()` | — | Empty frozen state. |
| `openIntegrationQueue` | `{repository,targetBranch,now}` | Create or idempotently read a target queue; existing queue returns the same state object (no seq bump). |
| `enqueueCandidate` | `{repository,targetBranch,candidateId?,candidateSha,baseSha,changedFiles,resourceKeys?|resources?,author,title?,now}` | Validates/canonicalises; first enqueue sets the observed base from `baseSha`; deterministic default candidate id `cand_<sha256-derived 16>`; same id + same content is idempotent (`duplicate:true`, same state), same id + different content is `candidate_exists`. |
| `observeTargetBase` | `{repository,targetBranch,baseSha,now,source?}` | Observe target advance: updates base/generation/history, requeues queued/integrating candidates whose base differs (releasing their resource holds), increments their `requeueCount`, clears their active claim/writer-lease candidate slot. Same base is a no-op; any previously observed base is refused (`base_rollback_refused`). |
| `acquireWriterLease` | `{repository,targetBranch,writerId,now,leaseMs}` | Exclusive writer lease → new monotonic `ownershipToken` (1,2,3…). Active lease → `writer_busy`; an expired lease is expired/requeued and reclaimed. |
| `heartbeatWriterLease` | `{repository,targetBranch,writerId,token,now,leaseMs?}` | Validates current token + writer + not expired; extends `expiresAt` monotonically (`max(old, now+leaseMs)`) and updates `lastHeartbeatAt`; stale token → `stale_writer`; expired current token → `lease_expired`. |
| `expireWriterLease` | `{repository,targetBranch,now}` | Explicitly expires a timed-out lease: requeues an integrating candidate, releases its resources and logs `writer_lease_expired`. |
| `releaseWriterLease` | `{repository,targetBranch,writerId,token,now}` | Validates current token; requeues an integrating candidate (`lease-released`), releases its resources and clears the lease. Token stays spent. |
| `claimCandidate` | `{repository,targetBranch,writerId,token,candidateId?,now}` | Claims a queued candidate: status `integrating`, attempt+1, `activeAttempt`, lease `candidateId`, exclusive resource holds. Same candidate+token is idempotent. Missing candidate → `no_queued_candidate`; resource held by another → `resource_conflict` error (use `integrateCandidate` for structured diagnostics). |
| `requeueCandidate` | `{repository,targetBranch,candidateId,now,reason?,candidateSha?,baseSha?,changedFiles?,resourceKeys?|resources?}` | Owner/worker requeue; optional repaired candidate commit/base/files/resources. Clears conflict/validation/rejected, releases resources, recomputes `needsRebase`; integrated candidate refused (`cannot_requeue_integrated`). Queued without updates is a same-state no-op. |
| `rejectCandidate` | `{repository,targetBranch,candidateId,now,reason?}` | Owner choice: status `rejected`, releases resources, records reason; integrated candidate refused (`cannot_reject_integrated`). |
| `releaseCandidateResources` | `{repository,targetBranch,candidateId,now,reason?}` | Explicit owner release of that candidate's shared-resource holds (for example after a completed integration, or after conflict handling). Refused while the candidate is `integrating`. |
| `integrateCandidate` | `{state,repository,targetBranch,writerId,token,candidateId?,now,operations,requiredChecks?}` | The injected-workspace driver (§8): claim if queued, rebase if needed, merge, combined checks, exact echo validation, integrate or block or requeue. |

### Read-only views

`getIntegrationQueue(state,{repository,targetBranch})`, `getIntegrationCandidate(state,{repository,targetBranch,candidateId})`, `snapshotIntegrationQueue(state, optional target)` (deep-frozen clone, scoped when a target is given), `integrationQueueDigest(state)` (stable SHA-256 over sorted-key canonical JSON).

## 5. Canonical identity behaviour (summary + edge cases)

- `https://GitHub.com/Acme/Widget.git`, `ssh://git@github.com/Acme/Widget.git`, `git@github.com:acme/widget.git` and `github.com/acme/widget` all map to `github.com/acme/widget`; `Acme/Widget` shorthand stays provider-less `Acme/Widget`; `https://git.example.com/Team/Repo.git` preserves path case.
- `/Users/me/Repo/../Repo/` and `file:///Users/me/Repo/` both map to `/Users/me/Repo`; local paths keep their actual case and are not `.git`-stripped.
- `.\src//A/../B.ts` → `src/B.ts`; NFC-normalised `é` collides with `e` + combining accent; `/abs`, `../escape` and `.git/config` are rejected.
- Shared-resource kinds and canonical shapes:

| Kind | Example spellings → canonical key |
|---|---|
| `migration_prefix` | `migration:0007_add_users.sql`, `migration_prefix:db/migrations/0007_users.sql`, `{kind:'migration_prefix',value:'0007'}` → `migration_prefix:0007`. Leading digit run of the basename is the prefix; otherwise lower-cased basename. |
| `generated_file` | `generated:./docs/API.md`, `generated_file:docs\API.md` → `generated_file:docs/API.md` |
| `binary` | `binary:dist/./app.dmg` → `binary:dist/app.dmg`; `binary:sha256:<64hex>` → `binary:sha256:<lowercase hex>` |
| `port` | `port:8080`, `{kind:'port',value:'8080'}` → `port:8080` (1–65535 integer only) |
| `deployment_target` | `deployment_target:Production / US-East`, `deploy_target:production/US-East` → `deployment_target:production/us-east` |

Aliases accepted: `migration/migrations`, `generated`, `binaries/binary_asset`, `ports`, `deployment/deploy_target`. Unknown kinds fail closed.

## 6. Writer lease, ownership token and stale-writer fencing

- **One writer per target branch:** only the holder of the current lease token can heartbeat, release, claim a candidate or run `integrateCandidate` for that queue.
- **Monotonic ownership token:** `nextOwnershipToken` increases on every acquisition per queue; never resets on release/expiry. Test evidence: tokens `1 → 2 → 3`.
- **Heartbeat / expiry:** `expiresAt = acquiredAt + leaseMs`; heartbeat extends to `max(current expiry, now + leaseMs)` and cannot move time backwards (`clock_regression`). A heartbeat at `now >= expiresAt` is `lease_expired`; a fresh claim after expiry starts the next token.
- **Stale writer rejection:** wrong/old token or wrong writer → `stale_writer`; current token but expired → `lease_expired`. All four privileged paths (heartbeat, release, claim, integrate) reject stale tokens fail-closed; rejected attempts do not mutate state and cannot invoke injected operations (test asserts zero `createWorkspace` calls).
- **Expiry/reclaim semantics:** expiry/acquire-with-expired-lease requeues an integrating candidate (`lastRequeueReason: 'lease-expired'`), releases its resource holds and clears `activeAttempt`. A new writer re-claims with `attempts + 1`.
- **Explicit release semantics:** release is a safe abort — the integrating candidate returns to `queued` (`lease-released`), resources are freed, the lease is cleared, and the old token is permanently spent. It does not move the target base.

## 7. Shared resources — one holder, exclusive

- Candidates declare resource keys at enqueue (or repaired requeue). Canonical keys are sorted and deduplicated before storage.
- `claimCandidate` acquires **all** declared keys or fails `resource_conflict` with structured holders `{resourceKey, holderCandidateId, holderStatus, holderCandidateSha, acquiredAt, ownershipToken}`. It never partially acquires.
- `integrateCandidate` when a queued candidate cannot acquire resources transitions it to `conflict` with `code: 'shared_resource_conflict'`, `resources[]`, `targetBranchUnchanged: true`, `ownerEditsPreserved: true`, `resolution.status: 'blocked_awaiting_owner'` and the standard choices, **without creating a workspace** and **without touching the target base**.
- Holds persist after successful integration (an integrated change really does own that migration prefix/port/asset) until an explicit `releaseCandidateResources` by the owner, or until the candidate is requeued/rejected/base-drifted (which release them).
- Resources are scoped per target queue: the same `port:8080` can be held independently on another branch/repository queue (tested). `releaseCandidateResources` is refused while the candidate is integrating.
- Test covers migration prefix (alias + basename forms), generated file (path spellings), binary (path spellings + sha256), port (string/number) and deployment target (case/spacing/slashes) all colliding for two candidates, the first holding all five, the second blocked with all five listed in diagnostics, then release → requeue → second integrates and becomes the sole holder.

## 8. Injected disposable workspace and exact combined validation

`integrateCandidate` is the only function that calls injected operations. The core never executes git or touches a filesystem. `operations` must provide all five functions (validated up front):

| Operation | Input | Required result |
|---|---|---|
| `createWorkspace` | `{repository,targetBranch,baseSha,candidateSha,candidateId,attempt,token,writerId}` | `{workspaceId, disposable:true, baseSha, candidateSha}`. Must be a disposable clone of the exact `baseSha` (which includes all owner commits) and exact candidate. Missing `disposable:true` or missing workspace → `invalid_operation_result`; echo mismatch → candidate requeued as stale verification, never integrated. |
| `rebaseCandidate` *(only when candidate base != current target base)* | `{workspaceId,candidateId,candidateSha,ontoBaseSha,attempt,token,writerId}` | `{ok:true,candidateSha:<new commit>,baseSha}` or `{ok:false,conflicts:[...]}`. `ok:false` → `rebase_conflict` diagnostic. A requested rebase with a non-new/invalid candidate SHA, or wrong base echo, requeues as stale verification. |
| `mergeCandidate` | `{workspaceId,candidateId,candidateSha,baseSha,attempt,token,writerId}` | `{ok:true,integratedSha,baseSha}` or `{ok:false,conflicts:[...]}`. `ok:false` → `merge_conflict` diagnostic. A base echo other than the exact current base, an invalid `integratedSha`, or a result equal to the current/historical base is refused and requeued — never accepted as an integration. |
| `runCombinedChecks` | `{workspaceId,candidateId,candidateSha,baseSha,integratedSha,requiredChecks,attempt,token,writerId}` | `{candidateSha,baseSha,integratedSha,passed:boolean,checks:[{name,passed,message?}],diagnostics?}`. Must echo the **exact** current candidateSHA, baseSHA and integrated commit SHA; `passed` must be boolean; `checks` non-empty; every returned check passed; every `requiredChecks` name present and passed. Any mismatch in the three SHAs → `outcome.status: 'requeued'`, `kind: 'stale_verification'`, `code: 'check-result-mismatch'`, no base move. |
| `disposeWorkspace` | `{workspaceId,candidateId,attempt,token,writerId}` | Called on every completed workspace path (success, conflict, stale verification). `{disposed:false}` or thrown error is recorded as `workspaceDisposed:false`/`cleanupError` and an event `workspace_cleanup_failed`; cleanup is best-effort and its failure does not undo an already computed outcome. Missing functions → `invalid_operations`. |

**Flow on a queued candidate:** optional resource pre-check → claim (attempt+1, holds) → createWorkspace → (if `candidate.baseSha !== queue.baseSha`) rebaseCandidate and update `candidateSha/baseSha/rebases[]` → mergeCandidate → runCombinedChecks → success only when every gate above passes → append `candidate_integrated` → advance base to `integratedSha` → append `target_base_advanced` → requeue other queued/integrating candidates that were based on the old base (and release their holds). `disposeWorkspace` is always called.

**Outcome statuses:** `integrated` | `blocked` (`shared_resource_conflict`, `rebase_conflict`, `merge_conflict`, `combined_check_failed`) | `requeued` (`stale_verification`). Errors throw typed `IntegrationQueueError`; notably `candidate_blocked` requires an explicit `requeueCandidate` after `conflict`/`rejected` (the core does not auto-retry).

**Failure output (combined-check example):** `candidate.status = 'conflict'`, `candidate.conflict = {code:'combined_check_failed', message, candidateId, candidateSha, baseSha, integratedSha, checks, failedChecks, missingRequiredChecks, reportedPass, semantic:true, combined:true, diagnostics, targetBranchUnchanged:true, ownerEditsPreserved:true, resolution:{status:'blocked_awaiting_owner', choices:[...]}, at}`. `candidate.validation` records `{status:'failed', stage:'combined_checks', checks, failedChecks, missingRequiredChecks, reportedPass, ...}`. The target base does not move and no integration event is recorded.

**Owner/repair choices** (constant `INTEGRATION_RESOLUTION_CHOICES`, included in every conflict diagnostic): `owner_repair_and_requeue` (repair + requeue via `requeueCandidate` with optional new commit/base/files/resources → fresh rebase + checks), `reject_candidate` (`rejectCandidate`), `leave_blocked` (no-op). No "force", "override", "skip checks" or "rollback" choice exists.

## 9. Base drift, rebase and no destructive rollback

- `observeTargetBase` / an integration base advance only move `baseSha` forward in the observed history. A new SHA equal to any earlier observed base is refused with `base_rollback_refused`; current base is a no-op.
- Drift requeues every queued/integrating candidate whose `baseSha !== newBase` (in-flight one gets `lastRequeueReason: 'base-drift-inflight'`, released resources, cleared `activeAttempt`, lease candidate slot cleared but the writer lease itself is not silently handed to another writer). Already-stale queued candidates are not requeued twice.
- After drift, `integrateCandidate` rebases using the injected operation onto the exact new base, replaces `candidateSha` with the rebased commit (keeps `submittedSha`, appends `rebases[]`), and then runs merge + `runCombinedChecks` on that **new** candidate SHA/base/integrated SHA. The test inspects operation order and the exact args to prove checks were run after rebase on the rebased commit, with `attempt = 2`.
- Owner edits are preserved: drift never rewrites the target back; a new base includes owner changes passed as `baseSha` to the workspace; merge results built on any other base are refused; integrated candidates and previously observed bases cannot be rejected/requeued/rewound.
- **Limit:** the pure core cannot itself prove git ancestry. It rejects rewinding to any previously observed base, but a caller/observer that reports a *never-before-seen* non-descendant SHA as the target base is trusted as the authoritative observation. The future git adapter must attest fast-forward ancestry (e.g. `merge-base --is-ancestor`) before `observeTargetBase`.

## 10. Tests / evidence (observed in this worktree at `22d363c` + new files)

Command: `node --test test/integrationQueue.test.js` in `packages/shall-product` → **14 tests, 14 pass, 0 fail**, duration ~56ms. `npm test --workspace @shall/shall-product` → **657 tests, 657 pass, 0 fail, 0 skipped**.

| Requirement / test concern | Test name in `packages/shall-product/test/integrationQueue.test.js` |
|---|---|
| canonical repo/branch/path/resource normalization | *canonical repository, branch, changed path and shared-resource identities collapse equivalent spellings* |
| enqueue, idempotent duplicate, per-target isolation, independent tokens/holds | *enqueue canonicalises content, is idempotent for duplicates and keeps target queues isolated* |
| one writer claim, monotonic token, heartbeat, expiry/reclaim, stale writer | *writer lease is exclusive, monotonic, heartbeat-extended and reclaims after expiry; stale writers fail closed* |
| both writers stale rejection (1→2→3) | *both previous writers are rejected after ownership moves on (tokens 1 -> 2 -> 3)* |
| release requeues, frees resources, spends token | *releasing a writer lease requeues its claimed candidate, frees resources and spends the token* |
| base drift requeue; rebase; combined checks rerun on new exact base; owner edit preserved; rollback refused | *target base drift requeues in-flight work; integration rebases and reruns combined checks on the new exact base* |
| exact candidate/base/integrated SHA echo required (three mismatch modes then pass) | *combined checks that do not echo the exact candidate, base or integrated commit never integrate and are requeued* |
| two individually green jointly failing → blocked + diagnostics + owner choices + repair path | *two individually green candidates whose combination fails are blocked with diagnostics and owner/repair choices* |
| shared migration prefix / generated file / binary / port / deployment target conflicts, one holder, release + requeue | *shared migration prefix, generated file, binary, port and deployment target claims are exclusive* |
| merge conflict + rebase conflict diagnostics, no base move, dispose called, no checks after failed merge | *merge and rebase conflicts produce diagnostics and owner choices without moving the target* |
| requeue/reject choices, integrated cannot roll back, rejected can be requeued | *requeue/repair and reject work, while integrated candidates and known base history cannot be rolled back* |
| missing required check blocks even with `passed:true` | *a passing result that omits a required combined check is blocked fail-closed* |
| deterministic state/snapshots, event seq, frozen state, immutability, source purity, schema/export surface | *deterministic snapshots, event seq, immutability and purity hold* |
| no-op unrelated queue, strict untouched queue identity, per-target resource independence | *operations on one target queue never mutate or advance an unrelated queue; no-ops return the same state* |

Purity guard in the last test reads the module source and asserts no `Date.now`, zero-arg `new Date()`, `Math.random`, `node:fs`, `node:child_process`, `node:http(s)`, `node:net`, `node:dgram`, `node:worker_threads`, `fetch(` and that the only import is `node:crypto`.

**Root full suite:** `npm test` at repo root → **exit 0**, 26 workspace summaries, aggregate **2492 tests / 2448 pass / 0 fail / 44 skipped** (includes the 14 new tests; previous lifecycle handoff reported 2478/2434/0/44). The suite rewrote one unrelated snapshot `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored to HEAD and is not part of this change. Counts are test-run facts, not product completion or P0-05 closure.

## 11. Honest limits / what is NOT delivered

1. **Not wired.** No production code imports `integrationQueue.js`; no `/api/v1/...` routes, owner authorization/policy boundary, database rows, migration, scheduler hook, `lifecycleRuntime` integration, UI/Mission Control surface, or app-level tests. `app.js` and `lifecycleRuntime.js` were not touched (parallel w266 owns them).
2. **Not real git or real workspaces.** The `operations` contract is a simulation seam; real implementation (git worktree creation, rebase with abort/cleanup, merge, exact SHA assertions, command receipts, disposable directory deletion, `merge-base --is-ancestor` base attestation) does not exist yet. Workspace IDs/commit SHAs are caller-supplied in tests; no commit or push occurred.
3. **No durable persistence / cross-process serialization.** State is an immutable in-memory value; a runtime must persist it atomically (single-writer DB transaction or serialized actor) and use a compare-and-set/version check. The core itself assumes calls are serialized by the caller; no lockfile, DB uniqueness or process fencing.
4. **Base ancestry is only partially verified.** Rewinding to a previously observed base is refused; a never-before-seen non-descendant base SHA is trusted from `observeTargetBase`. The git adapter must attest fast-forward ancestry before calling it.
5. **Checks/evidence are injected assertions.** The core validates exact SHA echoes and boolean check results; it cannot prove the checks are meaningful, were actually executed, cover all risks, or that the merged tree matches outside the injected contract. No independent reviewer/ledger/policy engine.
6. **Semantic/individual-green provenance is caller-provided.** Two candidates are "individually green" in the tests because the same injected check callback passes each alone and fails when both feature sets are in the integrated commit. The core does not record or infer historical candidate-only test runs.
7. **Shared resource semantics are key equality only.** No automatic detection from changed files/paths, no migration dependency graph, no port allocation, no generated-file regeneration. Migration prefix normalisation is deliberately coarse (leading digit run of the basename; otherwise lower-cased basename) and can over-collide names sharing that token; callers must declare exact prefixes.
8. **No automatic owner decisions.** Conflicts stay `conflict`/`rejected` until explicit `requeueCandidate`/`rejectCandidate`/`releaseCandidateResources`; no retries, backoff, fairness, starvation prevention, queue size/event pruning or archival. Events grow in-memory unbounded.
9. **Resources persist after integration until explicitly released.** This is intentional (the integrated change owns the port/migration/generated asset) but means a later candidate with the same key stays blocked until the owner calls `releaseCandidateResources` or the holder is requeued/rejected; no automatic "post-merge release" hook exists.
10. **Cleanup is best-effort.** A failing `disposeWorkspace` is reported (`workspaceDisposed:false`, `cleanupError`, event) but does not reclassify a validated outcome; runtime must alert/retry workspace cleanup.
11. **No efficiency/scale work.** Whole-state canonical JSON digest and deep-freeze copies are for audit/tests, not high-volume production; no pagination or retention policy.
12. **Not full P0-05 or P0-01.** No merged-state verification after applying to real target, no delivery/PR, no lifecycle `ready_for_integration` hook, no broadcast/notification. No change to register counts or completion status; P0-05 remains not complete. The three files are uncommitted until the scoped commit; this branch is never merged by the worker.

## 12. Rollback

Delete the three new files (`packages/shall-product/src/integrationQueue.js`, `packages/shall-product/test/integrationQueue.test.js`, `docs/implementation/workstreams/v7-p005-integration-queue.md`). Nothing else imports them and no existing file was changed. If a later integrator adds the export to `src/index.js`, remove that line too (not done here).

## 13. Next slice (after this pure core)

1. Implement real injected operations with git: create a disposable worktree at the current base, rebase only inside it, read the exact rebased commit SHA, run combined checks with a receipt capturing exit codes and tree SHA, dispose the workspace and assert the real target base did not move; attest fast-forward ancestry before `observeTargetBase`.
2. Wire `lifecycleRuntime`'s `ready_for_integration` candidates into `enqueueCandidate`, add owner-only routes for queue view/claim/heartbeat/release/requeue/reject and diagnostics, persist state with CAS/event seq, and enforce the existing owner/policy/account boundary.
3. Add the real worker protocol: claim → heartbeat while long checks run → complete via `integrateCandidate`; on crash/lease expiry reclaim and revalidate, never accept a stale writer.
4. Add public export (index.js) and package-level integration only after review; add a runtime-level test proving two lifecycle runs cooperate on one target branch queue and that lifecycle stops/review gates are respected.
5. Keep the pure-core evidence honest: `BUILT · FIXTURE_TESTED` here; production wiring and real git runs will need their own receipts.
