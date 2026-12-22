# V7.1 P0-01 / P0-05 — lifecycle `ready_for_integration` → server-side local integration queue

**Status:** **BUILT · WIRED · FIXTURE_TESTED — PARTIAL (P0-01 / P0-05 service slice; local git delivery only)**.
**Branch:** `swarm/v7-p001-integration` · **Base:** `bd0f70c` · **Task:** `v71-p0-01` / `v71-p0-05` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-268-lifecycle-integration` (work only there; no merge/rebase/push from this worker).
**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-01/P0-05, plus
`docs/implementation/workstreams/v7-p001-lifecycle.md`,
`docs/implementation/workstreams/v7-p001-real-evidence.md` and
`docs/implementation/workstreams/v7-p005-integration-queue.md`.

> **Evidence label: FIXTURE_TESTED only.** The lifecycle is driven by a deterministic local
> fake model (scripted JSON tool calls through the real `LocalCodingAgent` tool loop), real
> temp git repositories, the real `git` binary, real `node --test` child processes, temp
> SQLite through all 67 migrations and the gated loopback test IdP owner (+ second account).
> The reviewer is the deterministic local acceptance checker from w266, not an independent
> LLM reviewer. This is not the installed/packaged app, not an external git host, not a PR
> and not a real provider qualification.

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/lifecycleIntegration.js` | **NEW** — server-side integration adapter: candidate verification/commit builder over the lifecycle-allowed workspace, real git injected operations for the pure queue, allowlisted real combined-check runner, atomic/ff target-ref update after verification, persisted queue doc/bindings, lease/requeue/reject operations and status view. |
| `apps/local-runtime/src/lifecycleRuntime.js` | **modified** — additive `integration` binding + `delivery` fields, `tasks[].attemptArtifacts` (latest-attempt objective file hashes for the candidate), terminal `delivered` status, owner-only `recordIntegrationEnqueued` / `recordIntegrationAttempt` / `recordIntegrationDelivered`, guard against plan edits after enqueue, delivered-run revoke guard. |
| `apps/local-runtime/src/app.js` | **modified** — import + instantiation + workspace resolver (same DB-authorized project/repo/worktree as prompt execution) + six owner-only `/api/v1/v7/lifecycle/runs/:runId/integration/*` routes + `v7Integration` return field; optional `v7IntegrationLeaseMs` / `v7IntegrationRunCommand` seams. |
| `apps/local-runtime/test/v7-p001-integration.test.js` | **NEW** — 4 full-runtime tests (below). |
| `docs/implementation/workstreams/v7-p001-integration.md` | **NEW** — this handoff. |

**No migration / new table / new scheduler / new queue / UI change / package index change.
`packages/shall-product/src/integrationQueue.js` was NOT modified** (it is reused as the pure
state machine). No push, PR, force, fetch-from-remote, provider call or spend.

## 2. What was missing (inspection answer)

The w265/w266 lifecycle ready view had **no commit or base SHA** and no workspace path; it had
`execution {repositoryId?, branch?, worktreeId?}` plus per-criterion evidence. The allowed
workspace is re-derivable from DB rows (`projects` → `repositories.local_path` /
`worktrees.path`) exactly as the prompt path did. The artifact evidence recorded only
per-criterion `observed` values, so the list of changed files for the latest attempt was not
retained. This slice adds:

- `tasks[].attemptArtifacts = { attempt, planRevision, at, artifacts:[{name,sha256,bytes}], tests:[...] }`
  written from the already-normalized objective evidence of the latest non-review outcome
  (reset on new dispatch / plan edit / resume; never a model claim; secret-like files stay
  excluded by the w266 `observeArtifact` rules);
- `integration` binding + `delivery` records (additive fields on the existing run doc);
- a new workforce_settings row `v7.lifecycle.integration.state` holding the pure queue `state`,
  per-run `bindings` (candidate/base/repo/branch/token/checks/bundle) and accumulated
  `targetChecks` (for joint/combined checks).

## 3. Integration flow (real local git, exact SHAs)

```
ready_for_integration lifecycle run (owner-authenticated)
  POST .../integration/enqueue {repository, targetBranch, writerId?, leaseMs?, resourceKeys?}
    owner-only route + owner/tenant/workspace/account revalidation at record time
    resolve the SAME allowed workspace from DB (project/repository/worktree; read-only)
    verify latest attempt artifact evidence == current workspace bytes (fail closed)
    reject non-secret workspace drift since the reviewed attempt; skip only secret-like files
    build a real candidate commit in a DISPOSABLE detached worktree of the target repo
       parent = workspace HEAD (exact base); files copied from verified artifact bytes
       no owner working tree/index is modified; temp worktree removed; candidate ref kept
    open pure queue + acquire single writer lease (monotonic ownership token)
    enqueue candidate {submittedSha, baseSha, changedFiles, resourceKeys, author,title}
    if the actual target branch tip is ahead of the candidate base, observe the tip so the
       pure queue requeues (needsRebase) - base must be an ancestor of the tip
    persist queue doc + binding; lifecycle event `integration_enqueued` (correlation id)

  POST .../integration/integrate {writerId, token}
    idempotent replay if candidate already integrated && actual ref == integratedSha
       (reconciles lifecycle `delivered` after a crash without new commit/worktree/checks)
    refuse expired/stale writer token fail-closed (pure queue)
    refuse dirty target worktree / dirty target main worktree (never clean/reset/checkout)
    read live target ref: if it moved to a descendant => observeTargetBase => requeue + return
       {integrationStatus:'requeued', outcome.kind:'base_drift'}; non-descendant => refuse
    claim candidate (attempt++, token, exclusive resource holds) PERSISTED BEFORE git work
    pure integrateCandidate(state, operations, requiredChecks):
       createWorkspace  -> git worktree add --detach <tmp> <exact base SHAs> (disposable:true)
       rebaseCandidate  -> git cherry-pick candidate inside disposable worktree when base differs
                           -> conflicts: unmerged paths + git cherry-pick --abort, diagnostic
       mergeCandidate   -> git merge --ff-only (or --no-ff for non-ff) inside disposable worktree
                           -> conflicts: unmerged paths + git merge --abort, diagnostic
       runCombinedChecks-> allowlisted argv only (validateAllowedArgv), real spawnSync child,
                           cwd = disposable worktree at exact HEAD == integratedSha; verify
                           candidate/base ancestry; checks = this run's acceptance test
                           commands + all previously accumulated checks for the same target
                           -> every required check must pass; exact candidate/base/integrated
                              SHA echo is validated by the pure core (mismatch => requeue)
       disposeWorkspace -> git worktree remove --force + rm temp root (always, success/failure)
    ONLY if outcome integrated:
       re-read the live target ref == baseShaBefore (else discard in-memory state & requeue)
       re-check target dirty state
       update ref atomically: branch not checked out -> git update-ref <ref> <new> <old>;
                               branch checked out in a clean worktree -> git merge --ff-only
       read back ref and require ref == integratedSha
       persist integrated queue state + accumulated target checks
       lifecycle.recordIntegrationDelivered: status='delivered', delivery.integratedSha ==
          delivery.verifiedRefSha == actual ref SHA, prDraft.integration='local_branch_ref_updated'
       event `integration_delivered` (candidate/base/integrated/ref/checks, correlation id)
    Blocked (combined_check_failed/rebase_conflict/merge_conflict/resource_conflict):
       persist candidate conflict + diagnostics; target ref/base untouched; lifecycle stays
       ready_for_integration with `integration_blocked` event
```

### Owner HTTP surface (all behind the existing central auth gate)

| Method & path | Body | Purpose |
|---|---|---|
| `GET /api/v1/v7/lifecycle/runs/:runId/integration/status` | — | binding, candidate, writer lease, queue base/seq/events, checks, delivery |
| `POST /api/v1/v7/lifecycle/runs/:runId/integration/enqueue` | `{repository, targetBranch, writerId?, leaseMs?, resourceKeys?, resources?}` | Build candidate commit from reviewed artifact evidence, enqueue, acquire writer token |
| `POST /api/v1/v7/lifecycle/runs/:runId/integration/integrate` | `{writerId, token}` | Claim/lease-fenced real git integration + combined checks + ref update + delivered |
| `POST /api/v1/v7/lifecycle/runs/:runId/integration/lease` | `{action:'acquire'|'heartbeat'|'release', writerId?, token?, leaseMs?}` | owner token lifecycle (release allowed after delivery to hand off to next writer) |
| `POST /api/v1/v7/lifecycle/runs/:runId/integration/requeue` | `{reason?}` | owner explicit requeue of a blocked/rejected candidate |
| `POST /api/v1/v7/lifecycle/runs/:runId/integration/reject` | `{reason?}` | owner reject of a blocked candidate (never an integrated one) |

- Signed-out → 401 `auth/not-signed-in`; signed-in non-owner → 403 (central gate + route actor
  check); no owner/tenant/actor field from the body is trusted.
- Status codes: successful state transition (including `blocked` and `requeued` outcomes) →
  200 with `integrationStatus`/`outcome`; validation/lease/stale-token/dirty-target →
  409 or 400 with a stable `code` and optional `details`; pure queue codes are preserved
  (`integration_queue/stale_writer`, `integration_queue/lease_expired`, …) and adapter codes
  start `integration/` (e.g. `integration/run-not-ready`, `integration/artifact-mismatch`,
  `integration/workspace-drift`, `integration/target-worktree-dirty`, `integration/base-drift`).
- Error shape: `{ error, code, details? }`. `integration/enqueue` repeat with the same target is
  idempotent (`idempotent:true`, same token); a different target on the same run → 409
  `integration/already-enqueued`.

### Persistence keys (no migration)

| Row key in existing `workforce_settings` | Content |
|---|---|
| `v7.lifecycle.run.<runId>` (existing) | `integration` binding (candidate/base/SHA/repo/branch/writer/token/checks/bundle), `delivery`, `tasks[].attemptArtifacts`; `status:'delivered'` after verified ref update |
| `v7.lifecycle.integration.state` (new) | `{schema:'shall.v7Lifecycle.integration.state.v1', version:1, queue:<pure IntegrationQueue state>, bindings:{runId→binding}, targetChecks:{queueKey→[{name,argv,expectExitCode}]}, updatedAt}` |

Both are additive JSON rows in the existing KV table; corrupt/unreadable state fails closed
with 503 `integration/state-corrupt` / `integration/state-unreadable`.

## 4. Safety invariants proven by the tests

1. **Owner working tree untouched.** The lifecycle workspace is only read (artifact hashing,
   `git rev-parse`, `git status`); candidate commit build and integration run in fresh
   `git worktree add --detach` directories under `os.tmpdir()`; the owner's dirty lifecycle
   workspace still contains its reviewed changes + secret-like files after delivery.
2. **Dirty target refused, not cleaned.** A modified tracked file + an untracked file in the
   target main worktree cause 409 `integration/target-worktree-dirty`; the ref, both files and
   the exact porcelain status are unchanged and no disposable worktree is created.
3. **Exact base / exact candidate / exact integrated SHA.** Candidate commit has the workspace
   `HEAD` as its single parent (`git rev-list --parents`); for base drift the candidate is
   really cherry-picked onto the new target base; combined checks run with `cwd` in the
   disposable worktree whose `HEAD` is asserted equal to the integrated SHA, and the pure core
   rejects any check result that does not echo all three SHAs (requeue, never integrate).
4. **Ref updated only after checks pass and base still matches.** `git update-ref <ref> <new>
   <old>` (CAS) when the branch is not checked out, or `git merge --ff-only` in the clean
   checkout that has the branch checked out; after either, the ref is read back and must equal
   the integrated SHA before `delivered` is recorded. A failed/raced update discards the
   in-memory integrated state and requeues from the persisted claim.
5. **No push / PR / force / destructive rollback.** No `git push`, no remote fetch, no PR, no
   `--force`, no reset/clean/checkout of owner files; the clone's `refs/remotes/origin/main`
   stays at the base after delivery. Base rollback is refused by the pure queue
   (`observeTargetBase` never accepts a previously observed base; non-descendant target tip →
   `integration/target-ref-diverged`). Owner commits on the target branch are ancestors of
   the delivered ref.
6. **Single writer.** Writer lease is exclusive per canonical local repository + branch;
   ownership token is monotonic; release/acquire gives token 2 and the old token 1 is rejected
   `integration_queue/stale_writer` with no workspace/ref change. Lease heartbeat/expiry use
   the pure core (injected `v7Now` clock).
7. **Joint failure is a semantic conflict.** Candidate A (adds a test asserting `value()==1`)
   is delivered; candidate B (changes `value()` to 2 and adds its own passing test) is
   rebased onto A, then the accumulated combined checks (`shared` test command names include
   both lifecycle run ids) run on the exact integrated commit: B passes, A fails →
   `combined_check_failed` with `semantic:true`, `combined:true`, `targetBranchUnchanged:true`,
   `ownerEditsPreserved:true`, failed/passed check lists, exit-code diagnostics and only the
   three owner choices; target ref stays at A, no new target commit, worktree cleaned, B run
   stays `ready_for_integration` with `delivery:null`.
8. **Base drift requeue.** After enqueue the owner commits to the target branch; the first
   integrate returns `integrationStatus:'requeued'`, `outcome.kind:'base_drift'`, candidate
   `queued` + `needsRebase:true`, attempts 0, ref still the owner commit. The second integrate
   rebases (new candidate SHA, `rebases[0]` from→to on the new base), re-runs checks, and
   delivers with the owner commit as the candidate's parent.
9. **Restart pending.** Queue/binding/token persist across a DB close/reopen. A deliberately
   crashing check runner (injected `v7IntegrationRunCommand`) after the persisted claim leaves
   the candidate `integrating` with the same token/attempt and the ref untouched (worktree
   still disposed); after another restart the same writer token resumes the integrating claim,
   keeps attempt 1, delivers exactly once, and a later replay is idempotent.
10. **Idempotent once.** Repeated `integrate` after `delivered` returns `idempotent:true`, same
    integrated SHA, no new target commit, no new worktree, no new lifecycle revision/event.
11. **Delivered only after actual ref verification.** Lifecycle `recordIntegrationDelivered`
    rejects unless `delivery.verifiedRefSha === delivery.integratedSha`; the service passes the
    SHA read back from `refs/heads/<branch>`. Before that, the run stays
    `ready_for_integration` and `delivery:null`.
12. **Post-enqueue immutability.** Editing the plan after enqueue is refused
    `lifecycle/integration-active`; delivered lease acquire/heartbeat and requeue/reject are
    refused; lifecycle `status` reports `byStatus.delivered`.

## 5. Tests / evidence

Run in `apps/local-runtime`:

```bash
node --test test/v7-p001-integration.test.js
node --test test/v7-p001-lifecycle.test.js test/v7-p001-real-evidence.test.js
node --test ../../packages/shall-product/test/integrationQueue.test.js
```

Observed in this worktree (branch `swarm/v7-p001-integration`, base `bd0f70c`):

- `test/v7-p001-integration.test.js` → **4 tests, 4 pass, 0 fail** (~11s):
  1. *positive*: temp SQLite 67 migrations + loopback IdP owner/second account + real
     LocalCodingAgent scripted local model + deterministic local review → ready; signed-out
     401 / non-owner 403 on integration routes; not-ready 409; tampered workspace artifact →
     409 `integration/artifact-mismatch`; unreviewed extra file → 409 `integration/workspace-drift`;
     enqueue → token 1, candidate commit parented on exact base, changed files
     `['feature.mjs','test.mjs']`, secret `.env`/`memo.txt` not in candidate tree; idempotent
     enqueue; plan edit after enqueue 409; dirty target refused with both files/status/ref
     untouched; release→acquire token 2; old token 1 → 409 `integration_queue/stale_writer`
     with no worktree/ref change; token 2 integrate → real worktree/ff merge/checks/ref
     update; target `main` and `HEAD` == integrated SHA; parent == base; target clean; clone
     `origin/main` still base (no push); workspace repo still dirty/untouched; lifecycle
     `delivered` with `delivery.verifiedRefSha == integratedSha`; `prDraft.integration ==
     'local_branch_ref_updated'`; `integration_delivered` event/correlation id; idempotent
     repeat (commit count unchanged, revision unchanged, one delivered event); delivered
     lease acquire 409.
  2. *joint failure*: two independently green lifecycle runs in separate clean clones of the
     same base; A delivered; B enqueued with `needsRebase:true` on A's tip; integrate B runs
     both accumulated real `node --test` criterion commands on the exact rebased/integrated
     commit → `combined_check_failed` semantic diagnostic with one failed (A's) and one passed
     (B's) check, exit codes, resolution choices; target ref stays A; no extra target commit;
     B stays `ready_for_integration`/`delivery:null`; worktree cleaned; explicit owner reject
     then requeue keeps ref unchanged.
  3. *base drift*: owner commit after enqueue → integrate requeues (`base_drift`, attempts 0,
     ref/owner commit untouched); next integrate cherry-picks the candidate onto the owner
     commit (new rebased candidate SHA, parent == owner tip), runs checks, ff-updates ref,
     preserves `owner.txt`, delivers; `origin/main` still base.
  4. *restart pending*: enqueue → close/reopen (queued state + token persist); reopen with an
     injected crashing check runner → integrate fails after the persisted claim (ref
     untouched, candidate `integrating`, attempt 1, token, worktree disposed); close/reopen
     with the real runner → same token resumes, keeps attempt 1, delivers once; replay is
     idempotent.
- Focused regression (same worktree): `v7-p001-lifecycle.test.js` (3) + `v7-p001-real-evidence.test.js`
  (5) + `packages/shall-product/test/integrationQueue.test.js` (14) → **26 tests, 26 pass, 0 fail**.
- **Root full `npm test`:** **exit 0**, 26 workspace summaries, aggregate **2501 tests / 2457
  pass / 0 fail / 44 skipped** (includes the 4 new integration tests; the base `bd0f70c`
  already carried the w266 5 tests + w267 14 pure tests). The suite rewrote the unrelated
  snapshot `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored to HEAD
  and is not part of this change. Counts are test-run facts, not product completion.

## 6. Honest limits / what this is NOT

1. **Local-only transport.** The target repository is an owner-supplied absolute local path;
   URLs are rejected (`integration/repository-invalid`/`invalid_repository`). There is no
   fetch/push, no remote branch, no PR, no GitHub/GitLab write and no external CI. "Delivery"
   means the local target branch ref (and its clean checkout) equals the integrated SHA.
2. **Not real provider/independent LLM.** Model/verification is the w266 deterministic local
   fixture; P0-06 tiers remain unmet. No real agent identity or signed attestation exists.
3. **Candidate source is the allowed workspace's current uncommitted state.** The candidate
   base is the workspace `HEAD`; changed files must be covered by the latest attempt's
   objective artifact evidence (or be deliberate secret-like exclusions). The workspace state
   at Run time is not snapshotted, so a pre-existing non-secret dirty file is included if the
   worker's changed-file evidence hashed it. A worker that *commits* its work or leaves the
   workspace clean with no diff cannot be integrated (`integration/no-candidate-diff`) — the
   LocalCodingAgent path writes files only. Deletions are applied from git status but were not
   part of a runtime test.
4. **Target must share the base commit.** `integration/base-unknown-in-target` /
   `integration/base-not-ancestor` fail closed when the target repository does not contain the
   workspace `HEAD` or has diverged/rewritten history; no bundle/fetch/patch transfer across
   unrelated histories.
5. **Dirty target is refused, never merged.** Any uncommitted change in the worktree checking
   out the target branch, or in the target repository main worktree, yields 409 and is left
   byte-for-byte untouched. When the target branch is checked out clean, integration uses
   `git merge --ff-only` (updates that clean working tree); when not checked out it uses the
   atomic `update-ref` CAS. A lifecycle workspace that is itself the dirty checked-out target
   branch therefore cannot be self-integrated in place (use a separate branch/worktree or
   target clone).
6. **Combined checks are declared test criterion commands only.** They are the run's
   `verification.type==='test'` acceptance commands with an allowlisted argv (validated by
   `validateAllowedArgv`), plus all checks accumulated from earlier integrations on the same
   target queue. There is no automatic repo-wide test discovery, no CI service, no coverage
   or flake/retry handling; criteria without a `command` fail closed
   (`integration/check-command-missing`) and runs with no test criterion fail
   (`integration/no-runnable-check`). A check that mutates the workspace is not detected after
   the run; only the SHA echo/ancestry gates apply.
7. **Single-process synchronous execution.** `spawnSync`/`git` operations block the Node event
   loop during integrate; leases are not heartbeat-extended while a long command runs (a
   command exceeding the lease would only matter to a concurrent writer; the in-flight
   integrate already passed the token check). Persistence is one SQLite row without an
   explicit cross-process CAS/version check (single connection serialization only).
8. **Repair is requeue/reject only.** After a combined/merge conflict the owner can
   requeue the same candidate or reject it; creating a brand-new candidate commit from a
   repaired workspace after conflict is not implemented (re-run the lifecycle plan/edit and
   a fresh run/enqueue). Plan edits after enqueue are refused to keep the reviewed candidate
   immutable.
9. **No resource auto-declaration.** Shared `resourceKeys` are only what the owner supplies in
   enqueue (the pure queue's canonical kinds); changed files are not auto-mapped to migration
   prefixes/ports. Integrated candidates retain resource holds until explicit release by the
   pure core (same as the core's documented behaviour).
10. **No UI / Mission Control / replay surface, no unified P0-03 policy / P0-11 ledger, no
    signed audit.** Audit is the existing lifecycle event list + pure queue events with
    correlation ids; no remote attestation.
11. **No cross-owner project access / no background worker.** All operations are explicit
    owner-authenticated HTTP calls; there is no automatic integration loop and no pushes in
    the background.

## 7. Rollback

Remove the new `apps/local-runtime/src/lifecycleIntegration.js`, its test and this doc; revert
the additive import/options/instantiation/routes/return-field in `app.js`; revert the additive
`delivered` status, `attemptArtifacts`/`integration`/`delivery` fields and the three
`recordIntegration*` methods + guards in `lifecycleRuntime.js`. Existing
`v7.lifecycle.integration.state` and any `integration`/`delivery`/`attemptArtifacts` run fields
are inert orphan JSON and can be left or deleted; no schema/table to undo and `integrationQueue.js`
is unchanged. Delivered local branch refs remain ordinary git commits in the owner's repos.

## 8. Next slice (do not mistake for done)

1. Real provider/LLM-independent reviewer evidence and signed/attested receipts (P0-06/P0-08).
2. Candidate transport for unrelated repositories (patch/bundle + explicit base attestation),
   plus real auto-detection of shared resources/migration prefixes from changed files.
3. Resume lease heartbeat while long checks run, cross-process CAS/lock for the queue doc,
   and cleanup of dangling candidate refs after delivery.
4. Repair flow after a combined conflict that rebuilds a new candidate commit from a repaired
   workspace, then re-review + requeue.
5. Optional local PR-draft metadata/UI surface in Mission Control and explicit release of
   post-integration resource holds.
