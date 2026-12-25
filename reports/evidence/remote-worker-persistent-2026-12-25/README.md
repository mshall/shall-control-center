# PERSISTENT-REMOTE-WORKER — persistent daemon + launchd service evidence (2026-12-25)

**Task:** `PERSISTENT-REMOTE-WORKER` P0 (tree `tree-5b69afa374319480`, founder follow-up item 6)
**Branch:** `swarm/persistent-remote-worker-daemon` · base HEAD `40b35a3237d4591bddf0a23b06adc6fad9394417`
**Controller:** machine A (macOS) · local Dev API `http://127.0.0.1:3996`
**Device B:** SSH alias `vanthor-intel-worker` · `Mohameds-MBP` · macOS 26.5.2 (25F84) · x64 · `/usr/local/bin/node v24.15.0`
**Compute node:** `cn_3bda8b13-1cc` · name `vanthor-intel-worker` · `status=enrolled`
**Evidence times:** UTC on 2026-12-25 (local +04).

**VERIFIED:** real bounded `daemon --heartbeat-only --ticks 3` run (PID 37926,
exit 0, ~61 s) advanced the API-verified `lastHeartbeatAt`
**18:39:26.008Z → 19:14:11.721Z → 19:15:12.025Z**, left state
`connection=online, heartbeat=fresh`, jobs unchanged, no locks/process behind.
A **temporary-label** launchd service was bootstrapped, ran the same daemon
(heartbeat verified `19:15:28.613Z`, status `running`, pid 55805) and was
booted out + its plist/temp dir removed. **No permanent service is installed.**
`verification.json -> allChecksPassed: true`.

**Not claimed:** no sustained unattended qualification; Wi-Fi/AP root cause
external and unresolved; service is heartbeat-only by default (no automatic
job polling/execution); one launchd temp run only, not a soak.

---

## Result at a glance

| Item | Result | Evidence |
| --- | --- | --- |
| Real heartbeat-only loop | `daemon --heartbeat-only --ticks 3 --daemon-interval-ms 30000`, PID 37926, exit **0**, stderr 0 bytes, 19:14:11Z → 19:15:12Z | `daemon-heartbeat-only.{log,stdout.json,stderr.txt,pid,exit-code.txt,started-at.txt,finished-at.txt}` |
| Heartbeat advance | `18:39:26.008Z → 19:14:11.721Z → 19:15:12.025Z` (two verified advances; tick 2 was a no-op) | `daemon-heartbeat-only.log`, `node-before.json`, `node-after.json`, `state-after.json` |
| Node after run | `networkHealth=online`, `status=enrolled`, `lastHeartbeatAt=2026-12-25T19:15:12.025Z` | `node-after.json` |
| State after run | connection `online`, heartbeat `fresh`, `lastHeartbeatAt` = log = node; job A attempts 1, job B attempts 2 — unchanged | `state-before.json`, `state-after.json`, `verification.json` |
| Journal delta (seq 29–33) | `heartbeat-expired`, `probe-online`, `heartbeat-verified`, `probe-online`, `heartbeat-verified` | `journal-before.ndjson`, `journal-after.ndjson` |
| No persistent process left | `ps -p 37926` empty; `pgrep -fl vanthor-remote-worker` none; no `daemon.lock`/`controller.lock` | `pgrep-after.txt`, `live-state-dir-listing.txt`, `verification.json` |
| Real launchd test (temp label) | `com.vanthor.remote-worker.test-55766`: install bootstrap rc 0 → `state=running`, pid 55805 → heartbeat `18:00:00Z (aged temp copy) → 19:15:28.613Z` → uninstall bootout rc 0 → print rc 113, plist + temp dir removed, 0 lingering processes | `launchctl-test.*` |
| Permanent service | **NOT installed / not loaded**: no plist in `~/Library/LaunchAgents`, `launchctl print gui/501/com.vanthor.remote-worker` rc 113 | `service-status-before-install.json`, `launchctl-real-label-print.txt`, `LaunchAgents-listing.txt` |
| Tests | **49 pass / 0 fail** in 4 remote-worker test files (19 new + 30 prior) | `tests-local.txt` |
| Full product suite | 1722 tests, 1717 pass, **5 fail — pre-existing at base HEAD** (accountMigration/resourceShares/health; unrelated; verified by `git stash` + rerun at HEAD: 36 tests, 31 pass, 5 fail) | `verification.json -> fullSuite` |
| Secret scan | 0 hits (actual token value, `wt_…`-shaped, token header value, private key) across every evidence file | `verification.json -> secretScanHits` |

---

## Real bounded run (command, no secrets)

```bash
EV=reports/evidence/remote-worker-persistent-2026-12-25
node scripts/local/vanthor-remote-worker.mjs daemon --heartbeat-only \
  --ticks 3 --daemon-interval-ms 30000 \
  --log-file "$PWD/$EV/daemon-heartbeat-only.log" \
  > "$EV/daemon-heartbeat-only.stdout.json" 2> "$EV/daemon-heartbeat-only.stderr.txt"
# PID 37926 recorded in daemon-heartbeat-only.pid; exit code 0 in daemon-heartbeat-only.exit-code.txt
```

Only the real state dir (default `~/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker`)
and the 0600 token file were used; no `--state-dir`/`--token-file` override.
The daemon does **not** receive or log the token; the POST header is built in
memory from the 0600 file.

### Timeline (UTC)

| Time | Event |
| --- | --- |
| 18:39:26.008Z | server `lastHeartbeatAt` before this work (state `fresh` from 18:39:25.993Z, but TTL long expired) |
| 19:14:11.164Z | tick 1: heartbeat TTL expired → connection demoted offline (persisted `heartbeat-expired`) |
| 19:14:11.686Z | probe online (`probe-online`) |
| 19:14:11.721Z | **heartbeat verified** `18:39:26.008Z → 19:14:11.721Z` (`heartbeat-verified`) |
| 19:14:41.743Z | tick 2: online + fresh + not due → no probe, no POST, no GET (no spam) |
| 19:15:12.010Z | tick 3: heartbeat due → probe online |
| 19:15:12.025Z | **heartbeat verified** `19:14:11.721Z → 19:15:12.025Z`; loop ends, exit 0 |
| 19:15:12Z | state copied to `state-after.json`; node read; no locks; PID 37926 no longer alive |

Probe count = 2, heartbeat POST = 2, verification GET = 2 for 3 ticks — one
refresh per due heartbeat only. Stderr empty; all operational log lines went
to the rotating `--log-file` (no token, no token-shaped material).

---

## Temporary-label launchd test (real `launchctl bootstrap`/`bootout`)

Ran with `scripts/local/vanthor-remote-worker-service.mjs` and a unique
temporary label, custom plist dir, temp state copy and temp logs. The state
copy's `heartbeat.lastVerifiedAt/lastHeartbeatAt` were aged to
`2026-12-25T18:00:00.000Z` so the launchd-started daemon would do a real
probe+heartbeat on its first tick. The **official state dir was not used** by
this test.

| Step | Result | Evidence |
| --- | --- | --- |
| install (bootstrap) | exit 0, `loaded:true`, `bootstrapped:true`, `plistLint:"ok"` | `launchctl-test-install.json` |
| plist (temp label) | written with the temporary label, `KeepAlive {SuccessfulExit:false}`, `RunAtLoad`, `ThrottleInterval 60`, absolute args | `launchctl-test.plist` |
| `launchctl print` | `state = running`, `pid = 55805`, `runs = 1`, path in temp dir | `launchctl-test.print-after-bootstrap.txt`, `launchctl-test.print-running.txt` |
| heartbeat under launchd | `18:00:00.000Z → 19:15:28.613Z` verified; connection online, heartbeat fresh | `launchctl-test-worker.log`, `launchctl-test-state-after.json`, `launchctl-test-journal-after.ndjson` |
| `service status` | `loaded:true`, pid 55805, worker valid, heartbeat fresh | `launchctl-test-status.json` |
| `service uninstall` (bootout) | exit 0, `unloaded:true`, `loadedAfter:false`, plist removed | `launchctl-test-uninstall.json` |
| after cleanup | `launchctl print` rc 113; temp dir removed; `pgrep` 0; real label print rc 113 | `launchctl-test.results.txt`, `launchctl-test.print-after-bootout.txt`, `launchctl-test.real-label-print.txt` |

Aged temp state `19:15:28.613Z` also advanced the same node's server
heartbeat **after** the recorded real run (that temp daemon posted a real
heartbeat). The official state file was not modified by this test and still
shows its last verified `19:15:12.025Z`; state is a checkpoint snapshot, not
a mirror of the server.

---

## File map

| File | Meaning |
| --- | --- |
| `state-before.json`, `journal-before.ndjson` | live state/journal right before the real daemon run (heartbeat `18:39:26.008Z`, jobs A/B completed) |
| `node-before.json` | public node view before the run (filtered to id/name/status/networkHealth/lastHeartbeatAt/updatedAt/arch/os — no owner id / token metadata) |
| `daemon-heartbeat-only.log` | rotating daemon log (`--log-file`) of the real run: TTL expiry, probe, verified heartbeat, tick/sleep lines |
| `daemon-heartbeat-only.stdout.json` | final summary JSON printed by the daemon on exit |
| `daemon-heartbeat-only.stderr.txt` | empty (routine logs went to `--log-file`, not stderr) |
| `daemon-heartbeat-only.pid`, `.started-at.txt`, `.finished-at.txt`, `.exit-code.txt` | PID 37926, 19:14:11Z → 19:15:12Z, exit 0 |
| `state-after.json`, `journal-after.ndjson`, `node-after.json` | state/journal/node right after the run |
| `service-status-before-install.json` | default `service.mjs status` after the run: plistExists false, loaded false, worker valid/fresh |
| `generated-launchagent.plist` | `service.mjs plist` output (default config) — **evidence only**; it points at this worker worktree, do not install it; Lead regenerates from the merged checkout |
| `launchctl-test.plist` | plist actually bootstrapped for the temporary label |
| `launchctl-test-install.json`, `launchctl-test-status.json`, `launchctl-test-uninstall.json` | service CLI JSON outputs |
| `launchctl-test-worker.log`, `launchctl-test-launchd.{out,err}.log` | temp-label daemon rotating log (heartbeat verified) and launchd capture files (empty) |
| `launchctl-test-state-after.json`, `launchctl-test-journal-after.ndjson` | temp state copy after the launchd-started daemon ran |
| `launchctl-test.print-*.txt`, `launchctl-test.results.txt`, `launchctl-test.label.txt`, `launchctl-test.tmpdir.txt` | raw `launchctl print` outputs, rc/results, temp label + temp dir path |
| `launchctl-real-label-print.txt`, `launchctl-real-label-print.exit-code.txt`, `LaunchAgents-listing.txt`, `pgrep-after.txt`, `live-state-dir-listing.txt` | permanent-service absence + no leftover process/lock checks |
| `tests-local.txt` | 4 remote-worker test files: 49 pass / 0 fail |
| `verification.json` | machine-checked result (`allChecksPassed: true`, `secretScanHits: []`, checks list, full-suite note) |

---

## Tests (new file `packages/shall-product/test/remoteWorkerDaemon.test.js`, 19 tests)

Pure/unit:

- `isConnectionExhausted` / `beginConnectionRetryWindow` (only after exhaustion; keeps last failure; validates).
- `computeDaemonTickDelay` — interval, retry-at, exhausted cooldown (0 only after elapsed), exponential error backoff capped, jitter never 0; `shouldOpenConnectionRetryWindow`; `isOperatorBlocked`.
- Rotating log: size rotation keeps N files, token/header/private-key redaction; halt sentinel helpers (0600, sanitised, clearable).
- Service config: label/path/interval/URL validation; absolute `ProgramArguments`; `--drive-jobs` opt-in.
- Plist: `RunAtLoad`, `KeepAlive.SuccessfulExit=false`, `ThrottleInterval`, absolute args, working dir, log paths, no token; `plutil -lint` + JSON round-trip with `& < > " '` and spaces in paths; XML escaping.
- Temp-dir install/uninstall with stubbed launchctl (bootstrap/bootout/print parsed pid), `--skip-launchctl` staging; corrupt state refuses install (exit-5 class, no plist, bytes untouched) and install clears stale halt; `resume` validates state, clears halt, kickstarts.

CLI integration (fake `ssh` on PATH + loopback HTTP stub; no real device):

- `daemon --heartbeat-only --ticks 3`: one probe/POST/GET, verified advance, queued job untouched (status queued, 0 attempts), token-free rotating log, locks removed.
- Heartbeat TTL expiry recovery (`heartbeat-expired` → probe → `heartbeat-verified`).
- Offline → bounded backoff (2 failed probes, gap ≥ 120 ms) → cooldown wait (≥ 450 ms) → `connection-retry-window` → probe online → verified heartbeat; exactly 3 ssh calls.
- Persistent daemon: single instance (`daemon.lock`; second exit ≠ 0), operator `heartbeat` works while daemon sleeps between ticks (controller lock only per tick), SIGTERM → exit 0 graceful summary, locks released.
- Corrupt state → exit 5, bytes untouched, `daemon.halt` written; restart exits 0 with one "daemon halted" log line, no API/SSH; after clear+init it runs again.
- Operator-blocked auth failure → exit 3 after one probe, no API call.
- Heartbeat POST 503 after probe → never fresh/online, `--once` exit 3 after 3 bounded POST attempts.

Run: `node --test packages/shall-product/test/remoteWorkerState.test.js packages/shall-product/test/remoteWorkerDurability.test.js packages/shall-product/test/remoteWorkerRunner.test.js packages/shall-product/test/remoteWorkerDaemon.test.js` → `tests-local.txt` (49 pass / 0 fail).

---

## Service commands (Lead, after merge; **not run as permanent install here**)

```bash
cd /Users/shall/Documents/Peraonal/Work/ShallControlCenter   # merged checkout, not a worktree
node scripts/local/vanthor-remote-worker-service.mjs install   # heartbeat-only; validates state, bootstraps gui/501/com.vanthor.remote-worker
node scripts/local/vanthor-remote-worker-service.mjs status
node scripts/local/vanthor-remote-worker-service.mjs uninstall
node scripts/local/vanthor-remote-worker-service.mjs resume    # after repairing corrupt state (clears daemon.halt + kickstart)
launchctl print gui/$(id -u)/com.vanthor.remote-worker
```

Plist: `~/Library/LaunchAgents/com.vanthor.remote-worker.plist`; logs:
`~/Library/Application Support/shall-control-center-dev/remote-workers/logs/`
(`worker.log` + `.1..3` rotated, launchd.out/err for crash/startup).
Plist has absolute node + worker script args, `WorkingDirectory`, `RunAtLoad`,
`KeepAlive {SuccessfulExit:false}`, `ThrottleInterval 60`, and **no token**.
The worker reads its 0600 token file by node name at runtime.

---

## Limitations / not claimed

- **No permanent launchd service is installed** (only the temp-label test; booted out, plist removed, temp dir removed). The permanent install is a Lead step after merge — the generated plist in evidence points at this worktree and must not be installed as-is.
- No sustained unattended qualification / soak. The real proof is a ~61 s heartbeat-only loop (3 ticks, 2 verified refreshes) + one launchd-started tick. Wi-Fi/AP root cause is external and unresolved; the founder's network stability test was not modified or interrupted (light SSH probes + loopback API only).
- The service is **heartbeat-only**: it never polls a job queue or runs tests. `--drive-jobs` opts in to driving jobs (existing reconciliation semantics); queued/active jobs were left untouched by the heartbeat-only run.
- Cooldown/backoff values were exercised with injected/fake probes (real offline interruption did not occur during this run); the prior w786 evidence covers a real interruption + reconciliation.
- The temp-label launchd heartbeat also advanced the node's server `lastHeartbeatAt` to 19:15:28.613Z after the recorded run; official state remains at its last verified 19:15:12.025Z.
- state/journal/live state keep absolute home paths and device facts outside the repo; this evidence contains no token value, token-shaped material, header value or private key (`verification.json -> secretScanHits: []`).
