# V7.1 P0-12 — independent validation of the durable owner qualification runtime

**Status:** INDEPENDENT_FIXTURE_TESTED — **17/17 new independent tests pass**; **1 High, 2 Low findings OPEN**; **no source edits**.
**Task:** SW-376 / P0-12 / R06 · **Timeline tree:** `tree-5b69afa374319480`
**Branch:** `swarm/v7-p012-qualification-runtime-validation` · **Base:** `aaaa2138ee50ed7cd63c7e532281bac34d59949c`
**Worktree:** `.worktrees/worker-376-qualification-validation`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS 27.0.1 arm64
**Commit:** the commit that adds these three files; SHA reported in the worker completion message.

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED · **PASS WITH OPEN FINDINGS**. **0 real qualification days exist.** 16 tests boot a runtime; 15 of those use the existing createApp `v7Now` fake-clock seam and 1 uses the production `Date.now` clock for a ~60ms real observation; the 17th is the pure w327 evaluator check. No test claims a real qualification day. The 8h/14d completion observations are fixture arithmetic, not real elapsed time, and are not a qualification result.

## 1. Scope — three NEW files, no source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js` | **NEW** — 17 top-level independent tests: temp runtime + temp SQLite through all 67 migrations + temp dataDir; loopback IdP owner and signed-in non-owner; real `/api/v1/v7/qualification/*` HTTP routes; one real `Date.now` short observation; w327 pure-evaluator cross-check. |
| `docs/implementation/workstreams/v7-p012-qualification-runtime-independent.md` | **NEW** — this handoff (method, results, findings, limits). |
| `reports/evidence/v7-p012-qualification-runtime-2026-12-23.json` | **NEW** — machine-readable evidence, checks, findings, commands. |

Paths note (approved by lead): base `aaaa213` already contains w276's
`apps/local-runtime/test/v7-p012-qualification-runtime.test.js` and
`docs/implementation/workstreams/v7-p012-qualification-runtime.md`. To keep the
"NEW files only" rule and not overwrite the implementer's work, the validation test and
handoff use the `-independent` names above; the evidence JSON uses the assigned name.
`git diff` contains no modification to any existing file.

**Read only (never modified):** `apps/local-runtime/src/qualificationRuntime.js`,
`apps/local-runtime/src/app.js` (qualification routes + v7 auth/readiness wiring),
`apps/local-runtime/src/readinessRuntime.js`,
`packages/shall-product/src/qualificationRunner.js`,
`packages/shall-product/src/executionReadiness.js`,
`packages/shall-product/src/performanceEvidence.js`,
`packages/shall-product/src/authIdentity.js`,
`docs/implementation/workstreams/v7-p012-qualification-runner.md`,
`v7-p012-qualification-runtime.md`, `v7-p012-qualification-ui.md`,
`v7-p007-readiness-runtime.md`, `v7-p007-readiness.md`,
`v10-r06-performance-evidence.md`, `V7_1_TO_V8_REQUIREMENTS_REGISTER.md` (P0-12),
`apps/local-runtime/test/v7-p012-qualification-runtime.test.js`,
`apps/local-runtime/test/v7-p012-qualification-ui.test.js`,
`apps/local-runtime/test/v7-p012-qualification-ui-live-e2e.test.js`,
`packages/shall-product/test/qualificationRunner.test.js`,
`packages/shall-product/test/performanceEvidence.test.js`.

No migration, dependency/lockfile, package index, route, UI, scheduler, fixture or source
file was changed. No real model/provider/network/heavy load was used; the only network is
the loopback test IdP on 127.0.0.1; every other request is in-process `app.request()`.

## 2. Method

- `createApp` on a fresh `mkdtemp` dir: `dbPath`, `dataDir`, `autoStartScheduler:false`,
  `v7WatchdogTickMs:0`, deterministic `v7HostResourceFacts`, empty hardware jobs/models.
- Loopback IdP (`startLoopbackTestIdentityProvider`) started with `SHALL_TEST_ONLY_IDP=1`
  only around its start; Google auth env set inside `withAuthEnv`; owner linked through
  `AccountMigrationService`; real `POST /api/v1/auth/google/start` → IdP authorize →
  callback → `shall_web_session` cookie. A second org/user account is created and linked
  to `SECOND.sub` for the non-owner (403) matrix.
- Readiness seed: one `backups` row (status `completed`) + one `recovery_tests` row with
  `{ok:true}` (no `synthetic:true`, so the readiness collector accepts it). No other
  readiness inputs were faked.
- Time: `bootRuntime` passes `v7Now: () => clock.now` (existing createApp seam); each test
  keeps its own fake clock. One test passes **no** `v7Now` and uses real `Date.now` for a
  ~60ms observation. `v7QualificationPolicy` (createApp-only) is used only by the 14d test
  with `{maxObservationGapMs: 2*DAY}` to avoid 4032 ticks; the 14d `durationMs` is
  unchanged. All other tests use the sealed policy defaults (5m gap / 15m grace / 5m
  readiness age).
- Cleanup in `finally`: clear `scheduleTickTimer`, `scheduler.stop()`, close `db`, close
  loopback IdP, `rmSync` the temp dir. No background job, server or timer is left running.

### Auth matrix tested (all owner-only routes)

`GET status`, `windows`, `plans`, `plans/:runId`, `summary`; `POST plans`, `start`, `tick`,
`pause`, `resume`, `observe`, `outcomes`, `incidents`, `incidents/resolve`, `defects`,
`defects/resolve`, `daily-log` — signed-out → **401 `auth/not-signed-in`** (all 17 paths);
signed-in non-owner → **403 `authz/route-not-wired`** (all 17 paths, even with a body
carrying the owner's `ownerId`/`actor`); owner reaches the handler. A non-owner request
created no plan and the qualification state row still did not exist afterwards.

## 3. What the independent suite verified

| # | Check | Result |
|---|---|---|
| 1 | 401 signed-out / 403 non-owner / owner reaches handler for every route; non-owner wrote nothing | **PASS** |
| 2 | Fresh runtime: `not_started`, `qualificationDays:0`, `statePresent:false`, 0 state rows, tick default OFF; six windows 30m/2h/8h/24h/7d/14d with durations 1.8M/7.2M/28.8M/86.4M/604.8M/1209.6M ms, 3/3/3/4/7/14 checkpoints, last checkpoint at the window end, unattended flag false/true as expected | **PASS** |
| 3 | Create validation: synthetic+disposable scope and real-data marker rejection; flags must equal the server-captured readiness effective flags; build/window required; start needs boolean `explicit:true`; blocked start leaves zero elapsed | **PASS** |
| 4 | Window-dependent readiness gate: with hardware enforcement OFF, `supervisedReady:true`, `unattendedAllowed:false`; explicit 8h start → **409 start-blocked `unattended_not_allowed`**, 30m start allowed | **PASS** |
| 5 | Request body cannot inject `status`, `startedAt`, `completedAt`, `durationMs`, `qualificationDays`, `ownerId`/`owner`, `readiness`, `policy`, `revision`, `at`, `wallMs`, `activeMs`; server clock/seed values win | **PASS** |
| 6 | 50 ticks at the same clock instant + all ten outcomes verified at t0 + 20 early observe attempts: wall/active 0, revision only changes for the 10 outcomes, not complete; 29m59s still running; 30m tick → `checkpoint_due`; observe cp3 → completed; wall=active=30m, accounting holds, `qualificationDays = 30m/DAY` (<1) | **PASS** |
| 7 | Pause/resume: paused interval is `pausedMs` (13m then 15m), not active, not a gap; observe while paused → **409 `run-paused`** no change; resume at 27m → active stays 12m; late checkpoints at +30m/+40m (lateBy 10m) do **not** complete while active <30m; +45m active 30m → completed (wall 45m, paused 15m, accounting holds) | **PASS** |
| 8 | Gap: exactly 5m (`dt == maxObservationGapMs`) stays active; 7m silence → `interrupted`, whole 7m `sleepGapMs`, sleep gap `source:'observation_gap'`, wall 12m/active 5m; pause → 409 invalid-state; resume at 15m adds 3m `interruptedMs`; late cp1; active reaches 30m only at wall 40m (sleep 7 + interrupted 3) → completed | **PASS** |
| 9 | Clock rollback: tick/observe with the clock before `lastObservationAt` → **409 `clock-rollback`**, revision/wall/lastObservation unchanged; forward time resumes correctly | **PASS** |
| 10 | Restart/reopen same DB+dataDir: row bytes identical, no auto-tick, status/summary identical, revision/wall 4m; next tick adds the 2m reopen silence under the gap; a 7m reopen silence → observation gap/interrupted (active 6m) | **PASS** |
| 11 | Tamper: editing the sealed snapshot to `completed` + `activeMs:30m` and re-sealing only the outer envelope → **503 `qualification_runtime/state_corrupt` `details.reason:'snapshot_integrity'`** for status/plans/summary/tick, row untouched; outer-only tamper → `state_integrity`; restoring original bytes recovers running 4m with `qualificationDays:0`/`completedRuns:0` | **PASS** |
| 12 | Material change: tick with a different `buildId` → `invalidated` (`build_id_changed`), terminal; persisting an egress policy via the real owner route flips live `SHALL_V7_EGRESS_ENFORCEMENT` false→true → next tick `invalidated` (`protection_flags_changed`); both runs add **0 qualification days** | **PASS** |
| 13 | **Real `Date.now` short observation**: start, wait ~60ms, tick → wall≥40ms & wall=active, well below 5m/30m, `qualificationDays:0`; real ~40ms pause is `pausedMs` and not active; no completion | **PASS** |
| 14 | **14d** via createApp-only cadence `{maxObservationGapMs: 2*DAY}`: all ten outcomes verified at day 0 → not complete; daily tick+observe for 13 days → running, 13/14 checkpoints, 13d wall/active; day 14 tick → checkpoint_due (not complete); observe cp14 → completed; `qualificationDays:14` (fixture only) | **PASS** |
| 15 | w327 cross-check: six durations match P0-12; a 5m record claiming `wallMs/durationMs/elapsedMs` + 1000 samples stays `incomplete` with wall/active 5m; 14d wall with a 2h sleep gap (active 14d−2h) is incomplete; a self-consistent fabricated record still passes (attestation-only limit) | **PASS** |
| 16 | **Finding F1** — unattended readiness is not re-enforced after start (see below) | **FAIL (open)** |
| 17 | **Findings F2/F3** — overlapping-run days double-count; pause after a gap reports interruption without persisting it | **FAIL (open)** |

## 4. Findings (OPEN — no source fix in this slice)

### SW-376-F1 — **High** — unattended readiness is enforced only at start, never re-evaluated mid-run

**Test:** `FINDING SW-376-F1: an 8h unattended run keeps accruing active time and completes after live unattendedAllowed becomes false (backup stale)`

**Observed (fixture clock):** a backup is seeded at `t0 − 7d + 30m`, so at start readiness is
`supervisedReady:true`, `unattendedAllowed:true`, backup check `Enabled`. The owner starts
an **8h** plan (unattended). Ticking every 5m (no gap): at `t0+30m` the fresh readiness read
is still `unattendedAllowed:true` (exact 7d boundary), but at **`t0+35m`** the backup check is
`Degraded` with `reasonCode:'backup_stale'` and fresh `unattendedAllowed:false`. The tick at
`t0+35m` still returned 200 and `activeMs` reached 35m. The loop continued to `t0+8h`
(96 ticks, `sleepGaps:0`); the 8h tick → `checkpoint_due`, observing `8h-cp-03` → **completed**
with `wallMs=activeMs=8h`, `qualificationDays = 8h/24h = 0.3333…`. At completion a fresh
readiness read is still `unattendedAllowed:false`; `summary.startReadiness.unattendedAllowed`
is the stale start value `true`.

**Impact:** the window's own stated condition (P0-12 `8h` condition string: "while all
mandatory protections are effective (executionReadiness.unattendedAllowed)") is not
enforced for the duration. Only equality of the six boolean flags is checked on tick
(`tickQualification({flags})`); backup freshness / verified-restore freshness / the other
readiness evidence that determines `unattendedAllowed` can go invalid mid-window and active
time keeps accruing. A 8h/24h/7d/14d "unattended" qualification could be recorded although
the mandatory protections were not effective for most of it. This is a **claim-validity**
gap; elapsed arithmetic itself stays honest (active only advanced by real tick increments).

**Evidence refs:** `apps/local-runtime/src/qualificationRuntime.js` `tick()` lines 555-564
(passes only `flags`/`buildId`); `app.js` `POST /api/v1/v7/qualification/tick` lines
7810-7834 (passes only `effectiveFlags`); `qualificationRunner.js`
`qualificationStartReadiness` lines 432-443 (the only place `unattendedAllowed` is
consulted); `advanceDraft` lines 604-660 (accrues active with no readiness argument).

**Remedy:** on every tick (and checkpoint/observe) re-evaluate readiness for a window with
`requiresUnattended`, or carry a server-side `unattendedAllowed`/evidence-validity check
into `tickQualification`. When it is false, stop accruing active time and mark the run
`interrupted`/`invalidated` (e.g. `readiness_invalid:backup_stale`) instead of continuing;
persist the reason. Add a regression test: ready at start, backup ages out → next tick must
not complete and must not add active time; after a fresh ready evidence, explicit resume.

### SW-376-F2 — **Low** — `qualificationDays` sums completed windows with no overlap de-duplication

**Test:** `FINDING SW-376-F2: two 30m plans started at the same instant both complete and qualificationDays double-counts the same 30m of wall time`

**Observed:** two 30m plans (`qr_w376_overlap_a`, `_b`) created and explicitly started at the
same `t0`, both ticked every 5m and observed at 10/20/30m → both `completed` at `t0+30m`.
`status.qualificationAccounting.completedRuns = 2`, `completedWindowMs = 60m`,
`qualificationDays = 60m/DAY = 0.041666…` while only 30m elapsed since the first start
(`clock.now − t0 == 30m`).

**Impact:** a displayed "Qualification days recorded" KPI can exceed real elapsed wall
time (here 2×) when an owner starts overlapping plans; there is no one-active-plan guard and
no interval union. This needs the owner to create several plans, so severity Low; it is a
reporting/claim ambiguity rather than elapsed-time fabrication.

**Remedy:** count only non-overlapping completed intervals (interval union), or enforce one
active plan / one plan per window and state the rule; or relabel the metric as the
cumulative sum of completed-window durations. Add a regression test for overlap.

### SW-376-F3 — **Low** — pause after >5m silence says "resume" but persists no interruption; resume is 409

**Test:** `FINDING SW-376-F3: pause after a silence gap reports interrupted but does not persist it; the suggested resume is invalid-state until a tick runs`

**Observed:** tick at `t0+4m`, then at `t0+12m` (>5m gap) `POST pause` → **409
`code:'interrupted'`** with error text advising "resume or resume from snapshot before
pausing". The failed request persisted nothing: the stored plan is still `running` with the
same revision. `POST resume` then → **409 `invalid-state`** (stored status is still running).
Only a subsequent `tick` persisted the gap (`status interrupted`, `sleepGapMs 8m`,
`activeMs 4m`), after which `resume` → 200 `checkpoint_due`.

**Impact:** after a sleep/silence gap the owner-visible error guidance is a dead end until
they discover they must tick first. No time is fabricated. Low usability/correctness.

**Remedy:** in `pauseQualification`, commit the detected observation gap before refusing (or
return the interrupted snapshot); at minimum change the message to say "tick first". Add a
regression test for pause-after-gap → resume works next.

## 5. Observations / limits (honest, not counted as findings)

- **0 real qualification days.** The 8h/14d completions above are fake-clock fixtures; the
  only real-clock test records ~60ms and `qualificationDays:0`. No full window was waited.
- **`completed` → `qualificationDays` is elapsed accounting, not a pass.** In the pause/resume
  test the 30m window completed with **zero outcomes recorded** (`outcomes.fullyVerified:false`)
  and `qualificationDays:0.020833…`. The UI labels it "Qualification days recorded"; it must
  not be read as "the qualification passed".
- **w327 `performanceEvidence` is attestation-only** (its own documented limit is
  confirmed): a record constructed in memory with `startedAt=endedAt−30m` and
  `activeMs=30m` returns `status:'pass'`; it has no trusted clock/signature/link to a P0-12
  snapshot. It does reject short wall/active, a sleep bucket without gap, sample-count
  claims, and caller `wallMs`/`durationMs`/`elapsedMs` fields; the six durations match
  P0-12. It is a pure check over caller facts, not elapsed-time proof.
- **Boundary:** exactly `maxObservationGapMs` (5m) counts as active; `> 5m` is a gap.
  Verified at 5m and 7m. The gap is `sleepGapMs`, not active.
- **Policy seam:** only the 14d test uses createApp `v7QualificationPolicy`
  (`maxObservationGapMs:2*DAY`); HTTP JSON cannot change policy (verified). The 14d
  `durationMs` is unchanged at 14d.
- **Auto-tick** default OFF was re-read from `status.tickEnabled:false`; the timer behaviour
  itself is covered by the implementer's 9 tests (included in the 39-test regression below),
  not re-written here.
- **Build identity is owner-attested** (tick `buildId` or createApp env); no automatic
  bundle/git identity capture — inherited design limit.
- **Frozen-clock host sleep is undetectable** — inherited design limit; unkeyed SHA-256
  tamper-evidence (not a MAC); single-process SQLite only; no multi-process race tested.
- **Not tested:** real model/provider/network/browser-heavy load; real full 30m/2h/8h/24h/7d/14d
  wait; multi-tenant isolation (single instance owner only, by design); no UI repaint in this file
  (UI tests ran in the full suite).
- Findings are open and were **not** fixed (`sourceEditsByValidation:0`).

## 6. Commands and results (this worktree, 2026-12-23, Node v24.15.0)

```bash
node --test apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js
# 17 tests · 17 pass · 0 fail · 0 cancelled · 0 skipped  (about 9 s; varies with host load)

node --test apps/local-runtime/test/v7-p012-qualification-runtime.test.js \
               packages/shall-product/test/qualificationRunner.test.js
# 39 tests · 39 pass · 0 fail  (9 implementer runtime + 30 pure runner tests)

TMPDIR=$(mktemp -d /tmp/shall-w376-suite.XXXXXX) npm test
# 26 workspace blocks · tests 3750 · pass 3691 · fail 0 · cancelled 0 · skipped 59 · exit 0
# (the new 17 independent tests were included in the local-runtime block)
# side effect: reports/evidence/v64-app-bundle-updater-2026-12-22.json was rewritten by the
# suite and restored with `git checkout --` (known pre-existing behaviour, not in this commit)

npm run secret-scan
# secret scan passed: 1648 tracked text files, 0 findings (current tree only)
# (final count updated in the evidence JSON after all three files existed)
```

No source edits: `git diff` is empty; the commit contains only the three new files above.
