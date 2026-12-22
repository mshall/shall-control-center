# V7 E3 — post-fix rerun of the synthetic scale, scheduler, lease and pressure exercise (w235)

**Status:** BUILT · VERIFIED_TEST — opt-in rerun **1/1**; fixed-finding regression file **4/4**; local-runtime suite **1183 tests / 1145 pass / 0 fail / 38 skipped**; root `npm test` **26 blocks / 2383 tests / 2343 pass / 0 fail / 40 skipped**. Synthetic observations only; **no V7 initial target is claimed**; 14-day qualification remains **Pending at 0 days**.
**Branch:** `swarm/v7-stress-rerun` · **Base:** `f14749f` · **Worktree:** `.worktrees/worker-235-e3-rerun`
**Timeline:** `tree-5b69afa374319480` · tasks `e3-release-gates`
**As of:** 2026-12-22 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · Apple M5 Pro (18 logical CPUs, 64 GiB RAM)
**Commit:** branch HEAD containing this handoff (SHA reported in the worker completion message)

This rerun is **test-only**: it re-exercises the same w225 synthetic fixture after the w226
E3 fixes (`a30a4f8`, documented in `docs/implementation/workstreams/v7-e3-fixes.md`) and
records honest before/after values. **No product file, package source, UI/client,
migration, dependency or lockfile was changed.** The pre-fix evidence
`reports/evidence/v7-stress-exercise-2026-12-22.json` is kept byte-identical
(sha256 `d0f93a3b1a66c216eb1672865f8b0912b4fe0859c0a56ae5bdee9aeca020d11f`) and is read
only for the comparison block.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-stress-exercise.test.js` | **modified (test only)** — default evidence path now points at the rerun JSON; exercises the fixed findings end to end; records before/after against the kept pre-fix JSON |
| `reports/evidence/v7-stress-rerun-2026-12-22.json` | **NEW** — post-fix machine-readable results (`schema: shall.v7E3.stress.v1`, `kind: v7-stress-exercise-rerun`, `ok:true`, `durationMs:5335`, `preFixComparison`, `variants.watchdogRetention`) |
| `docs/implementation/workstreams/v7-stress-rerun.md` | **NEW** — this handoff |

No `app.js`, `v7Runtime.js`, `scheduler.js`, UI, package or other test file was touched.
`node_modules` was installed locally in the worktree (`npm ci --ignore-scripts --no-audit
--no-fund`, git-ignored). No server/port was started; no owner data, provider, network,
model download or external write was used.

## 2. What the updated test now actually exercises

Same fixture as w225 (temp SQLite FILE through all migrations, temp dataDir, in-process
`app.request`, real `DurablePromptScheduler`, deterministic in-process worker):
**4 workspaces, 12 workload projects + 1 lease-probe project, 1,000 queued prompt records,
10,000 completed history messages, 61 conversations, 10,000 progress events**; seed counts
are unchanged (11,004 prompt_runs, 13 projects, 4 workspaces, `quick_check = ok`).

New/strengthened assertions in the opt-in test:

1. **Conversation deep pagination** — the hot conversation has **841** messages (>500).
   The test walks the **whole** conversation via `limit=500&offset=…` (2 pages:
   500 + 341) **and** via the opaque `cursor` keyset (same 2 pages), asserting for both
   walks: every row exactly once, **zero duplicates**, exact equality with the direct
   SQLite `ORDER BY created_at ASC, rowid ASC` id list, `total`, `offset`, `hasMore`,
   `nextOffset`, last-page `nextCursor:null`, and cursor-vs-offset page equality.
2. **SQLITE_FULL prompt POST** — the capped temp DB (`PRAGMA max_page_count = page_count`,
   not a full host disk) now must return **exactly 507** with JSON `code:'storage/full'`
   and a `/full/i` error message; prompt_runs and conversations counts must be unchanged
   (**zero orphan prompt, zero orphan conversation**); the same POST after restoring
   capacity must return **201**; `quick_check = ok`.
3. **`watchdog.runs` retention** — after the real scheduler's 122 claims (119 terminal,
   3 requeued-and-active) and one `observePromptRun` of the still-running live lease
   row, the test performs **320 synthetic terminal `observeWatchdog` observations**
   through the real V7 runtime path. At a checkpoint after 200 of them and after all
   320 it asserts: the persisted `watchdog.runs` count is **200 inactive + 4 active =
   204**, the 4 active run ids (3 queued + 1 running) are **retained**, the newest
   terminal is retained, the oldest synthetic terminal **and** the oldest terminal claim
   record are evicted, the persisted JSON has **plateaued** (≤ +40 KB; measured delta
   **0 bytes** over the last 120 observations), and `watchdogEvents` stays ≤ 500.
4. **Stop timer** — immediately after `await scheduler.stop({timeoutMs:1000})` returns,
   the active-resource `Timeout` count must equal the boot baseline (no `waitFor` grace):
   measured **0 vs boot 0**. `scheduler.timer === null`, `started === false`,
   `active.size === 0`.
5. **Before/after record** — the test reads the kept pre-fix JSON (read-only) and writes
   `preFixComparison` into the rerun evidence (fixed findings, latency p50/p95 by
   endpoint, scheduler/lease/fairness counters, memory/growth snapshots, caveat that
   these are single-run observations, not a controlled A/B benchmark).

## 3. Run

```bash
# committed rerun evidence (default path is now reports/evidence/v7-stress-rerun-2026-12-22.json)
SHALL_V7_STRESS_E2=1 node --expose-gc --test --test-reporter=spec \
  apps/local-runtime/test/v7-stress-exercise.test.js

# same test without gc (passes; forcedGcAvailable:false, no post-GC checkpoint)
SHALL_V7_STRESS_E2=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v7-stress-exercise.test.js

# default: skipped, writes nothing
node --test apps/local-runtime/test/v7-stress-exercise.test.js

# fixed-finding regression file (unchanged)
node --test --test-reporter=spec apps/local-runtime/test/v7-e3-fixes.test.js

# full suites
node --test --test-reporter=spec apps/local-runtime/test/*.test.js
npm test
```

| Run | Result |
|---|---|
| opt-in with `--expose-gc` (**committed evidence**) | **1 pass, 0 fail, 0 skipped** · test 5.34 s · evidence `durationMs:5335` · fixture seed 665.6 ms · API benchmark 2,390 ms |
| opt-in plain (no `--expose-gc`) | **1 pass, 0 fail, 0 skipped** · `forcedGcAvailable:false` · evidence written only to a temp override path |
| default (env absent) | **skipped 1, pass 0, fail 0** (writes nothing) |
| `v7-e3-fixes.test.js` | **4 pass, 0 fail** (1.62 s) |
| local-runtime full suite | **1183 tests · 1145 pass · 0 fail · 38 skipped** (~64.4 s) |
| root `npm test` | **26 blocks · 2383 tests · 2343 pass · 0 fail · 40 skipped** (~116 s) |

> The full suite again modifies the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
> through an existing updater test. It was restored with `git checkout --` after both full
> runs and is **not** in this change. Test wall time varies with host load: repeat local
> opt-in runs ranged from ~5.3 s to ~17.7 s, so the latency values below are one run's
> observations only.

Optional evidence-path override (`SHALL_V7_STRESS_E2_EVIDENCE=/tmp/x.json`) still works.
Temporary data lives under `mkdtempSync(join(tmpdir(), 'shall-v7-e3-stress-'))` and is
removed in `finally`; both the committed evidence and the plain run record
`cleanup.tempRootRemoved:true`.

## 4. Before → after: the four w226 fixes, as observed

| Finding | Pre-fix w225 evidence | Post-fix rerun (this run) |
|---|---|---|
| **Conversation messages beyond 500** | route had `limit` only; 841-message conversation capped at the first 500; **0 messages reachable beyond 500**; `limit=500` returned 500 | `offset` walk: **841/841** rows, 2 pages (500 + 341), unique 841; `cursor` walk: **841/841** rows, 2 pages, unique 841; **341 rows read beyond the first 500**; both walks **match DB order exactly**; cursor pages equal offset pages; second-page overlap **0** |
| **SQLITE_FULL on POST /api/v1/prompts** | **500** plain `Internal Server Error` (non-JSON); conversation rows **0 → 1** (orphan), prompt rows **0 → 0** | **507** JSON, `code:'storage/full'`, `error:'the local database is full; free disk space and retry this prompt'`; conversations **0 → 0**, prompt rows **0 → 0** (**zero orphans**); retry after capacity restored **201**; `quick_check = ok` |
| **`v7.runtime.state.v1` `watchdog.runs` growth** | after 122 claims: **122 runs / 318,623 B**; no cap/pruning found; ~2.6 KB per run; would grow linearly | after 122 claims: **122 runs / 318,586 B** (below the 200-inactive cap); after observing the live lease: 123 runs / 321,186 B; after **+320 terminal observations: 204 runs = 200 inactive + 4 active / 527,346 B**; 200-run checkpoint → 320-run endpoint delta **0 B**; active runs (3 queued claim rows + 1 running live lease) **retained**; oldest terminal evicted |
| **`scheduler.stop()` race timer** | residual `Timeout` right after stop: **1** (boot 0); cleared after **1007 ms** | residual `Timeout` right after stop: **0** (boot 0); cleared after **0 ms** (asserted immediately after return, before any wait); `scheduler.timer:null`, `active:0`, `started:false` |

Details for the watchdog cap exercise (`variants.watchdogRetention` in the evidence):

- checkpoint after 200 synthetic terminal observations: 204 runs / 527,346 bytes;
  after 320: **204 runs / 527,346 bytes**; delta **0 bytes** over the last 120
  observations (vs ~2.6 KB per record before the fix);
- active run ids retained: `pr_w225_q_11_33`, `pr_w225_q_0_33`, `pr_w225_q_1_33`
  (the 3 shutdown-requeued, now `queued`, claim runs) and `pr_w225_live_lease`
  (still `running`, observed with `observePromptRun` before the terminal flood);
- exactly **200** inactive synthetic terminal records remain; the oldest synthetic
  terminal (`run_w235_terminal_000`) and the oldest terminal claim record are gone
  (expected retention semantics); newest terminal retained;
- `watchdogEvents`: 0 (cap 500, untouched); `enforcement.watchdogEscalations`: 0;
- this is the same retention rule as `v7-e3-fixes.test.js` (including its restart-safety
  test); the stress rerun does **not** repeat the restart check.

## 5. API latency before → after (in-process, same fixture)

Method is unchanged from w225: one warm app, 20 recorded samples per endpoint after
3 warm-ups, sequential, `performance.now()` around `app.request` + full body read +
`JSON.parse`; nearest-rank p95. **No network/browser/UI** — not a V7 target measurement.

| Endpoint | p50 ms before → after | p95 ms before → after |
|---|---:|---:|
| `/api/v1/prompts?projectId=hot&limit=200` (default newest window) | 22.182 → 21.268 | 33.870 → 34.846 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=0` | 30.496 → 27.855 | 37.152 → 34.664 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=3000` (deep) | 16.451 → 15.349 | 22.964 → 19.839 |
| `/api/v1/prompts?projectId=hot&limit=500&order=desc&offset=4000` (last) | 8.424 → 12.630 | 12.694 → 17.272 |
| `/api/v1/conversations?projectId=hot` | 0.282 → 0.307 | 0.331 → 0.463 |
| `/api/v1/conversations/:hot/messages?projectId=hot&limit=500` | 7.210 → 8.837 | 11.609 → 11.909 |
| `/api/v1/prompts/:hotEventPrompt/events?projectId=hot` (500 events) | 0.601 → 0.600 | 0.706 → 0.698 |
| `/api/v1/prompts/:newestQueued?projectId=hot` | 0.258 → 0.248 | 0.327 → 0.262 |
| `/api/v1/prompts?projectId=other&limit=200` | 9.378 → 9.134 | 11.515 → 13.587 |
| `/api/v1/goals/:goalId/history` | 0.087 → 0.080 | 0.105 → 0.102 |

**Honest reading:** the numbers are mixed — some p95 values fell (history first page
37.2 → 34.7 ms, deep page 23.0 → 19.8 ms), some rose (last page 12.7 → 17.3 ms, queue
window 33.9 → 34.8 ms, other project 11.5 → 13.6 ms), and all are single-run in-process
numbers on a host that showed run-to-run variance. They are **not** a controlled
before/after benchmark and do not claim either improvement or regression. The one
intended payload change: the messages response gained page metadata, shifting its mean
size by **+146 bytes** (603,470 → 603,616).

## 6. Scheduler, leases and fairness — re-observed identically

| Observation | w225 | rerun |
|---|---:|---:|
| claimed / worker-completed / shutdown-requeued | 122 / 119 / 3 | **122 / 119 / 3** |
| max in-flight workers / max per project | 3 / 1 | **3 / 1** |
| effective concurrency | 3 | **3** |
| regular claims (120) by project | 10 × 12 projects | **10 × 12 projects** |
| min / max regular claims per project | 10 / 10 (max−min 0) | **10 / 10 (max−min 0)** |
| regular claims by workspace | 30 × 4 | **30 × 4** |
| all claims in critical band; lower bands still queued | yes | **yes** (`critical 122`; queued after stop critical 141, high 248, medium 248, low 246) |
| recovered stale-lease rows claimed with `attempts:2` | 2 | **2** |
| live lease not stolen; blocked queued row never claimed | yes | **yes**; forced expiry then `recoverExpired()` returned 1 |
| heartbeats advanced during 150 ms hold; leases extended | 3/3 | **3/3** |
| `tick()` at the concurrency limit adds no claim | yes | **yes** |
| scheduler start → held at cap | 538 ms | **520 ms** |
| scheduler stop in-process | 8.245 ms | **5.21 ms** |
| queue latency (seed created_at → started_at, 120 regular rows) | p50 3,359 / p95 3,414 / max 3,451 ms | **p50 3,397 / p95 3,451 / max 3,493 ms** |
| settled counts after stop | completed 10,119 / queued 884 / running 1 | **10,119 / 884 / 1** (same) |

The non-scheduler variants also behave as before: duplicate `commandId` → 201, then
200 `idempotent:true` same id, then 409 `queue/command-conflict`, exactly 1 row;
goal create/attach/detach → `queued → waiting → queued`, `releasedPromptCount:1`, history
200. These are unchanged observations, not new fixes.

## 7. Growth / memory / active resources (`--expose-gc` committed run)

| Checkpoint | RSS MiB | heapUsed MiB | active resources |
|---|---:|---:|---|
| before `createApp` | 114.5 | 30.9 | 2 (`PipeWrap`) |
| after `createApp` boot | 124.6 | 33.8 | 2 |
| after seed | 136.8 | 34.8 | 2 |
| after API benchmarks | 414.0 | 79.6 | 2 |
| scheduler active at concurrency limit | 481.9 | 149.0 | 2 |
| immediately after `scheduler.stop()` | 484.9 | 151.9 | 2 (no Timeout) |
| after stop-race check (immediate, 0 ms) | 485.2 | 152.4 | 2 |
| after the 320 watchdog retention observations | 476.0 | 116.3 | 2 |
| after goal/duplicate variants | 476.1 | 117.0 | 2 |
| after forced GC | **422.1** | **37.9** | 2 |
| final idle (20 ms later) | **422.7** | **38.9** | 2 |

- Active resources returned **exactly** to the boot baseline (2 `PipeWrap`, delta `{}`),
  with no `Timeout` above baseline immediately after stop or at the end. Peak RSS across
  checkpoints: **485.2 MiB** (after stop; 14 MiB above the 472 MiB pre-fix checkpoint),
  and `growth.peakObservedMemory` (benchmark sampling only) is 446,349,312 B (~425.7 MiB).
- Forced GC (two `globalThis.gc()` calls, only with `--expose-gc`) returns heapUsed to
  37.9 MiB after having reached 152.4 MiB. Pre-fix forced-GC heapUsed was **34.85 MB**
  (`33.2 MiB`); rerun **39.79 MB** (`37.9 MiB`) → **+4.7 MiB**, and final idle RSS
  **426.7 MB → 443.2 MB** (`407 → 422.7 MiB`, **+15.6 MiB**). Those are single-run
  observations, not a controlled comparison: the rerun also retains the extra 320
  watchdog observations (persisted state **527,346 B vs 318,623 B**, +208.7 KB) and
  host/GC state varied across local runs. Do not read this as a fix-caused regression
  or improvement; **no leak proof**.
- DB total at seed is identical (12,333,056 B); after the full rerun it is 18,016,400 B
  (pre-fix 17,339,216 B); the difference includes the larger bounded watchdog state.
  `cleanup.tempRootRemoved:true`; `schedulerStopped` and `dbClosed` recorded true.

## 8. Targets / limits — unchanged, deliberately not claimed

| V7 initial target / requirement | What this rerun observed | Target claimed? |
|---|---|---|
| warm interaction feedback ≤ 200 ms p95 | only in-process API p50/p95 above; no browser/UI/paint/network/polling | **No — not comparable / not measured** |
| cold composer usable ≤ 5 s p95 | not measured | **No** |
| persisted stop barrier ≤ 1 s host receipt | not measured; `scheduler.stop()` 5.21 ms in-process is only a scheduler shutdown call | **No** |
| 1,000 queued / 10,000 history / multiple workspaces synthetic | seeded and exercised (same fixture as w225) | **Synthetic exercise only** |
| baseline vs candidate same hardware/fixture (E3-02) | one candidate-state run; before/after here is a w225-vs-rerun single-run comparison, not a controlled A/B; no CPU/battery/streaming/failure-rate stats | **No — E3-02 remains Pending** |
| 14-day real-use qualification (E3-04) | **0 days** | **No — Pending** |

Still **not tested** (same as w225, plus rerun-specific limits):

- Provider outages, interrupted upgrades, real paired-mobile reconnect, real
  Google login/session, desktop/mobile UI, keyboard-only, RTL, small screens, long
  answers, large-queue rendering, dark theme, accessibility.
- CPU time, streaming responsiveness, battery, failure-rate statistics, real
  network/remote cancellation latency.
- The watchdog retention exercise adds **synthetic terminal** observations (320)
  on top of 122 real scheduler claims; it does not run 320 real claims. Active-run
  protection is checked in-process (no restart) here — restart safety lives in
  `v7-e3-fixes.test.js`.
- The SQLITE_FULL probe uses `PRAGMA max_page_count` on a separate temp DB (not an
  OS-level full filesystem) and only covers `POST /api/v1/prompts`.
- Message pagination walks a static single-writer fixture; no concurrent writer/
  deleted-row case is exercised here (the regression file covers keyset semantics and
  the static fixture).
- Forced-GC evidence exists only with `--expose-gc`; all memory numbers are single-run
  snapshots including the Node test runner and module state, not a long soak.
- **Verdict scope:** evidence supports the four w226 fixes passing this synthetic
  rerun; it does **not** close E3-01/02/04/05/06 or any V7 latency target.

## 9. Evidence index / next safe actions

- Machine-readable rerun: `reports/evidence/v7-stress-rerun-2026-12-22.json`
  (`ok:true`, `durationMs:5335`, `preFixComparison`, `variants.watchdogRetention`,
  11 memory checkpoints, `cleanup`).
- Kept pre-fix snapshot: `reports/evidence/v7-stress-exercise-2026-12-22.json`
  (unchanged sha256 above; read-only comparison source).
- Fixes: `docs/implementation/workstreams/v7-e3-fixes.md` · original exercise:
  `docs/implementation/workstreams/v7-stress-exercise.md`.
- Next safe actions for the Lead: (1) review/integrate this test+evidence commit;
  (2) run the remaining E3-01/02 matrix (same-hardware baseline vs candidate, UI/CPU/
  battery/streaming) separately; (3) start the 14-day real-use log only when a stable
  candidate is frozen (0 days today).
