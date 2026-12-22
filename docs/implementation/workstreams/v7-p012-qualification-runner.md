# V7.1 P0-12 — Real wall-time qualification runner / log core (pure)

**Status:** BUILT · FIXTURE_TESTED (pure core only; **NOT MERGED · NOT WIRED**) — new focused tests **30/30**; package suite **742/742**; root `npm test` **2606 tests / 2562 pass / 0 fail / 44 skipped** (26 workspace blocks, exit 0).
**Branch:** `swarm/v7-p012-qualification` · **Base:** `02f0b5c` · **Task:** `v71-p0-12` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-275-qualification` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` row **P0-12** (and P0-07 readiness surface); **E2** `v7-overnight-exercise.md` + `v7-e2-local-summary.md` (the ten cases); **E3** `v7-stress-rerun.md` + `v7-perf-targets.md` + `v7-e3-fixes.md` (synthetic scale/perf evidence is explicitly not wall-time qualification); w273 `v7-p007-readiness.md` (readiness snapshot shape consumed by guided start).

> **Evidence label:** BUILT · FIXTURE_TESTED · **NOT MERGED · NOT WIRED**. All tests inject a fixture clock. **Zero real qualification days are claimed**; no 30m/2h/8h/24h/7d/14d window has been run by this slice, and this module cannot by itself produce such evidence.

## 1. Scope (only three NEW files)

| File | Change |
|---|---|
| `packages/shall-product/src/qualificationRunner.js` | **NEW** — pure deterministic runner/log core: six wall-time windows + fixed required checkpoints, ten-case outcome accounting, state machine, injected-clock transitions, sleep/pause accounting, SHA-256 sealed snapshots, tamper/rollback rejection, morning summary. Imports only `node:crypto` (SHA-256). No fs/network/timers/randomness/wall clock. |
| `packages/shall-product/test/qualificationRunner.test.js` | **NEW** — 30 deterministic tests (§7). |
| `docs/implementation/workstreams/v7-p012-qualification-runner.md` | **NEW** — this handoff. |

No edits to `app.js`, `v3-client.js`/`v3-style.css`, package `index.js` exports, migrations, dependencies/lockfile, other tests or evidence files. No route, UI, scheduler, persistence or host bridge was added. The full root suite rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this commit.

## 2. Windows, checkpoints and matching test conditions

`QUALIFICATION_WINDOWS` — immutable, fixed order; `durationMs` is real wall time required:

| id | name | duration | required checkpoints (offset from start) | requiresUnattended |
|---|---|---|---:|---|
| `30m` | functional | 30 min | 10m, 20m, 30m (3) | no (supervised allowed) |
| `2h` | concurrent | 2 h | 30m, 1h, 2h (3) | no (supervised allowed) |
| `8h` | unattended | 8 h | 1h, 4h, 8h (3) | **yes** |
| `24h` | endurance | 24 h | 1h, 8h, 16h, 24h (4) | **yes** |
| `7d` | recurring | 7 d | Day 1 … Day 7 (7) | **yes** |
| `14d` | final | 14 d | Day 1 … Day 14 (14) | **yes** |

Each window carries a `condition` string describing the matching test condition (e.g. 2h concurrent = at least two concurrent worker lanes across separate projects, fair queue, no cross-project leakage; 8h unattended = owner away while `executionReadiness.unattendedAllowed` is true; 14d final = frozen build, daily checkpoint, all ten cases accounted, any material build change invalidates). Checkpoint ids are deterministic (`30m-cp-01`, …, `14d-cp-14`) and unique; `atMs === durationMs` for the last checkpoint. `resolveQualificationWindow('functional')` etc. resolves by id or name.

`QUALIFICATION_CASES` — the ten fixed E2 case ids: `feature`, `tests`, `concurrent_edit`, `private_summary`, `quota_fallback`, `stalled_worker`, `original_scene`, `publish_gate`, `connection_loss`, `morning_report`.

## 3. State machine and honest elapsed accounting

Statuses: `not_started` → `running` ⇄ `checkpoint_due` → `paused` → `running`; active states → `interrupted` → `running`/`checkpoint_due`; `running`/`checkpoint_due` → `completed`; non-terminal → `invalidated` (material build change / explicit) or `failed`. `completed`, `invalidated`, `failed` are terminal for ticks (only outcome recording is still allowed after `completed`, so final accounting can be finished).

Hard invariants (asserted by the tests):

- **Time comes only from the injected clock**: `wallMs = at − startedAt`; `activeMs` accumulates only while `running`/`checkpoint_due` with no open pause/sleep. Elapsed is never derived from the number of checkpoints, outcomes, incidents, ticks or samples; no helper can accelerate a window. 30m needs 30 real wall ms AND 30 real active ms; 14d needs 14 real days AND 14 days observed active time.
- **Exclusive time buckets**: `activeMs + pausedMs + sleepGapMs + interruptedMs === wallMs` at every state (verified in tests; summary exposes `elapsed.accountingHolds`).
- **Completion** requires `wallMs >= durationMs` AND `activeMs >= durationMs` AND **all** required checkpoints `observed`. Outcomes/incidents/defects never complete a window; recording all ten cases `verified` at day 13 leaves a 14d run pending.
- **Checkpoints**: fixed at start; `pending` → `due` at `dueAt` → `missed` after `dueAt + policy.checkpointGraceMs`; `observeQualificationCheckpoint` is rejected before `dueAt` (`checkpoint-not-due`), for unknown/duplicate observations, and while paused. Late observation is recorded (`late:true`, `lateByMs`) and still satisfies the checkpoint. Completing the final checkpoint at exactly `durationMs` completes the run only when wall and active time have both elapsed.
- **Host sleep / observation gap**: a tick gap larger than `policy.maxObservationGapMs` while actively running records a `sleepGaps[]` entry (`source:'observation_gap'`), adds the whole gap to `sleepGapMs` (never active), marks the run `interrupted`, and makes every checkpoint whose dueAt passed `due`/`missed`. It does **not** auto-resume: `resumeQualification` (manual intervention recorded) is required; time while interrupted waiting for resume accrues to `interruptedMs` (also not active). Explicit `reportHostSleep`/`reportHostWake` record `source:'host_sleep'` gaps the same way; wake marks due checkpoints and returns to `checkpoint_due`/`running`. Sleep during a manual pause keeps the paused bucket (no double count). A paused run never becomes a sleep gap.
- **Manual pause/resume**: `pauseQualification` → `paused`, records `manual_pause` intervention; `resumeQualification` records `manual_resume` (with `fromStatus`, `closedSleepGapId`), and qualification only continues on real active time after resume. Manual notes also go to `interventions[]` (`recordQualificationIntervention`).
- **Build change**: any `tickQualification` with a different `buildId` or different effective `flags` is material by default → `invalidated` (`reasons:'build_id_changed'`/`'protection_flags_changed'`, `invalidation` block, `buildChanges[]` entry) and terminal. A caller-confirmed non-material change (`materialChange:false`) is recorded and the run continues with the new values. `invalidateQualification` allows explicit invalidation; `failQualification(reason)` records a terminal failure.
- **Tamper / clock rollback**: every snapshot carries `integrity:{algorithm:'sha256',digest}` over canonical JSON of everything except the seal. Every mutator verifies the seal first and throws `QualificationError('snapshot-tampered')`; `restoreQualificationSnapshot` does the same and throws `clock-rollback` if `at` is before `lastObservationAtMs`/`startedAtMs`; `tickQualification`/other events also reject a backward clock (`clock-rollback`). Mutating elapsed/checkpoint fields or the digest is rejected. Same timestamp is allowed. `buildQualificationMorningSummary` also verifies the seal.
- **Restart from snapshot**: `restoreQualificationSnapshot(snapshot,{at})` is byte-identical (no checkpoint appended/duplicated; schedule fixed at start). The caller then `tickQualification({at})`: silence becomes an observation gap, missed/due checkpoints become due, nothing is silently satisfied; `resumeQualification` and late observations follow. Test asserts unchanged checkpoint ids/count and strictly increasing event seq.
- **Sealing / determinism**: states are deeply frozen; identical inputs produce byte-identical JSON; transitions never mutate the previous snapshot; events are append-only with strictly increasing `seq`. `verifyQualificationSnapshot(snapshot)` is exported.

## 4. Guided start readiness (preconditions + remedies)

`qualificationStartReadiness(plan, at)` returns `{ schema:'shall.qualificationRunner.startReadiness.v1', ready, requiresExplicitStart:true, blockers[], preconditions[] }` with these preconditions: `owner_configured`, `window_selected`, `scope_configured`, `build_recorded`, `flags_recorded`, `protections_ready`, `explicit_start_required`.

- **Owner configured window/scope**: non-empty `owner`; a valid window id at plan time; non-empty `scope` (text or non-empty record such as `{workspaceId, projects}`); non-empty `buildId`; non-empty effective `flags` record.
- **Protections readiness**: the supplied Execution Readiness snapshot (w273 shape subset) must have `supervisedReady === true`; for `requiresUnattended` windows (8h/24h/7d/14d) also `unattendedAllowed === true`; `evaluatedAtMs` must exist and not be in the future; evidence must be fresh — `evidenceValidUntilMs > at`, or, if no valid-until, `at − evaluatedAtMs <= policy.maxReadinessAgeMs`. Blockers carry codes + remedy text: `owner_not_configured`, `scope_not_configured`, `build_not_recorded`, `flags_not_recorded`, `readiness_missing`, `supervision_not_ready`, `unattended_not_allowed`, `readiness_time_missing`, `readiness_from_future`, `readiness_stale`, `already_started`.
- **Explicit start**: `startQualification(plan, { at, explicit:true, actor?, note? })`. Without `explicit:true`, or with any failed precondition, it throws `QualificationError` with `code:'start-blocked'` and `details.blockers`; a blocked start never mutates the plan. A blocked/stale guidance result should be surfaced to the owner for remedy before retry.

## 5. Recorded data and morning summary

State schema `shall.qualificationRunner.run.v1` (version 1) records: `runId`, `status/statusReason`, resolved `window` (condition, duration, checkpoint schedule), `policy`, `owner`, `scope`, `buildId`, `flags`, start `readiness` snapshot, `startedAt/startedAtMs`, `lastObservationAt/lastObservationAtMs`, `completedAt/endedAt`, `durationMs`, `wallMs/activeMs/pausedMs/sleepGapMs/interruptedMs`, `pausedSinceMs/sleepSinceMs/interruptionReason`, `checkpoints[]`, `sleepGaps[]`, `interventions[]`, `buildChanges[]`, `outcomes[]` (+`outcomeHistory[]`), `incidents[]`, `defects[]`, `dailyLog[]`, `events[]` (append-only, seq), `invalidation`, `failure`, `completion`, `revision`, `integrity`.

`recordQualificationDailyLog(state, {at, note, operator?})` requires strictly increasing entry times; each entry snapshots status at log time, wall/active/paused/sleep/interrupted ms, checkpoint counts (observed/late/due/missed/pending), outcome counts, sleep-gap count, intervention count, open incidents/defects, buildId. `buildQualificationMorningSummary(state)` (schema `shall.qualificationRunner.morningSummary.v1`) returns: window/owner/scope/build/flags, status, `complete` (**true only when `status==='completed'`**), `pending`, `pendingReason`, `completionBlockers[]` (`wall_time_remaining`, `active_time_remaining`, `checkpoints_outstanding`, `paused`, `interrupted`, `not_started`, `invalidated`, `failed`), elapsed buckets/remaining/percent (percent is informational only), checkpoint accounting + item list, `sleepGaps` (count/totalMs/items), interventions counts, ten-case outcome accounting, incidents/defects open-vs-resolved by severity, buildChanges, invalidation/failure, daily-log count/last, start readiness extraction, event count, revision.

**Outcome accounting — safeguards-held is NOT task success:** `QUALIFICATION_OUTCOMES = pending | verified | failed | blocked | safeguards_held`. Summary `outcomes` has `total:10`, `verified`, `failed`, `blocked`, `safeguardsHeld`, `pending`, `unfinished = total − verified` (safeguards-held remains unfinished), `unfinishedCaseIds`, `safeguardsHeldCaseIds`, `accounted` (always 10), `fullyVerified` (true only when all ten verified). A held approval gate is recorded as `safeguards_held`, counted separately, and never inflates `verified` or `fullyVerified`. `incidents` and `defects` have `record…`/`resolve…` helpers and are accounting only (they neither pause nor complete the window).

## 6. Public API (all pure, frozen outputs, injected `at`)

```js
// constants/types
QUALIFICATION_SCHEMA, QUALIFICATION_SUMMARY_SCHEMA, QUALIFICATION_START_READINESS_SCHEMA, QUALIFICATION_VERSION
QUALIFICATION_STATUSES, QUALIFICATION_TERMINAL_STATUSES, QUALIFICATION_ACTIVE_STATUSES, QUALIFICATION_OPEN_STATUSES
QUALIFICATION_OUTCOMES, QUALIFICATION_INCIDENT_SEVERITIES, QUALIFICATION_DEFECT_SEVERITIES, QUALIFICATION_CHECKPOINT_STATUSES
QUALIFICATION_CASES, QUALIFICATION_CASE_IDS, QUALIFICATION_WINDOWS, QUALIFICATION_WINDOW_IDS, QUALIFICATION_POLICY_DEFAULTS
class QualificationError { code, details }
qualificationTimeMs(value)        // epoch ms | Date | zone-qualified ISO → ms; else null
qualificationIso(ms)
resolveQualificationWindow(idOrName)

createQualificationRun({ windowId|window, owner, scope, buildId, flags, readiness, policy?, runId? })
qualificationStartReadiness(state, at)
startQualification(state, { at, explicit, actor?, note? })

tickQualification(state, { at, buildId?, flags?, materialChange?, note? })   // heartbeat / time advance / gap + build checks
reportHostSleep(state, { at, note? }); reportHostWake(state, { at, note? })
pauseQualification(state, { at, actor?, reason?, note? }); resumeQualification(state, { at, actor?, note? })
observeQualificationCheckpoint(state, { at, checkpointId, note?, evidence?, actor? })
recordQualificationIntervention(state, { at, actor?, note, kind? })
recordQualificationOutcome(state, { at, caseId, outcome, evidence?, note? })
recordQualificationIncident(state, { at, type, severity?, detail?, caseId?, id? })
resolveQualificationIncident(state, { at, id, resolution? })
recordQualificationDefect(state, { at, title, severity?, caseId?, detail?, id? })
resolveQualificationDefect(state, { at, id, resolution? })
recordQualificationDailyLog(state, { at, note, operator? })
failQualification(state, { at, reason, actor?, note? }); invalidateQualification(state, { at, reason?, note? })
qualificationCompletionBlockers(state)
buildQualificationMorningSummary(state)
verifyQualificationSnapshot(snapshot)
restoreQualificationSnapshot(snapshot, { at })
```

Policy defaults (`QUALIFICATION_POLICY_DEFAULTS`, override via `createQualificationRun({policy})`): `maxObservationGapMs = 5 min` (tick silently longer than this while running = observation gap), `checkpointGraceMs = 15 min` (due → missed after this), `maxReadinessAgeMs = 5 min` (fallback when no evidenceValidUntil). Numeric policy fields must be finite non-negative or creation throws `invalid-policy`.

Minimal honest flow:

```js
import { createQualificationRun, qualificationStartReadiness, startQualification, tickQualification,
  observeQualificationCheckpoint, buildQualificationMorningSummary, restoreQualificationSnapshot } from './qualificationRunner.js';

let run = createQualificationRun({ windowId:'8h', owner, scope:{workspaceId, projects:[…]}, buildId, flags, readiness });
// show guidance.blockers to the owner; only an explicit owner start passes explicit:true
run = startQualification(run, { at: t0, explicit: true, actor: owner });
// caller persists the sealed snapshot; caller's real ticker calls tickQualification at <= maxObservationGapMs cadence
run = tickQualification(run, { at: now });                 // gap detection, checkpoint due, build change
run = observeQualificationCheckpoint(run, { at: now, checkpointId, note, evidence }); // only at/after dueAt
run = buildQualificationMorningSummary(run);               // complete only after 8 real hours + active time + all 3 checkpoints
```

## 7. Tests (30, `node --test packages/shall-product/test/qualificationRunner.test.js`)

| Area | Proves |
|---|---|
| windows/cases | exactly six ids/names/durations/checkpoint counts/conditions; 7d=7, 14d=14 checkpoints; final checkpoint at duration; ten unique cases |
| plan/readiness | not_started sealed plan; preconditions list; owner/scope/build/flags blockers; missing/not-ready/future/stale readiness; supervised 30m vs unattended 8h/14d; explicit start required and blocked start leaves plan untouched; already_started |
| schedule | checkpoints unique, scheduled at start, pending at start; zero elapsed at start |
| each of six windows | not due before dueAt; due at dueAt; cannot complete at duration−1; each checkpoint observed; `completed` only at the end with wall=active=duration; 14d day-13 cannot complete even with all ten outcomes verified |
| checkpoint discipline | not-due/unknown/double observations rejected |
| observation gap (tick silence) | 20m gap recorded as sleepGap (not active), status interrupted, checkpoints due; resume + late observations; still needs 30 real active minutes; completion at 50m wall with 20m sleep gap; summary lateObserved/accounting |
| explicit host sleep/wake | 60m host_sleep gap counted; checkpoints due/missed; wake resumes state; sleep never accelerates; completes only at 90m wall / 30m active |
| manual pause/resume | pause excluded from active; paused tick stays paused; duplicate pause/observation-while-paused rejected; resume records intervention; completion at 60m wall/30m active; pause without observations never completes |
| restart from snapshot | byte-identical restore, no duplicate checkpoints; tick records 15m gap + due checkpoints; interrupted time unqualified; resume + late obs; completes at 51m wall with 30m active; strictly increasing event seq |
| build change | non-material recorded and continues; material buildId change invalidated (previous/new ids, reasons); flags change invalidated; terminal after invalidation |
| tamper/rollback | mutated elapsed/checkpoint/digest rejected on restore, tick and summary (`snapshot-tampered`); tick/restore before lastObservationAt and outcome before start rejected (`clock-rollback`); same timestamp allowed |
| outcomes | 3 verified + 1 failed + 1 blocked + 1 safeguards_held + 4 pending → accounted 10, unfinished 7, safeguardsHeld listed and unfinished; all ten verified still doesn't complete window; invalid case/outcome rejected |
| incidents/defects/interventions | open vs resolved/fixed and by severity accounting; do not pause/complete; duplicate/missing rejections |
| daily log + summary | log entries need note and strictly increasing time; snapshots accounting; summary pending/complete honest at 29:59.999 then complete after final checkpoint; dailyLog count/last retained |
| terminal states | not_started rejects time events; failed/invalidated recorded, terminal, blockers; resume rejected; reason required for failure |
| determinism/immutability | identical inputs byte-identical; prior snapshot unchanged; frozen; extra same-time tick no duplicate checkpoints/events; invalid window rejected |
| sleep during pause | paused bucket owns the time; sleep gap recorded with countedSleepMs 0; no double count; resumes to real active time |
| source purity | only `node:crypto` import; no Date.now/new Date()/Math.random/performance.now/hrtime/timers/fetch/fs/net/http; no read/write/server |

Commands and observed results (2026-12-23, this worktree):

```bash
node --test --test-reporter=spec packages/shall-product/test/qualificationRunner.test.js
# 30 tests · 30 pass · 0 fail · ~0.13 s

(cd packages/shall-product && npm test)
# 742 tests · 742 pass · 0 fail · 0 skipped

npm test
# 26 workspace blocks · 2606 tests · 2562 pass · 0 fail · 44 skipped · exit 0
# (re-ran after the final source edit; unrelated evidence file restored, not in this commit)
```

## 8. Limits — explicitly NOT done / not claimed

- **Pure core only.** No HTTP route, UI, package `index.js` export, scheduler, persistence, host sleep/wake bridge or real-time daemon was added. The caller supplies `at` on every call and must persist/restore the sealed snapshot itself and call `tickQualification` at a cadence below `maxObservationGapMs` (default 5 min) to avoid classifying ordinary silence as an observation gap.
- **Zero real qualification days.** No real 30m/2h/8h/24h/7d/14d window ran here; all tests use a fixture clock. Passing these tests is **not** P0-12 completion evidence. The ten E2 cases were not re-executed by this slice, and no real provider/model/host/browser/network call was made. The directive's "Pending (long elapsed time + owner config)" status is unchanged.
- **The injected clock is trusted.** The seal and monotonicity checks reject accidental/casual tampering and backward clocks, but a caller that deliberately lies about `at` or supplies a false host sleep/wake bridge is not detectable by a pure core. There is no trusted time source, secure hardware clock, or external attestation.
- **Integrity is an unkeyed SHA-256** (tamper-evident, not a secret/MAC), and snapshots are not encrypted. Anyone who can recompute the digest can forge a consistent snapshot; it is not a security boundary against a malicious local actor.
- **No permission/ownership enforcement** beyond recording `owner`/`scope` strings and requiring non-empty values. No auth, no multi-tenant isolation; the caller must enforce that the configured owner is really the owner.
- **The matching test conditions are guidance text, not verified facts.** `window.condition` states what the owner must exercise (real concurrency lanes, real unattended overnight run, real recurring schedules, etc.); the core cannot verify that those conditions actually occurred in the runtime. It cannot auto-observe queue health, safeguards enforcement, or real work; the caller must supply truthful evidence/notes/outcome records.
- **`safeguards_held` is an outcome label, not a success mark.** The summary counts it separately and keeps it in `unfinished`; whether a held safeguard is acceptable for a given case remains an owner adjudication not modelled here.
- **Default policies are heuristics.** 5-min gap detection, 15-min checkpoint grace and 5-min readiness age are caller-overridable; the real deployment ticker/bridge cadence must be chosen and reviewed in wiring. A 14-day run ticking every minute also produces a growing append-only `events[]` log; retention/pruning is not implemented (event seq is part of the seal).
- **Not wired, not merged, not deployed.** Lead owns integration, register/timeline updates, and any wiring slice (guided-start status, persistence, host sleep/wake bridge, API/UI). No claim of production readiness or owner-facing availability. The full-suite run's unrelated evidence rewrite was restored; this commit contains only the three files above.

## 9. Next safe actions (Lead)

1. Review/integrate this three-file commit; consider re-exporting the API from the package index in a separate wiring slice (not done here to stay in scope).
2. Wire a caller that reads real owner-configured window/scope, an `evaluateExecutionReadiness` snapshot, persists sealed snapshots, ticks on a real timer and reports `qualificationStartReadiness` blockers before explicit start. Keep the start explicit and surface remedies.
3. Only after that wiring and a frozen build should an owner start one of the six windows for real; until then report **0 real qualification days**, status Pending, and do not treat the 30/30 fixture tests as elapsed-time evidence.
