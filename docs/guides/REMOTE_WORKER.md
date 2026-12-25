# Vanthor remote worker controller (P0 REMOTE-WORKER-RESILIENCE)

**Status:** BUILT + locally tested (30 tests) + real bounded run on Device B
(2026-12-25, 73/73 tests; the run hit a real reachability interruption and
recovered through checkpoint reconciliation). **Not merged; no persistent
daemon installed or started; Device B is NOT qualified for sustained
unattended operation.**

This is the reusable controller-side capability that manages a provisioned
device (Device B, SSH alias `vanthor-intel-worker`) from machine A over SSH
with durable state outside the repository. It is deliberately small: one
controller process, one active job, one device, no scheduler.

---

## Components

| File | Role |
| --- | --- |
| `packages/shall-product/src/remoteWorkerState.js` | Pure state machine: connection/probe classification, backoff, heartbeat verification/expiry, idempotent job queue, attempt lifecycle and reconciliation. No I/O. |
| `scripts/local/vanthor-remote-worker-store.mjs` | Durable store: atomic `state.json` (mode 0600) + append-only `journal.ndjson` in a 0700 dir; validates and secret-scans on every load/save; fails closed. |
| `scripts/local/vanthor-remote-worker.mjs` | Controller CLI/daemon: `init`, `status`, `probe`, `heartbeat`, `run`, `resume`, `daemon [--once] [--ticks N]`. |
| `scripts/local/vanthor-remote-job-runner.mjs` | Standalone remote runner installed on the device at `~/vanthor/worker/vanthor-remote-job-runner.mjs` (sha256-pinned on upload). Executes the fixed workload detached and writes remote evidence. |
| `packages/shall-product/test/remoteWorkerState.test.js` | 19 pure tests (classification, backoff, probe/heartbeat, idempotency, reconciliation, secret hygiene). |
| `packages/shall-product/test/remoteWorkerDurability.test.js` | 8 temp-file tests (store round-trip, reload/resume, corrupt-state fail-closed, append-only journal, secret rejection). |
| `packages/shall-product/test/remoteWorkerRunner.test.js` | 3 local integration tests of the standalone runner (temp source tree: real detached test run, duplicate start adoption, traversal rejection, timeout). |
| `reports/evidence/remote-worker-resilience-2026-12-25/` | Real-run evidence (state/journal snapshots, remote markers/results, heartbeats, verification). |

No existing app routes, UI, pins, R01 or `app.js`/`v3-client` files were
modified. Nothing was pushed, merged or fetched.

---

## State and checkpoint layout (outside the repo)

```
~/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker/
  state.json       authoritative snapshot, atomic replace, mode 0600
  journal.ndjson   append-only checkpoint journal (schema shall.remote-worker.journal.v1), mode 0600
  controller.lock  single-process lock for run/resume/daemon (pid), mode 0600
```

`state.json` (`schema: shall.remote-worker.state.v1`, `version: 1`) records:

- `nodeId`, `nodeName`, `sshHost`, `remoteRoot`; immutable `expectedDevice`
  `{ hostname, arch, osVersion?, nodeVersion? }`; last probed `device`
  (`hostname`, `arch`, `platform`, `osVersion`, `nodeVersion`, `home`).
- `connection`: `state` (`unknown|online|offline|auth-failed|host-key-failed|identity-mismatch`),
  `lastProbeAt`, `lastOnlineAt`, `lastOfflineAt`, `consecutiveFailures`,
  `nextAttemptAt`, `lastFailure {kind, detail, at}`, and offline-report state.
- `heartbeat`: `intervalMs`, `ttlMs`, `state` (`unknown|fresh|stale`),
  `lastAttemptAt`, `lastVerifiedAt`, `lastHttpStatus`, server
  `lastHeartbeatAt`, `lastError`.
- `retryPolicy {baseMs, maxMs, factor, jitterRatio}`, `maxConnectionAttempts`,
  `maxJobAttempts`.
- `jobs[]` (bounded to 20), `activeJobId`, mirrored `status`. Each job records
  `id`, `idempotencyKey`, exact 40-hex `commit`, normalized `workload`
  (`kind: node-test-files`, `files[]`, pinned `nodeBin`, `timeoutMs`) and
  `workloadDigest`, `status` (`queued|running|completed|failed|offline`),
  `attempts`/`maxAttempts`, timestamps, `lastError`, `needsReconciliation`,
  `reconciliation {action, at}`, `marker {found, state, checkedAt}`,
  `remoteSourceDir`, `remoteEvidenceDir`, `result`, `evidenceRef`.
- `runner {path, sha256, installed, verifiedAt}` for the installed remote runner.

The store validates the whole state (shape, enums, timestamps, digest ↔
workload) and runs `assertNoSecretMaterial` **before every write**. A corrupt
or secret-bearing `state.json` is never overwritten: `load()` throws
`corrupt-state`, the CLI exits **5**, and an operator must archive/restore
the file manually.

---

## Connection state machine

```
unknown ──probe ok──▶ online ──heartbeat verified──▶ online + heartbeat fresh
   │                    │                                     │
   ├─probe fail─▶ offline (retryable: timeout/network)        └─TTL elapsed / probe fail─▶ offline
   ├─host key──▶ host-key-failed  (operator action; no retry)
   ├─auth──────▶ auth-failed      (operator action; no retry)
   └─identity──▶ identity-mismatch (operator action; no retry)
```

`classifySshFailure({stderr, stdout, timedOut, exitCode, errorCode})` returns
`{kind, retryable, requiresOperator, detail}`:

| Class | Signals | Retried? |
| --- | --- | --- |
| `host-key` | `Host key verification failed`, changed/unknown host key | no — operator |
| `auth` | `Permission denied (publickey)`, auth failures | no — operator |
| `timeout` | our SSH timeout fired | yes |
| `network` | resolve/refused/unreachable/reset/closed, ssh exit 255 | yes |
| `identity-mismatch` | probe hostname/arch/OS/node differs from `expectedDevice` | no — operator |
| `remote` | reachable host, non-zero remote command exit | no (job-level) |
| `unknown` | anything else | no |

**Backoff** (pure, injectable RNG):
`delay = min(maxMs, baseMs * factor^(attempt-1)) * (1 - jitterRatio + 2*jitterRatio*U)`,
clamped to `[0, maxMs]`, where `attempt = connection.consecutiveFailures`
after this failure and `U` is the injected `rng()` in `[0,1]` (`0.5` gives the
plain exponential value). `nextAttemptAt = at + delay` is persisted. When
`consecutiveFailures >= maxConnectionAttempts` no further retry is scheduled
and the CLI stops (exit 3); `maxConnectionAttempts` defaults to 6.
No probe happens before `nextAttemptAt`, so there is no tight loop.

**Identity** is checked on every successful probe against `expectedDevice`
hostname and arch (and the optionally pinned macOS / Node versions). The
controller refuses to run on a different machine.

---

## Heartbeat semantics (no false online)

- Heartbeat is **controller-side**: after a successful SSH probe in the same
  maintenance step, the controller sends
  `POST /api/v1/compute/nodes/<id>/heartbeat {networkHealth:"online"}` with
  the existing `x-compute-worker-token` header (token read from the 0600
  file, only in an in-memory header). It then `GET`s the node view and
  verifies **both** `networkHealth==="online"` and an **advanced
  `lastHeartbeatAt`** different from the previously verified value.
- `applyHeartbeatResult` returns `verified:false` for non-200, wrong node id,
  offline health, missing/invalid/unchanged timestamp. A failed attempt
  never sets heartbeat `fresh` and never advances `lastVerifiedAt`.
- `isOnline(state, now) = connection.state === "online" && heartbeatFresh`.
  `heartbeatFresh` is computed from `lastVerifiedAt` (our clock) against
  `ttlMs` (default 5 min; equals the existing API's stale window).
- `expireHeartbeatIfStale(state, {at})` demotes the connection to `offline`
  (failure kind `heartbeat-stale`) and any running/queued job to `offline`
  with `needsReconciliation=true` once TTL has elapsed.
- After `threshold` (default 2) consecutive classified probe failures the
  controller calls the **existing** heartbeat API with
  `{networkHealth:"offline"}` (single-shot per failure count) so the server
  does not keep advertising a stale online node. It never pauses/revokes the
  node and never sets health `online` without a verified refresh. On the next
  successful probe + verified heartbeat it becomes `online` again.
- Refresh cadence when `daemon` runs: every `heartbeatIntervalMs` (default
  60 s). `run` forces one probe + heartbeat refresh before starting a job.

---

## Job execution

`run` requires:

```
--job-id <^[a-z0-9][a-z0-9-]{2,63}$>
--idempotency-key <^[a-z0-9][a-z0-9-]{7,127}$>   (defaults to the job id)
--commit <full 40-hex commit>
--files a.test.js,b.test.js   or   --workload-file <json>
[--timeout-ms N] [--job-max-attempts N]
```

Workload spec (validated by both controller and remote runner):

```json
{
  "kind": "node-test-files",
  "files": ["packages/shall-product/test/computeNetwork.test.js"],
  "nodeBin": "/usr/local/bin/node",
  "timeoutMs": 120000
}
```

- `files` 1..20 relative `*.test.js` paths, no absolute path, no `.`/`..`
  segments, 300-char max; on the device each realpath must stay inside the
  synced source dir and be a regular file.
- `nodeBin` is pinned to `/usr/local/bin/node`; the child `PATH` is fixed to
  `/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` and only a whitelist of
  environment variables is passed (no `NODE_TEST_CONTEXT`/`NODE_OPTIONS`
  leakage).
- No user-supplied text reaches a remote shell command. SSH commands are
  fixed argv (quoted absolute paths only); the workload/request JSON travels
  on stdin to `node /Users/<user>/vanthor/worker/vanthor-remote-job-runner.mjs`.
- The source dir is the already-synced
  `~/vanthor/work/vanthor-<commit>`; the runner reads `SOURCE_COMMIT` and
  fails the result if it does not equal the requested commit. **There is no
  automatic sync**; a missing file/dir fails the run (bounded attempts).
- The runner (`start`) validates, writes `request.json`, writes a `running`
  `marker.json`, spawns itself detached (`--execute <jobDir>`), records the
  pid, and returns `{state:"running"}`. `--execute` runs
  `node --test --test-reporter=tap <files...>` with `cwd = sourceDir`,
  enforces `timeoutMs` (SIGTERM then SIGKILL after 2 s), and writes
  `stdout.tap`, `stderr.txt`, `result.json`, a terminal `marker.json`, and
  `attempts.ndjson` events.
- `result.json` records: exact `commit` + `sourceCommitObserved` +
  `sourceCommitMatches`, `attempt`, start/finish timestamps, `durationMs`,
  `exitCode`/`signal`/`timedOut`, TAP `summary`
  (`tests,pass,fail,cancelled,skipped,todo,durationMs,passed`), the test
  `config` (argv, files, cwd, timeout, path), device identity
  (`hostname, arch, platform, osVersion, nodeVersion, nodeExecPath`),
  `logDigests {stdoutSha256, stderrSha256, combinedSha256}` and log sizes.
- Remote job files: `~/vanthor/evidence/worker-jobs/<jobId>/`.
  Installed runner: `~/vanthor/worker/vanthor-remote-job-runner.mjs`
  (uploaded to a temp path, sha256 verified, then `mv`; 20618 bytes,
  sha256 `94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`
  on 2026-12-25).

### Idempotency

- `queueJob` is a no-op when `id + idempotencyKey + commit + workloadDigest`
  all match an existing job. Reusing either `id` or `idempotencyKey` with a
  different payload throws `idempotency-conflict`; queueing a second active
  job throws `job-in-progress`.
- The remote runner's `start` is idempotent per `jobId`: an existing
  completed/failed `result.json` is adopted (`adopted:true`) without
  spawning; a `running` marker whose pid is alive is reported (`resumed`);
  only an absent/dead marker starts a new attempt. A `start.lock` (wx) is
  held only while a start is being launched.
- `beginJobAttempt` increments `job.attempts` **once per local attempt**;
  adoption does not consume an attempt. Retries are bounded by
  `job.maxAttempts` (default 3); at exhaustion the job becomes `failed` with
  `lastError.kind = "attempts-exhausted"`.

### Interrupted-job reconciliation (before any rerun)

After reconnect (probe online + verified heartbeat) an `offline` job with
`needsReconciliation=true` calls the remote `status` operation and folds
`{markerFound, jobId, commit, state, pidAlive, result}` through
`applyReconciliation`:

| Remote observation | Action | Local result |
| --- | --- | --- |
| `completed` result for same job+commit | `adopted` | `completed`, result recorded, attempts unchanged — **no re-execution** |
| `failed` result | `adopted` | `failed` (terminal; not retried implicitly) |
| `running`, pid alive | `resumed` | keep `running`, continue polling (no new attempt) |
| `running`, pid dead | `rerun` | `queued` → new attempt if attempts remain |
| marker absent | `rerun` | `queued` → new attempt if attempts remain |
| absent/dead and attempts exhausted | `exhausted` | `failed` (`attempts-exhausted`) |
| marker job/commit mismatch, or completed without matching result | throws `marker-mismatch` | job recorded `failed` (fail closed) |

---

## CLI / runbook

All commands operate on `--state-dir`, default
`~/Library/Application Support/shall-control-center-dev/remote-workers/<node-name>`.
Exit codes: `0` ok, `2` usage, `3` connection/heartbeat unavailable,
`4` job failed/retries exhausted, `5` corrupt state (fail closed), `6` error.

```bash
# one-time initialisation (identity is immutable once written)
node scripts/local/vanthor-remote-worker.mjs init \
  --node-id cn_3bda8b13-1cc --node-name vanthor-intel-worker \
  --ssh-host vanthor-intel-worker \
  --expected-hostname Mohameds-MBP --expected-arch x64 \
  --expected-os-version 26.5.2 --expected-node-version v24.15.0 \
  --heartbeat-ttl-ms 300000 --heartbeat-interval-ms 60000 \
  --max-connection-attempts 6 --backoff-base-ms 1000 --backoff-max-ms 60000 --jitter-ratio 0.25

node scripts/local/vanthor-remote-worker.mjs status
node scripts/local/vanthor-remote-worker.mjs probe
node scripts/local/vanthor-remote-worker.mjs heartbeat

# bounded real job (probe -> heartbeat -> queue -> attempt -> poll/reconcile)
node scripts/local/vanthor-remote-worker.mjs run \
  --job-id w786-remote-worker-20261225-b \
  --idempotency-key w786-remote-worker-20261225-b-key1 \
  --commit a26c2ad258c0018c6a1c99fca828ade510cfb399 \
  --files packages/shall-product/test/computeNetwork.test.js,packages/shall-product/test/evidenceGate.test.js,packages/shall-product/test/executionPolicy.test.js,packages/shall-product/test/executionReplay.test.js \
  --timeout-ms 120000 --job-max-attempts 3 \
  --poll-interval-ms 500 --max-polls 160 --deadline-ms 600000 --max-wait-ms 30000 \
  --evidence-dir reports/evidence/remote-worker-resilience-2026-12-25

# after a crash / interruption: reload state.json and continue the active job
node scripts/local/vanthor-remote-worker.mjs resume

# one maintenance cycle only (bounded; exits)
node scripts/local/vanthor-remote-worker.mjs daemon --once

# persistent loop is DOCUMENTED BUT NOT INSTALLED OR STARTED
# (run it yourself only when you want continuous heartbeats; it holds controller.lock)
node scripts/local/vanthor-remote-worker.mjs daemon --daemon-interval-ms 30000
```

`--api-url` defaults to `http://127.0.0.1:3996` (env `SHALL_LOCAL_API_URL`).
The token file defaults to
`~/Library/Application Support/shall-control-center-dev/compute-nodes/<node-name>.token`;
`--token-file` overrides it. The file must be mode 0600. The token is never
printed, passed in argv, or written to state/journal/evidence.

### What to expect from `daemon`

`daemon` loops: refresh heartbeat when due, reconcile/continue any active job,
then sleep `--daemon-interval-ms` (default 30 s). `--once` runs exactly one
tick (probe + heartbeat only if needed, then drive any active job if present).
`--ticks N` bounds the loop. It holds `controller.lock` while alive
(a second controller refuses to start). It **stops** with exit 3 when
connection retries are exhausted or a heartbeat cannot be verified after 3
attempts — a supervisor would need to restart it. No launchd plist, system
service or auto-start was installed. A bounded `run`/`daemon --once` exits on
its own; the real run was executed that way and no loop is running now.

### Corrupt state recovery (manual, by design)

`status` exits 5 with `[corrupt-state]` and leaves the bytes untouched. Do not
delete blindly: copy `state.json` + `journal.ndjson` aside for inspection,
then either restore a validated backup or remove the corrupt pair and
`init` again with the same identity. Journal lines are audit only;
`state.json` is authoritative.

---

## Real run evidence — 2026-12-25 (Asia/Dubai; times below UTC)

Evidence directory: `reports/evidence/remote-worker-resilience-2026-12-25/`
(see its README for the file map and verification.json). Device:
`vanthor-intel-worker` / `Mohameds-MBP`, macOS 26.5.2 (25F84), x64,
Node `v24.15.0` at `/usr/local/bin/node`, node `cn_3bda8b13-1cc`.
Source commit `a26c2ad258c0018c6a1c99fca828ade510cfb399`
(`SOURCE_COMMIT` observed and matched).

| Check | Result |
| --- | --- |
| Run A (`w786-remote-worker-20261225-a`) | attempt 1, completed, **73 tests / 73 pass / 0 fail**, TAP duration 1420.23 ms, result duration 1522.46 ms |
| Run B (`w786-remote-worker-20261225-b`) | attempt 1 interrupted by a real timeout; reconnect → **reconcile → rerun** → attempt 2 completed, **73/73 pass**, TAP 1400.23 ms, result 1489.34 ms |
| Run B remote attempts | `attempts.ndjson` has **one** `started` and **one** `finished` (attempt 2 only); attempt 1 never wrote a marker, so there was no duplicate side effect |
| Heartbeat | first verified advance `18:20:11.549Z → 18:36:34.330Z`; during run B `18:36:34.330Z → 18:37:20.759Z → 18:37:53.206Z`; after `heartbeat` `18:38:19.807Z`; `daemon --once` `18:39:23.150Z`; duplicate invoke `18:39:26.008Z` |
| Node after runs | `networkHealth=online`, `status=enrolled`, `lastHeartbeatAt=2026-12-25T18:39:26.008Z` |
| Duplicate `run` re-invoke | exit 0, `duplicateInvoke=true`, `ranNewAttempt=false`, job attempts stayed 2, remote `attempts.ndjson` stayed 2 lines |
| State | persisted `completed`, active job B attempts 2/3, `needsReconciliation=false`, `evidenceRef` set, heartbeat `fresh`, connection `online` |

### What happened during run B (real interruption, not simulated)

Run B started at 18:37:05Z and immediately hit controller-observed SSH
timeouts/network-classified probe failures. The controller:

1. probe failed (`network`) at `18:37:18.709Z` → bounded backoff → probe
   online → heartbeat verified at `18:37:20.772Z` (advance recorded);
2. attempt 1 started (`18:37:20.781Z`), then the runner installation check
   timed out after 15 s → `transport-failed` at `18:37:35.808Z` → job
   `offline`, connection backoff;
3. probe failed (`network`) at `18:37:49.964Z` → node reported
   `networkHealth=offline` via the existing heartbeat API → waited → probe
   online at `18:37:53.193Z` → heartbeat verified
   (`18:37:20.759Z → 18:37:53.206Z`);
4. reconciliation found no remote marker for attempt 1 → `rerun` → attempt 2
   started `18:37:53.865Z` → completed + adopted at `18:37:57.295Z`.

This was a live reachability disturbance while the founder's network
stability test was ongoing (controller-side SSH timeouts; consistent with the
earlier Wi-Fi link-loss incident). The root cause is **not** attributed here
and the Wi-Fi/AP question remains unresolved. It does show the state machine
works on a real failure: backoff, no tight loop, heartbeat verification,
offline reporting via the existing API, checkpointed reconciliation, bounded
rerun and no duplicate execution.

---

## Limits / not claimed

- **No persistent daemon installed or started.** No launchd plist, no
  background process, no auto-start. `daemon` exists and was exercised with
  `--once` only. Device B is **not qualified for sustained unattended
  operation**.
- Single controller process / single active job / single device. No
  cross-device scheduler, no lease claim/receipt integration, no queue UI.
- No source sync: jobs only run against an already-synced
  `~/vanthor/work/vanthor-<commit>` dir. A missing source/file fails the run.
- The remote runner is a user-level script under `~/vanthor/worker/`; only
  evidence under `~/vanthor/evidence/worker-jobs/` is written otherwise.
  No sudo, no system-wide change, no router/network config, no Kiorly, no
  purchases, no Keychain, no fetch/push/merge/PR.
- Heartbeat is controller-side after an SSH probe, not executed inside the
  device; it attests reachability verified at that moment. Between
  heartbeats > TTL the node is marked stale/offline locally (and
  `networkHealth=offline` after 2 classified failures). A network whose
  probe succeeds but whose local API is down leads to a heartbeat failure
  backoff (3 tries per driven step, exit 3).
- Reconciliation relies on the local pid-liveness check of the remote marker;
  pid reuse is theoretically possible, so live-pid resumption is conservative
  (it never reruns while a pid is alive). The dead-marker rerun is bounded by
  `maxAttempts`.
- `state.json`/journal hold absolute home paths and device facts; they live
  outside the repo. Evidence copies in the repo contain no token; the token
  file path is not copied into evidence.
- Wi-Fi / AP root cause and sustained stability remain unresolved; the
  founder's network stability test was not modified or interrupted beyond
  light SSH/local API traffic.

---

## Requirement coverage map (assignment follow-up themes 1–12)

| # | Requirement | Where |
| --- | --- | --- |
| 1 | Durable append-only checkpoints/state outside repo, 0600 | `vanthor-remote-worker-store.mjs`, `state.json`/`journal.ndjson` (evidence `final-state.json`, `final-journal.ndjson`) |
| 2 | Expected device identity + job/commit/workload/status/attempts/timestamps/idempotency/heartbeat/output refs recorded | state fields above; `verification.json` |
| 3 | Probe/connection state machine + host-key/auth/timeout/network classification | `classifySshFailure`, `applyProbeResult`; state tests |
| 4 | Bounded exponential backoff + jitter, injectable clock/RNG, retry cap, no tight loop | `computeBackoffDelayMs`, `nextAttemptAt`, `maxConnectionAttempts`; state tests |
| 5 | Heartbeat token auth, advanced `lastHeartbeatAt` verification, TTL expiry/offline, offline via existing API, no false online | `applyHeartbeatResult`, `expireHeartbeatIfStale`, `isOnline`, `shouldReportNodeOffline`; real run evidence |
| 6 | Safe real remote workload: synced source, pinned Node, timeout, fixed args, commit/device/arch/runtime/config/results/duration/digests | `vanthor-remote-job-runner.mjs`, `result.json` evidence |
| 7 | Interrupted job reconciliation: marker exists ⇒ no duplicate; missing ⇒ bounded rerun | `applyReconciliation`, runner `start`/`status`; real run B interruption |
| 8 | Tests: classification, backoff loop, reload/resume, adoption, rerun-once, duplicates, expiry, corrupt state, bounded retries, no token leakage | 30 tests in three files, `tests-local.txt` |
| 9 | Bounded real run now with state/marker/heartbeat/node/source evidence | `run-a/`, `run-b.stdout.json`, `remote-evidence/`, `heartbeat-*.json`, `daemon-once.json` |
| 10 | Never leak token in argv/logs/state/evidence | header-only fetch, stdin JSON only for runner, `assertNoSecretMaterial`, `verification.json` secret scan = 0 hits |
| 11 | Document limits + start command, no unattended qualification | this document |
| 12 | New files only, committed on the assigned branch; no forbidden edits/push | git commit / `git diff --name-status` reports only new files |
