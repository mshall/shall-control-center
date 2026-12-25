# Storage Pressure Inventory + Central Storage Manager — 2026-12-25

> **Status:** COMPLETE — READ-ONLY inventory + plan; manager + synthetic tests built; **0 deletions**.
> **Task:** STORAGE-PRESSURE-MANAGEMENT P0 (founder Round 230 critical risk addendum) · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/storage-inventory-management` · **Base:** `40b35a3237d4591bddf0a23b06adc6fad9394417` (= local `origin/main`, verified)
> **Window:** 2026-12-25 23:12–23:27 +04 (19:12–19:27Z); host macOS 27.0.1 / arm64 / Node v24.15.0 / git 2.54.0.
> **Evidence:** [`reports/evidence/storage-inventory-2026-12-25.json`](../../reports/evidence/storage-inventory-2026-12-25.json) (exact worktree plan + measured inventory) · [`reports/evidence/storage-budget-plan-2026-12-25.json`](../../reports/evidence/storage-budget-plan-2026-12-25.json) (manager dry-run plan).
> **Code:** [`packages/shall-product/src/storageBudget.js`](../../packages/shall-product/src/storageBudget.js) · [`scripts/local/vanthor-storage-manager.mjs`](../../scripts/local/vanthor-storage-manager.mjs) · [`scripts/local/vanthor-storage-policy.json`](../../scripts/local/vanthor-storage-policy.json) · [`packages/shall-product/test/storageBudget.test.js`](../../packages/shall-product/test/storageBudget.test.js).

**Bottom line (2026-12-25T19:26:58.935Z).** `/Users/shall` is **926.303 GiB** total with **60.345 GiB free (93.49% used, `df` 94%)**; policy pressure = **critical** (`critical-free-bytes`, `warn-free-bytes`, `below-min-free-bytes`). **281** registered worktrees: only **3** are cleanup-eligible — **721,492 KiB = 0.688 GiB = 738,807,808 bytes** — all clean, inactive, merged into `origin/main`, with branches preserved on any future removal. Existing D-06 hygiene `--plan` independently agrees on the same 3. **Nothing was removed, pruned, reset or moved.** The large consumers below still need owner approval; the biggest (`w541-cdk-*` 64.43 GiB, Chrome `code_sign_clone` 309.71 GiB du-accounted, app-version backups 38.33 GiB) are **not** auto-deletable by the new manager.

---

## 1. Filesystem snapshot and method

| Measure | Start (23:12:02) | Evidence snapshot (19:26:58.935Z) |
|---|---:|---:|
| Capacity | 926.303 GiB | 926.303 GiB (994,610,155,520 B) |
| Free | 55.836 GiB | **60.345 GiB** (64,795,009,024 B, 6.51%) |
| Used | ~94% | **93.49%** (929,815,146,496 B; `df` says 94%) |
| Inodes | n/a | 655,669,914 total · 632,763,760 free (3% used) |
| Mount | `/System/Volumes/Data` (`/dev/disk3s5`) | same |

`df -k /Users/shall` at snapshot: `971298980 1K-blocks total · 877139948 used · 63276376 avail (94% capacity) · 22906154 inodes used · 632763760 ifree (3%)`.

The disk is **live**: free space moved +4.5 GiB during the 14-minute scan (55.8 → 60.3 GiB) and kept moving afterwards. Every number is a point-in-time snapshot; the evidence file records `snapshot.capturedAt` and the JSON `snapshot.freeBytes` used by the manager plan. Free space was **not** caused by anything this task did (no deletion, no prune, no Docker command, no network).

**What was run (read-only):**

- `fs.statfsSync('/Users/shall')` + `df -k /Users/shall` + `df -i` (capacity / free / inodes).
- `/usr/bin/du -sk` for single roots and `/usr/bin/du -k -d 1` for `$TMPDIR`, `~$HOME/Library`, `~/Library/Application Support`, `~/Library/Caches`, `~/Applications`, `/private/tmp` (sizes only).
- Git metadata only: `git worktree list --porcelain -z`, `git for-each-ref refs/heads`, `git merge-base --is-ancestor <head> origin/main`, `git rev-list --count mainHead..head`, `git rev-list --left-right --count upstream...HEAD`, `git status --porcelain=v1 -z --untracked-files=normal --ignored=matching --ignore-submodules=none`; filesystem mtimes; one `lsof -nP -w -Fn` (open files + cwd) and `ps -axo pid=,command=` scan.
- Read-only cross-check: `node scripts/local/worktree-hygiene.mjs --plan --skip-disk --out /tmp/w791-hygiene-plan.json` (D-06 script; no `--apply`), 21.4 s; output outside the repo.
- Manager dry-run: `node scripts/local/vanthor-storage-manager.mjs --inventory reports/evidence/storage-inventory-2026-12-25.json --json --out reports/evidence/storage-budget-plan-2026-12-25.json` (read-only; dry-run default).

**Boundaries honoured:** zero network, zero credentials/Keychain, zero spend, zero Kiorly data/config read (Kiorly size is `null`/unmeasured), no personal file contents read (sizes/names only), no Docker CLI call, no deletion, no worktree/branch removal, no `git prune`, no `reset`/`clean`, no repo settings changed. New files only; no existing file edited.

**Caveats (also embedded in evidence JSON):**

- `du` is block accounting and **not additive**: APFS clones share extents and are not deduplicated (Chrome `code_sign_clone` is the obvious overcount; app backups likewise). The top-10 sum exceeds physical capacity.
- Deleted-but-open files are invisible to `du`; no reclaim was assumed from them and no such measurement was made.
- `du` stderr was not aggregated; permission-denied subtrees are lower bounds for those paths.
- `du` counts include files touched by other concurrent agents; the environment is live.
- Chrome/app-backup sizes are **reclaim upper bounds**, not guaranteed physical gains. Any removal must be followed by `df -k` measurement (as D-06 did).

Path tokens used in evidence/docs: `$HOME=/Users/shall`, `$REPO=/Users/shall/Documents/Peraonal/Work/ShallControlCenter`, `$TMPDIR=/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T`.

---

## 2. Top 10 consumers (top-level measured roots; do NOT add)

| # | Path | GiB (du) | Note |
|---:|---|---:|---|
| 1 | `$TMPDIR/../X/com.google.Chrome.code_sign_clone` | **309.709** | APFS-clone du-accounted **upper bound**; not unique blocks; do not remove while Chrome runs |
| 2 | `$TMPDIR` | **149.586** | w541-cdk 64.43 · shall-* 62.58 · jest_dx 12.75 · caches 3.75 · other 5.43 (see §3) |
| 3 | `$HOME/Library` | 87.120 | Application Support 44.29 · Developer 16.58 · Containers 14.33 · Caches 10.50 · other |
| 4 | `$REPO` | 55.270 | of which **.worktrees 54.567**, .git 0.308, node_modules 0.071 |
| 5 | `$HOME/Library/Application Support` | 44.288 | Cursor 21.41 · Claude 16.41 · kimi-desktop 2.02 · shall-control-center 0.99 · other |
| 6 | `/private/tmp` | 41.149 | claude-501 14.33 · s-OOnzhw3X 4.10 · psvc-clean 1.30 · pw-browsers 0.69 · other |
| 7 | `$HOME/Applications` | 39.273 | includes **153 hidden `.Shall Control Center*` copies = 38.333 GiB** |
| 8 | `$HOME/.ollama/models` | 34.860 | local AI model weights |
| 9 | `$HOME/.claude` | 28.864 | unrelated user data — size only, never touched |
| 10 | `~/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw` | 21.951 | allocated blocks of a sparse file; 3 live containers (do not prune volumes) |

Other measured roots (not top-10): `.cache` 2.289 · `.dsh` 1.702 · `.npm` 1.646 · `.codex` 1.403 · `~/Downloads` 0.625 · `~/Library/pnpm` 0.344 · `~/Library/Logs` 0.232 · `~/Library/Developer/CoreSimulator` 16.577 · `~/Library/Developer/Xcode/DerivedData` 0 (0 KiB).

> **Not additive.** `$HOME/Library` overlaps its Application Support/Caches rows; `$REPO` overlaps `.worktrees/.git`; `$HOME/Applications` overlaps app-backups; `$TMPDIR` overlaps w541/jest. The top-10 sum (812.07 GiB) is not a partition: it exceeds the 865.96 GiB statfs used figure's non-overlapping coverage and APFS clones/shared extents are not deduplicated (the 309.709 GiB Chrome row is an upper bound). Per-path `consumers` rows (29) with the same caveat live in the evidence JSON.
>
> **`df` vs statfs used accounting.** `snapshot.usedBytes` is `totalBytes − freeBytes` from `statfs` (929,815,146,496 B = 865.96 GiB) and `usedRatio` is that over total (93.49%). macOS `df`'s `Used` column (877,139,948 KiB = 836.57 GiB) plus `Available` does not add to its 1K-block total (30.88M KiB difference is macOS accounting); its `Capacity` is its own used/(used+available) ratio (≈93.3%, printed 94%). Both agree the volume is 94%-full territory; the manager uses the statfs numbers.

### 2.1 `$TMPDIR` breakdown — REPORT ONLY, never auto-deletable

| Entry | Count | GiB |
|---|---:|---:|
| `w541-cdk-*` (CDK staging) | 14 | **64.432** |
| `shall-*` | 296,713 entries | 62.580 |
| `jest_dx` | 1 | **12.753** |
| node-compile-cache + tsx-cache-501 + swc-node-501 + metro-cache | 4 | 3.745 |
| `kiorly*` | 6,508 entries | 0.541 |
| `kx-*` | 5,208 entries | 0.107 |
| all other | — | ≈5.43 |
| **total** | 338,675 children | **149.586** |

`w541-cdk-*` is still **14 dirs × 4.60 GiB = 64.432 GiB**; it was not touched and is **not** eligible for automatic action (unknown temp, owner decision; see D-06 audit §8.1 for the liveness-check + approval proposal). `jest_dx` (12.75 GiB) was actively written by Jest earlier; `du` now shows it exists and is large. `$TMPDIR` is modelled as a **protected** category (`tmp-staging`) in the policy: quota only, zero reclaim, no plan action.

---

## 3. Worktree classification (all 281 registered)

Evidence: `worktrees.records` (all 281), `worktrees.counts`, `worktrees.cleanupEligible`. Reference `origin/main` = `40b35a3237d4`; active window 24 h; scan at 19:26:45Z.

**Exclusive state (sums to 281):**

| State | Count | Meaning |
|---|---:|---|
| `cleanup-eligible` | **3** | clean + ancestor of main + inactive + all protections pass → listed below |
| `active` | 85 | recent (<24 h) or process-referenced (open file/cwd/argv) |
| `active-worker` | 7 | current workers 787–793 — excluded regardless of mtime |
| `main-or-lead` | 4 | main checkout + 3 `lead-*` worktrees — always excluded |
| `protected` | 9 | locked/detached/outside `.worktrees`/non worker name/branch mismatch, etc. |
| `dirty` | 168 | inactive, any non-clean status including untracked and ignored |
| `unpushed` | 5 | clean + inactive, not ancestor of main, unique commits and no upstream |
| `unmerged` | 0 | clean, pushed elsewhere, not merged into main |
| `stale` | 0 | missing path / prunable (none) |

**Overlapping signals (not a partition):** merged into `origin/main` **269** · not merged **12** (5 `unpushed`, 2 `dirty`, 2 `lead-*`, 3 active workers) · recent <24 h **93** · process-referenced **4** · current-worker roster **7** · lead **3** · dirty flag **227** (includes active/protected) · untracked entries **5** · ignored entries **223** · `recoverable` **53**.

`recoverable` = clean + inactive + branch ref exists and equals worktree HEAD + no operation markers: the directory content is reconstructible from the branch. It is **not** a deletion class; 3 of the 53 are eligible, the rest are blocked by no-merge/upstream/other gates. **`eligible` is only the `cleanup-eligible` state.**

State ladder (fail-closed, first match): `stale` → `main-or-lead` → `active-worker (787..793)` → `active` (recent | process | op-marker) → `protected` (locked/detached/non-worker/outside/non-canonical/branch missing/mismatch) → `dirty` (any of tracked/staged/conflict/untracked/ignored) → `cleanup-eligible` → `unpushed` → `unmerged`. The current worker names (`worker-787-wire-ci-gate` … `worker-793-token-accounting`), the main checkout and all `lead-*` names are excluded explicitly.

### 3.1 Only 3 cleanup-eligible worktrees (measured with `du -sk` after classification)

| Name | Branch (preserved) | HEAD | Last activity (UTC) | KiB | GiB |
|---|---|---|---|---|---:|---:|
| `worker-695-help-ui-scope` | `swarm/help-ui-scope` | `39987273ecd6` | 2026-12-24T18:02:52Z | 238,880 | 0.228 |
| `worker-698-l4-budget` | `swarm/local-l4-budget` | `54ec467544d3` | 2026-12-24T17:25:52Z | 239,004 | 0.228 |
| `worker-699-help-ui-a11y` | `swarm/help-ui-live-audit` | `852f6c32eee7` | 2026-12-24T18:00:37Z | 243,608 | 0.232 |

**Estimated reclaim: 721,492 KiB = 738,807,808 bytes = 0.688 GiB** (`du -sk` of the eligible three only; every other worktree was not measured for reclaim). All three: `git status` fully empty incl. ignored, HEAD == branch ref, HEAD ancestor of `origin/main`, no unique commits, no op markers/locks, no process reference, last activity > 24 h ago, inside `.worktrees/worker-<n>-*`. **Nothing was removed**; Lead decides.

**Cross-check with the existing D-06 hygiene tool** (`--plan --skip-disk`, 19:20:55–19:21:16Z, 21.4 s): `registered 281`, `eligible 3` — exactly the same three names/branches/heads. Its states: active 94 · protected 11 · dirty 168 · unmerged 5 · stale 0 · merged-eligible 3 (it counts main + `lead-local-first` as active and two lead worktrees as protected because its state order differs; 94+11+168+5+3 = 281). Same 281 and same eligible set; no conflict.

**If the Lead/Owner approves the 3:** run the existing hygiene tool with `--apply --yes` (after a fresh `--plan`), or run `vanthor-storage-manager.mjs --apply --yes --approval-token <token>`; both keep branches and use non-forced `git worktree remove`. The new manager additionally re-validates live (git registry, branch/head, merge-base, full status, op markers, age, process scan) right before removal. **Not executed here.**

The other 278 worktrees are **not cleanup-eligible**: 93 recent/active signals, 4 process-referenced, 7 current workers, 3 lead + main, 9 protected, 168 dirty (223 have ignored files, 5 untracked entries), 5 unpushed with unique commits. Do not force, prune, reset or `git clean`; keep branches.

---

## 4. Reusable central storage manager (new)

### 4.1 Files

| File | Purpose |
|---|---|
| `packages/shall-product/src/storageBudget.js` | pure policy/quota/pressure/admission/plan/apply core; no import-time I/O; built-ins only |
| `scripts/local/vanthor-storage-manager.mjs` | CLI: read-only `--plan` by default; guarded `--apply --yes --approval-token`; JSON/text/out |
| `scripts/local/vanthor-storage-policy.json` | proposed per-device policy (device A local M5 + independent future device B) |
| `packages/shall-product/test/storageBudget.test.js` | 19 synthetic tests (temp repos under OS temp dir only; no network) |

### 4.2 Policy (`storagePolicy.v1`, proposed — owner sign-off still needed)

| Device | Budget | minFreeBytes | Pressure thresholds |
|---|---:|---:|---|
| `device-a-m5-local` (local) | 994,610,155,520 B (926.30 GiB) | 80 GiB | warn ≤140 GiB free · critical ≤80 GiB · emergency ≤40 GiB; growth admission blocked from `warn` |
| `device-b-remote` (future remote) | 512 GiB | 64 GiB | warn ≤100 · critical ≤64 · emergency ≤32 GiB; **independent**; `networkProbe:false`; no probe/write |

Device B is policy-only: nothing assumes remote storage expands the M5 disk/RAM, and **no network probe or remote write was attempted**. Its budget/quota is independent of device A. (Budgets/thresholds/caps are owner-facing **proposals**, not measured facts.)

Per-category caps and reservations for device A (bytes in policy JSON; GiB below). `reservedBytes` is the floor that is never counted as reclaimable; `reclaimableBytes = max(0, used − reserved)` and only for evictable, non-protected categories; `kiorly` is unmeasured/protected (never walked, quota only).

| Category | Used (du) GiB | Cap GiB | Reserve GiB | Reclaimable GiB | Flag |
|---|---:|---:|---:|---:|---|
| `kiorly` | **unmeasured** | 180 | 120 | 0 | protected — no action |
| `local-ai-models` | 34.86 | 30 | 15 | 19.86 | over-cap |
| `ci` | 16.58 | 24 | 10 | 6.58 | within-cap |
| `caches` | 14.78 | 12 | 4 | 10.78 | over-cap |
| `worktrees` | 54.57 | 40 | 0 | 54.57 | over-cap |
| `logs` | 0.23 | 2 | 0 | 0.23 | within-cap |
| `downloads` | 0.63 | 5 | 0 | 0.63 | within-cap |
| `app-backups` | 38.33 | 8 | 2 | 36.33 | over-cap |
| `docker` | 21.95 | 24 | 12 | 9.95 | within-cap |
| `chrome-clones` | 309.71 | 5 | 0 | 309.71 | over-cap (du upper bound) |
| `tmp-staging` | 149.59 | 60 | 10 | 0 | protected — report only |

`overCapCategories` = local-ai-models, caches, worktrees, app-backups, chrome-clones, tmp-staging. Category totals are **du-accounted, not a partition** and are not additive. `kiorly` is intentionally `null` — no Kiorly data/config was walked.

**Admission control.** `evaluateAdmission({device, snapshot, category, bytes, categoryUsedBytes})` returns `{allowed, reasons}`. At pressure ≥ warn (or the category/device `admissionBlockAtOrAbove`) non-protected categories are blocked (`pressure-warn|critical|emergency`); also blocked if projected free < `minFreeBytes` (`min-free-floor`) or usage + request > `capBytes` (`category-cap`). Unknown category / invalid input fail closed. Protected Kiorly is exempt from the pressure gate but still capped and still subject to the absolute floor. With the current snapshot at **critical**, cache and local-AI-model downloads are **blocked by this policy** (as are other non-protected growth requests).

### 4.3 Plan (dry-run; `reports/evidence/storage-budget-plan-2026-12-25.json`)

`buildPlan` = snapshot → `classifyPressure` → `computeQuotas` → `actions`. The generated plan has **12 actions**:

- **3 `auto-eligible` `worktree-cleanup`** (the §3.1 names; `estimatedAutoReclaimBytes` 738,807,808) — only these can ever be applied, after live re-validation;
- **9 `owner-review-only` advisories** — kinds `cache-eviction` (caches, docker, chrome-clones), `download-staging` (downloads), `log-rotation` (logs), `retention` (worktrees, local-ai-models, ci, app-backups) — owner-review only; the manager **never** executes these;
- 0 excluded (all candidate records that claim `eligible` carry all proof flags; any record missing a flag is excluded — fail closed).
- `estimatedOwnerReviewReclaimBytes` ≈ 448.6 GiB is a du-accounted upper bound and **not** an additive physical guarantee (dominated by the 309.71 GiB Chrome clone row).
- `approval.token` in that JSON (`fb48f6ff…e4672` at generation time) is a **digest of the plan**, not an approval. Any fresh plan re-issues it; `--apply` refuses unless `--apply --yes` is passed with the token that matches the *current* recomputed plan.
- Never automatic: Kiorly/protected categories, user temp, unknown paths, download contents, dirty/untracked/ignored worktrees, unpushed/unmerged branches, locked/busy/current-worker/lead/main checkouts, every non-worktree action.

### 4.4 Apply guards + live re-validation

`applyPlan({plan, approvalToken, apply, yes, repo, ...})`:

1. without `apply:true` returns a dry-run receipt (`wouldApply`, nothing runs); `--apply` without `--yes` throws; missing/mismatched token throws; a plan edited after approval fails the digest.
2. only `execution:'auto-eligible' AND kind:'worktree-cleanup'` actions are considered; unknown auto kinds → `notExecuted` (`unsupported-auto-kind`); owner-review actions → `notExecuted`; a token recomputed over a tampered plan still cannot make an unknown kind/out-of-tree target delete anything.
3. before each removal, **live re-validation** (`revalidateWorktreeCandidate`): path inside `.worktrees/worker-<n>-*`, canonical, not protected; `git worktree list` shows it registered/not locked/not prunable/not detached with the same branch+HEAD; branch ref == HEAD; `git merge-base --is-ancestor HEAD main`; `rev-list --count main..HEAD == 0`; full `git status` (tracked/staged/conflict/untracked/**ignored**) empty; no MERGE_HEAD/REBASE/sequencer/*.lock markers; last activity older than `--active-hours` (24 h default); process scan **available** and no open/cwd/argv reference. Any failure → skipped, worktree remains.
4. the **only mutation** is `git worktree remove <absolute path>` (exact argv, no `-f`/`--force`, no branch deletion, no prune, no rm -rf, no network). Optional `--archive-dir <dir>` writes a `shall.storageWorktreeRecovery.v1` record (path/branch/head); `recoverWorktreeRecord` re-adds via non-destructive `git worktree add <path> <branch>` after checking the branch/head still match (tested round-trip). Branch refs are always preserved.
5. non-worktree eviction is never executed; `candidates` from an inventory are accepted only when `verified:true`, absolute path under a policy-managed root for a known non-protected category, sensible size, allowed kind; everything else is excluded with a reason (`not-verified`, `outside-managed-roots`, `protected-category`, `unsupported-kind`, `unknown-category`, `missing-size`).

CLI: `node scripts/local/vanthor-storage-manager.mjs --help`. Default `--plan` is read-only. Exit codes 0 ok, 2 usage/guard refusal, 1 runtime failure, 3 partial apply. Default device is `device-a-m5-local`; `--policy`, `--device`, `--repo`, `--main-ref`, `--active-hours`, `--protect`, `--archive-dir` are configurable. **No `--apply` was run in this task.**

### 4.5 Tests — 19/19 pass

`node --test packages/shall-product/test/storageBudget.test.js` → **19 pass, 0 fail** (temp dirs/repos only; no network; cleaned by the tests). Coverage:

- snapshot/statfs normalisation, exact warn/critical/emergency boundaries, min-free floor, used-ratio thresholds, device-budget overrun, device independence, policy validation;
- quotas/reservations: over-cap, reclaimable above reserve, protected = 0 reclaim, unmeasured = null;
- admission: cache/model growth blocked at warn/critical, min-free floor, category cap, unknown category, Kiorly floor/cap;
- plan: only fully verified records auto-eligible; dirty/untracked/ignored/tracked/unpushed/unmerged/recent/process/locked/current-worker/lead flags all block; all four advisory kinds; unverified/unknown/out-of-root candidates excluded;
- apply guards: dry-run default, `--yes` required, token binding/tamper detection, unknown kinds/out-of-tree targets refused even after re-token, exact non-forced argv;
- real synthetic git repos: clean merged inactive removal keeps branch; archive/recover round-trip; re-validation blocks recent, process-referenced, unavailable-scan, locked, late untracked, modified tracked, post-approval new commit; no branch deleted; recovery refuses occupied path/outside `.worktrees`/wrong head;
- CLI: `--help`, `--plan --json` dry-run, wrong-token `--apply` refused, no files deleted.

---

## 5. Urgent recommendations — owner approval required, NOT executed

1. **`$TMPDIR/w541-cdk-*` — 14 dirs, 64.432 GiB (highest-confidence reclaim).** Confirm no CDK process/open handle owns them, then owner-approved removal (D-06 audit §8.1). Report-only here; never auto; do not delete now.
2. **Chrome `code_sign_clone` — 309.709 GiB du-accounted (upper bound).** Apfs clones share blocks. Gracefully quit Chrome/automation first, check `lsof`/`pgrep`, remove a **small verified batch**, measure `df` before/after, then decide the rest. Do not remove while Chrome runs. Prevent recurrence with Chrome for Testing + graceful `browser.close()`.
3. **Hidden app-version backups — 153 `.Shall Control Center*` copies, 38.333 GiB** in `$HOME/Applications`. Keep the newest verified copy per app; prune older ones only after owner approval. The currently installed app copies are 0.27 GiB each.
4. **Worktree eligible pool — only 3 (0.688 GiB).** If the Lead/Owner approves, a fresh hygiene `--plan` then `--apply --yes` (or the new manager with token) can remove exactly those 3 without branch deletion. Do not prune; the other 278 are not eligible (168 dirty, 85 active, 7 current workers, 9 protected, 4 main-or-lead, 5 unpushed).
5. **`jest_dx` 12.753 GiB** inside `$TMPDIR` — wait until Jest is gone; add owner approval + cacheDirectory redirect in CI. **`shall-*` 62.58 GiB (296,713 entries)** is old test/artifact temp — inspect/owner review, never auto-delete; treat as report-only.
6. **Docker 21.951 GiB allocated (Docker.raw).** 3 live containers; do not prune volumes. Build-cache cleanup only via owner-approved `docker builder prune`/dangling image review (not run, not implemented in the manager).
7. **Cache/model/log/download advisories** (owner-review-only, from the plan): caches 14.78 GiB used (10.78 reclaimable above 4 GiB reserve), local AI models 34.86 (19.86 above 15 GiB reserve), logs 0.23, downloads 0.63, app-backups 36.33 above 2 GiB reserve, docker 9.95, Chrome clones 309.71. Do not act on these without owner approval.
8. **Admission gate:** until free space returns above the policy warn threshold (≥140 GiB free) / min-free floor, block cache fills and model/CI downloads via `evaluateAdmission` (current critical → blocked). This module is the reusable API; wiring it into downloaders/CI is a follow-up outside this task's scope.

---

## 6. Verification

- New tests: `node --test packages/shall-product/test/storageBudget.test.js` → **19 pass, 0 fail**.
- `node scripts/secret-scan.mjs` → **passed: 2750 tracked text files, 0 findings** (includes the new untracked files).
- `git diff --check` staged check → clean.
- Evidence JSON written by the read-only scan; manager plan regenerated from it (`--plan` exit 0, pressure `critical`).
- Worktree hygiene `--plan` cross-check: 281 registered, 3 eligible — exact same names/heads as this report.
- **No deletion / no apply / no prune / no network / no credential access / no Kiorly reads.**
