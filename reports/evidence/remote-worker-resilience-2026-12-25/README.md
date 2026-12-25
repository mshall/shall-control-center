# P0 REMOTE-WORKER-RESILIENCE — real bounded-run evidence (2026-12-25)

**Task:** `REMOTE-WORKER-RESILIENCE` · tree `tree-5b69afa374319480`
**Branch:** `swarm/p0-remote-worker-resilience` · base commit `a388543ef2efa967718937d70a0f7d8eae0d941b`
**Controller:** machine A (macOS) · local Dev API `http://127.0.0.1:3996`
**Device B:** SSH alias `vanthor-intel-worker` · `Mohameds-MBP` · macOS 26.5.2 (25F84) · x86_64/x64 · `/usr/local/bin/node v24.15.0`
**Compute node:** `cn_3bda8b13-1cc` · name `vanthor-intel-worker` · `status=enrolled`
**Source commit:** `a26c2ad258c0018c6a1c99fca828ade510cfb399` (existing synced dir `~/vanthor/work/vanthor-a26c2ad2…cfb399`, `SOURCE_COMMIT` matched)

**VERIFIED by real run:** 2 bounded jobs, **73/73 tests passed** in each; run B hit a
real reachability interruption and recovered via persisted checkpoint,
bounded backoff, verified heartbeat, reconciliation and a bounded rerun with
**one** remote execution. `verification.json -> allChecksPassed: true`.

**Not claimed:** no persistent daemon installed/started; no service/auto-start;
Device B is not qualified for sustained unattended operation; no cross-device
scheduler; no lease claim/receipt; no source sync automation; Wi-Fi/AP root
cause unresolved. Do not read this as a continuous-liveness qualification.

---

## Result at a glance

| Item | Result | Evidence |
| --- | --- | --- |
| Run A — job `w786-remote-worker-20261225-a` | attempt 1, `completed`, 73 tests / 73 pass / 0 fail, TAP 1420.23 ms, result 1522.46 ms | `run-a/run-summary.json`, `remote-evidence/…-a/result.json`, `…/stdout.tap` |
| Run B — job `w786-remote-worker-20261225-b` | attempt 1 interrupted by a real SSH timeout; backoff → reconnect → `reconcile: rerun` → attempt 2 `completed`, 73/73 pass, TAP 1400.23 ms, result 1489.34 ms | `run-summary.json`, `run-b.stdout.json`, `remote-evidence/…-b/*`, `run-controller.stderr.txt` |
| Run B remote executions | `attempts.ndjson` = one `started` + one `finished` (attempt 2 only); attempt 1 never wrote a marker ⇒ no duplicate side effect | `remote-evidence/…-b/attempts.ndjson` |
| Heartbeat | `18:20:11.549Z → 18:36:34.330Z` (first), then `→ 18:37:20.759Z → 18:37:53.206Z` during run B, `→ 18:38:19.807Z`, `→ 18:39:23.150Z` (`daemon --once`), `→ 18:39:26.008Z` (duplicate invoke) — all distinct/increasing | `node-before.json`, `heartbeat-first.json`, `run-b.stdout.json`, `heartbeat-after-run.json`, `daemon-once.json`, `duplicate-invoke.json`, `verification.json` |
| Node after runs | `networkHealth=online`, `status=enrolled`, `lastHeartbeatAt=2026-12-25T18:39:26.008Z` | `duplicate-invoke.json -> nodeAtEnd`, `final-state.json` |
| Duplicate `run` re-invoke of job B | exit 0, `duplicateInvoke=true`, `ranNewAttempt=false`, state attempts stayed 2, remote `attempts.ndjson` still 2 lines | `duplicate-invoke.json`, `duplicate-invoke.stderr.txt` |
| Durable state | `completed`, active job B attempts 2/3, `needsReconciliation=false`, `evidenceRef` set for both jobs, connection `online`, heartbeat `fresh` | `final-state.json`, `state-snapshot.json` |
| Remote runner | `/Users/shall/vanthor/worker/vanthor-remote-job-runner.mjs`, 20618 bytes, sha256 `94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f` = local file sha | `final-state.json -> runner`, `verification.json` |
| Local tests | 30 pass / 0 fail (19 state + 8 durability + 3 runner integration) | `tests-local.txt` |
| Secrets | 0 token-shaped / header / private-key hits across state, journal and evidence JSON | `verification.json -> secretScanHits: []` |

Evidence times are UTC on 2026-12-25 (local +04).

---

## What happened in run B (real interruption — not simulated)

Run B was started at ~18:37:05Z. Controller stderr is in
`run-controller.stderr.txt`; the append-only journal extracted is
`final-journal.ndjson` (events at lines listed below).

1. `18:37:18.709Z` — forced pre-run probe failed with `network` after SSH
   connect timeout; state recorded `connection.consecutiveFailures=1`,
   `nextAttemptAt` ≈ +1.18 s → **bounded backoff sleep**.
2. `18:37:20.707Z` — probe online (`connection.online`) → heartbeat verified
   `18:36:34.330Z → 18:37:20.759Z` → job B attempt 1 started `18:37:20.781Z`.
3. `18:37:35.808Z` — the runner-presence sha256 check (15 s SSH timeout)
   timed out → `transport-failed`, job B `offline` with
   `needsReconciliation=true`, connection backoff. Attempt 1 never reached
   the remote job (no marker/evidence was written on B).
4. `18:37:49.964Z` — next probe failed with `network`; `18:37:49.986Z` the
   controller reported `networkHealth=offline` through the **existing**
   heartbeat API (single-shot, after 2 classified failures). No node
   pause/revoke; no local `online` was recorded while heartbeat was stale.
5. `18:37:53.193Z` — probe online → heartbeat verified
   `18:37:20.759Z → 18:37:53.206Z` (`networkHealth=online`).
6. `18:37:53.854Z` — reconciliation: remote marker **absent** for attempt 1
   ⇒ action `rerun`; attempts=1 < maxAttempts=3 ⇒ job B `queued` ⇒
   `18:37:53.865Z` attempt 2 started.
7. `18:37:55.446Z` remote attempt 2 started (pid 52988) → `18:37:57.013Z`
   finished **completed**; `18:37:57.295Z` controller observes `completed`
   result (73/73) → `adopted`; state `completed`; evidenceRef persisted.
8. Subsequent `heartbeat` (18:38:19.807Z), `daemon --once` (18:39:23.150Z)
   and a duplicate `run` invocation (18:39:26.008Z) each advanced the verified
   server `lastHeartbeatAt`; duplicate invoke did not add an attempt or a
   remote execution.

The interruption was a live controller-side reachability disturbance while the
founder's network stability test was ongoing (SSH timeouts, network-classified
probe failures). It is consistent with the earlier recorded Wi-Fi link-loss
incident; **the root cause is not attributed here and remains unresolved**.
Only light SSH probes/`shasum`/runner calls and local loopback API calls were
made; no router/network/system change, no sudo.

### Timeline (UTC)

| Time | Event |
| --- | --- |
| 18:20:11.549Z | server `lastHeartbeatAt` before this task (node-before.json) |
| 18:36:34.330Z | first controller heartbeat verified (advance from 18:20:11.549Z) |
| 18:36:38–42Z | run A: attempt 1 → runner installed (sha256 verified) → completed 73/73 |
| 18:37:05Z | run B starts; forced probe times out (network) |
| 18:37:20.759Z | heartbeat verified after backoff |
| 18:37:20.781Z | job B attempt 1 started; 18:37:35.808Z transport timeout → offline/needsReconciliation |
| 18:37:49.964Z | probe failed (network); 18:37:49.986Z node reported networkHealth=offline via existing API |
| 18:37:53.193Z | probe online; 18:37:53.206Z heartbeat verified |
| 18:37:53.854Z | reconcile `rerun` (marker absent); 18:37:53.865Z attempt 2 started |
| 18:37:57.013Z | remote attempt 2 result completed (73/73); 18:37:57.295Z reconciled `adopted` |
| 18:38:19.807Z | post-run `heartbeat` command verified advance |
| 18:39:23.150Z | `daemon --once` verified advance (no loop left running) |
| 18:39:26.008Z | duplicate `run` re-invoke: verified advance, no new attempt/execution |

---

## File map

| File | Meaning |
| --- | --- |
| `node-before.json` | compute node view before any controller action (server `lastHeartbeatAt` 18:20:11.549Z) |
| `heartbeat-first.json` | state after first `heartbeat` command: probe online + verified advance to 18:36:34.330Z |
| `run-a/run-summary.json` | run A run-evidence document (job A, attempt 1, completed) |
| `run-a/state-snapshot.json`, `run-a/journal.ndjson` | state/journal at end of run A |
| `run-a/run-controller.stdout.json` | controller stdout JSON for run A |
| `run-summary.json` | run B run-evidence document (job B, heartbeatEvents, runner, job result with digests, nodeAtEnd) |
| `run-b.stdout.json` | controller stdout JSON of run B (includes both heartbeatEvents and `heartbeat` at 18:37:53.206Z) |
| `state-snapshot.json` | persisted state snapshot at end (same bytes as `final-state.json`) |
| `journal.ndjson` | append-only journal at end (same bytes as `final-journal.ndjson`) |
| `final-state.json`, `final-journal.ndjson` | final state + journal copied from `~/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker/` (mode 0600, immediately 0600 → copy 0644) |
| `run-controller.stderr.txt` | controller stderr for run B: probe fail → backoff → heartbeat → timeout → offline → reconnect → rerun → adopted |
| `heartbeat-after-run.json` | post-run `heartbeat` command state (advance to 18:38:19.807Z) |
| `daemon-once.json`, `daemon-once.stderr.txt` | one bounded `daemon --once` tick (heartbeat 18:39:23.150Z, status completed, no persistent loop) |
| `duplicate-invoke.json`, `duplicate-invoke.stderr.txt`, `duplicate-invoke.run-summary.json` | duplicate `run` re-invoke of job B: `duplicateInvoke=true`, `ranNewAttempt=false`, one heartbeat refresh |
| `remote-evidence/w786-remote-worker-20261225-a/*` | remote job dir files copied from B for run A: `request.json`, `marker.json`, `result.json`, `stdout.tap`, `stderr.txt`, `attempts.ndjson` |
| `remote-evidence/w786-remote-worker-20261225-b/*` | same for run B (attempt 2 only; one started/finished pair) |
| `tests-local.txt` | local test run: 30 pass / 0 fail (3 files) |
| `verification.json` | machine-checked evidence integrity: state validation, mode 0600, stdout digests, single remote execution, heartbeat monotonicity, no secret hits, `allChecksPassed: true` |

Not copied into the repo: the token file (only its 0600 location was used),
`controller.lock` (released), transient SSH details. No token value appears in
any evidence file (`verification.json -> secretScanHits: []`).

---

## Verification and commands

```bash
# local unit + temp-file + runner integration tests (30 pass)
node --test packages/shall-product/test/remoteWorkerState.test.js \
  packages/shall-product/test/remoteWorkerDurability.test.js \
  packages/shall-product/test/remoteWorkerRunner.test.js

# one-time init of the durable state dir used for the real run
node scripts/local/vanthor-remote-worker.mjs init \
  --node-id cn_3bda8b13-1cc --node-name vanthor-intel-worker \
  --ssh-host vanthor-intel-worker --expected-hostname Mohameds-MBP --expected-arch x64 \
  --expected-os-version 26.5.2 --expected-node-version v24.15.0 \
  --heartbeat-ttl-ms 300000 --heartbeat-interval-ms 60000 \
  --max-connection-attempts 6 --backoff-base-ms 1000 --backoff-max-ms 60000 --jitter-ratio 0.25

# first verified heartbeat (advance 18:20:11.549Z -> 18:36:34.330Z)
node scripts/local/vanthor-remote-worker.mjs heartbeat --api-url http://127.0.0.1:3996 \
  --token-file "$HOME/Library/Application Support/shall-control-center-dev/compute-nodes/vanthor-intel-worker.token"

# run B (run A was the same with job-id/-key …-a, and no forced pre-run refresh happened in run A)
node scripts/local/vanthor-remote-worker.mjs run \
  --job-id w786-remote-worker-20261225-b \
  --idempotency-key w786-remote-worker-20261225-b-key1 \
  --commit a26c2ad258c0018c6a1c99fca828ade510cfb399 \
  --files packages/shall-product/test/computeNetwork.test.js,packages/shall-product/test/evidenceGate.test.js,packages/shall-product/test/executionPolicy.test.js,packages/shall-product/test/executionReplay.test.js \
  --timeout-ms 120000 --job-max-attempts 3 \
  --poll-interval-ms 500 --max-polls 160 --deadline-ms 600000 --max-wait-ms 30000 \
  --evidence-dir reports/evidence/remote-worker-resilience-2026-12-25

# post-run heartbeat, one daemon tick, duplicate-invoke check
node scripts/local/vanthor-remote-worker.mjs heartbeat
node scripts/local/vanthor-remote-worker.mjs daemon --once
node scripts/local/vanthor-remote-worker.mjs run --job-id w786-remote-worker-20261225-b \
  --idempotency-key w786-remote-worker-20261225-b-key1 --commit a26c2ad258c0018c6a1c99fca828ade510cfb399 \
  --files packages/shall-product/test/computeNetwork.test.js,packages/shall-product/test/evidenceGate.test.js,packages/shall-product/test/executionPolicy.test.js,packages/shall-product/test/executionReplay.test.js
```

**State location (outside repo, 0700 dir, 0600 files):**

```
~/Library/Application Support/shall-control-center-dev/remote-workers/vanthor-intel-worker/
  state.json  journal.ndjson
```

**Remote job dir:** `~/vanthor/evidence/worker-jobs/<jobId>/`
**Installed remote runner:** `~/vanthor/worker/vanthor-remote-job-runner.mjs`
(uploaded via sha256-verified temp file then `mv`; mode 0644 in a 0700 user root)

**No persistent loop is running.** `daemon --once` was bounded and exited.
The command to start a persistent loop (documented for the operator, not run):

```bash
node scripts/local/vanthor-remote-worker.mjs daemon --daemon-interval-ms 30000
```

---

## Interpretation / limits (do not overclaim)

- This is a **bounded** real run plus a real retry episode, not a continuous
  qualification. Device B remains **not qualified for sustained unattended
  operation**.
- The controller is **single-process/single-active-job/single-device**
  (`controller.lock`), with no cross-device scheduler and no lease
  claim/receipt integration.
- Heartbeat is controller-side after a successful SSH probe (existing token
  header API + GET verification of advanced `lastHeartbeatAt`). It marks the
  existing node `networkHealth=offline` only through that API after
  consecutive classified failures; it never sets `online` without a verified
  advanced heartbeat and never uses pause/revoke.
- Reconciliation is marker/evidence based (pid-liveness for a `running`
  marker). A live pid is never rerun; a dead/absent marker is rerun only
  within `maxAttempts`. Attempt 1 of run B never reached the job runner, so
  no remote evidence/marker exists for it — reconciliation correctly chose
  `rerun` and the evidence shows exactly one remote execution.
- No source sync: jobs require the pre-existing synced
  `~/vanthor/work/vanthor-<commit>`; commit is checked against `SOURCE_COMMIT`.
- Wi-Fi/AP root cause remains unresolved; the founder's network stability test
  was not touched beyond the light SSH/probe and loopback API traffic of this
  controller run.
- No Kiorly, no purchases, no Keychain, no sudo, no system-wide changes, no
  router/network config, no push/PR/merge/fetch; only new files were added on
  `swarm/p0-remote-worker-resilience` at HEAD derived from `a388543e`.
