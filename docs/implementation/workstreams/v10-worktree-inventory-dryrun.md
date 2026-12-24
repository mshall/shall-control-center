# V10 — Worktree inventory dry run (WORKTREE-INVENTORY-AUDIT)

> **Status:** BUILT · LOCAL READ-ONLY · **DRY RUN — no deletion performed**
> **Task:** WORKTREE-INVENTORY-AUDIT · **Branch:** `swarm/worktree-inventory-audit` · **Base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
> **Tree:** `tree-5b69afa374319480` · **Worker:** `w669-worktree-inventory`
> **As of:** 2026-12-24T08:28:36Z (12:28:36 Asia/Dubai) · status window 08:26:22Z–08:27:34Z
> **Script:** `scripts/local/worktree-inventory.mjs` · **Evidence:** `reports/evidence/v10-worktree-inventory-2026-12-24.json` (774,693 B, sha256 `c509872e70355b51a0d486bbbbde09382ea14a7c6cb466f7431d44fe052b33e8`)
>
> **Key result:** 669 registered worktrees (1 main + 668 linked), 669/669 statuses covered with 0 errors, 668/668 linked disk measured, **477 strict dry-run cleanup candidates** containing **74,919,448 KiB ≈ 71.45 GiB** of measured linked-worktree disk. A further **163 merged worktrees are blocked only by ignored extras** (mostly `node_modules/`). **Nothing was removed, pruned, or branch-deleted.**

This snapshot is read-only evidence for a later approval decision. It is not a cleanup execution, not a PR/review status check, and not proof that a clean worktree is unused by another agent.

---

## 1. Snapshot at a glance

Final full refresh sweep: `--refresh --status-limit 1000 --disk-limit 1000 --delay-ms 20 --budget-ms 0` from the audit worktree. Concurrency 1 (one child process at a time), 20 ms delay between probes.

| Measure | Value |
|---|---:|
| Registered worktrees | **669** (1 main-checkout + 668 linked) |
| Present / missing | 669 / 0 |
| Locked / detached / bare / prunable | 0 / 2 / 0 / 0 |
| `main` ref | `746928e143607aef4ffc38334b93ff5920a5c324` |
| Commits reachable from local `main` (`rev-list main`) | 1,838 |
| HEAD reachable from main (merge proof) | **644** |
| HEAD NOT reachable from main | **25** (unique commits range 1–13; 199 total; 18 distinct unmerged heads probed) |
| Unique-commit count unknown | 0 |
| Status covered | **669 / 669** · 0 pending · 0 errors |
| Conflict records / conflict entries | 0 / 0 |
| Records with tracked changes | **2** (3 unstaged entries total; 0 staged) |
| Records with untracked entries | **3** (4 untracked entries total) |
| Records with ignored entries | **168** (186 ignored entries total) |
| Linked worktrees disk-measured | **668 / 668** · 0 pending · 0 errors |
| Measured linked disk | **98,978,543 KiB ≈ 94.39 GiB** |
| Strict dry-run candidates | **477** (74,919,448 KiB ≈ 71.45 GiB measured disk) |
| Recent by mtime heuristic (≤24 h) | 149 recent · 520 older (provenance, not liveness) |

Counts of untracked/ignored entries are the **entries Git prints**, not individual files: `--untracked-files=normal` collapses an untracked directory to one entry, and `--ignored=matching` shows a matching ignored directory without recursing into it. `trackedChanges` counts index/worktree records; `stagedChanges` and `unstagedChanges` exclude conflict entries.

## 2. Buckets (sum = 669)

| Bucket | Count | Dry-run candidate | Meaning |
|---|---:|---|---|
| `clean-merged` | **477** | **YES — strict** | linked, present, unlocked, attached branch, HEAD reachable from local `main`, status probed, 0 tracked changes, 0 conflicts, 0 untracked entries, 0 ignored entries |
| `ignored-only-merged` | 163 | no | same clean/merged state, but ignored extras exist → **blocked: ignored-files**. Removing the worktree would delete ignored files Git cannot restore (seen: `node_modules/`) |
| `clean-unmerged-review` | 20 | no | clean tracked tree but 1–13 unique commits not reachable from `main` → **blocked: not-merged-into-main**. "Review" here means only clean + unmerged; no PR data was consulted |
| `ignored-only-unmerged` | 1 | no | unmerged unique commits **and** ignored entries |
| `dirty-unmerged` | 2 | no | unmerged + tracked modifications (`wt-4bb0467a` 2, `wt-23485f12` 1) |
| `untracked-merged` | 1 | no | merged but one untracked entry (`wt-128abc65`) |
| `untracked-unmerged` | 2 | no | unmerged + untracked entries; includes this audit's own worktree before commit (`wt-9a9abcda`, 2 untracked at probe time) |
| `detached` | 2 | no | detached HEAD (`wt-a472467c`, `wt-171c9a14`); both at main-ancestor commits and each also has one ignored `artifacts` entry |
| `main-checkout` | 1 | no | primary working tree (`wt-95795d75`, branch `main`) |
| `locked`, `missing`, `uncertain`, `bare`, `dirty-merged` | 0 each | no | none observed |

All 669 records were present, status-covered, and had a determinate ancestry result. No record was classified `uncertain`.

### Blockers that kept a record off the candidate list (a record may have several)

| Blocker | Records |
|---|---:|
| `not-merged-into-main` | 25 |
| `ignored-files` | 168 |
| `untracked-files` | 3 |
| `dirty-tracked` | 2 |
| `detached` | 2 |
| `main-checkout` | 1 |
| `missing`, `locked`, `bare`, `prunable`, `status-not-probed` | 0 each |

## 3. Dry-run cleanup candidate policy

A record is a **strict dry-run candidate** only when **all** of these hold:

- linked worktree (not the primary `main` checkout), path present;
- not locked, not bare, not prunable, **not detached**;
- attached branch HEAD is reachable from **local** `main` (so 0 unique commits);
- status was probed (same HEAD and index mtime as recorded; final sweep used `--refresh` so every probe is fresh);
- `trackedChanges == 0`, `unmergedEntries == 0`, `untrackedEntries == 0`, **`ignoredEntries == 0`**.

That is exactly the 477 `clean-merged` records (`summary.dryRun.candidateIds`, and `dryRunCandidate: true` in `worktrees[]`). Their measured disk is **74,919,448 KiB ≈ 71.45 GiB**; per-candidate disk ranges 57,030–223,430 KiB, mean 157,064 KiB.

**Not a candidate** (all deliberately excluded, each needs separate human review):

- **163 merged but ignored-extra worktrees** — clean by tracked status and merged, but removal would delete ignored files (e.g. `node_modules/`, `artifacts/`). This is the largest near-miss group and the first follow-up for an approved, explicit cache-removal policy.
- **2 detached worktrees** — clean at main-ancestor commits, but no branch anchor; also carry ignored artifacts.
- **25 records whose HEAD is not reachable from local main** — 20 clean, 1 ignored-only, 2 dirty, 2 untracked; 1–13 unique commits each. Preserve.
- **3 records with untracked entries, 2 with tracked changes, 168 with ignored entries** — some overlap.
- `main-checkout` is never a candidate.

**No deletion was executed.** No `git worktree remove`, `git worktree prune`, `git branch -d`, reset, checkout, or cleanup command is present in the script. If a human later approves a candidate, the proposed operation would be a non-forced `git worktree remove <path>` for that record only. Branch refs are not part of this proposal; deleting a branch would be a separate decision and is out of scope.

### Evidence sample (final snapshot)

Candidate examples:

| ID | Branch | HEAD (10) | Merged | tr/un/ig | Disk KiB |
|---|---|---|---|---:|---:|
| `wt-8cc710ba` | `lead/round130-cp344` | `1f11c96e91` | yes | 0/0/0 | 222,522 |
| `wt-399d99ae` | `train/qa01-dossier-2026-12-24` | `d80da048a4` | yes | 0/0/0 | 223,430 |
| `wt-8a13e124` | `train/r02-w581-f3-2026-12-23` | `2d9ec875dc` | yes | 0/0/0 | 223,006 |
| `wt-0131e9ef` | `swarm/v7-p010-release-provenance-beta-channel` | `f554281b01` | yes | 0/0/0 | 204,588 |
| `wt-0187de11` | `swarm/v10-pwr-model-independent-validation` | `d79be8c8a6` | yes | 0/0/0 | 221,085 |

Near-misses / blocked examples:

| ID | Bucket | Branch | HEAD (10) | unique | tr/un/ig | Disk KiB | Blocker(s) |
|---|---|---|---|---:|---:|---:|---|
| `wt-c7c6cc9a` | ignored-only-merged | `train/mega-2026-12-24` | `2f2dcf7584` | 0 | 0/0/1 | 224,482 | ignored-files |
| `wt-0ff60058` | clean-unmerged-review | `local-first/2026-12-24-steer` | `11f90ecbce` | 11 | 0/0/0 | 224,831 | not-merged |
| `wt-4bb0467a` | dirty-unmerged | `swarm/ux-workspace-hierarchy` | `bbe6e42095` | 12 | 2/0/0 | 225,583 | not-merged, dirty-tracked |
| `wt-23485f12` | dirty-unmerged | `swarm/ux-composer-sync` | `fbd10c8309` | 12 | 1/0/0 | 224,899 | not-merged, dirty-tracked |
| `wt-128abc65` | untracked-merged | `swarm/v63-native-host` | `9ee84ec55f` | 0 | 0/1/0 | 58,146 | untracked-files |
| `wt-9a9abcda` | untracked-unmerged | `swarm/worktree-inventory-audit` | `11f90ecbce` | 11 | 0/2/0 | 225,627 | not-merged, untracked (this audit worktree, before commit) |
| `wt-46d0c9c5` | untracked-unmerged | `swarm/ux-rich-audit` | `65fb73bff3` | 12 | 0/1/1 | 225,403 | not-merged, untracked, ignored |
| `wt-3d49db83` | ignored-only-unmerged | `swarm/ux-rich-responses` | `65fb73bff3` | 12 | 0/0/1 | 225,343 | not-merged, ignored |
| `wt-a472467c` | detached (tmp) | — | `14a47e5891` | 0 | 0/0/1 | 128,405 | detached, ignored |
| `wt-171c9a14` | detached (tmp) | — | `c8ab408a4c` | 0 | 0/0/1 | 111,209 | detached, ignored |

`HEAD (10)` is the first 10 hex characters; the full SHA is in the evidence record. IDs are the first 8 hex of `sha256(worktreePath)` (`wt-` prefix), so they are stable and path-free. A temporary local ID→path map for this snapshot is at `/tmp/w669-candidate-paths.json` (477 entries; not committed). To regenerate path details locally, rerun with `--local-paths` (do **not** commit that output).

## 4. Disk measurement

Scope: **668 linked worktrees**; the primary `main` checkout is excluded. For each worktree the script lists top-level entries and runs `du -sk` on the non-skipped top-level directories, adds apparent sizes of top-level files, and **skips top-level ignored paths reported by that worktree's status** instead of walking them.

| Measure | KiB | Human |
|---|---:|---:|
| Total measured (668 linked) | 98,978,543 | ≈ 94.39 GiB |
| Mean | 148,171 | ≈ 144.7 MiB |
| Median | 147,929 | ≈ 144.5 MiB |
| p95 | 223,002 | ≈ 217.8 MiB |
| Max (`wt-c2afd3e9`) | 226,191 | ≈ 220.9 MiB |
| 477 strict candidates only | 74,919,448 | ≈ 71.45 GiB |

Top-level ignored entries excluded from the measurement: `node_modules` ×162, `artifacts` ×8, `.worktrees` ×1. The exclusion is per-top-level directory only; nested ignored paths were still walked and counted. Therefore this number is **not total on-disk usage** and **not equal to reclaimable bytes**:

- skipped caches (`node_modules`, `artifacts`, `.worktrees`) are not counted in that worktree's `diskKiB`; actual consumption is higher;
- `du` reports allocated blocks; APFS clone/shared extents are not deduplicated across worktrees, so aggregate can overstate unique allocated bytes if clones exist;
- the primary `main` checkout (with its `node_modules`) is not included;
- top-level files are added at apparent size (few KiB difference from block rounding).

Sanity check: candidate `wt-8cc710ba` measured **222,522 KiB**; a direct `du -sk` on that directory returned **222,568 KiB**, a 46 KiB (0.02%) difference from top-level file apparent-size vs block accounting. The measurement is therefore in the right range; the caveats above still apply.

## 5. Latency (final sweep, wall time 136,423 ms; `/usr/bin/time` real 136.49 s)

Milliseconds. Every value is wall time around `spawnSync` inside the script (includes process start).

| Operation | Calls | Total | Mean | Median | p95 | Max |
|---|---:|---:|---:|---:|---:|---:|
| `git worktree list --porcelain -z` | 1 | 708 | 708 | 708 | 708 | 708 |
| `git rev-list <main>` | 1 | 51 | 51 | 51 | 51 | 51 |
| `git for-each-ref refs/heads` | 1 | 45 | 45 | 45 | 45 | 45 |
| `git rev-parse` | 3 | 164 | 54.7 | 60 | 61 | 61 |
| `git rev-list --count <head> --not <main>` (unmerged heads) | 18 | 363 | 20.2 | 20 | 23 | 23 |
| `git merge-base <main> <head>` (unmerged heads) | 18 | 366 | 20.3 | 20 | 24 | 24 |
| `git status --porcelain=v1 -z ...` | 669 | 56,594 | 84.6 | 63 | 183 | 505 |
| `du -sk` (non-skipped top-level dirs) | 668 | 46,628 | 69.8 | 40 | 214 | 595 |

The remaining wall time is the 20 ms inter-probe delay, Python-free Node startup, cache writes, and classification. Status probes were sequential (concurrency 1). Incremental/checkpoint behaviour was exercised before the final refresh: the cache was seeded by partial sweeps (e.g. 664 statuses in ~79.6 s, then 661 `du` probes in ~71.4 s), and catch-up runs probed only the delta (6 statuses in 2.9 s; 6 `du` in 1.5 s; 3 statuses + 3 `du` in 1.9 s). The final `--refresh` run re-probed everything to give one coherent snapshot.

## 6. Repo movement and snapshot limits

This repository is live: other agents were adding and changing worktrees during the audit.

- First `git worktree list` of the audit (≈12:13 GST): **663** registrations. The final sweep started 08:26:20Z with **669** and finished 08:28:36Z. New `ux-*` / `r02-*` worktrees appeared mid-audit; several worktree HEADs moved; a worktree's dirty state flipped between snapshots while other agents were active; untracked counts changed as this audit wrote its own new files.
- The final evidence is a **point-in-time snapshot**: registered set + HEAD/branch from the start of the final sweep, status checked 08:26:22Z–08:27:34Z, disk checked afterwards until 08:28:36Z. Concurrent edits after a probe are not reflected. Treat later reruns as new snapshots.
- `main` remained `746928e143607aef4ffc38334b93ff5920a5c324` (1,838 reachable commits) through the final sweep. Merge proof is against this **local** `main`, not `origin/main`; no fetch occurred.
- "Recent ≤24 h" is a mtime heuristic over the worktree root, git index, gitdir HEAD and branch-tip commit time. It is not evidence that a process is running or that the owner still wants the worktree.
- No PR / review state was checked: network is prohibited, so "review" means only "clean but not merged". There may be active PRs or claims on candidates.
- The audit's own worktree was in the snapshot (`wt-9a9abcda`, untracked-unmerged at probe time, 2 untracked files: the script and evidence before commit). It is not a candidate.

## 7. Read-only / safety verification

**Implemented guards in `scripts/local/worktree-inventory.mjs`**

- Allowlist for Git: `worktree list`, `rev-parse`, `for-each-ref`, `rev-list`, `merge-base`, `status`. Anything else throws before spawning. There is no mutation path and no network call.
- Every Git child gets `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`; ambient `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` / `GIT_COMMON_DIR` are removed from the env. `GIT_OPTIONAL_LOCKS=0` prevents `git status` from rewriting index stat caches.
- Side effects are only: the explicit `--out` evidence JSON, stdout, and a cache file in the OS temp directory (`shall-worktree-inventory-<repo-hash>.cache.json`; default NOT in the repo). This audit used `/tmp/w669-worktree-inventory.cache.json`.
- Default budget is conservative: 48 new status probes, 12 new disk probes, 60 s probe budget, 30 ms delay. Limits/cache are resumable and cache validity is keyed by path-hash id + HEAD + index mtime + TTL.

**Verification performed**

- Synthetic fixture (temp Git repo, 10 worktrees): all buckets matched expected classifications (1 strict candidate `clean-merged`; ignored-only, dirty, untracked, clean-unmerged, dirty-unmerged, detached, locked, staged and main correctly excluded). Partial run with `--status-limit 3 --disk-limit 2` left honest `uncertain` counts and `complete:false`; a second run reused 3 cached statuses and finished `complete:true`. Index mtimes for the fixture were **unchanged** across the runs. Default JSON contained 0 occurrences of the fixture path; `--local-paths` included 10 paths.
- Real-repo write audit: captured all 668 existing index mtime/size pairs, ran `--no-cache --status-limit 5 --disk-limit 5 --delay-ms 20` (5 live status + 4 disk probes), captured again. 0 existing index mtimes/sizes changed; the only new index was `worker-676-r02-recovery-audit` (669th worktree, created concurrently by another agent during the ~2 s window). This is consistent with the fixture check that probes do not write.
- `node --check scripts/local/worktree-inventory.mjs` passed.
- `git diff --check` passed; `node scripts/secret-scan.mjs` exit 0 — 2366 tracked text files, 0 findings (current tree only, includes untracked new files).
- Evidence is path-sanitized: `grep -c '/Users/' reports/evidence/v10-worktree-inventory-2026-12-24.json` = **0**. Records use `wt-xxxxxxxx` IDs, branch names, SHAs and relative location classes (`worktree-dir` / `tmp` / `main-checkout`). No hostname, no credentials.
- No existing source, test, doc, package.json or workflow was edited. Only the three new files in this task were added and committed locally on `swarm/worktree-inventory-audit`.

The fixture check above covers status and disk probes; the real-repo write audit covered a short sample. No claim is made that probes are atomic against writes by other agents to their own worktrees during the sweep.

## 8. Reproduce / run incrementally

```bash
# Safe default: at most 48 status + 12 disk probes, 60s budget, sequential cache in OS temp.
node scripts/local/worktree-inventory.mjs

# Machine-readable evidence for this snapshot (final full sweep, 669 registrations).
node scripts/local/worktree-inventory.mjs --json \
  --out reports/evidence/v10-worktree-inventory-2026-12-24.json \
  --status-limit 1000 --disk-limit 1000 --delay-ms 20 --budget-ms 0 --refresh

# Continue a partial run / catch up newly registered worktrees using the same cache.
node scripts/local/worktree-inventory.mjs --status-limit 64 --disk-limit 16 --budget-ms 60000

# Local-only id → path map for approval review; do NOT commit this output.
node scripts/local/worktree-inventory.mjs --json --local-paths --status-limit 0 --disk-limit 0
```

Useful flags: `--status-limit N`, `--disk-limit N`, `--delay-ms N`, `--budget-ms N` (`0` = no budget), `--status-timeout-ms`, `--disk-timeout-ms`, `--cache <file>`, `--cache-ttl-min N`, `--no-cache`, `--refresh`, `--local-paths`, `--main-ref <ref>` (default `main`), `--repo <dir>`, `--help`. Exit codes: 0 inventory produced, 2 usage/guard error, 1 runtime failure. `--help` is the complete option list.

A partial run is honest by construction: uncovered records stay `bucket: uncertain` with `status-not-probed`; `summary.status.pending`, `summary.disk.pending`, `run.complete` and `run.budgetExhausted` say whether the snapshot is complete. `summary.disk.measured` counts only records with a numeric `diskKiB`.

## 9. Next actions (all need explicit approval; none executed)

- [ ] Have the owner/lead approve a candidate set (477 IDs) or a subset; verify ownership claims before any removal. Do not treat this list as an automatic cleanup queue.
- [ ] Decide the policy for the 163 merged `ignored-only` worktrees (mostly `node_modules/`). Removing them would delete ignored files; a separate, explicit cache-removal approval is required.
- [ ] Review the 20 clean-unmerged and 2 ignored-only-unmerged worktrees (unique commits) before any integration or branch decision; do not delete.
- [ ] Re-run the inventory after the repo settles; counts moved 663 → 669 during this audit.
- [ ] If approved later: remove only the listed worktree paths with non-forced `git worktree remove` one at a time; branch deletion is a separate decision and out of scope here.

---

**Evidence schema:** `shall.local-worktree-inventory.v1` — `repo`, `scope`, `run`, `summary`, `samples`, `worktrees[]`. Each record carries `id`, `role`, `location`, `branch`, `head`, `detached`, `locked`, `bare`, `prunable`, `exists`, `mergedIntoMain`, `uniqueCommits`, `mergeBase`, `lastActivityAt`, `statusCovered`, `statusCheckedAt`, `trackedChanges`, `stagedChanges`, `unstagedChanges`, `unmergedEntries`, `untrackedEntries`, `ignoredEntries`, `bucket`, `blockers`, `dryRunCandidate`, `diskKiB`, `diskCheckedAt`, `diskSkippedTopLevel`. Status/disk counts are null when not probed.
