// V7.1 P0-12 / SW-381 — regression tests for the three SW-376 qualification findings.
//
//   SW-376-F1 (High): continuing readiness (unattendedAllowed / supervisedReady)
//     is re-evaluated on EVERY tick, checkpoint observation and resume; a
//     mid-window readiness failure stops active time, interrupts with a
//     persisted reason and never completes; resume needs fresh readiness.
//   SW-376-F2 (Low): qualificationDays is the UNION of completed qualified
//     (active) intervals, not the sum of window durations (no double count).
//   SW-376-F3 (Low): pause after a >maxObservationGapMs silence commits the
//     detected gap/interruption and returns the consistent snapshot; resume
//     then works directly (no dead-end 409 invalid-state).
//
// All times are injected fixtures. No real qualification day is claimed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createQualificationRun,
  startQualification,
  tickQualification,
  observeQualificationCheckpoint,
  pauseQualification,
  resumeQualification,
  recordQualificationOutcome,
  qualificationReadinessGate,
} from '../../../packages/shall-product/src/qualificationRunner.js';
import { createV7QualificationRuntime } from '../src/qualificationRuntime.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
});
const EFFECTIVE_CONFIG = {
  observedAt: iso(T0),
  source: 'test',
  values: Object.fromEntries(Object.entries(FLAGS).map(([id, value]) => [id, { value }])),
};
const SCOPE = Object.freeze({ synthetic: true, disposable: true, label: 'SW-381 synthetic fix fixture' });
const OWNER = 'owner@example.invalid';

function readySnapshot(atMs, over = {}) {
  const base = {
    evaluatedAt: iso(atMs),
    evaluatedAtMs: atMs,
    evidenceValidUntil: iso(atMs + 5 * MIN),
    evidenceValidUntilMs: atMs + 5 * MIN,
    supervisedReady: true,
    unattendedAllowed: true,
    unattendedReasonCode: null,
    checks: [],
    overall: { supervised: { blockers: [] }, unattended: { primaryBlocker: null } },
    inputs: { effectiveConfig: { ...EFFECTIVE_CONFIG, observedAt: iso(atMs) } },
  };
  return { ...base, ...over };
}

function unattendedLostSnapshot(atMs, extra = {}) {
  return readySnapshot(atMs, {
    unattendedAllowed: false,
    unattendedReasonCode: 'required_controls_degraded',
    evidenceValidUntil: iso(atMs - 1),
    evidenceValidUntilMs: atMs - 1,
    checks: [{ id: 'backup', status: 'Degraded', reasonCode: 'backup_stale', requiredForUnattended: true }],
    overall: {
      supervised: { blockers: [] },
      unattended: { primaryBlocker: { id: 'backup', status: 'Degraded', reasonCode: 'backup_stale' } },
    },
    ...extra,
  });
}

function supervisedLostSnapshot(atMs) {
  return readySnapshot(atMs, {
    supervisedReady: false,
    overall: {
      supervised: { blockers: [{ id: 'identity', status: 'Blocked', reasonCode: 'identity_unauthenticated' }] },
      unattended: { primaryBlocker: null },
    },
  });
}

function newRunState(windowId = '8h', atMs = T0, overrides = {}) {
  return createQualificationRun({
    windowId,
    owner: OWNER,
    scope: SCOPE,
    buildId: 'build-sw381-fix',
    flags: FLAGS,
    readiness: readySnapshot(atMs),
    runId: `qr_sw381_${windowId}_${atMs}`,
    ...overrides,
  });
}

function startedRun(windowId = '8h', atMs = T0) {
  return startQualification(newRunState(windowId, atMs), { at: atMs, explicit: true });
}

function makeRuntime() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT)');
  const clock = { now: T0 };
  const runtime = createV7QualificationRuntime({ db, now: () => clock.now });
  return { db, clock, runtime };
}

function runtimeHelpers({ runtime, clock }) {
  const create = (runId, windowId = '30m') => runtime.createPlan({
    runId, windowId, buildId: 'build-sw381-runtime', flags: FLAGS, scope: SCOPE,
    ownerId: OWNER, readinessSnapshot: readySnapshot(clock.now),
  });
  const start = (runId) => runtime.start({
    runId, explicit: true, readinessSnapshot: readySnapshot(clock.now), effectiveFlags: FLAGS,
  });
  const tick = (runId) => runtime.tick({ runId, effectiveFlags: FLAGS, readiness: readySnapshot(clock.now) });
  const observe = (runId, checkpointId) => runtime.observe({
    runId, checkpointId, readiness: readySnapshot(clock.now),
  });
  const advance = (atMs) => { clock.now = atMs; };
  return { create, start, tick, observe, advance };
}

// ===========================================================================
// F1 — pure readiness gate: boundary + precise reason codes
// ===========================================================================
test('SW-376-F1 gate: boundary at evidenceValidUntil, stale/future/missing timing and precise blocker reason codes', () => {
  const state8h = startedRun('8h', T0);

  // Fresh evaluation taken exactly on the evidence-valid-until instant is the
  // last valid instant (the readiness evaluator treats age == max as Enabled).
  let gate = qualificationReadinessGate(state8h, readySnapshot(T0 + 30 * MIN, {
    evidenceValidUntil: iso(T0 + 30 * MIN), evidenceValidUntilMs: T0 + 30 * MIN,
  }), T0 + 30 * MIN);
  assert.equal(gate.ok, true);
  assert.equal(gate.code, 'ready');

  // Anything past that instant (fresh snapshot still claiming unattended ready)
  // is stale.
  gate = qualificationReadinessGate(state8h, readySnapshot(T0 + 30 * MIN + 1, {
    evidenceValidUntil: iso(T0 + 30 * MIN), evidenceValidUntilMs: T0 + 30 * MIN,
  }), T0 + 30 * MIN + 1);
  assert.equal(gate.ok, false);
  assert.equal(gate.reasonCode, 'readiness_stale');
  assert.equal(gate.code, 'readiness_invalid:readiness_stale');

  // A snapshot older than policy.maxReadinessAgeMs is stale.
  gate = qualificationReadinessGate(state8h, readySnapshot(T0 + 1 * MIN), T0 + 7 * MIN);
  assert.equal(gate.ok, false);
  assert.equal(gate.reasonCode, 'readiness_stale');

  // Future-dated / time-missing / missing snapshot all fail closed.
  gate = qualificationReadinessGate(state8h, readySnapshot(T0 + 11 * MIN), T0 + 5 * MIN);
  assert.equal(gate.reasonCode, 'readiness_from_future');
  gate = qualificationReadinessGate(state8h, readySnapshot(T0 + 5 * MIN, { evaluatedAtMs: null, evaluatedAt: null }), T0 + 5 * MIN);
  assert.equal(gate.reasonCode, 'readiness_time_missing');
  gate = qualificationReadinessGate(state8h, null, T0 + 5 * MIN);
  assert.equal(gate.reasonCode, 'readiness_unavailable');
  assert.equal(gate.code, 'readiness_invalid:readiness_unavailable');

  // unattendedAllowed=false wins over the derived stale-evidence code: the
  // persisted reason is the precise blocking check (backup_stale).
  gate = qualificationReadinessGate(state8h, unattendedLostSnapshot(T0 + 35 * MIN), T0 + 35 * MIN);
  assert.equal(gate.ok, false);
  assert.equal(gate.reasonCode, 'backup_stale');
  assert.equal(gate.code, 'readiness_invalid:backup_stale');
  assert.equal(gate.blockerId, 'backup');
  assert.equal(gate.blockerStatus, 'Degraded');
  assert.equal(gate.requiresUnattended, true);

  // A supervised window (30m / 2h) does not require unattendedAllowed ...
  const state30m = startedRun('30m', T0);
  gate = qualificationReadinessGate(state30m, readySnapshot(T0 + 5 * MIN, {
    unattendedAllowed: false,
    unattendedReasonCode: 'required_controls_disabled',
    checks: [{ id: 'SHALL_V7_HARDWARE_ENFORCEMENT', status: 'Disabled', reasonCode: 'flag_disabled', requiredForUnattended: true }],
    overall: {
      supervised: { blockers: [] },
      unattended: { primaryBlocker: { id: 'SHALL_V7_HARDWARE_ENFORCEMENT', status: 'Disabled', reasonCode: 'flag_disabled' } },
    },
  }), T0 + 5 * MIN);
  assert.equal(gate.ok, true, '30m supervised window does not need unattendedAllowed');

  // ... but it does require supervisedReady; a blocked supervised check stops it
  // with that check's own reason code.
  gate = qualificationReadinessGate(state30m, supervisedLostSnapshot(T0 + 5 * MIN), T0 + 5 * MIN);
  assert.equal(gate.ok, false);
  assert.equal(gate.reasonCode, 'identity_unauthenticated');
  assert.equal(gate.code, 'readiness_invalid:identity_unauthenticated');
  assert.equal(gate.blockerId, 'identity');
  assert.equal(gate.blockerStatus, 'Blocked');
});

// ===========================================================================
// F1 — pure tick / observe / resume re-evaluate readiness
// ===========================================================================
test('SW-376-F1 runner: invalid readiness interrupts a running window, never adds active time, never completes; observe/resume are gated', () => {
  let state = startedRun('8h', T0);

  state = tickQualification(state, { at: T0 + 5 * MIN, readiness: readySnapshot(T0 + 5 * MIN) });
  assert.equal(state.status, 'running');
  assert.equal(state.activeMs, 5 * MIN);

  // Backup turns stale at T0+10m: this tick interrupts and the 5m since the
  // last observation is interrupted time, NOT active time.
  state = tickQualification(state, { at: T0 + 10 * MIN, readiness: unattendedLostSnapshot(T0 + 10 * MIN) });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.statusReason, 'readiness_invalid:backup_stale');
  assert.equal(state.interruptionReason, 'readiness_invalid:backup_stale');
  assert.equal(state.activeMs, 5 * MIN);
  assert.equal(state.interruptedMs, 5 * MIN);
  assert.equal(state.wallMs, 10 * MIN);
  assert.equal(state.activeMs + state.pausedMs + state.sleepGapMs + state.interruptedMs, state.wallMs);
  assert.equal(state.readinessInvalidations.length, 1);
  assert.equal(state.readinessInvalidations[0].reasonCode, 'backup_stale');
  assert.equal(state.readinessInvalidations[0].blockerId, 'backup');
  assert.equal(state.completedAt, null);
  assert.ok(state.events.some((event) => event.type === 'readiness_invalid'));
  const tickEvent = [...state.events].reverse().find((event) => event.type === 'tick');
  assert.equal(tickEvent.detail.readiness.ok, false);
  assert.equal(tickEvent.detail.readiness.reasonCode, 'backup_stale');

  // Further ticks while invalid stay interrupted, never add active time and do
  // not spam readinessInvalidations.
  state = tickQualification(state, { at: T0 + 15 * MIN, readiness: unattendedLostSnapshot(T0 + 15 * MIN) });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.activeMs, 5 * MIN);
  assert.equal(state.interruptedMs, 10 * MIN);
  assert.equal(state.readinessInvalidations.length, 1);

  // Observing a checkpoint while readiness is invalid does NOT record it and
  // cannot complete the window.
  state = observeQualificationCheckpoint(state, {
    at: T0 + 60 * MIN, checkpointId: '8h-cp-01', readiness: unattendedLostSnapshot(T0 + 60 * MIN),
  });
  assert.equal(state.status, 'interrupted');
  assert.notEqual(state.checkpoints[0].status, 'observed');
  assert.equal(state.completedAt, null);

  // Resume is refused until readiness is valid, with a precise blocker.
  assert.throws(
    () => resumeQualification(state, { at: T0 + 60 * MIN, readiness: unattendedLostSnapshot(T0 + 60 * MIN) }),
    (error) => error.code === 'resume-blocked'
      && error.details.blockers[0].code === 'backup_stale'
      && error.details.blockers[0].blockerId === 'backup',
  );

  // Fresh readiness restores explicit resume; the interrupted time is not fabricated.
  state = resumeQualification(state, { at: T0 + 60 * MIN, readiness: readySnapshot(T0 + 60 * MIN) });
  assert.equal(state.status, 'checkpoint_due');
  assert.equal(state.activeMs, 5 * MIN);
  state = tickQualification(state, { at: T0 + 65 * MIN, readiness: readySnapshot(T0 + 65 * MIN) });
  assert.equal(state.activeMs, 10 * MIN);
  assert.equal(state.completedAt, null);

  // A runtime tick with no evaluable readiness (null) also fails closed.
  let other = startedRun('8h', T0);
  other = tickQualification(other, { at: T0 + 5 * MIN, readiness: null });
  assert.equal(other.status, 'interrupted');
  assert.equal(other.statusReason, 'readiness_invalid:readiness_unavailable');
  assert.equal(other.activeMs, 0);
  assert.equal(other.interruptedMs, 5 * MIN);

  // Supervised window: supervisedReady=false mid-window also interrupts.
  let supervised = startedRun('30m', T0);
  supervised = tickQualification(supervised, { at: T0 + 5 * MIN, readiness: readySnapshot(T0 + 5 * MIN) });
  supervised = tickQualification(supervised, { at: T0 + 10 * MIN, readiness: supervisedLostSnapshot(T0 + 10 * MIN) });
  assert.equal(supervised.status, 'interrupted');
  assert.equal(supervised.statusReason, 'readiness_invalid:identity_unauthenticated');
  assert.equal(supervised.activeMs, 5 * MIN);

  // Every other time-advancing mutation is gated the same way: the mutation
  // is NOT applied, the elapsed interval becomes interrupted and the window stops.
  let outcomeRun = startedRun('8h', T0);
  outcomeRun = tickQualification(outcomeRun, { at: T0 + 5 * MIN, readiness: readySnapshot(T0 + 5 * MIN) });
  outcomeRun = recordQualificationOutcome(outcomeRun, {
    at: T0 + 10 * MIN, caseId: 'feature', outcome: 'verified', readiness: unattendedLostSnapshot(T0 + 10 * MIN),
  });
  assert.equal(outcomeRun.status, 'interrupted');
  assert.equal(outcomeRun.statusReason, 'readiness_invalid:backup_stale');
  assert.equal(outcomeRun.activeMs, 5 * MIN);
  assert.equal(outcomeRun.interruptedMs, 5 * MIN);
  assert.equal(outcomeRun.outcomes.find((item) => item.caseId === 'feature').outcome, 'pending',
    'an outcome recorded while readiness is invalid is not accepted');

  let pauseRun = startedRun('8h', T0);
  pauseRun = pauseQualification(pauseRun, { at: T0 + 5 * MIN, readiness: unattendedLostSnapshot(T0 + 5 * MIN) });
  assert.equal(pauseRun.status, 'interrupted');
  assert.equal(pauseRun.pausedSinceMs, null, 'pause is not applied when continuing readiness is invalid');
  assert.equal(pauseRun.activeMs, 0);
  assert.equal(pauseRun.interruptedMs, 5 * MIN);
});

// ===========================================================================
// F2 — qualified active intervals are recorded/merged and never include gaps
// ===========================================================================
test('SW-376-F2 runner: qualifiedIntervals track only qualified active time, merge adjacent active spans and exclude pause/gap time', () => {
  let state = startedRun('30m', T0);
  state = tickQualification(state, { at: T0 + 5 * MIN, readiness: readySnapshot(T0 + 5 * MIN) });
  state = tickQualification(state, { at: T0 + 10 * MIN, readiness: readySnapshot(T0 + 10 * MIN) });
  assert.equal(state.qualifiedIntervals.length, 1, 'adjacent active ticks merge into one interval');
  state = pauseQualification(state, { at: T0 + 12 * MIN });
  assert.equal(state.pausedSinceMs, T0 + 12 * MIN);
  assert.equal(state.activeMs, 12 * MIN);
  assert.equal(state.qualifiedIntervals.length, 1);
  assert.deepEqual(
    [state.qualifiedIntervals[0].startedAtMs, state.qualifiedIntervals[0].endedAtMs],
    [T0, T0 + 12 * MIN],
  );

  // 15m paused, resume at +27m, then active again at +30m.
  state = tickQualification(state, { at: T0 + 27 * MIN });
  state = resumeQualification(state, { at: T0 + 27 * MIN });
  state = tickQualification(state, { at: T0 + 30 * MIN, readiness: readySnapshot(T0 + 30 * MIN) });
  assert.equal(state.activeMs, 15 * MIN);
  assert.equal(state.qualifiedIntervals.length, 2, 'paused time is not part of any qualified interval');
  assert.deepEqual(
    state.qualifiedIntervals.map((segment) => [segment.startedAtMs, segment.endedAtMs]),
    [[T0, T0 + 12 * MIN], [T0 + 27 * MIN, T0 + 30 * MIN]],
  );

  // A 10m silence is an observation gap: no qualified interval is added.
  state = tickQualification(state, { at: T0 + 40 * MIN, readiness: readySnapshot(T0 + 40 * MIN) });
  assert.equal(state.status, 'interrupted');
  assert.equal(state.sleepGapMs, 10 * MIN);
  assert.equal(state.activeMs, 15 * MIN);
  assert.equal(state.qualifiedIntervals.length, 2);

  const intervalTotal = state.qualifiedIntervals
    .reduce((total, segment) => total + (segment.endedAtMs - segment.startedAtMs), 0);
  assert.equal(intervalTotal, state.activeMs, 'qualified intervals sum exactly to activeMs');
  assert.equal(state.events.some((event) => event.type === 'readiness_invalid'), false);
});

// ===========================================================================
// F2 — runtime accounting: union of overlapping completed intervals
// ===========================================================================
test('SW-376-F2 runtime: two overlapping completed 30m windows are unioned (40m for starts 10m apart), a paused window credits only its 30m active time', () => {
  const { db, clock, runtime } = makeRuntime();
  const { create, start, tick, observe, advance } = runtimeHelpers({ runtime, clock });
  try {
    // Plan A starts at T0, plan B at T0+10m (partial overlap of 20m).
    create('qr_sw381_overlap_a'); start('qr_sw381_overlap_a');
    advance(T0 + 5 * MIN); tick('qr_sw381_overlap_a');
    advance(T0 + 10 * MIN); tick('qr_sw381_overlap_a');
    observe('qr_sw381_overlap_a', '30m-cp-01');
    create('qr_sw381_overlap_b'); start('qr_sw381_overlap_b');

    advance(T0 + 15 * MIN); tick('qr_sw381_overlap_a'); tick('qr_sw381_overlap_b');
    advance(T0 + 20 * MIN); tick('qr_sw381_overlap_a'); tick('qr_sw381_overlap_b');
    observe('qr_sw381_overlap_a', '30m-cp-02');
    observe('qr_sw381_overlap_b', '30m-cp-01');

    advance(T0 + 25 * MIN); tick('qr_sw381_overlap_a'); tick('qr_sw381_overlap_b');
    advance(T0 + 30 * MIN); tick('qr_sw381_overlap_a'); tick('qr_sw381_overlap_b');
    let a = observe('qr_sw381_overlap_a', '30m-cp-03');
    assert.equal(a.plan.status, 'completed', 'A completes at T0+30m on 30m of active time');
    observe('qr_sw381_overlap_b', '30m-cp-02');

    advance(T0 + 35 * MIN); tick('qr_sw381_overlap_b');
    advance(T0 + 40 * MIN); tick('qr_sw381_overlap_b');
    let b = observe('qr_sw381_overlap_b', '30m-cp-03');
    assert.equal(b.plan.status, 'completed', 'B completes at T0+40m');
    assert.equal(b.plan.qualificationDays, 30 * MIN / DAY, 'a single completed plan still reports its own window duration');

    let status = runtime.status();
    assert.equal(status.qualificationAccounting.completedRuns, 2);
    assert.equal(status.qualificationAccounting.method, 'qualified_interval_union');
    assert.equal(status.qualificationAccounting.completedDurationMs, 60 * MIN);
    assert.equal(status.qualificationAccounting.completedWindowMs, 40 * MIN,
      'union of [T0,T0+30m] and [T0+10m,T0+40m] is 40m, never 60m');
    assert.equal(status.qualificationAccounting.overlapDedupedMs, 20 * MIN);
    assert.equal(status.qualificationDays, 40 * MIN / DAY);

    // Plan C: a paused 30m window (wall 45m, active 30m) must credit only its
    // 30m of qualified active time, not its 45m wall span.
    const S = T0 + 60 * MIN;
    advance(S); create('qr_sw381_paused_c'); start('qr_sw381_paused_c');
    advance(S + 5 * MIN); tick('qr_sw381_paused_c');
    advance(S + 10 * MIN); tick('qr_sw381_paused_c');
    observe('qr_sw381_paused_c', '30m-cp-01');
    advance(S + 12 * MIN); runtime.pause({ runId: 'qr_sw381_paused_c', reason: 'fixture pause', readiness: readySnapshot(S + 12 * MIN) });
    advance(S + 27 * MIN); runtime.resume({ runId: 'qr_sw381_paused_c', readiness: readySnapshot(S + 27 * MIN) });
    advance(S + 30 * MIN); tick('qr_sw381_paused_c');
    observe('qr_sw381_paused_c', '30m-cp-02');
    advance(S + 35 * MIN); tick('qr_sw381_paused_c');
    advance(S + 40 * MIN); tick('qr_sw381_paused_c');
    observe('qr_sw381_paused_c', '30m-cp-03');
    advance(S + 45 * MIN); tick('qr_sw381_paused_c');
    let c = runtime.getPlan('qr_sw381_paused_c');
    assert.equal(c.plan.status, 'completed');
    assert.equal(c.summary.elapsed.wallMs, 45 * MIN);
    assert.equal(c.summary.elapsed.activeMs, 30 * MIN);
    assert.equal(c.summary.elapsed.pausedMs, 15 * MIN);

    status = runtime.status();
    assert.equal(status.qualificationAccounting.completedRuns, 3);
    assert.equal(status.qualificationAccounting.completedDurationMs, 90 * MIN);
    assert.equal(status.qualificationAccounting.completedWindowMs, 70 * MIN,
      '40m overlap union + 30m paused plan active time = 70m');
    assert.equal(status.qualificationAccounting.overlapDedupedMs, 20 * MIN);
    assert.equal(status.qualificationDays, 70 * MIN / DAY);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

// ===========================================================================
// F3 — runtime pause after silence gap commits the gap; resume works next
// ===========================================================================
test('SW-376-F3 runtime: pause after >5m silence returns the persisted interrupted snapshot (gap committed), then resume works directly', () => {
  const { db, clock, runtime } = makeRuntime();
  const { create, start, tick, advance } = runtimeHelpers({ runtime, clock });
  try {
    create('qr_sw381_pausegap'); start('qr_sw381_pausegap');
    advance(T0 + 4 * MIN); tick('qr_sw381_pausegap');

    // 8m since last observation (>5m policy gap) at T0+12m: pause must not
    // throw away the detected interruption.
    advance(T0 + 12 * MIN);
    const paused = runtime.pause({ runId: 'qr_sw381_pausegap', actor: OWNER });
    assert.equal(paused.plan.status, 'interrupted');
    assert.equal(paused.plan.statusReason, 'observation_gap');
    assert.equal(paused.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(paused.summary.elapsed.sleepGapMs, 8 * MIN);
    assert.equal(paused.summary.elapsed.accountingHolds, true);
    assert.equal(paused.summary.sleepGaps.count, 1);
    assert.equal(paused.snapshot.sleepGaps[0].source, 'observation_gap');

    // The state was really persisted: a reread shows the same interrupted run.
    const reread = runtime.getPlan('qr_sw381_pausegap');
    assert.equal(reread.plan.status, 'interrupted');
    assert.equal(reread.snapshot.sleepGaps.length, 1);

    // Resume works next — no dead-end 409 invalid-state; fresh readiness is
    // passed by the runtime HTTP route and checked by the pure core.
    const resumed = runtime.resume({ runId: 'qr_sw381_pausegap', readiness: readySnapshot(T0 + 12 * MIN) });
    assert.equal(resumed.plan.status, 'checkpoint_due');
    assert.equal(resumed.summary.elapsed.activeMs, 4 * MIN);
    assert.equal(resumed.summary.elapsed.sleepGapMs, 8 * MIN);
    assert.equal(resumed.summary.elapsed.interruptedMs, 0);

    // Resume itself is gated on fresh readiness too.
    runtime.pause({ runId: 'qr_sw381_pausegap', readiness: readySnapshot(T0 + 12 * MIN) });
    assert.throws(
      () => runtime.resume({ runId: 'qr_sw381_pausegap', readiness: unattendedLostSnapshot(T0 + 12 * MIN) }),
      (error) => error.code === 'resume-blocked',
    );
    const stillPaused = runtime.getPlan('qr_sw381_pausegap');
    assert.equal(stillPaused.plan.status, 'paused', 'a refused resume changes nothing');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});
