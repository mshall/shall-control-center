# DEVICE-B-CHANGE-IMPACT-PLANNER — w810 Device B evidence

**Task:** DEVICE-B-CHANGE-IMPACT-PLANNER · **timeline tree:** `tree-5b69afa374319480`
**Worker:** w810-device-b-change-impact · **Local coordination branch:** `swarm/device-b-change-impact-planner`
**Delegated by:** lead · **Local coordination base HEAD:** `3b1a9711345012051f69f26cd3ddb6799babdef3`

> **Result:** a new pure `changeImpactPlanner.js` module and its 50-test suite were
> authored via SSH, syntax-checked, tested and committed **on Device B**
> (`vanthor-intel-worker`). The returned commit bundle plus all evidence is in this
> directory. **Nothing was integrated locally and no local product file was edited.**
> The local coordination change is this evidence directory only.

## Result at a glance

| Item | Value |
|---|---|
| Device B commit | `81035bf0c7baee3bab464322489255ac1abb0bcc` |
| Device B tree | `d15cfe923c977c11f5cc7ccb39c422c2aad87b86` |
| Parent / task base | `3b1a9711345012051f69f26cd3ddb6799babdef3` |
| Base tree | `2f204a56b81b3ce30f0141116a54c964bf275438` |
| Device B branch | `swarm/device-b-change-impact-planner` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-change-impact` |
| Commit message | `feat(git): deterministic change-impact and conflict prediction planner` |
| Diffstat | 2 files changed, 4056 insertions(+) — both new files, no existing file touched |
| New source | `packages/shall-product/src/changeImpactPlanner.js` — 2902 lines, 123277 bytes, sha256 `e64e7ec4…95fe78` |
| New test | `packages/shall-product/test/changeImpactPlanner.test.js` — 1154 lines, 49991 bytes, sha256 `cbfe3650…da4bfd1` |
| Tests (Device B, post-commit) | **50 tests · 50 pass · 0 fail · duration_ms 166.948239** · exit 0 |
| Syntax check (Device B) | `/usr/local/bin/node --check` on both files: exit 0 |
| Static purity scan (Device B) | `forbidden_code_hits=NONE`, `imports_found=0`, `sideEffects: false` present |
| Bundle | `device-b-change-impact.bundle` — 36715 bytes, sha256 `179e392d…ccf0b8`, thin (requires `3b1a9711…`) |
| Bundle ref | `refs/heads/swarm/device-b-change-impact-planner` → `81035bf0…` |
| Device B worktree after commit | clean (`git status --porcelain` empty) |
| Local product files edited | **NONE** (local commit is evidence only) |
| Evidence labels | `BUILT_ON_DEVICE_B` · `TESTED_ON_DEVICE_B` · `NOT_INTEGRATED` · `AUTHORED_VIA_SSH` |

## What the module does

`planChangeImpact({ now, changes, graph, ownership, policy })` is a **pure, zero-import,
deterministic, unwired** planner that closes change-impact / conflict prediction
**before assignment**. It returns a deeply frozen report with `sideEffects: false` and a
required injected `now` (no clock, randomness, timers, network or filesystem access).

It computes, from caller-supplied data only:

1. **Per-task impact closure** — declared + estimated files, **transitive reverse
   dependents** (BFS over `file → importer` edges), tests attached by the graph (plus
   declared tests), public interfaces/contracts (declared plus `interface` graph edges
   on closure files), schema/migration targets, config files, lockfiles and owning
   packages. Every closure file carries its reasons and minimum depth
   (`closure.allFileReasons`).
2. **Likely overlap with other proposed tasks** — `conflictPairs` with direct overlap,
   impact-only overlap (transitive surface), interface/contract overlap, schema
   target overlap, config overlap, lockfile overlap, shared-component overlap, shared
   package scope and shared test overlap.
3. **Likely overlap with active work / queues / claims** — `ownershipConflicts` compare
   the closure against `activeWorktrees`, `queues` and `claims` (`taskIds`, `writer`,
   `branch`, `baseSha`, `changedFiles`). An entry that belongs to the same taskId is
   treated as the task's own work, not a conflict. A missing ownership snapshot is
   **unknown**, never "no other work".
4. **Risk score with explicit factors** — 14 named factors, each with `points`,
   `status`, `observed` and `rationale`; `risk.score` is exactly their sum (capped at
   100), `risk.rawScore` is the uncapped sum, `risk.ceiling` adds the maximum of any
   unavailable factor. Risk levels: medium at 25, high at 50 (policy-overridable).
5. **Conflict pairs / groups** — connected components over the predicted pairs with a
   group `mode` (`serialize` / `contract_first` / `split_files` /
   `parallel_with_notice`), severity and pair ids.
6. **Shared-file ownership needs** — `sharedFileOwnership` lists each contested file
   with proposed task ids, current owners and `needs`
   (`assign_single_writer`, `coordinate_with_active_owner`,
   `coordinate_with_queued_owner`, `split_files_or_coordinate`), plus per-task
   `ownershipNeeds`.
7. **Dependency ordering** — edge `A → B` ("A before B") when B directly touches a file
   that is a reverse dependent of A's files (B depends on A's file), when B declares a
   dependent interface A touches, or via explicit `dependsOn` / `dependsOnFiles`. Kahn
   topological sort with lexicographic tie-break; Tarjan SCCs report cycles.
8. **Sequential vs parallel recommendation** — `scheduling.strategy` (`parallel`,
   `parallel_with_coordination`, `parallel_in_waves`, `sequential`,
   `hold_for_verification`, `resolve_cycles_first`, `needs_input`), deterministic
   `scheduling.waves` (dependency order + high-severity hard-conflict separation),
   `waveByTask`, rationale codes, and per-task `posture`, `wave`, `parallelEligible`.
9. **Required coordination** — `coordination` items: `split_files`, `contract_first`,
   `migration_order`, `lockfile_single_writer`, `shared_component_owner`,
   `config_coordination`, `package_scope_coordination`, `rebase_order`,
   `coordinate_with_active_owner`, `coordinate_with_queued_owner`,
   `break_dependency_cycle`, `schema_migration_sequence`, `test_overlap_review`.
10. **Confidence / unknowns / warnings** — `confidence` (score 0..1, level, reasons),
    per-task confidence, `unknowns` with `blocking` flags, `warnings`, `dataQuality`
    and a static `limits` list.

### Fail-closed rules (never silently zero)

* Missing/empty graph → `graph_unavailable`, blocking → `status: needs_verification`,
  `scheduling.strategy: hold_for_verification`, no waves, `task.wave: null`,
  `task.parallelEligible: false`.
* `graph.complete === false` (or `partial`/`truncated`) → `graph_partial`, blocking.
* A declared/estimated/test/boundary file not present in the graph → `unknown_file`,
  blocking; `task.unknownFiles` lists it.
* A task with no files → `task_without_files`, blocking.
* Directory/glob path, traversal or absolute path → blocking unknown
  (`unexpanded_path`, `path_traversal`, `absolute_path`).
* Traversal limits hit (`maxTraversalDepth`, `maxClosureFiles`) → `closure_truncated`,
  blocking.
* Missing ownership snapshot → `ownership_unavailable`, blocking. An ownership entry
  without `changedFiles` / an unrecognized ownership field → `ownership_partial`,
  blocking. `{ activeWorktrees: [], queues: [] }` (or `{}`) is an explicit assertion
  that there is no other work.
* Boundary boolean flag without a path/target → `boundary_path_unknown`, blocking.
* `unknown_impact` charges 15 points and lifts a low risk level to medium
  (`levelBasis: 'unknown_floor'`).
* Historical conflict rates are optional. Absent → factor `status: 'unavailable'`,
  `points: null`, `risk.ceiling` includes its max (30); never invented or counted as 0.
  Supplied entries require a rate in `[0,1]` **and** integer `samples >= 1`; invalid
  entries are ignored with a warning.
* A dependency cycle → `status: needs_resolution`, `scheduling.strategy:
  resolve_cycles_first`, `dependencyOrder.complete: false`, `order: []`,
  `waves: []`, `break_dependency_cycle` coordination.

### Risk factors and default weights

| factor | points |
|---|---|
| `direct_file_overlap` | 25 |
| `active_ownership_overlap` | 25 |
| `interface_overlap` | 20 |
| `lockfile_boundary` | 20 |
| `dependency_cycle` | 20 |
| `schema_boundary` | 18 |
| `shared_component` | 15 |
| `unknown_impact` | 15 |
| `impact_overlap` | 12 |
| `queued_ownership_overlap` | 12 |
| `reverse_dependent_fanout` | 10 (2 per dependent, capped) |
| `interface_touch` | 8 |
| `config_boundary` | 6 |
| `historical_conflict_rate` | 30 × caller-supplied rate |

Thresholds: medium ≥ 25, high ≥ 50. `policy.risk.weights`,
`policy.risk.thresholds`, `policy.risk.fanoutPointsPerDependent`,
`policy.maxTraversalDepth` (default 16), `policy.maxClosureFiles` (default 5000) and
`policy.confidence` thresholds are overridable; unknown policy fields and any attempt
to pass `allowMerge` / `autoApprove` are rejected with `invalid_policy`.

### Never authorizes, never mutates

`authorization` is always `mergeAuthorized:false`, `autoMerge:false`,
`autoApprove:false`, `assignmentAuthorized:false`, `mutationAllowed:false`,
`requiresHumanReview:true`. `predictionOnly:true`, `conflictObserved:false` (top
level and on every pair/group). There is no `approved` field. Conflicts are labelled
predictions, not observed events.

### Canonical input (short)

```js
planChangeImpact({
  now, // Date | ISO string | epoch ms, REQUIRED
  changes: [{
    id, taskId?, declaredFiles?, files?, estimatedFiles?, tests?,
    interfaces?, schemaTouches?/schema?/migrations?, touchesSchema?,
    configFiles?/config?, touchesConfig?, lockfiles?/lockfile?, touchesLockfile?,
    dependsOn?, dependsOnInterfaces?, dependsOnFiles?
  }],
  graph: {
    complete?, knownFiles?,
    edges: [{ from, to, type: 'imports'|'deps'|'tests'|'package'|'interface' }],
    files: { [file]: { imports?, deps?, tests?, package?, interfaces?, dependents? } },
    sharedComponents?
  },
  ownership: {
    activeWorktrees?: [{ taskId?, taskIds?, id?, writer?, branch?, baseSha?, changedFiles }],
    queues?: [ ...same ], claims?: [{ path, taskId?, writer? }],
    historicalConflictRates?: [ {taskId|path|pair, rate, samples} ] | { byTask?, byFile?, byPair? }
  },
  policy?
})
```

`sharedComponents` is also accepted at top level or under `ownership`:
`[{ id, files, consumers?, owners? }]`, `{ [id]: { files } }` or `{ [file]: { id } }`.
Changes sharing a `taskId` merge into one task. Duplicate change ids and missing ids
are rejected with typed `ChangeImpactPlannerError` codes.

### Output (short)

`schema`, `kind`, `generatedAt`, `now`, `sideEffects`, `advisoryOnly`,
`predictionOnly`, `conflictObserved`, `authorization`, `status`, `summary`, `counts`,
`scheduling`, `taskOrder`, `dependencyOrder`, `tasks`, `conflictPairs`,
`conflictGroups`, `ownershipConflicts`, `sharedFileOwnership`, `sharedComponents`,
`coordination`, `warnings`, `unknowns`, `confidence`, `dataQuality`, `limits`,
`policy`.

## Verification (all on Device B unless noted)

```text
cd ~/vanthor/work/device-b-change-impact
/usr/local/bin/node --check packages/shall-product/src/changeImpactPlanner.js
/usr/local/bin/node --check packages/shall-product/test/changeImpactPlanner.test.js
/usr/local/bin/node --test packages/shall-product/test/changeImpactPlanner.test.js
```

* Node `v24.15.0`, Device B host `Mohameds-MBP`, user `shall`, git `2.50.1 (Apple Git-155)`.
* Post-commit `node --test --test-reporter=spec …`: **tests 50 · pass 50 · fail 0 ·
  cancelled 0 · skipped 0 · duration_ms 166.948239**, exit 0. Wall time for the SSH
  invocation: 0.43 s. Captured in `test-stdout.txt` (0 bytes stderr).
* The exact assignment command (without `--test-reporter`) was also run post-commit on
  Device B: **tests 50 · pass 50 · fail 0 · duration_ms 157.337594**, exit 0; captured in
  `exact-command-stdout.txt`.
* The same 50 tests passed in a pre-commit run on Device B
  (`duration_ms 204.167208`, exit 0) on the identical blobs.
* `node --check` exit 0 for both files (post-commit), captured in `node-check.txt`.
* Static purity scan on Device B (`purity-check.txt`): `forbidden_code_hits=NONE`,
  `imports_found=0`, `sideEffects: false` present, exports present. The test suite also
  reads the module and asserts zero imports / no `Date.now(`, `new Date()`,
  `Math.random(`, timers, fetch, filesystem, process or console references.
* Tests cover: policy validation; `now` required/valid; empty changes; id validation;
  taskId merge; closure with transitive reverse dependents; tests/interfaces/schema/
  config/lockfile boundary; unknown file; missing graph; zero-file task; partial graph;
  estimated files; glob/traversal/absolute paths; ownership missing/empty/partial;
  active & queued ownership conflict; own-worktree exemption; shared file single-writer;
  direct overlap; impact-only overlap; interface dependency order; explicit dependsOn /
  dependsOnFiles; lexicographic topo order; dependency cycle; self-dependency; unknown
  dependency reference; schema overlap; schema-only boundary; lockfile overlap; config
  boundary; shared component hit (array and map forms); component overlap; connected
  conflict groups + hard-conflict wave split; historical supplied/unavailable/invalid
  and pair-scoped; risk factor sum/cap; confidence drop; sorted warnings/unknowns;
  input reordering byte-equality; deep freeze/no input mutation/no Date; static purity;
  never auto-approve; graph edge form ≡ adjacency form; files-map dependents/interfaces;
  knownFiles-only graph; disjoint parallel recommendation.
* Local (scratch only, before transfer) the same suite also passed 50/50.

## Bundle and local verification

```bash
# On Device B, a thin bundle of the single new commit (requires the base):
git bundle create ~/vanthor/tmp/w810-change-impact/device-b-change-impact.bundle \
  3b1a9711…..refs/heads/swarm/device-b-change-impact-planner
```

* `device-b-change-impact.bundle` — 36715 bytes, sha256
  `179e392d14d048a961900ffbf09469b0d102ab791d9a38046b0c667670ccf0b8`.
* Contains `refs/heads/swarm/device-b-change-impact-planner` →
  `81035bf0c7baee3bab464322489255ac1abb0bcc`; requires
  `3b1a9711345012051f69f26cd3ddb6799babdef3` (present locally).
* Locally: `git bundle verify` → okay; fetched into verification-only ref
  `refs/w810-verify/device-b-change-impact-planner` (no merge, no checkout); that ref
  has commit `81035bf0…`, tree `d15cfe92…`, parent `3b1a9711…`; `git diff --numstat`
  shows the two new files only; committed-blob sha256 values match; local HEAD stayed
  `3b1a9711…` on `swarm/device-b-change-impact-planner` and the local product tree is
  unchanged versus base. Full log: `local-verify.txt`.
* The 214 MB base transfer bundle was a staging artifact and is **not** committed here.
* Device B sibling worktrees were not touched: `device-b-c1-clock` @ `53fc1c32b60b`,
  `device-b-ci-placement` @ `714a5952d4e5`, `device-b-context-planner` @ `64764fbf985b`
  (all clean before and after).

## Evidence files

| File | Purpose |
|---|---|
| `device-b-change-impact.bundle` | Thin git bundle of the Device B commit (requires `3b1a9711…`) |
| `change-impact.diff` | Full unified diff of the Device B commit (`git show --format= --patch`) |
| `device-b-commit.txt` | Commit metadata (sha/tree/parent/branch/status/diffstat) |
| `test-stdout.txt` | Post-commit Device B `node --test --test-reporter=spec` output (50/50) |
| `exact-command-stdout.txt` | Post-commit Device B output of the exact command `node --test packages/shall-product/test/changeImpactPlanner.test.js` (50/50, duration_ms 157.337594) |
| `test-stderr.txt` | Empty stderr capture (0 bytes) |
| `node-check.txt` | Post-commit Device B `node --check` output for both files |
| `purity-check.txt` | Device B static purity scan output |
| `local-verify.txt` | Local bundle verify / fetch / tree / diff / blob hash log |
| `evidence.json` | Machine-readable evidence record |
| `manifest.json` | sha256 inventory of every file in this directory except itself |
| `README.md` | This document |

## Honest limits and not done

* SSH-coordinated authoring: the captured syntax, purity and 50-test runs were executed
  **on Device B**. Local work was drafting in `/tmp`, transfer and evidence coordination
  only; no local product file was edited.
* Not integrated: no export added to `packages/shall-product/src/index.js`, no runtime
  route/queue wiring, no package-wide test run (only the new test file plus `node
  --check` on the two new files), no push, PR, merge, origin fetch or `gh` call.
* The plan is advisory only and unwired; it does not read the repository, does not
  apply anything and never authorizes a merge or assignment. It is a pure forecast /
  planner; the lead / w811 gate decides how to use it.
* Predictions depend entirely on caller-supplied graph, shared-component map, ownership
  snapshot and historical rates. Unknown or partial data is held for verification
  rather than assumed safe; absent history is never estimated.
* Risk scores are additive, policy-weighted relative indicators, not calibrated
  probabilities. Conflict rates require caller-supplied `rate` + `samples`.
* Impact closure follows **reverse** dependency edges (importers) from the declared/
  estimated files; forward dependencies are used only for ordering. Files not linked by
  the supplied graph are not discovered. Interfaces are declared or graph-exposed ids,
  not semantic API signatures.
* Dependency ordering derives from graph reverse-dependent overlap, explicit
  `dependsOnInterfaces`, and explicit `dependsOn` / `dependsOnFiles`. Same-file overlap
  is a conflict, not an ordering; cycles are reported and never silently broken.
* Test fixtures are synthetic with an injected `now`; no real Device B telemetry or
  benchmark was used.
