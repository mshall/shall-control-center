# DEVICE-B-CI-PLACEMENT — w803 Device B evidence

**Task:** DEVICE-B-CI-PLACEMENT · **timeline tree:** `tree-5b69afa374319480`
**Worker:** w803-device-b-ci-placement · **Local coordination branch:** `swarm/device-b-ci-placement`

> **Result:** a real, previously absent pure module plus its test suite were written,
> syntax-checked, tested and committed **on Device B** via the existing SSH alias
> `vanthor-intel-worker`. The lead-facing commit bundle and all evidence are in this
> directory. **Nothing was integrated locally and no local product file was edited.**

## Result at a glance

| Item | Value |
|---|---|
| Device B commit | `714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb` |
| Device B tree | `f36194f1b7a5b42824d978d26600c37832b25774` |
| Parent / base | `c1ad4c957323e105f76b256f680e71a8ce9ccf8b` |
| Base tree | `c2d08dc1fdd714b5ecbbafd9c6ef7c3ecdecbb89` |
| Device B branch | `swarm/device-b-ci-workload-placement` |
| Device B worktree | `/Users/shall/vanthor/work/device-b-ci-placement` |
| Commit message | `feat(ci): deterministic architecture-aware local CI workload placement planner` |
| Diffstat | 2 files changed, 2378 insertions(+) |
| New source file | `packages/shall-product/src/ciWorkloadPlacement.js` (1409 lines, 61222 bytes) |
| New test file | `packages/shall-product/test/ciWorkloadPlacement.test.js` (969 lines, 40200 bytes) |
| Tests (Device B) | **61 tests · 61 pass · 0 fail** · `duration_ms 175.836674` · exit 0 |
| Syntax check (Device B) | `node --check` on both files OK, exit 0 |
| Bundle | `device-b-ci-placement.bundle` (22910 bytes) sha256 `4c9cc795…da1411` |
| Device B worktree after commit | clean (`git status --porcelain` empty) |
| Local product files edited | **NONE** (local change is this evidence directory only) |

## What the module does

`planCIWorkloadPlacement({ now, workloads, devices, policy, state })` is a
**pure, zero-import, deterministic** local CI workload placement planner.
It turns caller-supplied requirements and live-device telemetry into a frozen
report with one `placed` / `deferred` decision per workload, explicit reason
codes, per-device blocker detail, device assignments, load estimates and
`sideEffects: false`.

Policy defaults implemented (all injectable/overridable through a validated policy):

- **Kiorly highest priority on shared Device A** — when Kiorly is active,
  foreground, high priority, holds a reservation, or the shared host is under
  high load or memory pressure, new Vanthor CI is deferred from A
  (`defer_kiorly_priority`). Nothing is killed/preempted; running work is left
  untouched. Optional `kiorly.allowArchitecturePinnedWhileBusy` (default false)
  admits arch-pinned work explicitly.
- **Device B is the dedicated Vanthor CI host** — preferred for
  unit / build / static-analysis / docs / native-intel / intel-build kinds and
  x86_64-only jobs; generic/heavy jobs try idle A first. Per-device concurrency
  defaults: **A = 2, B = 1** (configurable via `policy.deviceOverrides[id].maxConcurrent`).
- **Device B network gate** — unstable/unknown network only allows
  resumable/checkpointable jobs; non-resumable jobs defer
  (`defer_network_unreliable`) and may fall back to A when architecture and
  Kiorly priorities allow it.
- **Fail closed requirements** — architecture, OS, runtime, toolchain, GPU and
  native-framework capability must be proven by the device probe; missing or
  unparseable telemetry defers with `defer_unknown_telemetry`.
- **Resources** — memory + floor, disk + floor, thermal state, AC power /
  battery, CPU load per core and CI capacity (running + pending counted, no
  overcommit). Within a plan, memory/disk/slots decrement as jobs are placed.
- **Priority, ageing, starvation** — deterministic ranking by effective
  priority (priority + ageing boost + starvation boost), with a starvation
  deadline and `starved` flag.
- **Dedupe** — explicit `fingerprint`, or derived from
  `commit + configDigest + suite`; fingerprints already running/completed
  (caller `state` or device `ci.*Fingerprints`) or claimed earlier in the same
  plan are deferred with duplicate reason codes.
- Aliases and a full input contract are documented in the module header.

## Exact verification (run on Device B, not locally)

```text
cd ~/vanthor/work/device-b-ci-placement
/usr/local/bin/node --check packages/shall-product/src/ciWorkloadPlacement.js
/usr/local/bin/node --check packages/shall-product/test/ciWorkloadPlacement.test.js
/usr/local/bin/node --test packages/shall-product/test/ciWorkloadPlacement.test.js
```

- `node --version` on Device B: `v24.15.0` (x86_64 Darwin, host `Mohameds-MBP`).
- stdout saved verbatim in `test-stdout.txt` (Node's own summary: `tests 61`,
  `pass 61`, `fail 0`, `duration_ms 175.836674`; shell exit 0; elapsed 263175000 ns).
- `node-check.txt` holds both `node --check` results (`CHECK_SRC_OK`, `CHECK_TEST_OK`).
- `purity-check.txt`: zero forbidden import/clock/random/process patterns on code
  lines (the only mention of `child_process` is a comment).

## Evidence files

| File | What it is |
|---|---|
| `device-b-ci-placement.bundle` | Task bundle from Device B (head + prerequisite `c1ad4c95…`) |
| `device-b-ci-placement.diff` | Full diff base→commit for the two new files (2390 lines) |
| `test-stdout.txt` | Verbatim Device B `node --test` output + exit code/elapsed |
| `node-check.txt` | Device B `node --check` output for source and test |
| `purity-check.txt` | Static zero-import / no clock / no random check |
| `device-b-commit.txt` | Commit sha/tree/parent/author/date, numstat, status, env, hashes |
| `evidence.json` | Machine-readable evidence record (see schema `w803.device-b-ci-placement.evidence.v1`) |
| `manifest.json` | File inventory with sha256 + bytes |
| `README.md` | This file |

## Bundle verification (local coordination worktree, read-only)

```text
git bundle verify reports/evidence/device-b-dev-r231-ci-placement/device-b-ci-placement.bundle
  -> contains 714a5952…; requires c1ad4c95… (present locally); complete.

git fetch ./…/device-b-ci-placement.bundle \
  refs/heads/swarm/device-b-ci-workload-placement:refs/w803-verify/device-b-ci-workload-placement
  -> VERIFY_COMMIT=714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb
  -> VERIFY_TREE=f36194f1b7a5b42824d978d26600c37832b25774
  -> diff --numstat c1ad4c95 VERIFY: 1409 new source lines, 969 new test lines, both `A`.
```

No local branch was merged; the verification ref is `refs/w803-verify/device-b-ci-workload-placement`
and carries no working-tree changes. Local worktree HEAD is still `c1ad4c95…`.

## Device B coordination trail (no destructive or remote-network operations)

- Local coordination worktree verified: `.worktrees/worker-803-device-b-ci-placement`,
  branch `swarm/device-b-ci-placement`, HEAD `c1ad4c957323…` (clean base).
- Local bundle built from HEAD + `refs/heads/local-first/2026-12-24-steer`
  (`/tmp/vanthor-r231-c1ad4c95.bundle`, 213775964 bytes, sha256
  `953ba542…d150e6f4`), copied over SSH to `~/vanthor/repos/vanthor-r231.bundle`
  (same sha256), fetched into the existing bare repo
  `~/vanthor/repos/vanthor.git` as `refs/remotes/origin/local-first/2026-12-24-steer`.
- New independent worktree created at `~/vanthor/work/device-b-ci-placement`
  from `c1ad4c95…` on new branch `swarm/device-b-ci-workload-placement`.
  Existing worktree `~/vanthor/work/device-b-c1-clock` (`53fc1c32…`, clean) was
  not touched, and nothing was deleted.
- Bundle back: `~/vanthor/repos/w803-device-b-ci-placement-r231.bundle`
  → `device-b-ci-placement.bundle` (same sha256).

## Limitations / honest scope

- This is a **pure library module only**. It is *not* wired into
  `apps/local-runtime`, `packages/shall-product/src/index.js` or any runtime
  route/queue — the lead must decide integration.
- **No real Device B telemetry was collected or benchmarked.** Tests use explicit
  synthetic fixtures and an injected `now`; the caller must supply live probe
  data. No CI job was executed on Device B; only `node --check` + `node --test`.
- Hysteresis (optional in the task) is not implemented; the planner is a
  single-shot stateless decision report.
- Dedupe only works when a fingerprint is supplied or all of commit /
  configDigest / suite are present.
- `ci.pending` is conservatively counted as occupying capacity (no overcommit).
- Memory/disk/slots decrement across placements inside one plan; CPU time is
  reported as an estimate but not reserved (load is compared to a threshold).
- The network gate applies to dedicated-Vanthor devices by default and to all
  devices only via `policy.network.gateAllDevices`.
- No package-wide test suite run locally or on B; only the new test file and
  `node --check` on both new files. New files only → no existing test or runtime
  file was modified.
- **No local AI/harness run occurred on Device B.** All Device B work was
  authoring via SSH + `node --check` / `node --test` executed on Device B.
- No `sudo`, no router/Kiorly access, no downloads/installs, no push/PR/merge,
  no `gh`, no `origin` fetch locally; remote writes only under `~/vanthor/`.
