// V6.4 §11 / O04 — HTTP wiring for scoped emergency controls.
//
// Real createApp + real routes + in-memory SQLite (real migrations, then the
// EmergencyControlService's additive schema at boot). Synthetic data only; no
// network or paid call. The real DurablePromptScheduler is never started
// (autoStartScheduler:false): the DB dispatch triggers written by the service
// are what block a claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { EmergencyControlService } from '../../../packages/shall-product/src/emergencyControl.js';

const GOOGLE_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: '1234567890-w68emg.apps.googleusercontent.com',
  SHALL_GOOGLE_CLIENT_SECRET: 'w68-emergency-test-only-client-secret',
  SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43168/api/v1/auth/google/callback',
});

const ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
]);

async function withEnv(overrides, run) {
  const keys = [...new Set([...ENV_KEYS, ...Object.keys(overrides)])];
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    for (const key of keys) {
      const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

function createRuntime(extra = {}) {
  return createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, ...extra,
  });
}

async function call(runtime, method, path, { cookie, body, headers } = {}) {
  const h = { ...(headers ?? {}) };
  if (cookie) h.cookie = cookie;
  let payload;
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, { method, headers: h, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

// ---------------------------------------------------------------------------
// Fixtures: all ids are per-in-memory-DB synthetic.
// ---------------------------------------------------------------------------

function ownerOrgWorkspace(runtime) {
  const row = runtime.db.prepare(`SELECT w.id AS workspaceId, w.org_id AS orgId, o.tenant_id AS tenantId
      FROM workspaces w JOIN organizations o ON o.id = w.org_id
      JOIN org_members m ON m.org_id = w.org_id
      WHERE m.user_id = ? ORDER BY w.created_at ASC, w.id ASC LIMIT 1`).get(runtime.bootstrap.owner.id);
  assert.ok(row, 'bootstrap owner workspace must exist');
  return row;
}

async function createProject(runtime, { cookie, workspaceId, name = 'Emergency route project' } = {}) {
  const r = await call(runtime, 'POST', '/api/v1/projects', { cookie, body: { name, workspaceId } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.project.id;
}

async function createPrompt(runtime, { cookie, projectId, text = 'emergency route prompt' } = {}) {
  const r = await call(runtime, 'POST', '/api/v1/prompts', { cookie, body: { projectId, promptText: text } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}

function setPromptStatus(runtime, id, status) {
  runtime.db.prepare('UPDATE prompt_runs SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, new Date().toISOString(), id);
}

function markPromptMetadata(runtime, id, patch) {
  const row = runtime.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(id);
  let current = {};
  try { current = row?.metadata_json ? JSON.parse(row.metadata_json) : {}; } catch { current = {}; }
  runtime.db.prepare('UPDATE prompt_runs SET metadata_json = ? WHERE id = ?')
    .run(JSON.stringify({ ...current, ...patch }), id);
}

function setPromptAgent(runtime, id, agentId) {
  runtime.db.prepare("UPDATE prompt_runs SET context_json = json_set(context_json, '$.agentId', ?) WHERE id = ?")
    .run(agentId, id);
}

function sessionCookie(runtime, userId) {
  const created = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${created.token}`;
}

function addMemberUser(runtime, { userId, role, email }) {
  const { orgId, tenantId } = ownerOrgWorkspace(runtime);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, email, `Emergency ${role}`, role, 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, role);
  runtime.accountMigration.ensureAccountForUser(userId);
  return { cookie: sessionCookie(runtime, userId), userId };
}

function addOtherTenant(runtime) {
  const db = runtime.db;
  const tenantId = 't_emg_other';
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(tenantId, 'emg-other', 'Emergency Other Tenant');
  db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_emg_other', tenantId, 'emg-other@example.invalid', 'Emergency Other Owner', 'org_owner', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run('o_emg_other', tenantId, 'Emergency Other Org');
  db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run('o_emg_other', 'u_emg_other', 'org_owner');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run('w_emg_other', 'o_emg_other', 'Emergency Other WS');
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)")
    .run('p_emg_other', 'w_emg_other', 'Emergency Other Project', 'greenfield', 'active');
  runtime.accountMigration.ensureAccountForUser('u_emg_other');
  return {
    cookie: sessionCookie(runtime, 'u_emg_other'),
    userId: 'u_emg_other', workspaceId: 'w_emg_other', projectId: 'p_emg_other',
    orgId: 'o_emg_other', tenantId,
  };
}

function createActiveGoal(runtime, { workspaceId, projectId, limitUsd = 0, title = 'Emergency fixture goal' }) {
  const actorId = runtime.bootstrap.owner.id;
  const created = runtime.goals.create({
    actorId, workspaceId, projectId, title,
    objective: 'fixture goal for scoped emergency HTTP controls',
    acceptanceCriteria: [{ id: 'crit_1', text: 'fixture acceptance criterion', weight: 1 }],
    scope: ['fixture'], exclusions: [], priority: 'normal',
    budget: { limitUsd },
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
  });
  runtime.goals.activate({ goalId: created.id, actorId });
  return created.id;
}

// ---------------------------------------------------------------------------
// 1. Boot schema + legacy single-owner contract (auth unconfigured).
// ---------------------------------------------------------------------------

test('V6.4 emergency API: boot creates the additive schema/triggers; legacy owner lists, pauses a workspace, is blocked from claiming and can resume', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      assert.ok(runtime.emergencyControl instanceof EmergencyControlService);
      assert.ok(runtime.scheduler && typeof runtime.scheduler.tick === 'function', 'the existing scheduler is reused; no new scheduler');
      const tables = runtime.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'emergency_%' ORDER BY name").all().map((r) => r.name);
      assert.deepEqual(tables, ['emergency_freeze_scopes', 'emergency_stop_events', 'emergency_stop_targets', 'emergency_stops']);
      const triggers = runtime.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_emergency_%' ORDER BY name").all().map((r) => r.name);
      for (const name of [
        'trg_emergency_dispatch_prompt_update_v1', 'trg_emergency_dispatch_prompt_insert_v1',
        'trg_emergency_dispatch_goal_update_v1', 'trg_emergency_dispatch_goal_insert_v1',
        'trg_emergency_dispatch_goal_claim_v1', 'trg_emergency_dispatch_task_lease_v1',
        'trg_emergency_dispatch_compute_lease_v1',
      ]) assert.ok(triggers.includes(name), `missing trigger ${name}`);

      const empty = await call(runtime, 'GET', '/api/v1/emergency/stops');
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.data, { stops: [], count: 0, includeResumed: false, limit: 100 });

      const { workspaceId, orgId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { workspaceId });
      const promptId = await createPrompt(runtime, { projectId });

      // Bind a work item + checkpoint so the preserved checkpoint is reported.
      runtime.db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage) VALUES (?,?,?,?,?)")
        .run('wi_emg_1', projectId, 'task', 'Emergency task', 'in_progress');
      runtime.db.prepare('UPDATE prompt_runs SET work_item_id = ? WHERE id = ?').run('wi_emg_1', promptId);
      runtime.db.prepare('INSERT INTO checkpoints (id, work_item_id, status, milestone, git_rev, snapshot_ref) VALUES (?,?,?,?,?,?)')
        .run('ck_emg_1', 'wi_emg_1', 'verified', 'milestone', 'abc123', 'snap://emg');
      const checkpointBefore = runtime.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get('ck_emg_1');

      const created = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scope: 'workspace', scopeId: workspaceId, reason: 'legacy pause' },
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      const stop = created.data;
      assert.equal(stop.control, 'pause_workspace');
      assert.deepEqual(stop.scope, { type: 'workspace', id: workspaceId });
      assert.equal(stop.reason, 'legacy pause');
      assert.equal(stop.status, 'confirmed');
      assert.equal(stop.active, true);
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'workspace' && f.id === workspaceId));
      assert.equal(stop.effects.find((e) => e.kind === 'prompt_run' && e.id === promptId)?.effect, 'queued_preserved');
      assert.equal(stop.checkpoints.preserved, 1);
      assert.deepEqual(stop.checkpoints.ids, ['ck_emg_1']);
      assert.deepEqual(stop.goalsRequiringResume, []);

      // The DB trigger from the service blocks the unmodified scheduler's claim UPDATE.
      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(promptId),
        /emergency dispatch frozen/);
      // The JS pre-check reports the same blocker.
      const gate = runtime.emergencyControl.checkDispatch({ promptRunId: promptId });
      assert.equal(gate.allowed, false);
      assert.ok(gate.blockers.some((b) => b.stopId === stop.stopId && b.freezeScope.id === workspaceId));

      // Read routes.
      const got = await call(runtime, 'GET', `/api/v1/emergency/stops/${stop.stopId}`);
      assert.equal(got.status, 200);
      assert.equal(got.data.stopId, stop.stopId);
      const effects = await call(runtime, 'GET', `/api/v1/emergency/stops/${stop.stopId}/effects`);
      assert.equal(effects.status, 200);
      assert.equal(effects.data.stopId, stop.stopId);
      assert.equal(effects.data.status, 'confirmed');
      assert.ok(effects.data.effects.some((e) => e.id === promptId));
      const audit = await call(runtime, 'GET', `/api/v1/emergency/stops/${stop.stopId}/audit`);
      assert.equal(audit.status, 200);
      const names = audit.data.events.map((e) => e.event);
      assert.ok(names.includes('requested') && names.includes('dispatch_frozen') && names.includes('confirmed'));

      // Active list shows it; resumed list filters it.
      const listed = await call(runtime, 'GET', '/api/v1/emergency/stops');
      assert.equal(listed.status, 200);
      assert.equal(listed.data.count, 1);
      assert.equal(listed.data.stops[0].stopId, stop.stopId);

      const resumed = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'all clear' } });
      assert.equal(resumed.status, 200, JSON.stringify(resumed.data));
      assert.equal(resumed.data.status, 'resumed');
      assert.equal(resumed.data.active, false);
      assert.equal(resumed.data.resumeReason, 'all clear');
      assert.deepEqual(resumed.data.goalsRequiringResume, []);

      const afterResumeList = await call(runtime, 'GET', '/api/v1/emergency/stops');
      assert.equal(afterResumeList.data.count, 0);
      const allList = await call(runtime, 'GET', '/api/v1/emergency/stops?includeResumed=1');
      assert.equal(allList.data.count, 1);
      assert.equal(allList.data.stops[0].status, 'resumed');

      // The freeze is lifted: the same claim UPDATE now succeeds; checkpoint untouched.
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(promptId));
      assert.deepEqual(runtime.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get('ck_emg_1'), checkpointBefore);

      // The per-request legacy session is never exposed and is revoked in finally.
      const liveSessions = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions WHERE revoked_at IS NULL').get().c;
      assert.equal(liveSessions, 0);
      assert.ok(orgId);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 2. Requested vs confirmed vs acknowledged vs resumed.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: running prompt yields requested; confirm is 409 until reconciled; acknowledge and ack:true confirm; resume is explicit', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { workspaceId });

      const run1 = await createPrompt(runtime, { projectId, text: 'in-flight run 1' });
      setPromptStatus(runtime, run1, 'running');
      const requestedRes = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scopeId: workspaceId, reason: 'in flight' },
      });
      assert.equal(requestedRes.status, 201, JSON.stringify(requestedRes.data));
      const requested = requestedRes.data;
      assert.equal(requested.status, 'requested');
      assert.deepEqual(requested.pending.map((p) => p.id), [run1]);
      assert.equal(runtime.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(run1).cancel_requested, 1);
      assert.ok(requested.irreversibleEffects.some((e) => e.kind === 'prompt_run' && e.id === run1 && e.effect === 'cancel_requested'));

      const confirm = await call(runtime, 'POST', `/api/v1/emergency/stops/${requested.stopId}/confirm`);
      assert.equal(confirm.status, 409);
      assert.equal(confirm.data.code, 'emergency/stop-not-confirmed');
      assert.equal(confirm.data.details.stopId, requested.stopId);
      assert.ok(confirm.data.details.pending.some((p) => p.id === run1));

      const reconcile = await call(runtime, 'POST', `/api/v1/emergency/stops/${requested.stopId}/reconcile`);
      assert.equal(reconcile.status, 200);
      assert.equal(reconcile.data.status, 'requested');
      assert.deepEqual(reconcile.data.pending.map((p) => p.id), [run1]);

      const earlyResume = await call(runtime, 'POST', `/api/v1/emergency/stops/${requested.stopId}/resume`, { body: { reason: 'too early' } });
      assert.equal(earlyResume.status, 409);
      assert.equal(earlyResume.data.code, 'emergency/stop-not-confirmed');

      // The scheduler's real finalize sets status='cancelled' (same DB state change).
      setPromptStatus(runtime, run1, 'cancelled');
      const confirmed = await call(runtime, 'POST', `/api/v1/emergency/stops/${requested.stopId}/reconcile`);
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.data.status, 'confirmed');
      assert.equal(confirmed.data.pending.length, 0);

      const resumed = await call(runtime, 'POST', `/api/v1/emergency/stops/${requested.stopId}/resume`, { body: { reason: 'clear' } });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.data.status, 'resumed');
      // Resume never requeues cancelled work.
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(run1).status, 'cancelled');

      // ---- acknowledge path: run still running, ack confirms ------------------
      const run2 = await createPrompt(runtime, { projectId, text: 'in-flight run 2' });
      setPromptStatus(runtime, run2, 'running');
      const stop2Res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scope: 'workspace', scopeId: workspaceId },
      });
      assert.equal(stop2Res.status, 201);
      assert.equal(stop2Res.data.status, 'requested');
      const ackBad = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop2Res.data.stopId}/acknowledge`, { body: { promptRunId: 'pr_not_a_target' } });
      assert.equal(ackBad.status, 400);
      assert.equal(ackBad.data.code, 'emergency/invalid-input');
      const ack2 = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop2Res.data.stopId}/acknowledge`, {
        body: { promptRunId: run2, note: 'runtime saw cancel' },
      });
      assert.equal(ack2.status, 200, JSON.stringify(ack2.data));
      assert.equal(ack2.data.status, 'confirmed');
      assert.equal(ack2.data.pending.length, 0);
      const audit2 = await call(runtime, 'GET', `/api/v1/emergency/stops/${stop2Res.data.stopId}/audit`);
      const ev2 = audit2.data.events.map((e) => e.event);
      assert.ok(ev2.includes('in_flight_acknowledged') && ev2.includes('confirmed'));

      // The scheduler's finalize then moves the acknowledged run to cancelled.
      setPromptStatus(runtime, run2, 'cancelled');
      const resume2 = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop2Res.data.stopId}/resume`, { body: {} });
      assert.equal(resume2.status, 200);
      assert.equal(resume2.data.status, 'resumed');

      // ---- ack:true in the create request confirms it ------------------------
      const run3 = await createPrompt(runtime, { projectId, text: 'in-flight run 3' });
      setPromptStatus(runtime, run3, 'running');
      const ackCreate = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scopeId: workspaceId, ack: true, reason: 'ack on create' },
      });
      assert.equal(ackCreate.status, 201, JSON.stringify(ackCreate.data));
      assert.equal(ackCreate.data.status, 'confirmed');
      assert.deepEqual(ackCreate.data.acknowledged, [run3]);
      assert.equal(ackCreate.data.pending.length, 0);

      // ---- force:true resumes a requested stop explicitly --------------------
      // The previous ackCreate stop still freezes the workspace; lift it first.
      const resume3 = await call(runtime, 'POST', `/api/v1/emergency/stops/${ackCreate.data.stopId}/resume`, { body: {} });
      assert.equal(resume3.status, 200);
      const run4 = await createPrompt(runtime, { projectId, text: 'in-flight run 4' });
      setPromptStatus(runtime, run4, 'running');

      const stop4Res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scopeId: workspaceId },
      });
      assert.equal(stop4Res.status, 201);
      assert.equal(stop4Res.data.status, 'requested');
      const forced = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop4Res.data.stopId}/resume`, {
        body: { reason: 'operator override', force: true },
      });
      assert.equal(forced.status, 200, JSON.stringify(forced.data));
      assert.equal(forced.data.status, 'resumed');
      assert.ok(forced.data.pendingAtResume.length >= 1);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 3. stop_current_task — task/prompt scope (with work item + checkpoint).
// ---------------------------------------------------------------------------

test('V6.4 emergency API: stop_current_task freezes its task only, cancels queued work on the work item, preserves checkpoints and leaves unrelated work claimable', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { workspaceId });
      const run = await createPrompt(runtime, { projectId, text: 'task run' });
      const sibling = await createPrompt(runtime, { projectId, text: 'queued sibling on work item' });
      const unrelated = await createPrompt(runtime, { projectId, text: 'unrelated queued prompt' });
      runtime.db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage) VALUES (?,?,?,?,?)")
        .run('wi_task_1', projectId, 'task', 'Task scoped work item', 'in_progress');
      // Only the running prompt and its queued sibling belong to this work item.
      runtime.db.prepare('UPDATE prompt_runs SET work_item_id = ? WHERE id IN (?, ?)').run('wi_task_1', run, sibling);
      runtime.db.prepare('INSERT INTO checkpoints (id, work_item_id, status, milestone, git_rev, snapshot_ref) VALUES (?,?,?,?,?,?)')
        .run('ck_task_1', 'wi_task_1', 'verified', 'task milestone', 'def456', 'snap://task');
      const checkpointBefore = runtime.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get('ck_task_1');
      setPromptStatus(runtime, run, 'running');

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_current_task', scope: 'task', scopeId: run, reason: 'stop this task' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.control, 'stop_current_task');
      assert.deepEqual(stop.scope, { type: 'task', id: run });
      assert.equal(stop.status, 'requested');
      assert.deepEqual(stop.pending.map((p) => p.id), [run]);
      assert.equal(stop.effects.find((e) => e.id === sibling)?.effect, 'cancelled_queued');
      assert.equal(stop.checkpoints.preserved, 1);
      assert.deepEqual(stop.checkpoints.ids, ['ck_task_1']);
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'task' && f.id === run));
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'task' && f.id === 'wi_task_1'));

      // The queued sibling was cancelled and no longer claimable; the task id is frozen.
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(sibling).status, 'cancelled');
      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(sibling),
        /emergency dispatch frozen|cancel_requested/);
      // A different prompt in the same project is unaffected.
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(unrelated));
      assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: unrelated }).allowed, true);

      const ack = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/acknowledge`, { body: { promptRunId: run } });
      assert.equal(ack.status, 200);
      assert.equal(ack.data.status, 'confirmed');
      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: {} });
      assert.equal(resume.status, 200);
      assert.equal(resume.data.status, 'resumed');
      // Resume never restores the cancelled sibling or un-fences history.
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(sibling).status, 'cancelled');
      assert.deepEqual(runtime.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get('ck_task_1'), checkpointBefore);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 4. stop_agent — agent scope, lifecycle pause + assignment release.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: stop_agent pauses the agent, releases assignments and resume restores only lifecycle', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId, orgId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { workspaceId });
      runtime.db.prepare('INSERT INTO agent_definitions (id, org_id, name, role, lifecycle_status) VALUES (?,?,?,?,?)')
        .run('ag_emg_1', orgId, 'Emergency Agent', 'builder', 'active');

      const run = await createPrompt(runtime, { projectId, text: 'agent run' });
      setPromptAgent(runtime, run, 'ag_emg_1');
      setPromptStatus(runtime, run, 'running');
      runtime.db.prepare('INSERT INTO agent_assignments (id, agent_id, task_ref, status) VALUES (?,?,?,?)')
        .run('asg_emg_1', 'ag_emg_1', run, 'assigned');

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_agent', scopeId: 'ag_emg_1', reason: 'agent runaway' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.control, 'stop_agent');
      assert.deepEqual(stop.scope, { type: 'agent', id: 'ag_emg_1' });
      assert.equal(stop.status, 'requested');
      assert.deepEqual(stop.pending.map((p) => p.id), [run]);
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'agent' && f.id === 'ag_emg_1'));
      assert.equal(runtime.db.prepare('SELECT lifecycle_status FROM agent_definitions WHERE id = ?').get('ag_emg_1').lifecycle_status, 'paused');
      assert.equal(runtime.db.prepare('SELECT status FROM agent_assignments WHERE id = ?').get('asg_emg_1').status, 'released');
      assert.ok(stop.irreversibleEffects.some((e) => e.kind === 'agent_assignment' && e.id === 'asg_emg_1' && e.effect === 'released'));

      const ack = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/acknowledge`, { body: { promptRunId: run } });
      assert.equal(ack.status, 200);
      assert.equal(ack.data.status, 'confirmed');

      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'agent ok' } });
      assert.equal(resume.status, 200);
      assert.equal(resume.data.status, 'resumed');
      assert.equal(runtime.db.prepare('SELECT lifecycle_status FROM agent_definitions WHERE id = ?').get('ag_emg_1').lifecycle_status, 'active');
      // Assignment release is irreversible: resume does not re-assign.
      assert.equal(runtime.db.prepare('SELECT status FROM agent_assignments WHERE id = ?').get('asg_emg_1').status, 'released');
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 5. pause_all_authorized_jobs — account scope freezes every manageable workspace.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: pause_all_authorized_jobs freezes every manageable workspace, pauses goals, excludes another tenant and keeps goals paused after resume', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId: ws1, orgId } = ownerOrgWorkspace(runtime);
      runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run('w_emg_ws2', orgId, 'Emergency Second WS');
      const ws2 = 'w_emg_ws2';
      const p1 = await createProject(runtime, { workspaceId: ws1, name: 'P1' });
      const p2 = await createProject(runtime, { workspaceId: ws2, name: 'P2' });
      const q1 = await createPrompt(runtime, { projectId: p1, text: 'ws1 queued' });
      const q2 = await createPrompt(runtime, { projectId: p2, text: 'ws2 queued' });
      const goalId = createActiveGoal(runtime, { workspaceId: ws1, projectId: p1 });
      assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'active');

      // Another tenant's work must never be touched.
      const other = addOtherTenant(runtime);
      const otherPromptId = 'pr_emg_other_q';
      runtime.db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, title, status, position, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(otherPromptId, other.projectId, 'other tenant queued', 'other', 'queued', 1,
        new Date().toISOString(), new Date().toISOString());

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_all_authorized_jobs', reason: 'account-wide pause' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.control, 'pause_all_authorized_jobs');
      assert.equal(stop.scope.type, 'account');
      assert.equal(stop.status, 'confirmed');
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'workspace' && f.id === ws1));
      assert.ok(stop.freezeScopes.some((f) => f.kind === 'workspace' && f.id === ws2));
      assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'paused');
      assert.ok(stop.effects.some((e) => e.kind === 'goal' && e.id === goalId && e.effect === 'paused'));

      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(q1), /emergency dispatch frozen/);
      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(q2), /emergency dispatch frozen/);
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(otherPromptId));

      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'resume account' } });
      assert.equal(resume.status, 200);
      assert.equal(resume.data.status, 'resumed');
      assert.deepEqual(resume.data.goalsRequiringResume, [goalId]);
      // Paused goals need their own explicit GoalService resume; emergency resume never resumes them.
      assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'paused');
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(q1));
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(q2));

      // Effects overview aggregates the irreversible list (nothing irreversible here).
      const effects = await call(runtime, 'GET', '/api/v1/emergency/effects');
      assert.equal(effects.status, 200);
      assert.equal(effects.data.stopCount, 0, 'a resumed stop is excluded unless includeResumed=1');
      const withResumed = await call(runtime, 'GET', '/api/v1/emergency/effects?includeResumed=1');
      assert.equal(withResumed.data.stopCount, 1);
      assert.equal(withResumed.data.irreversibleCount, 0);
      assert.ok(withResumed.data.checkpoints.preserved >= 0);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 6. stop_paid_operations — paid-only freeze + spending revocation.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: stop_paid_operations freezes paid work only, revokes in-scope spending, and resume never restores grants or categories', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const ownerId = runtime.bootstrap.owner.id;
      const projectId = await createProject(runtime, { workspaceId });

      const paidRun = await createPrompt(runtime, { projectId, text: 'paid running' });
      markPromptMetadata(runtime, paidRun, { paid: true });
      setPromptStatus(runtime, paidRun, 'running');
      const paidQueued = await createPrompt(runtime, { projectId, text: 'paid queued by category' });
      markPromptMetadata(runtime, paidQueued, { category: 'C' });
      const freeQueued = await createPrompt(runtime, { projectId, text: 'free queued' });
      assert.equal(runtime.db.prepare("SELECT json_extract(metadata_json, '$.paid') AS p FROM prompt_runs WHERE id = ?").get(freeQueued).p, null);

      runtime.db.prepare(`INSERT INTO spending_authorizations
        (id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by)
        VALUES (?,?,?,?,?,?,?,?,?)`).run('sa_emg_w', 'workspace', workspaceId, 'C', 'synthetic', 'fixture', 1000, '2099-01-01T00:00:00.000Z', ownerId);
      runtime.db.prepare(`INSERT INTO spending_policies (scope, scope_id, monthly_additional_budget_cents, categories_enabled_json)
        VALUES (?,?,?,?)`).run('workspace', workspaceId, 1000, JSON.stringify(['A', 'B', 'C', 'D']));

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_paid_operations', scope: { type: 'workspace', id: workspaceId }, reason: 'stop paid ops' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.freezeMode, 'paid_only');
      assert.deepEqual(stop.scope, { type: 'workspace', id: workspaceId });
      assert.equal(stop.status, 'requested');
      assert.deepEqual(stop.pending.map((p) => p.id), [paidRun]);
      assert.equal(runtime.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(paidRun).cancel_requested, 1);
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(paidQueued).status, 'cancelled');
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(freeQueued).status, 'queued');

      // Paid-only gate: unmarked prompts can still be claimed; paid ones are blocked.
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(freeQueued));
      assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: freeQueued }).allowed, true);
      assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: paidRun }).allowed, false);

      const auth = runtime.db.prepare('SELECT revoked_at FROM spending_authorizations WHERE id = ?').get('sa_emg_w');
      assert.ok(auth.revoked_at, 'in-scope spending authorization is revoked');
      const policy = runtime.db.prepare('SELECT categories_enabled_json FROM spending_policies WHERE scope = ? AND scope_id = ?').get('workspace', workspaceId);
      assert.deepEqual(JSON.parse(policy.categories_enabled_json), ['A', 'B']);
      assert.ok(stop.irreversibleEffects.some((e) => e.kind === 'spending_authorization' && e.id === 'sa_emg_w'));
      assert.ok(stop.irreversibleEffects.some((e) => e.kind === 'spending_policy' && e.effect === 'paid_categories_disabled'));

      const ack = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/acknowledge`, { body: { promptRunId: paidRun } });
      assert.equal(ack.status, 200);
      assert.equal(ack.data.status, 'confirmed');
      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'paid review done' } });
      assert.equal(resume.status, 200);
      assert.equal(resume.data.status, 'resumed');
      // Grants and disabled paid categories are irreversible.
      assert.ok(runtime.db.prepare('SELECT revoked_at FROM spending_authorizations WHERE id = ?').get('sa_emg_w').revoked_at);
      assert.deepEqual(JSON.parse(runtime.db.prepare('SELECT categories_enabled_json FROM spending_policies WHERE scope = ? AND scope_id = ?').get('workspace', workspaceId).categories_enabled_json), ['A', 'B']);
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(paidQueued).status, 'cancelled');
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 7. revoke_remote_access — no dispatch freeze, non-resumable.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: revoke_remote_access revokes sessions and unused pairing codes without freezing dispatch and is not resumable', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const ownerId = runtime.bootstrap.owner.id;
      const projectId = await createProject(runtime, { workspaceId });
      const queued = await createPrompt(runtime, { projectId, text: 'still dispatchable' });

      runtime.db.prepare('INSERT INTO devices (id, user_id, name, state) VALUES (?,?,?,?)')
        .run('dev_emg_1', ownerId, 'Emergency Device', 'online');
      runtime.db.prepare('INSERT INTO project_devices (project_id, device_id, permissions_json) VALUES (?,?,?)')
        .run(projectId, 'dev_emg_1', '{}');
      runtime.db.prepare('INSERT INTO remote_sessions (id, device_id, token_hash, permission_profile, expires_at) VALUES (?,?,?,?,?)')
        .run('rs_emg_1', 'dev_emg_1', 'hash_emg_rs', 'operator', '2099-01-01T00:00:00.000Z');
      runtime.db.prepare('INSERT INTO pairing_tokens (id, user_id, token_hash, label, expires_at, permission_profile) VALUES (?,?,?,?,?,?)')
        .run('pt_emg_1', ownerId, 'hash_emg_pt', 'Emergency phone', '2099-01-01T00:00:00.000Z', 'owner');

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'revoke_remote_access', reason: 'lost phone' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.control, 'revoke_remote_access');
      assert.equal(stop.resumable, false);
      assert.equal(stop.status, 'confirmed');
      assert.deepEqual(stop.freezeScopes, [], 'no dispatch freeze for remote-access revocation');
      assert.ok(runtime.db.prepare('SELECT revoked_at FROM remote_sessions WHERE id = ?').get('rs_emg_1').revoked_at);
      assert.ok(Date.parse(runtime.db.prepare('SELECT expires_at FROM pairing_tokens WHERE id = ?').get('pt_emg_1').expires_at) <= Date.now());
      assert.ok(stop.irreversibleEffects.some((e) => e.kind === 'remote_session' && e.id === 'rs_emg_1'));
      assert.ok(stop.irreversibleEffects.some((e) => e.kind === 'pairing_token' && e.id === 'pt_emg_1'));

      // No freeze: the queued prompt can still be claimed.
      assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: queued }).allowed, true);
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(queued));

      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'try' } });
      assert.equal(resume.status, 409);
      assert.equal(resume.data.code, 'emergency/not-resumable');

      const fx = await call(runtime, 'GET', '/api/v1/emergency/effects');
      assert.equal(fx.data.stopCount, 1);
      assert.ok(fx.data.irreversibleEffects.some((e) => e.kind === 'remote_session' && e.stopId === stop.stopId));
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 8. stop_all_managed_execution — account-wide hard stop.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: stop_all_managed_execution cancels queued work, asks running work to stop, pauses goals and revokes spending; resume does not requeue', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const ownerId = runtime.bootstrap.owner.id;
      const projectId = await createProject(runtime, { workspaceId });
      const running = await createPrompt(runtime, { projectId, text: 'running before hard stop' });
      const queued = await createPrompt(runtime, { projectId, text: 'queued before hard stop' });
      setPromptStatus(runtime, running, 'running');
      const goalId = createActiveGoal(runtime, { workspaceId, projectId });
      runtime.db.prepare(`INSERT INTO spending_authorizations
        (id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by)
        VALUES (?,?,?,?,?,?,?,?,?)`).run('sa_emg_hard', 'project', projectId, 'D', 'synthetic', 'fixture', 100, '2099-01-01T00:00:00.000Z', ownerId);

      const res = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_all_managed_execution', reason: 'hard stop everything' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const stop = res.data;
      assert.equal(stop.control, 'stop_all_managed_execution');
      assert.equal(stop.scope.type, 'account');
      assert.equal(stop.status, 'requested');
      assert.deepEqual(stop.pending.map((p) => p.id), [running]);
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queued).status, 'cancelled');
      assert.equal(runtime.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(running).cancel_requested, 1);
      assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'paused');
      assert.ok(runtime.db.prepare('SELECT revoked_at FROM spending_authorizations WHERE id = ?').get('sa_emg_hard').revoked_at);
      assert.ok(stop.irreversibleEffects.some((e) => e.id === queued && e.effect === 'cancelled_queued'));
      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(queued), /emergency dispatch frozen/);

      const ack = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/acknowledge`, { body: { promptRunId: running } });
      assert.equal(ack.status, 200);
      assert.equal(ack.data.status, 'confirmed');
      const resume = await call(runtime, 'POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { body: { reason: 'restart' } });
      assert.equal(resume.status, 200);
      assert.equal(resume.data.status, 'resumed');
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queued).status, 'cancelled');
      assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'paused');
      assert.deepEqual(resume.data.goalsRequiringResume, [goalId]);
      // Freeze lifted: a fresh prompt can be claimed.
      const fresh = await createPrompt(runtime, { projectId, text: 'after resume' });
      assert.doesNotThrow(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(fresh));
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 9. Scope/input contract + idempotency.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: scope parsing, validation errors, idempotency keys and audit/effects reads follow the documented contract', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { workspaceId });
      const promptId = await createPrompt(runtime, { projectId });

      const unknownControl = await call(runtime, 'POST', '/api/v1/emergency/stops', { body: { control: 'launch_missiles' } });
      assert.equal(unknownControl.status, 400);
      assert.equal(unknownControl.data.code, 'emergency/invalid-input');

      const badScope = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_agent', scope: 'workspace', scopeId: workspaceId },
      });
      assert.equal(badScope.status, 400);
      assert.equal(badScope.data.code, 'emergency/scope-not-supported');

      const badJson = await call(runtime, 'POST', '/api/v1/emergency/stops', { body: '{not-json' });
      assert.equal(badJson.status, 400);
      assert.equal(badJson.data.code, 'emergency/invalid-input');

      const badArray = await call(runtime, 'POST', '/api/v1/emergency/stops', { body: '[]' });
      assert.equal(badArray.status, 400);
      assert.equal(badArray.data.code, 'emergency/invalid-input');

      const scopeMismatch = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, scopeId: 'w_other' },
      });
      assert.equal(scopeMismatch.status, 400);
      assert.equal(scopeMismatch.data.code, 'emergency/invalid-input');

      const missingId = await call(runtime, 'POST', '/api/v1/emergency/stops', { body: { control: 'pause_workspace' } });
      assert.equal(missingId.status, 400);
      assert.equal(missingId.data.code, 'emergency/invalid-input');

      const unknownStop = await call(runtime, 'GET', '/api/v1/emergency/stops/emg_does_not_exist');
      assert.equal(unknownStop.status, 404);
      assert.equal(unknownStop.data.code, 'emergency/not-found');

      const badLimit = await call(runtime, 'GET', '/api/v1/emergency/stops?limit=0');
      assert.equal(badLimit.status, 400);
      assert.equal(badLimit.data.code, 'emergency/invalid-input');

      // Header idempotency key: new -> 201, replay -> 200 idempotent; conflict -> 409.
      const first = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        headers: { 'Idempotency-Key': 'emg-key-1' },
        body: { control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, reason: 'keyed' },
      });
      assert.equal(first.status, 201, JSON.stringify(first.data));
      const replay = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        headers: { 'Idempotency-Key': 'emg-key-1' },
        body: { control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, reason: 'keyed' },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.data.idempotent, true);
      assert.equal(replay.data.stopId, first.data.stopId);
      const countAfterReplay = runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c;
      assert.equal(countAfterReplay, 1);

      const conflict = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        headers: { 'Idempotency-Key': 'emg-key-1' },
        body: { control: 'pause_all_authorized_jobs', reason: 'different control' },
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.data.code, 'emergency/idempotency-conflict');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1);

      // Body idempotencyKey also works and records the actor/prompt id.
      const keyed = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_current_task', scopeId: promptId, reason: 'stop queued task', idempotencyKey: 'emg-key-2' },
      });
      assert.equal(keyed.status, 201, JSON.stringify(keyed.data));
      assert.equal(keyed.data.scope.type, 'task');
      const keyedReplay = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        body: { control: 'stop_current_task', scopeId: promptId, reason: 'stop queued task', idempotencyKey: 'emg-key-2' },
      });
      assert.equal(keyedReplay.status, 200);
      assert.equal(keyedReplay.data.idempotent, true);

      // header/body key mismatch is refused (no new stop).
      const mismatch = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        headers: { 'Idempotency-Key': 'other-key' },
        body: { control: 'pause_workspace', scopeId: workspaceId, idempotencyKey: 'emg-key-2' },
      });
      assert.equal(mismatch.status, 400);
      assert.equal(mismatch.data.code, 'emergency/invalid-input');

      // Read filtering/limit + aggregate effect reads.
      const list = await call(runtime, 'GET', '/api/v1/emergency/stops?includeResumed=1&limit=1');
      assert.equal(list.status, 200);
      assert.equal(list.data.count, 1);
      const all = await call(runtime, 'GET', '/api/v1/emergency/stops?includeResumed=1');
      assert.equal(all.data.count, 2);
      const fx = await call(runtime, 'GET', `/api/v1/emergency/stops/${first.data.stopId}/effects`);
      assert.equal(fx.status, 200);
      assert.equal(fx.data.stopId, first.data.stopId);
      assert.ok(Array.isArray(fx.data.effects) && Array.isArray(fx.data.irreversibleEffects));
      const agg = await call(runtime, 'GET', '/api/v1/emergency/effects?includeResumed=1');
      assert.equal(agg.status, 200);
      assert.equal(agg.data.stopCount, 2);
      assert.ok(Array.isArray(agg.data.irreversibleEffects));
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 10. w67 auth gate with auth configured: 401 / 423 / owner session works.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: configured auth gate answers signed-out 401 and locked 423; a live owner session can read and drive every stop action', async () => {
  await withEnv({ ...GOOGLE_ENV }, async () => {
    const runtime = createRuntime();
    try {
      // Signed out: every emergency route is behind the gate.
      for (const [method, path] of [
        ['GET', '/api/v1/emergency/stops'], ['GET', '/api/v1/emergency/effects'],
        ['GET', '/api/v1/emergency/stops/emg_x'], ['POST', '/api/v1/emergency/stops'],
        ['POST', '/api/v1/emergency/stops/emg_x/reconcile'], ['POST', '/api/v1/emergency/stops/emg_x/confirm'],
        ['POST', '/api/v1/emergency/stops/emg_x/acknowledge'], ['POST', '/api/v1/emergency/stops/emg_x/resume'],
      ]) {
        const res = await call(runtime, method, path, { body: method === 'POST' ? {} : undefined });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal(res.data.code, 'auth/not-signed-in', `${method} ${path}`);
      }
      const invalid = await call(runtime, 'GET', '/api/v1/emergency/stops', { cookie: 'shall_web_session=not-a-real-token' });
      assert.equal(invalid.status, 401);
      assert.equal(invalid.data.code, 'session/invalid');

      const cookie = sessionCookie(runtime, runtime.bootstrap.owner.id);
      assert.equal((await call(runtime, 'GET', '/api/v1/emergency/stops', { cookie })).status, 200);

      const { workspaceId } = ownerOrgWorkspace(runtime);
      const projectId = await createProject(runtime, { cookie, workspaceId });
      const promptId = await createPrompt(runtime, { cookie, projectId });

      const created = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie, body: { control: 'pause_workspace', scopeId: workspaceId, reason: 'owner session pause' },
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.equal(created.data.status, 'confirmed');
      assert.equal((await call(runtime, 'GET', `/api/v1/emergency/stops/${created.data.stopId}`, { cookie })).status, 200);
      assert.equal((await call(runtime, 'GET', `/api/v1/emergency/stops/${created.data.stopId}/effects`, { cookie })).status, 200);
      assert.equal((await call(runtime, 'GET', `/api/v1/emergency/stops/${created.data.stopId}/audit`, { cookie })).status, 200);
      assert.equal((await call(runtime, 'POST', `/api/v1/emergency/stops/${created.data.stopId}/reconcile`, { cookie, body: {} })).status, 200);
      assert.equal((await call(runtime, 'POST', `/api/v1/emergency/stops/${created.data.stopId}/confirm`, { cookie, body: {} })).status, 200);
      const resumed = await call(runtime, 'POST', `/api/v1/emergency/stops/${created.data.stopId}/resume`, { cookie, body: { reason: 'clear' } });
      assert.equal(resumed.status, 200, JSON.stringify(resumed.data));
      assert.equal(resumed.data.status, 'resumed');

      // Lock the session server-side: emergency data routes now answer 423.
      const lock = await call(runtime, 'POST', '/api/v1/auth/lock', { cookie, body: {} });
      assert.equal(lock.status, 200);
      for (const [method, path] of [
        ['GET', '/api/v1/emergency/stops'], ['GET', '/api/v1/emergency/effects'],
        ['POST', '/api/v1/emergency/stops'],
      ]) {
        const res = await call(runtime, method, path, { cookie, body: method === 'POST' ? { control: 'pause_all_authorized_jobs' } : undefined });
        assert.equal(res.status, 423, `${method} ${path}`);
        assert.equal(res.data.code, 'session/locked');
        assert.equal(res.data.locked, true);
        assert.equal(res.data.reauthRequired, true);
      }
      // Locked request never wrote a stop row.
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM emergency_stops WHERE control = 'pause_all_authorized_jobs'").get().c, 0);
      assert.ok(promptId);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 11. Cross-owner / cross-tenant / same-tenant role boundaries through routes.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: another account cannot read or act on owner stops; same-tenant engineers get 403 for manage scopes but can stop their own task', async () => {
  await withEnv({ ...GOOGLE_ENV }, async () => {
    const runtime = createRuntime();
    try {
      const { workspaceId, orgId } = ownerOrgWorkspace(runtime);
      const cookie = sessionCookie(runtime, runtime.bootstrap.owner.id);
      const projectId = await createProject(runtime, { cookie, workspaceId });
      const promptId = await createPrompt(runtime, { cookie, projectId });

      const created = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie, body: { control: 'pause_workspace', scopeId: workspaceId, reason: 'owner pause' },
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      const ownerStop = created.data;

      // ---- another tenant's owner: no list visibility, no read, no action ----
      const other = addOtherTenant(runtime);
      const otherList = await call(runtime, 'GET', '/api/v1/emergency/stops?includeResumed=1', { cookie: other.cookie });
      assert.equal(otherList.status, 200);
      assert.equal(otherList.data.count, 0, 'other tenant cannot see owner stops');
      const otherRead = await call(runtime, 'GET', `/api/v1/emergency/stops/${ownerStop.stopId}`, { cookie: other.cookie });
      assert.equal(otherRead.status, 404);
      assert.equal(otherRead.data.code, 'emergency/not-found');
      for (const [path, body] of [
        [`/api/v1/emergency/stops/${ownerStop.stopId}/resume`, {}],
        [`/api/v1/emergency/stops/${ownerStop.stopId}/confirm`, {}],
        [`/api/v1/emergency/stops/${ownerStop.stopId}/reconcile`, {}],
        [`/api/v1/emergency/stops/${ownerStop.stopId}/acknowledge`, { promptRunId: promptId }],
      ]) {
        const res = await call(runtime, 'POST', path, { cookie: other.cookie, body });
        assert.ok([403, 404].includes(res.status), `${path} -> ${res.status}`);
        assert.ok(['emergency/forbidden', 'emergency/not-found'].includes(res.data.code), `${path} code ${res.data.code}`);
      }
      const crossTenantPause = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie: other.cookie, body: { control: 'pause_workspace', scopeId: workspaceId },
      });
      assert.ok([403, 404].includes(crossTenantPause.status));
      assert.equal(crossTenantPause.data.code, 'emergency/forbidden');

      // The owner's freeze is intact and no emergency row was added by the denials.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1);
      assert.throws(() => runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(promptId), /emergency dispatch frozen/);

      // ---- same-tenant engineer: per-resource authorization, not route default-deny
      const engineer = addMemberUser(runtime, { userId: 'u_emg_engineer', role: 'engineer', email: 'emg-engineer@example.invalid' });
      assert.equal((await call(runtime, 'GET', '/api/v1/emergency/stops', { cookie: engineer.cookie })).status, 200);
      const noManage = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie: engineer.cookie, body: { control: 'pause_workspace', scopeId: workspaceId },
      });
      assert.equal(noManage.status, 403, JSON.stringify(noManage.data));
      assert.equal(noManage.data.code, 'emergency/forbidden');
      const accountPause = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie: engineer.cookie, body: { control: 'pause_all_authorized_jobs' },
      });
      assert.equal(accountPause.status, 403, JSON.stringify(accountPause.data));
      assert.equal(accountPause.data.code, 'emergency/nothing-authorized');

      // Engineer may stop a task (execute) they can authorize. Owner must lift the
      // workspace freeze first so the task really exists as a separate stop.
      assert.equal((await call(runtime, 'POST', `/api/v1/emergency/stops/${ownerStop.stopId}/resume`, { cookie, body: {} })).status, 200);
      const taskStop = await call(runtime, 'POST', '/api/v1/emergency/stops', {
        cookie: engineer.cookie, body: { control: 'stop_current_task', scopeId: promptId, reason: 'engineer stops own task' },
      });
      assert.equal(taskStop.status, 201, JSON.stringify(taskStop.data));
      assert.equal(taskStop.data.status, 'confirmed');
      assert.equal(taskStop.data.requestedBy.userId, 'u_emg_engineer');
      // Engineer can read and resume their own stop.
      assert.equal((await call(runtime, 'GET', `/api/v1/emergency/stops/${taskStop.data.stopId}`, { cookie: engineer.cookie })).status, 200);
      const engResume = await call(runtime, 'POST', `/api/v1/emergency/stops/${taskStop.data.stopId}/resume`, { cookie: engineer.cookie, body: {} });
      assert.equal(engResume.status, 200, JSON.stringify(engResume.data));
      // ...but the owner's stop stays invisible to the engineer (manage scope required).
      assert.equal((await call(runtime, 'GET', `/api/v1/emergency/stops/${ownerStop.stopId}`, { cookie: engineer.cookie })).status, 404);
      assert.ok(orgId);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 12. Schema is idempotent across a real temp-file reboot.
// ---------------------------------------------------------------------------

test('V6.4 emergency API: ensureEmergencySchema is idempotent across a temp-file reboot (boot runs it once, reopening keeps the triggers)', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'shall-emergency-api-'));
  const dbPath = join(dir, 'store.db');
  try {
    await withEnv({}, async () => {
      const first = createRuntime({ dbPath });
      const before = first.db.prepare('SELECT COUNT(*) AS c FROM sqlite_master').get().c;
      first.db.close();
      const second = createRuntime({ dbPath });
      try {
        const after = second.db.prepare('SELECT COUNT(*) AS c FROM sqlite_master').get().c;
        assert.equal(after, before, 'reopening the store must not duplicate or alter schema objects');
        assert.ok(second.emergencyControl instanceof EmergencyControlService);
        const list = await call(second, 'GET', '/api/v1/emergency/stops');
        assert.equal(list.status, 200);
        assert.equal(list.data.count, 0);
      } finally { second.db.close(); }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
