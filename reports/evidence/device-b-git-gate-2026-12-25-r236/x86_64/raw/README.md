# DEVICE-B-WORKTREE-OWNERSHIP-PLANNER — w824 evidence (r236)

**Status:** built on Device B, 85/85 tests pass, node --check OK, static purity OK, secret-scan 0 findings — **awaiting Lead/w825 gate. Not integrated.**
**Tree:** `tree-5b69afa374319480` · **Worker:** `w824-device-b-worktree-ownership`
**Device B candidate commit:** `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235`
**Tree:** `3e487bca903c9f8b0797f1e644e7df711c8ad72c` · **Parent:** `32c6857b7e3b342b106419e45817f7c93143dcb2`
**Branch (Device B):** `swarm/device-b-worktree-ownership-planner` at `~/vanthor/work/device-b-worktree-ownership`

Evidence labels: `BUILT_ON_DEVICE_B`, `TESTED_ON_DEVICE_B`, `NODE_CHECK_OK_ON_DEVICE_B`, `PURITY_STATIC_OK_ON_DEVICE_B`, `SECRET_SCAN_CLEAN_ON_DEVICE_B`, `BUNDLE_LOCALLY_VERIFIED`, `NOT_INTEGRATED`, `AUTHORED_VIA_SSH`, `AWAITING_LEAD_GATE`.

---

## 1. Result in one screen

| Item | Value |
|---|---|
| New source | `packages/shall-product/src/worktreeOwnershipPlanner.js` — 2,007 lines, 79,491 bytes, sha256 `cf88b8f8…1ec4` |
| New tests | `packages/shall-product/test/worktreeOwnershipPlanner.test.js` — 1,483 lines, 64,208 bytes, sha256 `e2665daa…8a4` |
| Commit | `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235` — `feat(git): deterministic worktree ownership and safe cleanup planner` — 2 files changed, 3,490 insertions(+), 0 deletions |
| Parent / base | `32c6857b7e3b342b106419e45817f7c93143dcb2` (local coordination worktree HEAD) |
| Tests on Device B | **85 tests, 85 pass, 0 fail, 0 cancelled, 0 skipped** — `/usr/local/bin/node --test packages/shall-product/test/worktreeOwnershipPlanner.test.js` |
| Test duration | `duration_ms 161.603553` (final capture); verification run `duration_ms 167.835269`, wall `283 ms` |
| Syntax | `node --check` exit 0 for source and test (Node v24.15.0) |
| Static purity | `purity-check.txt` — no imports/require/dynamic import, no clock/random/timers/process/I/O tokens, forbiddenHits `[]`, `pass: true` |
| Secret scan on B | `/usr/local/bin/node scripts/secret-scan.mjs` → **0 findings**, 3,254 tracked text files, exit 0 |
| Bundle | `device-b-worktree-ownership.bundle` — 30,435 bytes, sha256 `61f9d504…ae84`, `32c6857b..refs/heads/swarm/device-b-worktree-ownership-planner`, head `1db46c911…` |
| Diff | `diff.patch` — 147,741 bytes, sha256 `7b9f609e…9db1`, cumulative `32c6857b..1db46c911`, 2 new files |
| Local verification | `local-verify.txt` — bundle verify OK; temp repo fetch → head `1db46c911…`, tree `3e487bca…`, parent `32c6857b…`, 1 commit, 2 files |
| Local coordination | this evidence directory only (new files; no local product edits) |
| Integration | none — no push, no PR, no merge, no fetch origin, no `gh` |

## 2. What the module does

`planWorktreeOwnership({ now, tasks, worktrees, leases, agents, policy })` returns a deeply frozen
report with `sideEffects: false`, `deletesAnything: false`, `autoMerge: false`, and
`cleanup.performed: false`. It is a pure planner: zero imports, only the injected `now`, immutable
inputs, deterministic ordering, and no storage/execution path.

### 2.1 Per-task ownership assignment

For every non-terminal task the planner resolves a target branch (explicit, or derived
deterministically as `<branchPrefix><slug(taskId)>` with a hash suffix on slug collisions) and
one of four actions:

| Action | Meaning |
|---|---|
| `reuse` | an existing compatible worktree owns the branch: matching task/agent binding, no lock, no current/lead/protected flag, no device/repo mismatch, matching base, valid lease for active tasks |
| `create_branch` | a pinned existing worktree is compatible but sits on another branch → plan to create/check out the target branch there |
| `create_worktree` | no compatible worktree exists → deterministic new worktree name (`<prefix>-<slug>`) and branch plan |
| `blocked` | conflicting, unknown or malformed ownership evidence (with `blockedReasons` codes) |

Each assignment also carries `status` (`assigned` / `waiting` / `blocked`), `worktreeId`,
`existingWorktreeId`, `candidateWorktreeId`, `planned`, `base` (drift evidence), `blockedReasons`,
`dependencies`, `dependencyState`, `waitingOn`, `startableNow`, `claims`, and `lease` summary.
A terminal task (done/completed/merged/closed/cancelled/canceled/abandoned) gets no assignment.
Duplicate task ids produce one blocked assignment plus a `duplicate_task_id` conflict.

### 2.2 Conflicts

`conflicts` is a sorted list of records with exactly `code, taskIds, worktreeIds, leaseIds, branch,
scope, owners` — only identifiers supplied in the inputs; no timestamps, previous owners or
invented history. Codes emitted include:

- `branch_conflict`, `worktree_conflict`, `duplicate_task_id`, `duplicate_worktree_id`,
  `worktree_wrong_owner`, `worktree_agent_unknown`, `worktree_task_unbound`, `worktree_locked`,
  `protected_current`, `protected_lead`, `protected_flag`, `worktree_missing`,
  `worktree_device_mismatch`, `worktree_repo_mismatch`, `worktree_unknown`,
  `branch_protected`, `branch_locked`, `branch_owned_by_other`, `branch_checked_out_elsewhere`,
  `base_drift`, `base_unknown`, `lease_missing`, `lease_expired`, `lease_released`,
  `lease_expiry_unknown`, `lease_owner_mismatch`, `lease_owner_missing`,
  `lease_branch_mismatch`, `lease_worktree_mismatch`, `lease_conflict`,
  `fencing_token_mismatch`, `fencing_token_missing`.
- Expired/released leases are reported as conflicts even when no active task references them;
  they block only an active task. Duplicate/overlapping active leases also raise
  `lease_conflict` (scopes `worktree`, `branch`, `task`).

### 2.3 Claims, serialization and safe parallelism

Only actual declared claims are used: `files` → `file:<normalized path>`, `claims` → exact
strings (a `file:` prefixed claim is path-normalized). Normalization is limited to slash
direction, leading `./`, duplicate slashes and trailing slash. No glob, directory, branch-name
or history inference is invented.

- `serialization.claimGroups` lists every shared claim with its task ids and each pair's relation:
  `dependency_ordered` (with `preferredOrder`) when a dependency path already orders the pair,
  otherwise `must_serialize` with `preferredOrder: null` (external coordination needed).
- `parallelism.groups` partitions unblocked tasks by dependency layer into claim-disjoint groups;
  `parallelism.parallelSafePairs` lists the pairs inside those groups;
  `mustNotRunInParallelPairs` mirrors the unresolved shared-claim pairs.
- Blocked tasks never appear in a parallel group.

### 2.4 Dependency ordering

`dependencyOrder` reports completed-success vs failed dependencies, missing edges, cycles, layers
and a stable order. A task with unfinished non-terminal dependencies is `waiting` (it keeps its
ownership plan; `startableNow: false`). Missing, failed or cyclic dependencies block the task
(`dependency_missing`, `dependency_failed`, `dependency_cycle`).

### 2.5 Cleanup eligibility (conservative, advisory only)

A worktree is cleanup-eligible **only when all of these hold** and are explicitly supplied:

- exists; **not** current, lead-reserved or flagged protected;
- `locked === false` (**never** unknown); no `processRef`/process count;
- cleanliness requires affirmative evidence: `clean === true` **and** `untracked === false`
  **and** `ignored === false`, with no dirty/uncommitted flag or positive count;
- `unpushedCommits === 0` exactly; `mergedIntoMain === true`;
- no non-terminal task claim (assignedTask or branch/pinned/branch-claim) and its assigned agent is
  not active or unknown; no active lease including unknown-expiry leases;
- `lastActivityAt` is known, not in the future, and at least `policy.cleanupMinAgeMs` old
  (default 24 h; boundary is inclusive).

Dirty, untracked/ignored, unpushed, unmerged, unknown, locked, process-holding, active-task,
active-lease, current/lead/protected and too-recent worktrees are never eligible. Incomplete
ownership evidence (malformed worktree/lease record, duplicate task/worktree id, skipped invalid
task record) and detached (no-branch) worktrees also disable cleanup. `cleanup.candidates[].reasons`
uses the exported `WORKTREE_OWNERSHIP_CLEANUP_REASON_CODES` vocabulary; `cleanup.eligible` lists ids.

### 2.6 Recovery / reclaim suggestions (read-only)

`recovery = { readOnly: true, automatic: false, suggestions: [...] }` with advisory entries:
`reclaim_expired_lease`, `reclaim_stale_lease`, `renew_or_reclaim_expired_lease`,
`attach_active_lease`, `resolve_base_drift`. No deletion, prune, reset or mutation exists anywhere
in the module. Nothing is applied.

### 2.7 Fail closed, bounded warnings, determinism

- Unknown task status, missing owner/agent/device, unknown/inactive agent, agent owner/device
  mismatch, missing/invalid base, malformed claims/dependencies, invalid fencing token,
  unknown pinned worktree, malformed worktree or lease records (`ownership_graph_incomplete`)
  all block assignment instead of guessing.
- `warnings` are deduplicated, sorted, capped by `policy.maxWarnings` (default 50, max 1,000) with
  `warningCount`, `warningsTruncated`, `warningCountsByCode`. Missing optional arrays only warn and
  are never treated as proof that no worktrees/leases exist.
- Every output collection is sorted with a total order; reversing task/worktree/lease/agent/branch
  arrays yields byte-identical JSON (tested, including duplicate worktree ids).
- Inputs are never mutated (tested with deeply frozen inputs); the report is deeply frozen.

## 3. Test coverage (85 deterministic tests)

`test-stdout.txt` shows 85 check-marks and `pass 85 / fail 0 / skipped 0`. Coverage:

- **Report shape / input handling (4):** schema, frozen output, sideEffects false, `now` as
  Date/epoch/offset, zone-less rejection, invalid input typed errors, missing-array warnings,
  default export identity.
- **Assignment (8):** reuse, active reuse with lease+fencing, deterministic create plan, derived
  branch, existing-branch reuse (`createBranch:false`), pinned `create_branch`, slug collision
  uniqueness, terminal tasks excluded.
- **Conflicts (7):** same branch (planned and active), same worktree, duplicate task ids, wrong
  owner (task/agent), unbound agent-only worktree, task-bound worktree without agent.
- **Leases / fencing (13):** expired, released, missing, unknown expiry, fencing mismatch,
  fencing missing, task-vs-worktree fence, owner mismatch, branch mismatch, worktree mismatch,
  two leases same task, other task's active lease, scope conflict on one worktree, expired lease
  on a planned task is advisory only.
- **Fail-closed (12):** unknown status, missing owner/agent/device, unknown agent, inactive agent,
  agent owner/device mismatch, bad base, malformed claims/dependencies, unknown pinned worktree,
  malformed worktree record, malformed lease record, missing/failed dependencies, dependency
  cycles, diamond layers.
- **Base drift / protection (10):** base mismatch, unknown base, branch-record drift, baseDrift
  flag, locked/current/lead/protected/missing worktree, device mismatch, protected/locked branch
  reuse blocks.
- **Cleanup (14):** fully safe eligible; dirty/untracked/ignored; unpushed/unmerged/locked;
  process; current/lead/protected; recent/future/boundary; unknown cleanliness/lock/unpushed/
  merge/activity; active task assignment/branch claim; unknown task/agent; active/unknown-expiry
  lease; expired lease advisory; invalid cleanup policy; mixed list vocabulary; incomplete graph
  and detached worktree; plus boundary at age === minAge and zero minAge.
- **Claims / parallelism (6):** independent tasks in one parallel group (3 safe pairs), shared
  file serialization, path normalization and exact resource claims, dependency-ordered shared
  claim, blocked tasks excluded, no claims → no invention.
- **Determinism / immutability (4):** reversed arrays byte-identical, frozen inputs/outputs,
  conflict record keys, no auto-delete/execute.
- **Warnings (2):** bounded/truncated/sorted counts; malformed task records skipped.
- **Purity static (1):** comment-stripped source scan for imports, require, dynamic import,
  zero-arg Date, forbidden clock/random/timer/process/I/O tokens, safety flags present.
- **Extra protection/determinism (3):** incomplete graph cleanup, protected branch + locked branch
  reuse, duplicate worktree record stable ordering.

## 4. Transfer, Device B worktree, and provenance

- Local coordination worktree
  `.worktrees/worker-824-device-b-worktree-ownership`, branch
  `swarm/device-b-worktree-ownership-planner`, at exactly `32c6857b7e3b342b106419e45817f7c93143dcb2`
  (tree `56e368ee209424b111847d1a7eb40d43f835201d`), clean.
- B bare repo `~/vanthor/repos/vanthor.git` already had both prerequisite commits
  `b467ecc05a4fc34d23835e6bbee9db89a77a645a` and `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9`.
- Thin incoming bundle `b467ecc0..refs/heads/swarm/device-b-worktree-ownership-planner`
  (15 commits, 1,234,737 bytes, sha256 `8f90694a…290c`) created from the local worktree, scp'd to
  `~/vanthor/tmp/w824-worktree-ownership/`, hash matched on B, `git bundle verify` OK, fetched into
  the bare repo, then a **new independent worktree** `~/vanthor/work/device-b-worktree-ownership`
  created at exactly `32c6857b…` on branch `swarm/device-b-worktree-ownership-planner`, clean.
- The five existing Device B worktrees (`device-b-c1-clock`, `device-b-change-impact`,
  `device-b-ci-cache-policy`, `device-b-ci-placement`, `device-b-context-planner`) remain at their
  same HEADs and clean. The pre-existing detached worktree
  `vanthor-b467ecc05a4fc34d23835e6bbee9db89a77a645a` was not touched (it already had one untracked
  `SOURCE_COMMIT` with mtime `2026-12-26T04:49:44Z`, before this session).
- Files were drafted in local `/tmp/w824-worktree-ownership` (staging only, no local product
  edits), scp'd to the new B worktree (sha256 matched on both), then `node --check` and the tests
  were run on B. Commit was created on B with the exact requested message; no push, no PR, no
  merge, no fetch origin, no `gh`, no sudo/router/Kiorly, no downloads/installs; B local AI
  `~/vanthor/ai` untouched. All B writes are under `~/vanthor/`.
- First commit attempt `feef932fe…` was amended only to remove one trailing blank line at EOF
  (`git diff --check` now exit 0); final candidate is `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235`.
- Returned result bundle `32c6857b..refs/heads/swarm/device-b-worktree-ownership-planner`
  (30,435 bytes, sha256 `61f9d504…ae84`) was fetched back by scp, `git bundle verify` OK in the
  coordination worktree and verified in a temp git repo (base from the coordination worktree,
  then the bundle): head `1db46c911…`, tree `3e487bca…`, parent `32c6857b…`, 1 commit, 2 files.
- `diff.patch` is the cumulative `git diff 32c6857b..HEAD` captured on B; `commit.txt` is the
  `git show` identity/stat; `remote-state-before.txt`/`remote-state-after.txt` capture the B
  worktree list and states; `remote-verification.txt` is the full post-commit transcript.

## 5. Limits / what is NOT claimed

- New-only, **unwired** module: no index export, no lifecycle/app wiring, no integration;
  Lead/w825 gates decide.
- Only the targeted 85-test file was run (Node v24.15.0 on Device B, x86_64 Darwin); no full-repo
  suite. The local arm64 machine was used only for authoring feedback (same 85/85).
- Secret scan covers 3,254 tracked text files in the current tree only.
- Pure planner only: nothing is created, deleted, pruned, reset, merged or written; cleanup
  eligibility and recovery suggestions are advisory frozen-report entries.
- Claim overlap uses declared claims only after documented normalization; no glob/directory/
  history inference. Conflict entries reflect supplied records only.
- The 1,234,737-byte incoming thin transfer bundle is a `/tmp` staging artifact and is
  intentionally not committed; only the returned result bundle is in this directory.
- Authored via SSH-coordinated staging transfers; tests and commit executed on Device B. No
  independent second-architecture replay was performed for this round.
- Device B remains initial-execution qualified only; not sustained unattended qualification.

## 6. Evidence files

| File | Purpose |
|---|---|
| `device-b-worktree-ownership.bundle` | Returned result bundle (`32c6857b..1db46c911`), sha256 `61f9d504…ae84` |
| `diff.patch` | Cumulative diff `32c6857b..1db46c911` captured on B (147,741 bytes) |
| `test-stdout.txt` / `test-stderr.txt` / `test-exit.txt` | Exact Node test stdout (85 pass, duration), empty stderr, exit 0 |
| `commit.txt` | `git show` identity, tree, parent, stat of the B candidate |
| `node-check.txt` | `node --check` results for source and test on B |
| `purity-check.txt` | Static purity scan result (imports/clock/random/timers/I/O tokens absent) |
| `secret-scan.txt` | Secret scan transcript on B (3,254 files, 0 findings, exit 0) |
| `local-verify.txt` | Local `git bundle verify` + temp-repo reconstruction of head/tree/parent |
| `remote-state-before.txt` / `remote-state-after.txt` | B worktree list/states before and after; existing worktrees unchanged |
| `remote-verification.txt` | Full post-commit verification transcript from B (identity, stat, tests, scan) |
| `base-transfer.txt` | Incoming bundle/prerequisite/worktree transfer record |
| `evidence.json` | Machine-readable summary of this evidence package |
| `manifest.json` | sha256 inventory of every file in this directory except manifest itself |

## 7. Handoff

Lead/w825: verify the bundle contains `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235`
(tree `3e487bca903c9f8b0797f1e644e7df711c8ad72c`, parent `32c6857b7e3b342b106419e45817f7c93143dcb2`)
on top of base `32c6857b`, inspect `diff.patch`, confirm `secret-scan.txt`, `purity-check.txt`,
`node-check.txt` and `test-stdout.txt`, then run the independent gate. This worker did not
integrate. Local changes are confined to this evidence directory.
