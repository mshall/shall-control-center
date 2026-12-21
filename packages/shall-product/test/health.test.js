import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { HealthService, REPAIR_ACTIONS } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Health project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const check = (result, id) => result.checks.find((c) => c.id === id);

test('Diagnose Shall returns explicit checks/repairs, not arbitrary scores', () => {
  const db = setup(); const svc = new HealthService(db);
  let r = svc.diagnose({ runtime: { scheduler: { started: false, active: 0 } } });
  assert.equal(check(r, 'database_integrity').status, 'ok');
  assert.equal(check(r, 'backup').status, 'warning');
  assert.equal(r.status, 'attention');
  assert.ok(r.repairs.some((x) => x.id === 'backup')); assert.match(r.policy, /no arbitrary score/);
  assert.equal(r.facts.migrations, 64);
  db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES ('b1',?,'synthetic','{}','sha256','completed')").run(new Date().toISOString());
  r = svc.diagnose({ runtime: { scheduler: { started: true, active: 0 } } });
  assert.equal(check(r, 'backup').status, 'ok'); assert.equal(r.status, 'healthy');
  assert.ok(check(r, 'storage').detail.includes('MiB'));
});

test('Diagnose Shall surfaces failed work, stale leases, QA findings and project isolation', () => {
  const db = setup(); const svc = new HealthService(db);
  db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES ('b1',?,'synthetic','{}','sha256','completed')").run(new Date().toISOString());
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode) VALUES ('bad1','p1','Failed health fixture','failed','execute')").run();
  let r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'work_failures').status, 'warning');
  assert.equal(check(r, 'work_failures').value.failed, 1);
  assert.ok(r.repairs.some((x) => x.id === 'work_failures'));
  assert.equal(svc.diagnose({ projectId: 'p2' }).status, 'healthy');
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode,lease_expires_at) VALUES ('stale1','p1','Stale lease fixture','running','execute','2020-01-01T00:00:00.000Z')").run();
  r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'stale_leases').status, 'critical'); assert.equal(r.status, 'critical');
  assert.ok(r.repairs.some((x) => x.id === 'stale_leases'));
  db.prepare("INSERT INTO verification_runs (id,project_id,prompt_id,title,status) VALUES ('vr1','p1','bad1','Health QA','completed')").run();
  db.prepare("INSERT INTO verification_findings (id,run_id,severity,title,reproducible_evidence,status) VALUES ('vf1','vr1','high','Open health finding','Repro','open')").run();
  db.prepare("INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,status) VALUES ('pf1','health:fixture','p1','test','critical','Critical finding','open')").run();
  db.prepare("INSERT INTO action_items (id,project_id,title,kind,status) VALUES ('ai1','p1','Owner decision fixture','decision','open')").run();
  r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'verification_findings').status, 'warning');
  assert.equal(check(r, 'proactive_findings').status, 'warning');
  assert.equal(check(r, 'owner_actions').status, 'info');
  assert.equal(check(r, 'owner_actions').value, 1);
  assert.throws(() => svc.diagnose({ projectId: 'missing' }), /project not found/);
});

// --- V5 Operational Trust increment: explicit owner-enabled repair plans -----

const FIXED = '2026-12-21T10:00:00.000Z';
const STALE_AT = '2026-12-21T09:00:00.000Z';
const FUTURE_AT = '2026-12-21T11:00:00.000Z';

function addRun(db, { id, projectId = 'p1', status = 'running', leaseOwner = 'worker-1', leaseExpiresAt = STALE_AT, heartbeatAt = '2026-12-21T08:55:00.000Z', attempts = 1, cancelRequested = 0, updatedAt = '2026-12-21T08:55:00.000Z', promptText = 'Synthetic repair fixture' } = {}) {
  db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, mode, lease_owner, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at, started_at)
    VALUES (?,?,?,?, 'execute', ?,?,?,?,?,?,?)`).run(id, projectId, promptText, status, leaseOwner, leaseExpiresAt, heartbeatAt, attempts, cancelRequested, updatedAt, status === 'running' ? updatedAt : null);
}
function addBackup(db, { id = 'b1', ts = '2026-12-21T09:30:00.000Z', status = 'completed' } = {}) {
  db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES (?,?,?,?,?,?)").run(id, ts, 'synthetic', '{}', 'sha256', status);
}
const runRow = (db, id) => db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
const repairAuditCount = (db, action = null) => action
  ? db.prepare('SELECT COUNT(*) c FROM audit_events WHERE action = ?').get(action).c
  : db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action LIKE 'health.repair_%'").get().c;

function repairHarness({ allowRepairs = true, backupRunner = 'auto', planTtlMs = null } = {}) {
  const db = setup();
  let ms = Date.parse(FIXED);
  const clock = { now: () => new Date(ms), advance: (delta) => { ms += delta; }, iso: () => new Date(ms).toISOString() };
  const calls = [];
  let runner = null;
  if (backupRunner === 'auto') {
    runner = async (ctx) => {
      calls.push(ctx);
      const id = `b_auto_${calls.length}`;
      addBackup(db, { id, ts: clock.iso() });
      return { id, verified: true };
    };
  } else if (typeof backupRunner === 'function') runner = backupRunner;
  else if (backupRunner !== null) throw new Error('test harness: invalid backupRunner');
  const options = { allowRepairs, backupRunner: runner, now: clock.now };
  if (planTtlMs !== null) options.planTtlMs = planTtlMs;
  const svc = new HealthService(db, options);
  return { db, svc, clock, calls };
}

test('Repairs stay owner-enabled and default-off; capabilities describe the gate', async () => {
  const db = setup(); const svc = new HealthService(db);
  addRun(db, { id: 's0' });
  const caps = svc.repairCapabilities();
  assert.equal(caps.ownerEnabled, false);
  assert.equal(caps.automaticRepairs, false);
  assert.equal(caps.confirmRequired, true);
  assert.equal(caps.backupRunnerConfigured, false);
  assert.deepEqual(caps.allowedActions, [...REPAIR_ACTIONS]);
  assert.deepEqual(svc.diagnose().repairPolicy, caps);

  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'] }), /repairs are disabled/);
  await assert.rejects(() => svc.applyRepair('hrp_missing', { confirm: true }), /repairs are disabled/);
  assert.throws(() => svc.rollbackRepair('hrp_missing', { confirm: true }), /repairs are disabled/);
  assert.equal(runRow(db, 's0').status, 'running');
  assert.equal(repairAuditCount(db), 0);

  assert.throws(() => new HealthService(db, { allowRepairs: 'yes' }), /allowRepairs must be a boolean/);
  assert.throws(() => new HealthService(db, { backupRunner: 42 }), /backupRunner must be a function or null/);
  assert.throws(() => new HealthService(db, { now: 5 }), /now must be a clock function or null/);
  assert.throws(() => new HealthService(db, { planTtlMs: 999 }), /planTtlMs must be an integer/);
  assert.throws(() => new HealthService(db, { planTtlMs: 86_400_001 }), /planTtlMs must be an integer/);

  const enabled = repairHarness();
  assert.deepEqual(enabled.svc.repairCapabilities(), {
    ownerEnabled: true, allowedActions: [...REPAIR_ACTIONS], backupRunnerConfigured: true,
    confirmRequired: true, automaticRepairs: false, planTtlMs: 15 * 60 * 1000,
  });
  assert.equal(enabled.svc.diagnose().repairPolicy.ownerEnabled, true);
});

test('Repair planning validates the explicit allowlist and previews without writes', async () => {
  const { db, svc, calls } = repairHarness({ backupRunner: null });
  addRun(db, { id: 'st1' });
  assert.throws(() => svc.planRepair({}), /actions must be a non-empty array/);
  assert.throws(() => svc.planRepair({ actions: [] }), /actions must be a non-empty array/);
  assert.throws(() => svc.planRepair({ actions: ['delete_database'] }), /unsupported repair action: delete_database/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases', 'requeue_stale_leases'] }), /duplicates/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'], projectId: 'missing' }), /project not found/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'], actor: '   ' }), /actor is required/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'], actor: 'x'.repeat(121) }), /at most 120/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'], reason: 'x'.repeat(1001) }), /at most 1000/);
  assert.throws(() => svc.planRepair({ actions: ['requeue_stale_leases'], dryRun: 'yes' }), /dryRun must be a boolean/);
  assert.equal(repairAuditCount(db), 0);

  const preview = svc.planRepair({ actions: ['requeue_stale_leases'], projectId: 'p1', dryRun: true, reason: 'preview stale worker' });
  assert.equal(preview.status, 'preview'); assert.equal(preview.persisted, false); assert.equal(preview.executable, true);
  assert.equal(preview.planId, null); assert.equal(preview.expiresAt, null);
  assert.deepEqual(preview.items.map((i) => i.runId), ['st1']);
  assert.equal(preview.actions[0], 'requeue_stale_leases');
  assert.equal(repairAuditCount(db), 0);
  assert.equal(runRow(db, 'st1').status, 'running');

  const none = svc.planRepair({ actions: ['requeue_stale_leases'], projectId: 'p2' });
  assert.equal(none.status, 'no_op'); assert.equal(none.planId, null); assert.equal(none.persisted, false);
  assert.equal(none.executable, false); assert.equal(none.items.length, 0);
  assert.equal(repairAuditCount(db), 0);

  const noRunner = svc.planRepair({ actions: ['refresh_backup'] });
  assert.equal(noRunner.status, 'no_op'); assert.equal(noRunner.persisted, false);
  assert.equal(noRunner.skipped[0].reasonCode, 'backup_runner_not_configured');
  assert.equal(noRunner.items.length, 0);
  assert.equal(calls.length, 0);
  assert.equal(repairAuditCount(db), 0);

  const withRunner = repairHarness();
  const previewBackup = withRunner.svc.planRepair({ actions: ['refresh_backup'], dryRun: true });
  assert.equal(previewBackup.status, 'preview'); assert.equal(previewBackup.persisted, false);
  assert.equal(previewBackup.items[0].kind, 'refresh_backup'); assert.equal(previewBackup.items[0].reasonCode, 'backup_missing');
  assert.equal(previewBackup.items[0].previousBackupId, null); assert.equal(previewBackup.items[0].backupAgeDays, null);
  assert.equal(withRunner.calls.length, 0);
  assert.equal(repairAuditCount(withRunner.db), 0);
});

test('Explicit lease repair requeues only planned expired rows, with audit and guarded rollback', async () => {
  const { db, svc, clock } = repairHarness();
  addRun(db, { id: 's1', projectId: 'p1', attempts: 2, leaseOwner: 'worker-a', promptText: 'Stale release-engine run' });
  addRun(db, { id: 'live1', projectId: 'p1', leaseExpiresAt: FUTURE_AT, heartbeatAt: '2026-12-21T09:58:00.000Z', updatedAt: '2026-12-21T09:58:00.000Z', leaseOwner: 'worker-b' });
  addRun(db, { id: 'c1', projectId: 'p1', cancelRequested: 1, leaseOwner: 'worker-c' });
  addRun(db, { id: 's2', projectId: 'p2', leaseOwner: 'worker-d' });
  addRun(db, { id: 'q1', projectId: 'p1', status: 'queued', leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attempts: 0, updatedAt: '2026-12-21T08:00:00.000Z' });
  addRun(db, { id: 'done1', projectId: 'p1', status: 'completed', leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, attempts: 1, updatedAt: '2026-12-21T08:30:00.000Z' });
  const untouched = Object.fromEntries(['live1', 'c1', 's2', 'q1', 'done1'].map((id) => [id, runRow(db, id)]));

  const plan = svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'], actor: 'owner', reason: 'worker host restarted during release verification' });
  assert.equal(plan.status, 'planned'); assert.equal(plan.persisted, true); assert.match(plan.planId, /^hrp_/);
  assert.deepEqual(plan.actions, ['requeue_stale_leases']);
  assert.equal(plan.expiresAt, '2026-12-21T10:15:00.000Z');
  assert.match(plan.fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(plan.items.map((i) => i.runId), ['s1']);
  assert.equal(plan.items[0].attempts, 2);
  assert.deepEqual(plan.skipped.map((i) => [i.runId, i.reasonCode]), [['c1', 'cancel_requested']]);
  assert.equal(repairAuditCount(db), 1);
  assert.equal(svc.getRepairStatus(plan.planId).state, 'planned');

  const before = runRow(db, 's1');
  await assert.rejects(() => svc.applyRepair(plan.planId), /confirm: true/);
  await assert.rejects(() => svc.applyRepair(plan.planId, { confirm: 'yes' }), /confirm: true/);
  assert.deepEqual(runRow(db, 's1'), before);
  assert.equal(repairAuditCount(db), 1);

  const applied = await svc.applyRepair(plan.planId, { confirm: true, actor: 'owner', reason: 'confirmed worker-a is not running' });
  assert.equal(applied.status, 'completed'); assert.equal(applied.complete, true);
  assert.deepEqual(applied.counts, { planned: 1, executed: 1, skipped: 0, failed: 0, pending: 0 });
  assert.equal(applied.rollbackAvailable, true);
  assert.equal(applied.actor, 'owner');
  assert.equal(applied.outcomes[0].outcome, 'executed');
  assert.equal(applied.outcomes[0].before.leaseOwner, 'worker-a');
  assert.equal(applied.outcomes[0].after.status, 'queued');
  const requeued = runRow(db, 's1');
  assert.equal(requeued.status, 'queued'); assert.equal(requeued.lease_owner, null); assert.equal(requeued.lease_expires_at, null); assert.equal(requeued.heartbeat_at, null);
  assert.equal(requeued.attempts, 2); assert.equal(requeued.updated_at, FIXED);
  assert.equal(requeued.prompt_text, 'Stale release-engine run'); assert.equal(requeued.started_at, before.started_at);
  for (const [id, snapshot] of Object.entries(untouched)) assert.deepEqual(runRow(db, id), snapshot, `${id} must not change`);
  assert.equal(repairAuditCount(db, 'health.repair_apply'), 1);
  assert.equal(svc.getRepairStatus(plan.planId).state, 'completed');
  assert.equal(svc.getRepairStatus(plan.planId).outcome.status, 'completed');
  await assert.rejects(() => svc.applyRepair(plan.planId, { confirm: true }), /already been applied/);
  assert.equal(repairAuditCount(db, 'health.repair_apply'), 1);

  assert.throws(() => svc.rollbackRepair(plan.planId), /confirm: true/);
  clock.advance(60_000);
  const rolled = svc.rollbackRepair(plan.planId, { confirm: true, actor: 'owner', reason: 'restore for investigation' });
  assert.equal(rolled.status, 'completed');
  assert.deepEqual(rolled.counts, { planned: 1, rolledBack: 1, skipped: 0, failed: 0 });
  assert.equal(rolled.outcomes[0].outcome, 'rolled_back');
  const restored = runRow(db, 's1');
  assert.equal(restored.status, 'running'); assert.equal(restored.lease_owner, 'worker-a'); assert.equal(restored.lease_expires_at, STALE_AT);
  assert.equal(restored.heartbeat_at, '2026-12-21T08:55:00.000Z'); assert.equal(restored.attempts, 2);
  assert.equal(restored.updated_at, clock.iso()); assert.equal(restored.started_at, before.started_at); assert.equal(restored.prompt_text, 'Stale release-engine run');
  for (const [id, snapshot] of Object.entries(untouched)) assert.deepEqual(runRow(db, id), snapshot, `${id} must not change on rollback`);
  assert.throws(() => svc.rollbackRepair(plan.planId, { confirm: true }), /already been rolled back/);
  await assert.rejects(() => svc.applyRepair(plan.planId, { confirm: true }), /already been applied/);
  const status = svc.getRepairStatus(plan.planId);
  assert.equal(status.state, 'rolled_back'); assert.equal(status.rollback.status, 'completed'); assert.equal(status.result, null);

  const audit = svc.listRepairAudit();
  assert.deepEqual(audit.map((e) => e.action), ['health.repair_rollback', 'health.repair_apply', 'health.repair_plan']);
  assert.equal(svc.listRepairAudit({ projectId: 'p1' }).length, 3);
  assert.equal(svc.listRepairAudit({ projectId: 'p2' }).length, 0);
  assert.equal(svc.listRepairAudit({ limit: 1 }).length, 1);
  assert.throws(() => svc.listRepairAudit({ limit: 0 }), /limit must be an integer/);
  assert.throws(() => svc.listRepairAudit({ limit: 201 }), /limit must be an integer/);
  assert.equal(svc.listRepairAudit({ projectId: 'p1' })[0].payload.rolledBackAt, clock.iso());
});

test('Apply re-checks planned rows and skips anything that changed after planning', async () => {
  const h = repairHarness();
  addRun(h.db, { id: 's1' }); addRun(h.db, { id: 's2' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  assert.deepEqual(plan.items.map((i) => i.runId), ['s1', 's2']);
  h.db.prepare("UPDATE prompt_runs SET lease_owner = 'worker-new', lease_expires_at = ?, heartbeat_at = ?, updated_at = ? WHERE id = 's1'").run(FUTURE_AT, FIXED, FIXED);
  const beforeS1 = runRow(h.db, 's1');
  const applied = await h.svc.applyRepair(plan.planId, { confirm: true });
  assert.equal(applied.status, 'partial');
  assert.deepEqual(applied.counts, { planned: 2, executed: 1, skipped: 1, failed: 0, pending: 0 });
  const byId = Object.fromEntries(applied.outcomes.map((o) => [o.runId, o]));
  assert.equal(byId.s1.outcome, 'skipped'); assert.equal(byId.s1.reasonCode, 'lease_not_expired');
  assert.equal(byId.s2.outcome, 'executed');
  assert.deepEqual(runRow(h.db, 's1'), beforeS1);
  assert.equal(runRow(h.db, 's2').status, 'queued');
  const rolled = h.svc.rollbackRepair(plan.planId, { confirm: true });
  assert.equal(rolled.status, 'completed'); assert.equal(rolled.counts.rolledBack, 1);
  assert.deepEqual(runRow(h.db, 's1'), beforeS1);
  assert.equal(runRow(h.db, 's2').status, 'running'); assert.equal(runRow(h.db, 's2').lease_owner, 'worker-1');

  // A row whose attempts/updated_at changed after planning is never overwritten.
  const other = repairHarness();
  addRun(other.db, { id: 'r1' });
  const plan2 = other.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  other.db.prepare("UPDATE prompt_runs SET attempts = attempts + 1, updated_at = ? WHERE id = 'r1'").run(FIXED);
  const afterEdit = runRow(other.db, 'r1');
  const applied2 = await other.svc.applyRepair(plan2.planId, { confirm: true });
  assert.equal(applied2.status, 'no_changes');
  assert.equal(applied2.outcomes[0].reasonCode, 'row_changed_since_plan');
  assert.deepEqual(runRow(other.db, 'r1'), afterEdit);
  assert.equal(repairAuditCount(other.db, 'health.repair_apply'), 1);
  const rolled2 = other.svc.rollbackRepair(plan2.planId, { confirm: true });
  assert.equal(rolled2.status, 'no_changes'); assert.equal(rolled2.counts.rolledBack, 0);
  assert.deepEqual(runRow(other.db, 'r1'), afterEdit);
  assert.equal(other.svc.getRepairStatus(plan2.planId).state, 'rollback_no_changes');
});

test('Rollback will not overwrite a run claimed or edited after apply', async () => {
  const h = repairHarness();
  addRun(h.db, { id: 's1' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  await h.svc.applyRepair(plan.planId, { confirm: true });
  // Simulate the scheduler claiming the requeued row and issuing a new lease.
  const claimAt = '2026-12-21T10:01:00.000Z';
  h.db.prepare("UPDATE prompt_runs SET status = 'running', lease_owner = 'scheduler-2', lease_expires_at = ?, heartbeat_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = 's1'").run(FUTURE_AT, claimAt, claimAt);
  const claimed = runRow(h.db, 's1');
  const rollback = h.svc.rollbackRepair(plan.planId, { confirm: true });
  assert.equal(rollback.status, 'no_changes');
  assert.equal(rollback.outcomes[0].reasonCode, 'row_changed_since_apply');
  assert.deepEqual(runRow(h.db, 's1'), claimed);
  assert.equal(h.svc.getRepairStatus(plan.planId).state, 'rollback_no_changes');
  assert.equal(repairAuditCount(h.db, 'health.repair_rollback'), 1);
});

test('Expired, tampered and unknown plans are refused without writing', async () => {
  const h = repairHarness({ planTtlMs: 60_000 });
  addRun(h.db, { id: 's1' });
  const first = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  h.clock.advance(60_001);
  await assert.rejects(() => h.svc.applyRepair(first.planId, { confirm: true }), /repair plan has expired/);
  assert.equal(runRow(h.db, 's1').status, 'running');
  assert.equal(repairAuditCount(h.db, 'health.repair_apply'), 0);
  assert.equal(h.svc.getRepairStatus(first.planId).state, 'expired');
  assert.equal(h.svc.getRepairStatus(first.planId).expired, true);

  const second = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  const row = h.db.prepare('SELECT payload_json FROM audit_events WHERE id = ?').get(second.planId);
  const payload = JSON.parse(row.payload_json); payload.items[0].attempts = 99;
  h.db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), second.planId);
  await assert.rejects(() => h.svc.applyRepair(second.planId, { confirm: true }), /integrity check failed/);
  assert.equal(runRow(h.db, 's1').status, 'running');
  assert.equal(repairAuditCount(h.db, 'health.repair_apply'), 0);
  assert.throws(() => h.svc.getRepairStatus(second.planId), /integrity check failed/);

  await assert.rejects(() => h.svc.applyRepair('hrp_missing', { confirm: true }), /repair plan not found/);
  await assert.rejects(() => h.svc.applyRepair('not-a-plan', { confirm: true }), /planId must be a repair plan id/);
  assert.throws(() => h.svc.getRepairStatus('hrp_missing'), /repair plan not found/);
});

test('Repair planning and execution refuse a database whose integrity check is not ok', async () => {
  const h = repairHarness();
  addRun(h.db, { id: 's1' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  const guarded = {
    prepare(sql) {
      if (String(sql).trim() === 'PRAGMA integrity_check') return { get: () => ({ integrity_check: 'corrupt' }) };
      return h.db.prepare(sql);
    },
    exec(sql) { return h.db.exec(sql); },
  };
  const corruptSvc = new HealthService(guarded, { allowRepairs: true, now: h.clock.now });
  assert.throws(() => corruptSvc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] }), /database integrity check is corrupt; repairs are refused/);
  await assert.rejects(() => corruptSvc.applyRepair(plan.planId, { confirm: true }), /database integrity check is corrupt; repairs are refused/);
  assert.equal(runRow(h.db, 's1').status, 'running');
  assert.equal(repairAuditCount(h.db, 'health.repair_apply'), 0);
  assert.equal(repairAuditCount(h.db), 1);
});

test('Backup refresh requires a safe injected runner and verifies a fresh backup was recorded', async () => {
  const h = repairHarness();
  addBackup(h.db, { id: 'b_old', ts: '2026-12-13T10:00:00.000Z' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['refresh_backup'], actor: 'owner', reason: 'backup overdue' });
  assert.equal(plan.status, 'planned'); assert.equal(plan.persisted, true);
  assert.equal(plan.items.length, 1); assert.equal(plan.items[0].kind, 'refresh_backup');
  assert.equal(plan.items[0].previousBackupId, 'b_old'); assert.equal(plan.items[0].backupAgeDays, 8); assert.equal(plan.items[0].reasonCode, 'backup_stale');
  assert.equal(check(h.svc.diagnose(), 'backup').status, 'warning');

  await assert.rejects(() => h.svc.applyRepair(plan.planId), /confirm: true/);
  assert.equal(h.calls.length, 0);

  const applied = await h.svc.applyRepair(plan.planId, { confirm: true, actor: 'owner', reason: 'owner asked for a fresh backup' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].planId, plan.planId); assert.equal(h.calls[0].actor, 'owner'); assert.equal(h.calls[0].reason, 'owner asked for a fresh backup');
  assert.equal(h.calls[0].trigger, 'owner_explicit_repair'); assert.equal(h.calls[0].previousBackupId, 'b_old'); assert.equal(h.calls[0].projectId, 'p1');
  assert.equal(applied.status, 'completed'); assert.equal(applied.complete, true);
  assert.deepEqual(applied.counts, { planned: 1, executed: 1, skipped: 0, failed: 0, pending: 0 });
  assert.equal(applied.backupFreshAfter, true); assert.equal(applied.latestBackupAfter.id, 'b_auto_1');
  assert.equal(applied.rollbackAvailable, false);
  assert.equal(check(h.svc.diagnose(), 'backup').status, 'ok');
  const events = h.svc.listRepairAudit();
  assert.deepEqual(events.map((e) => e.action), ['health.repair_result', 'health.repair_apply', 'health.repair_plan']);
  assert.equal(events[1].payload.status, 'in_progress'); assert.equal(events[1].payload.complete, false);
  assert.equal(events[0].payload.status, 'completed'); assert.equal(events[0].payload.complete, true);
  const status = h.svc.getRepairStatus(plan.planId);
  assert.equal(status.state, 'completed'); assert.equal(status.outcome.backupFreshAfter, true);
  await assert.rejects(() => h.svc.applyRepair(plan.planId, { confirm: true }), /already been applied/);
  assert.equal(h.calls.length, 1);

  const rollback = h.svc.rollbackRepair(plan.planId, { confirm: true, actor: 'owner', reason: 'cleanup requested' });
  assert.equal(rollback.status, 'no_changes');
  assert.equal(rollback.outcomes[0].reasonCode, 'backup_rollback_not_supported');
  assert.equal(h.db.prepare("SELECT COUNT(*) c FROM backups WHERE status = 'completed'").get().c, 2);
  assert.ok(h.db.prepare("SELECT id FROM backups WHERE id = 'b_auto_1'").get());
  assert.equal(h.svc.getRepairStatus(plan.planId).state, 'rollback_no_changes');
  assert.throws(() => h.svc.rollbackRepair(plan.planId, { confirm: true }), /already been rolled back/);
});

test('Backup freshness boundary matches diagnose and fresh backups produce no plan', () => {
  const fresh = repairHarness();
  addBackup(fresh.db, { id: 'b_fresh', ts: '2026-12-14T10:00:00.000Z' }); // exactly 7 days old at FIXED
  assert.equal(check(fresh.svc.diagnose(), 'backup').status, 'ok');
  const plan = fresh.svc.planRepair({ actions: ['refresh_backup'] });
  assert.equal(plan.status, 'no_op'); assert.equal(plan.persisted, false); assert.equal(plan.items.length, 0);
  assert.equal(plan.skipped[0].reasonCode, 'backup_fresh');
  assert.equal(fresh.calls.length, 0);
  assert.equal(repairAuditCount(fresh.db), 0);
});

test('Backup runner failure or an unrecorded backup is reported honestly, never as repaired', async () => {
  const failing = repairHarness({ backupRunner: async () => { throw new Error('synthetic backup failure: disk full'); } });
  const p1 = failing.svc.planRepair({ projectId: 'p1', actions: ['refresh_backup'] });
  const r1 = await failing.svc.applyRepair(p1.planId, { confirm: true });
  assert.equal(r1.status, 'failed'); assert.equal(r1.backupFreshAfter, false);
  assert.deepEqual(r1.counts, { planned: 1, executed: 0, skipped: 0, failed: 1, pending: 0 });
  assert.equal(r1.outcomes[0].reasonCode, 'backup_runner_failed');
  assert.match(r1.outcomes[0].error, /synthetic backup failure: disk full/);
  assert.equal(check(failing.svc.diagnose(), 'backup').status, 'warning');
  assert.equal(failing.svc.listRepairAudit()[0].payload.status, 'failed');

  let calls = 0;
  const silent = repairHarness({ backupRunner: async () => { calls += 1; return { id: 'not-recorded' }; } });
  const p2 = silent.svc.planRepair({ projectId: 'p1', actions: ['refresh_backup'] });
  const r2 = await silent.svc.applyRepair(p2.planId, { confirm: true });
  assert.equal(calls, 1);
  assert.equal(r2.status, 'failed'); assert.equal(r2.backupFreshAfter, false);
  assert.equal(r2.outcomes[0].reasonCode, 'backup_not_fresh_after_runner');
  assert.equal(r2.outcomes[0].result.id, 'not-recorded');
  assert.equal(check(silent.svc.diagnose(), 'backup').status, 'warning');
  assert.equal(silent.svc.listRepairAudit()[0].payload.status, 'failed');
});

test('A mixed lease + backup plan runs both, and rollback reverts only the lease change', async () => {
  const h = repairHarness();
  addBackup(h.db, { id: 'b_old', ts: '2026-12-01T10:00:00.000Z' });
  addRun(h.db, { id: 's1' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['refresh_backup', 'requeue_stale_leases'], actor: 'owner', reason: 'overdue backup and dead worker' });
  assert.deepEqual(plan.actions, ['requeue_stale_leases', 'refresh_backup']);
  assert.deepEqual(plan.items.map((i) => i.kind), ['requeue_stale_lease', 'refresh_backup']);
  const before = runRow(h.db, 's1');
  const applied = await h.svc.applyRepair(plan.planId, { confirm: true });
  assert.equal(applied.status, 'completed');
  assert.deepEqual(applied.counts, { planned: 2, executed: 2, skipped: 0, failed: 0, pending: 0 });
  assert.equal(applied.backupFreshAfter, true); assert.equal(applied.rollbackAvailable, true);
  assert.equal(runRow(h.db, 's1').status, 'queued');
  assert.equal(h.calls.length, 1);
  assert.equal(check(h.svc.diagnose(), 'backup').status, 'ok');

  const rollback = h.svc.rollbackRepair(plan.planId, { confirm: true, actor: 'owner', reason: 'rollback lease only' });
  assert.equal(rollback.status, 'partial');
  assert.deepEqual(rollback.counts, { planned: 2, rolledBack: 1, skipped: 1, failed: 0 });
  const byKind = Object.fromEntries(rollback.outcomes.map((o) => [o.kind, o]));
  assert.equal(byKind.requeue_stale_lease.outcome, 'rolled_back');
  assert.equal(byKind.refresh_backup.reasonCode, 'backup_rollback_not_supported');
  const restored = runRow(h.db, 's1');
  assert.equal(restored.status, 'running'); assert.equal(restored.lease_owner, before.lease_owner); assert.equal(restored.lease_expires_at, before.lease_expires_at);
  assert.equal(h.db.prepare('SELECT COUNT(*) c FROM backups').get().c, 2);
  assert.equal(h.svc.getRepairStatus(plan.planId).state, 'rolled_back_partial');
});

test('A backup runner failure keeps the completed lease requeue auditable and rollback-capable', async () => {
  const h = repairHarness({ backupRunner: async () => { throw new Error('offline backup target'); } });
  addRun(h.db, { id: 's1' });
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases', 'refresh_backup'] });
  const applied = await h.svc.applyRepair(plan.planId, { confirm: true });
  assert.equal(applied.status, 'partial');
  assert.deepEqual(applied.counts, { planned: 2, executed: 1, skipped: 0, failed: 1, pending: 0 });
  assert.equal(applied.backupFreshAfter, false);
  assert.equal(applied.rollbackAvailable, true);
  assert.equal(applied.outcomes.find((o) => o.kind === 'requeue_stale_lease').outcome, 'executed');
  assert.equal(applied.outcomes.find((o) => o.kind === 'refresh_backup').reasonCode, 'backup_runner_failed');
  assert.equal(runRow(h.db, 's1').status, 'queued');
  assert.equal(h.svc.getRepairStatus(plan.planId).state, 'partial');

  const rollback = h.svc.rollbackRepair(plan.planId, { confirm: true });
  assert.equal(rollback.status, 'completed');
  assert.deepEqual(rollback.counts, { planned: 1, rolledBack: 1, skipped: 0, failed: 0 });
  assert.equal(runRow(h.db, 's1').status, 'running');
});

test('Lease repair handles legacy runs whose updated_at is null', async () => {
  const h = repairHarness();
  addRun(h.db, { id: 'legacy' });
  h.db.prepare("UPDATE prompt_runs SET updated_at = NULL WHERE id = 'legacy'").run();
  const plan = h.svc.planRepair({ projectId: 'p1', actions: ['requeue_stale_leases'] });
  assert.equal(plan.items[0].updatedAt, null);
  const applied = await h.svc.applyRepair(plan.planId, { confirm: true });
  assert.equal(applied.status, 'completed');
  assert.equal(runRow(h.db, 'legacy').status, 'queued');
  const rollback = h.svc.rollbackRepair(plan.planId, { confirm: true });
  assert.equal(rollback.status, 'completed');
  assert.equal(runRow(h.db, 'legacy').status, 'running');
});
