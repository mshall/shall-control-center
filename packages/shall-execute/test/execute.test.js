import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { PolicyEngine } from '@shall/shall-policy';
import { ExecutionService } from '../src/index.js';

function setup({ authenticated = true, unattended = true } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
  const repo = mkdtempSync(join(tmpdir(), 'shall-exec-unit-'));
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
              VALUES ('r1','p1','local','fixture','local://fixture','main',?)`).run(repo);
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description) VALUES ('wi1','p1','task','Add health dashboard','Implement a health dashboard endpoint.')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description) VALUES ('wi2','p1','task','Leak','Use key AKIA1234567890ABCDEF in the config')").run();
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json) VALUES ('prv','u1','codex','Codex',?,?)")
    .run(authenticated ? 'authenticated' : 'not_authenticated', JSON.stringify({ unattendedEligible: unattended }));
  const policy = new PolicyEngine(db);
  return { db, policy, repo };
}

const okRunner = async () => ({ output: 'implementation done', exitCode: 0, durationMs: 1234 });
const failRunner = async () => ({ output: 'boom', exitCode: 1, durationMs: 50 });

test('happy path: dispatch passes all gates, checkpoint recorded with evidence', async () => {
  const { db, policy } = setup();
  const svc = new ExecutionService(db, policy, okRunner);
  const r = await svc.dispatch({ workItemId: 'wi1' });
  assert.equal(r.status, 'completed');
  assert.equal(r.verified, false);
  assert.equal(r.verification, 'unverified');
  assert.equal(r.outputHash.length, 64);
  const cp = db.prepare('SELECT * FROM checkpoints WHERE work_item_id=?').all('wi1');
  assert.equal(cp.length, 1);
  assert.equal(cp[0].status, 'unverified');
  assert.equal(cp[0].summary_json.includes('"projectId":"p1"'), true);
  const audits = db.prepare("SELECT action FROM audit_events WHERE action LIKE 'execution.%'").all();
  assert.deepEqual(audits.map((a) => a.action), ['execution.dispatched', 'execution.completed']);
});

test('classification gate: RESTRICTED content is never dispatched', async () => {
  const { db, policy } = setup();
  const svc = new ExecutionService(db, policy, okRunner);
  const r = await svc.dispatch({ workItemId: 'wi2' }); // contains an AWS key
  assert.equal(r.status, 'blocked');
  assert.equal(r.dataClass, 'RESTRICTED');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='execution.blocked_classification'").get().c, 1);
});

test('provider gate: unauthenticated provider blocks dispatch', async () => {
  const { db, policy } = setup({ authenticated: false });
  const svc = new ExecutionService(db, policy, okRunner);
  const r = await svc.dispatch({ workItemId: 'wi1' });
  assert.equal(r.status, 'blocked');
  assert.match(r.reason, /not authenticated/);
});

test('provider gate: no verified unattended eligibility blocks dispatch (spec §40)', async () => {
  const { db, policy } = setup({ unattended: false });
  const svc = new ExecutionService(db, policy, okRunner);
  const r = await svc.dispatch({ workItemId: 'wi1' });
  assert.equal(r.status, 'blocked');
  assert.match(r.reason, /unattended-execution eligibility/);
});

test('spending gate: paid categories wait, never auto-fallback', async () => {
  const { db, policy } = setup();
  const svc = new ExecutionService(db, policy, okRunner);
  const r = await svc.dispatch({ workItemId: 'wi1', category: 'C', channel: 'paid_api' });
  assert.equal(r.status, 'waiting_for_authorized_execution_capacity');
});

test('failed provider runs are recorded as failed checkpoints, not hidden', async () => {
  const { db, policy } = setup();
  const svc = new ExecutionService(db, policy, failRunner);
  const r = await svc.dispatch({ workItemId: 'wi1' });
  assert.equal(r.status, 'failed');
  assert.equal(db.prepare("SELECT status FROM checkpoints WHERE work_item_id='wi1'").get().status, 'failed');
});
