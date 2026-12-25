// S-02 dedicated approval management panel — synthetic VM/static tests.
//
// Loads the real v3-client.js in a Node VM with a mocked fetch boundary (the
// same shared harness family as v65-queue-goals-ui / v7-mission-ui). No server,
// no real approval, no credentials, no network: every approval row and every
// HTTP response is an in-memory fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness, tick } from './_v3-client-harness.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const SHELL = readFileSync(new URL('../src/v3-shell.js', import.meta.url), 'utf8');
const fn = (h, name) => vm.runInContext(name, h.context);
const digest = (ch) => ch.repeat(64);
const iso = (ms) => new Date(ms).toISOString();

function fixtureRows(now = Date.now()) {
  return [
    {
      id: 'ap_decide', kind: 'deploy_release', scope: 'project', scope_id: 'p1', status: 'pending',
      payload_hash: digest('a'), requested_by: 'agent@example.com', expires_at: iso(now + 3600000),
      operationDetail: 'Deploy release with token=verysecret and password: hunter2 for alice@example.com',
      impact: 'Publishes the release to staging', cost: '12 minor units (estimated)', alternatives: 'Stage first',
      rollback: 'Revert the release commit', environment: 'staging', workspaceId: 'w1', highImpact: true,
      contextRecorded: true, canDecide: true, goalId: 'goal-1', stepId: 'crit_1', revision: 3,
      criterionHash: digest('c'), decided_by: null, decided_at: null,
    },
    {
      id: 'ap_blocked', kind: 'project_export', scope: 'project', scope_id: 'p1', status: 'pending',
      payload_hash: digest('b'), requested_by: 'agent-2', expires_at: iso(now + 3600000),
      operationDetail: 'Export the project archive', impact: 'Creates a local archive', workspaceId: 'w1',
      highImpact: false, contextRecorded: true, canDecide: false,
      decisionBlockedReason: 'not authorized to approve this target',
    },
    {
      id: 'ap_stale', kind: 'cleanup', scope: 'project', scope_id: 'p1', status: 'pending',
      payload_hash: digest('d'), requested_by: 'agent-3', expires_at: iso(now - 3600000),
      operationDetail: 'Clean up expired temp worktree', workspaceId: 'w1', highImpact: false,
      contextRecorded: true, canDecide: true,
    },
    {
      id: 'ap_approved', kind: 'project_export', scope: 'project', scope_id: 'p1', status: 'approved',
      payload_hash: digest('e'), requested_by: 'agent-1', expires_at: iso(now + 7200000),
      operationDetail: 'Publish analytics report', workspaceId: 'w1', highImpact: false,
      contextRecorded: true, canDecide: false, decided_by: 'owner@example.com', decided_at: iso(now - 60000),
    },
    {
      id: 'ap_rejected', kind: 'deploy_release', scope: 'project', scope_id: 'p1', status: 'rejected',
      payload_hash: digest('f'), requested_by: 'agent-1', expires_at: iso(now + 7200000),
      operationDetail: 'Deploy legacy build', highImpact: true, contextRecorded: true,
      canDecide: false, decided_by: 'owner', decided_at: iso(now - 120000),
    },
    {
      id: 'ap_expired', kind: 'goal.transition', scope: 'goal', scope_id: 'goal-9', status: 'expired',
      payload_hash: digest('1'), requested_by: 'agent-4', expires_at: iso(now - 7200000),
      operationDetail: 'Advance the goal state', workspaceId: 'w1', highImpact: false,
      contextRecorded: false, canDecide: false,
    },
    {
      id: 'ap_invalidated', kind: 'step.complete', scope: 'step', scope_id: 'crit_1', status: 'invalidated',
      payload_hash: digest('2'), requested_by: 'agent-5', expires_at: iso(now + 10800000),
      operationDetail: 'Mark the step verified', workspaceId: 'w1', highImpact: false,
      contextRecorded: true, canDecide: false, goalId: 'goal-1', stepId: 'crit_1', revision: 2,
      criterionHash: digest('c'),
    },
    {
      id: 'ap_beta', kind: 'workspace.export', scope: 'workspace', scope_id: 'w2', status: 'approved',
      payload_hash: digest('3'), requested_by: 'agent-6', expires_at: iso(now + 10800000),
      operationDetail: 'Export beta workspace summary', highImpact: false, contextRecorded: true,
      canDecide: false, decided_by: 'owner', decided_at: iso(now - 240000),
    },
  ];
}

function createApprovalMock(seed = fixtureRows(), behavior = {}) {
  const model = {
    rows: seed.map((row) => ({ ...row })),
    getCount: 0,
    postCalls: [],
    loadError: behavior.loadError || null,
    decideError: behavior.decideError || null,
  };
  async function onFetch({ pathname, method, body }) {
    if (pathname === '/api/v1/approvals' && method === 'GET') {
      model.getCount += 1;
      if (model.loadError) {
        return { httpStatus: model.loadError.status || 503, body: { error: model.loadError.message } };
      }
      return { approvals: model.rows.map((row) => ({ ...row })) };
    }
    const decide = /^\/api\/v1\/approvals\/([^/]+)\/decide$/.exec(pathname);
    if (decide && method === 'POST') {
      const id = decodeURIComponent(decide[1]);
      model.postCalls.push({ id, pathname, body });
      if (model.decideError) {
        const row = model.rows.find((entry) => entry.id === id);
        if (row && model.decideError.updateRow) Object.assign(row, model.decideError.updateRow);
        return { httpStatus: model.decideError.status || 400, body: { error: model.decideError.message, code: model.decideError.code || 'approval/refused' } };
      }
      const row = model.rows.find((entry) => entry.id === id);
      if (!row) return { httpStatus: 404, body: { error: 'approval not found' } };
      row.status = body.decision;
      row.canDecide = false;
      row.decided_by = 'owner';
      row.decided_at = iso(Date.now());
      return { id, status: body.decision };
    }
    return undefined;
  }
  return { model, onFetch };
}

async function setup(options = {}) {
  const mock = options.mock || createApprovalMock(options.seed, options.behavior);
  const h = createHarness({
    workspaces: options.workspaces || [{ id: 'w1', name: 'Alpha', isDefault: true }, { id: 'w2', name: 'Beta' }],
    onFetch: async (ctx) => {
      if (String(ctx.pathname).startsWith('/api/v1/approvals')) return mock.onFetch(ctx);
      return options.onFetch ? options.onFetch(ctx) : undefined;
    },
  });
  await h.api.bootNavigation();
  await h.api.setView('approvals');
  await tick(30);
  return { h, mock };
}

function modalClick(h, dataset) {
  h.context.handleModalGoalClick({
    target: {
      dataset,
      closest(selector) { return selector === 'button' ? this : null; },
    },
  });
}

test('S-02 static contract: existing endpoints only, dialog semantics, ARIA hooks, token-only responsive CSS', () => {
  const block = SOURCE.slice(
    SOURCE.indexOf('// S-02 dedicated approval management panel'),
    SOURCE.indexOf('// Agents / Plugins / Artifacts / Automations'),
  );
  assert.ok(block.length > 10000, 'approval panel source block present');
  assert.ok(block.includes("const APPROVALS_PATH = '/api/v1/approvals'"));
  assert.ok(block.includes('/decide'));
  assert.equal(/\bWebSocket\b|EventSource|setInterval\s*\(/.test(block), false, 'no websocket/interval; only a visibility-aware setTimeout poll');
  assert.ok(block.includes('aria-live="polite"'));
  assert.ok(block.includes('role="alert"'));
  assert.ok(block.includes('aria-pressed="${active ? \'true\' : \'false\'}"'));
  assert.ok(block.includes('role="group" aria-label="Approval status filters"'));
  assert.ok(block.includes('aria-labelledby="v3-approvals-title"'));
  assert.ok(block.includes('id="v3-approval-reason"'));
  assert.ok(block.includes('for="v3-approval-reason"'));
  assert.ok(block.includes('aria-describedby="v3-approval-reason-help"'));
  assert.ok(block.includes('data-approval-status="revoked" disabled aria-disabled="true"'));
  assert.ok(block.includes('Revoked is not a status returned by GET /api/v1/approvals'));
  // The shared modal the panel opens is a labelled, modal dialog (existing shell).
  assert.ok(SHELL.includes('id="v3-modal-box" class="modal" role="dialog" aria-modal="true" aria-labelledby="v3-modal-title"'));
  // The dedicated CSS is injected from this product file (v3-style.css was out of scope) and uses Vanthor tokens only.
  const h = createHarness();
  const css = vm.runInContext('APPROVAL_PANEL_CSS', h.context);
  assert.ok(css.includes('var(--line)'));
  assert.ok(css.includes('var(--surface-2)'));
  assert.ok(css.includes('var(--muted)'));
  assert.ok(css.includes('var(--shall-focus-color)'));
  assert.ok(css.includes('@media (max-width: 720px)'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'no hard-coded hex colours in approval CSS');
  assert.equal(/rgba?\(/.test(css), false, 'no hard-coded rgb/rgba colours in approval CSS');
  // Existing inbox + mission control are linked to the new panel.
  assert.ok(SOURCE.includes('data-approval-review="${esc(a.refId || \'\')}"'));
  assert.ok(SOURCE.includes('data-view="approvals">Open the dedicated Approvals inbox</button>'));
  assert.ok(SOURCE.includes('data-view="approvals">Approval inbox</button>'));
  assert.ok(SOURCE.includes("label: 'Open Approvals — full approval inbox'"));
});

test('S-02 view renders returned status groups, honest revoked note, counts, redaction and workspace options', async () => {
  const { h } = await setup();
  const html = h.getElement('#v3-view').innerHTML;
  assert.equal(h.api.state.view, 'approvals');
  assert.equal(h.api.state.approvals.length, 8);
  for (const [status, count] of [['all', 8], ['pending', 2], ['approved', 2], ['rejected', 1], ['expired', 2], ['invalidated', 1]]) {
    assert.ok(html.includes(`data-approval-count="${status}">${count}<`), `status count ${status}=${count}`);
  }
  assert.ok(/data-approval-status="all" aria-pressed="true"/.test(html));
  assert.ok(/data-approval-status="revoked"[^>]*disabled[^>]*aria-disabled="true"/.test(html));
  assert.ok(html.includes('Revoked is not a status returned by GET /api/v1/approvals'));
  assert.ok(html.includes('invalidated rows are shown as invalidated'));
  assert.equal((html.match(/data-approval-row=/g) || []).length, 8);
  assert.equal((html.match(/data-approval-status-badge="pending"/g) || []).length, 2);
  assert.equal((html.match(/data-approval-status-badge="expired"/g) || []).length, 2, 'a pending row past expires_at is shown as expired');
  assert.ok(html.includes('data-approval-kpi-value="actionable">1<'), 'only the strict canDecide + pending + unexpired row is actionable');
  assert.ok(html.includes('Alpha (w1)'));
  assert.ok(html.includes('Beta (w2)'));
  assert.ok(html.includes('Workspace not recorded'));
  assert.ok(html.includes('project · p1'));
  assert.ok(html.includes('goal · goal-9'));
  assert.ok(html.includes('step · crit_1'));
  assert.ok(html.includes('approval request'));
  // List-level redaction: neither raw credentials nor emails can reach the DOM.
  assert.equal(html.includes('verysecret'), false);
  assert.equal(html.includes('hunter2'), false);
  assert.equal(html.includes('alice@example.com'), false);
  assert.equal(html.includes('agent@example.com'), false);
  assert.ok(html.includes('[redacted email]'));
  assert.ok(html.includes('[redacted]'));
  // Poll metadata is honest and bounded.
  assert.ok(html.includes('Polls GET /api/v1/approvals every 15 seconds only while this view is open and the page is visible'));
  assert.ok(typeof h.api.state.approvalsTimer === 'number' && h.api.state.approvalsTimer !== null);
});

test('S-02 filter, search, workspace/scope filters and keyboard handlers operate on the loaded rows', async () => {
  const { h } = await setup();
  const clickStatus = fn(h, 'selectApprovalStatus');
  const input = fn(h, 'handleApprovalsInput');
  const change = fn(h, 'handleApprovalsChange');
  const keydown = fn(h, 'handleApprovalsKeydown');
  const clear = fn(h, 'clearApprovalFilters');
  const rowsHtml = () => h.getElement('#v3-view').innerHTML;

  assert.equal(clickStatus('approved'), true);
  let html = rowsHtml();
  assert.equal((html.match(/data-approval-row=/g) || []).length, 2);
  assert.ok(html.includes('ap_approved') && html.includes('ap_beta'));
  assert.equal(html.includes('ap_decide'), false);
  assert.ok(/data-approval-status="approved" aria-pressed="true"/.test(html));
  assert.equal(clickStatus('revoked'), false, 'unsupported status is refused');
  assert.equal(h.api.state.approvalsStatus, 'approved');

  clickStatus('all');
  input({ id: 'v3-approvals-q', value: 'staging' });
  html = rowsHtml();
  assert.equal((html.match(/data-approval-row=/g) || []).length, 1);
  assert.ok(html.includes('ap_decide') && !html.includes('ap_approved'));
  assert.ok(html.includes('Showing 1 of 8 approvals.'));
  assert.ok(html.includes('value="staging"') || html.includes('value="staging"'.replace('"', '&quot;')), 'search text is reflected');

  // The redacted email address cannot be used to pull the raw value back.
  input({ id: 'v3-approvals-q', value: 'alice@example.com' });
  html = rowsHtml();
  assert.ok(html.includes('data-approvals-no-match="1"'));
  assert.equal(html.includes('ap_decide'), false);

  // Escape in the search input clears the query.
  const escaped = { key: 'Escape', target: { id: 'v3-approvals-q' }, preventDefault() { this.prevented = true; } };
  assert.equal(keydown(escaped), true);
  assert.equal(escaped.prevented, true);
  assert.equal(h.api.state.approvalsQuery, '');
  assert.equal((rowsHtml().match(/data-approval-row=/g) || []).length, 8);

  // Workspace filter uses an explicit derived workspace key, including w2.
  change({ dataset: { approvalFilter: 'workspace' }, value: 'workspace|w2' });
  html = rowsHtml();
  assert.equal((html.match(/data-approval-row=/g) || []).length, 1);
  assert.ok(html.includes('ap_beta'));
  assert.ok(/<option value="workspace\|w2" selected>Beta \(w2\)<\/option>/.test(html));

  // Scope filter narrows to the exact scope + target pair (clear workspace first).
  change({ dataset: { approvalFilter: 'workspace' }, value: 'all' });
  change({ dataset: { approvalFilter: 'scope' }, value: 'scope|goal|goal-9' });
  html = rowsHtml();
  assert.equal((html.match(/data-approval-row=/g) || []).length, 1);
  assert.ok(html.includes('ap_expired'));

  clear();
  assert.equal(h.api.state.approvalsStatus, 'all');
  assert.equal(h.api.state.approvalsQuery, '');
  assert.equal(h.api.state.approvalsWorkspace, 'all');
  assert.equal(h.api.state.approvalsScope, 'all');

  // Arrow keys move the status filter like a pressed-button group.
  const right = { key: 'ArrowRight', target: { dataset: { approvalStatus: 'all' } }, preventDefault() {} };
  assert.equal(keydown(right), true);
  assert.equal(h.api.state.approvalsStatus, 'pending');
  const left = { key: 'ArrowLeft', target: { dataset: { approvalStatus: 'pending' } }, preventDefault() {} };
  assert.equal(keydown(left), true);
  assert.equal(h.api.state.approvalsStatus, 'all');
  // A focused chip that differs from the active filter must drive the next move.
  const focusedRight = { key: 'ArrowRight', target: { dataset: { approvalStatus: 'pending' } }, preventDefault() {} };
  assert.equal(keydown(focusedRight), true);
  assert.equal(h.api.state.approvalsStatus, 'approved');
});

test('S-02 detail modal shows all required fields, redacts values, and shows honest not-recorded/timeline text', async () => {
  const { h } = await setup();
  const openDetail = fn(h, 'openApprovalDetail');
  assert.equal(openDetail('ap_decide'), true);
  assert.equal(h.getElement('#v3-modal').hidden, false);
  let modal = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(modal.startsWith('<h2 id="v3-modal-title">'), 'modal content carries the dialog label');
  assert.ok(modal.includes('data-approval-detail="ap_decide"'));
  for (const label of [
    'Operation &amp; scope', 'Operation detail', 'Kind / action', 'Requesting agent / requester', 'Workspace',
    'Exact operation scope', 'Requested permission', 'Risk classification', 'Execution source',
    'Execution environment', 'Affected external system / target', 'Relevant parameters', 'Expected impact',
    'Estimated cost', 'Alternatives', 'Rollback', 'Timing &amp; binding', 'Expiry', 'Approval timeline',
  ]) assert.ok(modal.includes(label), `detail label present: ${label}`);
  assert.ok(modal.includes('not recorded'), 'unavailable fields say not recorded');
  assert.ok(modal.includes('Timeline built only from fields returned by GET /api/v1/approvals. No separate audit endpoint was queried'));
  assert.ok(modal.includes('data-approval-timeline="1"'));
  assert.ok(modal.includes('Awaiting a decision'));
  assert.ok(modal.includes('recorded (approval.context)'));
  assert.equal(modal.includes('verysecret'), false);
  assert.equal(modal.includes('hunter2'), false);
  assert.equal(modal.includes('alice@example.com'), false);
  assert.equal(modal.includes('agent@example.com'), false);
  assert.ok(modal.includes('[redacted]'));
  assert.ok(modal.includes('[redacted email]'));
  assert.ok(modal.includes(digest('a')));
  assert.ok(modal.includes('High impact'));
  assert.ok(modal.includes('for="v3-approval-reason"'));
  assert.ok(modal.includes('maxlength="2000"'));
  assert.ok(modal.includes('data-approval-decide="approved"'));
  assert.ok(modal.includes('data-approval-decide="rejected"'));
  assert.ok(modal.includes('aria-labelledby="v3-approvals-timeline-title"'));
  assert.ok(modal.includes('aria-labelledby="v3-approvals-operation-title"'));
  assert.ok(modal.includes('role="alert"') === false, 'no error state before any failure');

  openDetail('ap_blocked');
  modal = h.getElement('#v3-modal-box').innerHTML;
  assert.equal(modal.includes('data-approval-decide='), false, 'canDecide !== true offers no decision control');
  assert.ok(modal.includes('data-approval-nondecidable="1"'));
  assert.ok(modal.includes('not authorized to approve this target'));

  for (const id of ['ap_stale', 'ap_expired']) {
    openDetail(id);
    modal = h.getElement('#v3-modal-box').innerHTML;
    assert.equal(modal.includes('data-approval-decide='), false, `${id} expired row offers no decision control`);
    assert.ok(modal.includes('Expired — no decision is offered'));
  }
  for (const id of ['ap_approved', 'ap_rejected', 'ap_invalidated']) {
    openDetail(id);
    modal = h.getElement('#v3-modal-box').innerHTML;
    assert.equal(modal.includes('data-approval-decide='), false, `${id} terminal row offers no decision control`);
    assert.ok(modal.includes('decisions are final'));
  }
});

test('S-02 pure gate requires strict canDecide===true, pending status and an unexpired row', () => {
  const h = createHarness();
  const actionable = fn(h, 'approvalIsActionable');
  const gate = fn(h, 'approvalDecisionGateReason');
  const effective = fn(h, 'approvalEffectiveStatus');
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  const base = { status: 'pending', canDecide: true, expiresAt: '2026-12-25T13:00:00.000Z' };
  assert.equal(actionable(base, now), true);
  for (const bad of [
    { ...base, canDecide: 'true' }, { ...base, canDecide: 1 }, { ...base, canDecide: false },
    { ...base, status: 'approved' }, { ...base, status: 'rejected' }, { ...base, status: 'expired' },
    { ...base, expiresAt: '2026-12-25T12:00:00.000Z' }, { ...base, expiresAt: '2026-12-25T11:59:59.000Z' },
    { ...base, expiredFlag: true },
  ]) assert.equal(actionable(bad, now), false);
  assert.equal(effective(base, now), 'pending');
  assert.equal(effective(base, now + 3600000), 'expired');
  assert.ok(gate({ ...base, canDecide: false, decisionBlockedReason: 'only the schedule owner may decide this run-now approval' }, now)
    .includes('only the schedule owner may decide this run-now approval'));
  assert.ok(gate({ ...base, expiresAt: '2026-12-25T11:00:00.000Z' }, now).startsWith('Expired — no decision is offered'));
  assert.ok(gate({ ...base, status: 'approved' }, now).includes('decisions are final'));
  // The redactor is pure and covers the requested token/password/secret/email classes.
  const redact = fn(h, 'approvalRedactText');
  const out = redact('token=abc123 secret: "s3" password: hunter2 Authorization: Bearer abcdefghijk alice@example.com sk-abc1234567890');
  for (const raw of ['abc123', '"s3"', 'hunter2', 'abcdefghijk', 'alice@example.com', 'sk-abc1234567890']) {
    assert.equal(out.includes(raw), false, `redactor hides ${raw}`);
  }
  assert.ok(out.includes('[redacted]') && out.includes('[redacted credential]') && out.includes('[redacted token]') && out.includes('[redacted email]'));
  // The normalizer is an explicit allow-list: raw payload fields are never carried into state.
  const normalize = fn(h, 'normalizeApprovalRow');
  const normalized = normalize({ id: 'ap_x', kind: 'k', status: 'pending', payload: { password: 'rawsecret' }, payload_json: '{"secret":"rawsecret"}', payload_hash: digest('a') });
  assert.equal(JSON.stringify(normalized).includes('rawsecret'), false);
  assert.equal(JSON.stringify(normalized).includes('payload_json'), false);
  assert.equal('payload' in normalized, false);
});

test('S-02 rejection captures the optional reason, opens a confirmation, posts only supported fields and refreshes', async () => {
  const { h, mock } = await setup();
  assert.equal(h.api.state.view, 'approvals');
  assert.equal(fn(h, 'openApprovalDetail')('ap_decide'), true);
  // Simulate typing into the detail textarea (the harness has no HTML parser).
  h.document.getElementById('v3-approval-reason').value = 'Safer rollback required <script>';
  modalClick(h, { approvalDecide: 'rejected', approvalId: 'ap_decide' });
  let modal = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(modal.includes('data-approval-confirm="rejected"'));
  assert.ok(modal.includes('Confirm reject'));
  assert.ok(modal.includes('This decision is final'));
  assert.ok(modal.includes('Safer rollback required &lt;script&gt;'));
  assert.equal(modal.includes('<script>'), false, 'reason is escaped');
  assert.ok(modal.includes('data-approval-back="ap_decide"'));
  assert.ok(modal.includes(digest('a')));
  const pendingConfirm = JSON.parse(JSON.stringify(h.api.state.approvalsConfirm));
  assert.deepEqual(pendingConfirm, { id: 'ap_decide', decision: 'rejected', reason: 'Safer rollback required <script>' });

  const before = mock.model.getCount;
  const ok = await fn(h, 'submitApprovalDecision')(h.api.state.approvalsConfirm.id, h.api.state.approvalsConfirm.decision, h.api.state.approvalsConfirm.reason);
  assert.equal(ok, true);
  assert.equal(mock.model.postCalls.length, 1);
  const call = mock.model.postCalls[0];
  assert.equal(call.pathname, '/api/v1/approvals/ap_decide/decide');
  assert.deepEqual(call.body, {
    decision: 'rejected', digest: digest('a'), revision: 3, goalId: 'goal-1', stepId: 'crit_1',
    criterionHash: digest('c'), reason: 'Safer rollback required <script>',
  });
  assert.equal('decidedBy' in call.body, false, 'server derives the actor; no client actor field is sent');
  assert.ok(mock.model.getCount > before, 'list is re-read after the decision');
  assert.equal(h.api.state.approvals.find((row) => row.id === 'ap_decide').status, 'rejected');
  assert.equal(h.api.state.approvalsBusy, null);
  assert.ok(h.api.state.approvalsNotice.includes('Decision recorded for ap_decide'));
  assert.ok(h.getElement('#v3-view').innerHTML.includes('Decision recorded for ap_decide'));
  assert.equal(h.getElement('#v3-modal').hidden, true, 'modal closes after the refresh');
  assert.equal(h.api.state.approvalsDecisionError, null);
});

test('S-02 approve confirmation can omit reason and binding fields that the row did not record', async () => {
  const seed = [{
    id: 'ap_simple', kind: 'workspace.export', scope: 'workspace', scope_id: 'w2', status: 'pending',
    payload_hash: digest('9'), requested_by: 'agent-simple', expires_at: iso(Date.now() + 3600000),
    operationDetail: 'Export a workspace summary', contextRecorded: true, canDecide: true, highImpact: false,
  }];
  const { h, mock } = await setup({ seed });
  assert.equal(fn(h, 'openApprovalConfirm')('ap_simple', 'approved', ''), true);
  let modal = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(modal.includes('data-approval-confirm="approved"'));
  assert.ok(modal.includes('Confirm approve'));
  assert.ok(modal.includes('This decision is final'));
  assert.ok(modal.includes(digest('9')));
  const ok = await fn(h, 'submitApprovalDecision')('ap_simple', 'approved', '');
  assert.equal(ok, true);
  assert.deepEqual(mock.model.postCalls[0].body, { decision: 'approved', digest: digest('9') });
  assert.equal(mock.model.rows[0].status, 'approved');
});

test('S-02 backend refusal is shown, the list is re-read, and no optimistic state is kept', async () => {
  const behavior = {
    decideError: {
      status: 409, message: 'approval ap_decide is no longer pending', code: 'approval/already-decided',
      updateRow: { status: 'rejected', canDecide: false, decided_by: 'other-actor', decided_at: iso(Date.now()) },
    },
  };
  const { h, mock } = await setup({ behavior });
  fn(h, 'openApprovalDetail')('ap_decide');
  const before = mock.model.getCount;
  const ok = await fn(h, 'submitApprovalDecision')('ap_decide', 'approved', '');
  assert.equal(ok, false);
  assert.equal(mock.model.postCalls.length, 1);
  assert.ok(mock.model.getCount > before, 'refresh happens after a failed decision too');
  let modal = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(modal.includes('approval ap_decide is no longer pending'));
  assert.ok(modal.includes('data-approval-decision-error="1"'));
  assert.ok(modal.includes('This approval is rejected — decisions are final'));
  assert.equal(modal.includes('data-approval-decide='), false, 'refreshed terminal row exposes no buttons');
  assert.ok(h.api.state.approvalsDecisionError.includes('no longer pending'));
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Decision not recorded.'));
  assert.equal(h.api.state.approvals.find((row) => row.id === 'ap_decide').status, 'rejected');
  assert.equal(h.api.state.approvalsBusy, null);
});

test('S-02 gated rows send nothing when submitted directly (no client-side authority, no fake approval)', async () => {
  const { h, mock } = await setup();
  for (const id of ['ap_blocked', 'ap_stale', 'ap_expired', 'ap_approved', 'ap_invalidated']) {
    assert.equal(fn(h, 'openApprovalConfirm')(id, 'approved', ''), false, `${id} cannot open a confirm`);
    const ok = await fn(h, 'submitApprovalDecision')(id, 'approved', '');
    assert.equal(ok, false, `${id} cannot submit`);
  }
  assert.equal(mock.model.postCalls.length, 0, 'no POST was sent for any non-decidable/expired/terminal row');
  assert.equal(h.api.state.approvals.find((row) => row.id === 'ap_decide').status, 'pending');
  // A reason longer than the backend limit is rejected before any request.
  fn(h, 'openApprovalDetail')('ap_decide');
  const tooLong = await fn(h, 'submitApprovalDecision')('ap_decide', 'rejected', 'x'.repeat(2001));
  assert.equal(tooLong, false);
  assert.equal(mock.model.postCalls.length, 0);
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('max 2000 characters'));
});

test('S-02 loading, empty and error states render honestly and Retry re-reads the real list endpoint', async () => {
  // Loading state: hold the first approvals GET open.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const held = createHarness({
    workspaces: [{ id: 'w1', name: 'Alpha', isDefault: true }],
    onFetch: async ({ pathname }) => {
      if (pathname === '/api/v1/approvals') { await gate; return { approvals: fixtureRows() }; }
      return undefined;
    },
  });
  await held.api.bootNavigation();
  const loadingView = held.api.setView('approvals');
  await tick(10);
  assert.ok(held.getElement('#v3-view').innerHTML.includes('Loading approvals…'));
  assert.ok(held.getElement('#v3-view').innerHTML.includes('data-approvals-loading="1"'));
  release();
  await loadingView;
  await tick(30);
  assert.equal(held.api.state.approvalsLoaded, true);
  held.api.state.approvalsTimer && fn(held, 'stopApprovalsPolling')();

  // Empty state.
  const empty = await setup({ seed: [] });
  const emptyHtml = empty.h.getElement('#v3-view').innerHTML;
  assert.ok(emptyHtml.includes('No approvals recorded yet'));
  assert.ok(emptyHtml.includes('data-approvals-empty="1"'));
  assert.ok(emptyHtml.includes('data-approval-count="all">0<'));

  // Initial load error, then Retry succeeds through the real button path.
  const failed = await setup({ behavior: { loadError: { status: 503, message: 'runtime temporarily unavailable' } } });
  let html = failed.h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('Approvals could not be loaded'));
  assert.ok(html.includes('runtime temporarily unavailable'));
  assert.ok(html.includes('data-approval-refresh="1"'));
  assert.equal(failed.h.api.state.approvalsLoaded, false);
  assert.equal(failed.h.api.state.approvals.length, 0);
  failed.mock.model.loadError = null;
  const retry = { dataset: { approvalRefresh: '1' }, closest() { return this; } };
  failed.h.api.handleViewClick({ target: retry, preventDefault() {} });
  await tick(40);
  assert.equal(failed.h.api.state.approvalsLoaded, true);
  assert.equal(failed.h.api.state.approvals.length, 8);
  html = failed.h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-approvals-summary="1"'));
  assert.equal(html.includes('data-approvals-error="1"'), false);
  fn(failed.h, 'stopApprovalsPolling')();
});

test('S-02 polling stops when hidden or unloaded, resumes when visible, and stops when leaving the view', async () => {
  const { h, mock } = await setup();
  assert.equal(typeof h.api.state.approvalsTimer, 'number');
  const first = h.timers.get(h.api.state.approvalsTimer);
  assert.equal(first.ms, 15000);
  let before = mock.model.getCount;
  await first.fn();
  await tick(30);
  assert.equal(mock.model.getCount, before + 1, 'poll performs one GET /api/v1/approvals');
  assert.ok(h.api.state.approvalsTimer, 'poll re-arms while visible');

  h.document.hidden = true;
  const hiddenBefore = mock.model.getCount;
  const hiddenResult = await h.timers.get(h.api.state.approvalsTimer).fn();
  await tick(5);
  assert.equal(hiddenResult, undefined);
  assert.equal(mock.model.getCount, hiddenBefore, 'hidden page does not fetch');
  assert.equal(h.api.state.approvalsTimer, null, 'hidden page leaves no timer armed');
  h.document.dispatch('visibilitychange', {});
  await tick(5);
  assert.equal(mock.model.getCount, hiddenBefore, 'hidden visibilitychange does not fetch');
  assert.equal(h.api.state.approvalsTimer, null);

  h.document.hidden = false;
  h.document.dispatch('visibilitychange', {});
  await tick(30);
  assert.equal(mock.model.getCount, hiddenBefore + 1, 'visible again refreshes');
  assert.ok(h.api.state.approvalsTimer, 'visible again re-arms');
  assert.equal((h.windowListeners.get('pagehide') || []).length, 1);
  assert.equal((h.windowListeners.get('beforeunload') || []).length, 1);
  for (const listener of h.windowListeners.get('pagehide') || []) listener({});
  assert.equal(h.api.state.approvalsTimer, null, 'pagehide clears the timer');
  // Leaving the view clears any timer too (the next loadCurrentView stops it).
  h.document.dispatch('visibilitychange', {});
  await tick(20);
  assert.ok(h.api.state.approvalsTimer);
  await h.api.setView('chat');
  await tick(20);
  assert.equal(h.api.state.view, 'chat');
  assert.equal(h.api.state.approvalsTimer, null, 'leaving Approvals stops its polling');
});

test('S-02 Action Required routes approval-source rows to the dedicated inbox and keeps other actions unchanged', async () => {
  const { h, mock } = await setup();
  h.api.state.actions = [
    { id: 'act_approval', source: 'approval', refId: 'ap_decide', title: 'Deploy release', detail: 'Approval requested', kind: 'approval', requestedBy: 'agent' },
    { id: 'act_manual', source: 'manual_proposal', refId: 'pp_1', title: 'Permission proposal', detail: 'Needs review', kind: 'manual' },
  ];
  fn(h, 'renderActions')();
  const html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-view="approvals"'));
  assert.ok(html.includes('data-approval-review="ap_decide"'));
  assert.equal(html.includes('data-resolve-action="act_approval"'), false, 'approval rows no longer expose the old bare-decision button');
  assert.ok(html.includes('data-resolve-action="act_manual" data-status="resolved"'));
  assert.ok(html.includes('data-resolve-action="act_manual" data-status="rejected"'));
  // The old resolve path redirects instead of posting a bare approval decision.
  const postsBefore = mock.model.postCalls.length;
  await fn(h, 'resolveAction')('act_approval', 'resolved');
  assert.equal(mock.model.postCalls.length, postsBefore);
  assert.equal(h.api.state.view, 'approvals');
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('data-approval-detail="ap_decide"'));
});
