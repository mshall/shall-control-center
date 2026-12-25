# P0-DEVICE-B-PROVISION — Device B provisioning evidence (2026-12-25)

**Task:** `P0-DEVICE-B-PROVISION` · tree `tree-5b69afa374319480`
**Branch:** `swarm/p0-device-provisioning` · base commit `a26c2ad258c0018c6a1c99fca828ade510cfb399`
**Host:** `vanthor-intel-worker` (Mohameds-MBP · MacBookPro16,1 · macOS 26.5.2 / 25F84 · Intel i7-9750H 6c/12t · 16 GB · x86_64 · AMD Radeon Pro 5300M 4 GB + Intel UHD Graphics 630 1536 MB shared)

**Final state (2026-12-25 ~22:20 +04:00):** VERIFIED — Device B runs the first real Vanthor test workload with Node `v24.15.0` x64, is enrolled as compute node `cn_3bda8b13-1cc`, `networkHealth=online`, and answered a token-authenticated heartbeat from the device.

## Final state

| Fact | Value |
| --- | --- |
| Node used | **reused existing** `/usr/local/bin/node` — `v24.15.0`, `x64`, npm `11.12.1` |
| Duplicate under `~/vanthor/toolchains` | removed; `~/vanthor/toolchains` is empty |
| Remote root | `~/vanthor/{toolchains,work,logs,evidence,tmp}` (mode 700) |
| Source | `~/vanthor/work/vanthor-a26c2ad258c0018c6a1c99fca828ade510cfb399/` · `SOURCE_COMMIT` = `a26c2ad2…cfb399` · 3737 files (3736 tracked archive entries + `SOURCE_COMMIT`) |
| Source archive | `~/vanthor/tmp/vanthor-a26c2ad2…tar.gz` · 184,543,982 B · sha256 `5b1b303e…bf2f1` · byte-verified after transfer |
| Workload (final) | **20 test files · 373 tests · 373 pass · 0 fail · 0 cancelled · 0 skipped · 0 todo** · exit 0 |
| Workload timing (final) | TAP duration **4301.63 ms**; workload elapsed **4548 ms**; SSH wall 5017 ms; orchestrator step 5238 ms (first archive run: 4033.60 ms TAP / 4273 ms / 4931 ms; see `workload-summary.json`) |
| Commit tested | `a26c2ad258c0018c6a1c99fca828ade510cfb399` |
| Compute node | `cn_3bda8b13-1cc` · name `vanthor-intel-worker` · status `enrolled` · `workerAuthConfigured: true` |
| Last heartbeat | `2026-12-25T18:20:11.549Z` · `networkHealth: online` · via **SSH reverse loopback tunnel from Device B** (HTTP 200) |
| Registered profile | `arch x64` · `cpuCores 12` · `memoryGb 16` · `availableStorageGb 282.8` · `gpu "Intel UHD Graphics 630 1536 MB (shared) + AMD Radeon Pro 5300M 4 GB"` · `supportedTools ["git","python3","node","npm","clang","swiftc"]` · `localRuntimes []` · `installedModels []` · `supportedClassifications ["project_internal"]` · `maxConcurrentLeases 1` |
| Worker token | only in `~/Library/Application Support/shall-control-center-dev/compute-nodes/vanthor-intel-worker.token` (mode **600**, outside repo); **not** in evidence/messages |

## What actually ran

- **18:14:31–18:15:24Z** first archive-based `provision`: created `~/vanthor` dirs (700), downloaded the official `node-v24.15.0-darwin-x64.tar.gz` (52,642,127 B), verified sha256 `ffd5ee293467927f3ee731a553eb88fd1f48cf74eebc2d74a6babe4af228673b`, extracted to `~/vanthor/toolchains/node-v24.15.0-darwin-x64`, verified Node `v24.15.0`/x64/npm `11.12.1`, synced tracked source only, ran the workload. Evidence: `provision-result.json`, `node-toolchain.json` (now marked historical), `source-sync.json`, `workload-summary.json`, `workload.tap`.
- **18:15:30Z** compute node registered via `POST http://127.0.0.1:3996/api/v1/compute/nodes`; response token written to the 0600 file above. Evidence: `node-registration-initial.json` (historical; GPU was null there — see corrections).
- **18:16:19Z** GPU profile corrected after the probe fix (one-field local dev DB update, see below); token rotated and node facts refreshed. Evidence: `node-registration.json`, `existing-node-evidence.json`.
- **18:19:39Z** duplicate Node install checked unused (`lsof` 0 FDs, `ps` 0 matching processes), then `~/vanthor/toolchains/current` and `~/vanthor/toolchains/node-v24.15.0-darwin-x64` removed. Evidence: `reuse-reconciliation.json` (includes cleanup log), `rollback-plan.json`.
- **18:19:56Z** reuse-mode `provision` run: `install-node-toolchain` **skipped** (existing `/usr/local/bin/node` matched version/arch/npm), `verify-node-toolchain` ran against `/usr/local/bin/node`, source skipped (already present), workload re-ran against the reused Node: **373/373 pass**. Evidence: `reuse-run/*`.
- **18:20:11Z** heartbeat: `POST /api/v1/compute/nodes/cn_3bda8b13-1cc/heartbeat` executed **from Device B** with curl via an ephemeral `127.0.0.1:<port>` SSH reverse tunnel to A's loopback API; token read from the 0600 file, passed to remote curl on stdin (`sh -c`), never on a command line. API now reports `networkHealth=online`, `lastHeartbeatAt=2026-12-25T18:20:11.549Z`. Evidence: `heartbeat.json`.

Resource sample (not a benchmark — see `resource-baseline.json`): storage available 283.9 → 283.2 → 282.8 GB before / after archive install / after reuse cleanup (≈ −1.1 GB: Node archive + tracked-source archive + extracted source); RSS sum 9.75 GB → 10.14 GB; process count 819 → 826; AC 100% throughout; core/memory facts unchanged.

## Incident during the window — Wi-Fi link loss, not sleep

`incident/report.json` + `incident/pmset-excerpt.txt` + `incident/wifi-excerpt.txt` + `incident/facts.txt`.

- No reboot: uptime **25 days 19h** (boot 2026-11-30 02:45:50 +04). AC 100%, lid open (`AppleClamshellState = No`), Wi-Fi power On, `pmset -g` `sleep 0`, display sleep 10.
- **0** Sleep/Wake lines in the 22:04–22:16 `pmset -g log` window. Display off 22:09:18, display on 22:10:07, idle-display-sleep preventer released 22:09:32, maintenance wake 22:14:06.
- Wi-Fi unified log: first `Updated en0 infra network to not associated` at **22:09:35.990** and last at **22:14:01.521** (+04); that window contains **17 not-associated transitions**, **12 link recovery started**, **7 succeeded**, **5 expired**, and **0 deauth reason codes**. macOS redacts the SSID.
- Assessment: consistent with **Wi-Fi link loss / repeated reassociation on en0**, not system sleep, power or reboot. The exact underlying trigger (AP/radio/router) is not provable from host logs; capture AP logs or a Wi-Fi diagnostic if it recurs.

## Corrections, deviations and sensitive handling (read this)

1. **PATH probe bug → duplicate install, then removal.** The first probe used the non-interactive SSH `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`), which excludes `/usr/local/bin`; it reported node/npm absent. Login shell `zsh -ilc` PATH starts with `/usr/local/bin` (`/etc/paths` lists it first) and exposes a pre-existing **/usr/local/bin/node v24.15.0 (universal x86_64+arm64), npm 11.12.1, Docker 29.4.1** (Docker untouched). The probe now discovers Node candidates from login shell PATH + common dirs, and `selectCompatibleNode()` reuses an exact version/arch/npm match without downloading. The duplicate `~/vanthor/toolchains/node-v24.15.0-darwin-x64` + `current` were removed only after checking 0 open FDs / 0 processes; see `reuse-reconciliation.json`. The downloaded archive and tracked-source archive remain under `~/vanthor/tmp` as provenance.
2. **GPU probe fix.** The first probe called `/usr/bin/system_profiler`, which does not exist on this macOS (it is `/usr/sbin/system_profiler`), so `gpu` was `[]` and the first registration payload had `gpu: null`. The probe now resolves `shutil.which('system_profiler')`; a fresh probe returned the two GPUs. The static GPU facts were merged into both inventory snapshots (`probeCorrection` field), and `inventory-after-recheck.json` is the raw fresh probe.
3. **One-field local dev DB update.** The Dev API has no node-profile update route. Because the registered profile had `gpu null`, a single guarded SQLite update was applied to the local dev DB (`…/shall-control-center-dev/data/shall-control-center.db`): `UPDATE compute_nodes SET gpu = ?, updated_at = ? WHERE id = ? AND gpu IS NULL` → 1 row. No token/hash/other fields were touched; GET confirms the GPU value. Flagged for the integrator as a deviation from API-only registration. Details are in `node-registration.json` and `existing-node-evidence.json`.
4. **Token rotation.** A local debug error line displayed the first token in terminal output (never in repo/evidence). It was rotated immediately via `POST …/token` before any successful heartbeat; the final token is the 0600 file above. A second heartbeat path bug (`sh -s` buffering stdin) was fixed by passing the remote script as `sh -c '…'` and sending only the token on stdin; the successful heartbeat uses the fixed path.
5. No sudo, no system-wide changes, no Homebrew/Ollama/pnpm/Docker installation or start, no purchases, no public SSH listener, no Kiorly touch. `Rollback --dry-run` is in `rollback-plan.json` (dryRun true; would only remove the synced source directory + the two archives; preserved logs/evidence; reused system Node is never a rollback target).

## Evidence map

| File | Meaning |
| --- | --- |
| `inventory-before.json` / `inventory-after.json` | sampled before / after archive provisioning (gpu merged with correction note) |
| `inventory-after-recheck.json` | fresh post-provision probe after GPU path fix |
| `reuse-run/inventory-*.json` | final reuse-mode probes with `nodeCandidates` + login-shell PATH |
| `provision-plan.json` / `reconcile-initial.json` | first (archive) plan + idempotency decision |
| `provision-result.json` | first archive provisioning step log (historical) |
| `source-sync.json` | source commit, archive hash/size, file count, tracked-only proof |
| `workload-summary.json` / `workload.tap` | first (archive-node) workload evidence — 373 pass, x64 |
| `reuse-run/*` | final reuse-mode run: plan, probes, node verification, 373-test workload, result |
| `node-registration-initial.json` / `node-registration.json` | initial registration and post-rotation registration record (no token values) |
| `heartbeat.json` | HTTP 200 heartbeat, `via: ssh-reverse-loopback-tunnel`, online + advanced `lastHeartbeatAt` |
| `reuse-reconciliation.json` | PATH discrepancy, duplicate cleanup log, final reuse state |
| `resource-baseline.json` | before/after CPU/RAM/disk sample summary |
| `incident/*` | Wi-Fi/sleep incident report + excerpts + readable facts |
| `rollback-plan.json` | dry-run rollback actions (never applied) |

## Verification commands

```bash
node --test packages/shall-product/test/deviceProvisioning.test.js        # 13 pass
node --check scripts/local/vanthor-device-provision.mjs
node scripts/local/vanthor-device-provision.mjs provision --host vanthor-intel-worker \
  --commit a26c2ad2 --node-version v24.15.0 --node-arch x64 --node-platform darwin \
  --node-sha256 ffd5ee293467927f3ee731a553eb88fd1f48cf74eebc2d74a6babe4af228673b \
  --test-files-file <workload-files.json> --evidence-dir reports/evidence/device-provisioning-2026-12-25 \
  --workspace-store-link --require-tools git,python3,curl,clang,swiftc --force-step run-workload
node scripts/local/vanthor-device-provision.mjs heartbeat --api-url http://127.0.0.1:3996 \
  --node-id cn_3bda8b13-1cc --via-ssh vanthor-intel-worker \
  --token-file "$HOME/Library/Application Support/shall-control-center-dev/compute-nodes/vanthor-intel-worker.token" \
  --inventory-file reports/evidence/device-provisioning-2026-12-25/reuse-run/inventory-after.json \
  --evidence-dir reports/evidence/device-provisioning-2026-12-25
```

## Limits / remaining work (do not overclaim)

- This proves **one device** provisioned + **one real 373-test workload** executed + node registered + one authenticated heartbeat. It does **not** prove a distributed orchestration runtime.
- Not implemented here: worker daemon / service, scheduler integration, lease acquire/claim/receipt dispatch, periodic heartbeats, auto-start, queue/task assignment. `claimLease` / `submitLeaseReceipt` routes were not exercised.
- The latest heartbeat is a point-in-time check; there is no continuous liveness monitor. `localRuntimes` and `installedModels` are intentionally `[]`; `supportedTools` includes node/npm. Node is reused from `/usr/local/bin`, not copied into `~/vanthor`; upgrades must update the pinned release/sha in the orchestrator invocation.
- Next remote step: add a small user-level Vanthor worker (launchd or shell supervisor) that renews the node heartbeat, claims a leased task with the same token header, runs it in `~/vanthor/work`, and reports a receipt.
