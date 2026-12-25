// S-01 UI follow-up — owner request/revoke controls for queued grid-run approvals.
//
// Synthetic VM/static tests only: the real v3-client.js runs in a Node VM with
// an in-memory fetch boundary. No server, network, credentials, live data or
// real schedule/approval rows are touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness, tick } from './_v3-client-harness.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const fn = (h, name) => vm.runInContext(name, h.context);
const digest = (ch) => ch.repeat(64);
const iso = (ms) => new Date(ms).toISOString();
const APPROVAL_PENDING = 'ap_0123456789abcdef';
const APPROVAL_APPROVED = 'ap_1111111111111111';
const APPROVAL_CONSUMED = 'ap_2222222222222222';
const APPROVAL_INVALIDATED = 'ap_3333333333333333';
const APPROVAL_NOBIND = 'ap_4444444444444444';
const APPROVAL_MANUAL = 'ap_5555555555555555';
const APPROVAL_ID_RE = /^ap_[0-9a-f]{16}$/;
assert.equal(APPROVAL_ID_RE.test(APPROVAL_PENDING), true);

async function waitFor(predicate, label = 'condition', rounds = 400) {
  for (let i = 0; i < rounds; i += 1) {
    if (predicate()) return true;
    await tick(1);
  }
  assert.fail(`timed out waiting for ${label}`);
}

function modalClick(h, dataset) {
  h.context.handleModalGoalClick({
    target: {
      dataset,
      closest(selector) { return selector === 'button' ? this : null; },
    },
  });
}

// ---------------------------------------------------------------------------
// Schedules → History: delivery projection and Request approval
// ---------------------------------------------------------------------------
function scheduleItem(extra = {}) {
  const now = Date.now();
  return {
    id: 'sched_1', ownerUserId: 'owner-1', tenantId: 't1', workspaceId: 'w1', projectId: 'p1',
    title: 'Grid external write', instructions: 'Write the synthetic receipt.',
    timezone: 'UTC', recurrence: { freq: 'daily', interval: 1, hour: 9, minute: 0 },
    startsAt: iso(now - 86400000), expiresAt: null, quietHours: null,
    actionSafety: 'external_write', overlapPolicy: 'skip', failurePolicy: 'retry', failureMaxRetries: 2,
    missedRunPolicy: 'catch_up_once', state: 'active', status: 'active', revision: 4,
    pausedAt: null, pausedBy: null, pauseReason: null, nextOccurrences: [], ...extra,
  };
}
function gridRun(extra = {}) {
  const now = Date.now();
  return {
    id: 'srun_grid', scheduleId: 'sched_1', occurrenceId: 'occ_grid_1', attempt: 1, status: 'queued',
    idempotencyKey: 'occ_grid_1:attempt:1', catchUp: false, requiresApproval: true,
    queuedAt: iso(now - 60000), startedAt: null, finishedAt: null, error: null, ...extra,
  };
}
function schedulesRuns() {
  return [
    gridRun(),
    gridRun({ id: 'srun_grid_manual', occurrenceId: `occ_now_${'a'.repeat(32)}`, idempotencyKey: 'manual:1' }),
    gridRun({ id: 'srun_safe', requiresApproval: false, occurrenceId: 'occ_safe_1', idempotencyKey: 'safe:1' }),
    gridRun({ id: 'srun_running', status: 'running', occurrenceId: 'occ_running_1' }),
    gridRun({ id: 'srun_done', status: 'succeeded', occurrenceId: 'occ_done_1' }),
  ];
}
function deliveryItem(extra = {}) {
  return {
    runId: 'srun_grid', occurrenceId: 'occ_grid_1', attempt: 1, catchUp: false,
    requiresApproval: true, queuedAt: iso(Date.now() - 60000), nextRetryAt: null,
    blockerCodes: ['executor_disabled', 'approval_required'], blocked: true, ...extra,
  };
}
function deliveryData(extra = {}) {
  return {
    readOnly: true,
    advisory: 'Read-only projection of queued schedule runs and known blockers; it does not dispatch, approve or change anything.',
    scheduleId: 'sched_1', status: 'active', revision: 4, generatedAt: iso(Date.now()),
    executor: { enabled: false, timerActive: false, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' },
    counts: { queued: 3, running: 1, succeeded: 1, failed: 0, cancelled: 0 },
    queuedRuns: {
      total: 3, limit: 50, returned: 3, truncated: false,
      items: [
        deliveryItem(),
        deliveryItem({ runId: 'srun_grid_manual', occurrenceId: `occ_now_${'a'.repeat(32)}` }),
        deliveryItem({ runId: 'srun_safe', occurrenceId: 'occ_safe_1', requiresApproval: false, blockerCodes: ['executor_disabled'] }),
      ],
    },
    blockerCounts: { executor_disabled: 3, executor_timer_inactive: 0, retry_backoff: 0, approval_required: 2, schedule_deleted: 0, schedule_paused: 0, schedule_expired: 0, no_project_target: 0, destination_archived: 0, stop_control_barrier: 0 },
    ...extra,
  };
}
function historyData(runs = schedulesRuns(), extra = {}) {
  return { scheduleId: 'sched_1', status: 'active', revision: 4, events: [], occurrences: [], runs, ...extra };
}

function createSchedulesMock(options = {}) {
  const model = {
    item: options.item || scheduleItem(),
    runs: options.runs || schedulesRuns(),
    delivery: options.delivery || deliveryData(),
    listCalls: 0, historyCalls: 0, deliveryCalls: 0, requestCalls: [],
    requestError: null, requestResult: null, requestGate: null,
    historyError: null, deliveryError: null,
  };
  model.history = options.history || historyData(model.runs);
  model.onFetch = async ({ pathname, method, body }) => {
    if (pathname === '/api/v1/schedules' && method === 'GET') {
      model.listCalls += 1;
      return { items: [JSON.parse(JSON.stringify(model.item))], total: 1 };
    }
    if (pathname === '/api/v1/schedules/sched_1/history' && method === 'GET') {
      model.historyCalls += 1;
      if (model.historyError) return model.historyError;
      return JSON.parse(JSON.stringify(model.history));
    }
    if (pathname === '/api/v1/schedules/sched_1/delivery' && method === 'GET') {
      model.deliveryCalls += 1;
      if (model.deliveryError) return model.deliveryError;
      return JSON.parse(JSON.stringify(model.delivery));
    }
    if (pathname === '/api/v1/schedules/sched_1/approval-request' && method === 'POST') {
      model.requestCalls.push({ pathname, method, body });
      if (model.requestGate) await model.requestGate;
      if (model.requestError) return model.requestError;
      if (typeof model.requestResult === 'function') return model.requestResult(body);
      if (model.requestResult) return model.requestResult;
      return {
        approvalId: 'ap_aaaaaaaaaaaaaaaa', kind: 'schedule.run_now', scope: 'project', scopeId: 'p1',
        status: 'pending', payloadHash: digest('a'), scheduleId: 'sched_1', runId: body && body.runId,
        occurrenceId: 'occ_grid_1', attempt: 1, revision: 4, idempotent: false,
      };
    }
    return undefined;
  };
  return model;
}

async function setupSchedules(options = {}) {
  const mock = options.mock || createSchedulesMock(options);
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=code&view=code&projectId=p1',
    workspaces: [{ id: 'w1', name: 'Alpha', isDefault: true }],
    onFetch: async (ctx) => mock.onFetch(ctx),
  });
  await h.api.bootNavigation();
  await tick(20);
  assert.equal(await fn(h, 'loadSettingsSchedules')({ reason: 'test' }), true);
  const ui = fn(h, 'settingsSchedulesUi');
  ui.historyId = 'sched_1';
  assert.equal(await fn(h, 'loadSchedulesHistory')('sched_1'), true);
  return { h, mock, ui };
}

function clickView(h, dataset) {
  const target = {
    dataset,
    closest(selector) { return selector === 'button, [data-suggestion]' ? this : null; },
  };
  h.api.handleViewClick({ target, preventDefault() {} });
}

test('S-01 UI static: only real schedule approval routes, owner wording, no new timer or actor field', () => {
  const schedulesBlock = SOURCE.slice(
    SOURCE.indexOf('// V6.6 B1 — Settings → Schedules'),
    SOURCE.indexOf('// V6.5 — Settings → Models'),
  );
  assert.ok(schedulesBlock.includes('/approval-request'), 'Request approval calls the real approval-request route');
  assert.ok(schedulesBlock.includes('data-schedules-approval-request'), 'Request approval control is present');
  assert.ok(schedulesBlock.includes('data-schedules-delivery'), 'delivery projection is rendered');
  assert.ok(schedulesBlock.includes('Only the schedule owner'), 'owner-only explanation is present');
  assert.equal(schedulesBlock.includes('setTimeout'), false, 'no new timer in the Schedules block');
  assert.equal(schedulesBlock.includes('setInterval'), false, 'no new interval in the Schedules block');
  assert.equal(/\bactorId\b/.test(schedulesBlock), false, 'no client actor field is sent');
  assert.equal(schedulesBlock.includes('fetch(\'https://'), false, 'no external API host');
  const approvalBlock = SOURCE.slice(
    SOURCE.indexOf('// S-02 dedicated approval management panel'),
    SOURCE.indexOf('// Agents / Plugins / Artifacts / Automations'),
  );
  assert.ok(approvalBlock.includes('approvalGridRevokeGate'));
  assert.ok(approvalBlock.includes('/approval-revoke') && SOURCE.includes('/approval-revoke'), 'Revoke approval calls the real schedule approval-revoke route');
  assert.ok(approvalBlock.includes('data-approval-revoke-open'));
  assert.ok(approvalBlock.includes('data-approval-revoke-submit'));
  assert.ok(approvalBlock.includes('Consumed — this approval was already used by its run and cannot be revoked.'));
  assert.ok(approvalBlock.includes('Owner-only: only the schedule owner can revoke this approval.'));
  assert.ok(approvalBlock.includes('run_now_approval_consumed'), 'consumed marker is read from schedule history');
  assert.ok(approvalBlock.includes('run_approval_revoked'), 'revocation event is read from schedule history');
  assert.equal(/\bWebSocket\b|EventSource|setInterval\s*\(/.test(approvalBlock), false, 'no new transports or intervals');
});

test('S-01 schedules pure gate: only active queued approval-required grid runs with delivery blockers get the action', () => {
  const h = createHarness();
  const ui = fn(h, 'settingsSchedulesUi');
  const gate = fn(h, 'v7SchedulesRunApprovalGate');
  const ownerMayAct = fn(h, 'v7SchedulesOwnerMayAct');
  const valid = fn(h, 'v7SchedulesDeliveryValid');
  const item = scheduleItem();
  const run = gridRun();
  const withDelivery = (blockers, extraItem = {}, extraData = {}) => {
    ui.delivery = {
      sched_1: {
        loading: false, loaded: true, loadedAt: Date.now(), error: null,
        data: deliveryData({
          queuedRuns: {
            total: 1, limit: 50, returned: 1, truncated: false,
            items: [deliveryItem({ blockerCodes: blockers, ...extraItem })],
          },
          ...extraData,
        }),
      },
    };
  };
  withDelivery(['executor_disabled', 'approval_required']);
  assert.equal(gate('sched_1', item, run).ok, true, 'executor disabled still allows requesting an approval');
  withDelivery(['executor_disabled', 'executor_timer_inactive', 'retry_backoff', 'approval_required']);
  assert.equal(gate('sched_1', item, run).ok, true, 'non-policy blockers still allow requesting');
  withDelivery(['executor_disabled', 'approval_required', 'destination_archived']);
  let result = gate('sched_1', item, run);
  assert.equal(result.ok, false);
  assert.match(result.reason, /destination_archived/);
  withDelivery(['executor_disabled']);
  result = gate('sched_1', item, run);
  assert.equal(result.ok, false);
  assert.match(result.reason, /no longer reports approval_required/);
  withDelivery(['executor_disabled', 'approval_required'], { requiresApproval: false });
  assert.equal(gate('sched_1', item, run).ok, false, 'delivery requiresApproval mismatch is refused');
  ui.delivery = { sched_1: { loading: true, data: null, error: null } };
  result = gate('sched_1', item, run);
  assert.equal(result.ok, false);
  assert.equal(result.pending, true, 'delivery loading is a pending check, not an offer');
  ui.delivery = { sched_1: { loading: false, data: null, error: { kind: 'unavailable', message: 'no delivery' } } };
  assert.equal(gate('sched_1', item, run).ok, false);
  ui.delivery = {};
  assert.equal(gate('sched_1', item, run).show, true, 'pending delivery still shows the explanation');
  assert.equal(gate('sched_1', item, run).ok, false);

  // Candidate shape: paused/deleted, not queued, approval not required and manual run-now occurrences never show the action.
  withDelivery(['approval_required']);
  assert.equal(gate('sched_1', { ...item, status: 'paused' }, run).show, false);
  assert.equal(gate('sched_1', { ...item, status: 'deleted' }, run).show, false);
  assert.equal(gate('sched_1', item, { ...run, status: 'running' }).show, false);
  assert.equal(gate('sched_1', item, { ...run, status: 'succeeded' }).show, false);
  assert.equal(gate('sched_1', item, { ...run, requiresApproval: false }).show, false);
  assert.equal(gate('sched_1', item, { ...run, occurrenceId: `occ_now_${'b'.repeat(32)}` }).show, false);
  assert.equal(gate('sched_1', null, run).show, false);

  // Owner identity: legacy/local (pending in the VM) is allowed; a signed-in non-owner is not.
  assert.equal(ownerMayAct(item), true, 'legacy local owner path is allowed');
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { id: 'other', userId: 'other', accountId: 'other', isInstanceOwner: false };
  result = gate('sched_1', item, run);
  assert.equal(result.ok, false);
  assert.match(result.reason, /schedule owner/);
  h.api.state.auth.user = { id: 'owner-1', userId: 'owner-1', accountId: 'owner-1', isInstanceOwner: true };
  assert.equal(ownerMayAct(item), true, 'signed-in schedule owner may act');
  h.api.state.auth.user = { id: 'other', userId: 'other', accountId: 'other', isInstanceOwner: true };
  assert.equal(ownerMayAct(item), false, 'signed-in account that is not the schedule owner may not act');
  h.api.state.auth.phase = 'pending';
  h.api.state.auth.user = null;

  assert.equal(valid(deliveryData()), true);
  assert.equal(valid(null), false);
  assert.equal(valid({ ...deliveryData(), scheduleId: '' }), false);
  assert.equal(valid({ ...deliveryData(), queuedRuns: { items: [{ runId: 'x', requiresApproval: true, blockerCodes: [1] }] } }), false);
});

test('S-01 schedules UI: a queued approval-required grid run offers Request approval, posts {runId}, and re-reads list/history/delivery', async () => {
  const { h, mock, ui } = await setupSchedules();
  let html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('data-schedules-delivery="1"'));
  assert.ok(html.includes('data-schedules-delivery-run="srun_grid"'));
  assert.ok(html.includes('data-schedules-delivery-approval-required="true"'));
  assert.ok(html.includes('data-schedules-approval-request="srun_grid"'));
  assert.ok(html.includes('data-schedules-approval-schedule="sched_1"'));
  assert.equal((html.match(/data-schedules-approval-request=/g) || []).length, 1, 'only the queued approval-required grid run offers the action');
  assert.equal(html.includes('data-schedules-approval-request="srun_grid_manual"'), false, 'manual run-now occurrence is not offered');
  assert.equal(html.includes('data-schedules-approval-request="srun_safe"'), false, 'safe run is not offered');
  assert.equal(html.includes('data-schedules-approval-request="srun_running"'), false, 'running run is not offered');

  const before = { list: mock.listCalls, history: mock.historyCalls, delivery: mock.deliveryCalls };
  h.api.state.auth.settingsOpen = true;
  clickView(h, { schedulesApprovalRequest: 'srun_grid', schedulesApprovalSchedule: 'sched_1' });
  await waitFor(() => mock.requestCalls.length === 1
    && ui.busy === null
    && ui.actionNotice && ui.actionNotice.includes('Approval request ap_aaaaaaaaaaaaaaaa created')
    && ui.history['sched_1'] && ui.history['sched_1'].loading === false
    && ui.delivery.sched_1 && ui.delivery.sched_1.loading === false, 'approval request flow');
  assert.equal(mock.requestCalls.length, 1);
  assert.equal(mock.requestCalls[0].pathname, '/api/v1/schedules/sched_1/approval-request');
  assert.equal(mock.requestCalls[0].method, 'POST');
  assert.deepEqual(mock.requestCalls[0].body, { runId: 'srun_grid' }, 'only runId is sent — ttl defaults on the server and no actor/authority fields are sent');
  assert.ok(mock.listCalls > before.list, 'schedule list re-read');
  assert.ok(mock.historyCalls > before.history, 'schedule history re-read');
  assert.ok(mock.deliveryCalls > before.delivery, 'delivery projection re-read');
  assert.equal(ui.actionError, null);
  assert.ok(ui.actionNotice.includes('pending until the owner decides it in Approvals'));
  assert.ok(ui.actionNotice.includes('nothing was approved or executed'));
  html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('data-schedules-action-notice="1"'));
  assert.ok(html.includes('Approval request ap_aaaaaaaaaaaaaaaa created for run srun_grid'));
});

test('S-01 schedules UI: request shows loading feedback and disables the button while in flight', async () => {
  const { h, mock, ui } = await setupSchedules();
  let release;
  mock.requestGate = new Promise((resolve) => { release = resolve; });
  const pending = fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid');
  await tick(10);
  assert.equal(ui.busy, 'approval:sched_1:srun_grid');
  assert.match(ui.actionNotice, /Requesting an owner approval for run srun_grid/);
  let html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('Requesting approval…'));
  assert.ok(html.includes('data-schedules-approval-request="srun_grid" data-schedules-approval-schedule="sched_1" disabled'));
  assert.ok(html.includes('Requesting an owner approval for run srun_grid'));
  release();
  assert.equal(await pending, true);
  await waitFor(() => ui.busy === null && ui.actionNotice && ui.actionNotice.includes('created for run srun_grid'), 'request completion');
  html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('Request approval'));
  assert.ok(html.includes('Approval request ap_aaaaaaaaaaaaaaaa created for run srun_grid'));
});

test('S-01 schedules UI: backend refusal is shown honestly, busy clears, no optimistic approval state is kept, and a retry works', async () => {
  const { h, mock, ui } = await setupSchedules();
  mock.requestError = {
    httpStatus: 409,
    body: { error: 'only a queued run can request an approval', code: 'schedules/run-not-queued', details: { field: 'runId' } },
  };
  const historyBefore = mock.historyCalls;
  const deliveryBefore = mock.deliveryCalls;
  const ok = await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid');
  assert.equal(ok, false);
  assert.equal(mock.requestCalls.length, 1);
  assert.ok(mock.historyCalls > historyBefore, 'history is re-read after the failure');
  assert.ok(mock.deliveryCalls > deliveryBefore, 'delivery is re-read after the failure');
  assert.equal(ui.busy, null);
  assert.equal(ui.actionNotice, null, 'the in-flight notice is cleared on error');
  assert.ok(ui.actionError.includes('Request run approval failed (409 · schedules/run-not-queued · field runId)'));
  assert.ok(ui.actionError.includes('only a queued run can request an approval'));
  let html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('data-schedules-action-error="1"'));
  assert.ok(html.includes('schedules/run-not-queued'));
  assert.equal(html.includes('Approval request ap_aaaaaaaaaaaaaaaa created'), false, 'no optimistic success message');
  assert.equal(ui.history['sched_1'].data.runs.find((run) => run.id === 'srun_grid').status, 'queued');
  // Retry with a healthy runtime: same button path still works.
  mock.requestError = null;
  const retried = await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid');
  assert.equal(retried, true);
  await waitFor(() => ui.busy === null && ui.actionError === null, 'retry completion');
  assert.ok(ui.actionNotice.includes('created for run srun_grid'));
});

test('S-01 schedules UI: an idempotent replay is reported as existing (no new approval) and blocked delivery hides the action with a reason', async () => {
  const mock = createSchedulesMock();
  mock.requestResult = {
    approvalId: 'ap_bbbbbbbbbbbbbbbb', kind: 'schedule.run_now', status: 'approved',
    scheduleId: 'sched_1', runId: 'srun_grid', occurrenceId: 'occ_grid_1', attempt: 1, revision: 4, idempotent: true,
  };
  const { h, ui } = await setupSchedules({ mock });
  assert.equal(await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid'), true);
  await waitFor(() => ui.busy === null && ui.actionNotice && ui.actionNotice.includes('Existing approval request'), 'idempotent notice');
  assert.ok(ui.actionNotice.includes('ap_bbbbbbbbbbbbbbbb'));
  assert.ok(ui.actionNotice.includes('no new approval was created'));
  assert.equal(ui.actionError, null);

  // A policy blocker makes the action inappropriate: no button, explicit reason.
  mock.delivery.queuedRuns.items[0].blockerCodes = ['executor_disabled', 'approval_required', 'destination_archived'];
  assert.equal(await fn(h, 'loadSchedulesHistory')('sched_1'), true);
  await waitFor(() => ui.delivery.sched_1 && ui.delivery.sched_1.loading === false, 'delivery reload');
  const html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.equal(html.includes('data-schedules-approval-request="srun_grid"'), false, 'blocked run no longer offers the action');
  assert.ok(html.includes('data-schedules-run-approval-blocked="srun_grid"'));
  assert.ok(html.includes('destination_archived'));
  // Even a direct call refuses and sends nothing.
  const callsBefore = mock.requestCalls.length;
  assert.equal(await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid'), false);
  assert.equal(mock.requestCalls.length, callsBefore);
  assert.ok(ui.actionError.includes('destination_archived'));
});

test('S-01 schedules UI: a non-owner sees no action or request and the delivery read fails closed', async () => {
  const { h, mock, ui } = await setupSchedules();
  mock.deliveryError = { httpStatus: 503, body: { error: 'delivery unavailable', code: 'schedules/state-unreadable' } };
  assert.equal(await fn(h, 'loadSchedulesHistory')('sched_1'), true, 'history remains readable even if delivery fails');
  await waitFor(() => ui.delivery.sched_1 && ui.delivery.sched_1.loading === false, 'delivery error state');
  let html = fn(h, 'settingsSchedulesBodyHtml')();
  assert.ok(html.includes('data-schedules-error="delivery:sched_1"'));
  assert.ok(html.includes('data-schedules-delivery-unavailable="1"'));
  assert.equal(html.includes('data-schedules-approval-request="srun_grid"'), false);
  assert.ok(html.includes('Delivery blockers could not be read'));
  const callsBefore = mock.requestCalls.length;
  assert.equal(await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid'), false);
  assert.equal(mock.requestCalls.length, callsBefore);

  // A positively identified signed-in non-owner cannot request (and this is checked before delivery).
  mock.deliveryError = null;
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { id: 'other', userId: 'other', accountId: 'other', isInstanceOwner: false };
  assert.equal(await fn(h, 'requestScheduleRunApproval')('sched_1', 'srun_grid'), false);
  assert.equal(mock.requestCalls.length, callsBefore);
  assert.ok(ui.actionError.includes('Owner-only'));
});

// ---------------------------------------------------------------------------
// Approvals → grid approval detail: binding display, revoke confirmation/submit
// ---------------------------------------------------------------------------
function gridRow(id, status, extra = {}) {
  const now = Date.now();
  return {
    id, kind: 'schedule.run_now', scope: 'project', scope_id: 'p1', status,
    payload_hash: digest('a'), requested_by: 'owner-1', expires_at: iso(now + 3600000),
    operationDetail: 'Scheduled run approval · schedule sched_clean · run srun_clean · revision 4',
    impact: null, cost: null, alternatives: null, rollback: null, environment: null,
    workspaceId: 'w1', highImpact: false, contextRecorded: true,
    canDecide: status === 'pending', goalId: null, stepId: null,
    scheduleId: 'sched_clean', revision: 4, criterionHash: null,
    binding: {
      scheduleId: 'sched_clean', runId: 'srun_clean', occurrenceId: 'occ_clean', attempt: 1,
      revision: 4, promptSha256: digest('b'), titleSha256: digest('c'),
    },
    decided_by: status === 'pending' ? null : 'owner-1',
    decided_at: status === 'pending' ? null : iso(now - 1000),
    ...extra,
  };
}
function approvalRows() {
  const now = Date.now();
  return [
    gridRow(APPROVAL_PENDING, 'pending', {
      operationDetail: 'Scheduled run approval · schedule sched_clean · run srun_clean · revision 4 · token=verysecret alice@example.com',
    }),
    gridRow(APPROVAL_APPROVED, 'approved', { canDecide: false }),
    gridRow(APPROVAL_CONSUMED, 'approved', {
      canDecide: false,
      scheduleId: 'sched_used', revision: 4,
      operationDetail: 'Scheduled run approval · schedule sched_used · run srun_used · revision 4',
      binding: { scheduleId: 'sched_used', runId: 'srun_used', occurrenceId: 'occ_used', attempt: 1, revision: 4 },
    }),
    gridRow(APPROVAL_INVALIDATED, 'invalidated', { canDecide: false, decided_by: 'owner-1', decided_at: iso(now - 500) }),
    {
      id: APPROVAL_NOBIND, kind: 'schedule.run_now', scope: 'project', scope_id: 'p1', status: 'approved',
      payload_hash: digest('d'), requested_by: 'owner-1', expires_at: iso(now + 3600000),
      operationDetail: 'Scheduled run approval · schedule sched_clean · run srun_nobind · revision 4',
      workspaceId: 'w1', highImpact: false, contextRecorded: true, canDecide: false,
      scheduleId: 'sched_clean', revision: 4, binding: null,
      decided_by: 'owner-1', decided_at: iso(now - 1000),
    },
    {
      id: APPROVAL_MANUAL, kind: 'schedule.run_now', scope: 'project', scope_id: 'p1', status: 'approved',
      payload_hash: digest('e'), requested_by: 'owner-1', expires_at: iso(now + 3600000),
      operationDetail: 'Schedule run-now · schedule sched_clean · revision 4',
      workspaceId: 'w1', highImpact: false, contextRecorded: true, canDecide: false,
      scheduleId: 'sched_clean', revision: 4,
      binding: { scheduleId: 'sched_clean', revision: 4 },
      decided_by: 'owner-1', decided_at: iso(now - 1000),
    },
  ];
}
function defaultApprovalHistory(now = Date.now()) {
  return {
    sched_clean: {
      scheduleId: 'sched_clean', status: 'active', revision: 4,
      events: [
        { id: 'sevt_grid_req', scheduleId: 'sched_clean', occurrenceId: 'occ_clean', runId: 'srun_clean', type: 'grid_run_approval_requested', detail: { mode: 'grid_run', approvalId: APPROVAL_PENDING, runId: 'srun_clean' }, createdAt: iso(now - 2000) },
      ],
      occurrences: [], runs: [],
    },
    sched_used: {
      scheduleId: 'sched_used', status: 'active', revision: 4,
      events: [
        { id: `sevt_srac_${APPROVAL_CONSUMED}`, scheduleId: 'sched_used', occurrenceId: 'occ_used', runId: 'srun_used', type: 'run_now_approval_consumed', detail: { mode: 'grid_run', approvalId: APPROVAL_CONSUMED, runId: 'srun_used', occurrenceId: 'occ_used', attempt: 1, approvalPayloadHash: digest('a') }, createdAt: iso(now - 1000) },
      ],
      occurrences: [], runs: [],
    },
  };
}

function createApprovalRevokeMock(options = {}) {
  const model = {
    rows: (options.rows || approvalRows()).map((row) => JSON.parse(JSON.stringify(row))),
    history: JSON.parse(JSON.stringify(options.history || defaultApprovalHistory())),
    getCount: 0, historyCalls: [], revokeCalls: [], decideCalls: [],
    revokeError: null, historyError: null, historyGate: null,
  };
  model.onFetch = async ({ pathname, method, body }) => {
    if (pathname === '/api/v1/approvals' && method === 'GET') {
      model.getCount += 1;
      return { approvals: model.rows.map((row) => JSON.parse(JSON.stringify(row))) };
    }
    let m = /^\/api\/v1\/approvals\/([^/]+)\/decide$/.exec(pathname);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      model.decideCalls.push({ id, body });
      const row = model.rows.find((entry) => entry.id === id);
      if (!row) return { httpStatus: 404, body: { error: 'approval not found' } };
      row.status = body && body.decision;
      row.canDecide = false;
      row.decided_by = 'owner-1';
      row.decided_at = iso(Date.now());
      return { id, status: row.status };
    }
    m = /^\/api\/v1\/schedules\/([^/]+)\/history$/.exec(pathname);
    if (m && method === 'GET') {
      const id = decodeURIComponent(m[1]);
      model.historyCalls.push(id);
      if (model.historyError) return model.historyError;
      if (model.historyGate) await model.historyGate;
      const data = model.history[id];
      if (!data) return { httpStatus: 404, body: { error: 'schedule not found', code: 'schedules/not-found' } };
      return JSON.parse(JSON.stringify(data));
    }
    m = /^\/api\/v1\/schedules\/([^/]+)\/approval-revoke$/.exec(pathname);
    if (m && method === 'POST') {
      const scheduleId = decodeURIComponent(m[1]);
      model.revokeCalls.push({ pathname, scheduleId, body });
      if (model.revokeError) {
        const err = model.revokeError;
        if (typeof err.beforeReturn === 'function') err.beforeReturn(model);
        return { httpStatus: err.httpStatus || 409, body: err.body || { error: err.message } };
      }
      const row = model.rows.find((entry) => entry.id === (body && body.approvalId));
      if (!row) return { httpStatus: 404, body: { error: 'approval not found' } };
      row.status = 'invalidated';
      row.canDecide = false;
      const history = model.history[scheduleId];
      if (history) {
        history.events.push({
          id: `sevt_rev_${row.id}`, scheduleId, runId: body.runId, type: 'run_approval_revoked',
          detail: { mode: 'grid_run', approvalId: row.id, runId: body.runId }, createdAt: iso(Date.now()),
        });
      }
      return {
        approvalId: row.id, scheduleId, runId: body.runId, occurrenceId: 'occ_clean', attempt: 1,
        idempotent: false, revoked: true, status: 'invalidated', revokedAt: iso(Date.now()),
      };
    }
    return undefined;
  };
  return model;
}

async function setupApprovals(options = {}) {
  const mock = options.mock || createApprovalRevokeMock(options);
  const h = createHarness({
    workspaces: [{ id: 'w1', name: 'Alpha', isDefault: true }],
    onFetch: async (ctx) => {
      const path = String(ctx.pathname);
      if (path.startsWith('/api/v1/approvals') || path.startsWith('/api/v1/schedules/')) return mock.onFetch(ctx);
      return undefined;
    },
  });
  await h.api.bootNavigation();
  await h.api.setView('approvals');
  await tick(30);
  return { h, mock };
}

function modalHtml(h) { return h.getElement('#v3-modal-box').innerHTML; }

test('S-01 approvals detail: run/occurrence binding is displayed, redacted, and checked against schedule history before offering revoke', async () => {
  const { h, mock } = await setupApprovals();
  let list = h.getElement('#v3-view').innerHTML;
  assert.equal(list.includes('verysecret'), false);
  assert.equal(list.includes('alice@example.com'), false);
  assert.ok(list.includes('[redacted]'));
  assert.ok(list.includes('[redacted email]'));
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  let modal = modalHtml(h);
  assert.ok(modal.includes('Checking schedule history to confirm this approval was not consumed'), 'loading check is shown first, with no revoke button');
  assert.ok(modal.includes('data-approval-grid-check="1"'));
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'no revoke control before consumption is checked');
  await tick(30);
  modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-field="gridBinding"'));
  assert.ok(modal.includes('srun_clean'));
  assert.ok(modal.includes('occ_clean'));
  assert.ok(modal.includes('attempt 1'));
  assert.ok(modal.includes('data-approval-grid-unconsumed="1"'));
  assert.ok(modal.includes(`data-approval-revoke-open="${APPROVAL_PENDING}"`));
  assert.ok(modal.includes('Revoke approval…'));
  assert.ok(mock.historyCalls.includes('sched_clean'), 'schedule history is the read-only consumption check');
  assert.equal(modal.includes('verysecret'), false);
  assert.equal(modal.includes('alice@example.com'), false);
  assert.ok(modal.includes('[redacted]'));
  assert.ok(modal.includes('[redacted email]'));

  // Approved (not only pending) unconsumed rows offer revoke too.
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_APPROVED), true);
  await tick(30);
  modal = modalHtml(h);
  assert.ok(modal.includes(`data-approval-revoke-open="${APPROVAL_APPROVED}"`));
});

test('S-01 approvals revoke: confirmation names the exact binding; cancel sends nothing; confirm posts {runId, approvalId} only and refreshes', async () => {
  const { h, mock } = await setupApprovals();
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(30);
  modalClick(h, { approvalRevokeOpen: APPROVAL_PENDING });
  let modal = modalHtml(h);
  assert.ok(modal.includes(`data-approval-revoke-confirm="${APPROVAL_PENDING}"`));
  assert.ok(modal.includes('This withdraws the owner approval.'));
  assert.ok(modal.includes('does not cancel the queued run or execute anything'));
  assert.ok(modal.includes('sched_clean') && modal.includes('srun_clean') && modal.includes('occ_clean'));
  assert.ok(modal.includes('POST /api/v1/schedules/sched_clean/approval-revoke'));
  assert.ok(modal.includes('id="v3-approval-revoke-submit"'));
  assert.equal(mock.revokeCalls.length, 0, 'opening confirmation sends nothing');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.state.approvalsRevokeConfirm)), { id: APPROVAL_PENDING, scheduleId: 'sched_clean', runId: 'srun_clean' });

  modalClick(h, { approvalBack: APPROVAL_PENDING });
  assert.equal(mock.revokeCalls.length, 0, 'Back to details sends nothing');
  assert.equal(h.api.state.approvalsRevokeConfirm, null);
  await tick(30);
  assert.ok(modalHtml(h).includes(`data-approval-revoke-open="${APPROVAL_PENDING}"`), 'back restores the detail and re-checks');

  modalClick(h, { approvalRevokeOpen: APPROVAL_PENDING });
  const getsBefore = mock.getCount;
  const historyBefore = mock.historyCalls.length;
  modalClick(h, { approvalRevokeSubmit: '1' });
  await waitFor(() => mock.revokeCalls.length === 1
    && h.api.state.approvalsBusy === null
    && h.api.state.approvalsRevokeConfirm === null
    && h.api.state.approvalsNotice && h.api.state.approvalsNotice.includes('Revocation recorded'), 'revoke completion');
  assert.equal(mock.revokeCalls.length, 1);
  assert.equal(mock.revokeCalls[0].pathname, '/api/v1/schedules/sched_clean/approval-revoke');
  assert.deepEqual(mock.revokeCalls[0].body, { runId: 'srun_clean', approvalId: APPROVAL_PENDING }, 'only the exact runId and approvalId are sent');
  assert.equal(mock.decideCalls.length, 0, 'revoke never calls the decide route');
  assert.ok(mock.getCount > getsBefore, 'approval list re-read after revoke');
  assert.equal(mock.rows.find((row) => row.id === APPROVAL_PENDING).status, 'invalidated');
  assert.equal(h.api.state.approvals.find((row) => row.id === APPROVAL_PENDING).status, 'invalidated');
  assert.equal(h.api.state.approvalsRevokeError, null);
  assert.equal(h.api.state.approvalsBusy, null);
  assert.equal(h.getElement('#v3-modal').hidden, true, 'modal closes after the refreshed list');
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('data-approval-notice="1"'));
  assert.ok(view.includes(`Revocation recorded for ${APPROVAL_PENDING}: status invalidated`));
  assert.ok(view.includes('data-approval-status-badge="invalidated"'));
  // Reopening the now-invalidated row offers no revoke button.
  const historyBeforeReopen = mock.historyCalls.length;
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(30);
  assert.ok(mock.historyCalls.length > historyBeforeReopen, 'the schedule history is re-read on the next detail open after revoke');
  assert.ok(mock.historyCalls.length > historyBefore);
  modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-grid-revoke-blocked="1"'));
  assert.ok(modal.includes('This approval is invalidated'));
  assert.equal(modal.includes('data-approval-revoke-open='), false);
});

test('S-01 approvals revoke: consumed, invalidated, unbound and manual run-now histories never offer revoke and send nothing', async () => {
  const { h, mock } = await setupApprovals();
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_CONSUMED), true);
  await tick(30);
  let modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-grid-revoke-blocked="1"'));
  assert.ok(modal.includes('Consumed — this approval was already used by its run and cannot be revoked.'));
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'consumed approval offers no revoke');
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_CONSUMED), false);
  assert.equal(await fn(h, 'submitApprovalRevoke')(APPROVAL_CONSUMED), false);
  assert.equal(mock.revokeCalls.length, 0);

  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_INVALIDATED), true);
  await tick(30);
  modal = modalHtml(h);
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'invalidated approval offers no revoke');
  assert.ok(modal.includes('This approval is invalidated'));
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_INVALIDATED), false);
  assert.equal(mock.revokeCalls.length, 0);

  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_NOBIND), true);
  modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-revoke-section'));
  assert.ok(modal.includes('schedule/run binding is not recorded'));
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'missing binding offers no revoke');
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_NOBIND), false);
  assert.equal(mock.revokeCalls.length, 0);

  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_MANUAL), true);
  modal = modalHtml(h);
  assert.equal(modal.includes('data-approval-revoke-section'), false, 'manual run-now approval is not a grid approval');
  assert.equal(modal.includes('data-approval-revoke-open='), false);
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_MANUAL), false);
  assert.equal(mock.revokeCalls.length, 0);
});

test('S-01 approvals revoke: a non-owner gets no revoke control and no schedule-history request; a signed-in owner may act', async () => {
  const { h, mock } = await setupApprovals();
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { id: 'other', userId: 'other', accountId: 'other', isInstanceOwner: false, email: 'other@example.com' };
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(20);
  let modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-grid-revoke-blocked="1"'));
  assert.ok(modal.includes('Owner-only: only the schedule owner can revoke this approval.'));
  assert.equal(modal.includes('data-approval-revoke-open='), false);
  assert.equal(mock.historyCalls.length, 0, 'non-owner sends no schedule-history read for revoke');
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_PENDING), false);
  assert.equal(mock.revokeCalls.length, 0);

  // Signed-in instance owner hint alone is not enough when the identity is not the requester/owner.
  h.api.state.auth.user = { id: 'other', userId: 'other', accountId: 'other', isInstanceOwner: true };
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(20);
  modal = modalHtml(h);
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'a different signed-in account is not treated as the schedule owner');
  assert.equal(mock.revokeCalls.length, 0);

  // The schedule owner's verified identity (requested_by = owner-1) may act after the history check.
  h.api.state.auth.user = { id: 'owner-1', userId: 'owner-1', accountId: 'owner-1', isInstanceOwner: true };
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(30);
  modal = modalHtml(h);
  assert.ok(modal.includes(`data-approval-revoke-open="${APPROVAL_PENDING}"`), 'signed-in owner gets the revoke control after checking');
  assert.ok(mock.historyCalls.length >= 1);
});

test('S-01 approvals revoke: history read errors fail closed with an honest message and a Check again retry', async () => {
  const { h, mock } = await setupApprovals();
  mock.historyError = { httpStatus: 503, body: { error: 'history temporarily unavailable', code: 'schedules/state-unreadable' } };
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(30);
  let modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-grid-check="1"'));
  assert.ok(modal.includes('Could not verify whether this approval was consumed'));
  assert.ok(modal.includes('history temporarily unavailable'));
  assert.equal(modal.includes('data-approval-revoke-open='), false, 'revoke is not offered without a consumption check');
  assert.ok(modal.includes(`data-approval-grid-recheck="${APPROVAL_PENDING}"`));
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_PENDING), false);
  assert.equal(mock.revokeCalls.length, 0);
  const callsBefore = mock.historyCalls.length;
  mock.historyError = null;
  modalClick(h, { approvalGridRecheck: APPROVAL_PENDING });
  await waitFor(() => mock.historyCalls.length > callsBefore && modalHtml(h).includes(`data-approval-revoke-open="${APPROVAL_PENDING}"`), 'history recheck recovery');
  modal = modalHtml(h);
  assert.ok(modal.includes('data-approval-grid-unconsumed="1"'));
  assert.ok(modal.includes(`data-approval-revoke-open="${APPROVAL_PENDING}"`));
});

test('S-01 approvals revoke: a backend refusal is shown honestly, list+history re-read, no optimistic invalidation, and the refreshed consumed row hides revoke', async () => {
  const { h, mock } = await setupApprovals();
  assert.equal(fn(h, 'openApprovalDetail')(APPROVAL_PENDING), true);
  await tick(30);
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_PENDING), true);
  const getsBefore = mock.getCount;
  const historyBefore = mock.historyCalls.length;
  mock.revokeError = {
    httpStatus: 409,
    body: { error: 'this approval was already consumed by its run and cannot be revoked', code: 'schedules/approval-consumed' },
    beforeReturn(model) {
      model.history.sched_clean.events.push({
        id: `sevt_srac_${APPROVAL_PENDING}`, scheduleId: 'sched_clean', runId: 'srun_clean', type: 'run_now_approval_consumed',
        detail: { mode: 'grid_run', approvalId: APPROVAL_PENDING, runId: 'srun_clean' }, createdAt: iso(Date.now()),
      });
    },
  };
  const ok = await fn(h, 'submitApprovalRevoke')(APPROVAL_PENDING);
  assert.equal(ok, false);
  assert.equal(mock.revokeCalls.length, 1);
  assert.deepEqual(mock.revokeCalls[0].body, { runId: 'srun_clean', approvalId: APPROVAL_PENDING });
  assert.ok(mock.getCount > getsBefore, 'approval list is re-read after the refusal');
  await waitFor(() => mock.historyCalls.length > historyBefore, 'history re-read after refusal');
  assert.equal(h.api.state.approvalsBusy, null);
  assert.equal(h.api.state.approvalsRevokeConfirm, null);
  assert.match(h.api.state.approvalsRevokeError, /already consumed/);
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('data-approval-revoke-error="1"'));
  assert.ok(view.includes('Revoke not recorded.'));
  assert.ok(view.includes('already consumed by its run'));
  assert.equal(h.api.state.approvals.find((row) => row.id === APPROVAL_PENDING).status, 'pending', 'no optimistic invalidation');
  // After the refresh the schedule history says consumed, so the reopened detail offers no revoke.
  await tick(30);
  const modal = modalHtml(h);
  assert.ok(modal.includes('Nothing was assumed; this list was re-read from the runtime.'));
  assert.ok(modal.includes('already consumed by its run'));
  assert.ok(modal.includes('data-approval-grid-revoke-blocked="1"'));
  assert.ok(modal.includes('Consumed — this approval was already used by its run and cannot be revoked.'));
  assert.equal(modal.includes('data-approval-revoke-open='), false);
  const callsBefore = mock.revokeCalls.length;
  assert.equal(fn(h, 'openApprovalRevokeConfirm')(APPROVAL_PENDING), false);
  assert.equal(mock.revokeCalls.length, callsBefore);
});

test('S-01 approvals revoke: pure grid gate covers approved/pending owner cases, expiry, invalidated and non-grid rows', () => {
  const h = createHarness();
  const ui = fn(h, 'state');
  const gate = fn(h, 'approvalGridRevokeGate');
  const binding = fn(h, 'approvalGridBinding');
  const usage = fn(h, 'approvalGridUsage');
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  const base = {
    id: APPROVAL_PENDING, kind: 'schedule.run_now', status: 'pending', requestedBy: 'owner-1',
    expiresAt: iso(now + 3600000), operationDetail: 'Scheduled run approval · schedule sched_clean · run srun_clean · revision 4',
    scheduleId: 'sched_clean', runId: 'srun_clean', occurrenceId: 'occ_clean', attempt: 1,
  };
  const entry = (events = []) => ({
    loading: false, loaded: true, loadedAt: now,
    data: { scheduleId: 'sched_clean', status: 'active', revision: 4, events, occurrences: [], runs: [] },
    error: null,
  });
  ui.approvalsGridHistory = { sched_clean: entry() };
  assert.equal(binding(base).runId, 'srun_clean');
  assert.equal(gate(base, now).ok, true, 'unconsumed pending owner row is revocable');
  assert.equal(gate({ ...base, status: 'approved' }, now).ok, true, 'unconsumed approved owner row is revocable');
  assert.equal(gate({ ...base, status: 'invalidated' }, now).ok, false);
  assert.equal(gate({ ...base, status: 'rejected' }, now).ok, false);
  assert.equal(gate({ ...base, status: 'expired' }, now).ok, false);
  assert.equal(gate({ ...base, expiresAt: iso(now - 1) }, now).ok, false, 'pending row past expiry is not offered');
  assert.equal(gate({ ...base, status: 'approved', expiresAt: iso(now - 1) }, now).ok, true, 'approved row remains revocable by the backend');
  assert.equal(gate({ ...base, id: 'not-a-schedule-approval' }, now).ok, false);
  assert.equal(gate({ ...base, runId: '' }, now).ok, false);
  assert.equal(gate({ ...base, kind: 'project_export' }, now).ok, false);
  assert.equal(usage(base).state, 'unconsumed');
  ui.approvalsGridHistory = { sched_clean: entry([{ id: 'e1', type: 'run_now_approval_consumed', runId: 'srun_clean', detail: { approvalId: APPROVAL_PENDING } }]) };
  assert.equal(usage(base).state, 'consumed');
  assert.equal(gate(base, now).ok, false);
  ui.approvalsGridHistory = { sched_clean: entry([{ id: 'e2', type: 'run_now_approval_consumed', runId: 'other_run', detail: { approvalId: APPROVAL_PENDING } }]) };
  assert.equal(usage(base).state, 'unconsumed', 'a marker for another run does not count');
  ui.approvalsGridHistory = { sched_clean: entry([{ id: 'e3', type: 'run_approval_revoked', runId: 'srun_clean', detail: { approvalId: APPROVAL_PENDING } }]) };
  assert.equal(usage(base).state, 'revoked');
  assert.equal(gate(base, now).ok, false);
  ui.approvalsGridHistory = { sched_clean: { loading: true, data: null, error: null } };
  assert.equal(gate(base, now).pending, true);
  ui.approvalsGridHistory = { sched_clean: { loading: false, data: null, error: { kind: 'unavailable', message: 'history down' } } };
  assert.equal(gate(base, now).ok, false);
  assert.match(gate(base, now).reason, /Could not verify/);
});
