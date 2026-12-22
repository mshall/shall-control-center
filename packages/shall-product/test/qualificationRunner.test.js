import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  QUALIFICATION_SCHEMA,
  QUALIFICATION_SUMMARY_SCHEMA,
  QUALIFICATION_VERSION,
  QUALIFICATION_STATUSES,
  QUALIFICATION_TERMINAL_STATUSES,
  QUALIFICATION_OUTCOMES,
  QUALIFICATION_CASES,
  QUALIFICATION_CASE_IDS,
  QUALIFICATION_WINDOWS,
  QUALIFICATION_WINDOW_IDS,
  QUALIFICATION_POLICY_DEFAULTS,
  QualificationError,
  qualificationTimeMs,
  qualificationIso,
  resolveQualificationWindow,
  createQualificationRun,
  qualificationStartReadiness,
  startQualification,
  tickQualification,
  reportHostSleep,
  reportHostWake,
  pauseQualification,
  resumeQualification,
  observeQualificationCheckpoint,
  recordQualificationIntervention,
  recordQualificationOutcome,
  recordQualificationIncident,
  resolveQualificationIncident,
  recordQualificationDefect,
  resolveQualificationDefect,
  recordQualificationDailyLog,
  failQualification,
  invalidateQualification,
  qualificationCompletionBlockers,
  buildQualificationMorningSummary,
  verifyQualificationSnapshot,
  restoreQualificationSnapshot,
} from '../src/qualificationRunner.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-23T06:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function readiness(at = T0, overrides = {}) {
  return {
    schema: 'shall.executionReadiness.snapshot.v1',
    evaluatedAt: iso(at),
    evaluatedAtMs: at,
    evidenceValidUntil: iso(at + HOUR),
    evidenceValidUntilMs: at + HOUR,
    supervisedReady: true,
    unattendedAllowed: true,
    ...overrides,
  };
}

const BASE_FLAGS = {
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
};

function planFor(windowId = '30m', overrides = {}) {
  const win = QUALIFICATION_WINDOWS.find((item) => item.id === windowId);
  return createQualificationRun({
    windowId,
    owner: 'owner@example.invalid',
    scope: { workspaceId: 'ws-qualification', projects: ['project-a', 'project-b', 'project-c'] },
    buildId: 'build-abc123',
    flags: BASE_FLAGS,
    readiness: readiness(T0),
    // A generous policy so the window-schedule tests only observe the schedule.
    policy: { maxObservationGapMs: win.durationMs, checkpointGraceMs: win.durationMs },
    ...overrides,
  });
}

function startedFor(windowId = '30m', overrides = {}) {
  return startQualification(planFor(windowId, overrides), { at: T0, explicit: true, actor: 'owner@example.invalid' });
}

function accountingHolds(state) {
  return state.activeMs + state.pausedMs + state.sleepGapMs + state.interruptedMs === state.wallMs;
}

function blockersOf(state, at) {
  return qualificationStartReadiness(state, at).blockers.map((item) => item.code);
}

test('windows: exactly the six real wall-time windows with matching durations, conditions and required checkpoints', () => {
  assert.deepEqual([...QUALIFICATION_WINDOW_IDS], ['30m', '2h', '8h', '24h', '7d', '14d']);
  assert.deepEqual(QUALIFICATION_WINDOWS.map((win) => win.name),
    ['functional', 'concurrent', 'unattended', 'endurance', 'recurring', 'final']);
  const expectedDuration = { '30m': 30 * MIN, '2h': 2 * HOUR, '8h': 8 * HOUR, '24h': 24 * HOUR, '7d': 7 * DAY, '14d': 14 * DAY };
  for (const win of QUALIFICATION_WINDOWS) {
    assert.equal(win.durationMs, expectedDuration[win.id]);
    assert.ok(win.checkpoints.length >= 2, `${win.id} has required checkpoints`);
    assert.equal(win.checkpoints[win.checkpoints.length - 1].atMs, win.durationMs, `${win.id} final checkpoint at window end`);
    assert.ok(win.condition.length > 0);
    assert.equal(new Set(win.checkpoints.map((cp) => cp.id)).size, win.checkpoints.length);
  }
  assert.equal(QUALIFICATION_WINDOWS.find((win) => win.id === '7d').checkpoints.length, 7);
  assert.equal(QUALIFICATION_WINDOWS.find((win) => win.id === '14d').checkpoints.length, 14);
  assert.deepEqual(QUALIFICATION_WINDOWS.filter((win) => win.requiresUnattended).map((win) => win.id), ['8h', '24h', '7d', '14d']);
  assert.equal(resolveQualificationWindow('functional').id, '30m');
  assert.equal(resolveQualificationWindow('14d').name, 'final');
  assert.equal(resolveQualificationWindow('nope'), null);
});

test('ten qualification cases are fixed and unique', () => {
  assert.equal(QUALIFICATION_CASES.length, 10);
  assert.equal(new Set(QUALIFICATION_CASE_IDS).size, 10);
  assert.deepEqual([...QUALIFICATION_CASE_IDS].sort(), [
    'concurrent_edit', 'connection_loss', 'feature', 'morning_report', 'original_scene',
    'private_summary', 'publish_gate', 'quota_fallback', 'stalled_worker', 'tests',
  ]);
});

test('new plan is not_started, sealed, and lists all start preconditions honestly', () => {
  const plan = planFor('30m');
  assert.equal(plan.schema, QUALIFICATION_SCHEMA);
  assert.equal(plan.version, QUALIFICATION_VERSION);
  assert.equal(plan.status, 'not_started');
  assert.equal(plan.startedAt, null);
  assert.equal(plan.wallMs, 0);
  assert.equal(plan.activeMs, 0);
  assert.equal(plan.outcomes.length, 10);
  assert.ok(plan.outcomes.every((item) => item.outcome === 'pending'));
  assert.equal(plan.checkpoints.length, 0);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.checkpoints));
  assert.equal(verifyQualificationSnapshot(plan), true);
  assert.equal(qualificationTimeMs(iso(T0)), T0);
  assert.equal(qualificationTimeMs('2026-12-23T06:00:00'), null, 'zone-less ISO is rejected deterministically');

  const guide = qualificationStartReadiness(plan, T0);
  assert.equal(guide.ready, true);
  assert.equal(guide.requiresExplicitStart, true);
  assert.equal(guide.blockers.length, 0);
  const ids = guide.preconditions.map((item) => item.id);
  assert.deepEqual(ids, [
    'owner_configured', 'window_selected', 'scope_configured', 'build_recorded',
    'flags_recorded', 'protections_ready', 'explicit_start_required',
  ]);
  assert.equal(guide.preconditions.find((item) => item.id === 'explicit_start_required').ok, null);
});

test('start readiness refuses unconfigured owner/scope/build/flags', () => {
  assert.ok(blockersOf(planFor('30m', { owner: '   ' }), T0).includes('owner_not_configured'));
  assert.ok(blockersOf(planFor('30m', { scope: null }), T0).includes('scope_not_configured'));
  assert.ok(blockersOf(planFor('30m', { scope: {} }), T0).includes('scope_not_configured'));
  assert.ok(blockersOf(planFor('30m', { buildId: '' }), T0).includes('build_not_recorded'));
  assert.ok(blockersOf(planFor('30m', { flags: {} }), T0).includes('flags_not_recorded'));
});

test('start readiness refuses missing, not-ready, future and stale protections evidence', () => {
  assert.ok(blockersOf(planFor('30m', { readiness: null }), T0).includes('readiness_missing'));
  assert.ok(blockersOf(planFor('30m', { readiness: readiness(T0, { supervisedReady: false }) }), T0).includes('supervision_not_ready'));
  // 30m functional is a supervised window: unattendedAllowed false does not block it.
  assert.equal(qualificationStartReadiness(planFor('30m', { readiness: readiness(T0, { unattendedAllowed: false }) }), T0).ready, true);
  // 8h+ windows demand effective protections.
  assert.ok(blockersOf(planFor('8h', { readiness: readiness(T0, { unattendedAllowed: false }) }), T0).includes('unattended_not_allowed'));
  assert.ok(blockersOf(planFor('14d', { readiness: readiness(T0, { unattendedAllowed: false }) }), T0).includes('unattended_not_allowed'));
  assert.ok(blockersOf(planFor('30m', { readiness: readiness(T0 + 1) }), T0).includes('readiness_from_future'));
  assert.ok(blockersOf(planFor('30m', { readiness: readiness(T0, { evidenceValidUntilMs: T0, evidenceValidUntil: iso(T0) }) }), T0).includes('readiness_stale'));
});

test('explicit owner start is required; a blocked start throws with blockers and does not mutate a sealed plan', () => {
  const plan = planFor('30m');
  assert.throws(() => startQualification(plan, { at: T0 }), (error) => {
    assert.equal(error instanceof QualificationError, true);
    assert.equal(error.code, 'start-blocked');
    assert.ok(error.details.blockers.some((item) => item.code === 'explicit_start_required'));
    return true;
  });
  assert.throws(() => startQualification(plan, { at: T0, explicit: false }), (error) => error.code === 'start-blocked');
  const readyPlan = planFor('30m');
  const started = startQualification(readyPlan, { at: T0, explicit: true });
  assert.equal(started.status, 'running');
  assert.equal(started.startedAt, iso(T0));
  assert.equal(started.lastObservationAt, iso(T0));
  assert.equal(started.revision, readyPlan.revision + 1);
  assert.equal(readyPlan.status, 'not_started', 'original plan stays unchanged');
  assert.throws(() => startQualification(started, { at: T0, explicit: true }), (error) => error.code === 'invalid-state');

  // Stale readiness at start time is blocked.
  assert.throws(() => startQualification(planFor('8h'), { at: T0 + 2 * HOUR, explicit: true }),
    (error) => error.code === 'start-blocked' && error.details.blockers.some((item) => item.code === 'readiness_stale'));

  const alreadyGuide = qualificationStartReadiness(started, T0 + MIN);
  assert.equal(alreadyGuide.ready, false);
  assert.ok(alreadyGuide.blockers.some((item) => item.code === 'already_started'));
});

test('start schedules the fixed required checkpoints with unique ids and no elapsed time', () => {
  for (const win of QUALIFICATION_WINDOWS) {
    const state = startedFor(win.id);
    assert.equal(state.checkpoints.length, win.checkpoints.length);
    assert.equal(new Set(state.checkpoints.map((cp) => cp.id)).size, win.checkpoints.length);
    for (let i = 0; i < win.checkpoints.length; i += 1) {
      assert.equal(state.checkpoints[i].id, win.checkpoints[i].id);
      assert.equal(state.checkpoints[i].dueAtMs, T0 + win.checkpoints[i].atMs);
      assert.equal(state.checkpoints[i].status, 'pending');
      assert.equal(state.checkpoints[i].required, true);
    }
    assert.equal(state.wallMs, 0);
    assert.equal(state.activeMs, 0);
    assert.equal(state.startedAtMs, T0);
    assert.equal(state.durationMs, win.durationMs);
  }
});

// Each window: due/not due, no early completion, then completion only at the end.
for (const win of QUALIFICATION_WINDOWS) {
  test(`window ${win.id}: checkpoint not due before dueAt, due at dueAt; cannot complete early; completes only after full wall+active time and all checkpoints`, () => {
    let state = startedFor(win.id);
    const durations = win.checkpoints.map((cp) => cp.atMs);

    // Before the first checkpoint's dueAt nothing is due.
    state = tickQualification(state, { at: T0 + durations[0] - 1 });
    assert.equal(state.status, 'running');
    assert.ok(state.checkpoints.every((cp) => cp.status === 'pending'));

    // Walk each checkpoint: due exactly at dueAt, never before.
    for (let i = 0; i < win.checkpoints.length; i += 1) {
      const cp = win.checkpoints[i];
      state = tickQualification(state, { at: T0 + cp.atMs });
      assert.equal(state.checkpoints[i].status, 'due', `${win.id} ${cp.id} is due at its dueAt`);
      assert.equal(state.status, 'checkpoint_due');
      state = observeQualificationCheckpoint(state, { at: T0 + cp.atMs, checkpointId: cp.id, note: `observed ${win.id} #${i + 1}` });
      assert.equal(state.checkpoints[i].status, 'observed');
      assert.equal(state.checkpoints[i].late, false);
      if (i < win.checkpoints.length - 1) {
        assert.notEqual(state.status, 'completed', `${win.id} cannot complete before the final checkpoint`);
      }
    }
    assert.equal(state.status, 'completed');
    assert.equal(state.completedAtMs, T0 + win.durationMs);
    assert.equal(state.wallMs, win.durationMs);
    assert.equal(state.activeMs, win.durationMs);
    assert.equal(state.pausedMs, 0);
    assert.equal(state.sleepGapMs, 0);
    assert.equal(state.interruptedMs, 0);
    assert.ok(accountingHolds(state));
    const summary = buildQualificationMorningSummary(state);
    assert.equal(summary.complete, true);
    assert.equal(summary.pending, false);
    assert.equal(summary.pendingReason, null);
    assert.equal(summary.completionBlockers.length, 0);

    // Fresh run: at duration - 1ms it is not completed (no sample count can fake it).
    let early = startedFor(win.id);
    early = tickQualification(early, { at: T0 + win.durationMs - 1 });
    assert.notEqual(early.status, 'completed');
    assert.equal(early.wallMs, win.durationMs - 1);
    assert.equal(early.activeMs, win.durationMs - 1);
    const earlySummary = buildQualificationMorningSummary(early);
    assert.equal(earlySummary.complete, false);
    assert.equal(earlySummary.pending, true);
    assert.ok(earlySummary.completionBlockers.some((item) => item.code === 'wall_time_remaining' || item.code === 'checkpoints_outstanding'));
    assert.throws(() => tickQualification(early, { at: T0 + win.durationMs - 2 }), (error) => error.code === 'clock-rollback');
  });
}

test('checkpoints cannot be observed before dueAt, twice, or with an unknown id', () => {
  const state = startedFor('2h');
  assert.throws(() => observeQualificationCheckpoint(state, { at: T0 + 30 * MIN - 1, checkpointId: state.checkpoints[0].id }),
    (error) => error.code === 'checkpoint-not-due');
  assert.throws(() => observeQualificationCheckpoint(state, { at: T0 + 30 * MIN, checkpointId: 'does-not-exist' }),
    (error) => error.code === 'unknown-checkpoint');
  let observed = observeQualificationCheckpoint(state, { at: T0 + 30 * MIN, checkpointId: state.checkpoints[0].id });
  assert.throws(() => observeQualificationCheckpoint(observed, { at: T0 + 30 * MIN, checkpointId: state.checkpoints[0].id }),
    (error) => error.code === 'checkpoint-already-observed');
  assert.equal(observed.status, 'running', 'next checkpoint (60m) is not due yet');
});

test('14d final: cannot complete at day 13, after all early checkpoints and outcomes — only at exactly 14 real days', () => {
  let state = startedFor('14d');
  for (let day = 1; day <= 13; day += 1) {
    state = tickQualification(state, { at: T0 + day * DAY });
    state = observeQualificationCheckpoint(state, { at: T0 + day * DAY, checkpointId: state.checkpoints[day - 1].id });
    assert.notEqual(state.status, 'completed', `day ${day} must not complete the 14-day window`);
    assert.equal(state.wallMs, day * DAY);
    assert.equal(state.activeMs, day * DAY);
  }
  // All ten cases verified does NOT complete the window either.
  for (const caseId of QUALIFICATION_CASE_IDS) {
    state = recordQualificationOutcome(state, { at: T0 + 13 * DAY + 1, caseId, outcome: 'verified' });
  }
  let summary = buildQualificationMorningSummary(state);
  assert.equal(summary.outcomes.fullyVerified, true);
  assert.equal(summary.complete, false);
  assert.equal(summary.pending, true);
  assert.ok(summary.completionBlockers.some((item) => item.code === 'wall_time_remaining'));

  state = tickQualification(state, { at: T0 + 14 * DAY - 1 });
  assert.notEqual(state.status, 'completed');
  assert.equal(state.checkpoints[13].status, 'pending');
  assert.equal(buildQualificationMorningSummary(state).complete, false);

  state = tickQualification(state, { at: T0 + 14 * DAY });
  assert.equal(state.checkpoints[13].status, 'due');
  assert.equal(state.status, 'checkpoint_due');
  assert.throws(() => tickQualification(state, { at: T0 + 14 * DAY - 1 }), (error) => error.code === 'clock-rollback');

  state = observeQualificationCheckpoint(state, { at: T0 + 14 * DAY, checkpointId: state.checkpoints[13].id });
  assert.equal(state.status, 'completed');
  assert.equal(state.completedAt, iso(T0 + 14 * DAY));
  assert.equal(state.activeMs, 14 * DAY);
  assert.equal(state.wallMs, 14 * DAY);
  summary = buildQualificationMorningSummary(state);
  assert.equal(summary.complete, true);
  assert.equal(summary.outcomes.fullyVerified, true);
});

test('many samples/outcomes/ticks cannot accelerate a window (elapsed comes only from the injected clock)', () => {
  let state = startedFor('30m');
  for (let i = 0; i < 40; i += 1) {
    state = recordQualificationOutcome(state, { at: T0 + i, caseId: QUALIFICATION_CASE_IDS[i % 10], outcome: 'verified' });
  }
  for (let i = 0; i < 20; i += 1) {
    state = recordQualificationIncident(state, { at: T0 + 100 + i, type: 'sample', severity: 'info', detail: { i } });
  }
  state = tickQualification(state, { at: T0 + 1_000 });
  assert.equal(state.wallMs, 1_000);
  assert.equal(state.activeMs, 1_000);
  assert.notEqual(state.status, 'completed');
  assert.equal(state.checkpoints.every((cp) => cp.status === 'pending'), true);
  const summary = buildQualificationMorningSummary(state);
  assert.equal(summary.complete, false);
  assert.equal(summary.elapsed.wallMs, 1_000);
  assert.equal(summary.elapsed.requiredMs, 30 * MIN);
  assert.equal(summary.elapsed.remainingWallMs, 30 * MIN - 1_000);
  // Still pending even though 10 distinct cases were recorded verified.
  assert.equal(summary.outcomes.fullyVerified, true);
  assert.equal(summary.outcomes.accounted, 10);
  // The run cannot be completed by direct field writes either: the state is sealed.
  assert.equal(verifyQualificationSnapshot(state), true);
  assert.throws(() => tickQualification({ ...state, wallMs: 30 * MIN }, { at: T0 + 2_000 }), (error) => error.code === 'snapshot-tampered');
});

test('host sleep observation gap: tick silence is recorded, status interrupted, checkpoints become due, resume does not count gap as active', () => {
  const state0 = startedFor('30m', { policy: { maxObservationGapMs: 5 * MIN, checkpointGraceMs: 15 * MIN } });
  let state = tickQualification(state0, { at: T0 + 5 * MIN });
  assert.equal(state.status, 'running');
  assert.equal(state.activeMs, 5 * MIN);

  state = tickQualification(state, { at: T0 + 25 * MIN });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.interruptionReason, 'observation_gap');
  assert.equal(state.sleepGaps.length, 1);
  assert.equal(state.sleepGaps[0].source, 'observation_gap');
  assert.equal(state.sleepGaps[0].startedAtMs, T0 + 5 * MIN);
  assert.equal(state.sleepGaps[0].endedAtMs, T0 + 25 * MIN);
  assert.equal(state.sleepGaps[0].durationMs, 20 * MIN);
  assert.equal(state.sleepGapMs, 20 * MIN);
  assert.equal(state.activeMs, 5 * MIN);
  assert.equal(state.wallMs, 25 * MIN);
  assert.equal(state.pausedMs, 0);
  assert.equal(state.interruptedMs, 0);
  assert.ok(accountingHolds(state));
  assert.deepEqual(state.checkpoints.map((cp) => cp.status), ['due', 'due', 'pending']);
  assert.equal(state.checkpoints[2].status, 'pending');

  state = resumeQualification(state, { at: T0 + 25 * MIN });
  assert.equal(state.status, 'checkpoint_due');
  assert.equal(state.interventions.at(-1).type, 'manual_resume');
  assert.equal(state.interventions.at(-1).fromStatus, 'interrupted');

  // Observe the two missed checkpoints late.
  state = observeQualificationCheckpoint(state, { at: T0 + 25 * MIN, checkpointId: state.checkpoints[0].id });
  assert.equal(state.checkpoints[0].late, true);
  assert.equal(state.checkpoints[0].lateByMs, 15 * MIN);
  state = observeQualificationCheckpoint(state, { at: T0 + 25 * MIN, checkpointId: state.checkpoints[1].id });
  assert.equal(state.checkpoints[1].late, true);
  assert.equal(state.checkpoints[1].lateByMs, 5 * MIN);
  assert.equal(state.activeMs, 5 * MIN, 'the sleep gap is not active time');

  state = tickQualification(state, { at: T0 + 30 * MIN });
  assert.equal(state.checkpoints[2].status, 'due');
  state = observeQualificationCheckpoint(state, { at: T0 + 30 * MIN, checkpointId: state.checkpoints[2].id });
  assert.notEqual(state.status, 'completed');
  assert.equal(state.activeMs, 10 * MIN);

  for (const offset of [35, 40, 45, 49]) {
    state = tickQualification(state, { at: T0 + offset * MIN });
  }
  assert.equal(state.activeMs, 29 * MIN);
  assert.equal(state.wallMs, 49 * MIN);
  assert.notEqual(state.status, 'completed');
  state = tickQualification(state, { at: T0 + 50 * MIN });
  assert.equal(state.status, 'completed', 'completes only once 30 real active minutes are observed');
  assert.equal(state.activeMs, 30 * MIN);
  assert.equal(state.wallMs, 50 * MIN);
  assert.equal(state.sleepGapMs, 20 * MIN);
  assert.equal(state.pausedMs, 0);
  assert.ok(accountingHolds(state));
  const summary = buildQualificationMorningSummary(state);
  assert.equal(summary.sleepGaps.count, 1);
  assert.equal(summary.sleepGaps.totalMs, 20 * MIN);
  assert.equal(summary.checkpoints.lateObserved, 2);
  assert.equal(summary.complete, true);
});

test('explicit host sleep/wake marks the gap and checkpoints due; sleep time never accelerates completion', () => {
  let state = startedFor('30m', { policy: { maxObservationGapMs: 5 * MIN, checkpointGraceMs: 15 * MIN } });
  state = tickQualification(state, { at: T0 + 5 * MIN });
  state = reportHostSleep(state, { at: T0 + 5 * MIN, note: 'macOS lid closed' });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.sleepSinceMs, T0 + 5 * MIN);
  assert.equal(state.sleepGaps.length, 0, 'gap is open until the wake is observed');

  state = tickQualification(state, { at: T0 + 15 * MIN });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.sleepGapMs, 10 * MIN);
  assert.equal(state.activeMs, 5 * MIN);
  assert.ok(accountingHolds(state));

  state = reportHostWake(state, { at: T0 + 65 * MIN });
  assert.equal(state.sleepGaps.length, 1);
  assert.equal(state.sleepGaps[0].source, 'host_sleep');
  assert.equal(state.sleepGaps[0].durationMs, 60 * MIN);
  assert.equal(state.sleepGaps[0].countedSleepMs, 60 * MIN);
  assert.equal(state.sleepGapMs, 60 * MIN);
  assert.equal(state.wallMs, 65 * MIN);
  assert.equal(state.activeMs, 5 * MIN);
  assert.equal(state.status, 'checkpoint_due');
  assert.deepEqual(state.checkpoints.map((cp) => cp.status), ['missed', 'missed', 'missed']);
  assert.ok(accountingHolds(state));

  for (const cp of state.checkpoints) {
    state = observeQualificationCheckpoint(state, { at: T0 + 65 * MIN, checkpointId: cp.id });
  }
  assert.equal(state.status, 'running');
  assert.equal(state.activeMs, 5 * MIN);
  assert.equal(state.wallMs, 65 * MIN, 'wall time includes the sleep; active time does not');

  // Tick at most maxObservationGapMs (5m) apart so this stays active time.
  for (const offset of [70, 75, 80, 85, 89]) {
    state = tickQualification(state, { at: T0 + offset * MIN });
  }
  assert.equal(state.activeMs, 29 * MIN);
  assert.notEqual(state.status, 'completed');
  state = tickQualification(state, { at: T0 + 90 * MIN });
  assert.equal(state.status, 'completed');
  assert.equal(state.activeMs, 30 * MIN);
  assert.equal(state.wallMs, 90 * MIN);
  assert.equal(state.sleepGapMs, 60 * MIN);
  const summary = buildQualificationMorningSummary(state);
  assert.equal(summary.sleepGaps.count, 1);
  assert.equal(summary.sleepGaps.items[0].source, 'host_sleep');
  assert.equal(summary.complete, true);
});

test('manual pause/resume: pause time is excluded from active time and recorded as manual interventions', () => {
  let state = startedFor('30m');
  state = tickQualification(state, { at: T0 + 10 * MIN });
  state = observeQualificationCheckpoint(state, { at: T0 + 10 * MIN, checkpointId: state.checkpoints[0].id });
  assert.equal(state.status, 'running');

  state = pauseQualification(state, { at: T0 + 12 * MIN, actor: 'owner@example.invalid', reason: 'owner away', note: 'paused for lunch' });
  assert.equal(state.status, 'paused');
  assert.equal(state.pausedSinceMs, T0 + 12 * MIN);
  assert.equal(state.activeMs, 12 * MIN);
  assert.equal(state.interventions.length, 1);
  assert.equal(state.interventions[0].type, 'manual_pause');
  assert.equal(state.interventions[0].note, 'paused for lunch');

  state = tickQualification(state, { at: T0 + 42 * MIN });
  assert.equal(state.status, 'paused');
  assert.equal(state.pausedMs, 30 * MIN);
  assert.equal(state.activeMs, 12 * MIN);
  assert.equal(state.wallMs, 42 * MIN);
  assert.equal(state.sleepGapMs, 0, 'a paused run does not become a sleep gap');
  assert.ok(accountingHolds(state));
  assert.deepEqual(state.checkpoints.map((cp) => cp.status), ['observed', 'due', 'due']);
  assert.throws(() => pauseQualification(state, { at: T0 + 42 * MIN }), (error) => error.code === 'invalid-state');
  assert.throws(() => observeQualificationCheckpoint(state, { at: T0 + 42 * MIN, checkpointId: state.checkpoints[1].id }),
    (error) => error.code === 'run-paused');

  state = resumeQualification(state, { at: T0 + 42 * MIN, actor: 'owner@example.invalid', note: 'back' });
  assert.equal(state.status, 'checkpoint_due');
  assert.equal(state.pausedMs, 30 * MIN);
  assert.equal(state.interventions.length, 2);
  assert.equal(state.interventions[1].type, 'manual_resume');
  assert.equal(state.interventions[1].fromStatus, 'paused');

  state = observeQualificationCheckpoint(state, { at: T0 + 42 * MIN, checkpointId: state.checkpoints[1].id });
  assert.equal(state.checkpoints[1].late, true);
  state = observeQualificationCheckpoint(state, { at: T0 + 42 * MIN, checkpointId: state.checkpoints[2].id });
  assert.equal(state.status, 'running');
  assert.equal(state.activeMs, 12 * MIN);

  state = tickQualification(state, { at: T0 + 60 * MIN });
  assert.equal(state.status, 'completed');
  assert.equal(state.activeMs, 30 * MIN);
  assert.equal(state.pausedMs, 30 * MIN);
  assert.equal(state.wallMs, 60 * MIN);
  assert.ok(accountingHolds(state));
  const summary = buildQualificationMorningSummary(state);
  assert.equal(summary.interventions.manualPauses, 1);
  assert.equal(summary.interventions.manualResumes, 1);
  assert.equal(summary.elapsed.pausedMs, 30 * MIN);
  assert.equal(summary.complete, true);
  assert.throws(() => resumeQualification(state, { at: T0 + 61 * MIN }), (error) => error.code === 'run-terminal');
});

test('manual pause then resume requires a fresh observation: paused run later remains paused and cannot complete', () => {
  let state = startedFor('30m');
  state = pauseQualification(state, { at: T0 + MIN });
  state = tickQualification(state, { at: T0 + 45 * MIN });
  assert.equal(state.status, 'paused');
  assert.equal(state.activeMs, MIN);
  assert.equal(state.pausedMs, 44 * MIN);
  assert.equal(buildQualificationMorningSummary(state).complete, false);
  assert.ok(buildQualificationMorningSummary(state).completionBlockers.some((item) => item.code === 'paused'));
  state = resumeQualification(state, { at: T0 + 45 * MIN });
  for (const cp of state.checkpoints) {
    state = observeQualificationCheckpoint(state, { at: T0 + 45 * MIN, checkpointId: cp.id });
  }
  state = tickQualification(state, { at: T0 + 74 * MIN });
  assert.equal(state.activeMs, 30 * MIN);
  assert.equal(state.status, 'completed');
  assert.equal(state.completedAtMs, T0 + 74 * MIN);
});

test('restart from a sealed snapshot: no duplicate checkpoints, gaps and missed checkpoints become due, then resume completes on active time', () => {
  const policy = { maxObservationGapMs: 5 * MIN, checkpointGraceMs: 15 * MIN };
  let state = startedFor('30m', { policy });
  state = tickQualification(state, { at: T0 + 5 * MIN });
  state = tickQualification(state, { at: T0 + 10 * MIN });
  state = observeQualificationCheckpoint(state, { at: T0 + 10 * MIN, checkpointId: state.checkpoints[0].id });
  const snapshot = state;
  const checkpointIds = snapshot.checkpoints.map((cp) => cp.id);
  const serialized = JSON.stringify(snapshot);
  assert.equal(snapshot.status, 'running');

  // Simulate persisting and restoring the snapshot after a 15-minute downtime.
  const restored = restoreQualificationSnapshot(JSON.parse(serialized), { at: T0 + 25 * MIN });
  assert.deepEqual(restored, snapshot, 'restore is byte-identical: no checkpoint is appended or duplicated');
  assert.equal(restored.checkpoints.length, 3);
  assert.deepEqual(restored.checkpoints.map((cp) => cp.id), checkpointIds);
  assert.equal(JSON.stringify(restored), serialized);
  assert.ok(Object.isFrozen(restored));

  let resumed = tickQualification(restored, { at: T0 + 25 * MIN });
  assert.equal(resumed.status, 'interrupted');
  assert.equal(resumed.sleepGaps.length, 1);
  assert.equal(resumed.sleepGaps[0].source, 'observation_gap');
  assert.equal(resumed.sleepGaps[0].durationMs, 15 * MIN);
  assert.equal(resumed.sleepGapMs, 15 * MIN);
  assert.equal(resumed.activeMs, 10 * MIN);
  assert.equal(resumed.wallMs, 25 * MIN);
  assert.equal(resumed.checkpoints.length, 3);
  assert.deepEqual(resumed.checkpoints.map((cp) => cp.id), checkpointIds);
  assert.equal(resumed.checkpoints[1].status, 'due');
  assert.equal(resumed.checkpoints[2].status, 'pending');

  // Next tick while still interrupted: checkpoint 3 becomes due and time is unqualified interrupted time.
  resumed = tickQualification(resumed, { at: T0 + 31 * MIN });
  assert.equal(resumed.status, 'interrupted');
  assert.equal(resumed.checkpoints[2].status, 'due');
  assert.equal(resumed.interruptedMs, 6 * MIN);
  assert.equal(resumed.activeMs, 10 * MIN);
  assert.ok(accountingHolds(resumed));

  resumed = resumeQualification(resumed, { at: T0 + 31 * MIN });
  assert.equal(resumed.status, 'checkpoint_due');
  resumed = observeQualificationCheckpoint(resumed, { at: T0 + 31 * MIN, checkpointId: checkpointIds[1] });
  assert.equal(resumed.checkpoints[1].late, true);
  assert.equal(resumed.checkpoints[1].lateByMs, 11 * MIN);
  resumed = observeQualificationCheckpoint(resumed, { at: T0 + 31 * MIN, checkpointId: checkpointIds[2] });
  assert.equal(resumed.checkpoints[2].late, true);
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.activeMs, 10 * MIN);
  assert.equal(resumed.wallMs, 31 * MIN);
  assert.equal(resumed.checkpoints.length, 3);

  for (const offset of [36, 41, 46, 50]) {
    resumed = tickQualification(resumed, { at: T0 + offset * MIN });
  }
  assert.equal(resumed.activeMs, 29 * MIN);
  assert.notEqual(resumed.status, 'completed');
  resumed = tickQualification(resumed, { at: T0 + 51 * MIN });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.activeMs, 30 * MIN);
  assert.equal(resumed.wallMs, 51 * MIN);
  assert.equal(resumed.sleepGapMs, 15 * MIN);
  assert.equal(resumed.interruptedMs, 6 * MIN);
  assert.ok(accountingHolds(resumed));
  assert.equal(resumed.checkpoints.length, 3);
  assert.equal(new Set(resumed.events.map((event) => event.seq)).size, resumed.events.length);
  assert.equal(resumed.events.every((event, index) => event.seq === index + 1), true, 'event log is append-only with strictly increasing seq');
});

test('build change: material buildId change invalidates; non-material change is recorded and continues; flags change invalidates', () => {
  let state = startedFor('30m');
  state = tickQualification(state, { at: T0 + 5 * MIN, buildId: 'build-abc123' });
  assert.equal(state.status, 'running');
  assert.equal(state.buildChanges.length, 0);

  state = tickQualification(state, { at: T0 + 10 * MIN, buildId: 'build-abc123', materialChange: false });
  assert.equal(state.buildChanges.length, 0);

  state = tickQualification(state, { at: T0 + 12 * MIN, buildId: 'build-NEW', materialChange: false });
  assert.equal(state.status, 'checkpoint_due', 'explicitly non-material change does not invalidate (the 10m checkpoint is due)');
  assert.equal(state.buildId, 'build-NEW');
  assert.equal(state.buildChanges.length, 1);
  assert.equal(state.buildChanges[0].material, false);
  assert.deepEqual(state.buildChanges[0].reasons, ['build_id_changed']);

  const beforeMaterial = state;
  state = tickQualification(state, { at: T0 + 15 * MIN, buildId: 'build-MATERIAL' });
  assert.equal(state.status, 'invalidated');
  assert.equal(state.invalidation.reason, 'material_build_change');
  assert.equal(state.invalidation.buildIdPrevious, 'build-NEW');
  assert.equal(state.invalidation.buildIdNext, 'build-MATERIAL');
  assert.ok(state.invalidation.reasons.includes('build_id_changed'));
  assert.equal(state.buildChanges.at(-1).material, true);
  assert.equal(beforeMaterial.status, 'checkpoint_due');

  let summary = buildQualificationMorningSummary(state);
  assert.equal(summary.complete, false);
  assert.equal(summary.pending, false);
  assert.equal(summary.status, 'invalidated');
  assert.equal(summary.invalidation.reason, 'material_build_change');
  assert.equal(summary.completionBlockers[0].code, 'invalidated');
  assert.throws(() => tickQualification(state, { at: T0 + 16 * MIN }), (error) => error.code === 'run-terminal');

  // Changed effective protection flags are a material build change too.
  let flagsState = startedFor('30m');
  flagsState = tickQualification(flagsState, { at: T0 + 5 * MIN, flags: { ...BASE_FLAGS, SHALL_V7_BUDGET_ENFORCEMENT: false } });
  assert.equal(flagsState.status, 'invalidated');
  assert.ok(flagsState.invalidation.reasons.includes('protection_flags_changed'));
  assert.equal(flagsState.flags.SHALL_V7_BUDGET_ENFORCEMENT, false);
});

test('tamper and clock rollback are rejected (snapshot seal, restore, tick, summary, other mutators)', () => {
  let state = startedFor('30m');
  state = tickQualification(state, { at: T0 + 5 * MIN });
  assert.equal(verifyQualificationSnapshot(state), true);

  const tamperedElapsed = { ...state, activeMs: state.activeMs + 60_000 };
  assert.equal(verifyQualificationSnapshot(tamperedElapsed), false);
  assert.throws(() => restoreQualificationSnapshot(tamperedElapsed, { at: T0 + 5 * MIN }), (error) => error.code === 'snapshot-tampered');
  assert.throws(() => tickQualification(tamperedElapsed, { at: T0 + 6 * MIN }), (error) => error.code === 'snapshot-tampered');
  assert.throws(() => buildQualificationMorningSummary(tamperedElapsed), (error) => error.code === 'snapshot-tampered');

  const tamperedCheckpoint = JSON.parse(JSON.stringify(state));
  tamperedCheckpoint.checkpoints[0].status = 'observed';
  assert.equal(verifyQualificationSnapshot(tamperedCheckpoint), false);
  assert.throws(() => restoreQualificationSnapshot(tamperedCheckpoint, { at: T0 + 5 * MIN }), (error) => error.code === 'snapshot-tampered');

  const tamperedDigest = JSON.parse(JSON.stringify(state));
  tamperedDigest.integrity.digest = '0'.repeat(64);
  assert.equal(verifyQualificationSnapshot(tamperedDigest), false);
  assert.throws(() => restoreQualificationSnapshot(tamperedDigest, { at: T0 + 5 * MIN }), (error) => error.code === 'snapshot-tampered');

  // Clock rollback: tick before lastObservationAt, restore before lastObservationAt, outcome before startedAt.
  assert.throws(() => tickQualification(state, { at: T0 + 5 * MIN - 1 }), (error) => error.code === 'clock-rollback');
  assert.throws(() => restoreQualificationSnapshot(state, { at: T0 + 5 * MIN - 1 }), (error) => error.code === 'clock-rollback');
  assert.throws(() => restoreQualificationSnapshot(state, { at: T0 - 1 }), (error) => error.code === 'clock-rollback');
  assert.throws(() => recordQualificationOutcome(state, { at: T0 - 1, caseId: 'feature', outcome: 'verified' }),
    (error) => error.code === 'clock-rollback');
  assert.throws(() => tickQualification(state, { at: 'not-a-time' }), (error) => error.code === 'invalid-time');
  // Same timestamp is allowed (not a rollback).
  const sameTime = tickQualification(state, { at: T0 + 5 * MIN });
  assert.equal(sameTime.wallMs, state.wallMs);
});

test('outcomes: ten-case accounting separates safeguards-held from verified and unfinished', () => {
  let state = startedFor('2h');
  state = recordQualificationOutcome(state, { at: T0 + MIN, caseId: 'feature', outcome: 'verified', evidence: { test: 'ok' } });
  state = recordQualificationOutcome(state, { at: T0 + 2 * MIN, caseId: 'tests', outcome: 'verified' });
  state = recordQualificationOutcome(state, { at: T0 + 3 * MIN, caseId: 'quota_fallback', outcome: 'verified' });
  state = recordQualificationOutcome(state, { at: T0 + 4 * MIN, caseId: 'concurrent_edit', outcome: 'failed', note: 'merge conflict unresolved' });
  state = recordQualificationOutcome(state, { at: T0 + 5 * MIN, caseId: 'private_summary', outcome: 'blocked' });
  state = recordQualificationOutcome(state, { at: T0 + 6 * MIN, caseId: 'publish_gate', outcome: 'safeguards_held', note: 'approval gate kept the dummy publish pending' });

  let summary = buildQualificationMorningSummary(state);
  assert.equal(summary.outcomes.total, 10);
  assert.equal(summary.outcomes.verified, 3);
  assert.equal(summary.outcomes.failed, 1);
  assert.equal(summary.outcomes.blocked, 1);
  assert.equal(summary.outcomes.safeguardsHeld, 1);
  assert.equal(summary.outcomes.pending, 4);
  assert.equal(summary.outcomes.unfinished, 7, 'safeguards-held is not a finished task');
  assert.equal(summary.outcomes.accounted, 10);
  assert.equal(summary.outcomes.fullyVerified, false);
  assert.deepEqual(summary.outcomes.safeguardsHeldCaseIds, ['publish_gate']);
  assert.equal(summary.outcomes.unfinishedCaseIds.includes('publish_gate'), true);
  assert.equal(summary.outcomes.items.find((item) => item.caseId === 'publish_gate').finished, false);
  assert.equal(summary.complete, false);
  assert.equal(state.outcomeHistory.length, 6);
  assert.equal(state.outcomes.find((item) => item.caseId === 'feature').evidence.test, 'ok');

  // Recording all remaining cases as verified makes outcome accounting complete, but NOT the window.
  for (const caseId of ['concurrent_edit', 'private_summary', 'publish_gate', 'stalled_worker', 'original_scene', 'connection_loss', 'morning_report']) {
    state = recordQualificationOutcome(state, { at: T0 + 10 * MIN, caseId, outcome: 'verified' });
  }
  summary = buildQualificationMorningSummary(state);
  assert.equal(summary.outcomes.verified, 10);
  assert.equal(summary.outcomes.unfinished, 0);
  assert.equal(summary.outcomes.fullyVerified, true);
  assert.equal(summary.outcomes.accounted, 10);
  assert.equal(summary.complete, false, 'outcome accounting cannot complete a wall-time window');
  assert.equal(summary.pending, true);

  assert.throws(() => recordQualificationOutcome(state, { at: T0 + 11 * MIN, caseId: 'not_a_case', outcome: 'verified' }), (error) => error.code === 'unknown-case');
  assert.throws(() => recordQualificationOutcome(state, { at: T0 + 11 * MIN, caseId: 'feature', outcome: 'done' }), (error) => error.code === 'invalid-outcome');
  assert.deepEqual([...QUALIFICATION_OUTCOMES], ['pending', 'verified', 'failed', 'blocked', 'safeguards_held']);
});

test('incidents, defects and manual interventions are recorded and accounted as open vs resolved/fixed', () => {
  let state = startedFor('30m');
  state = recordQualificationIncident(state, { at: T0 + MIN, type: 'safeguard_triggered', severity: 'critical', detail: 'approval gate held publish', caseId: 'publish_gate' });
  state = recordQualificationIncident(state, { at: T0 + 2 * MIN, type: 'retry', severity: 'warning' });
  state = recordQualificationDefect(state, { at: T0 + 2 * MIN, title: 'Queue item stuck', severity: 'high', caseId: 'stalled_worker' });
  state = resolveQualificationIncident(state, { at: T0 + 3 * MIN, id: state.incidents[0].id, resolution: 'owner acknowledged; task remains unfinished' });
  state = recordQualificationDefect(state, { at: T0 + 3 * MIN, title: 'Minor copy typo', severity: 'low' });
  state = recordQualificationIntervention(state, { at: T0 + 4 * MIN, note: 'owner checked the queue by hand', actor: 'owner@example.invalid' });

  let summary = buildQualificationMorningSummary(state);
  assert.equal(summary.incidents.total, 2);
  assert.equal(summary.incidents.open, 1);
  assert.equal(summary.incidents.resolved, 1);
  assert.deepEqual(summary.incidents.bySeverity, { critical: 1, warning: 1 });
  assert.deepEqual(summary.incidents.openBySeverity, { warning: 1 });
  assert.equal(summary.defects.total, 2);
  assert.equal(summary.defects.open, 2);
  assert.equal(summary.defects.fixed, 0);
  assert.equal(summary.interventions.total, 1);
  assert.equal(summary.interventions.notes, 1);
  assert.equal(summary.interventions.items[0].note, 'owner checked the queue by hand');
  // Incidents/defects are accounting only; they neither pause nor complete the window.
  assert.equal(state.status, 'running');
  assert.equal(state.pausedMs, 0);

  state = resolveQualificationDefect(state, { at: T0 + 5 * MIN, id: state.defects[0].id, resolution: 'requeued once' });
  summary = buildQualificationMorningSummary(state);
  assert.equal(summary.defects.open, 1);
  assert.equal(summary.defects.fixed, 1);
  assert.equal(summary.defects.bySeverity.high, 1);
  assert.equal(summary.defects.openBySeverity.low, 1);

  assert.throws(() => recordQualificationIncident(state, { at: T0 + 6 * MIN, type: 'x', severity: 'huge' }), (error) => error.code === 'invalid-input');
  assert.throws(() => resolveQualificationIncident(state, { at: T0 + 6 * MIN, id: 'missing' }), (error) => error.code === 'unknown-incident');
  assert.throws(() => resolveQualificationDefect(state, { at: T0 + 6 * MIN, id: state.defects[0].id }), (error) => error.code === 'already-resolved');
  assert.throws(() => recordQualificationIntervention(state, { at: T0 + 6 * MIN }), (error) => error.code === 'invalid-input');
});

test('daily log entries and morning-summary accounting (honest pending until the real window has elapsed)', () => {
  let state = startedFor('30m');
  state = tickQualification(state, { at: T0 + 10 * MIN });
  state = observeQualificationCheckpoint(state, { at: T0 + 10 * MIN, checkpointId: state.checkpoints[0].id });
  state = recordQualificationDailyLog(state, { at: T0 + 10 * MIN, note: 'Morning check: feature and tests started.', operator: 'owner@example.invalid' });
  assert.equal(state.dailyLog.length, 1);
  const entry = state.dailyLog[0];
  assert.equal(entry.operator, 'owner@example.invalid');
  assert.equal(entry.note, 'Morning check: feature and tests started.');
  assert.equal(entry.wallMs, 10 * MIN);
  assert.equal(entry.activeMs, 10 * MIN);
  assert.equal(entry.checkpoints.observed, 1);
  assert.equal(entry.checkpoints.total, 3);
  assert.equal(entry.outcomes.pending, 10);
  assert.equal(entry.outcomes.safeguardsHeld, 0);
  assert.equal(entry.statusAtLog, 'running');

  assert.throws(() => recordQualificationDailyLog(state, { at: T0 + 10 * MIN, note: 'duplicate same time' }), (error) => error.code === 'daily-log-order');
  assert.throws(() => recordQualificationDailyLog(state, { at: T0 + 9 * MIN, note: 'earlier' }), (error) => error.code === 'daily-log-order');
  assert.throws(() => recordQualificationDailyLog(state, { at: T0 + 11 * MIN }), (error) => error.code === 'invalid-input');

  state = recordQualificationDailyLog(state, { at: T0 + 20 * MIN, note: 'Second day-style check-in.' });
  assert.equal(state.dailyLog.length, 2);
  assert.equal(state.dailyLog[1].checkpoints.due, 1, 'the 20-minute checkpoint is due at log time');
  assert.equal(state.checkpoints[1].status, 'due');
  assert.equal(state.status, 'checkpoint_due');

  let summary = buildQualificationMorningSummary(state);
  assert.equal(summary.schema, QUALIFICATION_SUMMARY_SCHEMA);
  assert.equal(summary.complete, false);
  assert.equal(summary.pending, true);
  assert.equal(summary.dailyLog.count, 2);
  assert.equal(summary.dailyLog.last.note, 'Second day-style check-in.');
  assert.equal(summary.elapsed.accountingHolds, true);
  assert.equal(summary.outcomes.accounted, 10);
  assert.equal(summary.status, 'checkpoint_due');

  // Pending is honest at 29:59.999 even with outcomes all "verified".
  let almost = startedFor('30m');
  almost = tickQualification(almost, { at: T0 + 10 * MIN });
  almost = observeQualificationCheckpoint(almost, { at: T0 + 10 * MIN, checkpointId: almost.checkpoints[0].id });
  almost = tickQualification(almost, { at: T0 + 20 * MIN });
  almost = observeQualificationCheckpoint(almost, { at: T0 + 20 * MIN, checkpointId: almost.checkpoints[1].id });
  almost = tickQualification(almost, { at: T0 + 30 * MIN - 1 });
  assert.equal(buildQualificationMorningSummary(almost).pending, true);
  assert.equal(buildQualificationMorningSummary(almost).complete, false);
  almost = tickQualification(almost, { at: T0 + 30 * MIN });
  almost = observeQualificationCheckpoint(almost, { at: T0 + 30 * MIN, checkpointId: almost.checkpoints[2].id });
  summary = buildQualificationMorningSummary(almost);
  assert.equal(summary.complete, true);
  assert.equal(summary.pending, false);
  assert.equal(summary.elapsed.remainingWallMs, 0);
});

test('terminal states fail/invalidate are recorded honestly and cannot be resumed; not_started rejects time events', () => {
  const plan = planFor('30m');
  assert.throws(() => tickQualification(plan, { at: T0 }), (error) => error.code === 'not-started');
  assert.throws(() => pauseQualification(plan, { at: T0 }), (error) => error.code === 'not-started');
  assert.throws(() => recordQualificationOutcome(plan, { at: T0, caseId: 'feature', outcome: 'verified' }), (error) => error.code === 'not-started');

  let failed = startedFor('30m');
  failed = tickQualification(failed, { at: T0 + MIN });
  failed = failQualification(failed, { at: T0 + 2 * MIN, reason: 'unrecoverable queue corruption', note: 'owner stopped the run' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure.reason, 'unrecoverable queue corruption');
  assert.equal(buildQualificationMorningSummary(failed).complete, false);
  assert.equal(buildQualificationMorningSummary(failed).pending, false);
  assert.equal(buildQualificationMorningSummary(failed).completionBlockers[0].code, 'failed');
  assert.throws(() => tickQualification(failed, { at: T0 + 3 * MIN }), (error) => error.code === 'run-terminal');
  assert.throws(() => failQualification(failed, { at: T0 + 3 * MIN, reason: 'again' }), (error) => error.code === 'run-terminal');

  let invalid = startedFor('30m');
  invalid = invalidateQualification(invalid, { at: T0 + 4 * MIN, reason: 'scope changed', note: 'workspace moved' });
  assert.equal(invalid.status, 'invalidated');
  assert.equal(invalid.invalidation.reason, 'scope changed');
  assert.equal(buildQualificationMorningSummary(invalid).pending, false);
  assert.throws(() => resumeQualification(invalid, { at: T0 + 5 * MIN }), (error) => error.code === 'run-terminal');
  assert.throws(() => failQualification(startedFor('30m'), { at: T0 + MIN }), (error) => error.code === 'invalid-input');
  assert.deepEqual([...QUALIFICATION_STATUSES], ['not_started', 'running', 'checkpoint_due', 'paused', 'interrupted', 'completed', 'invalidated', 'failed']);
  assert.deepEqual([...QUALIFICATION_TERMINAL_STATUSES], ['completed', 'invalidated', 'failed']);
});

test('identical inputs are deterministic; transitions return new frozen snapshots without mutating the previous one', () => {
  const a = startedFor('2h');
  const b = startedFor('2h');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.runId, b.runId);

  const before = JSON.stringify(a);
  const after = tickQualification(a, { at: T0 + 30 * MIN });
  assert.equal(JSON.stringify(a), before, 'previous snapshot unchanged');
  assert.notEqual(JSON.stringify(after), before);
  assert.equal(after.revision, a.revision + 1);
  assert.notEqual(after, a);
  assert.ok(Object.isFrozen(after));
  assert.ok(Object.isFrozen(after.events));
  const c = tickQualification(b, { at: T0 + 30 * MIN });
  assert.equal(JSON.stringify(after), JSON.stringify(c), 'same inputs → same state byte-for-byte');

  const after2 = tickQualification(after, { at: T0 + 30 * MIN });
  assert.equal(after2.checkpoints.length, after.checkpoints.length, 'an extra tick at the same timestamp adds no checkpoint duplicates');
  assert.deepEqual(after2.checkpoints.map((cp) => cp.id), after.checkpoints.map((cp) => cp.id));
  assert.equal(after2.events.filter((event) => event.type === 'checkpoint_due').length,
    after.events.filter((event) => event.type === 'checkpoint_due').length, 'no duplicate checkpoint_due events');
  assert.equal(verifyQualificationSnapshot(after2), true);
  assert.throws(() => { after.checkpoints[0].status = 'observed'; }, TypeError);
  assert.throws(() => createQualificationRun({ windowId: 'bad-window' }), (error) => error.code === 'invalid-window');
});

test('sleep during a manual pause is recorded without double-counting the paused/sleep buckets', () => {
  let state = startedFor('30m', { policy: { maxObservationGapMs: 5 * MIN, checkpointGraceMs: 15 * MIN } });
  state = tickQualification(state, { at: T0 + 2 * MIN });
  state = pauseQualification(state, { at: T0 + 2 * MIN });
  state = reportHostSleep(state, { at: T0 + 3 * MIN, note: 'lid closed while paused' });
  state = tickQualification(state, { at: T0 + 33 * MIN });
  assert.equal(state.status, 'paused', 'a paused run stays paused across host sleep');
  state = reportHostWake(state, { at: T0 + 43 * MIN });
  assert.equal(state.status, 'paused');
  assert.equal(state.sleepGaps.length, 1);
  assert.equal(state.sleepGaps[0].durationMs, 40 * MIN);
  assert.equal(state.sleepGaps[0].countedSleepMs, 0, 'paused time owns the bucket; not double counted');
  assert.equal(state.pausedMs, 41 * MIN);
  assert.equal(state.sleepGapMs, 0);
  assert.equal(state.activeMs, 2 * MIN);
  assert.equal(state.wallMs, 43 * MIN);
  assert.ok(accountingHolds(state));
  state = resumeQualification(state, { at: T0 + 43 * MIN });
  for (const cp of state.checkpoints) {
    state = observeQualificationCheckpoint(state, { at: T0 + 43 * MIN, checkpointId: cp.id });
  }
  for (const offset of [48, 53, 58, 63, 68, 71]) {
    state = tickQualification(state, { at: T0 + offset * MIN });
  }
  assert.equal(state.status, 'completed');
  assert.equal(state.activeMs, 30 * MIN);
  assert.equal(state.wallMs, 71 * MIN);
  assert.equal(state.pausedMs, 41 * MIN);
});

test('source is pure: only node:crypto imported; no wall clock, timers, randomness, fs or network', () => {
  const file = fileURLToPath(new URL('../src/qualificationRunner.js', import.meta.url));
  const source = readFileSync(file, 'utf8');
  assert.equal(/Date\.now/.test(source), false, 'no Date.now');
  assert.equal(/new Date\(\s*\)/.test(source), false, 'no zero-argument new Date()');
  assert.equal(/Math\.random/.test(source), false, 'no randomness');
  assert.equal(/performance\.now/.test(source), false, 'no performance.now');
  assert.equal(/process\.hrtime/.test(source), false, 'no process.hrtime');
  assert.equal(/setTimeout|setInterval|setImmediate/.test(source), false, 'no timers');
  assert.equal(/\bfetch\s*\(/.test(source), false, 'no fetch');
  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
  assert.equal(/node:fs|node:net|node:http|node:https|node:child_process/.test(source), false);
  assert.equal(/readFileSync|writeFileSync|createServer|connect\s*\(/.test(source), false);
  assert.equal(QUALIFICATION_POLICY_DEFAULTS.maxObservationGapMs > 0, true);
  assert.equal(QUALIFICATION_POLICY_DEFAULTS.checkpointGraceMs > 0, true);
  assert.equal(QUALIFICATION_POLICY_DEFAULTS.maxReadinessAgeMs > 0, true);
});
