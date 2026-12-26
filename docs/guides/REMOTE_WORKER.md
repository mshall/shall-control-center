# Vanthor remote worker controller (P0 REMOTE-WORKER-RESILIENCE + PERSISTENT-REMOTE-WORKER)

**Status:** BUILT + locally tested (**61 tests** in the remote-worker suite) + real bounded runs on Device B
(2026-12-25, 73/73 tests; the resilience run hit a real reachability interruption
and recovered through checkpoint reconciliation). A persistent controller daemon
and a user-level launchd service manager exist and were exercised with a
temporary test label; **no permanent service is installed**. **Not merged;
Device B is NOT qualified for sustained unattended operation.**

**2026-12-26 incident update:** a real Device B heartbeat identity-mismatch
(`Mohameds-MacBook-Pro.local` observed vs pinned `Mohameds-MBP`) stopped the
daemon at `10:54:36Z`. It was a genuine macOS kernel-hostname flap, not a host
key change. A false-heartbeat/audit-ordering bug found in the same tick was
fixed, and the explicit `reconcile-identity` operator path restored
`online` + fresh heartbeat (`11:33:46Z`, next cycle `11:34:46Z`). Evidence:
`reports/evidence/remote-worker-identity-recovery-2026-12-26/`. **Not merged.**

This is the reusable controller-side capability that manages a provisioned
device (Device B, SSH alias `vanthor-intel-worker`) from machine A over SSH
with durable state outside the repository. It is deliberately small: one
controller process, one active job, one device, no scheduler.

---

## Components

| File | Role |
| --- | --- |
| `packages/shall-product/src/remoteWorkerState.js` | Pure state machine: connection/probe classification, shared pinned expected-device comparison, backoff, heartbeat verification/expiry, explicit `reconcileIdentityMismatch` operator transition with audit, idempotent job queue, attempt lifecycle and reconciliation. No I/O. |
| `scripts/local/vanthor-remote-worker-store.mjs` | Durable store: atomic `state.json` (mode 0600) + append-only `journal.ndjson` in a 0700 dir; validates and secret-scans on every load/save; fails closed. Journal entries carry an optional bounded/sanitised `detail`; `appendJournal` alone never touches `state.json`. |
| `scripts/local/vanthor-remote-worker.mjs` | Controller CLI/daemon: `init`, `status`, `probe`, `heartbeat`, `reconcile-identity --reason`, `run`, `resume`, `daemon [--once] [--ticks N]`. |
| `scripts/local/vanthor-remote-job-runner.mjs` | Standalone remote runner installed on the device at `~/vanthor/worker/vanthor-remote-job-runner.mjs` (sha256-pinned on upload). Executes the fixed workload detached and writes remote evidence. |
| `scripts/local/vanthor-remote-worker-daemon.mjs` | Pure persistent-daemon policy: tick delay (retry-at / exhausted cooldown / bounded error backoff), operator-blocked classification, halt sentinel (`daemon.halt`) helpers. |
| `scripts/local/vanthor-remote-worker-log.mjs` | Size-rotating, sanitising log sink (`--log-file`); redacts token-shaped material before it reaches a log. |
| `scripts/local/vanthor-remote-worker-service.mjs` | User-level launchd service manager: `plist`, `install`, `status`, `uninstall`, `resume`. Portable plist XML + LaunchAgent structure validation; `plutil -lint` additionally when available. No sudo. |
| `packages/shall-product/test/remoteWorkerState.test.js` | 22 pure tests (classification, backoff, probe/heartbeat, idempotency, reconciliation, secret hygiene, pinned identity comparison + explicit identity reconcile accept/reject/audit). |
| `packages/shall-product/test/remoteWorkerDurability.test.js` | 9 temp-file tests (store round-trip, reload/resume, corrupt-state fail-closed, append-only journal, secret rejection, bounded/redacted journal detail + journal-only rejection audit). |
| `packages/shall-product/test/remoteWorkerRunner.test.js` | 3 local integration tests of the standalone runner (temp source tree: real detached test run, duplicate start adoption, traversal rejection, timeout). |
| `packages/shall-product/test/remoteWorkerDaemon.test.js` | 27 tests: daemon policy, rotating log, halt sentinel, portable plist XML structure/escaping negative controls, temp-dir install/uninstall, fake-ssh + loopback-API daemon loop (heartbeat-only, TTL, offline recovery, SIGTERM, single instance, corrupt state, operator-blocked, no false online, wrong-hostname probe never heartbeats, reconcile-identity preconditions/rejections/success). The real `/usr/bin/plutil` lint/-convert integration test is gated on that macOS binary and skipped where it is absent (Linux/L4). |
| `reports/evidence/remote-worker-resilience-2026-12-25/` | Real-run evidence (state/journal snapshots, remote markers/results, heartbeats, verification). |
| `reports/evidence/remote-worker-persistent-2026-12-25/` | Persistent-daemon evidence: real heartbeat-only 3-tick run, temp-label launchctl test, generated plist, verification.json, README. |
| `reports/evidence/remote-worker-identity-recovery-2026-12-26/` | Real identity-mismatch incident + validated operator recovery: before/after worker state, compute projection, journal tails, logs, Device B hostname evidence, sustained second-cycle verification. |

No existing app routes, UI, pins, R01 or `app.js`/`v3-client` files were
modified. Nothing was pushed, merged or fetched.

---

## State and checkpoint layout (outside the repo)

```
~/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker/
  state.json       authoritative snapshot, atomic replace, mode 0600
  journal.ndjson   append-only checkpoint journal (schema shall.remote-worker.journal.v1), mode 0600
  controller.lock  short-lived mutation lock (pid, 0600): run/resume/probe/heartbeat and each daemon tick
  daemon.lock      lifetime single-instance lock of a persistent daemon (pid, 0600)
  daemon.halt      corruption halt sentinel (0600) written before exit 5; cleared by service install/resume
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
controller refuses to run on a different machine. An `identity-mismatch`
block is cleared only by the explicit, validated operator command
`reconcile-identity --reason ...` documented below; it is never auto-cleared.

---

## Heartbeat semantics (no false online)

- Heartbeat is **controller-side**: after an **accepted** SSH probe
  (transport success AND every pinned `expectedDevice` field matches) in the
  same maintenance step, the controller sends
  `POST /api/v1/compute/nodes/<id>/heartbeat {networkHealth:"online"}` with
  the existing `x-compute-worker-token` header (token read from the 0600
  file, only in an in-memory header). It then `GET`s the node view and
  verifies **both** `networkHealth==="online"` and an **advanced
  `lastHeartbeatAt`** different from the previously verified value.
- **Identity gate (fixed 2026-12-26):** a transport-successful probe whose
  observed device differs from any pinned field yields
  `connection.state=identity-mismatch` and MUST NOT be followed by a
  heartbeat POST/GET. The maintenance loop and one-shot `heartbeat`/`probe`
  accept only `probe.ok && connection.state==="online"`; a rejected identity
  is journaled `probe-failed` (lastFailureKind `identity-mismatch`), exits 3
  and never advances `lastVerifiedAt`/server heartbeat. Before this fix the
  `10:54:36Z` tick POSTed and verified a fresh heartbeat while the connection
  was already identity-mismatch and journaled it as `probe-online`.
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

# operator identity reconciliation: ONLY while connection.state is identity-mismatch.
# Strict SSH host-key + pinned expectedDevice probe; state.json untouched on rejection.
node scripts/local/vanthor-remote-worker.mjs reconcile-identity \
  --reason "why the current observed identity is the expected pinned device"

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

# heartbeat-only maintenance tick (probe -> verified heartbeat; never drives a job)
node scripts/local/vanthor-remote-worker.mjs daemon --heartbeat-only --once

# bounded heartbeat-only loop (no service; exits after N ticks)
node scripts/local/vanthor-remote-worker.mjs daemon --heartbeat-only --ticks 3 \
  --daemon-interval-ms 30000 --log-file "$HOME/Library/Application Support/shall-control-center-dev/remote-workers/logs/worker.log"

# persistent loop with job driving (manual; service installs heartbeat-only by default)
node scripts/local/vanthor-remote-worker.mjs daemon --daemon-interval-ms 30000

# user-level launchd service (no sudo; see the Persistent service section below)
node scripts/local/vanthor-remote-worker-service.mjs install
node scripts/local/vanthor-remote-worker-service.mjs status
node scripts/local/vanthor-remote-worker-service.mjs uninstall
```

`--api-url` defaults to `http://127.0.0.1:3996` (env `SHALL_LOCAL_API_URL`).
The token file defaults to
`~/Library/Application Support/shall-control-center-dev/compute-nodes/<node-name>.token`;
`--token-file` overrides it. The file must be mode 0600. The token is never
printed, passed in argv, or written to state/journal/evidence.

### What to expect from `daemon`

`daemon` loops: refresh heartbeat when due, reconcile/continue any active job,
then sleep `--daemon-interval-ms` (default 30 s). `--once` runs exactly one
bounded tick (probe + heartbeat only if needed, then drive any active job if
present) with the original exit-code behaviour (3 when retries are exhausted
or the heartbeat cannot be verified after 3 attempts). `--heartbeat-only`
turns every tick into maintenance only: it refreshes a due heartbeat (probe
→ POST → verified advance) and **never reads or advances a job** — a queued
job stays queued with 0 attempts. `--ticks N` bounds the loop.

The persistent loop (not `--once`) is now resilient by itself: it holds
`daemon.lock` for its lifetime and `controller.lock` only while a tick is
loading/mutating/saving state, so operator `run`/`resume`/`probe`/`heartbeat`
still work while it sleeps between ticks (a colliding tick is skipped).
Transient failures use the persisted bounded backoff; after
`maxConnectionAttempts` it waits a bounded cooldown (`--daemon-exhausted-cooldown-ms`,
default 300000) and reopens one bounded retry window; heartbeat/API failures
back off exponentially to `--daemon-error-backoff-max-ms` (default 300000).
It exits 3 for operator-blocked connection states, and **exits 5 (halt
sentinel + `daemon.halt`) on corrupt state** without touching the bytes.
SIGTERM stops it gracefully (exit 0, locks released). Detailed below.

### Corrupt state recovery (manual, by design)

`status` exits 5 with `[corrupt-state]` and leaves the bytes untouched. Do not
delete blindly: copy `state.json` + `journal.ndjson` aside for inspection,
then either restore a validated backup or remove the corrupt pair and
`init` again with the same identity. Journal lines are audit only;
`state.json` is authoritative.

### Identity-mismatch operator recovery (`reconcile-identity`, 2026-12-26 incident)

`auth-failed`, `host-key-failed` and `identity-mismatch` are operator-blocked:
the daemon exits 3 without probing again and launchd only re-throttles it.
`service resume` clears only the `daemon.halt` corruption sentinel and
kickstarts the loaded job; it does **not** clear these connection blocks.

For a verified `identity-mismatch` (for example a macOS hostname flap), the
explicit operator command is:

```bash
node scripts/local/vanthor-remote-worker.mjs reconcile-identity \
  --reason "incident 2026-12-26: live strict probe hostname matches pinned expectedDevice; LocalHostName flap resolved"
```

Rules (enforced in code; covered by fake-SSH/host-key tests):

- **Precondition only identity-mismatch.** Refuses (exit 6, no SSH, no write)
  unless persisted `connection.state` is exactly `identity-mismatch`.
  `auth-failed` / `host-key-failed` can never be cleared by this command.
- **Operator reason is mandatory** (`--reason`, 8..200 chars, single line,
  sanitised/redacted) and is stored in state audit + journal.
- **Same strict probe, no bypass.** Runs the same `probeRemote`: SSH alias
  only, `BatchMode=yes`, `StrictHostKeyChecking=yes`, `ForwardAgent=no`,
  `IdentitiesOnly=yes`, password/kbd-interactive disabled, pinned remote node
  binary, stdin-only fixed probe script. Host-key failures are classified and
  rejected. The operator cannot supply device facts.
- **All pinned fields must match.** `deviceIdentityMismatches` is the single
  comparison shared with `applyProbeResult`: hostname, arch, and pinned
  osVersion + nodeVersion (the original `expectedDevice` is never edited).
  Partial matches are rejected.
- **Failure leaves state untouched.** A failed probe (host-key/auth/network/
  timeout/remote) or a persisting mismatch appends only
  `identity-reconcile-rejected` with bounded detail/reason to the journal;
  `state.json` stays byte-identical, the block stays `identity-mismatch`, no
  heartbeat API call is made, and exit code is 3. No automatic or timed clear.
- **Success is audited and still requires a fresh heartbeat.** Only when the
  fresh observed identity matches every expected field does it transition
  `identity-mismatch → online` via the normal probe transition (clears
  `lastFailure`/failure counter, stores observed `device`), attach
  `connection.lastIdentityReconciliation { action:'reconcile-identity', at,
  reason, previousState:'identity-mismatch', previousFailure }`, save with
  journal event `identity-reconciled` + detail, force `heartbeat.state =
  'stale'`, and exit 0. The daemon's normal next maintenance tick must still
  do its own strict probe, POST heartbeat with the 0600 token and verify an
  advanced `lastHeartbeatAt` before heartbeat is fresh / `isOnline`.
- Exit codes: 0 reconciled; 2 missing/invalid `--reason` usage; 3 rejected
  (state untouched); 6 wrong precondition/other error.

**Real incident evidence (all UTC, 2026-12-26; files under
`reports/evidence/remote-worker-identity-recovery-2026-12-26/`):**

| Time | Evidence |
| --- | --- |
| `10:53:14.458Z` | probe-online; heartbeat verified `10:53:14.467Z` (last good cycle) |
| `10:54:22.318Z` | probe-failed `network` (consecutive failure 1) |
| `10:54:30.932Z` | probe-failed `network` (failure 2); node reported offline via heartbeat API `10:54:30.947Z` |
| `10:54:36.317Z` | transport-successful probe; observed hostname `Mohameds-MacBook-Pro.local` ≠ pinned `Mohameds-MBP` → `connection.state = identity-mismatch`, `lastFailure.detail = "hostname Mohameds-MacBook-Pro.local != Mohameds-MBP"` |
| `10:54:36.327Z` | **bug:** same tick still POSTed/verified heartbeat (`lastHeartbeatAt` advanced) and journaled `probe-online` while connection was identity-mismatch; daemon then stopped exit 3 |
| `10:59:37.235Z` | heartbeat TTL expired → `stale`; every launchd retry logged `connection blocked (identity-mismatch); operator action required`, exit 3, without probing |
| `11:33:10.985Z` | operator ran `reconcile-identity --reason ...` from this branch: exit 0, observed `Mohameds-MBP` matches all pins, `online`, audit recorded, heartbeat forced `stale` |
| `11:33:46.032Z` | normal LaunchAgent daemon probe-online; `11:33:46.106Z` heartbeat verified (`10:54:36.327Z → 11:33:46.106Z`); exit 0 |
| `11:34:46.434Z` | next normal cycle advanced `lastHeartbeatAt` again; compute projection `networkHealth=online`, `heartbeatStale=false`, `heartbeatStatus=fresh` |

Root cause as far as evidence allows: a genuine transient identity drift, not
a host-key change. Strict host-key SSH kept working; Device B at recovery time
reported `hostname`/`uname -n`/`sysctl kern.hostname`/Node `os.hostname()` =
`Mohameds-MBP` (matching every pinned field) while `scutil --get HostName` was
"not set", `LocalHostName = Mohameds-MacBook-Pro`, `ComputerName = Mohamed’s
MacBook Pro (2)`. `Mohameds-MacBook-Pro.local` is the LocalHostName-derived
`.local` form macOS can expose as kernel hostname when HostName is unset
after a network/DHCP change; the two preceding network probe failures and one
`Connection timed out during banner exchange` observed during read-only
evidence collection are consistent with that trigger. The exact network
event cannot be proven from controller logs. The hostname has since returned
to `Mohameds-MBP`; **no hostname, SSH config, known_hosts, keys,
expectedDevice pins or remote state were changed.**

Bug fixed in this branch (not the cause of the block, but it produced a false
"fresh" heartbeat and misleading `probe-online` audit while blocked): the
maintenance loop and one-shot `heartbeat`/`probe` now accept a probe only when
`probe.ok && connection.state === "online"`; a transport-successful
wrong-identity probe is journaled `probe-failed`, logged as
`probe identity rejected: ...`, exits 3, and never sends the online heartbeat
POST or verification GET.

Residuals / follow-ups: if B's kernel hostname flaps again to
`Mohameds-MacBook-Pro.local`, the daemon blocks again by design — the operator
must re-verify and run `reconcile-identity` again (or fix the host's HostName
in System Settings; not done here). The loaded LaunchAgent observed during
recovery runs the worker script from the `.worktrees/lead-local-first`
checkout, so it still executes the pre-fix code until the Lead integrates and
the service is reinstalled/reloaded; the recovery state/audit format is
compatible with both. This branch is local-only: nothing pushed, fetched,
merged or opened as a PR.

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

## Persistent daemon + user-level launchd service (PERSISTENT-REMOTE-WORKER, 2026-12-25)

Adds a persistent, automatically-recovering controller service on machine A.
No permanent service is installed by this work; the service manager was
exercised with a **temporary** launchd label that was booted out (evidence
under `reports/evidence/remote-worker-persistent-2026-12-25/`).

### Daemon modes

| Mode | Command | Behaviour |
| --- | --- | --- |
| heartbeat-only tick | `daemon --heartbeat-only --once` | One bounded maintenance cycle: SSH probe when needed → verified heartbeat. Never reads or drives a job. |
| heartbeat-only loop | `daemon --heartbeat-only [--ticks N] [--daemon-interval-ms 30000]` | Ticks on the interval; refreshes only when `heartbeatDue` (last verified + `heartbeat.intervalMs`), no-op when online/fresh. **This is what the service runs.** |
| jobs + heartbeat loop | `daemon [--ticks N]` | Existing behaviour plus persistent-loop failure policy: maintenance then queue/active-job driving and reconciliation. Opt-in for the service (`service install --drive-jobs`). |

Heartbeat-only never touches jobs: a queued job stays `queued` with 0 attempts
(tested with fake SSH/API), and the real run left the completed job records
unchanged. A TTL expiry still demotes an in-flight job to
`offline`/`needsReconciliation=true` (as required by the state machine) — the
next `resume`/`run` reconciles it safely.

### Failure / liveness policy (persistent loop only; `--once` keeps old semantics)

- **Heartbeat freshness TTL** is applied at every maintenance step
  (`expireHeartbeatIfStale`). Only a successful SSH probe followed by the
  heartbeat POST and a GET showing **advanced `lastHeartbeatAt` +
  `networkHealth=online`** sets `fresh`/`online`.
- **Connection backoff** is the persisted `retryPolicy`/`nextAttemptAt`; the
  loop never probes before it is due. After `maxConnectionAttempts`
  consecutive failures the window is exhausted → daemon sleeps
  `--daemon-exhausted-cooldown-ms` (default **300000 ms**) then reopens a
  fresh bounded window (`beginConnectionRetryWindow`: failure counter reset,
  last failure kept for audit) and probes again. No tight loop, no permanent
  give-up.
- **Heartbeat/API failure while the connection is online** never marks fresh;
  the tick returns 3 and the loop backs off exponentially from the daemon
  interval (×2, capped at `--daemon-error-backoff-max-ms`, default **300000 ms**).
- **Operator-blocked states** (`auth-failed`, `host-key-failed`,
  `identity-mismatch`) stop the loop with **exit 3** after one probe. launchd
  `KeepAlive.SuccessfulExit=false` + `ThrottleInterval=60` bounds restarts
  (at most once per throttle window; it is not a tight retry).
- **Corrupt / secret-bearing state** is fatal: the daemon writes `daemon.halt`
  (0600, sanitised) next to `state.json`, **leaves state bytes untouched**,
  and exits **5**. A launchd restart sees the sentinel, logs one line and
  exits **0** (launchd stops restarting). Operator: repair/restore state,
  then `service install` or `service resume` clears the sentinel.
- **SIGTERM/SIGINT**: loop stops at the next wake boundary, locks are
  released, latest state summary is printed, exit 0. An in-flight SSH probe
  remains bounded by its SSH timeout.
- **Locks**: `daemon.lock` for the daemon lifetime (single instance; a second
  daemon exits 6), `controller.lock` only while a tick loads/mutates/saves.
  Operator `run`/`resume`/`probe`/`heartbeat` wait up to `--lock-wait-ms`
  (default 15000) for the controller lock while the service is alive; a
  daemon tick that collides skips that tick (it never blocks a long `run`).
- **Log rotation**: `--log-file <abs>` writes through a rotating, sanitising
  sink (`--log-max-bytes` default 5 MiB, `--log-keep` default 3 →
  `worker.log.1..3`, oldest dropped). Every line is `sanitizeDetail`-redacted
  (token/header/private key); tokens never reach a log. With `--log-file` the
  daemon no longer writes routine lines to stderr (launchd capture stays tiny).

### LaunchAgent (user-level, no sudo)

`scripts/local/vanthor-remote-worker-service.mjs`: commands `plist`,
`install`, `status`, `uninstall`, `resume`. All paths are absolute.

| Field | Default / value |
| --- | --- |
| label | `com.vanthor.remote-worker` |
| plist | `~/Library/LaunchAgents/com.vanthor.remote-worker.plist` (0644) |
| ProgramArguments | `[<abs node>, <abs scripts/local/vanthor-remote-worker.mjs>, daemon, --heartbeat-only, --state-dir <abs>, --daemon-interval-ms 30000, --api-url http://127.0.0.1:3996, --log-file <abs logs/worker.log>, --log-max-bytes 5242880, --log-keep 3, --daemon-exhausted-cooldown-ms 300000, --daemon-error-backoff-max-ms 300000]` |
| WorkingDirectory | repository root |
| RunAtLoad | `true` |
| KeepAlive | `{ SuccessfulExit: false }` — restart only on a non-zero exit |
| ThrottleInterval | `60` |
| StandardOutPath / StandardErrorPath | `.../remote-workers/logs/launchd.out.log` / `launchd.err.log` (startup/crash only) |
| EnvironmentVariables | `HOME`, `PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` |
| Token | **none in the plist**; the worker reads its 0600 token file by node name at runtime |

Logs live under
`~/Library/Application Support/shall-control-center-dev/remote-workers/logs/`.
XML text is escaped (`& < > " '`). The written plist is parsed and structurally
checked by the built-in portable XML validator (label, absolute
`ProgramArguments`, `RunAtLoad`, `KeepAlive`, `ThrottleInterval`, environment,
no token-shaped values); when `plutil` is available it is additionally checked
with `plutil -lint` before `launchctl bootstrap`.

After merge, from the merged checkout (not from a worker worktree):

```bash
node scripts/local/vanthor-remote-worker-service.mjs install
node scripts/local/vanthor-remote-worker-service.mjs status
node scripts/local/vanthor-remote-worker-service.mjs uninstall
node scripts/local/vanthor-remote-worker-service.mjs resume   # after repairing corrupt state
node scripts/local/vanthor-remote-worker-service.mjs plist    # print XML, no side effects
# raw checks
launchctl print gui/$(id -u)/com.vanthor.remote-worker
ls -l ~/Library/LaunchAgents/com.vanthor.remote-worker.plist
```

`install` validates `state.json` first (corrupt → exit 5, no plist written,
bytes untouched), clears a stale `daemon.halt`, writes+lints the plist, then
`launchctl bootstrap gui/<uid> <plist>`. `uninstall` runs `launchctl bootout
gui/<uid>/com.vanthor.remote-worker` and removes the plist (state and logs
kept). Default mode is heartbeat-only; `--drive-jobs` opts in to jobs.
Test/staging knobs: `--label`, `--plist-dir`, `--plist-path`, `--logs-dir`,
`--state-dir`, `--skip-launchctl`, `--domain`.

### Persistent-run evidence (2026-12-25, UTC)

Evidence: `reports/evidence/remote-worker-persistent-2026-12-25/`
(`verification.json`, `README.md`).

- **Real bounded heartbeat-only loop** — PID 37926, exit **0**, stderr empty,
  `--ticks 3 --daemon-interval-ms 30000`, ~61 s. Log:
  `heartbeat TTL expired → probe online → heartbeat verified (18:39:26.008Z → 19:14:11.721Z)`
  → tick 2 no-op → `19:14:11.721Z → 19:15:12.025Z` (second verified advance,
  then tick 3 ends). Node after: `networkHealth=online`, `status=enrolled`,
  `lastHeartbeatAt=19:15:12.025Z` (= state, = log). State: connection online,
  heartbeat fresh, old job records unchanged (attempts 1 & 2), no locks/process
  left. Journal delta: `heartbeat-expired, probe-online, heartbeat-verified,
  probe-online, heartbeat-verified` (seq 29–33).
- **Real launchctl test (temp label)** — `com.vanthor.remote-worker.test-55766`,
  temp plist/state/logs dirs, state copied + aged to force a refresh:
  `install` bootstrap rc 0 → launchd ran the daemon → status `running`, pid
  55805 → heartbeat verified `18:00:00Z (aged) → 19:15:28.613Z` → `uninstall`
  bootout rc 0 → `launchctl print` rc 113, plist removed, temp dir removed,
  0 lingering worker processes. The **permanent** label was never loaded:
  `launchctl print gui/$(id -u)/com.vanthor.remote-worker` rc 113, no plist in
  `~/Library/LaunchAgents`, no temp label left.
- **Tests** — 49 pass / 0 fail in the 4 remote-worker test files
  (`tests-local.txt`): 19 new (daemon policy, log rotation, halt sentinel,
  plist/escaping, install/uninstall temp dirs, fake-ssh+loopback API daemon
  loop) + 30 prior. Full `packages/shall-product` suite with the new tests:
  1722 tests, 1717 pass, 5 fail — the same 5 pre-existing unrelated failures
  at HEAD 40b35a32 (accountMigration/resourceShares/health; verified by
  stashing changes and rerunning those 3 files at HEAD: 36 tests, 31 pass,
  5 fail).

Note: the launchctl test's temp-state daemon also posted a heartbeat to the
same node (`19:15:28.613Z`) after the recorded real run; the official state
file was not touched by that test and still reflects its last verified
heartbeat `19:15:12.025Z` (state files are checkpoint snapshots, not a mirror
of the server).

---

## Limits / not claimed

- **No permanent service installed or started.** No real launchd plist/job,
  no background process, no auto-start is left in place (the temporary test
  label was booted out; `launchctl print gui/<uid>/com.vanthor.remote-worker`
  → rc 113). The Lead installs after merge with
  `node scripts/local/vanthor-remote-worker-service.mjs install` from the
  merged checkout. **Device B is not qualified for sustained unattended
  operation**; this work proves bounded persistence mechanics (plus a short
  real heartbeat-only loop and one launchd-started tick), not a soak.
- The installed service is **heartbeat-only**: it does not auto-poll a job
  queue or execute tests. `--drive-jobs` (opt-in) / manual `run`/`resume`
  remain the job path; queued jobs are untouched by heartbeat-only ticks.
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

---

## PERSISTENT-REMOTE-WORKER coverage (follow-up item 6, 2026-12-25)

| Requirement | Where |
| --- | --- |
| daemon loop/service, configurable interval, bounded error/backoff, stop on corrupt state, TTL, offline detection | `runDaemonLoop` + `ensureOnlineMaintenance` in `vanthor-remote-worker.mjs`; `vanthor-remote-worker-daemon.mjs`; state `beginConnectionRetryWindow` |
| heartbeat-only tick separate from jobs | `runHeartbeatOnlyTick` (never reads a job); fake-ssh queued-job test; real run left job records unchanged |
| only heartbeat after verified SSH; verify advanced `lastHeartbeatAt` | shared `heartbeatAttempt` + `applyHeartbeatResult`; real `18:39:26.008Z → 19:14:11.721Z → 19:15:12.025Z` |
| no duplicate side effects | heartbeat-only leaves jobs untouched; `daemon.lock` single instance; per-tick `controller.lock`; existing reconciliation untouched |
| user-level LaunchAgent (no sudo) install/status/uninstall, plist temp tests | `vanthor-remote-worker-service.mjs`; `launchctl-test.*` evidence (temp label bootstrapped + booted out, no permanent service) |
| plist absolute ProgramArguments, RunAtLoad, KeepAlive throttle, logs dir + rotation | service/plist tests + `plutil -lint` + `generated-launchagent.plist`; rotating-log tests |
| bounded real heartbeat-only run + no process left | PID 37926, exit 0; state/node/journal/log before-after; `pgrep-after.txt` empty |
| tests + evidence + docs | `remoteWorkerDaemon.test.js` (19 new), `tests-local.txt` (49 pass), `reports/evidence/remote-worker-persistent-2026-12-25/`, this guide |
| one-command Lead install post-merge | `node scripts/local/vanthor-remote-worker-service.mjs install` from the merged checkout |
