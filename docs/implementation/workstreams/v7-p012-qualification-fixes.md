# V7.1 P0-12 — SW-376 qualification defect fixes (F1 High, F2 Low, F3 Low)

**Status:** FIXTURE_TESTED — **F1/F2/F3 fixed in the qualification core + runtime wiring**; new fix tests and the flipped SW-376 defect assertions pass; full workspace suite/secret scan below.
**Task:** SW-381 / P0-12 (fixes SW-376 findings) · **Timeline tree:** `tree-5b69afa374319480`
**Branch:** `swarm/v7-p012-qualification-defect-fixes` · **Base:** `6f5ae0a` (merge of w376 independent validation, 17 tests)
**Worktree:** `.worktrees/worker-381-qual-fixes`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** SHA reported in the worker completion message.

> **Evidence label:** FIXTURE_TESTED. All qualification elapsed time below is
> fixture arithmetic on the injected `v7Now` clock; **0 real qualification days
> exist**. No real 30m/8h/14d window was waited, no model/provider/network/load
> was used.

## 1. Scope / files

Source (only these three):

| File | Change |
|---|---|
| `packages/shall-product/src/qualificationRunner.js` | NEW pure `qualificationReadinessGate`; `tickQualification` / `observeQualificationCheckpoint` / `resumeQualification` accept a fresh `readiness` snapshot and re-evaluate it; F1 interruption state; `qualifiedIntervals` telemetry; F3 pause commits the gap snapshot; summary `readinessInvalidations`. |
| `apps/local-runtime/src/qualificationRuntime.js` | F2 union accounting (`qualificationAccounting`); `tick` / `tickActive` / `observe` / `resume` always pass readiness; plan view exposes `interruptionReason`. |
| `apps/local-runtime/src/app.js` | Qualification wiring ONLY (~7730 qualification helpers, qualification routes, schedule-tick auto-tick call): re-evaluates Execution Readiness on every time-advancing qualification mutation (tick, observe, resume, pause, outcome/incident/defect/daily-log) and inline-wires the new `createQualificationBackgroundReadinessProbe` for the opt-in auto-tick. **No line increase**: all wiring is inline and the readiness helper was compacted, because the P0-01/P0-02 extraction tests enforce `app.js < 16,277` lines (src/app.js stays at the base 16,274 lines). |

Tests:

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p012-qualification-fixes.test.js` | **NEW** — 5 fix regression tests (pure gate boundary/reasons; tick/observe/resume gating; qualified-interval telemetry; F2 runtime union incl. paused window; F3 runtime pause-after-gap + resume). |
| `apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js` | The three SW-376 finding tests flipped to assert the fixed behaviour (F1 8h backup expiry at 30m/35m + resume only after fresh readiness; F2 union 30m; F3 pause-after-gap consistent snapshot + resume). 14d fixture renews synthetic backup + keeps the fake-clock owner session valid (see §5). |
| `apps/local-runtime/test/v7-p012-qualification-runtime.test.js` | Fixture-only: fake-clock owner session TTL extended; 14d fixture renews synthetic backup evidence daily so live readiness stays valid. No behaviour assertion changed. |

Docs: this file. No migration, dependency/lockfile, UI, scheduler, route
inventory or fixture data was changed. No other `app.js` region was touched.

## 2. SW-376-F1 (High) — continuing readiness now re-evaluated every observation

**Problem (w376):** readiness was checked only at start; only equality of the
six boolean protection flags was checked on tick. An 8h unattended run kept
accruing active time and completed after `unattendedAllowed` became false
(backup stale) at +35m.

**Fix:**

- `qualificationReadinessGate(state, readiness, at)` is the continuing
  counterpart of `qualificationStartReadiness`. It fails closed unless the
  supplied (fresh) snapshot has a valid `evaluatedAt` that is not future-dated
  and no older than `policy.maxReadinessAgeMs`, and:
  - for a window with `requiresUnattended` (`8h`, `24h`, `7d`, `14d`):
    `unattendedAllowed === true`; the first blocking check's own `reasonCode`
    (e.g. `backup_stale`) becomes the persisted reason
    `readiness_invalid:backup_stale` with `blockerId` / `blockerStatus`;
  - for every window: `supervisedReady === true` (a blocked supervised check's
    reasonCode is persisted, e.g. `identity_unauthenticated`).
  - `evidenceValidUntilMs == at` is the last valid instant (the readiness
    evaluator treats an observation exactly at its age limit as Enabled); the
    gate rejects `validUntil < at`, so a fresh evaluation on the backup-age
    boundary (t0+30m) continues and the next one (t0+35m) is stale.
  - A missing/unparseable snapshot, or an evaluation that throws in the app,
    is passed as `null` and fails closed as `readiness_invalid:readiness_unavailable`.
- `tickQualification`, `observeQualificationCheckpoint`,
  `resumeQualification`, `pauseQualification` and every other time-advancing
  mutation (`recordQualificationOutcome`, `recordQualificationIncident`,
  `resolveQualificationIncident`, `recordQualificationDefect`,
  `resolveQualificationDefect`, `recordQualificationDailyLog`) take an optional
  `readiness` argument. A shared `stopOnReadinessFailure` helper advances the
  draft so the elapsed interval becomes interrupted time and returns the
  committed interrupted snapshot WITHOUT applying the requested mutation.
  Pure callers that pass `undefined` keep the old pure API (no gate); the
  runtime **always** supplies a snapshot (or `null`), so every HTTP
  tick/observe/resume/pause/outcome/incident/defect/daily-log route and the
  opt-in auto-tick are gated. Readiness is re-read from `v7Readiness.check` on
  the same injected clock at each observation via
  `v7QualificationReadinessSnapshotOrNull(c)`.
- When the gate fails while a window is `running`/`checkpoint_due`, the whole
  interval since `lastObservationAt` is **interrupted time, not active time**
  (`interruptedMs += dt`), the window becomes `interrupted`, `statusReason` /
  `interruptionReason` are persisted, a `readinessInvalidations` record and a
  `readiness_invalid` event are appended, and `recomputeActiveStatus` can never
  complete it. Repeated ticks while already interrupted add only interrupted
  time and do not duplicate the record. The same gate stops completion on an
  `observe` (the checkpoint is NOT recorded and the interrupted snapshot is
  returned/committed) and refuses `resume` with `409 resume-blocked` carrying
  `details.blockers[0] = { code, blockerId, blockerStatus, message }`.
- `resumeQualification` requires a fresh valid readiness snapshot: after the
  backup fixture is renewed the explicit resume succeeds; before that it is
  refused 409 `resume-blocked` and the stored state is unchanged.
- Auto-tick (`SHALL_V7_QUALIFICATION_TICK=1`, default OFF) passes the same
  re-evaluated readiness. Because the schedule tick has no HTTP request, when
  auth is configured it mints a 60s server-side bootstrap-owner session only
  for the readiness evaluation and revokes it immediately (never exposed).
- Read views (`status`, `plans`, `summary`) are still read-only; they expose
  the persisted `statusReason` / `interruptionReason` and
  `summary.readinessInvalidations` instead of mutating on GET.

**Regression evidence (fixture clock):**
`SW-376-F1 fixed: an 8h unattended run re-evaluates readiness every tick; backup expiry at 30m/35m interrupts, active stops, never completes; resume only after fresh readiness is restored`
— backup seeded at `t0 − 7d + 30m`; ticks every 5m:
- t0..+30m: `running`, `activeMs = m`, backup check Enabled, `unattendedAllowed: true` at +30m (exact boundary);
- +35m: live backup Degraded `backup_stale`, `unattendedAllowed: false`; tick → `interrupted`,
  `statusReason/interruptionReason = readiness_invalid:backup_stale`,
  `activeMs` stays **30m** (not 35m), `interruptedMs = 5m`, `wallMs = 35m`,
  accounting holds, `complete: false`, `readinessInvalidations.count = 1`
  (`reasonCode backup_stale`, `blockerId backup`, `blockerStatus Degraded`);
  latest `tick` event has `detail.readiness.ok=false`;
- +35m..+8h: ticks stay interrupted, `activeMs` stays 30m, `interruptedMs = 7h30m`,
  `wallMs = 8h`; observing cp1/cp2/cp3 while invalid returns 200 with the
  interrupted snapshot and does NOT record the checkpoint; never completes,
  `qualificationDays = 0`, `completedRuns = 0`;
- resume while invalid → **409 `resume-blocked`** with blocker `backup_stale`;
- after inserting a fresh completed backup at the current clock, fresh
  readiness is `unattendedAllowed: true`; explicit resume → 200
  `checkpoint_due`, `activeMs` still 30m; a tick at +8h05m adds 5m of active
  time (35m total) and still does not complete.

Additional pure-runner fix tests cover the exact boundary, stale/future/missing
snapshot, supervised-window gating, `null` readiness (`readiness_unavailable`),
a 30m supervised window interrupted when `supervisedReady` goes false, and the
same gate on the other time-advancing mutations (an outcome recorded while
readiness is invalid is NOT accepted and the run interrupts; pause with invalid
readiness interrupts instead of pausing).

**Limits:** the gate consumes the snapshot supplied by the runtime on each
observation; it is not a background monitor (a window stops at the next
tick/observe/resume, and the invalidating interval is counted as interrupted,
never active). Identity readiness is bound to the owner session: in production
manual ticks require a live owner session (auto-tick mints a short-lived
server-side context per evaluation). Pure callers that omit `readiness` keep
the old pure behaviour by design.

## 3. SW-376-F2 (Low) — qualificationDays is now an interval UNION

**Problem (w376):** `qualificationAccounting` summed `window.durationMs` of
every completed plan; two concurrent 30m plans counted 60m of "qualification
days" for 30m of wall time.

**Fix:**

- The runner records `qualifiedIntervals: [{startedAtMs, endedAtMs, startedAt, endedAt}]`
  whenever active time is credited (`activeMs += dt`), merging adjacent active
  spans and never including paused, sleep-gap, interrupted or invalid-readiness
  time. `activeMs === sum(qualifiedIntervals)`. (Audit telemetry, tamper-sealed
  with the snapshot.)
- `qualificationAccounting` returns `method: 'qualified_interval_union'` and
  counts the **union** of the completed runs' qualified active intervals
  (`completedWindowMs`, `qualificationDays`). Each completed run is capped at
  its required window duration. Rows written before this change (no
  `qualifiedIntervals`) fall back to crediting their duration once from
  `startedAtMs`.
- New accounting fields make the relabel explicit: `completedDurationMs`
  (raw sum of completed window durations), `overlapDedupedMs`,
  `completedRunIds`, `completedRuns`. `note` states the union rule.
- Per-plan `plan.qualificationDays` is unchanged (durationMs/DAY for a
  completed plan).

**Regression evidence (fixture clock):**
- flipped w376 test: two 30m plans started at the same instant both complete;
  `completedRuns = 2`, `completedDurationMs = 60m`, `completedWindowMs = 30m`,
  `overlapDedupedMs = 30m`, `qualificationDays = 30m/DAY` (equals elapsed wall time).
- new runtime test: A starts t0, B starts t0+10m; both complete →
  union of `[t0,t0+30m]` and `[t0+10m,t0+40m]` = **40m** (not 60m),
  `overlapDedupedMs = 20m`; a third plan with a 15m pause completes at wall 45m
  and credits only its **30m** of active time → total `completedWindowMs = 70m`,
  `completedDurationMs = 90m`. The existing paused-window 30m assertion still holds.
- new pure test: `qualifiedIntervals` merge adjacent ticks, exclude paused
  (15m) and observation-gap (10m) time, and sum exactly to `activeMs`.

## 4. SW-376-F3 (Low) — pause after silence commits the gap before returning

**Problem (w376):** `pauseQualification` advanced to detect a >5m gap but
threw `409 interrupted`, discarding the detected gap; stored status stayed
`running`, so the "resume" suggested by the message returned `409 invalid-state`
until a tick happened.

**Fix:** `pauseQualification` still advances with `detectGap: true`; when that
produces `interrupted` it now **returns the committed interrupted snapshot**
(sleep gap + interruption persisted through the caller's normal save) instead of
throwing the dead-end error. The HTTP pause route returns 200 with the
interrupted plan view; resume is immediately valid (fresh readiness checked).

**Regression evidence (fixture clock, HTTP and runtime):**
- tick at +4m, pause at +12m (>5m gap) → 200, `status: interrupted`,
  `statusReason: observation_gap`, `sleepGapMs = 8m`, `activeMs = 4m`,
  `sleepGaps.count = 1` (`source observation_gap`), accounting holds, revision
  increased; a persisted reread shows the same gap; resume → 200
  `checkpoint_due` (no 409 `invalid-state`).
- the refused-resume path (paused run with invalid readiness) still changes nothing.

## 5. Test-fixture adaptations required by live readiness (no assertion weakening)

Two fake-clock fixtures had to model the fact that readiness is now re-read
after the clock advances:

- **Owner session TTL:** auth sessions are minted with the real auth clock while
  readiness uses the injected `v7Now` clock; after fake time passes real now +
  30m the readiness *identity* check saw an idle-expired session although the
  auth gate still accepted the cookie. The loopback fixture now extends the
  owner session TTLs (365d) so identity readiness stays valid for the simulated
  window, as a live owner session would.
- **Backup evidence renewal in the 14d tests:** a real 14-day qualification
  needs current backup evidence (7d limit). The implementer and independent 14d
  fixtures now renew the synthetic backup/restore stamp at each simulated day
  (and before day 14); the 14d window, checkpoints and outcome assertions are
  unchanged. Without this, live readiness correctly interrupts at day 8.

No assertion was weakened; the three w376 finding tests were flipped to assert
the fixed behaviour and renamed `SW-376-F1 fixed` / `SW-376-F3 fixed` (F2 kept
its heading but now asserts union semantics).

## 6. app.js line budget (extraction-test guard)

The P0-02 extraction tests read `apps/local-runtime/src/app.js` and assert
`appLines < 16277` (mission) and `<= 16305` (goal-worker). The qualification
wiring therefore does not grow the file: `src/app.js` is **16,274 lines**, the
same as base `6f5ae0a` (15 insertions / 15 deletions, all inside the
qualification wiring). The readiness background probe lives in
`qualificationRuntime.js` (`createQualificationBackgroundReadinessProbe`), and
the compact app helpers are:
`v7QualificationReadinessSnapshotOrNull(c)` and
`v7QualificationBackgroundReadiness` (one line each).

```bash
node --test test/v7-p002-goal-worker-extraction.test.js test/v7-p002-mission-extraction.test.js
# 19 tests · 19 pass · 0 fail
```

## 7. Commands and results (this worktree, 2026-12-23)

```bash
node --test apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js \
            apps/local-runtime/test/v7-p012-qualification-runtime.test.js \
            apps/local-runtime/test/v7-p012-qualification-fixes.test.js \
            apps/local-runtime/test/v7-p012-qualification-ui.test.js \
            packages/shall-product/test/qualificationRunner.test.js
# 66 tests · 66 pass · 0 fail · 0 skipped (17 independent + 9 runtime + 5 fixes + 5 UI + 30 pure)
# (the independent file alone: 17/17 pass)
```

```bash
TMPDIR=$(mktemp -d /tmp/shall-w381-suite.XXXXXX) npm test
# 26 workspace blocks · tests 3780 · pass 3721 · fail 0 · cancelled 0 · skipped 59 · exit 0
# (includes the new 5 fix tests and the 17 independent tests)

npm run secret-scan
# secret scan passed: 1660 tracked text files, 0 findings (current tree only)
```

Full-suite honesty note: the default parallel runner is load-sensitive on this
host. Three earlier `npm test` attempts each hit one/two **unrelated,
pre-existing** flaky files — `v64-owner-migration.test.js` (`fetch` ECONNRESET
against its loopback IdP) and once `v63-runtime-profile.test.js` (duplicate
start port timing). Both files pass standalone (`14/14`, `3/3`) and the full
local-runtime workspace passes **serially**: `node --test --test-concurrency=1
test/*.test.js` → tests 1758 · pass 1701 · fail 0 · skipped 57 · exit 0
(~17 min). The final default `npm test` run above was clean (`exit 0`).
Side effect of the suite (pre-existing): it rewrote
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored with
`git checkout --` so it is not in this commit.

## 8. Limits (honest)

- All elapsed/completion evidence is fixture arithmetic on the injected clock.
  **0 real qualification days.**
- The readiness gate is evaluated at each observation (tick/observe/resume,
  incl. auto-tick); it is not a continuous background monitor. The unobserved
  interval that invalidated readiness is counted as interrupted, never active.
- Every runtime-exposed, time-advancing qualification mutation re-evaluates
  readiness (tick/observe/resume/pause/outcome/incident/defect/daily-log) and
  fails closed. Read-only views (status/plans/summary) do not mutate; they
  expose the persisted interruption reason and `readinessInvalidations`.
  Direct pure-runner callers that omit `readiness` keep the old pure behaviour.
- Legacy completed snapshots without `qualifiedIntervals` fall back to
  credit-once-from-start; only snapshots written by this version carry exact
  qualified intervals.
- Unkeyed SHA-256 tamper-evidence (not a MAC), single-process SQLite, frozen
  host clock limits are inherited unchanged from the qualification runtime.
