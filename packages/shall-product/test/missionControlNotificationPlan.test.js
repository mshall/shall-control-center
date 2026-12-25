// V7 D1 follow-up — pure read-only morning-report + notification-plan projection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMissionControlNotificationPlanProjection,
  MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA,
  MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS,
} from '../src/missionControlNotificationPlan.js';
import { MissionControlError } from '../src/missionControl.js';

const NOW = Date.parse('2026-12-25T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const VIEWER = { id: 'owner-1', accountId: 'acct-1' };
const allowAll = () => true;

function goal(id = 'goal-1', over = {}) {
  return {
    id,
    workspaceId: 'ws-1',
    projectId: 'p-1',
    title: 'Ship the morning report',
    state: 'active',
    priority: 'high',
    ownerId: VIEWER.id,
    createdAt: iso(NOW - 2 * DAY),
    updatedAt: iso(NOW - 10 * MIN),
    criteria: [
      { id: `${id}-c1`, text: 'Acceptance check', weight: 1, status: 'in_progress', updatedAt: iso(NOW - 10 * MIN) },
    ],
    ...over,
  };
}

function snapshot(over = {}) {
  return {
    workspaces: [
      { id: 'ws-1', name: 'Home', accountId: 'acct-1' },
      { id: 'ws-2', name: 'Other', accountId: 'acct-1' },
    ],
    projects: [
      { id: 'p-1', workspaceId: 'ws-1', name: 'Control Center', accountId: 'acct-1' },
      { id: 'p-2', workspaceId: 'ws-2', name: 'Hidden', accountId: 'acct-1' },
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
  return buildMissionControlNotificationPlanProjection(snap, {
    now: NOW, viewer: VIEWER, authorize: allowAll, ...extra,
  });
}

function code(expected) {
  return (error) => {
    assert.ok(error instanceof MissionControlError, `expected MissionControlError, got ${error?.name}`);
    assert.equal(error.code, expected);
    return true;
  };
}

function event(id, over = {}) {
  return {
    id,
    goalId: 'goal-1',
    kind: 'updated',
    at: iso(NOW - 5 * MIN),
    title: 'Goal event',
    summary: 'A recorded goal event',
    ...over,
  };
}

test('projection is deterministic, bounded and derives notification candidates from windowed goal events', () => {
  const events = [
    event('gevt-created', { kind: 'created', at: iso(NOW - 10 * MIN), title: 'Created', summary: 'Created' }),
    event('gevt-changed', { kind: 'criterion_changed', stepId: 'goal-1-c1', at: iso(NOW - 2 * MIN), title: 'Criterion changed', summary: 'criterion goal-1-c1' }),
    event('gevt-old', { kind: 'updated', at: iso(NOW - 2 * DAY), title: 'OLD_EVENT_MARKER' }),
  ];
  const snap = snapshot({ events });
  const snapBefore = JSON.stringify(snap);
  const a = build(snap);
  const b = build(snap);
  assert.deepEqual(a, b, 'same snapshot + same injected clock must produce identical JSON');
  assert.equal(JSON.stringify(snap), snapBefore, 'input snapshot must not be mutated');
  assert.equal(a.schema, MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA);
  assert.match(a.id, /^mcnp-[0-9a-f]{20}$/);
  assert.equal(a.generatedAt, iso(NOW));
  assert.equal(a.timezone, 'UTC');
  assert.equal(a.viewerId, VIEWER.id);
  assert.equal(a.readOnly, true);
  assert.equal(a.actionsAvailable, false);
  assert.deepEqual(a.window, { since: iso(NOW - DAY), until: iso(NOW) });
  assert.equal(a.limits.limit, MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS.defaultLimit);
  assert.equal(a.limits.sourceEventsInWindow, 2, 'an event older than the report window is excluded');
  assert.equal(a.notificationPlan.counts.notifications, 2);
  assert.deepEqual(
    a.notificationPlan.notifications.map((item) => item.eventId),
    ['gevt-created', 'gevt-changed'],
  );
  assert.deepEqual(
    a.notificationPlan.notifications.map((item) => item.type),
    ['created', 'criterion_changed'],
  );
  assert.equal(a.notificationPlan.notifications[1].immediate, true);
  assert.equal(a.notificationPlan.notifications[1].channels.desktop, true);
  assert.equal(a.notificationPlan.notifications[1].link,
    `#/mission-control/goals/goal-1/steps/${encodeURIComponent('goal-1-c1')}`);
  assert.equal(a.notificationPlan.digest.count, 2);
  assert.deepEqual(a.notificationPlan.digest.items.map((item) => item.eventId), ['gevt-created', 'gevt-changed']);
  assert.equal(a.notificationPlan.proposedState.seen.length, 2);
  assert.equal(a.morningReport.counts.changed, 1, 'only the criterion_changed event is a report change');
  assert.equal(a.morningReport.changed[0].id, 'gevt-changed');
  assert.equal(a.limits.truncated, false);
  assert.equal(a.redaction.redacted, false);
  assert.equal(JSON.stringify(a).includes('OLD_EVENT_MARKER'), false);
});

test('limit caps every returned list while totals and truncation flags stay visible', () => {
  const kinds = ['scope_changed', 'weight_changed', 'reweighted', 'updated', 'scope_added'];
  const events = kinds.map((kind, index) => event(`gevt-${index}`, {
    kind, at: iso(NOW - (10 - index) * MIN), title: `Event ${index}`, summary: `Summary ${index}`,
  }));
  const snap = snapshot({ events });
  const out = build(snap, { limit: 2 });

  assert.equal(out.limits.limit, 2);
  assert.equal(out.notificationPlan.counts.notifications, 5);
  assert.equal(out.notificationPlan.notifications.length, 2);
  assert.equal(out.notificationPlan.digest.items.length, 2);
  assert.equal(out.notificationPlan.digest.count, 5);
  assert.equal(out.notificationPlan.proposedState.seen.length, 2);
  assert.equal(out.notificationPlan.counts.digestItems, 5);
  assert.equal(out.notificationPlan.counts.proposedStateSeen, 5);
  assert.equal(out.notificationPlan.truncated.notifications, true);
  assert.equal(out.notificationPlan.truncated.digestItems, true);
  assert.equal(out.notificationPlan.truncated.proposedStateSeen, true);

  assert.equal(out.morningReport.counts.changed, 5);
  assert.equal(out.morningReport.changed.length, 2);
  assert.equal(out.morningReport.truncated.changed, true);
  assert.equal(out.limits.truncated, true);

  // The returned objects are bounded copies, not the full internal arrays.
  assert.deepEqual(out.notificationPlan.notifications.map((item) => item.eventId), ['gevt-0', 'gevt-1']);
});

test('at most 200 source events are evaluated: newest are selected and the cap is reported', () => {
  const events = Array.from({ length: 230 }, (_, index) => event(`gevt-${String(index).padStart(3, '0')}`, {
    kind: `custom_kind_${index}`,
    at: iso(NOW - (230 - index) * MIN),
    title: `Bounded event ${index}`,
    summary: `Bounded summary ${index}`,
  }));
  const out = build(snapshot({ events }), { limit: 50 });
  assert.equal(out.limits.sourceEventsInWindow, 230);
  assert.equal(out.limits.sourceEventsTruncated, true);
  assert.equal(out.limits.maxCandidateEvents, 200);
  assert.equal(out.limits.candidatesEvaluated, 200);
  assert.equal(out.notificationPlan.counts.evaluatedCandidates, 200);
  assert.equal(out.notificationPlan.counts.notifications, 200);
  assert.equal(out.notificationPlan.notifications.length, 50, 'the list itself is still capped by limit');
  assert.equal(out.notificationPlan.notifications[0].eventId, 'gevt-030',
    'the oldest 30 source events were dropped, not the newest');
  assert.equal(out.notificationPlan.notifications.some((item) => item.eventId === 'gevt-000'), false);
  assert.equal(out.limits.truncated, true);
});

test('hidden scope and a denied notification candidate never enter the projection', () => {
  const hidden = goal('goal-hidden', {
    workspaceId: 'ws-2', projectId: 'p-2', title: 'HIDDEN_GOAL_MARKER',
    criteria: [{ id: 'hidden-c1', text: 'HIDDEN_CRITERION_MARKER', weight: 1, status: 'in_progress' }],
  });
  const events = [
    event('gevt-visible'),
    event('gevt-hidden', {
      goalId: 'goal-hidden', stepId: 'hidden-c1', title: 'HIDDEN_NOTIFICATION_MARKER',
      summary: 'HIDDEN_SUMMARY_MARKER',
    }),
    event('gevt-denied', { title: 'DENIED_NOTIFICATION_MARKER', summary: 'DENIED_SUMMARY_MARKER' }),
  ];
  const snap = snapshot({ goals: [goal(), hidden], events });
  const out = build(snap, {
    viewer: { ...VIEWER, workspaceIds: ['ws-1'] },
    authorize: (request) => !(
      (request?.kind === 'notificationEvent' || request?.kind === 'event')
      && request?.record?.id === 'gevt-denied'
    ),
  });
  const text = JSON.stringify(out);
  assert.equal(text.includes('HIDDEN_GOAL_MARKER'), false);
  assert.equal(text.includes('HIDDEN_NOTIFICATION_MARKER'), false);
  assert.equal(text.includes('HIDDEN_SUMMARY_MARKER'), false);
  assert.equal(text.includes('DENIED_NOTIFICATION_MARKER'), false);
  assert.equal(text.includes('DENIED_SUMMARY_MARKER'), false);
  assert.equal(text.includes('gevt-hidden'), false);
  assert.equal(text.includes('gevt-denied'), false);
  assert.deepEqual(out.notificationPlan.notifications.map((item) => item.eventId), ['gevt-visible']);
});

test('projection redacts secret-shaped text and never copies extra raw snapshot fields', () => {
  const events = [event('gevt-secret', {
    kind: 'updated',
    title: 'Deployment update',
    summary: 'password=supersecret123 email owner@example.com token=ghp_abcdefghijklmnopqrstuvwxyz',
    apiKey: 'RAW_API_KEY_MUST_NOT_APPEAR',
    rawSensitiveEcho: 'RAW_SENSITIVE_ECHO_MUST_NOT_APPEAR',
  })];
  const out = build(snapshot({ events }));
  const text = JSON.stringify(out);
  assert.equal(out.redaction.redacted, true);
  assert.ok(out.redaction.count > 0);
  for (const forbidden of [
    'supersecret123', 'owner@example.com', 'ghp_abcdefghijklmnopqrstuvwxyz',
    'RAW_API_KEY_MUST_NOT_APPEAR', 'RAW_SENSITIVE_ECHO_MUST_NOT_APPEAR',
  ]) {
    assert.equal(text.includes(forbidden), false, `raw sensitive value must not be echoed: ${forbidden}`);
  }
  assert.ok(text.includes('[REDACTED:'));
  const notification = out.notificationPlan.notifications[0];
  assert.equal(notification.copy.title, 'Deployment update');
  assert.ok(notification.copy.body.includes('[REDACTED:email]'));
});

test('quietHours defers immediate desktop delivery without dropping the digest item', () => {
  const late = Date.parse('2026-12-25T23:00:00.000Z');
  const snap = snapshot({ events: [event('gevt-night', { at: iso(late - 5 * MIN), title: 'Night update' })] });
  const out = buildMissionControlNotificationPlanProjection(snap, {
    now: late,
    viewer: VIEWER,
    authorize: allowAll,
    quietHours: { enabled: true, start: '22:00', end: '07:00', timeZone: 'UTC' },
  });
  assert.equal(out.notificationPlan.quietHours.enabled, true);
  assert.equal(out.notificationPlan.quietHours.active, true);
  assert.equal(out.notificationPlan.notifications.length, 1);
  assert.equal(out.notificationPlan.notifications[0].immediate, false);
  assert.equal(out.notificationPlan.notifications[0].quietHoursDeferred, true);
  assert.equal(out.notificationPlan.notifications[0].channels.desktop, false);
  assert.equal(out.notificationPlan.deferred.length, 1);
  assert.equal(out.notificationPlan.digest.count, 1);
});

test('strict bounds and required injected clock fail closed with fixed codes', () => {
  const snap = snapshot({ events: [event('gevt-1')] });
  assert.throws(() => build(snap, { limit: 0 }), code('missionControlNotificationPlan/invalid-limit'));
  assert.throws(() => build(snap, { limit: 51 }), code('missionControlNotificationPlan/invalid-limit'));
  assert.throws(() => build(snap, { limit: 1.5 }), code('missionControlNotificationPlan/invalid-limit'));
  assert.throws(() => build(snap, { limit: '5' }), code('missionControlNotificationPlan/invalid-limit'));
  assert.throws(() => build(snap, { windowMs: 8 * DAY }), code('missionControlNotificationPlan/invalid-window'));
  assert.throws(() => build(snap, { windowMs: -1 }), code('missionControlNotificationPlan/invalid-window'));
  assert.throws(
    () => build(snap, { since: iso(NOW - 8 * DAY), until: iso(NOW) }),
    code('missionControlNotificationPlan/invalid-window'),
  );
  assert.throws(
    () => build(snap, { since: iso(NOW), until: iso(NOW - HOUR) }),
    code('missionControlNotificationPlan/invalid-window'),
  );
  assert.throws(
    () => build(snap, { since: iso(NOW - HOUR), windowMs: HOUR }),
    code('missionControlNotificationPlan/invalid-window'),
  );
  assert.throws(
    () => build(snap, { dedupeWindowMs: DAY + 1 }),
    code('missionControlNotificationPlan/invalid-dedupe-window'),
  );
  assert.throws(
    () => buildMissionControlNotificationPlanProjection(snap, { viewer: VIEWER, authorize: allowAll }),
    code('missionControlNotificationPlan/missing-now'),
  );
});

test('a custom window restricts both the morning report and the derived candidates', () => {
  const events = [
    event('gevt-in', { at: iso(NOW - 2 * HOUR) }),
    event('gevt-out', { at: iso(NOW - 8 * HOUR) }),
  ];
  const out = build(snapshot({ events }), {
    since: iso(NOW - 4 * HOUR), until: iso(NOW - HOUR),
  });
  assert.deepEqual(out.window, { since: iso(NOW - 4 * HOUR), until: iso(NOW - HOUR) });
  assert.deepEqual(out.notificationPlan.notifications.map((item) => item.eventId), ['gevt-in']);
  assert.equal(out.limits.sourceEventsInWindow, 1);
});
