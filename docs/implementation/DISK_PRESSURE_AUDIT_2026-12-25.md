# Disk Pressure Audit — 2026-12-25

> **Status:** COMPLETE — read-only audit; no cleanup executed. **Task:** DISK-AUDIT (D-06 resource-hygiene follow-up) · **Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/disk-pressure-audit` at `676ea6d4fc12d171b95a03b35113fcf3bfda35cc` (= `origin/main`).
>
> **Window:** 2026-12-25 19:19–19:40 +04 (15:19–15:40Z). All times below are local (+04) unless suffixed `Z`.
> **Evidence:** [`reports/evidence/disk-pressure-audit-2026-12-25.json`](../../reports/evidence/disk-pressure-audit-2026-12-25.json).

**Bottom line.** Disk is genuinely full (95–96%, 37.97 GiB free at 19:40). Two independent causes:

1. **Post-cleanup temp growth (the immediate 81.7 GiB drop).** After the hygiene apply left 119.66 GiB free at 14:21:11Z, 14 `$TMPDIR/w541-cdk-*` dirs were created at 14:21:38–14:26:16Z and now hold **64.43 GiB** (CDK asset staging, 4.60 GiB each). `$TMPDIR/jest_dx` is **12.55 GiB** and still being written; `.worktrees` grew a further **2.74 GiB** (242 → 252 registered worktrees). No Docker change is involved.
2. **Chrome `code_sign_clone` leaks (the chronic consumer).** `$TMPDIR/../X/com.google.Chrome.code_sign_clone/` holds **141** leaked clones, **309.71 GiB by `du`** (APFS shared blocks may make the unique footprint smaller). All predate the cleanup; none was created after it.

The fresh read-only `worktree-hygiene --plan` finds **0 eligible** of 252 registered worktrees. The remaining worktrees are **not** safe to remove now.

---

## 1. Verification and method

- Verified cwd `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-763-disk-audit`; `git rev-parse --show-toplevel` identical, branch `swarm/disk-pressure-audit`, HEAD == `origin/main` == `676ea6d4fc12d171b95a03b35113fcf3bfda35cc`.
- **No cleanup/mutation:** 0 deletions, 0 moves, no Docker prune, no worktree remove, no `git reset`/`clean`, no Keychain/credential access, no network configuration change (public documentation was read to identify the Chrome cache; cited in §6). Only this report and its JSON evidence were added.
- `df -k /Users/shall` plus the `statfs` snapshots already recorded by the D-06 apply evidence.
- Targeted `/usr/bin/du -xk` scans only: home top-level (finished 19:23:26), `$TMPDIR` depth 1 (19:35:50), Chrome clone root (19:33:46), Docker raw file, plus bounded depth-1/2 drill-downs for Work, Library, `/private/tmp`. No full-disk scan.
- `$TMPDIR` in this report = `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T`.
- Read-only Docker CLI: `docker system df`, `docker ps -a`; Docker daemon reachable. No prune.
- The existing hygiene script was inspected before use: its only filesystem write is the explicit `opts.out` block (`scripts/local/worktree-hygiene.mjs:1496-1500`). `--plan` with no `--out` writes nothing; the audit passed `--out /tmp/w763-hygiene-plan-current.json` so the repo stayed untouched.
- Permission-denied paths skipped by `du`: `~/.Trash`, `Pictures/Photos Library.photoslibrary`, a few `Library/Caches/com.apple.*` entries, `/private/var/folders/g5` (owned by postgres), and sandboxed `com.apple.*` subpaths. Those sizes are lower bounds.
- Disk was moving under us: available GiB at 19:19 → 19:37 → 19:40 = 46.16 → 38.04 → 37.97. Every number is a point-in-time snapshot.

## 2. Filesystem timeline — the 76 GiB did come back

| Time | Source | Used GiB | Available GiB | Capacity |
|---|---|---:|---:|---:|
| pre-apply (`worktree-hygiene-2026-12-25.json` before) | `statfs` | 889.19 | 37.12 | 95% |
| after-apply, finished 14:21:11Z | `statfs` in apply evidence | 806.65 | **119.66** | — |
| 19:19:40 (audit start) | `df -k` | 850.69 | 46.16 | 95% |
| 19:37:11 | `df -k` | 858.82 | 38.04 | 96% |
| 19:40:03 (audit end) | `df -k` | 858.89 | 37.97 | 96% |

The apply evidence is internally consistent and the reported 76 GiB is the **`du` delta, not an overstatement**:

- `.worktrees` `du`: 126,180,052 → 46,254,968 KiB = **−76.22 GiB** after removing 500 worktrees (741 → 242).
- `statfs` available: 38,920,028 → 125,467,384 KiB = **+82.54 GiB actually free**.
- Fresh free space then fell **−81.69 GiB** by 19:40 (119.66 → 37.97 GiB). At 19:19 the 46 GiB observation already reflected that fall.

So the question is not "where did the 76 GiB go" — it was free at 14:21 — but **what consumed ~82 GiB in the next ~75 minutes**. Section 3 answers that.

## 3. Top consumers

`du -xk` blocks, rounded to GiB. Snapshot times differ by a few minutes and the disk is live, so treat ±0.1–1 GiB as measurement noise.

| # | Path (top-level bucket) | GiB | Note |
|---:|---|---:|---|
| 1 | `$TMPDIR/../X/com.google.Chrome.code_sign_clone` | **309.71** | 141 `code_sign_clone.*` dirs; du-accounted, APFS-clone sharing possible |
| 2 | `/Users/shall/Documents` | 153.62 | Work subtree 151.57 (§3.1) |
| 3 | `$TMPDIR` (per-user T) | 148.32 | w541-cdk 64.43 + shall-* 61.95 + jest_dx 12.55 + caches (§3.2) |
| 4 | `/Users/shall/Library` | 101.15 | Application Support 44.25; Containers 27.29; Developer 16.58; Caches 10.49 |
| 5 | `/Users/shall/kx-mobile-build` | 40.78 | unrelated user build dir |
| 6 | `/private/tmp` | 38.72 | claude-501 14.02; s-OOnzhw3X 4.10; psvc-clean 1.30; pw-browsers 0.69 |
| 7 | `/Users/shall/Applications` | 38.19 | includes **37.26 GiB of 149 hidden app-version copies** (§5) |
| 8 | `/Users/shall/.ollama` | 34.86 | model/ollama dir |
| 9 | `/Applications` | 33.36 | system-wide apps (Chrome.app itself 2.20) |
| 10 | `/Users/shall/.claude` | 28.74 | unrelated user dir |
| 11 | `/Users/shall/.local` | 10.91 | — |
| 12 | `/Users/shall/.android` | 8.21 | — |
| 13 | `/Users/shall/homebrew` | 7.55 | — |
| 14 | `/Users/shall/kx-stf` | 6.30 | — |
| 15 | `/Users/shall/.gradle` | 4.62 | — |

Just outside the top 15: `.grok` 3.37, `/Library` 2.75, `.cache` 2.29, `.npm` 2.00, `.dsh` 1.66, `.terraform.d` 1.63, `.codex` 1.40, `.cursor` 1.31, `.expo` 1.00.

> **Do not add these numbers.** The top-15 rows alone total **965.04 GiB** while the filesystem reports **858.89 GiB used** — an excess of **106.15 GiB**. `du` counts the same allocated blocks once per path (APFS clones/shared extents) and does not deduplicate; the 141 Chrome clones are the obvious source. `/private/var/folders` `du` plus home `du` plus `/Applications` also exceeds capacity. `du` is an attribution/upper-bound tool here, not a reclaimable-bytes total; a read-only scan cannot prove the unique physical footprint of a clone set.

### 3.1 Work / worktrees — `Documents` 153.62 GiB

| Path within `/Users/shall/Documents/Peraonal/Work` | GiB |
|---|---:|
| `kiorex-v2` | 52.98 |
| `ShallControlCenter` | 47.54 |
| — of which `.worktrees` (249 dirs) | **46.85** |
| `_worktrees` | 17.58 |
| `kiorly-clinics-management` | 9.21 |
| `kx-depth` | 4.90 |
| `_private-findings` | 3.16 |
| Work total | 151.57 |

- Registered worktrees: **252** = main checkout + 2 linked worktrees under `/private/tmp` (`shall-v7-release2`, `shall-win-clean`) + 249 linked dirs under `.worktrees`.
- After the apply: 242 registered; now 252 (+10); `.worktrees` du 46,254,968 → 49,125,060 KiB (+2.74 GiB).
- These are not disposable: see §4.

### 3.2 `$TMPDIR` 148.32 GiB (du depth 1)

| Entry | GiB | Count |
|---|---:|---:|
| `w541-cdk-*` | **64.43** | 14 dirs, 4.60 GiB each |
| `shall-*` dirs (all v6/v7/v64/v65/test temp) | 61.95 | 294,493 top-level entries |
| — `shall-v6*`, `shall-v64*`, `shall-v7*` | 13.35 / 13.31 / 3.59 | bins overlap by prefix, do not add |
| `jest_dx` | **12.55** | 1; mtime 19:35:38, Jest still running |
| `node-compile-cache` | 1.72 | 1 |
| `tsx-cache-501` | 0.88 | 1 |
| `swc-node-501` | 0.87 | 1 |
| `kiorly*` (4,867 entries) | 0.43 | many tiny |
| `metro-cache` | 0.27 | 1 |
| `kx-*` (4,372 entries) | 0.10 | many tiny |

- `w541-cdk-*` contents include `kiorly-clinics-management-demo.template.json`, `...assets.json`, `cdk.out`, and `asset.<sha>` dirs; one example has two `asset.*` dirs at 2,402,464 KiB each (~2.4 GiB). This is AWS CDK asset staging, not user data.
- At 19:37, `lsof -nP | grep w541-cdk` returned no row and `ps -Ao pid,etime,command | grep -E 'w541|cdk'` (excluding the grep itself) matched no CDK process. A live Jest process was running from a `kiorly-backend-components` worktree; `jest_dx` mtime tracks it.
- **Origin:** the `w541-` prefix suggests worker 541's test/build; the exact invoking script was not identified (read-only audit; no process remained to inspect).

### 3.3 Library, Caches, `/private/tmp`

| Path | GiB |
|---|---:|
| `~/Library/Application Support/Cursor` | 21.40 |
| `~/Library/Application Support/Claude` | 16.40 |
| `~/Library/Application Support/kimi-desktop` | 2.02 |
| `~/Library/Application Support/shall-control-center` | 0.99 |
| `~/Library/Containers/com.docker.docker` | 27.27 |
| `~/Library/Developer/CoreSimulator` | 16.58 |
| `~/Library/Caches` | 10.49 |
| — ms-playwright / Google / Homebrew / Codex | 2.04 / 2.02 / 1.68 / 1.13 |
| `/private/tmp/claude-501` | 14.02 |
| `/private/tmp/s-OOnzhw3X` | 4.10 |
| `/private/tmp/psvc-clean` | 1.30 |
| `/private/tmp/pw-browsers` | 0.69 |

`/private/tmp/shall-local-l4-*`: **0** entries (no leftover).

## 4. What consumed the 82 GiB after cleanup

| Finding | Size | Evidence |
|---|---:|---|
| 14 `$TMPDIR/w541-cdk-*` dirs | **64.43 GiB** | birth times 18:21:38–18:26:16 (+04); only 8–305 s after apply finished 18:21:11.98; 4.60 GiB each; CDK template present; no process/open handle seen at 19:37 |
| `$TMPDIR/jest_dx` | **12.55 GiB** | mtime 19:35:38; live `jest`/`node` process observed 19:38 (not a baseline-known growth; current size only) |
| `.worktrees` growth | +2.74 GiB | 242 → 252 registered; 46.25 → 49.13 GiB |
| Subtotal | **≈79.72 GiB** | matches the −81.69 GiB `statfs` drop within scan drift |

Further support: direct `$TMPDIR` entries whose mtime is after 18:21:12 total **77.08 GiB** (743 entries) — 64.43 of it `w541-cdk-*` and 12.55 `jest_dx`.

**Rule-outs (measured):**

- **Docker is not the cause.** `docker system df`: Images 13 total / 2 active / 3.882 GB (2.883 GB "reclaimable"); Containers 3 / 3 active / 135.2 kB; Volumes 8 / 3 active / 645.5 MB (353.5 MB "reclaimable"); Build cache 59 / 0 active / 17.04 GB (14.24 GB "reclaimable"). Total engine-accounted ≈21.6 GB. The 926 GiB-apparent `Docker.raw` is sparse and allocated **27.23 GiB** (`du` 28,550,092 KiB at 19:37, down from 29,723,960 KiB at 19:22 — it shrank, not grew). Containers (all `Up 35 hours`, one healthy Postgres): `kiorly-clinics-management-postgres-1`, `kiorly-clinics-management-redis-1`, `ahmedclinic-redis-1`. **No prune was run.**
- **Remaining worktrees are not the growth.** Only +2.74 GiB since apply.
- **Chrome clones are not the growth.** All 141 mtimes are ≤ 2026-12-25 09:56; none after cleanup (by date: Dec 6:1, 9:1, 10:26, 11:32, 12:3, 21:40, 24:8, 25:30). They pre-date this event and are a chronic baseline load.
- **No `/tmp/shall-local-l4-*` leftovers** (count 0). `tmutil listlocalsnapshots /` returned none; `diskutil apfs listSnapshots /` shows only Apple's OS-update snapshots on the system volume (not a 76 GiB data snapshot). No other VM snapshot was found; Docker is the only large VM disk.

**Causal confidence:** timing + size + process check are strong but the audit has no per-directory "before" snapshot; strictly the attribution is supported inference, not a controlled experiment. The worktree plan's earlier `disk` note already warns that concurrent activity can affect before/after deltas.

## 5. Chrome `code_sign_clone` — 309.71 GiB du-accounted

- Root: `$TMPDIR/../X/com.google.Chrome.code_sign_clone` (i.e. `/private/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/X/com.google.Chrome.code_sign_clone`).
- **141** `code_sign_clone.*` directory trees, **324,753,852 KiB = 309.71 GiB `du`**, each 2.19–2.20 GiB. Every one contains `Google Chrome.app.bundle`.
- Versions: `159.0.8154.113` ×40 · `159.0.8154.108` ×38 · `159.0.8154.58` ×35 · `158.0.8127.108` ×28.
- Why this happens (external, not local proof): Chromium's `CodeSignCloneManager` COPIES the app bundle as an APFS clone at Chrome launch so the running browser's code signature survives an in-place update; the clone is removed only on normal shutdown ([Chromium source](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/mac/code_sign_clone_manager.mm)). Third parties document the exact macOS leak and that killed automation Chrome leaves the clones behind ([agentcookie PR #168](https://github.com/mvanhorn/agentcookie/pull/168), [stealth-browser-mcp issue #40](https://github.com/vibheksoni/stealth-browser-mcp/issues/40)). Multiple clones of 4 versions and running Chrome/Playwright helpers fit that pattern.
- **APFS caveat:** the clones are copy-on-write and share blocks. `du` reports each clone's full block count; it does not deduplicate shared extents. Therefore 309.71 GiB is a du-accounted upper bound, not a guaranteed reclaim. The top-15 overcapacity (§3) is direct evidence that du double counting is material. A read-only scan cannot measure unique blocks; the owner can measure `df -k` delta after a small, approved removal batch.
- **Don't bulk-remove while Chrome runs.** Chrome processes were alive during the audit and may hold a clone open. Use `lsof` per candidate, shut Chrome down gracefully first, and never remove a path with an open handle. For future automation, prefer Chrome for Testing / `chrome-headless-shell` (observed in `~/Library/Caches/ms-playwright`) so regular Chrome does not create these clones; ensure `browser.close()` instead of kill.

## 6. Remaining worktrees — fresh hygiene plan

Command (read-only; output outside the repo):

```bash
node scripts/local/worktree-hygiene.mjs --plan --out /tmp/w763-hygiene-plan-current.json
```

Finished `2026-12-25T15:38:27Z`; `mode: plan`, `dryRun: true`, `eligible: []`, no removal. `origin/main@676ea6d4fc12`, registered **252**.

| Result | Count |
|---|---:|
| Registered worktrees | 252 |
| **eligible** | **0** |
| states (exclusive) | active 69 · protected 11 · dirty 167 · unmerged 5 · stale 0 |
| non-active (`idle`) | 183 |
| `merged-eligible` | 0 |
| reasons (overlapping) | ignored-files 212 · recent-activity 68 · active-owner-list 9 · process-reference 5 · unique-commits 12 · not-ancestor-of-main 12 · branch-ref-missing 2 · detached-head 2 · non-worker-name 13 · main-checkout 1 · outside-worktrees-dir 3 · untracked-files 1 |

**Answer: no** — the 242 that remained after cleanup are not safe-eligible now; there are 0 eligible among the 252. The old eligible pool is exhausted. Do not force-remove, prune or `git worktree prune`. Re-run `--plan` later after owners finish/integrate; the script remains the gate.

## 7. Other cleanup surfaces (not executed)

- **Hidden app-version backups in `~/Applications`: 149 `.Shall Control Center*` copies = 37.26 GiB.** 104 `pre-*` copies 26.52 GiB; 43 `backup-*` copies 10.73 GiB; 2 tiny others; plus 1 non-Shall `.vanthor-chrome-wrapper-obsolete-backup-*.app` 1.7 MiB. Each copy is up to 275.5 MiB; e.g. `.Shall Control Center.app.backup-vanthor-20261225-191727`. These are install/update rollback copies (Vanthor / Dev backup). Keep the newest verified copy per app; prune older ones with owner approval. Also `.dsh/backups` 84 KiB and `.claude/backups` 1,496 KiB (tiny).
- **Docker engine:** 17.48 GB "reclaimable" per engine label (2.883 GB images + 0.3535 GB volumes + 14.24 GB build cache; see §4). Build cache + dangling images are the low-risk part. **Do not prune volumes blindly** — they may carry Postgres data; 3 containers are live and healthy. Never `docker system prune --all --volumes` here without a verified backup/owner approval. Docker.raw may not shrink automatically after internal reclaim.
- **Jest/JS caches:** `jest_dx` 12.55 GiB is active — wait for Jest to exit. `node-compile-cache` 1.72, `tsx-cache-501` 0.88, `swc-node-501` 0.87.
- **Library:** Cursor 21.40 and Claude 16.40 GiB Application Support data (app-managed; don't delete blindly), CoreSimulator 16.58 GiB (Xcode `xcrun simctl delete unavailable` is the vendor path after owner review), `ms-playwright` 2.04, Google cache 2.02, Homebrew cache 1.68 GiB.
- **Unrelated user data:** `.ollama` 34.86 GiB, `kx-mobile-build` 40.78, `.claude` 28.74, `.local` 10.91 etc. Sizes only; no personal content inspected. Owner decision only.

## 8. Owner-approved cleanup proposals (NOT RUN)

> **None of the commands in the "OWNER-APPROVED" blocks was executed by this audit.** They are destructive and need explicit owner approval plus a fresh listing immediately before use. First run the read-only checks and record output. No force/prune was used anywhere by this audit.

### 8.1 Highest-confidence, largest gain: `w541-cdk-*` temp staging — 64.43 GiB

```bash
T="${TMPDIR%/}"
ls -ld "$T"/w541-cdk-* | wc -l                       # expect 14
du -sk "$T"/w541-cdk-* | awk '{s+=$1} END {print s/1048576 " GiB"}'
ps -Ao pid,etime,command | grep -E 'w541|cdk' | grep -v grep || true
lsof -nP 2>/dev/null | grep -F 'w541-cdk' || true

# OWNER-APPROVED ONLY — destructive; verify the 14 paths and no active process first.
rm -rf "$T"/w541-cdk-*
```

Why: born 8–305 s after apply finished, 4.60 GiB each, CDK template/assets only, no process/open handle seen. Confirm no current CDK synth/build owns them.

```bash
# verification
df -k /Users/shall
```

### 8.2 Chronic biggest bucket: Chrome `code_sign_clone` — 309.71 GiB du-accounted

```bash
CLONE_ROOT="$(getconf DARWIN_USER_TEMP_DIR)/../X/com.google.Chrome.code_sign_clone"
du -sk "$CLONE_ROOT"/* | sort -rn | head -20
lsof -nP 2>/dev/null | grep -F 'com.google.Chrome.code_sign_clone' | head
pgrep -fl 'Google Chrome' || true
find "$CLONE_ROOT" -maxdepth 1 -mindepth 1 -type d -name 'code_sign_clone.*' -mmin +240 | wc -l

# OWNER-APPROVED ONLY — close Chrome gracefully first; verify pgrep/lsof are clean.
# Remove a small, verified batch first and re-check df -k to learn actual reclaim.
find "$CLONE_ROOT" -maxdepth 1 -mindepth 1 -type d -name 'code_sign_clone.*' -mmin +240 \
  -print -exec rm -rf {} +
```

- Only delete when no Chrome / automation process holds it. Do not remove clones while Chrome is alive.
- Do it in a small batch, measure `df -k` before/after; then decide the rest.
- Prevent recurrence: use Chrome for Testing / headless shell for automation, graceful close (`browser.close()`), periodically list this root. `du` overstates shared clones.

### 8.3 App-version backups in `~/Applications` — 37.26 GiB

```bash
ls -ldt ~/Applications/.Shall\ Control\ Center*
du -sk ~/Applications/.Shall\ Control\ Center* | sort -rn | head -20

# OWNER-APPROVED ONLY — keep the newest working copy per app; delete exact older paths after verifying the current .app launches.
# Example: rm -rf "$HOME/Applications/<verified-old-backup-name>"
```

### 8.4 Docker build cache — 14.24 GB engine "reclaimable" (do not touch volumes)

```bash
docker system df
docker image ls
docker volume ls
docker ps -a

# OWNER-APPROVED ONLY; low-risk internal caches only, never --volumes/--all here.
docker image prune            # dangling images only
docker builder prune          # build cache; confirm scope first
```

Do not prune volumes: 5 of 8 are unused per engine label but may hold project data. Do not use `docker system prune --all --volumes`. No prune happened.

### 8.5 `jest_dx` / other test caches — 12.55 GiB (active)

Wait until no Jest process exists (`pgrep -fl jest`), then with owner approval remove/clear `$TMPDIR/jest_dx`. Do not delete while tests run. Consider redirecting Jest cacheDirectory to a per-run temp dir in CI-like runs.

### 8.6 Future prevention

- Fix the w541 CDK/test flow to trap/clean its `mktemp -d` staging dir on exit (this is what re-created 64.43 GiB immediately after the last cleanup).
- Add a read-mostly disk check to D-06 follow-up that reports `df -k` + `du` on the known roots (this audit's evidence JSON is the baseline).
- Use Chrome for Testing for automation; ensure graceful shutdown; periodically prune leaked `code_sign_clone` dirs after verifying no live holder.
- Keep the hygiene plan as the only worktree gate; do not bypass when `eligible: 0`.

## 9. Risks and limits

- **du is not additive** (APFS shared extents; top-15 sum 965 GiB vs 858.89 GiB used). The 309.71 GiB Chrome number and other du totals are upper bounds, not guaranteed reclaim. Nothing was deleted to measure unique blocks.
- Disk changed during the audit (46.16 → 37.97 GiB free; an 8.19 GiB drop between 19:19 and 19:40). New builds/tests can continue to move it; snapshot times are in the evidence.
- Permission-denied paths were skipped; sizes are lower bounds for those locations.
- The cause assignment for the −81.69 GiB is a timing/size inference from `du`, `statfs`, birth times and process checks, not a controlled before/after experiment.
- Destructive proposals are drafts for an owner; no cleanup, Docker prune, recovery command, credential or network configuration was touched.
