import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMissionControl,
  buildMorningReport,
  buildNotificationPlan,
  redactMissionControlText,
  redactMissionControlData,
  missionControlStableStringify,
  missionControlStepLink,
  missionControlGoalLink,
  MissionControlError,
  MISSION_CONTROL_SCHEMA,
  MORNING_REPORT_SCHEMA,
  MISSION_CONTROL_NOTIFICATION_SCHEMA,
  MISSION_CONTROL_NOTIFICATION_STATE_SCHEMA,
  MISSION_CONTROL_LOCK_SCREEN_COPY,
} from '../src/missionControl.js';

const NOW = Date.parse('2026-12-22T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const VIEWER = { id: 'mohamed', accountId: 'acct-1' };
const allowAll = () => true;

function goal(over = {}) {
  return {
    id: 'goal-1',
    workspaceId: 'ws-1',
    projectId: 'p-1',
    title: 'Ship Mission Control',
    state: 'active',
    priority: 'high',
    ownerId: 'mohamed',
    createdAt: iso(NOW - 2 * DAY),
    updatedAt: iso(NOW - 10 * MIN),
    criteria: [
      {
        id: 'crit-1', text: 'Tests pass', weight: 3, status: 'verified',
        verifiedAt: iso(NOW - 20 * MIN), evidenceId: 'ev-1',
      },
      {
        id: 'crit-2', text: 'Review', weight: 1, status: 'in_progress',
        updatedAt: iso(NOW - 10 * MIN),
      },
    ],
    ...over,
  };
}

function simpleGoal(id, over = {}) {
  return goal({
    id,
    criteria: [{
      id: `${id}-c1`, text: 'Acceptance check', weight: 1, status: 'verified',
      verifiedAt: iso(NOW - 5 * MIN),
    }],
    ...over,
  });
}

function snapshot(over = {}) {
  return {
    workspaces: [
      { id: 'ws-1', name: 'Home', accountId: 'acct-1' },
      { id: 'ws-2', name: 'Clinic', accountId: 'acct-1' },
    ],
    projects: [
      { id: 'p-1', workspaceId: 'ws-1', name: 'Control Center', accountId: 'acct-1' },
      { id: 'p-2', workspaceId: 'ws-1', name: 'Docs', accountId: 'acct-1' },
      { id: 'p-3', workspaceId: 'ws-2', name: 'Clinic App', accountId: 'acct-1' },
    ],
    goals: [goal()],
    runs: [],
    steps: [],
    evidence: [],
    events: [],
    approvals: [],
    costs: [],
    inFlightActions: [],
    connectivity: { online: true, checkedAt: iso(NOW) },
    ...over,
  };
}

function build(snap, extra = {}) {
  return buildMissionControl(snap, { now: NOW, viewer: VIEWER, authorize: allowAll, ...extra });
}

function report(snap, extra = {}) {
  return buildMorningReport(snap, { now: NOW, viewer: VIEWER, authorize: allowAll, ...extra });
}

function plan(snap, extra = {}) {
  return buildNotificationPlan(snap, { now: NOW, viewer: VIEWER, authorize: allowAll, ...extra });
}

function code(expected) {
  return (error) => {
    assert.ok(error instanceof MissionControlError, `expected MissionControlError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, expected);
    return true;
  };
}

// ---------------------------------------------------------------------------
// Verified progress
// ---------------------------------------------------------------------------

test('verified percentage is weighted verified work over approved weight and never elapsed time', () => {
  const measured = goal({
    id: 'g-measured',
    startedAt: iso(NOW - 300 * DAY),
    elapsedMs: 999_999_999,
    progress: { percent: 99, measuring: true, verifiedWeight: 999, totalWeight: 1000 },
    criteria: [
      { id: 'c-verified', text: 'Verified', weight: 3, status: 'verified', verifiedAt: iso(NOW - 5 * MIN) },
      { id: 'c-failed', text: 'Failed', weight: 1, status: 'failed', updatedAt: iso(NOW - 5 * MIN) },
      { id: 'c-skipped', text: 'Skipped', weight: 1, status: 'skipped', updatedAt: iso(NOW - 5 * MIN) },
      { id: 'c-progress', text: 'In progress', weight: 2, status: 'in_progress' },
      { id: 'c-waived', text: 'Waived', weight: 10, status: 'waived' },
      { id: 'c-removed', text: 'Removed from scope', weight: 10, status: 'verified', scopeState: 'removed' },
      { id: 'c-cancelled', text: 'Canceled', weight: 10, status: 'cancelled' },
    ],
  });
  const out = build(snapshot({ goals: [measured] }));
  const row = out.rows[0];

  assert.equal(row.verifiedPercent, 42.86);
  assert.deepEqual(row.progress, {
    measuring: true, percent: 42.86, verifiedWeight: 3, totalWeight: 7,
    verifiedCriteria: 1, criteriaTotal: 7, inScopeCriteria: 4,
    excludedCriteria: 3, failedCriteria: 1, skippedCriteria: 1, scopeChanged: true,
  });
  assert.equal(row.criteria.length, 7);
  for (const status of ['verified', 'failed', 'skipped', 'in_progress', 'waived', 'cancelled']) {
    assert.ok(row.criteria.some((criterion) => criterion.status === status), `status ${status} stays visible`);
  }
  const removed = row.criteria.find((criterion) => criterion.id === 'c-removed');
  assert.equal(removed.status, 'verified');
  assert.equal(removed.included, false);
  assert.equal(removed.verified, false);
  const waived = row.criteria.find((criterion) => criterion.id === 'c-waived');
  assert.equal(waived.included, false);
});

test('a goal without approved weighted criteria is not measurable and never reports zero or elapsed-based progress', () => {
  const noCriteria = goal({
    id: 'g-empty', state: 'active', criteria: [], startedAt: iso(NOW - 500 * DAY),
    elapsedMs: 123456789, progress: { percent: 100 }, updatedAt: iso(NOW - 5 * MIN),
  });
  const allWaived = goal({
    id: 'g-waived', criteria: [
      { id: 'c-waived', text: 'Waived', weight: 5, status: 'waived' },
      { id: 'c-removed', text: 'Removed', weight: 5, status: 'removed', scopeState: 'removed' },
    ],
  });
  const measured = goal({ id: 'g-measured' });
  const out = build(snapshot({ goals: [noCriteria, allWaived, measured] }));
  const empty = out.rows.find((row) => row.id === 'g-empty');
  const waived = out.rows.find((row) => row.id === 'g-waived');
  const real = out.rows.find((row) => row.id === 'g-measured');

  assert.equal(empty.verifiedPercent, null);
  assert.equal(empty.progress.measuring, false);
  assert.equal(empty.progress.percent, null);
  assert.equal(empty.progress.totalWeight, 0);
  assert.equal(waived.progress.measuring, false);
  assert.equal(waived.verifiedPercent, null);
  assert.equal(waived.criteria.length, 2);
  assert.equal(waived.progress.excludedCriteria, 2);
  assert.equal(real.verifiedPercent, 75);
  assert.equal(out.summary.rowCount, 3);
  assert.equal(out.summary.measuringRows, 1);
  assert.equal(out.summary.unmeasuredRows, 2);
  assert.equal(out.summary.totalWeight, 4);
  assert.equal(out.summary.verifiedWeight, 3);
  assert.equal(out.summary.verifiedPercent, 75);
});

test('weighted summary totals across measurable goals only', () => {
  const a = goal({
    id: 'g-a',
    criteria: [
      { id: 'a1', text: 'A verified', weight: 3, status: 'verified', verifiedAt: iso(NOW - 10 * MIN) },
      { id: 'a2', text: 'A open', weight: 1, status: 'in_progress' },
    ],
  });
  const b = goal({
    id: 'g-b', title: 'Second goal', projectId: 'p-2',
    criteria: [
      { id: 'b1', text: 'B verified', weight: 2, status: 'verified', verifiedAt: iso(NOW - 10 * MIN) },
      { id: 'b2', text: 'B failed', weight: 1, status: 'failed' },
    ],
  });
  const unmeasured = goal({ id: 'g-c', criteria: [] });
  const out = build(snapshot({ goals: [a, b, unmeasured] }));
  assert.equal(out.summary.verifiedWeight, 5);
  assert.equal(out.summary.totalWeight, 7);
  assert.equal(out.summary.verifiedPercent, Math.round((5 / 7) * 10000) / 100);
  assert.equal(out.summary.verifiedPercent, 71.43);
  assert.equal(out.summary.criteriaVerified, 2);
  assert.equal(out.summary.failedCriteria, 1);
  assert.equal(out.summary.measuringRows, 2);
  assert.equal(out.summary.unmeasuredRows, 1);
  assert.equal(out.summary.rowCount, 3);
});

// ---------------------------------------------------------------------------
// Row fields, agents, ETA, spend, offline/stale, filters
// ---------------------------------------------------------------------------

test('row carries workspace, project, goal, running agents, current task, activity, blocker and next action', () => {
  const g = goal({
    title: 'Ship V7 Mission Control', state: 'blocked', priority: 'critical',
    updatedAt: iso(NOW - 8 * MIN),
    blocker: 'Waiting for review',
    nextAction: { text: 'Resolve review comments', stepId: 'step-2' },
  });
  const steps = [
    { id: 'step-1', goalId: 'goal-1', title: 'Implement builder', status: 'running', startedAt: iso(NOW - 30 * MIN), updatedAt: iso(NOW - 4 * MIN) },
    { id: 'step-2', goalId: 'goal-1', title: 'Review', status: 'blocked', blocker: 'Awaiting reviewer', updatedAt: iso(NOW - 2 * MIN) },
    { id: 'step-3', goalId: 'goal-1', title: 'Merge', status: 'pending' },
  ];
  const runs = [
    { id: 'run-builder', goalId: 'goal-1', agentId: 'agent-a', agentName: 'Builder', status: 'running', currentStepId: 'step-1', startedAt: iso(NOW - 30 * MIN), lastActivityAt: iso(NOW - 4 * MIN) },
    { id: 'run-reviewer', goalId: 'goal-1', agentId: 'agent-b', name: 'Reviewer', status: 'executing', currentStepId: 'step-2', startedAt: iso(NOW - 20 * MIN), lastActivityAt: iso(NOW - 2 * MIN) },
    { id: 'run-finished', goalId: 'goal-1', agentId: 'agent-c', name: 'Finished agent', status: 'completed', lastActivityAt: iso(NOW - 1 * MIN) },
    { id: 'run-queued', goalId: 'goal-1', agentId: 'agent-d', name: 'Queued agent', status: 'queued', lastActivityAt: iso(NOW - 1 * MIN) },
  ];
  const out = build(snapshot({ goals: [g], steps, runs }));
  const row = out.rows[0];

  assert.equal(row.workspaceId, 'ws-1');
  assert.equal(row.workspaceName, 'Home');
  assert.equal(row.projectId, 'p-1');
  assert.equal(row.projectName, 'Control Center');
  assert.equal(row.goalId, 'goal-1');
  assert.equal(row.goalTitle, 'Ship V7 Mission Control');
  assert.equal(row.goal.state, 'blocked');
  assert.equal(row.goal.priority, 'critical');
  assert.equal(row.state, 'blocked');
  assert.equal(row.stateLabel, 'Blocked');
  assert.deepEqual(row.runningAgents.map((agent) => agent.name), ['Reviewer', 'Builder']);
  assert.equal(row.runningAgentCount, 2);
  assert.equal(row.runningAgents[0].status, 'running');
  assert.equal(row.currentTask, 'Review');
  assert.equal(row.currentTaskId, 'step-2');
  assert.equal(row.lastActivityAt, iso(NOW - 2 * MIN));
  assert.equal(row.blocker, 'Waiting for review');
  assert.equal(row.nextAction, 'Resolve review comments');
  assert.equal(row.nextActionStepId, 'step-2');
  assert.equal(row.stale, false);
  assert.equal(row.offline, false);
  assert.equal(row.link, missionControlGoalLink('goal-1'));
  assert.equal(row.eta, null);
  assert.equal(row.etaReason, 'no_measurement');
});

test('blocker and next action are derived from authorized blocked work or a pending owner decision', () => {
  const g = goal({
    state: 'needs_action', blocker: undefined, nextAction: undefined,
    updatedAt: iso(NOW - 10 * MIN),
  });
  const steps = [
    { id: 'step-blocked', goalId: 'goal-1', title: 'Deploy', status: 'blocked', blocker: 'Approval needed', updatedAt: iso(NOW - 5 * MIN) },
  ];
  const approvals = [{
    id: 'dec-1', goalId: 'goal-1', stepId: 'step-blocked', title: 'Approve deploy',
    status: 'pending', urgency: 'high', expiresAt: iso(NOW + 2 * HOUR),
  }];
  const out = build(snapshot({ goals: [g], steps, approvals }));
  const row = out.rows[0];
  assert.equal(row.blocker, 'Approval needed');
  assert.equal(row.blockerStepId, 'step-blocked');
  assert.equal(row.nextAction, 'Owner decision: Approve deploy');
  assert.equal(row.nextActionStepId, 'step-blocked');
  assert.equal(row.needsAction, true);
  assert.deepEqual(row.needsActionReasons, ['state', 'owner_decision']);
  assert.equal(row.pendingDecisionCount, 1);
});

test('ETA ranges and confidence appear only with fresh measured samples', () => {
  const criterion = [{ id: 'c1', text: 'Open step', weight: 1, status: 'in_progress' }];
  const base = {
    basis: 'measured', sampleCount: 3, measuredAt: iso(NOW - 30 * MIN),
    earliestAt: iso(NOW + HOUR), latestAt: iso(NOW + 2 * HOUR), confidence: 'high',
  };
  const cases = [
    goal({ id: 'g-none', eta: undefined, criteria: criterion }),
    goal({ id: 'g-manual', eta: { ...base, basis: 'manual' }, criteria: criterion }),
    goal({ id: 'g-nosamples', eta: { ...base, sampleCount: 0 }, criteria: criterion }),
    goal({ id: 'g-low', eta: base, criteria: criterion }),
    goal({ id: 'g-high', eta: { ...base, sampleCount: 25, confidence: 'high' }, criteria: criterion }),
    goal({ id: 'g-stale', eta: { ...base, measuredAt: iso(NOW - 25 * HOUR) }, criteria: criterion }),
    goal({
      id: 'g-elapsed',
      eta: { ...base, earliestAt: iso(NOW - 3 * HOUR), latestAt: iso(NOW - 1 * MIN) },
      criteria: criterion,
    }),
    goal({ id: 'g-terminal', state: 'completed', eta: base, criteria: criterion, completedAt: iso(NOW - 5 * MIN) }),
  ];
  const out = build(snapshot({ goals: cases }));
  const byId = (id) => out.rows.find((item) => item.id === id);
  assert.equal(byId('g-none').eta, null);
  assert.equal(byId('g-none').etaReason, 'no_measurement');
  assert.equal(byId('g-manual').eta, null);
  assert.equal(byId('g-manual').etaReason, 'not_measured');
  assert.equal(byId('g-nosamples').eta, null);
  assert.equal(byId('g-nosamples').etaReason, 'insufficient_samples');
  assert.equal(byId('g-stale').eta, null);
  assert.equal(byId('g-stale').etaReason, 'stale_measurement');
  assert.equal(byId('g-elapsed').eta, null);
  assert.equal(byId('g-elapsed').etaReason, 'eta_elapsed');
  assert.equal(byId('g-terminal').eta, null);
  assert.equal(byId('g-terminal').etaReason, 'goal_terminal');

  const lowEta = byId('g-low').eta;
  assert.equal(lowEta.basis, 'measured');
  assert.equal(lowEta.sampleCount, 3);
  assert.equal(lowEta.confidence, 'low'); // confidence is capped by measured sample count
  assert.equal(lowEta.earliestAt, iso(NOW + HOUR));
  assert.equal(lowEta.latestAt, iso(NOW + 2 * HOUR));
  assert.equal(byId('g-high').eta.confidence, 'high');
  assert.equal(byId('g-high').eta.sampleCount, 25);
});

test('spend is grouped by currency; unknown is never zero and incomplete totals say so', () => {
  const costs = [
    { id: 'cost-1', goalId: 'goal-1', kind: 'measured', amountMinor: 150, currency: 'usd', at: iso(NOW - HOUR) },
    { id: 'cost-2', goalId: 'goal-1', kind: 'estimated', amountMinor: 30, currency: 'USD', at: iso(NOW - HOUR) },
    { id: 'cost-3', goalId: 'goal-1', kind: 'included', amountMinor: 0, currency: 'USD', at: iso(NOW - HOUR) },
    { id: 'cost-4', goalId: 'goal-1', kind: 'unknown', amountMinor: null, currency: 'USD', at: iso(NOW - HOUR) },
    { id: 'cost-5', goalId: 'goal-1', kind: 'actual', amountMinor: 100, currency: 'EUR', at: iso(NOW - HOUR) },
  ];
  const out = build(snapshot({ costs }));
  const spend = out.rows[0].spend;
  assert.equal(spend.complete, false);
  assert.equal(spend.unknownCount, 1);
  assert.equal(spend.recordCount, 5);
  assert.deepEqual(spend.currencies.map((item) => item.currency), ['EUR', 'USD']);
  const usd = spend.currencies.find((item) => item.currency === 'USD');
  assert.deepEqual(usd, {
    currency: 'USD', measuredMinor: 150, estimatedMinor: 30, includedMinor: 0,
    unknownCount: 1, unknownAmountMinor: null, knownTotalMinor: 180, recordCount: 4, complete: false,
  });
  const eur = spend.currencies.find((item) => item.currency === 'EUR');
  assert.equal(eur.measuredMinor, 100);
  assert.equal(eur.complete, true);
  assert.equal(eur.knownTotalMinor, 100);
  assert.deepEqual(out.summary.spend, spend);
  assert.equal(Object.hasOwn(usd, 'unknownAmountMinor'), true);
  assert.equal(usd.unknownAmountMinor, null);
});

test('offline and stale indicators are honest and separated', () => {
  const staleCriteria = [];
  const recent = goal({ id: 'g-recent', criteria: staleCriteria, updatedAt: iso(NOW - 5 * MIN) });
  const old = goal({ id: 'g-old', criteria: staleCriteria, updatedAt: iso(NOW - 20 * MIN) });
  const never = goal({
    id: 'g-never', criteria: [], createdAt: undefined, updatedAt: undefined, lastActivityAt: undefined,
    completedAt: undefined,
  });
  const hostOff = snapshot({ goals: [recent], connectivity: { online: false, checkedAt: iso(NOW) } });
  const hostOut = build(hostOff);
  assert.equal(hostOut.connectivity.online, false);
  assert.equal(hostOut.rows[0].offline, true);
  assert.equal(hostOut.rows[0].offlineSource, 'host');
  assert.equal(hostOut.rows[0].stale, false);
  assert.equal(hostOut.summary.offlineRows, 1);

  const goalOff = build(snapshot({ goals: [goal({ ...recent, offline: true })] }));
  assert.equal(goalOff.rows[0].offline, true);
  assert.equal(goalOff.rows[0].offlineSource, 'goal');

  const staleOut = build(snapshot({ goals: [old] }));
  assert.equal(staleOut.rows[0].stale, true);
  assert.equal(staleOut.rows[0].staleReason, 'activity_older_than_threshold');
  assert.ok(staleOut.rows[0].dataAgeMs >= 20 * MIN);
  assert.equal(staleOut.summary.staleRows, 1);

  const neverOut = build(snapshot({ goals: [never] }));
  assert.equal(neverOut.rows[0].lastActivityAt, null);
  assert.equal(neverOut.rows[0].stale, true);
  assert.equal(neverOut.rows[0].staleReason, 'no_activity_recorded');
  assert.equal(neverOut.rows[0].dataAgeMs, null);

  const relaxed = build(snapshot({ goals: [old] }), { staleAfterMs: 30 * MIN });
  assert.equal(relaxed.rows[0].stale, false);
});

test('filters cover workspace, project, agent, time, state, priority and needs-action', () => {
  const g1 = goal({
    id: 'g1', workspaceId: 'ws-1', projectId: 'p-1', priority: 'high', state: 'active',
    updatedAt: iso(NOW - 10 * MIN),
    criteria: [{ id: 'g1-c1', text: 'A', weight: 1, status: 'verified', verifiedAt: iso(NOW - 10 * MIN) }],
  });
  const g2 = goal({
    id: 'g2', workspaceId: 'ws-1', projectId: 'p-2', priority: 'low', state: 'blocked',
    updatedAt: iso(NOW - 2 * HOUR),
    criteria: [{ id: 'g2-c1', text: 'B', weight: 1, status: 'in_progress', updatedAt: iso(NOW - 2 * HOUR) }],
  });
  const g3 = goal({
    id: 'g3', workspaceId: 'ws-2', projectId: 'p-3', priority: 'critical', state: 'needs_action',
    updatedAt: iso(NOW - 30 * MIN),
    criteria: [{ id: 'g3-c1', text: 'C', weight: 1, status: 'verified', verifiedAt: iso(NOW - 30 * MIN) }],
  });
  const g4 = goal({
    id: 'g4', workspaceId: 'ws-2', projectId: 'p-3', priority: 'normal', state: 'completed',
    updatedAt: iso(NOW - 40 * MIN), completedAt: iso(NOW - 40 * MIN),
    criteria: [{ id: 'g4-c1', text: 'D', weight: 1, status: 'verified', verifiedAt: iso(NOW - 40 * MIN) }],
  });
  const runs = [
    { id: 'run-1', goalId: 'g1', agentId: 'agent-a', agentName: 'Alpha', status: 'running', lastActivityAt: iso(NOW - 10 * MIN) },
    { id: 'run-2', goalId: 'g2', agentId: 'agent-b', agentName: 'Beta', status: 'running', lastActivityAt: iso(NOW - 2 * HOUR) },
  ];
  const snap = snapshot({ goals: [g1, g2, g3, g4], runs });
  const ids = (filters) => build(snap, { filters }).rows.map((row) => row.id);

  assert.deepEqual(ids({ workspaceId: 'ws-1' }), ['g1', 'g2']);
  assert.deepEqual(ids({ workspaceIds: ['ws-2'] }), ['g3', 'g4']);
  assert.deepEqual(ids({ projectId: 'p-2' }), ['g2']);
  assert.deepEqual(ids({ agent: 'alpha' }), ['g1']);
  assert.deepEqual(ids({ agentIds: ['BETA'] }), ['g2']);
  assert.deepEqual(ids({ state: 'blocked' }), ['g2']);
  assert.deepEqual(ids({ state: 'needs-action' }), ['g3']);
  assert.deepEqual(ids({ states: ['completed', 'active'] }), ['g1', 'g4']);
  assert.deepEqual(ids({ priority: 'critical' }), ['g3']);
  assert.deepEqual(ids({ priorities: ['low', 'normal'] }), ['g4', 'g2']);
  assert.deepEqual(ids({ needsAction: true }), ['g3']);
  assert.deepEqual(ids({ needs_action: false }), ['g1', 'g4', 'g2']);
  assert.deepEqual(ids({ from: iso(NOW - 30 * MIN), to: iso(NOW) }), ['g3', 'g1']);
  assert.deepEqual(ids({ time: { from: iso(NOW - 30 * MIN) } }), ['g3', 'g1']);
  assert.deepEqual(ids({ workspaceId: 'ws-2', state: 'completed' }), ['g4']);
  assert.deepEqual(ids({ workspaceId: 'does-not-exist' }), []);

  const echoed = build(snap, { filters: { workspaceId: 'ws-1', state: 'blocked', agent: 'Beta', needsAction: false, from: iso(NOW - 3 * HOUR) } });
  assert.deepEqual(echoed.filters, {
    workspaceIds: ['ws-1'], projectIds: null, agentIds: ['beta'], states: ['blocked'],
    priorities: null, needsAction: false, from: iso(NOW - 3 * HOUR), to: null,
  });
  assert.equal(echoed.summary.rowCount, 1);
  assert.equal(echoed.rows[0].id, 'g2');
  assert.throws(() => build(snap, { filters: { unknown: true } }), code('missionControl/invalid-filter'));
  assert.throws(() => build(snap, { filters: { state: 'mystery' } }), code('missionControl/invalid-filter'));
  assert.throws(() => build(snap, { filters: { needsAction: 'yes' } }), code('missionControl/invalid-filter'));
});

// ---------------------------------------------------------------------------
// Summary, authorization and isolation
// ---------------------------------------------------------------------------

test('summary is computed only from authorized visible rows and reflected filters', () => {
  const a = goal({
    id: 'g-a', state: 'active', criteria: [
      { id: 'a1', text: 'A', weight: 3, status: 'verified', verifiedAt: iso(NOW - 5 * MIN) },
      { id: 'a2', text: 'A2', weight: 1, status: 'in_progress' },
    ],
  });
  const b = simpleGoal('g-b', {
    state: 'blocked', priority: 'critical',
    criteria: [
      { id: 'b1', text: 'B', weight: 2, status: 'verified', verifiedAt: iso(NOW - 5 * MIN) },
      { id: 'b2', text: 'B2', weight: 1, status: 'in_progress' },
    ],
  });
  const c = goal({ id: 'g-c', state: 'waiting', criteria: [] });
  const d = goal({
    id: 'g-d', state: 'completed', projectId: 'p-2', completedAt: iso(NOW - 10 * MIN),
    updatedAt: iso(NOW - 10 * MIN),
    criteria: [{ id: 'd1', text: 'D', weight: 2, status: 'verified', verifiedAt: iso(NOW - 10 * MIN) }],
  });
  const runs = [
    { id: 'run-a', goalId: 'g-a', agentId: 'agent-a', agentName: 'Alpha', status: 'running', lastActivityAt: iso(NOW - 5 * MIN) },
  ];
  const approvals = [{
    id: 'dec-b', goalId: 'g-b', stepId: 'b1', title: 'Approve B', status: 'pending',
    urgency: 'high', expiresAt: iso(NOW + 4 * HOUR),
  }];
  const out = build(snapshot({ goals: [a, b, c, d], runs, approvals }));
  const summary = out.summary;

  assert.equal(summary.rowCount, 4);
  assert.equal(summary.byState.active, 1);
  assert.equal(summary.byState.blocked, 1);
  assert.equal(summary.byState.waiting, 1);
  assert.equal(summary.byState.completed, 1);
  assert.equal(summary.byPriority.critical, 1);
  assert.equal(summary.runningAgentCount, 1);
  assert.equal(summary.pendingOwnerDecisions, 1);
  assert.equal(summary.rowsNeedingAction, 1);
  assert.equal(summary.completedGoals, 1);
  assert.equal(summary.fullyVerifiedGoals, 1);
  assert.equal(summary.measuringRows, 3);
  assert.equal(summary.unmeasuredRows, 1);
  assert.equal(summary.criteriaVerified, 3);
  assert.equal(summary.criteriaTotal, 5);
  assert.equal(summary.inScopeCriteria, 5);
  assert.equal(summary.failedCriteria, 0);
  assert.equal(summary.verifiedWeight, 7);
  assert.equal(summary.totalWeight, 9);
  assert.equal(summary.verifiedPercent, 77.78);
  assert.equal(summary.pendingOwnerDecisions <= 1, true);
  assert.equal(out.rows.find((row) => row.id === 'g-b').needsAction, true);
  assert.equal(out.rows.find((row) => row.id === 'g-b').pendingDecisionCount, 1);
  assert.equal(out.rows.find((row) => row.id === 'g-c').verifiedPercent, null);

  const filtered = build(snapshot({ goals: [a, b, c, d], runs, approvals }), { filters: { state: 'active' } });
  assert.equal(filtered.summary.rowCount, 1);
  assert.equal(filtered.summary.verifiedWeight, 3);
  assert.equal(filtered.summary.totalWeight, 4);
  assert.equal(filtered.summary.verifiedPercent, 75);
  assert.equal(filtered.summary.pendingOwnerDecisions, 0);
});

test('authorization allow-lists and the injected authorize hook are both fail-closed', () => {
  const visible = simpleGoal('goal-visible');
  const hidden = simpleGoal('goal-hidden', {
    workspaceId: 'ws-2', projectId: 'p-3', title: 'PRIVATE_GOAL_TITLE',
    criteria: [{ id: 'hidden-c1', text: 'PRIVATE_CRITERION', weight: 1, status: 'verified' }],
  });
  const snap = snapshot({
    goals: [visible, hidden],
    costs: [
      { id: 'cost-visible', goalId: 'goal-visible', kind: 'measured', amountMinor: 10, currency: 'USD', at: iso(NOW - 5 * MIN) },
      { id: 'cost-hidden', goalId: 'goal-hidden', kind: 'measured', amountMinor: 999, currency: 'USD', at: iso(NOW - 5 * MIN) },
    ],
    approvals: [
      { id: 'dec-hidden', goalId: 'goal-hidden', stepId: 'hidden-c1', title: 'PRIVATE_DECISION', status: 'pending', urgency: 'critical' },
    ],
  });

  const workspaceScoped = buildMissionControl(snap, {
    now: NOW, viewer: { ...VIEWER, workspaceIds: ['ws-1'] },
  });
  assert.deepEqual(workspaceScoped.rows.map((row) => row.id), ['goal-visible']);
  assert.equal(workspaceScoped.summary.rowCount, 1);
  assert.equal(workspaceScoped.summary.totalWeight, 1);
  assert.equal(workspaceScoped.summary.spend.recordCount, 1);
  const workspaceJson = JSON.stringify(workspaceScoped);
  for (const forbidden of ['goal-hidden', 'PRIVATE_GOAL_TITLE', 'PRIVATE_CRITERION', 'PRIVATE_DECISION', 'cost-hidden', 'ws-2']) {
    assert.equal(workspaceJson.includes(forbidden), false, `must not leak ${forbidden}`);
  }

  const projectScoped = buildMissionControl(snap, {
    now: NOW, viewer: { ...VIEWER, projectIds: ['p-1'] },
  });
  assert.deepEqual(projectScoped.rows.map((row) => row.id), ['goal-visible']);

  const hookDenied = buildMissionControl(snap, {
    now: NOW, viewer: { ...VIEWER, workspaceIds: ['ws-1', 'ws-2'] },
    authorize: (request) => request.kind !== 'goal' || request.record.id !== 'goal-hidden',
  });
  assert.deepEqual(hookDenied.rows.map((row) => row.id), ['goal-visible']);
  assert.equal(JSON.stringify(hookDenied).includes('PRIVATE_GOAL_TITLE'), false);

  const hookThrows = buildMissionControl(snap, {
    now: NOW, viewer: VIEWER, authorize: () => { throw new Error('auth service down'); },
  });
  assert.deepEqual(hookThrows.rows, []);
  assert.equal(hookThrows.summary.rowCount, 0);
  assert.equal(hookThrows.summary.verifiedPercent, null);
  assert.equal(hookThrows.summary.spend.recordCount, 0);
});

test('missing authority throws instead of showing everything, and malformed viewer input is rejected', () => {
  const snap = snapshot();
  assert.throws(
    () => buildMissionControl(snap, { now: NOW, viewer: { id: 'mohamed', accountId: 'acct-1' } }),
    code('missionControl/missing-authority'),
  );
  assert.throws(
    () => buildMissionControl(snap, { now: NOW, authorize: allowAll }),
    code('missionControl/viewer-required'),
  );
  assert.throws(
    () => buildMissionControl(snap, { now: NOW, viewer: VIEWER, authorize: 'yes' }),
    code('missionControl/invalid-input'),
  );
  assert.throws(
    () => buildMissionControl(snap, { now: 'not-a-date', viewer: VIEWER, authorize: allowAll }),
    code('missionControl/invalid-input'),
  );
  assert.throws(
    () => buildMissionControl(snap, { now: NOW, viewer: VIEWER, authorize: allowAll, timezone: 'Not/AZone' }),
    code('missionControl/invalid-timezone'),
  );
});

test('unauthorized criteria are removed from the denominator and never leak titles or evidence', () => {
  const g = simpleGoal('goal-mixed', {
    title: 'Only visible work',
    criteria: [
      { id: 'c-visible', text: 'Visible criterion', weight: 5, status: 'verified', verifiedAt: iso(NOW - 10 * MIN), evidenceId: 'ev-visible' },
      { id: 'c-hidden', text: 'HIDDEN_CRITERION', weight: 5, status: 'verified', verifiedAt: iso(NOW - 9 * MIN), evidenceId: 'ev-hidden' },
    ],
  });
  const evidence = [
    { id: 'ev-visible', goalId: 'goal-mixed', stepId: 'c-visible', title: 'Visible proof', verified: true, at: iso(NOW - 10 * MIN) },
    { id: 'ev-hidden', goalId: 'goal-mixed', stepId: 'c-hidden', title: 'HIDDEN_EVIDENCE', verified: true, at: iso(NOW - 9 * MIN) },
  ];
  const events = [
    { id: 'evt-visible', goalId: 'goal-mixed', stepId: 'c-visible', kind: 'changed', at: iso(NOW - 1 * HOUR), summary: 'Visible change' },
    { id: 'evt-hidden', goalId: 'goal-mixed', stepId: 'c-hidden', kind: 'changed', at: iso(NOW - 1 * HOUR), summary: 'HIDDEN_EVENT' },
  ];
  const out = buildMissionControl(snapshot({
    goals: [g], evidence, events,
    approvals: [{
      id: 'dec-hidden-step', goalId: 'goal-mixed', stepId: 'c-hidden', title: 'HIDDEN_DECISION',
      status: 'pending', urgency: 'critical',
    }],
  }), {
    now: NOW, viewer: VIEWER,
    authorize: (request) => {
      if (request.kind === 'criterion') return request.record.id !== 'c-hidden';
      if (request.kind === 'evidence') return request.record.id !== 'ev-hidden';
      if (request.kind === 'event') return request.record.id !== 'evt-hidden';
      if (request.kind === 'approval') return request.record.id !== 'dec-hidden-step';
      return true;
    },
  });
  const row = out.rows[0];
  assert.equal(row.progress.totalWeight, 5);
  assert.equal(row.progress.verifiedWeight, 5);
  assert.equal(row.verifiedPercent, 100);
  assert.equal(row.criteria.length, 1);
  assert.equal(row.criteria[0].id, 'c-visible');
  assert.equal(row.evidence.length, 1);
  assert.equal(row.timeline.length, 1);
  assert.equal(row.pendingDecisionCount, 0);
  assert.equal(out.summary.totalWeight, 5);
  assert.equal(out.summary.verifiedPercent, 100);
  const text = JSON.stringify(out);
  for (const forbidden of ['c-hidden', 'HIDDEN_CRITERION', 'HIDDEN_EVIDENCE', 'HIDDEN_EVENT', 'HIDDEN_DECISION', 'ev-hidden']) {
    assert.equal(text.includes(forbidden), false, `must not leak ${forbidden}`);
  }

  const morning = buildMorningReport(snapshot({ goals: [g], evidence, events }), {
    now: NOW, viewer: VIEWER,
    authorize: (request) => {
      if (request.kind === 'criterion') return request.record.id !== 'c-hidden';
      if (request.kind === 'evidence') return request.record.id !== 'ev-hidden';
      if (request.kind === 'event') return request.record.id !== 'evt-hidden';
      return true;
    },
  });
  assert.equal(JSON.stringify(morning).includes('HIDDEN_CRITERION'), false);
  assert.equal(JSON.stringify(morning).includes('HIDDEN_EVIDENCE'), false);
  assert.equal(JSON.stringify(morning).includes('HIDDEN_EVENT'), false);
  assert.equal(morning.finished.length, 1);
  assert.equal(morning.finished[0].stepId, 'c-visible');
  assert.equal(morning.changed.length, 1);
  assert.equal(morning.changed[0].id, 'evt-visible');
});

// ---------------------------------------------------------------------------
// Morning report
// ---------------------------------------------------------------------------

function morningSnapshot(over = {}) {
  const g1 = goal({
    id: 'goal-night', state: 'active', title: 'Overnight release prep', priority: 'high',
    createdAt: iso(NOW - 12 * HOUR), updatedAt: iso(NOW - 30 * MIN),
    criteria: [
      { id: 'night-c1', text: 'Release build', weight: 3, status: 'verified', verifiedAt: iso(NOW - 2 * HOUR) },
      { id: 'night-c2', text: 'Release notes', weight: 1, status: 'in_progress', updatedAt: iso(NOW - 10 * MIN) },
    ],
  });
  const g2 = goal({
    id: 'goal-complete', workspaceId: 'ws-1', projectId: 'p-2', title: 'Backup verified',
    state: 'completed', priority: 'normal',
    createdAt: iso(NOW - 20 * HOUR), updatedAt: iso(NOW - 1 * HOUR), completedAt: iso(NOW - 1 * HOUR),
    criteria: [
      { id: 'complete-c1', text: 'Restore test passed', weight: 2, status: 'verified', verifiedAt: iso(NOW - 1 * HOUR), evidenceId: 'ev-goal' },
    ],
    steps: [],
    evidenceIds: ['ev-goal'],
  });
  const steps = [
    { id: 'step-done', goalId: 'goal-night', title: 'Build release', status: 'verified', startedAt: iso(NOW - 4 * HOUR), finishedAt: iso(NOW - 2 * HOUR), updatedAt: iso(NOW - 2 * HOUR), evidenceIds: ['ev-1'] },
    { id: 'step-failed', goalId: 'goal-night', title: 'Nightly tests', status: 'failed', finishedAt: iso(NOW - 1 * HOUR), updatedAt: iso(NOW - 1 * HOUR), reason: '2 tests failed' },
    { id: 'step-skipped', goalId: 'goal-night', title: 'Publish announcement', status: 'skipped', finishedAt: iso(NOW - 30 * MIN), updatedAt: iso(NOW - 30 * MIN), reason: 'Requires owner approval' },
    { id: 'step-old', goalId: 'goal-night', title: 'Previous cleanup', status: 'done', finishedAt: iso(NOW - 30 * HOUR), updatedAt: iso(NOW - 30 * HOUR) },
  ];
  const evidence = [
    { id: 'ev-1', goalId: 'goal-night', stepId: 'step-done', kind: 'test', title: 'pytest: 41 passed', href: 'https://example.test/run/1', at: iso(NOW - 2 * HOUR), verified: true },
    { id: 'ev-goal', goalId: 'goal-complete', stepId: null, criterionId: null, kind: 'test', title: 'Restore log', href: 'https://example.test/restore', at: iso(NOW - 1 * HOUR), verified: true },
    { id: 'ev-old', goalId: 'goal-night', stepId: 'step-old', kind: 'test', title: 'Old log', at: iso(NOW - 30 * HOUR), verified: true },
  ];
  const events = [
    { id: 'evt-change', goalId: 'goal-night', stepId: 'step-done', kind: 'scope_changed', at: iso(NOW - 90 * MIN), summary: 'Added rollback check to the release scope' },
    { id: 'evt-note', goalId: 'goal-night', stepId: 'step-done', kind: 'note', at: iso(NOW - 2 * HOUR), summary: 'Not a change' },
    { id: 'evt-old', goalId: 'goal-night', stepId: 'step-done', kind: 'changed', at: iso(NOW - 30 * HOUR), summary: 'Too old for the morning window' },
  ];
  const costs = [
    { id: 'cost-1', goalId: 'goal-night', kind: 'measured', amountMinor: 120, currency: 'USD', at: iso(NOW - 2 * HOUR) },
    { id: 'cost-2', goalId: 'goal-night', kind: 'estimated', amountMinor: 30, currency: 'USD', at: iso(NOW - 1 * HOUR) },
    { id: 'cost-3', goalId: 'goal-night', kind: 'unknown', amountMinor: null, currency: 'USD', at: iso(NOW - 3 * HOUR) },
    { id: 'cost-4', goalId: 'goal-night', kind: 'measured', amountMinor: 999, currency: 'USD', at: iso(NOW - 30 * HOUR) },
  ];
  const inFlightActions = [
    { id: 'act-1', goalId: 'goal-night', stepId: 'step-failed', title: 'Publish release notes', status: 'submitted', operationId: 'op-1', submittedAt: iso(NOW - 1 * HOUR) },
    { id: 'act-2', goalId: 'goal-night', stepId: 'step-failed', title: 'Send customer email', status: 'unknown', submittedAt: iso(NOW - 2 * HOUR) },
    { id: 'act-3', goalId: 'goal-night', stepId: 'step-done', title: 'Already confirmed', status: 'confirmed', submittedAt: iso(NOW - 2 * HOUR) },
  ];
  const approvals = [
    { id: 'dec-critical', goalId: 'goal-night', stepId: 'step-failed', title: 'Approve hotfix', status: 'pending', urgency: 'critical', expiresAt: iso(NOW + HOUR), requestedBy: 'agent', createdAt: iso(NOW - 20 * MIN) },
    { id: 'dec-high', goalId: 'goal-night', stepId: 'step-skipped', title: 'Approve announcement', status: 'pending', urgency: 'high', expiresAt: iso(NOW + 2 * HOUR), requestedBy: 'agent', createdAt: iso(NOW - 15 * MIN) },
    { id: 'dec-normal', goalId: 'goal-night', stepId: 'step-done', title: 'Confirm release notes', status: 'pending', urgency: 'normal', expiresAt: iso(NOW + 3 * HOUR), createdAt: iso(NOW - 10 * MIN) },
    { id: 'dec-low', goalId: 'goal-night', stepId: 'step-done', title: 'Optional cleanup', status: 'pending', urgency: 'low', expiresAt: iso(NOW + 30 * HOUR), createdAt: iso(NOW - 5 * MIN) },
    { id: 'dec-expired', goalId: 'goal-night', stepId: 'step-done', title: 'Expired decision', status: 'pending', urgency: 'high', expiresAt: iso(NOW - 1 * MIN) },
    { id: 'dec-done', goalId: 'goal-night', stepId: 'step-done', title: 'Already decided', status: 'approved', urgency: 'high', expiresAt: iso(NOW + 4 * HOUR) },
    { id: 'dec-other-owner', goalId: 'goal-night', stepId: 'step-done', title: 'Someone else decides', status: 'pending', urgency: 'high', decisionOwnerId: 'other-owner', expiresAt: iso(NOW + 4 * HOUR) },
    { id: 'dec-no-step', goalId: 'goal-night', title: 'Unlinked decision', status: 'pending', urgency: 'high', expiresAt: iso(NOW + 4 * HOUR) },
  ];
  return snapshot({
    goals: [g1, g2], steps, evidence, events, costs, inFlightActions, approvals, ...over,
  });
}

test('morning report answers every question with verified evidence, failures, skips, cost, in-flight work and grouped decisions', () => {
  const out = report(morningSnapshot(), { since: iso(NOW - 6 * HOUR), until: iso(NOW) });
  assert.equal(out.schema, MORNING_REPORT_SCHEMA);
  assert.deepEqual(out.window, { since: iso(NOW - 6 * HOUR), until: iso(NOW) });

  const finishedIds = out.finished.map((item) => item.id);
  assert.ok(finishedIds.includes('finished:step:step-done'));
  assert.ok(finishedIds.includes('finished:goal:goal-complete'));
  assert.ok(finishedIds.includes('finished:criterion:complete-c1'));
  assert.equal(finishedIds.includes('finished:step:step-old'), false);
  assert.equal(out.finished.length, 3);
  const built = out.finished.find((item) => item.stepId === 'step-done');
  assert.deepEqual(built.evidenceIds, ['ev-1']);
  assert.equal(built.evidenceStatus, 'recorded');
  assert.equal(built.verified, true);
  assert.equal(built.link, missionControlStepLink('goal-night', 'step-done'));
  const criterionItem = out.finished.find((item) => item.type === 'criterion');
  assert.equal(criterionItem.stepId, 'complete-c1');
  assert.deepEqual(criterionItem.evidenceIds, ['ev-goal']);
  const goalItem = out.finished.find((item) => item.type === 'goal');
  assert.equal(goalItem.evidenceStatus, 'recorded');
  assert.deepEqual(goalItem.evidenceIds, ['ev-goal']);
  assert.equal(out.evidence.length, 2);
  assert.deepEqual(out.evidence.map((item) => item.id), ['ev-1', 'ev-goal']);
  assert.equal(out.evidence.find((item) => item.id === 'ev-1').href, 'https://example.test/run/1');

  assert.equal(out.failed.length, 1);
  assert.equal(out.failed[0].stepId, 'step-failed');
  assert.equal(out.failed[0].title, 'Nightly tests');
  assert.equal(out.failed[0].reason, '2 tests failed');
  assert.equal(out.failed[0].link, missionControlStepLink('goal-night', 'step-failed'));
  assert.equal(out.skipped.length, 1);
  assert.equal(out.skipped[0].stepId, 'step-skipped');
  assert.equal(out.skipped[0].reason, 'Requires owner approval');

  assert.equal(out.changed.length, 1);
  assert.equal(out.changed[0].id, 'evt-change');
  assert.equal(out.changed[0].kind, 'scope_changed');
  assert.equal(out.changed[0].summary, 'Added rollback check to the release scope');
  assert.equal(out.changed[0].link, missionControlStepLink('goal-night', 'step-done'));

  assert.equal(out.cost.recordCount, 3);
  assert.equal(out.cost.complete, false);
  assert.equal(out.cost.unknownCount, 1);
  assert.equal(out.cost.currencies[0].measuredMinor, 120);
  assert.equal(out.cost.currencies[0].estimatedMinor, 30);
  assert.equal(out.cost.currencies[0].knownTotalMinor, 150);
  assert.equal(out.cost.currencies[0].unknownAmountMinor, null);

  assert.deepEqual(out.inFlight.map((item) => item.id), ['act-2', 'act-1']);
  assert.equal(out.inFlight.find((item) => item.id === 'act-1').reconciliationRequired, false);
  assert.equal(out.inFlight.find((item) => item.id === 'act-2').reconciliationRequired, true);
  assert.equal(out.inFlight.some((item) => item.id === 'act-3'), false);

  const decisions = out.ownerDecisions;
  assert.equal(decisions.total, 4);
  assert.deepEqual(decisions.counts, { critical: 1, high: 1, normal: 1, low: 1 });
  assert.equal(decisions.expiredCount, 1);
  assert.deepEqual(decisions.byUrgency.critical.map((item) => item.id), ['dec-critical']);
  assert.deepEqual(decisions.byUrgency.high.map((item) => item.id), ['dec-high']);
  assert.deepEqual(decisions.byUrgency.normal.map((item) => item.id), ['dec-normal']);
  assert.deepEqual(decisions.byUrgency.low.map((item) => item.id), ['dec-low']);
  for (const urgency of ['critical', 'high', 'normal', 'low']) {
    for (const decision of decisions.byUrgency[urgency]) {
      assert.ok(decision.stepId);
      assert.ok(decision.stepTitle);
      assert.equal(decision.stepHref, missionControlStepLink(decision.goalId, decision.stepId));
      assert.equal(decision.links.step, decision.stepHref);
      assert.equal(decision.links.goal, missionControlGoalLink(decision.goalId));
    }
  }
  const critical = decisions.byUrgency.critical[0];
  assert.equal(critical.stepId, 'step-failed');
  assert.equal(critical.stepTitle, 'Nightly tests');
  assert.equal(critical.goalTitle, 'Overnight release prep');
  assert.equal(critical.stepHref, '#/mission-control/goals/goal-night/steps/step-failed');
  const allDecisionIds = JSON.stringify(decisions);
  assert.equal(allDecisionIds.includes('dec-expired'), false);
  assert.equal(allDecisionIds.includes('dec-done'), false);
  assert.equal(allDecisionIds.includes('dec-other-owner'), false);
  assert.equal(allDecisionIds.includes('dec-no-step'), false);

  assert.equal(out.counts.finished, 3);
  assert.equal(out.counts.evidence, 2);
  assert.equal(out.counts.changed, 1);
  assert.equal(out.counts.failed, 1);
  assert.equal(out.counts.skipped, 1);
  assert.equal(out.counts.inFlight, 2);
  assert.equal(out.counts.ownerDecisions, 4);
  assert.equal(out.counts.costRecords, 3);
  assert.equal(out.summary.rowCount, 2);
  assert.equal(out.summary.completedGoals, 1);
  assert.equal(out.summary.verifiedPercent, 83.33);
});

test('morning report sections are always present even when there is no activity', () => {
  const out = report(snapshot({ goals: [] }));
  for (const key of ['finished', 'evidence', 'changed', 'failed', 'skipped', 'inFlight']) {
    assert.ok(Array.isArray(out[key]), `${key} must be an array`);
    assert.equal(out[key].length, 0);
  }
  assert.deepEqual(out.ownerDecisions, {
    total: 0, expiredCount: 0,
    counts: { critical: 0, high: 0, normal: 0, low: 0 },
    byUrgency: { critical: [], high: [], normal: [], low: [] },
  });
  assert.deepEqual(out.cost, { complete: true, unknownCount: 0, recordCount: 0, currencies: [] });
  assert.equal(out.counts.finished, 0);
  assert.equal(out.summary.rowCount, 0);
  assert.equal(out.summary.verifiedPercent, null);
});

test('morning report uses the previous 24 hours by default and excludes older events at the boundary', () => {
  const g = simpleGoal('goal-window', { steps: [] });
  const steps = [
    { id: 'inside', goalId: 'goal-window', title: 'Inside window', status: 'done', finishedAt: iso(NOW - 23 * HOUR) },
    { id: 'outside', goalId: 'goal-window', title: 'Outside window', status: 'done', finishedAt: iso(NOW - 25 * HOUR) },
    { id: 'future', goalId: 'goal-window', title: 'Future', status: 'done', finishedAt: iso(NOW + HOUR) },
  ];
  const out = report(snapshot({ goals: [g], steps }));
  assert.deepEqual(out.window, { since: iso(NOW - 24 * HOUR), until: iso(NOW) });
  assert.deepEqual(out.finished.map((item) => item.stepId), ['inside']);
  const custom = report(snapshot({ goals: [g], steps }), { since: iso(NOW - 2 * HOUR), until: iso(NOW + 2 * HOUR) });
  assert.deepEqual(custom.finished.map((item) => item.stepId), ['future']);
});

test('when a goal has no explicit steps, criteria statuses feed finished, failed and skipped with evidence', () => {
  const g = goal({
    id: 'goal-criteria',
    criteria: [
      { id: 'c-verified', text: 'Verified criterion', weight: 2, status: 'verified', verifiedAt: iso(NOW - 2 * HOUR), evidenceId: 'ev-criterion' },
      { id: 'c-failed', text: 'Failed criterion', weight: 1, status: 'failed', updatedAt: iso(NOW - 1 * HOUR), reason: 'Assertion failed' },
      { id: 'c-skipped', text: 'Skipped criterion', weight: 1, status: 'skipped', updatedAt: iso(NOW - 30 * MIN), reason: 'Out of budget' },
      { id: 'c-waived', text: 'Waived criterion', weight: 1, status: 'waived' },
    ],
  });
  const evidence = [{ id: 'ev-criterion', goalId: 'goal-criteria', criterionId: 'c-verified', kind: 'test', title: 'Unit proof', at: iso(NOW - 2 * HOUR), verified: true }];
  const out = report(snapshot({ goals: [g], evidence }), { since: iso(NOW - 6 * HOUR), until: iso(NOW) });
  assert.deepEqual(out.finished.map((item) => item.stepId), ['c-verified']);
  assert.equal(out.finished[0].type, 'criterion');
  assert.deepEqual(out.finished[0].evidenceIds, ['ev-criterion']);
  assert.equal(out.finished[0].evidenceStatus, 'recorded');
  assert.deepEqual(out.failed.map((item) => item.stepId), ['c-failed']);
  assert.equal(out.failed[0].reason, 'Assertion failed');
  assert.deepEqual(out.skipped.map((item) => item.stepId), ['c-skipped']);
  assert.equal(out.skipped[0].reason, 'Out of budget');
  assert.equal(out.failed.some((item) => item.stepId === 'c-waived'), false);
  assert.equal(out.skipped.some((item) => item.stepId === 'c-waived'), false);
  assert.equal(out.summary.verifiedWeight, 2);
  assert.equal(out.summary.totalWeight, 4);
  assert.equal(out.summary.verifiedPercent, 50);
});

test('morning decisions never leave authorized scope and require an exact authorized step', () => {
  const visible = simpleGoal('goal-visible');
  const hidden = simpleGoal('goal-hidden', {
    workspaceId: 'ws-2', projectId: 'p-3', title: 'HIDDEN_GOAL',
    criteria: [{ id: 'hidden-c1', text: 'HIDDEN_STEP', weight: 1, status: 'verified' }],
  });
  const approvals = [
    { id: 'dec-visible', goalId: 'goal-visible', stepId: 'goal-visible-c1', title: 'Visible decision', status: 'pending', urgency: 'high', expiresAt: iso(NOW + HOUR) },
    { id: 'dec-hidden', goalId: 'goal-hidden', stepId: 'hidden-c1', title: 'HIDDEN_DECISION', status: 'pending', urgency: 'critical' },
    { id: 'dec-missing', goalId: 'goal-visible', stepId: 'not-a-step', title: 'No step', status: 'pending', urgency: 'high' },
  ];
  const out = buildMorningReport(snapshot({ goals: [visible, hidden], approvals }), {
    now: NOW, viewer: { ...VIEWER, workspaceIds: ['ws-1'] },
  });
  assert.equal(out.ownerDecisions.total, 1);
  assert.deepEqual(out.ownerDecisions.byUrgency.high.map((item) => item.id), ['dec-visible']);
  assert.equal(out.ownerDecisions.counts.critical, 0);
  const text = JSON.stringify(out);
  assert.equal(text.includes('HIDDEN_DECISION'), false);
  assert.equal(text.includes('HIDDEN_GOAL'), false);
  assert.equal(text.includes('HIDDEN_STEP'), false);
  assert.equal(text.includes('dec-missing'), false);
  assert.equal(out.finished.length, 1);
  assert.equal(out.finished[0].stepId, 'goal-visible-c1');
});

// ---------------------------------------------------------------------------
// Redaction, determinism, purity
// ---------------------------------------------------------------------------

test('secrets, patient data and sensitive fields are redacted everywhere they are emitted', () => {
  const secret = 'sk-' + 'a'.repeat(24);
  const email = 'ops@example.test';
  const g = goal({
    title: `Rotate ${secret}`,
    blocker: `patient name: Jane Doe`,
    nextAction: `Email ${email} and use api_key=abcdef123456`,
    apiKey: secret,
    patientName: 'Jane Doe',
    criteria: [{ id: 'crit-1', text: 'Ship', weight: 1, status: 'verified', verifiedAt: iso(NOW - 10 * MIN), evidenceId: 'ev-secret' }],
  });
  const evidence = [{
    id: 'ev-secret', goalId: 'goal-1', stepId: 'crit-1', title: `Proof with patient name: Jane Doe`,
    href: `https://example.test/run?token=abc123&x=1`, at: iso(NOW - 10 * MIN), verified: true,
  }];
  const events = [{ id: 'evt-secret', goalId: 'goal-1', stepId: 'crit-1', kind: 'changed', at: iso(NOW - 5 * MIN), summary: `Bearer abcdefghijklmnopqrstuvwx and ${secret}` }];
  const snap = snapshot({ goals: [g], evidence, events });

  const out = build(snap);
  const morning = report(snap, { since: iso(NOW - 6 * HOUR) });
  const text = JSON.stringify(out);
  const morningText = JSON.stringify(morning);
  for (const value of [secret, email, 'Jane Doe', 'abcdef123456', 'abc123']) {
    assert.equal(text.includes(value), false, `mission control must not emit ${value}`);
    assert.equal(morningText.includes(value), false, `morning report must not emit ${value}`);
  }
  assert.equal(text.includes('[REDACTED:secret]'), true);
  assert.equal(text.includes('[REDACTED:patient]'), true);
  assert.equal(out.redaction.redacted, true);
  assert.ok(out.redaction.count > 0);
  assert.ok(out.redaction.kinds.includes('secret'));
  assert.ok(out.redaction.kinds.includes('patient'));
  assert.equal(morning.redaction.redacted, true);
  assert.equal(out.rows[0].goalTitle.includes('sk-'), false);
  assert.equal(text.includes('apiKey'), false);
  assert.equal(text.includes('patientName'), false);

  const direct = redactMissionControlData({
    password: 'hunter2', patientName: 'Jane', nested: { accessToken: 'tok-123456' },
    text: 'token=abcdef123456',
  });
  assert.equal(direct.value.password, '[REDACTED:sensitive_field]');
  assert.equal(direct.value.patientName, '[REDACTED:sensitive_field]');
  assert.equal(direct.value.nested.accessToken, '[REDACTED:sensitive_field]');
  assert.equal(direct.value.text.includes('abcdef123456'), false);
  assert.equal(direct.redaction.redacted, true);
  assert.ok(direct.redaction.kinds.includes('sensitive_field'));
  assert.ok(direct.redaction.kinds.includes('secret'));
  const redactedText = redactMissionControlText('https://example.test/cb?token=abc123&x=1');
  assert.equal(redactedText.text.includes('abc123'), false);
  assert.equal(redactedText.redacted, true);
  assert.equal(redactMissionControlText('nothing sensitive here').redacted, false);
  assert.throws(() => redactMissionControlText(42), code('missionControl/invalid-input'));
});

test('same snapshot and clock produce a deep-equal result, ids are content hashes, and inputs are not mutated', () => {
  const snap = snapshot({
    runs: [{ id: 'run-1', goalId: 'goal-1', agentId: 'a1', agentName: 'Builder', status: 'running', lastActivityAt: iso(NOW - 2 * MIN) }],
  });
  const before = JSON.stringify(snap);
  const a = build(snap);
  const b = build(snap);
  assert.deepEqual(a, b);
  assert.equal(a.id, b.id);
  assert.equal(JSON.stringify(snap), before);
  const m1 = report(snap);
  const m2 = report(snap);
  assert.deepEqual(m1, m2);
  assert.equal(m1.id, m2.id);
  assert.equal(a.schema, MISSION_CONTROL_SCHEMA);
  assert.equal(a.generatedAt, iso(NOW));
  assert.equal(a.rows[0].goalTitle, 'Ship Mission Control');
  assert.equal(JSON.stringify(snap), before);
  assert.equal(typeof a.rows[0].evidence, 'object');
  assert.equal(a.rows[0].stale, false);
  assert.equal(a.rows[0].lastActivityAt, iso(NOW - 2 * MIN));
  a.rows[0].goalTitle = 'mutated output';
  assert.equal(snap.goals[0].title, 'Ship Mission Control');
  assert.equal(
    missionControlStableStringify({ b: 1, a: { d: 2, c: 3 } }),
    '{"a":{"c":3,"d":2},"b":1}',
  );
  assert.equal(missionControlStableStringify([1, undefined, 2]), '[1,null,2]');
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

function notificationSnapshot(events, over = {}) {
  const g = simpleGoal('goal-1');
  return snapshot({
    goals: [g],
    notificationEvents: events,
    ...over,
  });
}

function candidate(over = {}) {
  return {
    id: 'n-1', type: 'approval_required', goalId: 'goal-1', urgency: 'normal',
    at: iso(NOW - 2 * MIN), title: 'Approval needed', ...over,
  };
}

test('notifications dedupe by event id and by semantic key inside the window, then allow a new occurrence after it', () => {
  const events = [
    candidate({ id: 'n-1', dedupeKey: 'approval-1', at: iso(NOW - 2 * MIN) }),
    candidate({ id: 'n-1', dedupeKey: 'approval-1', at: iso(NOW - 2 * MIN) }),
    candidate({ id: 'n-2', dedupeKey: 'approval-1', at: iso(NOW - 1 * MIN) }),
    candidate({ id: 'n-3', type: 'step_failed', dedupeKey: 'failure-1', at: iso(NOW - 1 * MIN), title: 'Build failed' }),
    candidate({ id: 'n-4', type: 'work_blocked', title: 'Blocked without explicit key', at: iso(NOW - 1 * MIN) }),
    candidate({ id: 'n-5', type: 'work_blocked', title: 'Second blocked without explicit key', at: iso(NOW - 1 * MIN) }),
  ];
  const out = plan(notificationSnapshot(events));
  assert.equal(out.schema, MISSION_CONTROL_NOTIFICATION_SCHEMA);
  assert.deepEqual(out.notifications.map((item) => item.eventId), ['n-1', 'n-3', 'n-4']);
  assert.equal(out.suppressed.length, 3);
  assert.equal(out.suppressed.filter((item) => item.reason === 'duplicate_event').length, 1);
  assert.equal(out.suppressed.filter((item) => item.reason === 'duplicate_semantic').length, 2);
  assert.equal(out.notifications.every((item) => item.dedupeKey.startsWith('dk-')), true);
  assert.equal('dedupeKey' in events[0] && out.notifications[0].dedupeKey === events[0].dedupeKey, false);
  assert.equal(out.digest.count, 3);

  const firstState = out.state;
  assert.equal(firstState.schema, MISSION_CONTROL_NOTIFICATION_STATE_SCHEMA);
  assert.equal(firstState.seen.length, 3);

  const secondEvents = [
    candidate({ id: 'n-6', dedupeKey: 'failure-1', at: iso(NOW) }),
    candidate({ id: 'n-1', dedupeKey: 'approval-1', at: iso(NOW) }),
  ];
  const second = plan(notificationSnapshot(secondEvents), { state: firstState });
  assert.equal(second.notifications.length, 0);
  assert.deepEqual(
    second.suppressed.map((item) => [item.eventId, item.reason]).sort(),
    [['n-1', 'duplicate_event'], ['n-6', 'duplicate_semantic']],
  );

  const afterWindow = plan(
    notificationSnapshot([candidate({ id: 'n-7', dedupeKey: 'failure-1', at: iso(NOW + 11 * MIN) })]),
    { now: NOW + 11 * MIN, state: second.state },
  );
  assert.deepEqual(afterWindow.notifications.map((item) => item.eventId), ['n-7']);
  assert.equal(afterWindow.state.seen.some((item) => item.eventId === 'n-7'), true);

  const idempotent = plan(notificationSnapshot(events), { state: firstState });
  assert.equal(idempotent.notifications.length, 0);
  assert.equal(idempotent.suppressed.filter((item) => item.reason === 'duplicate_event').length, 4);
});

test('quiet hours defer non-urgent immediate delivery, critical bypasses, and the daily digest is timezone-local', () => {
  const localNow = Date.parse('2026-12-22T22:30:00.000Z'); // 02:30 on 23 Dec in Asia/Dubai
  const events = [
    candidate({ id: 'n-high', dedupeKey: 'h', urgency: 'high', at: iso(localNow - MIN) }),
    candidate({ id: 'n-critical', dedupeKey: 'c', urgency: 'critical', type: 'step_failed', at: iso(localNow - MIN) }),
    candidate({ id: 'n-normal', dedupeKey: 'n', urgency: 'normal', type: 'work_blocked', at: iso(localNow - MIN) }),
    candidate({ id: 'n-low', dedupeKey: 'l', urgency: 'low', at: iso(localNow - MIN) }),
  ];
  const quietHours = { enabled: true, start: '22:00', end: '07:00', timeZone: 'Asia/Dubai' };
  const out = plan(notificationSnapshot(events), {
    now: localNow, timezone: 'Asia/Dubai', quietHours,
  });
  assert.equal(out.quietHours.enabled, true);
  assert.equal(out.quietHours.active, true);
  assert.equal(out.quietHours.timeZone, 'Asia/Dubai');
  assert.equal(out.notifications.length, 4);
  const item = (id) => out.notifications.find((entry) => entry.eventId === id);
  assert.equal(item('n-high').immediate, false);
  assert.equal(item('n-high').quietHoursDeferred, true);
  assert.equal(item('n-high').channels.desktop, false);
  assert.equal(item('n-critical').immediate, true);
  assert.equal(item('n-critical').bypassedQuietHours, true);
  assert.equal(item('n-critical').channels.desktop, true);
  assert.equal(item('n-normal').immediate, false);
  assert.equal(item('n-low').immediate, false);
  assert.equal(out.deferred.length, 3);
  assert.deepEqual(out.deferred.map((entry) => entry.eventId).sort(), ['n-high', 'n-low', 'n-normal']);
  assert.equal(out.digest.date, '2026-12-23');
  assert.equal(out.digest.timeZone, 'Asia/Dubai');
  assert.equal(out.digest.count, 4);
  assert.equal(out.digest.quietHoursDeferredCount, 3);
  assert.deepEqual(out.digest.byUrgency, { critical: 1, high: 1, normal: 1, low: 1 });
  assert.deepEqual(out.digest.byType, { approval_required: 2, step_failed: 1, work_blocked: 1 });
  assert.equal(out.digest.notificationIds.length, 4);
  assert.equal(out.digest.items.length, 4);
  assert.deepEqual(out.digest.lockScreen, MISSION_CONTROL_LOCK_SCREEN_COPY);

  const dayNow = Date.parse('2026-12-22T05:00:00.000Z'); // 09:00 in Asia/Dubai
  const daytime = plan(notificationSnapshot(events.map((entry) => ({ ...entry, at: iso(dayNow - MIN) }))), {
    now: dayNow, timezone: 'Asia/Dubai', quietHours,
  });
  assert.equal(daytime.quietHours.active, false);
  assert.equal(daytime.deferred.length, 0);
  assert.equal(daytime.notifications.every((entry) => entry.immediate), true);
  assert.equal(daytime.digest.date, '2026-12-22');

  const noBypass = plan(notificationSnapshot([events[1]]), {
    now: localNow, timezone: 'Asia/Dubai', quietHours: { ...quietHours, bypassUrgencies: [] },
  });
  assert.equal(noBypass.notifications[0].immediate, false);
  assert.equal(noBypass.notifications[0].bypassedQuietHours, false);
});

test('lock-screen copy is generic and never contains candidate, goal, project or count detail', () => {
  const snap = notificationSnapshot([
    candidate({
      id: 'n-sensitive', dedupeKey: 'sensitive', type: 'approval_required', urgency: 'critical',
      title: 'Approve secret project Orion for Jane Doe', body: 'Operation: transfer patient records to partner',
    }),
  ]);
  const out = plan(snap);
  assert.equal(out.notifications.length, 1);
  const notification = out.notifications[0];
  assert.deepEqual(notification.lockScreen, MISSION_CONTROL_LOCK_SCREEN_COPY);
  assert.equal(MISSION_CONTROL_LOCK_SCREEN_COPY.title, 'Vanthor');
  assert.equal(MISSION_CONTROL_LOCK_SCREEN_COPY.body, 'Open Vanthor to review.');
  assert.deepEqual(Object.keys(notification.lockScreen).sort(), ['body', 'title']);
  const lockText = JSON.stringify(notification.lockScreen);
  for (const forbidden of ['Orion', 'Jane Doe', 'patient', 'Approve', 'goal-1', 'ws-1', 'p-1']) {
    assert.equal(lockText.toLowerCase().includes(forbidden.toLowerCase()), false, `lock screen must not reveal ${forbidden}`);
  }
  assert.equal(notification.copy.title, 'Approve secret project Orion for Jane Doe');
  assert.deepEqual(out.digest.lockScreen, MISSION_CONTROL_LOCK_SCREEN_COPY);
  // A locked-screen renderer only ever receives the constant; never copy.
  assert.equal(JSON.stringify(out.digest).includes('Orion'), true); // digest body is not the lock-screen copy
});

test('notification candidates outside the viewer scope or denied by the hook are not planned', () => {
  const hidden = simpleGoal('goal-hidden', {
    workspaceId: 'ws-2', projectId: 'p-3', title: 'HIDDEN_GOAL',
    criteria: [{ id: 'hidden-c1', text: 'HIDDEN_STEP', weight: 1, status: 'verified' }],
  });
  const visible = simpleGoal('goal-visible');
  const events = [
    candidate({ id: 'n-visible', goalId: 'goal-visible', dedupeKey: 'v' }),
    candidate({ id: 'n-hidden', goalId: 'goal-hidden', dedupeKey: 'h', title: 'HIDDEN_NOTIFICATION' }),
    candidate({ id: 'n-denied', goalId: 'goal-visible', dedupeKey: 'd', type: 'step_failed', title: 'Denied event' }),
  ];
  const snap = snapshot({ goals: [visible, hidden], notificationEvents: events });
  const out = buildNotificationPlan(snap, {
    now: NOW, viewer: { ...VIEWER, workspaceIds: ['ws-1'] },
    authorize: (request) => !(request.kind === 'notificationEvent' && request.record.id === 'n-denied'),
  });
  assert.deepEqual(out.notifications.map((item) => item.eventId), ['n-visible']);
  const text = JSON.stringify(out);
  assert.equal(text.includes('HIDDEN_NOTIFICATION'), false);
  assert.equal(text.includes('n-hidden'), false);
  assert.equal(text.includes('n-denied'), false);
  assert.equal(out.digest.count, 1);
});

test('notification plans and ids are deterministic and do not mutate options or input state', () => {
  const snap = notificationSnapshot([candidate({ id: 'n-1', dedupeKey: 'a' }), candidate({ id: 'n-2', dedupeKey: 'b', type: 'step_failed', title: 'Failed' })]);
  const state = { seen: [] };
  const stateBefore = JSON.stringify(state);
  const a = plan(snap, { state });
  const b = plan(snap, { state });
  assert.deepEqual(a, b);
  assert.equal(a.id, b.id);
  assert.deepEqual(a.notifications.map((item) => item.id), b.notifications.map((item) => item.id));
  assert.equal(JSON.stringify(state), stateBefore);
  assert.equal(a.notifications.every((item) => item.id.startsWith('ntf-')), true);
  assert.equal(a.digest.id.startsWith('dig-'), true);
  assert.equal(a.state.updatedAt, iso(NOW));
  assert.deepEqual(a.notifications.map((item) => item.channels), [
    { inApp: true, desktop: true, digest: true },
    { inApp: true, desktop: true, digest: true },
  ]);
  const whitespace = plan(notificationSnapshot([candidate({ id: 'n-3', dedupeKey: 'c', title: 'Different title does not change ids' })]));
  assert.equal(whitespace.notifications.length, 1);
});

test('invalid or malformed notification input fails closed with structured errors', () => {
  const snap = notificationSnapshot([candidate()]);
  assert.throws(
    () => plan(snap, { state: { seen: 'not-array' } }),
    code('missionControl/invalid-state'),
  );
  assert.throws(
    () => plan(snap, { state: { seen: [{ eventId: 'x' }] } }),
    code('missionControl/invalid-state'),
  );
  assert.throws(
    () => plan(snap, { quietHours: { enabled: true, start: '25:00' } }),
    code('missionControl/invalid-input'),
  );
  assert.throws(
    () => plan(snap, { quietHours: { enabled: true, bypassUrgencies: ['panicky'] } }),
    code('missionControl/invalid-input'),
  );
  assert.throws(
    () => plan(snapshot({ goals: [goal({ criteria: [{ id: 'bad', text: 'Bad', weight: 0, status: 'verified' }] })] })),
    code('missionControl/invalid-snapshot'),
  );
});
