# V10 — Worktree hygiene D-06: verified safe cleanup + permanent automation

> **Status:** BUILT · APPLIED (LOCAL ONLY) · **500 safe worktrees removed** · **76.22 GiB reclaimed by du**
> **Task:** D-06 · **Tree:** `tree-5b69afa374319480` · **Worker:** `w748-worktree-hygiene`
> **Branch:** `swarm/worktree-hygiene` · **Base:** `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` (= local `origin/main`, no fetch)
> **As of:** 2026-12-25T18:14:02–18:21:12 Asia/Dubai (14:14:02–14:21:12Z)
> **Script:** `scripts/local/worktree-hygiene.mjs` (54,870 B, sha256 `37d6559a…195196a2`)
> **Plan evidence:** `reports/evidence/worktree-hygiene-plan-2026-12-25.json` (205,135 B, sha256 `5f3333b6…50886a50`)
> **Apply audit:** `reports/evidence/worktree-hygiene-2026-12-25.json` (457,071 B, sha256 `aaef62e5…b3d5ee85`)
>
> **Key result:** 741 registered worktrees → **242** after apply. **500 individually re-verified worktrees removed** with standard non-forced `git worktree remove <path>` in **25 batches of 20**; **0 verification skips, 0 removal failures, 0 branches deleted**. `.worktrees` disk accounting fell **126,180,052 → 46,254,968 KiB** (`du -sk`), a **79,925,084 KiB = 76.22 GiB** reduction. Free space rose **38.9M → 125.5M KiB (4.01% → 12.92%)**.

---

## 1. Before / after

Final apply snapshot (audit JSON `before.summary` / `after.summary`):

| Measure | Before | After |
|---|---:|---:|
| Registered worktrees | **741** | **242** |
| — main checkout | 1 | 1 |
| — linked in `.worktrees/` | 738 | 239 |
| — detached `/tmp` worktrees | 2 | 2 |
| Lifecycle state `active` | 58 | 59 |
| Lifecycle state `protected` | 11 | 11 |
| Lifecycle state `dirty` | 167 | 167 |
| Lifecycle state `unmerged` | 5 | 5 |
| Lifecycle state `stale` | 0 | 0 |
| `merged-eligible` | **500** | **0** |
| `.worktrees` `du -sk` | 126,180,052 KiB (120.33 GiB) | 46,254,968 KiB (44.11 GiB) |
| Filesystem free | 38,920,028 KiB (4.01%) | 125,467,384 KiB (12.92%) |
| Commits reachable from `origin/main` | 2,236 (`origin/main` @ `4bb6d9cb`) | same ref, unchanged |
| HEAD ancestor of `origin/main` | 732 | 229 |

`active` and `idle` are overlapping **activity** labels; the six state counts above partition the inventory
(`active` 58 + `protected` 11 + `dirty` 167 + `unmerged` 5 + `stale` 0 + `merged-eligible` 500 = 741;
after: 59 + 11 + 167 + 5 + 0 + 0 = 242). On the activity axis: **idle 683 → 183**, **active 58 → 59**.

A new worktree `worker-753-macos-skips` appeared while apply was running (recorded after, active);
it was not in the original eligible list and was not touched. `741 − 500 = 241`, plus that new worktree = 242.

### Reclaimed storage

| Measurement | KiB | GiB |
|---|---:|---:|
| `du -sk .worktrees` before | 126,180,052 | 120.33 |
| `du -sk .worktrees` after | 46,254,968 | 44.11 |
| **Δ before − after** | **79,925,084** | **76.22** |
| Sum of `du -sk` of the 500 removed worktrees, measured immediately before removal | 80,254,112 | 76.54 |
| `statfs` free-space delta (includes concurrent activity) | 86,547,356 | 82.54 |

Caveats: `du -sk` is block accounting and APFS shared extents are not deduplicated; the `statfs` delta
includes concurrent filesystem activity by other agents. Per-removed-worktree sizes were 57,072–235,144 KiB
(median 175,156 KiB ≈ 171 MiB), all 500 measured.

## 2. Eligibility policy (fail-closed, all conditions required)

Implemented in `scripts/local/worktree-hygiene.mjs`. A worktree is a candidate only when **all** of these hold:

- path is `<repo>/.worktrees/worker-<n>-*`, present, canonical real path (no symlink escape);
- not the main checkout, not locked, not bare, not prunable, not detached, attached branch exists;
- branch ref resolves and equals the worktree HEAD (`refs/heads/<branch>` == `git rev-parse HEAD`);
- HEAD is an ancestor of local `--main-ref` (`origin/main`; never fetched) — no unique commits;
- fresh `git status --porcelain=v1 -z --untracked-files=normal --ignored=matching --ignore-submodules=none`
  is **empty** (tracked/staged/unstaged/conflict/untracked/**ignored**/submodule state all zero);
- no in-progress Git operation: `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `REBASE_HEAD`,
  `BISECT_LOG`, `BISECT_START`, `AUTO_MERGE`, `sequencer`, `rebase-merge`, `rebase-apply`, or `*.lock` in the worktree gitdir;
- not a protected owner: built-in D-06 active roster (below), this task's own worktree, the main checkout,
  any non-worker-named path, plus optional `--protect <name|path>` values;
- no process reference: full `lsof -nP -w -Fn` open-file scan, `lsof -d cwd` scan, and `ps -axo pid=,command=`
  argument scan all fail to mention the worktree; if lsof/ps cannot be run, **nothing is eligible**;
- last activity (max mtime of worktree root, gitdir index/HEAD/ORIG_HEAD/logs/HEAD, branch-tip commit time)
  is older than `--active-hours` (default/used: **24 h**).

`--plan` is the default and is read-only. `--apply` is refused without `--yes`. The only mutation is
`git worktree remove <absolute-path>` — no force option exists in the CLI or code, branch refs are never
deleted, no `reset --hard`, no `git clean`, no recursive `rm`, no fetch/network, and no prune is executed.

**D-06 active-owner roster excluded by exact path (all still present after apply):**
`lead-local-first`, `worker-746-s01-grid-approval`, `worker-747-skipped-l4`, `worker-748-worktree-hygiene`,
`worker-749-ops-observation`, `worker-750-approval-ui`, `worker-751-help-review`, `worker-752-acceptance`.

## 3. Execution

1. `--plan --skip-disk` at 14:12:30Z (36.6 s): 741 registered; **500 merged-eligible**, 241 preserved.
2. Inspected state/reason counts and the eligible range (`worker-23-*` … `worker-697-*`): none of the 8
   active owners, the main checkout, non-worker paths, or any unmerged/dirty/stale record was eligible.
3. `--apply --yes --batch-size 20 --out reports/evidence/worktree-hygiene-2026-12-25.json` at 14:14:02Z.
4. **25 batches × 20**: every candidate was re-verified immediately before its removal against a fresh
   `worktree list`, a fresh lsof/ps scan, fresh HEAD/branch/ancestor probes, a fresh full status probe and
   fresh operation-marker/mtime checks. **500 removed · 0 skipped at re-verification · 0 failures**.
   Removed 14:15:28Z–14:20:09Z; total wall time 429.7 s (7m10s).
5. Post-apply verification: 242 registered; **0 merged-eligible remain**; 500/500 removed paths are gone;
   **500/500 branch refs still resolve** (branch ref count after: 742); the 8 protected worktrees still exist;
   `git worktree prune --dry-run --verbose` produced no output (missing 0, prunable 0; no prune run).

Batches were bounded at 20 candidates. A candidate that failed any fresh probe would have been skipped and
recorded in `skipped[]`; three consecutive removal failures would have stopped the run (fail-closed).
None occurred; `run.stopReason = "all-eligible-processed"`.

## 4. Why 241 were preserved (before snapshot)

| Reason (counts overlap; a record can have several) | Count |
|---|---:|
| `ignored-files` (mostly `node_modules/`) | 205 |
| `recent-activity` (< 24 h) | 57 |
| `non-worker-name` | 13 |
| `not-ancestor-of-main` / `unique-commits` | 9 / 9 |
| `active-owner-list` | 8 |
| `outside-worktrees-dir` | 3 |
| `process-reference` | 3 |
| `detached-head` | 2 |
| `branch-ref-missing` | 2 |
| `untracked-files` | 5 |
| `tracked-changes` | 3 |
| `main-checkout` | 1 |

State partition: active 58 (57 recent + main process reference; includes the 8 roster paths), protected 11
(non-worker integration/train/lead, detached `/tmp`, worker-ci*), dirty 167 (205 records have ignored files;
3 tracked dirty, 5 untracked, 0 conflicts), unmerged 5 (unique commits not reachable from `origin/main`), stale 0.
Locked 0. Preserved records are deliberately not "safe-by-omission": they need their owner/claim review,
ignored-cache decision or unmerged-commit review. The 500 removed records are only the strict intersection
of every gate in §2. No ambiguous/dirty/unmerged/locked record was removed.

After apply the preserved set is 242: active 59, protected 11, dirty 167, unmerged 5, stale 0; the count
changes include the new `worker-753-macos-skips` worktree and normal branch movement by other live workers.

## 5. Latency and active-workload impact

- `git worktree list --porcelain -z`: 78 ms before; after median **133 ms** (samples 324/133/133 ms; first is warm-up).
- `git status --porcelain=v1 -z` in the main checkout: median **78 ms** after.
- During apply: 1,481 `git status` probes mean 49 ms (p95 93 ms); 500 `git worktree remove` mean 376 ms
  (median 335 ms, max 2,790 ms); 26 refreshed worktree-list calls median 106 ms; 25 candidate `du` chunks mean 257 ms.
- `lsof`/`ps` scans were available before and after. Before: 2 worktrees referenced
  (`worker-704-runtime-identity`, `worker-748-worktree-hygiene`); after: 4 referenced
  (`lead-local-first`, `worker-704-runtime-identity`, `worker-748-worktree-hygiene`, `worker-753-macos-skips`).
  **`activeWorkload.removedPathsStillReferenced = []`** — no removed path has a live cwd/open-file/argument reference.
  The rise is concurrent workload activity (new 753 + lead), not a removed worktree.
- `statfs` free-space delta (82.54 GiB) is reported separately from the `du` delta (76.22 GiB) because it
  includes concurrent activity and block accounting differences.

## 6. Safety verification / limits

- Verified before each batch: fresh worktree registration map; fresh lsof open-file + cwd scan; fresh ps argument
  scan; fresh HEAD/branch/ref/ancestor probes; fresh full status; operation marker and mtime re-check.
- No force flag is accepted by the argument parser (`--force` → usage error); the only mutation string in the
  script is the three-argument `git worktree remove <absolute-path>`; `assertGitAllowed` allowlists read-only Git
  plus that one mutation. No branch deletion path; no prune execution; no network command.
- Branch integrity: all 500 removed branch names remain in `git for-each-ref refs/heads` (742 refs after apply);
  branch tip SHAs in `removed[]` match the recorded head. Main/`origin/main` refs unchanged
  (`main` @ `746928e1`, `origin/main` @ `4bb6d9cb`).
- Evidence is path-free: 0 occurrences of `/Users/`, `/private/`, `/tmp/` in both evidence JSONs (searchable
  identity uses `wt-xxxxxxxx` path-hash ids plus basename/branch/head/size only).
- Snapshot limits: this is a point-in-time check; the repo moved during the run (a new 753 worktree appeared; the after
  inventory reports 5 `branch-head-mismatch` reasons, consistent with live branch-head movement). lsof/ps is a sampled scan per batch, not a kernel lock. There is no network PR/claim
  verification (offline by rule); ownership evidence is the supplied active roster, basename, process scan
  and recent mtime. Eligibility required all tracked content to be merged into `origin/main`; branch refs (and the
  evidence commits they point at) were never deleted by this task.

## 7. Reproduce / use

```bash
# Default read-only plan (prints summary, writes optional path-free evidence)
node scripts/local/worktree-hygiene.mjs --plan --out reports/evidence/worktree-hygiene-plan-2026-12-25.json

# Apply only idle + clean + fully merged worker worktrees, re-verifying each, in 20-worktree batches
node scripts/local/worktree-hygiene.mjs --apply --yes --batch-size 20 \
  --out reports/evidence/worktree-hygiene-2026-12-25.json

# Raise the active-owner roster explicitly / extra active owner
node scripts/local/worktree-hygiene.mjs --plan --protect worker-999-new-task
```

`--active-hours N`, `--max-remove N`, `--main-ref <local-ref>`, `--skip-disk`, `--json`, `--help`.
Exit 0 = plan produced / apply completed (failures cause exit 1); 2 = usage or guard refusal.
The built-in D-06 roster is in `DEFAULT_PROTECTED_NAMES`; add new active owners with `--protect`.
`--apply` always re-computes eligibility from scratch; the plan is not an offline approval token.

---

**Evidence schema:** `shall.local-worktree-hygiene.v1` — `policy`, `repo`, `before`, `disk`, `eligible[]`,
`preservedSamples` (12 per state, path-free), `removed[]` (500 entries: id/name/branch/head/size/batch/result),
`skipped[]`, `failures[]`, `batches[]`, `after`, `summary`, `latency`, `activeWorkload`, `safety`, `prune`, `run`.
