# Remote worker identity-mismatch incident + validated recovery (2026-12-26, UTC)

**Status:** RESOLVED for the live incident on `vanthor-intel-worker`
(`cn_3bda8b13-1cc`): connection `online`, heartbeat `fresh`, compute projection
`networkHealth=online`, `heartbeatStale=false`. Channel: local-only (no push,
PR, fetch, GitHub Actions or external network). No hostname, SSH config,
known_hosts, keys, expectedDevice pins or remote state were changed.

## Summary

| Item | Result |
| --- | --- |
| Observed block | `connection.state=identity-mismatch`; `lastFailure.detail="hostname Mohameds-MacBook-Pro.local != Mohameds-MBP"` at `2026-12-26T10:54:36.317Z` |
| Genuine drift? | Yes — observed hostname was the macOS LocalHostName-derived `.local` form, not the pinned value. Not a host-key change: strict host-key SSH kept working. |
| Code bug found | Same tick (`10:54:36.327Z`) still POSTed + verified a "fresh" heartbeat and journaled `probe-online` while the connection was already `identity-mismatch`. Fixed. |
| Missing safe path | No explicit, audited operator recovery existed for identity-mismatch (`service resume` only clears `daemon.halt` + kickstarts). Added `vanthor-remote-worker.mjs reconcile-identity --reason <...>`. |
| Recovery run | `11:33:10.985Z` exit 0; observed `Mohameds-MBP` matched all four pinned fields; `online`, audit recorded, heartbeat forced `stale`. |
| Normal daemon resume | `11:33:46.032Z` probe-online → `11:33:46.106Z` heartbeat verified (`10:54:36.327Z → 11:33:46.106Z`), exit 0. Next cycle `11:34:46.434Z`. |
| Before projection | `networkHealth=offline`, `heartbeatStale=true`, `heartbeatStatus=stale`, `lastHeartbeatAt=2026-12-26T10:54:36.327Z` (captured `11:31:08.773Z`) |
| After projection | `networkHealth=online`, `heartbeatStale=false`, `heartbeatStatus=fresh`, `lastHeartbeatAt=2026-12-26T11:33:46.106Z` (captured `11:33:52.825Z`), then `11:34:46.434Z` (captured `11:34:55.981Z`) |
| Pins unchanged | `expectedDevice = {hostname:"Mohameds-MBP", arch:"x64", osVersion:"26.5.2", nodeVersion:"v24.15.0"}` before and after |
| Audit | Journal seq 1880 `identity-reconciled` (+ reason/detail); state `connection.lastIdentityReconciliation` retains the operator reason + original failure; seq 1881–1884 show the normal `probe-online`/`heartbeat-verified` resume |

## Root cause as far as evidence allows

1. `10:53:14.458Z`: last normal probe-online + heartbeat verified (`10:53:14.467Z`).
2. `10:54:22.318Z` and `10:54:30.932Z`: two probe failures classified `network`;
   node reported offline via the existing heartbeat API at `10:54:30.947Z`.
3. `10:54:36.317Z`: transport-successful probe returned
   `hostname = Mohameds-MacBook-Pro.local`, which differs from pinned
   `Mohameds-MBP` (and only that field differed at that moment, per the recorded
   `lastFailure.detail`). `applyProbeResult` correctly set
   `connection.state=identity-mismatch` and `nextAttemptAt=null`.
4. Device B read-only identity evidence at `11:33:07Z`:
   `hostname`, `uname -n`, `sysctl kern.hostname` and Node `os.hostname()` all
   return `Mohameds-MBP`; `scutil --get HostName` = `HostName: not set`;
   `LocalHostName = Mohameds-MacBook-Pro`; `ComputerName = Mohamed’s MacBook
   Pro (2)`; arch `x64`, macOS `26.5.2`, Node `v24.15.0`. This makes the
   `Mohameds-MacBook-Pro.local` observation the LocalHostName-derived kernel
   hostname form macOS can present when `HostName` is unset across network/DHCP
   changes. One manual read-only SSH call during evidence collection also hit
   `Connection timed out during banner exchange` (`11:31:23Z`), consistent
   with a transient network event. The exact network trigger is not provable
   from controller logs; the current state matches the pin again.
5. The block was therefore genuine identity drift, not a false rejection by
   the identity check. **Separate real bug:** at `10:54:36Z` the same
   maintenance tick proceeded to `heartbeatAttempt` after the identity check
   had already rejected the device. That POSTed `networkHealth=online` and
   verified an advanced `lastHeartbeatAt`, setting `heartbeat.state=fresh`
   while `connection.state=identity-mismatch`, and journaled the probe as
   `probe-online`. This was an ordering/acceptance bug (it also affected
   one-shot `heartbeat` and `probe` exit status), not the cause of the block.
   It is fixed on this branch: accepted = `probe.ok && connection.state ===
   "online"`; rejected identity journals `probe-failed`, exits 3 and never
   sends heartbeat POST/GET.

## What changed (branch `swarm/heartbeat-identity-mismatch-recovery`, base `70d31fb4`)

- `packages/shall-product/src/remoteWorkerState.js`
  - `deviceIdentityMismatches()` is the single pinned comparison used by both
    `applyProbeResult` and the new reconcile transition.
  - `reconcileIdentityMismatch()` pure operator transition: only from
    `identity-mismatch`, mandatory bounded reason, all expected fields must
    match, else `{ok:false, state unchanged}`; success uses the normal probe
    transition, attaches `connection.lastIdentityReconciliation`, forces
    heartbeat `stale`, validates.
  - `normalizeIdentityReconcileReason()`; validator checks the audit record.
- `scripts/local/vanthor-remote-worker.mjs`
  - acceptance gate fixed in `ensureOnlineMaintenance`, `cmdHeartbeat`,
    `cmdProbe` (no heartbeat and exit 3 on wrong identity; journal/log
    `probe-failed` / `probe identity rejected`).
  - new `reconcile-identity --reason <text>` operator command: same strict SSH
    probe/options, controller lock, state precondition, state.json untouched +
    journal-only `identity-reconcile-rejected` on failure, audited
    `identity-reconciled` on success.
- `scripts/local/vanthor-remote-worker-store.mjs`: optional bounded/sanitised
  `detail` on journal entries; `appendJournal` alone never writes state.json.
- `scripts/local/vanthor-remote-worker-service.mjs`: documentation only —
  `service resume` never clears auth/host-key/identity blocks.
- `packages/shall-product/test/remoteWorkerState.test.js` (+3 = 22),
  `remoteWorkerDurability.test.js` (+1 = 9), `remoteWorkerDaemon.test.js`
  (+4 = 27), runner 3 → **61 tests, all passing**.
- `docs/guides/REMOTE_WORKER.md`: incident, recovery runbook, rules, residual
  risks.

## File map

| File | Contents |
| --- | --- |
| `worker-state-before.json` | Projection of authoritative `state.json` relevant fields before recovery (`11:31:08.773Z`): `identity-mismatch`, heartbeat `stale`, pinned expectedDevice, old device observation |
| `worker-state-after.json` | Same projection at `11:33:52.825Z`: `online` + heartbeat `fresh`, `lastHeartbeatAt=11:33:46.106Z`, audit record, unchanged pins |
| `compute-projection-before.json` | Local compute API node projection before: offline / stale |
| `compute-projection-after.json` | Local compute API node projection after first resumed heartbeat: online / fresh |
| `sustained-verification.json` | Further cycle `11:34:46.434Z` still online/fresh; LaunchAgent running on pre-fix worktree path; recovery log tail |
| `journal-incident-tail.json` | Journal seq 1870–1879 (last good cycle, network failures, identity-mismatch probe-online, buggy fresh heartbeat, TTL expiry) |
| `journal-recovery-tail.json` | Journal seq 1880–1884 (`identity-reconciled` with reason/detail, `probe-online`, `heartbeat-verified` ×2) |
| `worker-log-incident.txt` | Worker log lines 5420–5444 around the first block; shows `probe online` + `heartbeat verified` under `connection identity-mismatch` (bug) and blocked retries |
| `worker-log-recovery.txt` | Worker log lines at `11:33:46Z`: `probe online`, `heartbeat verified (10:54:36.327Z -> 11:33:46.106Z)`, tick exit 0 |
| `device-b-identity-after.txt` | Read-only Device B identity evidence over strict SSH (`11:33:07Z`): hostname sources, scutil names, Node probe, arch/OS/Node versions |
| `launchagent-before.txt` | LaunchAgent state before recovery: `spawn scheduled`, runs 38, last exit code 3, worker path in `.worktrees/lead-local-first` |
| `operator-reason.txt`, `reconcile-execution.txt`, `reconcile-stdout.json`, `reconcile-stderr.txt` | Exact operator command/reason, exit 0, stderr audit line, stdout state summary |
| `hashes-before.txt`, `hashes-after.txt` | SHA-256 of local state/journal/log before/after |

## Verification performed

- Baseline before edits: 53 remote-worker tests pass. After edits:
  `node --test packages/shall-product/test/remoteWorker{State,Durability,Daemon,Runner}.test.js`
  → **61 pass, 0 fail** (5.1 s).
- Syntax: `node --check` on modified worker/state/store files pass.
- Dry-run on a temp copy of the real state dir with a real strict SSH probe
  (`11:31:13.348Z`, temp dir only, no API call): exit 0, `Mohameds-MBP`, temp
  state `online` + audit; real state hash unchanged
  `fea56be8…f809488`.
- Real operator reconcile executed once at `11:33:10.985Z` (exit 0). No manual
  state edit, no key/hostname/SSH change, no sudo, no launchctl kickstart was
  needed; the already-loaded LaunchAgent picked up the reconciled state on its
  next tick at `11:33:46Z` and again at `11:34:46Z`.
- Compute projection verified via read-only
  `GET http://127.0.0.1:3996/api/v1/compute/nodes/cn_3bda8b13-1cc`.

## Residuals

- Kernel hostname flapping can recur while B's `HostName` is unset and
  `LocalHostName=Mohameds-MacBook-Pro`; the daemon will block again by design
  and require another verified `reconcile-identity` (or a host-side HostName
  fix, not performed).
- The loaded LaunchAgent points at `.worktrees/lead-local-first` (pre-fix
  worker code). The fix is committed only on this branch; Lead must integrate
  and reload/reinstall the service for it to run in production. Recovery is
  compatible with the old worker because it only wrote valid state fields and
  journal lines.
- No sustained unattended qualification, no pushed/merged PR, no remote
  writes, no GitHub Actions.
