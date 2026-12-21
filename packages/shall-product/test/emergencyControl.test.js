// V6.4 §11 / O04 — scoped emergency controls on a REAL temp SQLite store and REAL migrations.
//
// Synthetic tenants A/B only. Every fixture goes through migrate(db) (0001..0063) and the
// module's own additive emergency_* schema. No HTTP/UI wiring is claimed by this workstream
// and no network or paid call is made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { AccountMigrationService } from '../src/accountMigration.js';
import { PrincipalAuthorizationService } from '../src/principalAuthorization.js';
import { GoalService } from '../src/goals.js';
import {
  EmergencyControlService,
  EmergencyControlError,
  ensureEmergencySchema,
  isPaidPromptRun,
  EMERGENCY_CONTROLS,
  EMERGENCY_CONTROL_LABELS,
  EMERGENCY_CONTROL_SCOPES,
  EMERGENCY_SCOPE_TYPES,
  EMERGENCY_STOP_STATUS,
} from '../src/emergencyControl.js';

const FIXED = '2026-12-21T12:00:00.000Z';
const FUTURE = '2026-12-21T14:00:00.000Z';
const USERS = ['u_a', 'u_admin', 'u_eng', 'u_obs', 'u_b'];

// ---------------------------------------------------------------------------------------
// world fixture
// ---------------------------------------------------------------------------------------

function seedBase(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t_a','tenant-a','Tenant A'), ('t_b','tenant-b','Tenant B');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_a','t_a','a@emergency.invalid','A Owner','org_owner','active'),
      ('u_admin','t_a','admin@emergency.invalid','A Admin','org_admin','active'),
      ('u_eng','t_a','eng@emergency.invalid','A Engineer','engineer','active'),
      ('u_obs','t_a','obs@emergency.invalid','A Observer','observer','active'),
      ('u_b','t_b','b@emergency.invalid','B Owner','org_owner','active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o_a','t_a','Org A'), ('o_b','t_b','Org B');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o_a','u_a','org_owner'), ('o_a','u_admin','org_admin'), ('o_a','u_eng','engineer'),
      ('o_a','u_obs','observer'), ('o_b','u_b','org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES
      ('w_a1','o_a','A One'), ('w_a2','o_a','A Two'), ('w_b1','o_b','B One');
    INSERT INTO projects (id, workspace_id, name, kind, status) VALUES
      ('p_a1','w_a1','A Project 1','greenfield','active'),
      ('p_a2','w_a2','A Project 2','greenfield','active'),
      ('p_b1','w_b1','B Project 1','greenfield','active');

    INSERT INTO devices (id, user_id, name, state) VALUES
      ('dev_a1','u_a','A Device 1','online'), ('dev_a2','u_a','A Device 2','online'),
      ('dev_b1','u_b','B Device 1','online');
    INSERT INTO project_devices (project_id, device_id, permissions_json) VALUES
      ('p_a1','dev_a1','{}'), ('p_a2','dev_a2','{}'), ('p_b1','dev_b1','{}');
    INSERT INTO remote_sessions (id, device_id, token_hash, permission_profile, expires_at) VALUES
      ('rs_a1','dev_a1','hash_rs_a1','operator','${FUTURE}'),
      ('rs_a2','dev_a2','hash_rs_a2','operator','${FUTURE}'),
      ('rs_b1','dev_b1','hash_rs_b1','operator','${FUTURE}');
    INSERT INTO pairing_tokens (id, user_id, token_hash, label, expires_at, permission_profile) VALUES
      ('pt_a1','u_a','hash_pt_a1','A phone','${FUTURE}','owner'),
      ('pt_b1','u_b','hash_pt_b1','B phone','${FUTURE}','owner');

    INSERT INTO agent_definitions (id, org_id, name, role, lifecycle_status) VALUES
      ('ag_a1','o_a','Agent A1','builder','active'),
      ('ag_a2','o_a','Agent A2','builder','active'),
      ('ag_b','o_b','Agent B','builder','active');

    INSERT INTO work_items (id, project_id, kind, title, stage) VALUES
      ('wi_a1','p_a1','task','A1 task','in_progress'),
      ('wi_a1_paid','p_a1','task','A1 paid task','in_progress'),
      ('wi_a2','p_a2','task','A2 task','in_progress'),
      ('wi_b1','p_b1','task','B1 task','in_progress');

    INSERT INTO checkpoints (id, work_item_id, status, milestone, git_rev, snapshot_ref) VALUES
      ('ck_a1','wi_a1','verified','A1 milestone','abc123','snap://a1'),
      ('ck_a1_b','wi_a1','verified','A1 milestone two','def456','snap://a1b'),
      ('ck_a1_paid','wi_a1_paid','verified','A1 paid milestone','abc999','snap://a1paid'),
      ('ck_a2','wi_a2','verified','A2 milestone','bbb111','snap://a2'),
      ('ck_b1','wi_b1','verified','B1 milestone','ccc111','snap://b1');

    INSERT INTO task_leases (id, work_item_id, device_id, fencing_token, operation_id, state, expires_at) VALUES
      ('lease_a1','wi_a1','dev_a1',11,'op_a1','held','${FUTURE}'),
      ('lease_a1_paid','wi_a1_paid','dev_a1',12,'op_a1_paid','held','${FUTURE}'),
      ('lease_a2','wi_a2','dev_a2',13,'op_a2','held','${FUTURE}'),
      ('lease_b1','wi_b1','dev_b1',14,'op_b1','held','${FUTURE}');
    INSERT INTO fencing_counters (work_item_id, next_token) VALUES
      ('wi_a1',20), ('wi_a1_paid',20), ('wi_a2',20), ('wi_b1',20);

    INSERT INTO compute_nodes (id, owner_user_id, name, os, arch, last_heartbeat_at) VALUES
      ('node_a','u_a','Node A','macos','arm64','${FIXED}'),
      ('node_b','u_b','Node B','macos','arm64','${FIXED}');
    INSERT INTO compute_leases (id, node_id, project_id, worker_id, task_ref, lease_expires_at, last_heartbeat_at) VALUES
      ('cl_a1','node_a','p_a1','worker-a1','pr_a1_run','${FUTURE}','${FIXED}'),
      ('cl_a1_paid','node_a','p_a1','worker-paid','pr_a1_paid_run','${FUTURE}','${FIXED}'),
      ('cl_a2','node_a','p_a2','worker-a2','pr_a2_run','${FUTURE}','${FIXED}'),
      ('cl_b1','node_b','p_b1','worker-b1','pr_b1_run','${FUTURE}','${FIXED}');

    INSERT INTO spending_authorizations (id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by) VALUES
      ('sa_w_a1','workspace','w_a1','C','synthetic','fixture',1000,'${FUTURE}','u_a'),
      ('sa_p_a1','project','p_a1','D','synthetic','fixture',500,'${FUTURE}','u_a'),
      ('sa_p_a2','project','p_a2','C','synthetic','fixture',500,'${FUTURE}','u_a'),
      ('sa_w_b1','workspace','w_b1','C','synthetic','fixture',1000,'${FUTURE}','u_b');
    INSERT INTO spending_policies (scope, scope_id, monthly_additional_budget_cents, categories_enabled_json) VALUES
      ('workspace','w_a1',1000,'["A","B","C","D"]'),
      ('project','p_a1',500,'["A","B","D"]'),
      ('project','p_a2',500,'["A","B","C"]'),
      ('workspace','w_b1',1000,'["A","B","C"]');
  `);

  const running = `'sched-a','${FUTURE}','${FIXED}',1,'${FIXED}'`;
  db.exec(`
    INSERT INTO prompt_runs
      (id, project_id, work_item_id, prompt_text, title, status, position, created_at, updated_at,
       context_json, metadata_json, lease_owner, lease_expires_at, heartbeat_at, attempts, started_at, cancel_requested)
    VALUES
      ('pr_a1_run','p_a1','wi_a1','A1 running prompt','A1 running','running',1,'${FIXED}','${FIXED}','{"agentId":"ag_a1"}','{}',${running},0),
      ('pr_a1_q','p_a1',NULL,'A1 queued prompt','A1 queued','queued',2,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,0,NULL,0),
      ('pr_a1_wait','p_a1',NULL,'A1 waiting prompt','A1 waiting','waiting',3,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,0,NULL,0),
      ('pr_a1_paid_run','p_a1','wi_a1_paid','A1 paid running prompt','A1 paid running','running',4,'${FIXED}','${FIXED}','{}','{"paid":true}',${running},0),
      ('pr_a1_paid_q','p_a1',NULL,'A1 paid queued prompt','A1 paid queued','queued',5,'${FIXED}','${FIXED}','{}','{"category":"C"}',NULL,NULL,NULL,0,NULL,0),
      ('pr_a1_asg','p_a1',NULL,'A1 agent-assignment prompt','A1 assignment','queued',6,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,0,NULL,0),
      ('pr_a1_done','p_a1',NULL,'A1 completed prompt','A1 completed','completed',7,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,1,'${FIXED}',0),
      ('pr_a2_run','p_a2','wi_a2','A2 running prompt','A2 running','running',1,'${FIXED}','${FIXED}','{"agentId":"ag_a2"}','{}',${running},0),
      ('pr_a2_q','p_a2',NULL,'A2 queued prompt','A2 queued','queued',2,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,0,NULL,0),
      ('pr_b1_run','p_b1','wi_b1','B1 running prompt','B1 running','running',1,'${FIXED}','${FIXED}','{}','{}',${running},0),
      ('pr_b1_q','p_b1',NULL,'B1 queued prompt','B1 queued','queued',2,'${FIXED}','${FIXED}','{}','{}',NULL,NULL,NULL,0,NULL,0);
    INSERT INTO agent_assignments (id, agent_id, task_ref, status) VALUES
      ('asg_a1','ag_a1','wi_a1','assigned'),
      ('asg_a1_prompt','ag_a1','pr_a1_asg','assigned'),
      ('asg_a2','ag_a2','wi_a2','assigned'),
      ('asg_b1','ag_b','wi_b1','assigned');
  `);
}

function makeWorld(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-emergency-'));
  const db = openStore(join(dir, 'store.db'));
  let nowMs = Date.parse(FIXED);
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  migrate(db);
  seedBase(db);

  const accounts = new AccountMigrationService(db, { now: () => new Date(nowMs) });
  for (const userId of USERS) accounts.ensureAccountForUser(userId);
  const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: () => new Date(nowMs) });
  const goals = new GoalService(db, { now: () => new Date(nowMs) });

  const contexts = {};
  const tokens = {};
  for (const userId of USERS) {
    const session = accounts.createSession({ accountId: `acc_${userId}` });
    tokens[userId] = session.token;
    contexts[userId] = authz.authenticateRequest({ headers: { authorization: `Bearer ${session.token}` } });
  }

  let goalCounter = 0;
  const createGoal = ({ owner = 'u_a', workspaceId, projectId, attach = null, limitUsd = 0, checkpoints = [], meet = [] }) => {
    goalCounter += 1;
    const created = goals.create({
      actorId: owner, workspaceId, projectId,
      title: `Emergency fixture goal ${goalCounter}`,
      objective: 'fixture goal for scoped emergency controls',
      acceptanceCriteria: [{ id: 'crit_1', text: 'fixture criterion text', weight: 1 }],
      scope: ['fixture'], exclusions: [], priority: 'normal',
      budget: { limitUsd },
      modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
      approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] },
      checkpoints,
      requiredCredentials: [], maxRounds: 5,
    });
    goals.activate({ goalId: created.id, actorId: owner });
    if (attach) goals.attach({ goalId: created.id, actorId: owner, promptRunId: attach });
    for (const checkpointId of meet) goals.meetCheckpoint({ goalId: created.id, actorId: owner, checkpointId });
    return created.id;
  };

  const goalIds = {
    a1: createGoal({
      workspaceId: 'w_a1', projectId: 'p_a1', attach: 'pr_a1_run',
      checkpoints: [{ id: 'cp_a1', title: 'A1 checkpoint', required: false }], meet: ['cp_a1'],
    }),
    a1Paid: createGoal({ workspaceId: 'w_a1', projectId: 'p_a1', attach: 'pr_a1_paid_run', limitUsd: 25 }),
    a2: createGoal({ workspaceId: 'w_a2', projectId: 'p_a2', attach: 'pr_a2_run' }),
    b1: createGoal({ owner: 'u_b', workspaceId: 'w_b1', projectId: 'p_b1', attach: 'pr_b1_run' }),
  };

  const svc = new EmergencyControlService(db, { authz, now: () => nowMs });

  return {
    dir, db, accounts, authz, goals, svc, contexts, tokens, goalIds,
    now: () => nowMs,
    advance(ms) { nowMs += ms; },
  };
}

// ---------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------

function count(db, table, where = '', ...params) {
  const sql = `SELECT COUNT(*) AS c FROM ${table}${where ? ` WHERE ${where}` : ''}`;
  return Number(db.prepare(sql).get(...params).c);
}

function expectEmergencyError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EmergencyControlError, `expected EmergencyControlError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

/** Simulate the unmodified DurablePromptScheduler claim UPDATE (queued -> running). */
function claimPrompt(db, id, owner = 'test-scheduler', now = FIXED, leaseUntil = FUTURE) {
  return db.prepare(`UPDATE prompt_runs SET status = 'running', lease_owner = ?, lease_expires_at = ?,
      heartbeat_at = ?, started_at = COALESCE(started_at, ?), attempts = attempts + 1, updated_at = ?
    WHERE id = ? AND status = 'queued' AND cancel_requested = 0`).run(owner, leaseUntil, now, now, now, id);
}

/** Simulate scheduler #finalize after the worker observed cancel_requested. */
function finalizeCancelled(db, id, now = FIXED) {
  return db.prepare(`UPDATE prompt_runs SET status = 'cancelled', completed_at = ?, updated_at = ?,
      lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
    WHERE id = ? AND status = 'running'`).run(now, now, id);
}

function promptRow(db, id) {
  return db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
}

function checkpointSnapshot(db) {
  return db.prepare('SELECT id, work_item_id, status, milestone, git_rev, snapshot_ref, summary_json, created_at FROM checkpoints ORDER BY id').all();
}

// ---------------------------------------------------------------------------------------
// schema + constants
// ---------------------------------------------------------------------------------------

test('additive emergency schema is idempotent and all seven controls have scope rules', (t) => {
  const w = makeWorld(t);
  assert.deepEqual(Object.keys(EMERGENCY_CONTROLS).sort(), [
    'PAUSE_ALL_AUTHORIZED_JOBS', 'PAUSE_WORKSPACE', 'REVOKE_REMOTE_ACCESS',
    'STOP_AGENT', 'STOP_ALL_MANAGED_EXECUTION', 'STOP_CURRENT_TASK', 'STOP_PAID_OPERATIONS',
  ]);
  for (const key of Object.keys(EMERGENCY_CONTROLS)) {
    const control = EMERGENCY_CONTROLS[key];
    assert.equal(typeof EMERGENCY_CONTROL_LABELS[control], 'string');
    assert.ok(EMERGENCY_CONTROL_SCOPES[control].length > 0);
  }
  assert.deepEqual([...EMERGENCY_SCOPE_TYPES].sort(), ['account', 'agent', 'project', 'task', 'workspace']);
  assert.deepEqual(EMERGENCY_STOP_STATUS, { REQUESTED: 'requested', CONFIRMED: 'confirmed', RESUMED: 'resumed' });

  // re-entrant schema creation is a no-op
  assert.equal(ensureEmergencySchema(w.db), true);
  assert.equal(ensureEmergencySchema(w.db), true);
  for (const table of ['emergency_stops', 'emergency_freeze_scopes', 'emergency_stop_targets', 'emergency_stop_events']) {
    assert.equal(count(w.db, 'sqlite_master', "type='table' AND name = ?", table), 1, table);
  }
  for (const trigger of [
    'trg_emergency_dispatch_prompt_update_v1', 'trg_emergency_dispatch_prompt_insert_v1',
    'trg_emergency_dispatch_goal_update_v1', 'trg_emergency_dispatch_goal_claim_v1',
    'trg_emergency_dispatch_task_lease_v1', 'trg_emergency_dispatch_compute_lease_v1',
  ]) {
    assert.equal(count(w.db, 'sqlite_master', "type='trigger' AND name = ?", trigger), 1, trigger);
  }
  // nothing was written merely by constructing the service
  assert.equal(count(w.db, 'emergency_stops'), 0);
});

test('paid prompt-run marker contract mirrors the trigger metadata keys', () => {
  assert.equal(isPaidPromptRun({ metadata_json: '{"paid":true}' }), true);
  assert.equal(isPaidPromptRun({ metadata_json: '{"category":"C"}' }), true);
  assert.equal(isPaidPromptRun({ metadata_json: '{"executionCategory":"F"}' }), true);
  assert.equal(isPaidPromptRun({ metadata_json: '{"category":"B"}' }), false);
  assert.equal(isPaidPromptRun({ metadata_json: 'not-json' }), false);
});

// ---------------------------------------------------------------------------------------
// authorization / scope enforcement — before anything is written
// ---------------------------------------------------------------------------------------

test('cross-owner, insufficient role, wrong scope and wrong account are rejected before writes', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const ctxB = w.contexts.u_b;
  const ctxEng = w.contexts.u_eng;
  const ctxObs = w.contexts.u_obs;

  // B (other tenant) cannot pause A's workspace — authorization classifies as not-found.
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: ctxB, workspaceId: 'w_a1' }), 'emergency/forbidden', 404);
  // engineer/observer lack the `manage` action.
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: ctxEng, workspaceId: 'w_a1' }), 'emergency/forbidden', 403);
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: ctxObs, workspaceId: 'w_a1' }), 'emergency/forbidden', 403);
  // B cannot stop an A agent, nor stop an A prompt run as its "current task".
  expectEmergencyError(() => w.svc.stopAgent({ context: ctxB, agentId: 'ag_a1' }), 'emergency/not-found', 404);
  expectEmergencyError(() => w.svc.stopCurrentTask({ context: ctxB, promptRunId: 'pr_a1_run' }), 'emergency/forbidden', 404);
  // an account scope can only mean the authenticated account.
  expectEmergencyError(
    () => w.svc.requestStop({ context: ctxA, control: EMERGENCY_CONTROLS.PAUSE_ALL_AUTHORIZED_JOBS, scope: { type: 'account', id: 'acc_u_b' } }),
    'emergency/forbidden', 403,
  );
  // per-control scope matrix.
  expectEmergencyError(
    () => w.svc.requestStop({ context: ctxA, control: EMERGENCY_CONTROLS.PAUSE_WORKSPACE, scope: { type: 'project', id: 'p_a1' } }),
    'emergency/scope-not-supported', 400,
  );
  expectEmergencyError(
    () => w.svc.requestStop({ context: ctxA, control: EMERGENCY_CONTROLS.STOP_AGENT, scope: { type: 'workspace', id: 'w_a1' } }),
    'emergency/scope-not-supported', 400,
  );
  // an unknown task and malformed input are refused.
  expectEmergencyError(() => w.svc.stopCurrentTask({ context: ctxA, promptRunId: 'pr_nope' }), 'emergency/not-found', 404);
  expectEmergencyError(
    () => w.svc.requestStop({ context: ctxA, control: 'nope', scope: { type: 'workspace', id: 'w_a1' } }),
    'emergency/invalid-input', 400,
  );
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: { principal: { accountId: 'acc_u_a', userId: 'u_a', tenantId: 't_a' } }, workspaceId: 'w_a1' }), 'emergency/forbidden', 401);

  // No writes at all from any rejected call.
  assert.equal(count(w.db, 'emergency_stops'), 0);
  assert.equal(count(w.db, 'emergency_stop_targets'), 0);
  assert.equal(count(w.db, 'emergency_stop_events'), 0);
  assert.equal(count(w.db, 'emergency_freeze_scopes'), 0);
  assert.equal(promptRow(w.db, 'pr_a1_run').cancel_requested, 0);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'active');
  assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_a1').state, 'held');
  // B's work stays dispatchable.
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_b1_q' }).allowed, true);
});

test('malformed context without a DB-derived principal is refused', (t) => {
  const w = makeWorld(t);
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: null, workspaceId: 'w_a1' }), 'emergency/context-required', 401);
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: { principal: {} }, workspaceId: 'w_a1' }), 'emergency/context-required', 401);
});

// ---------------------------------------------------------------------------------------
// Pause Workspace — full requested → confirmed → resumed lifecycle
// ---------------------------------------------------------------------------------------

test('pause_workspace freezes dispatch first, preserves queued/checkpoints, reconciles in-flight, resumes explicitly', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const beforeCheckpoints = checkpointSnapshot(w.db);
  const beforeGoalEvents = count(w.db, 'goal_checkpoint_events');
  const beforeA2 = {
    prompt: promptRow(w.db, 'pr_a2_run'),
    goal: w.db.prepare('SELECT state, dispatch_frozen FROM goals WHERE id = ?').get(w.goalIds.a2),
    lease: w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_a2').state,
    compute: w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get('cl_a2').status,
  };

  const report = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1', reason: 'runaway loop' });
  assert.equal(report.control, 'pause_workspace');
  assert.equal(report.label, 'Pause Workspace');
  assert.deepEqual(report.scope, { type: 'workspace', id: 'w_a1' });
  assert.equal(report.status, 'requested');
  assert.equal(report.active, true);
  assert.equal(report.resumable, true);
  assert.equal(report.freezeMode, 'all');
  assert.deepEqual(report.freezeScopes, [{ kind: 'workspace', id: 'w_a1' }]);
  assert.equal(report.reason, 'runaway loop');
  assert.equal(report.confirmedAt, null);
  assert.deepEqual(report.pending.map((item) => item.id).sort(), ['pr_a1_paid_run', 'pr_a1_run']);

  // Prompt runs: running ones are asked to cancel; queued/waiting stay intact for resume.
  for (const id of ['pr_a1_run', 'pr_a1_paid_run']) {
    const row = promptRow(w.db, id);
    assert.equal(row.status, 'running');
    assert.equal(row.cancel_requested, 1);
    assert.match(row.cancel_reason, /^emergency:pause_workspace:/);
  }
  for (const id of ['pr_a1_q', 'pr_a1_wait', 'pr_a1_paid_q', 'pr_a1_asg']) {
    const row = promptRow(w.db, id);
    assert.notEqual(row.status, 'cancelled');
    assert.equal(row.cancel_requested, 0);
  }
  assert.equal(promptRow(w.db, 'pr_a1_done').status, 'completed');

  // Goals in the workspace are paused with dispatch_frozen, untouched goals elsewhere stay active.
  assert.equal(w.db.prepare('SELECT state, dispatch_frozen FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused');
  assert.equal(w.db.prepare('SELECT dispatch_frozen FROM goals WHERE id = ?').get(w.goalIds.a1).dispatch_frozen, 1);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1Paid).state, 'paused');
  assert.equal(count(w.db, 'goal_events', "goal_id = ? AND type = 'emergency_paused'", w.goalIds.a1), 1);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a2).state, beforeA2.goal.state);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.b1).state, 'active');

  // Leases in scope are fenced/released; the other workspace and B are untouched.
  assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_a1').state, 'fenced');
  assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_a1_paid').state, 'fenced');
  assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_a2').state, beforeA2.lease);
  assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get('lease_b1').state, 'held');
  assert.equal(w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get('cl_a1').status, 'released');
  assert.equal(w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get('cl_a1_paid').status, 'released');
  assert.equal(w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get('cl_a2').status, beforeA2.compute);
  assert.equal(w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get('cl_b1').status, 'active');

  // Checkpoints are preserved bit-for-bit (row content and count); goal checkpoint events remain.
  assert.deepEqual(checkpointSnapshot(w.db), beforeCheckpoints);
  assert.equal(count(w.db, 'goal_checkpoint_events'), beforeGoalEvents);
  assert.deepEqual(report.checkpoints.workItemIds.sort(), ['ck_a1', 'ck_a1_b', 'ck_a1_paid'].sort());
  assert.equal(report.checkpoints.goalEventIds.length, 1);
  assert.equal(report.checkpoints.preserved, 4);
  assert.equal(count(w.db, 'emergency_stop_targets', "stop_id = ? AND kind = 'checkpoint' AND effect = 'preserved'", report.stopId), 3);
  assert.equal(count(w.db, 'emergency_stop_targets', "stop_id = ? AND kind = 'goal_checkpoint' AND effect = 'preserved'", report.stopId), 1);

  // The DB gate blocks new dispatch without any service call: trigger on prompt_runs claim.
  assert.throws(() => claimPrompt(w.db, 'pr_a1_q'), /emergency dispatch frozen/);
  assert.equal(promptRow(w.db, 'pr_a1_q').status, 'queued');
  // Other workspace + other tenant are still dispatchable.
  assert.equal(claimPrompt(w.db, 'pr_a2_q').changes, 1);
  assert.equal(claimPrompt(w.db, 'pr_b1_q').changes, 1);

  // checkDispatch gate mirrors the triggers.
  const blocked = w.svc.checkDispatch({ promptRunId: 'pr_a1_wait' });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.blockers.length, 1);
  assert.equal(blocked.blockers[0].stopId, report.stopId);
  assert.equal(blocked.blockers[0].freezeScope.kind, 'workspace');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_done' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.a1 }).allowed, false);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.a2 }).allowed, true);
  expectEmergencyError(() => w.svc.assertDispatchAllowed({ promptRunId: 'pr_a1_wait' }), 'emergency/dispatch-frozen', 409);

  // Requested != confirmed: nothing is auto-confirmed while runs are in flight.
  const reconciled = w.svc.reconcileStop({ context: ctxA, stopId: report.stopId });
  assert.equal(reconciled.status, 'requested');
  assert.equal(reconciled.pending.length, 2);
  expectEmergencyError(() => w.svc.confirmStop({ context: ctxA, stopId: report.stopId }), 'emergency/stop-not-confirmed', 409);
  expectEmergencyError(() => w.svc.resumeStop({ context: ctxA, stopId: report.stopId }), 'emergency/stop-not-confirmed', 409);

  // Worker acknowledgement for one run: acknowledged runs no longer block confirmation.
  const afterAck = w.svc.acknowledgeStop({ context: ctxA, stopId: report.stopId, promptRunId: 'pr_a1_paid_run', note: 'worker saw cancel' });
  assert.equal(afterAck.status, 'requested');
  assert.deepEqual(afterAck.pending.map((item) => item.id), ['pr_a1_run']);
  // The other worker finalises to cancelled (scheduler behaviour) → confirm succeeds.
  assert.equal(finalizeCancelled(w.db, 'pr_a1_run').changes, 1);
  const confirmed = w.svc.confirmStop({ context: ctxA, stopId: report.stopId });
  assert.equal(confirmed.status, 'confirmed');
  assert.ok(confirmed.confirmedAt);
  assert.deepEqual(confirmed.pending, []);
  assert.equal(confirmed.confirmedAt, FIXED);

  // Resume: explicit, authorized, lifts the freeze only.
  const resumed = w.svc.resumeStop({ context: ctxA, stopId: report.stopId, reason: 'fixed the loop' });
  assert.equal(resumed.status, 'resumed');
  assert.equal(resumed.active, false);
  assert.equal(resumed.resumeReason, 'fixed the loop');
  assert.equal(resumed.resumedBy.accountId, 'acc_u_a');
  assert.deepEqual(resumed.pending, []);
  assert.deepEqual(resumed.goalsRequiringResume.sort(), [w.goalIds.a1, w.goalIds.a1Paid].sort());

  // Freeze lifted: queued prompt is claimable again; paused goals need GoalsService.resume.
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1);
  assert.equal(count(w.db, 'emergency_freeze_scopes', 'stop_id = ?', report.stopId), 1, 'freeze scope retained as audit history');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused');
  const goalResumed = w.goals.resume({ goalId: w.goalIds.a1, actorId: 'u_a' });
  assert.equal(goalResumed.state, 'active');
  assert.equal(goalResumed.dispatchFrozen, false);
  assert.equal(w.svc.dispatchBlockersForGoal(w.goalIds.a1).length, 0);
  assert.equal(w.svc.listStops({ context: ctxA }).length, 0);
  assert.equal(w.svc.listStops({ context: ctxA, includeResumed: true }).length, 1);

  // Irreversible effects report names what resume will not undo.
  const irreversibleKinds = resumed.irreversibleEffects.map((item) => `${item.kind}:${item.effect}`).sort();
  assert.deepEqual([...new Set(irreversibleKinds)].sort(), [
    'compute_lease:released', 'prompt_run:cancel_requested', 'task_lease:fenced',
  ]);
  const cancelEffect = resumed.irreversibleEffects.find((item) => item.kind === 'prompt_run');
  assert.equal(cancelEffect.reversal, 'explicit_requeue_required');
  assert.equal(cancelEffect.irreversible, true);
  const goalEffect = resumed.effects.find((item) => item.kind === 'goal' && item.id === w.goalIds.a1);
  assert.equal(goalEffect.irreversible, false);

  // Append-only per-stop event trail + canonical audit_events.
  const trail = w.svc.getAudit({ context: ctxA, stopId: report.stopId });
  assert.deepEqual(trail.map((item) => item.event), [
    'requested', 'dispatch_frozen', 'awaiting_confirmation', 'in_flight_acknowledged', 'confirmed', 'resumed',
  ]);
  assert.deepEqual(trail.map((item) => item.seq), [1, 2, 3, 4, 5, 6]);
  assert.equal(trail[1].detail.atomic, true);
  assert.equal(trail[3].detail.promptRunId, 'pr_a1_paid_run');
  const auditActions = w.db.prepare("SELECT action FROM audit_events WHERE action LIKE 'emergency.%' ORDER BY rowid").all().map((row) => row.action);
  assert.deepEqual(auditActions, [
    'emergency.requested', 'emergency.dispatch_frozen', 'emergency.awaiting_confirmation',
    'emergency.in_flight_acknowledged', 'emergency.confirmed', 'emergency.resumed',
  ]);
  assert.throws(() => w.db.prepare('DELETE FROM emergency_stop_events WHERE stop_id = ?').run(report.stopId), /append-only/);
  assert.throws(() => w.db.prepare("UPDATE emergency_stop_events SET event = 'tampered' WHERE stop_id = ?").run(report.stopId), /append-only/);
});

// ---------------------------------------------------------------------------------------
// Pause All Authorized Jobs — account scope only covers what the caller may manage
// ---------------------------------------------------------------------------------------

test('pause_all_authorized_jobs freezes every managed workspace of the account and nothing of other owners', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const report = w.svc.pauseAllAuthorizedJobs({ context: ctxA, reason: 'laptop overheating' });
  assert.equal(report.control, 'pause_all_authorized_jobs');
  assert.deepEqual(report.scope, { type: 'account', id: 'acc_u_a' });
  assert.deepEqual(report.freezeScopes, [
    { kind: 'workspace', id: 'w_a1' }, { kind: 'workspace', id: 'w_a2' },
  ]);
  assert.equal(report.status, 'requested');
  assert.deepEqual(report.pending.map((item) => item.id).sort(), ['pr_a1_paid_run', 'pr_a1_run', 'pr_a2_run']);

  // Every queued prompt in both A workspaces is blocked by the DB gate; queued data is preserved.
  for (const id of ['pr_a1_q', 'pr_a1_paid_q', 'pr_a1_asg', 'pr_a2_q']) {
    assert.equal(promptRow(w.db, id).status === 'cancelled', false, `${id} must survive pause`);
    assert.throws(() => claimPrompt(w.db, id), /emergency dispatch frozen/, id);
  }
  // `waiting` is not claimable by the scheduler anyway; it must stay waiting (not cancelled).
  assert.equal(promptRow(w.db, 'pr_a1_wait').status, 'waiting');
  assert.equal(claimPrompt(w.db, 'pr_a1_wait').changes, 0);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_wait' }).allowed, false);
  // Every A goal paused, leases fenced/released; B untouched.
  for (const id of [w.goalIds.a1, w.goalIds.a1Paid, w.goalIds.a2]) {
    assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(id).state, 'paused', id);
  }
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.b1).state, 'active');
  for (const id of ['lease_a1', 'lease_a1_paid', 'lease_a2']) {
    assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get(id).state, 'fenced', id);
  }
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_b1'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_b1'").get().status, 'active');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a2'").get().status, 'released');

  // Other owner's work is still claimable and dispatch check is clean.
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_b1_q' }).allowed, true);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.b1 }).allowed, true);
  assert.equal(claimPrompt(w.db, 'pr_b1_q').changes, 1);

  // An engineer has no `manage` workspace → the account control is refused, not silently empty.
  expectEmergencyError(() => w.svc.pauseAllAuthorizedJobs({ context: w.contexts.u_eng }), 'emergency/nothing-authorized', 403);
  // B cannot see A's stop.
  assert.deepEqual(w.svc.listStops({ context: w.contexts.u_b }), []);
  expectEmergencyError(() => w.svc.getStop({ context: w.contexts.u_b, stopId: report.stopId }), 'emergency/not-found', 404);
  // Account-scoped stops are private to that account; observers may not read either.
  expectEmergencyError(() => w.svc.getStop({ context: w.contexts.u_admin, stopId: report.stopId }), 'emergency/not-found', 404);
  expectEmergencyError(() => w.svc.getStop({ context: w.contexts.u_obs, stopId: report.stopId }), 'emergency/not-found', 404);

  // Confirmation then explicit resume.
  for (const id of ['pr_a1_run', 'pr_a1_paid_run', 'pr_a2_run']) {
    assert.equal(finalizeCancelled(w.db, id).changes, 1, id);
  }
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: report.stopId }).status, 'confirmed');
  assert.equal(w.svc.resumeStop({ context: ctxA, stopId: report.stopId }).status, 'resumed');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(claimPrompt(w.db, 'pr_a2_q').changes, 1);
});

// ---------------------------------------------------------------------------------------
// Stop Current Task — task scope, execute permission, narrow blast radius
// ---------------------------------------------------------------------------------------

test('stop_current_task is narrowly scoped to one task (or work item), works for an engineer, and ignores siblings', (t) => {
  const w = makeWorld(t);
  const ctxEng = w.contexts.u_eng;

  // A new queued sibling prompt on the same work item is created after the service exists
  // (a normal queued insert is allowed while no freeze is active).
  w.db.prepare(`INSERT INTO prompt_runs (id, project_id, work_item_id, prompt_text, title, status, position, created_at, updated_at)
    VALUES ('pr_a1_sibling', 'p_a1', 'wi_a1', 'A1 sibling prompt', 'A1 sibling', 'queued', 9, ?, ?)`).run(FIXED, FIXED);

  const report = w.svc.stopCurrentTask({ context: ctxEng, promptRunId: 'pr_a1_run', reason: 'bad plan' });
  assert.equal(report.control, 'stop_current_task');
  assert.deepEqual(report.scope, { type: 'task', id: 'pr_a1_run' });
  assert.deepEqual(report.freezeScopes, [
    { kind: 'task', id: 'pr_a1_run' }, { kind: 'task', id: 'wi_a1' },
  ]);
  assert.equal(report.status, 'requested');
  assert.deepEqual(report.pending.map((item) => item.id), ['pr_a1_run']);

  // Target prompt is flagged to cancel; sibling on the same work item is cancelled (still frozen).
  assert.equal(promptRow(w.db, 'pr_a1_run').cancel_requested, 1);
  assert.equal(promptRow(w.db, 'pr_a1_run').status, 'running');
  assert.equal(promptRow(w.db, 'pr_a1_sibling').status, 'cancelled');
  assert.equal(promptRow(w.db, 'pr_a1_sibling').cancel_requested, 1);
  // Unrelated prompt in the same project is NOT cancelled and remains dispatchable.
  assert.equal(promptRow(w.db, 'pr_a1_q').status, 'queued');
  assert.equal(promptRow(w.db, 'pr_a1_paid_run').cancel_requested, 0);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1);

  // Linked goal paused, only the lease/compute lease of that work item fenced/released.
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1Paid).state, 'active');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").get().state, 'fenced');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1_paid'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1'").get().status, 'released');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1_paid'").get().status, 'active');

  // Checkpoints on wi_a1 kept.
  assert.equal(count(w.db, 'checkpoints', "work_item_id = 'wi_a1'"), 2);
  assert.equal(report.checkpoints.workItemIds.sort().join(','), 'ck_a1,ck_a1_b');

  // A target queued prompt (all work done) stops immediately and is confirmed at request.
  const queuedReport = w.svc.stopCurrentTask({ context: w.contexts.u_a, promptRunId: 'pr_a2_q' });
  assert.equal(queuedReport.status, 'confirmed');
  assert.ok(queuedReport.confirmedAt);
  assert.equal(promptRow(w.db, 'pr_a2_q').status, 'cancelled');

  // Work-item target: targets every prompt on the work item, its goal and leases.
  const wiReport = w.svc.stopCurrentTask({ context: w.contexts.u_a, workItemId: 'wi_a2' });
  assert.equal(wiReport.scope.id, 'wi_a2');
  assert.equal(promptRow(w.db, 'pr_a2_run').cancel_requested, 1);
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a2'").get().state, 'fenced');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a2).state, 'paused');

  // finish the work-item stop: finalize the run, confirm, resume.
  assert.equal(finalizeCancelled(w.db, 'pr_a2_run').changes, 1);
  assert.equal(w.svc.confirmStop({ context: w.contexts.u_a, stopId: wiReport.stopId }).status, 'confirmed');
  assert.equal(w.svc.resumeStop({ context: w.contexts.u_a, stopId: wiReport.stopId }).status, 'resumed');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a2'").get().state, 'fenced', 'resume never unfences');

  // Finish the first stop as well: the engineer who requested it may confirm (execute on prompt).
  assert.equal(finalizeCancelled(w.db, 'pr_a1_run').changes, 1);
  const confirmed = w.svc.confirmStop({ context: ctxEng, stopId: report.stopId });
  assert.equal(confirmed.status, 'confirmed');
  const resumed = w.svc.resumeStop({ context: ctxEng, stopId: report.stopId, reason: 'retry with new plan' });
  assert.equal(resumed.status, 'resumed');

  // engineer cannot resume a broader workspace stop they do not manage.
  expectEmergencyError(() => w.svc.pauseWorkspace({ context: ctxEng, workspaceId: 'w_a1' }), 'emergency/forbidden', 403);
  // observer cannot stop a task at all.
  expectEmergencyError(() => w.svc.stopCurrentTask({ context: w.contexts.u_obs, promptRunId: 'pr_a1_run' }), 'emergency/forbidden', 403);
});

// ---------------------------------------------------------------------------------------
// Stop Agent — agent scope, lifecycle pause, assignment release, restore on resume
// ---------------------------------------------------------------------------------------

test('stop_agent pauses the agent, cancels only its matched work, and resume restores lifecycle only', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const report = w.svc.stopAgent({ context: ctxA, agentId: 'ag_a1', reason: 'agent misbehaving' });
  assert.equal(report.control, 'stop_agent');
  assert.deepEqual(report.scope, { type: 'agent', id: 'ag_a1' });
  assert.deepEqual(report.freezeScopes, [{ kind: 'agent', id: 'ag_a1' }]);
  assert.equal(report.status, 'requested');
  assert.deepEqual(report.pending.map((item) => item.id), ['pr_a1_run']);

  // Only prompts matched via context.metadata agentId / assigned task_ref are affected.
  assert.equal(promptRow(w.db, 'pr_a1_run').cancel_requested, 1);
  assert.equal(promptRow(w.db, 'pr_a1_asg').status, 'cancelled');
  assert.equal(promptRow(w.db, 'pr_a1_q').status, 'queued');
  assert.equal(promptRow(w.db, 'pr_a1_paid_run').cancel_requested, 0);
  assert.equal(promptRow(w.db, 'pr_a2_run').cancel_requested, 0);
  // Trigger gate blocks a newly queued prompt explicitly linked to the frozen agent.
  w.db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, position, created_at, updated_at, context_json)
    VALUES ('pr_a1_new', 'p_a1', 'A1 new prompt', 'queued', 10, ?, ?, '{"agentId":"ag_a1"}')`).run(FIXED, FIXED);
  assert.throws(() => claimPrompt(w.db, 'pr_a1_new'), /emergency dispatch frozen/);
  // Unrelated agent / project prompts stay claimable.
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1);
  assert.equal(claimPrompt(w.db, 'pr_a2_q').changes, 1);

  // Agent lifecycle paused, assignments released for this agent only.
  assert.equal(w.db.prepare("SELECT lifecycle_status FROM agent_definitions WHERE id = 'ag_a1'").get().lifecycle_status, 'paused');
  assert.equal(w.db.prepare("SELECT lifecycle_status FROM agent_definitions WHERE id = 'ag_a2'").get().lifecycle_status, 'active');
  for (const id of ['asg_a1', 'asg_a1_prompt']) {
    assert.equal(w.db.prepare('SELECT status FROM agent_assignments WHERE id = ?').get(id).status, 'released', id);
  }
  assert.equal(w.db.prepare("SELECT status FROM agent_assignments WHERE id = 'asg_a2'").get().status, 'assigned');

  // Linked goal paused; unrelated goal and paid goal untouched.
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1Paid).state, 'active');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a2).state, 'active');
  // Leases: only the agent's task/compute leases.
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").get().state, 'fenced');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1_paid'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a2'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1'").get().status, 'released');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1_paid'").get().status, 'active');

  // checkDispatch for an agent-free prompt is clean, for agent-matched prompt blocked.
  assert.equal(w.svc.checkDispatch({ agentId: 'ag_a1' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ agentId: 'ag_a2' }).allowed, true);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_run' }).allowed, false);

  // Insufficient role / other owner cannot stop the agent.
  expectEmergencyError(() => w.svc.stopAgent({ context: w.contexts.u_eng, agentId: 'ag_a1' }), 'emergency/forbidden', 403);
  expectEmergencyError(() => w.svc.stopAgent({ context: w.contexts.u_b, agentId: 'ag_a1' }), 'emergency/not-found', 404);
  expectEmergencyError(() => w.svc.stopAgent({ context: w.contexts.u_obs, agentId: 'ag_a1' }), 'emergency/forbidden', 403);

  // Confirm + resume: lifecycle restored, assignments stay released, freeze lifted.
  assert.equal(finalizeCancelled(w.db, 'pr_a1_run').changes, 1);
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: report.stopId }).status, 'confirmed');
  const resumed = w.svc.resumeStop({ context: ctxA, stopId: report.stopId, reason: 'agent fixed' });
  assert.equal(resumed.status, 'resumed');
  assert.equal(w.db.prepare("SELECT lifecycle_status FROM agent_definitions WHERE id = 'ag_a1'").get().lifecycle_status, 'active');
  assert.equal(w.db.prepare("SELECT status FROM agent_assignments WHERE id = 'asg_a1'").get().status, 'released');
  assert.equal(w.svc.checkDispatch({ agentId: 'ag_a1' }).allowed, true);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused', 'resume leaves goals for GoalsService.resume');
  const reversible = resumed.effects.find((item) => item.kind === 'agent' && item.effect === 'lifecycle_paused');
  assert.equal(reversible.irreversible, false);
  const released = resumed.effects.find((item) => item.kind === 'agent_assignment');
  assert.equal(released.irreversible, true);
  assert.ok(resumed.irreversibleEffects.some((item) => item.kind === 'agent_assignment' && item.reversal === 'manual_reassignment_required'));
});

// ---------------------------------------------------------------------------------------
// Stop Paid Operations — metadata contract + scoped spending authorization revocation
// ---------------------------------------------------------------------------------------

test('stop_paid_operations halts only paid runs, revokes exact-scope spending authorizations and disables paid categories', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const report = w.svc.stopPaidOperations({ context: ctxA, scope: { type: 'project', id: 'p_a1' }, reason: 'cost anomaly' });
  assert.equal(report.control, 'stop_paid_operations');
  assert.equal(report.freezeMode, 'paid_only');
  assert.deepEqual(report.scope, { type: 'project', id: 'p_a1' });
  assert.deepEqual(report.freezeScopes, [{ kind: 'project', id: 'p_a1' }]);
  assert.equal(report.status, 'requested');
  assert.deepEqual(report.pending.map((item) => item.id), ['pr_a1_paid_run']);

  // Paid prompt runs only: running is flagged, queued is cancelled; unpaid prompts untouched.
  assert.equal(promptRow(w.db, 'pr_a1_paid_run').cancel_requested, 1);
  assert.equal(promptRow(w.db, 'pr_a1_paid_q').status, 'cancelled');
  assert.equal(promptRow(w.db, 'pr_a1_q').status, 'queued');
  assert.equal(promptRow(w.db, 'pr_a1_q').cancel_requested, 0);
  assert.equal(promptRow(w.db, 'pr_a1_run').status, 'running');
  assert.equal(promptRow(w.db, 'pr_a1_run').cancel_requested, 0);

  // A goal with a positive budget is paused; the zero-budget goal is not.
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1Paid).state, 'paused');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'active');
  // Only the paid task's lease/compute lease are fenced/released.
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1_paid'").get().state, 'fenced');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1_paid'").get().status, 'released');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1'").get().status, 'active');

  // Exact project scope: project-scoped authorization/policy only; workspace authorization stays.
  assert.notEqual(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_p_a1'").get().revoked_at, null);
  assert.equal(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_a1'").get().revoked_at, null);
  assert.equal(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_p_a2'").get().revoked_at, null);
  assert.equal(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_b1'").get().revoked_at, null);
  assert.deepEqual(JSON.parse(w.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope = 'project' AND scope_id = 'p_a1'").get().j), ['A', 'B']);
  assert.deepEqual(JSON.parse(w.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope = 'workspace' AND scope_id = 'w_a1'").get().j), ['A', 'B', 'C', 'D']);
  assert.deepEqual(JSON.parse(w.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope = 'workspace' AND scope_id = 'w_b1'").get().j), ['A', 'B', 'C']);

  // Paid-only freeze: unpaid dispatch stays allowed; paid dispatch is blocked in JS + in SQL.
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_paid_q' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_paid_q', paid: true }).allowed, false);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.a1 }).allowed, true);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.a1Paid }).allowed, false);
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1, 'unpaid queued prompt is still claimable');
  // A fresh paid queued prompt inserted during the freeze is blocked by the SQL gate;
  // an already-cancelled paid prompt is not claimable anyway (status filter).
  w.db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, position, created_at, updated_at, metadata_json)
    VALUES ('pr_a1_paid_new', 'p_a1', 'A1 new paid prompt', 'queued', 11, ?, ?, '{"paid":true}')`).run(FIXED, FIXED);
  assert.throws(() => claimPrompt(w.db, 'pr_a1_paid_new'), /emergency dispatch frozen/);

  // Irreversible effects include the revoked authorization and the disabled policy.
  const irreversible = report.irreversibleEffects.map((item) => `${item.kind}:${item.effect}`);
  assert.ok(irreversible.includes('spending_authorization:revoked'));
  assert.ok(irreversible.includes('spending_policy:paid_categories_disabled'));
  assert.ok(report.irreversibleEffects.every((item) => typeof item.reversal === 'string' && item.reversal.length > 0));

  // Confirm then explicit resume: freeze lifts, spending grant does NOT come back.
  assert.equal(finalizeCancelled(w.db, 'pr_a1_paid_run').changes, 1);
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: report.stopId }).status, 'confirmed');
  assert.equal(w.svc.resumeStop({ context: ctxA, stopId: report.stopId }).status, 'resumed');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_paid_q' }).allowed, true);
  assert.notEqual(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_p_a1'").get().revoked_at, null, 'resume never re-issues an authorization');
  assert.deepEqual(JSON.parse(w.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope = 'project' AND scope_id = 'p_a1'").get().j), ['A', 'B']);
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1Paid).state, 'paused');

  // Workspace scope also revokes workspace-scoped authorizations and workspace policy.
  const w2 = makeWorld(t);
  const wr = w2.svc.stopPaidOperations({ context: w2.contexts.u_a, scope: { type: 'workspace', id: 'w_a1' } });
  assert.deepEqual(wr.freezeScopes, [{ kind: 'workspace', id: 'w_a1' }]);
  assert.notEqual(w2.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_a1'").get().revoked_at, null);
  assert.notEqual(w2.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_p_a1'").get().revoked_at, null);
  assert.equal(w2.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_p_a2'").get().revoked_at, null);
  assert.equal(w2.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_b1'").get().revoked_at, null);
  assert.deepEqual(JSON.parse(w2.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope = 'workspace' AND scope_id = 'w_a1'").get().j), ['A', 'B']);
  // cross-owner scope is refused before any revocation.
  expectEmergencyError(() => w2.svc.stopPaidOperations({ context: w2.contexts.u_b, scope: { type: 'workspace', id: 'w_a1' } }), 'emergency/forbidden', 404);
});

// ---------------------------------------------------------------------------------------
// Revoke Remote Access — account, workspace, project; no dispatch interruption
// ---------------------------------------------------------------------------------------

test('revoke_remote_access revokes scoped remote sessions and pairing tokens, is not resumable, and does not pause local execution', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;

  // Account scope: the account's own devices and own pairing tokens only.
  const report = w.svc.revokeRemoteAccess({ context: ctxA, reason: 'lost phone' });
  assert.equal(report.control, 'revoke_remote_access');
  assert.equal(report.status, 'confirmed');
  assert.equal(report.resumable, false);
  assert.deepEqual(report.freezeScopes, []);
  assert.equal(report.effectCounts.remote_session, 2);
  assert.equal(report.effectCounts.pairing_token, 1);
  assert.equal(w.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a1'").get().revoked_at, FIXED);
  assert.equal(w.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a2'").get().revoked_at, FIXED);
  assert.equal(w.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_b1'").get().revoked_at, null);
  assert.equal(w.db.prepare("SELECT expires_at FROM pairing_tokens WHERE id = 'pt_a1'").get().expires_at, FIXED);
  assert.equal(w.db.prepare("SELECT expires_at FROM pairing_tokens WHERE id = 'pt_b1'").get().expires_at, FUTURE);

  // Local execution was not paused: no prompt/lease/goal changed and dispatch is open.
  assert.equal(promptRow(w.db, 'pr_a1_run').cancel_requested, 0);
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").get().state, 'held');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'active');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1);

  // Revocation cannot be "resumed": re-pairing is the only path.
  expectEmergencyError(() => w.svc.resumeStop({ context: ctxA, stopId: report.stopId }), 'emergency/not-resumable', 409);
  assert.ok(report.irreversibleEffects.some((item) => item.kind === 'remote_session' && item.reversal === 'new_pairing_required'));
  assert.ok(report.irreversibleEffects.some((item) => item.kind === 'pairing_token' && item.reversal === 'new_code_required'));

  // Workspace scope only touches devices attached to that workspace's projects.
  const w2 = makeWorld(t);
  const wsReport = w2.svc.revokeRemoteAccess({ context: w2.contexts.u_a, scope: { type: 'workspace', id: 'w_a1' } });
  assert.equal(w2.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a1'").get().revoked_at, FIXED);
  assert.equal(w2.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a2'").get().revoked_at, null);
  assert.equal(w2.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_b1'").get().revoked_at, null);
  assert.equal(wsReport.effectCounts.remote_session, 1);
  // same-org admins may read this workspace-scoped stop; observers may not.
  assert.equal(w2.svc.getStop({ context: w2.contexts.u_admin, stopId: wsReport.stopId }).stopId, wsReport.stopId);
  expectEmergencyError(() => w2.svc.getStop({ context: w2.contexts.u_obs, stopId: wsReport.stopId }), 'emergency/not-found', 404);
  // project scope is narrower still (p_a2 only).
  const w3 = makeWorld(t);
  w3.svc.revokeRemoteAccess({ context: w3.contexts.u_a, scope: { type: 'project', id: 'p_a2' } });
  assert.equal(w3.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a2'").get().revoked_at, FIXED);
  assert.equal(w3.db.prepare("SELECT revoked_at FROM remote_sessions WHERE id = 'rs_a1'").get().revoked_at, null);
  // other owner cannot revoke A's remote access.
  expectEmergencyError(() => w3.svc.revokeRemoteAccess({ context: w3.contexts.u_b, scope: { type: 'workspace', id: 'w_a2' } }), 'emergency/forbidden', 404);
});

// ---------------------------------------------------------------------------------------
// Stop All Managed Execution — account-wide hard stop incl. paid grants
// ---------------------------------------------------------------------------------------

test('stop_all_managed_execution freezes/cancels all authorized work, revokes paid grants, and never touches another owner', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const report = w.svc.stopAllManagedExecution({ context: ctxA, reason: 'full emergency stop' });
  assert.equal(report.control, 'stop_all_managed_execution');
  assert.deepEqual(report.scope, { type: 'account', id: 'acc_u_a' });
  assert.deepEqual(report.freezeScopes, [
    { kind: 'workspace', id: 'w_a1' }, { kind: 'workspace', id: 'w_a2' },
  ]);
  assert.equal(report.status, 'requested');
  assert.deepEqual(report.pending.map((item) => item.id).sort(), ['pr_a1_paid_run', 'pr_a1_run', 'pr_a2_run']);

  // All non-terminal A prompts: queued/waiting cancelled, running flagged.
  for (const id of ['pr_a1_paid_q', 'pr_a1_q', 'pr_a1_wait', 'pr_a1_asg', 'pr_a2_q']) {
    const row = promptRow(w.db, id);
    assert.equal(row.status, 'cancelled', id);
    assert.equal(row.cancel_requested, 1, id);
  }
  for (const id of ['pr_a1_run', 'pr_a1_paid_run', 'pr_a2_run']) {
    assert.equal(promptRow(w.db, id).status, 'running', id);
    assert.equal(promptRow(w.db, id).cancel_requested, 1, id);
  }
  assert.equal(promptRow(w.db, 'pr_a1_done').status, 'completed');

  // All A goals paused, all A task leases fenced, all A compute leases released.
  for (const id of [w.goalIds.a1, w.goalIds.a1Paid, w.goalIds.a2]) {
    assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(id).state, 'paused', id);
  }
  for (const id of ['lease_a1', 'lease_a1_paid', 'lease_a2']) {
    assert.equal(w.db.prepare('SELECT state FROM task_leases WHERE id = ?').get(id).state, 'fenced', id);
  }
  for (const id of ['cl_a1', 'cl_a1_paid', 'cl_a2']) {
    assert.equal(w.db.prepare('SELECT status FROM compute_leases WHERE id = ?').get(id).status, 'released', id);
  }
  // All A spending authorizations revoked; B's are untouched.
  for (const id of ['sa_w_a1', 'sa_p_a1', 'sa_p_a2']) {
    assert.notEqual(w.db.prepare('SELECT revoked_at FROM spending_authorizations WHERE id = ?').get(id).revoked_at, null, id);
  }
  assert.equal(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_b1'").get().revoked_at, null);

  // B untouched on every axis + still dispatchable.
  assert.equal(promptRow(w.db, 'pr_b1_run').cancel_requested, 0);
  assert.equal(promptRow(w.db, 'pr_b1_q').status, 'queued');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.b1).state, 'active');
  assert.equal(w.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_b1'").get().state, 'held');
  assert.equal(w.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_b1'").get().status, 'active');
  assert.equal(claimPrompt(w.db, 'pr_b1_q').changes, 1);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_b1_run' }).allowed, true);
  assert.equal(w.svc.checkDispatch({ goalId: w.goalIds.b1 }).allowed, true);

  // Confirm, resume: queued prompts stay cancelled and goals stay paused; freeze lifts.
  for (const id of ['pr_a1_run', 'pr_a1_paid_run', 'pr_a2_run']) finalizeCancelled(w.db, id);
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: report.stopId }).status, 'confirmed');
  const resumed = w.svc.resumeStop({ context: ctxA, stopId: report.stopId });
  assert.equal(resumed.status, 'resumed');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a2_q' }).allowed, true);
  assert.equal(promptRow(w.db, 'pr_a2_q').status, 'cancelled', 'resume never auto-requeues cancelled jobs');
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a2).state, 'paused');

  // Insufficient role cannot trigger the account-wide stop.
  const w2 = makeWorld(t);
  expectEmergencyError(() => w2.svc.stopAllManagedExecution({ context: w2.contexts.u_eng }), 'emergency/nothing-authorized', 403);
  // paid-only freeze semantics are not used by this all-stop control.
  assert.equal(report.freezeMode, 'all');
});

// ---------------------------------------------------------------------------------------
// Atomicity / ordering / DB-level dispatch gates
// ---------------------------------------------------------------------------------------

test('freeze is written before any cancellation in the same transaction, and a failure rolls all of it back', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;

  // Test-only triggers prove ordering INSIDE the transaction: any prompt_run target
  // or cancel flag must happen only after a freeze scope row already exists.
  w.db.exec(`
    CREATE TRIGGER trg_test_assert_freeze_before_targets
    BEFORE INSERT ON emergency_stop_targets
    WHEN NEW.kind = 'prompt_run'
      AND NOT EXISTS (SELECT 1 FROM emergency_freeze_scopes WHERE stop_id = NEW.stop_id)
    BEGIN SELECT RAISE(ABORT, 'prompt target inserted before freeze'); END;
    CREATE TRIGGER trg_test_assert_freeze_before_cancel
    BEFORE UPDATE ON prompt_runs
    WHEN NEW.cancel_requested = 1 AND OLD.cancel_requested = 0
      AND NOT EXISTS (
        SELECT 1 FROM emergency_freeze_scopes f JOIN emergency_stops s ON s.id = f.stop_id
        WHERE s.status IN ('requested','confirmed') AND f.scope_kind = 'workspace'
          AND f.scope_id = (SELECT workspace_id FROM projects WHERE id = NEW.project_id)
      )
    BEGIN SELECT RAISE(ABORT, 'cancel before freeze'); END;
  `);
  const ok = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1' });
  assert.equal(ok.status, 'requested');
  // If the initial freeze event is not the second event, ordering was violated.
  const events = w.svc.getAudit({ context: ctxA, stopId: ok.stopId }).map((item) => item.event);
  assert.deepEqual(events.slice(0, 2), ['requested', 'dispatch_frozen']);
  w.db.exec('DROP TRIGGER trg_test_assert_freeze_before_targets; DROP TRIGGER trg_test_assert_freeze_before_cancel;');

  // Now force cancellation to fail mid-transaction: every emergency write (including
  // the freeze) must roll back and dispatch must remain open.
  const w2 = makeWorld(t);
  const ctx2 = w2.contexts.u_a;
  w2.db.exec(`
    CREATE TRIGGER trg_test_fail_cancel
    BEFORE UPDATE ON prompt_runs
    WHEN NEW.id = 'pr_a1_paid_run' AND NEW.cancel_requested = 1 AND OLD.cancel_requested = 0
    BEGIN SELECT RAISE(ABORT, 'simulated cancellation failure'); END;
  `);
  assert.throws(() => w2.svc.pauseWorkspace({ context: ctx2, workspaceId: 'w_a1' }), /simulated cancellation failure/);
  for (const table of ['emergency_stops', 'emergency_freeze_scopes', 'emergency_stop_targets', 'emergency_stop_events']) {
    assert.equal(count(w2.db, table), 0, `${table} must roll back`);
  }
  assert.equal(count(w2.db, 'audit_events', "action LIKE 'emergency.%'"), 0);
  assert.equal(promptRow(w2.db, 'pr_a1_run').cancel_requested, 0, 'earlier cancellation in the same transaction rolled back');
  assert.equal(promptRow(w2.db, 'pr_a1_paid_run').cancel_requested, 0);
  assert.equal(w2.db.prepare('SELECT state FROM goals WHERE id = ?').get(w2.goalIds.a1).state, 'active');
  assert.equal(w2.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").state ?? w2.db.prepare("SELECT state FROM task_leases WHERE id = 'lease_a1'").get().state, 'held');
  assert.equal(w2.db.prepare("SELECT status FROM compute_leases WHERE id = 'cl_a1'").get().status, 'active');
  assert.equal(w2.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.equal(claimPrompt(w2.db, 'pr_a1_q').changes, 1, 'dispatch is not frozen after rollback');
  w2.db.exec('DROP TRIGGER trg_test_fail_cancel;');
  // retry after the fault is removed succeeds
  const retried = w2.svc.pauseWorkspace({ context: ctx2, workspaceId: 'w_a1' });
  assert.equal(retried.status, 'requested');
});

test('SQL dispatch gates cover prompt claims, goal unfreeze/claim, and new task/compute leases during a freeze', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const report = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1' });

  // prompt_runs: queued → running claim blocked; a direct running insert blocked.
  assert.throws(() => claimPrompt(w.db, 'pr_a1_q'), /emergency dispatch frozen/);
  assert.throws(() => w.db.prepare("INSERT INTO prompt_runs (id, project_id, prompt_text, status) VALUES ('pr_frozen_running', 'p_a1', 'x', 'running')").run(), /emergency dispatch frozen/);
  // goals: GoalsService.resume must not unfreeze while the emergency freeze is active …
  assert.throws(() => w.goals.resume({ goalId: w.goalIds.a1, actorId: 'u_a' }), /emergency goal dispatch frozen/);
  // … but reactivating a goal that is already paused is the same guarded UPDATE.
  assert.equal(w.db.prepare('SELECT state FROM goals WHERE id = ?').get(w.goalIds.a1).state, 'paused');
  // new device task lease and new compute lease inserts are refused.
  assert.throws(() => w.db.prepare(`INSERT INTO task_leases (id, work_item_id, device_id, fencing_token, operation_id, state, expires_at)
    VALUES ('lease_new', 'wi_a1', 'dev_a1', 99, 'op_new', 'held', ?)`).run(FUTURE), /emergency execution frozen/);
  assert.throws(() => w.db.prepare(`INSERT INTO compute_leases (id, node_id, project_id, worker_id, task_ref, lease_expires_at, last_heartbeat_at)
    VALUES ('cl_new', 'node_a', 'p_a1', 'worker-new', 'pr_new', ?, ?)`).run(FUTURE, FIXED), /emergency execution frozen/);
  // an unaffected workspace can still acquire leases (gate is scoped, not global).
  assert.equal(w.db.prepare(`INSERT INTO task_leases (id, work_item_id, device_id, fencing_token, operation_id, state, expires_at)
    VALUES ('lease_new_a2', 'wi_a2', 'dev_a2', 99, 'op_new_a2', 'held', ?)`).run(FUTURE).changes, 1);

  // After a normal reconcile + resume the goal-level gate admits GoalsService.resume again.
  for (const id of ['pr_a1_run', 'pr_a1_paid_run']) finalizeCancelled(w.db, id);
  w.svc.confirmStop({ context: ctxA, stopId: report.stopId });
  w.svc.resumeStop({ context: ctxA, stopId: report.stopId });
  assert.equal(w.goals.resume({ goalId: w.goalIds.a1, actorId: 'u_a' }).state, 'active');
  assert.equal(claimPrompt(w.db, 'pr_a1_q').changes, 1);
});

// ---------------------------------------------------------------------------------------
// Idempotency + forced resume + stacked freezes
// ---------------------------------------------------------------------------------------

test('idempotencyKey returns the same stop for a retry, refuses a different scope, and is scoped per actor', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  const first = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1', idempotencyKey: 'ui-retry-1' });
  const targetsAfterFirst = count(w.db, 'emergency_stop_targets', 'stop_id = ?', first.stopId);
  const eventsAfterFirst = count(w.db, 'emergency_stop_events', 'stop_id = ?', first.stopId);

  const again = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1', idempotencyKey: 'ui-retry-1' });
  assert.equal(again.stopId, first.stopId);
  assert.equal(again.idempotent, true);
  assert.equal(count(w.db, 'emergency_stops'), 1);
  assert.equal(count(w.db, 'emergency_stop_targets', 'stop_id = ?', first.stopId), targetsAfterFirst);
  assert.equal(count(w.db, 'emergency_stop_events', 'stop_id = ?', first.stopId), eventsAfterFirst);

  expectEmergencyError(
    () => w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a2', idempotencyKey: 'ui-retry-1' }),
    'emergency/idempotency-conflict', 409,
  );
  // The key is per actor account: B can reuse the same key for B's own workspace.
  const b = w.svc.pauseWorkspace({ context: w.contexts.u_b, workspaceId: 'w_b1', idempotencyKey: 'ui-retry-1' });
  assert.notEqual(b.stopId, first.stopId);
  assert.equal(b.scope.id, 'w_b1');
  assert.equal(count(w.db, 'emergency_stops'), 2);
});

test('explicit authorized resume can force past requested, but a non-owner cannot; stacked freezes stay blocking until every stop is resumed', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;

  const r1 = w.svc.pauseAllAuthorizedJobs({ context: ctxA, reason: 'account-wide' });
  const r2 = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1', reason: 'narrow' });
  assert.equal(r1.status, 'requested');
  assert.equal(r2.status, 'requested');
  assert.equal(r2.pending.length, 2);
  // A non-owner cannot resume either stop.
  expectEmergencyError(() => w.svc.resumeStop({ context: w.contexts.u_b, stopId: r1.stopId }), 'emergency/not-found', 404);
  expectEmergencyError(() => w.svc.resumeStop({ context: w.contexts.u_eng, stopId: r2.stopId }), 'emergency/forbidden', 403);

  for (const id of ['pr_a1_run', 'pr_a1_paid_run', 'pr_a2_run']) finalizeCancelled(w.db, id);
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: r1.stopId }).status, 'confirmed');
  assert.equal(w.svc.confirmStop({ context: ctxA, stopId: r2.stopId }).status, 'confirmed');

  // Resume the narrow stop: the account-wide stop still blocks the same workspace.
  assert.equal(w.svc.resumeStop({ context: ctxA, stopId: r2.stopId }).status, 'resumed');
  const stillBlocked = w.svc.checkDispatch({ promptRunId: 'pr_a1_q' });
  assert.equal(stillBlocked.allowed, false);
  assert.deepEqual(stillBlocked.blockers.map((item) => item.stopId), [r1.stopId]);
  assert.deepEqual(w.svc.activeStops({ context: ctxA }).map((item) => item.stopId), [r1.stopId]);
  expectEmergencyError(() => w.svc.assertDispatchAllowed({ promptRunId: 'pr_a1_q' }), 'emergency/dispatch-frozen', 409);

  // Only after the account-wide stop is resumed too does dispatch open.
  assert.equal(w.svc.resumeStop({ context: ctxA, stopId: r1.stopId }).status, 'resumed');
  assert.equal(w.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
  assert.deepEqual(w.svc.activeStops({ context: ctxA }), []);

  // Forced resume is an explicit escape hatch for an unconfirmed stop (reports pendingAtResume).
  const w2 = makeWorld(t);
  const forced = w2.svc.pauseWorkspace({ context: w2.contexts.u_a, workspaceId: 'w_a1' });
  assert.equal(forced.status, 'requested');
  const forcedResume = w2.svc.resumeStop({ context: w2.contexts.u_a, stopId: forced.stopId, reason: 'operator override', force: true });
  assert.equal(forcedResume.status, 'resumed');
  assert.equal(forcedResume.pendingAtResume.length, 2);
  assert.equal(w2.svc.checkDispatch({ promptRunId: 'pr_a1_q' }).allowed, true);
});

test('account-scoped paid stop also revokes workspace authorizations for managed workspaces that contain no projects', (t) => {
  const w = makeWorld(t);
  w.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_a3','o_a','A Three')").run();
  w.db.prepare(`INSERT INTO spending_authorizations (id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by)
    VALUES ('sa_w_a3','workspace','w_a3','C','synthetic','fixture',100,'${FUTURE}','u_a')`).run();
  w.db.prepare(`INSERT INTO spending_policies (scope, scope_id, monthly_additional_budget_cents, categories_enabled_json)
    VALUES ('workspace','w_a3',100,'["A","B","C"]')`).run();
  const report = w.svc.stopPaidOperations({ context: w.contexts.u_a, scope: { type: 'account' } });
  assert.equal(report.freezeMode, 'paid_only');
  assert.ok(report.freezeScopes.some((item) => item.kind === 'workspace' && item.id === 'w_a3'));
  assert.notEqual(w.db.prepare("SELECT revoked_at FROM spending_authorizations WHERE id = 'sa_w_a3'").get().revoked_at, null);
  assert.deepEqual(JSON.parse(w.db.prepare("SELECT categories_enabled_json AS j FROM spending_policies WHERE scope_id = 'w_a3'").get().j), ['A', 'B']);
  // a fresh paid prompt in that project-less workspace is still blocked via its workspace freeze
  assert.equal(w.svc.checkDispatch({ workspaceId: 'w_a3', paid: true }).allowed, false);
  assert.equal(w.svc.checkDispatch({ workspaceId: 'w_a3', paid: false }).allowed, true);
});

test('explicit workspace-scope checkDispatch uses the freeze, and reads are session-validated', (t) => {
  const w = makeWorld(t);
  const ctxA = w.contexts.u_a;
  assert.equal(w.svc.checkDispatch({ workspaceId: 'w_a1' }).allowed, true);
  const report = w.svc.pauseWorkspace({ context: ctxA, workspaceId: 'w_a1' });
  assert.equal(w.svc.checkDispatch({ workspaceId: 'w_a1' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ projectId: 'p_a1' }).allowed, false);
  assert.equal(w.svc.checkDispatch({ projectId: 'p_a2' }).allowed, true);

  // A context whose session was revoked after it was minted is refused on reads.
  w.db.prepare("UPDATE shall_account_sessions SET revoked_at = ? WHERE account_id = 'acc_u_a'").run(FIXED);
  expectEmergencyError(() => w.svc.getStop({ context: ctxA, stopId: report.stopId }), 'emergency/not-found', 404);
  expectEmergencyError(() => w.svc.listStops({ context: ctxA }), 'emergency/forbidden', 401);
});
