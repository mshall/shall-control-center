# V7 E3 — synthetic scale, scheduler, lease and pressure exercise

**Status:** BUILT · FIXTURE_TESTED · **Candidate with limitations** — synthetic observations only; **no V7 initial target is claimed as met**; planned 14-day real-use qualification remains **Pending at 0 days**.
**Branch:** `swarm/v7-stress-exercise` · **Base:** `6e61359` · **As of:** 2026-12-22 (Asia/Dubai)
**Timeline:** tree-5b69afa374319480 · task `e3-release-gates`
**Worktree:** `.worktrees/worker-225-e3-stress`
**Environment:** Apple M5 Pro (18 logical CPUs, 64 GiB RAM), macOS arm64, Node v24.15.0

No product file was changed. This workstream fills part of `V7-E3-03` (scale/pressure observation only); it does **not** close `V7-E3-01`, `V7-E3-02`, `V7-E3-04`, `V7-E3-05` or `V7-E3-06`.

## 1. Scope files (all NEW)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v7-stress-exercise.test.js` | NEW — opt-in (`SHALL_V7_STRESS_E2=1`, default skip) synthetic exercise over a temp SQLite file/dataDir + real `createApp`/scheduler |
| `reports/evidence/v7-stress-exercise-2026-12-22.json` | NEW — machine-readable results of the committed run (fixture counts, latency samples, scheduler/lease observations, variants, growth snapshots, limitations) |
| `docs/implementation/workstreams/v7-stress-exercise.md` | NEW — this handoff |

No `app.js`, `v3-client.js`/style, migration, package source, UI, lockfile or dependency was edited. No owner data, provider, network call, model download or external write was used.

## 2. Run

```bash
# opt-in exercise — standard form (expected: pass 1, fail 0, skipped 0, ~5-6 s)
SHALL_V7_STRESS_E2=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v7-stress-exercise.test.js

# committed evidence run: same opt-in plus optional --expose-gc for one
# post-GC memory checkpoints (without it the test still passes and records
# forcedGcAvailable:false; all non-GC numbers are unchanged)
SHALL_V7_STRESS_E2=1 node --expose-gc --test --test-reporter=spec \
  apps/local-runtime/test/v7-stress-exercise.test.js

# default behaviour (expected: skipped 1, pass 0, fail 0; writes nothing)
node --test apps/local-runtime/test/v7-stress-exercise.test.js
```

Optional evidence-path override: `SHALL_V7_STRESS_E2_EVIDENCE=/tmp/x.json`. All temporary data lives under `mkdtempSync(join(tmpdir(), 'shall-v7-e3-stress-'))` and is removed in `finally`; the evidence file records `cleanup.tempRootRemoved: true`.

### Observed results (2026-12-22)

| Run | Result |
|---|---|
| opt-in with `--expose-gc` (committed evidence) | **1 pass, 0 fail, 0 skipped**, test ~5.5 s, process ~6.0 s; fixture seed 628.8 ms; API benchmark 2,388 ms |
| opt-in plain (no `--expose-gc`) | **1 pass, 0 fail, 0 skipped** |
| default (env absent) | **skipped 1, pass 0, fail 0** (169 ms) |
| full `apps/local-runtime` suite (`npm test`) | **1113 tests: 1080 pass, 0 fail, 33 skipped** (two runs: 50.8 s and 68.3 s) — this includes the new test skipped by default |

> The full suite run also modifies `reports/evidence/v64-app-bundle-updater-2026-12-22.json` through an existing updater test. That unrelated side effect was restored with `git checkout --` and is **not** in this change.

## 3. Fixture and isolation (exact counts from evidence)

- Temp SQLite **file** through all migrations (`createApp({ dbPath, dataDir, autoStartScheduler:false, proactiveScanIntervalMs:0, scheduleTickMs:0, v7WatchdogTickMs:0, scheduler:{...} })`); temp `dataDir`; in-process `app.request('http://localhost/...')`; no HTTP listen/port, no socket to the network.
- Auth/V7/resource/scheduler env vars are saved, removed for the duration and restored in `finally` (so ambient `SHALL_*` values cannot change concurrency or auth mode).
- **4 active workspaces**, **12 workload projects** (3 per workspace; created over the real workspace/project HTTP APIs) plus **1 lease-probe project** = 13 active projects. All 4 workspaces and all 12 workload projects hold queued rows.
- **1,000 queued prompt records** seeded (`pr_w225_q_*`; 200/150/65… per project; priorities distributed critical/high/medium/low). Added variant rows: 2 stale-lease `running` rows, 1 live-lease `running` row and 1 queued row behind that live lease in the probe project.
- **10,000 completed history messages** (`prompt_runs`, `status='completed'`, project split 4,000 / 1,000 / 500×10), **61 conversations** (5 per workload project + 1 probe conversation) and **10,000 history events** (`progress_scope_events`, 500 each on 20 history prompts).
- All bulk rows inserted with prepared statements inside ONE `BEGIN IMMEDIATE … COMMIT` transaction with valid schema, real foreign keys and triggers in force (no disabled constraints, no schema edits). Seed-time counts: 11,004 `prompt_runs` (1,001 queued incl. probe row + 10,000 completed + 3 running incl. 2 stale + 1 live), 61 conversations, 10,000 events, 13 projects, 4 workspaces. `PRAGMA quick_check = ok`.
- Seed DB size: **12,333,056 bytes** (main + WAL + SHM after `wal_checkpoint(TRUNCATE)`); after scheduler stop: **17,339,216 bytes** (includes WAL).
- Scheduler: real `DurablePromptScheduler` created by `createApp`; `concurrency:3`, `perProjectConcurrency:1`, `leaseMs:800`, `heartbeatMs:50`, `monitorMs:15`, `pollMs:15`. The only non-real part is the deterministic in-process worker body (no model/provider) plus a strictly-increasing scheduler clock so `queue_last_dispatched_at` fairness timestamps never tie. No network/provider/model call was made; no IdP/server was started.

## 4. Measured in-process API latencies

Method: one warm app instance, **20 recorded samples** per endpoint after **3 warm-up calls**, sequential, `performance.now()` around `app.request(...)` + full body read + `JSON.parse`. p50/p95 are nearest-rank (`p95 = sorted[ceil(0.95*n)-1]`). **No network, no browser, no UI rendering, no polling** — these are **not** the V7 target measurements.

| Endpoint (all GET; hot project = project 0) | p50 ms | p95 ms | max ms | mean bytes |
|---|---:|---:|---:|---:|
| `/api/v1/prompts?projectId=hot&limit=200` (default newest window, asc) | 22.182 | 33.870 | 41.488 | 239,083 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=0` | 30.496 | 37.152 | 52.360 | 648,141 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=3000` (deep page) | 16.451 | 22.964 | 24.316 | 680,987 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=4000` (last page) | 8.424 | 12.694 | 13.474 | 273,105 |
| `/api/v1/conversations?projectId=hot` | 0.282 | 0.331 | 0.333 | 1,689 |
| `/api/v1/conversations/:hot/messages?projectId=hot&limit=500` | 7.210 | 11.609 | 14.607 | 603,470 |
| `/api/v1/prompts/:hotEventPrompt/events?projectId=hot` (500 events) | 0.601 | 0.706 | 0.749 | 84,402 |
| `/api/v1/prompts/:newestQueued?projectId=hot` | 0.258 | 0.327 | 0.403 | 1,175 |
| `/api/v1/prompts?projectId=other&limit=200` (one of the 11 smaller projects) | 9.378 | 11.515 | 17.222 | 261,631 |
| `/api/v1/goals/:goalId/history` | 0.087 | 0.105 | 0.108 | 1,298 |

Contract checks made alongside the samples (all passed):

- Walking `order=desc` with `limit=500` from offset 0 to the last page for project 0 covered **4,201/4,201** prompt rows once (no duplicate/missing id; `nextOffset`/`hasMore` consistent; `created_at` non-increasing within each page; empty `nextOffset:null` at the end). `order=asc` pages are oldest-first within a page.
- The default `limit=200` newest window exposes 200 queued rows (not older history), with `total`/`queued`/`running` matching DB counts.
- `conversations?projectId=hot` returned all 5 seeded conversations and each `messageCount` equalled the DB count.
- `conversations/:hot/messages?limit=500` returned 500 unique messages (the hot conversation holds 800+ rows); **this route has `limit` but no offset/cursor**, so deeper messages are not reachable through it.
- `prompts/:id/events` returned all 500 seeded events for the hot prompt; prompt detail for the newest queued row returned `status:'queued'` and a numeric `queuePosition`.

## 5. Scheduler: concurrency, leases, ordering, fairness (real scheduler code)

The test holds the real scheduler at its claim cap (`CLAIM_TARGET=120`; up to `concurrency-1` extra claims can launch in the same synchronous tick loop → observed **122**). The in-process worker returns immediately for the first claims, then waits on its abort signal so leases/heartbeats are observed while it is held.

| Observation | Measured |
|---|---|
| claimed / completed by worker / requeued by shutdown | **122 / 119 / 3** |
| observed max in-flight workers / max per project | **3 / 1** (matches configured `concurrency:3`, `perProjectConcurrency:1`; `snapshot.effectiveConcurrency:3`) |
| claim ordering | all **122** claims were `priority='critical'`; remaining queued workload rows after stop: critical 141, high 248, medium 248, low 246 (lower bands intentionally still queued, not starvation) |
| fairness | **120 regular claims = 10 per each of the 12 workload projects; 30 per each of the 4 workspaces**; max−min per project = 0; 12/12 projects served in this window |
| leases at the held point | 3 `status='running'` rows, 3 distinct projects, all `lease_owner == scheduler.ownerId`; `lease_expires_at > now`; `heartbeat_at` set |
| heartbeats (150 ms wait) | all 3 `heartbeat_at` messages advanced and all 3 `lease_expires_at` values were extended by the real heartbeat interval |
| `scheduler.tick()` at the concurrency limit | no additional claims (count unchanged) |
| recovered stale-lease rows | 2 claimed with `attempts:2` (after `recoverExpired()` cleared their lease fields) |
| start → held-at-cap | **538 ms**; queue latency of the 120 regular rows (seed `created_at` → claimed `started_at`, includes the API benchmark window before the scheduler started): **p50 3,359 ms, p95 3,414 ms, max 3,451 ms** |
| `scheduler.stop({timeoutMs:1000})` | returned `{settled:true, active:0}` in **8.245 ms**; `scheduler.active.size=0`, `scheduler.timer=null`, `scheduler.started=false`; the 3 held rows returned to `queued` with lease fields cleared; counts after stop: completed **10,119**, queued **884**, running **1** (the intentional live lease) |

After stop, one `Timeout` remains in `process.getActiveResourcesInfo()` for ~**1007 ms** (the losing timer in `scheduler.stop()`'s `Promise.race` against `timeoutMs`); it then clears and active resources return to the boot count (2 `PipeWrap`). `scheduler.timer` itself is `null` immediately; this is a short-lived residual timer, not persistent growth.

## 6. Pressure / duplicate / lease / goal variants

| Variant | Level | Observed |
|---|---|---|
| Stale lease | temp SQLite + real `scheduler.recoverExpired()` | 2 expired `running` rows (lease in the past) requeued, lease fields cleared, `attempts` still 1; both were then claimed by the real scheduler with `attempts:2`. A still-live lease row was untouched by recovery. |
| Live lease must not be stolen | temp SQLite + real scheduler | the live-lease `running` row stayed `running` for the whole scheduler window; the queued critical row in that project was **never claimed** (per-project limit counts the live lease). After forcing the lease expiry in the temp DB, `recoverExpired()` returned 1 and the row became `queued`, lease fields cleared. |
| Duplicate commandId (mobile/relay replay-safe submission key) | real `POST /api/v1/prompts` | first **201**; identical second **200**, same id, `idempotent:true`; same key with different prompt text **409 queue/command-conflict**; exactly **1** row added; exactly 1 row for the key. This exercises the queue commandId index/path, not a paired-mobile transport. |
| Goal create + link | real `POST /api/v1/goals`, `/attach`, `/detach`, `GET /history` | draft goal created; attaching a queued prompt returned **201** with `heldPromptIds:[prompt]` and the prompt became `waiting`; detach returned **200**, `releasedPromptCount:1`, prompt returned to `queued`; `/goals/:id/history` **200** with keys `goalId, revisions, events`. |
| Disk pressure | **separate** temp SQLite file + `createApp`; `PRAGMA max_page_count = current page_count` (no host disk filled) | direct insert failed with `ERR_SQLITE_ERROR`, `errcode 13` (`database or disk is full`); a `GET /api/v1/prompts` under pressure still **200**; `POST /api/v1/prompts` with a large prompt under pressure returned **500 Internal Server Error** (unhandled SQLITE_FULL — no friendly error) and **no prompt row** was persisted; however **1 conversation row was created (0→1)** by the same failed request before the prompt insert threw. After restoring `max_page_count`, the same API POST returned **201** and `quick_check = ok`. |
| Provider outage | **not tested** | requires provider/circuit fixture and real worker path; not part of this run. |
| Interrupted upgrade | **not tested** | not part of this run. |

## 7. Growth / memory / timer / connection observations

`process.memoryUsage()` + `process.getActiveResourcesInfo()` checkpoints (bytes/MiB from the committed `--expose-gc` run):

| Checkpoint | RSS MiB | heapUsed MiB | active resources |
|---|---:|---:|---|
| before `createApp` | 107 | 30 | 2 (`PipeWrap`) |
| after `createApp` boot (baseline) | 118 | 33 | 2 |
| after seed | 131 | 43 | 2 |
| after API benchmarks | 386 | 92 | 2 |
| scheduler active at concurrency limit | 469 | 146 | 2 |
| immediately after `scheduler.stop()` | 472 | 149 | 3 (`PipeWrap`×2 + one stop-race `Timeout`) |
| after stop-race timeout cleared | 472 | 149 | 2 |
| after goal/duplicate variants + forced GC (`--expose-gc`) | **407** | **33** | 2 |
| final idle (20 ms later) | 407 | 34 | 2 |

- Active-resource counts returned **exactly** to the boot baseline (2; scheduler `active:0`, `timer:null`). No socket/connection handles were opened by this in-process fixture (only the runner's 2 `PipeWrap`). Peak observed RSS during sampling: **410,173,440 bytes (~391 MiB)**.
- Forced GC (two `globalThis.gc()` calls, only when the runner is started with `--expose-gc`) returns `heapUsed` from ~150 MiB to **33 MiB** (delta from boot **0.87 MiB**), while RSS stays at ~407 MiB versus 118 MiB at boot — i.e. most heapUsed growth was collectable garbage / V8 heap high-water, not retained JS heap. Without `--expose-gc` the plain run still passes; `growth.forcedGcAvailable` records false and no post-GC checkpoint exists. **These snapshots are single-run observations, not a leak proof; no long soak was done.**
- **Follow-up observation (not fixed here — out of scope):** `workforce_settings.key='v7.runtime.state.v1'` grows with claimed runs. `watchdog.runs` went **0 → 122** and state JSON **1,277 → 318,623 bytes** after 122 claims (~2.6 KB/run); only `watchdogEvents` is capped at 500 (`V7_MAX_WATCHDOG_EVENTS`) and no pruning/retention cap for `watchdog.runs` was found in this slice. This is retained state that grows linearly with the number of observed prompt runs. Worth an owner/architecture follow-up before claiming bounded V7 runtime state growth.

## 8. Observations vs V7 initial targets (do not read as target passes)

| V7 initial target / requirement | What this run observed | Target claimed? |
|---|---|---|
| warm interaction feedback ≤ **200 ms p95** | only in-process API p50/p95 values above (e.g. prompts queue window p95 33.870 ms, history first page p95 37.152 ms). No UI event-to-paint, no client rendering, no network/polling. | **No — not comparable/not measured** |
| cold composer usable ≤ **5 s p95** on healthy local profile | not measured (no browser/composer cold start) | **No** |
| persisted stop barrier ≤ **1 s** of host receipt | not measured; `scheduler.stop()` 8.245 ms in-process is only a scheduler shutdown call, not a UI/host receipt stop barrier; no network/remote cancellation split | **No** |
| 1,000 queued records / 10,000 history / multiple workspaces synthetic | seeded and exercised (see §3); this is the E3 scale requirement, not a latency-target pass | **Synthetic exercise only** |
| baseline vs candidate on same hardware/fixture, p50/p95, peak/idle memory, CPU, queue latency, streaming, battery, failure rate (E3-02) | one candidate-state synthetic fixture; latency + memory checkpoints only; **no baseline**, no CPU time, streaming, battery or failure-rate statistics | **No — E3-02 remains Pending** |
| 14-day real-use qualification (E3-04) | **0 days** observed; this accelerated synthetic exercise is separate and does not count as qualification days | **No — Pending** |

## 9. Explicitly not tested / limits

- Provider outages, interrupted upgrades, real paired-mobile reconnect, real Google login/session, actual desktop/mobile UI, keyboard-only, RTL, small screens, long answers, large queue rendering, dark theme, accessibility.
- Cold composer, warm interaction feedback, persisted stop barrier, network/remote cancellation latency, streaming responsiveness, CPU time, battery impact, failure-rate statistics, baseline build comparison.
- Forced-GC evidence exists only when the runner supplies `--expose-gc`; RSS did not fall back to boot within the run (V8/allocator high-water; not attributed further).
- The pressure variant simulates SQLite `SQLITE_FULL` with `max_page_count`; it is not a full-filesystem or OS-level disk-pressure test. It exposed an unhandled 500 response and a conversation side effect (see §6) that an application-level fix should address.
- No production or real-world timing, no 14-day qualification, no unattended operation claim. The exercise uses a deterministic in-process worker, a single process and a temporary synthetic SQLite database.
- **Verdict scope:** this evidence supports "Candidate with limitations" for E3-03 synthetic scale observations only. Full V7.0 acceptance still requires the remaining E3 gates, baseline-vs-candidate performance, release matrix, real 14-day window and external prerequisites — not claimed here.

## 10. Evidence index / next safe action

- Machine-readable result: `reports/evidence/v7-stress-exercise-2026-12-22.json` (`schema: shall.v7E3.stress.v1`, `ok:true`, `durationMs:5516`, 20-sample benchmark blocks, scheduler/lease/fairness observations, variants, 9 memory checkpoints, limitations).
- Opt-in test: `apps/local-runtime/test/v7-stress-exercise.test.js` (default skipped; no report write when skipped).
- Reproduce: commands in §2; temp root and DB are removed after every run, and the evidence's `cleanup.tempRootRemoved=true` confirms cleanup.
- Next safe actions for the Lead: (1) decide whether the `watchdog.runs` retention growth and the SQLITE_FULL 500/conversation side effect need fixes before the E3 gate; (2) run the remaining E3-01/02 matrix (same-hardware baseline vs candidate, UI/CPU/battery) separately; (3) start the 14-day real-use log only when a stable candidate is frozen (0 days today).
