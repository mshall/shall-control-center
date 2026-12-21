import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ProactiveService, ProactiveScanScheduler, ActionCenterService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,priority,error,mode) VALUES ('failed1','p1','Failed prompt','Failed work','failed','high','Synthetic failure','execute')").run();
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('completed1','p1','Completed prompt','Completed unverified','completed','plan')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('ac1','completed1','p1','Must be verified',100,100,'pending')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('req1','completed1','p1','R1','Requirement with no tests','implemented')").run();
  db.prepare("INSERT INTO verification_runs (id,project_id,prompt_id,title,status,reviewer) VALUES ('vr1','p1','completed1','QA run','open','reviewer')").run();
  db.prepare("INSERT INTO verification_findings (id,run_id,severity,title,reproducible_evidence,status) VALUES ('vf1','vr1','high','Broken journey','Synthetic reproduction','open')").run();
  db.prepare("INSERT INTO objectives (id,project_id,title,status,deadline) VALUES ('obj1','p1','Overdue launch','active','2020-01-01')").run();
  return db;
}

test('proactive scan detects deduplicated findings with evidence and does not spam', () => {
  const db = setup(); const svc = new ProactiveService(db);
  const first = svc.scan({ projectId: 'p1' });
  assert.ok(first.created >= 5);
  const categories = new Set(svc.list({ projectId: 'p1', status: 'open' }).map((f) => f.category));
  for (const category of ['execution_blocked','unverified_completion','missing_tests','verification_finding_open','objective_overdue']) assert.ok(categories.has(category), 'missing category ' + category);
  const count = svc.list({ projectId: 'p1', status: 'all' }).length;
  const second = svc.scan({ projectId: 'p1' });
  assert.equal(second.created, 0, 'rescan must not duplicate findings');
  assert.equal(svc.list({ projectId: 'p1', status: 'all' }).length, count);
  const blocked = svc.list({ projectId: 'p1', status: 'open', category: 'execution_blocked' })[0];
  assert.equal(blocked.evidence[0].type, 'prompt_run');
  assert.equal(blocked.severity, 'high');
  assert.equal(svc.list({ projectId: 'p2', status: 'all' }).length, 0, 'findings stay project-scoped');
});

test('proactive finding actions: dismiss, snooze, resolve evidence, reopen and response policy', () => {
  const db = setup(); const svc = new ProactiveService(db);
  svc.scan({ projectId: 'p1' });
  const finding = svc.list({ projectId: 'p1', status: 'open' })[0];
  assert.equal(svc.act(finding.id, { action: 'dismiss' }).status, 'dismissed');
  assert.equal(svc.act(finding.id, { action: 'reopen' }).status, 'open');
  assert.throws(() => svc.act(finding.id, { action: 'snooze', until: '2020-01-01T00:00:00Z' }), /future ISO/);
  const until = new Date(Date.now() + 3600_000).toISOString();
  assert.equal(svc.act(finding.id, { action: 'snooze', until }).status, 'snoozed');
  assert.throws(() => svc.act(finding.id, { action: 'resolve' }), /resolution evidence/);
  assert.equal(svc.act(finding.id, { action: 'resolve', evidence: 'Verified fix in test log' }).status, 'resolved');
  assert.equal(svc.act(finding.id, { action: 'reopen' }).status, 'open');
  assert.throws(() => svc.setPolicy(finding.id, 'auto_everything'), /policy must be one of/);
  const actions = new ActionCenterService(db); const action = actions.create({ projectId: 'p1', title: 'Review synthetic finding', kind: 'review' }); const linked = svc.linkFindingAction(finding.id, action.id); assert.equal(linked.actionItemId, action.id); assert.equal(linked.actionItem.status, 'open'); assert.equal(linked.actionItem.title, 'Review synthetic finding'); assert.throws(() => svc.linkFindingAction(finding.id, 'act_other'), /already linked/);
  actions.resolve(action.id, { status: 'resolved', resolution: { note: 'checked' }, resolvedBy: 'u1' }); assert.equal(svc.get(finding.id).actionItem.status, 'resolved'); assert.equal(svc.get(finding.id).actionItem.resolution.note, 'checked');
  const inactive = svc.list({ projectId: 'p1', status: 'open' }).find((f) => f.id !== finding.id && !f.actionItemId); assert.ok(inactive); svc.act(inactive.id, { action: 'dismiss' }); assert.throws(() => svc.linkFindingAction(inactive.id, 'act_other'), /only active findings/);
  assert.equal(svc.setPolicy(finding.id, 'recommend').responsePolicy, 'recommend');
  assert.equal(svc.summary({ projectId: 'p1' }).active >= 1, true);
});

test('proactive scan auto-resolves findings when the condition is fixed', () => {
  const db = setup(); const svc = new ProactiveService(db); const actions = new ActionCenterService(db);
  svc.scan({ projectId: 'p1' });
  const unhealthy = svc.list({ projectId: 'p1', status: 'open', category: 'execution_blocked' })[0];
  const action = actions.create({ projectId: 'p1', title: 'Review auto-resolve finding', kind: 'review' }); svc.linkFindingAction(unhealthy.id, action.id);
  db.prepare("UPDATE prompt_runs SET status='completed', error=NULL WHERE id='failed1'").run();
  const rescan = svc.scan({ projectId: 'p1' });
  assert.ok(rescan.resolved >= 1);
  const after = svc.get(unhealthy.id);
  assert.equal(after.status, 'resolved');
  assert.match(after.resolutionEvidence, /no longer detected/);
  const closed = actions.get(action.id); assert.equal(closed.status, 'resolved'); assert.equal(closed.resolvedBy, 'proactive_scan'); assert.match(closed.resolution.note, /no longer detected/); assert.equal(after.actionItem.status, 'resolved');
});


test('proactive scan scheduler persists completed/failed runs and can run/stop background ticks', async () => {
  const db = setup(); const svc = new ProactiveService(db); let clock = new Date('2026-12-21T00:00:00.000Z');
  const scheduler = new ProactiveScanScheduler({ service: svc, db, intervalMs: 20, now: () => clock });
  const first = await scheduler.runOnce(); assert.equal(first.status, 'completed'); assert.ok(first.created >= 1); assert.equal(scheduler.status().last.status, 'completed'); assert.equal(scheduler.status().recent.length, 1); assert.equal(scheduler.status().enabled, false);
  clock = new Date('2026-12-21T00:01:00.000Z'); const second = await scheduler.runOnce(); assert.equal(second.status, 'completed'); assert.equal(scheduler.status().recent.length, 2);
  const manual = await scheduler.runOnce({ trigger: 'manual', projectId: 'p1' }); assert.equal(manual.trigger, 'manual'); assert.equal(manual.projectId, 'p1'); assert.equal(scheduler.status().recent.length, 3);
  scheduler.start(); assert.equal(scheduler.status().enabled, true); await new Promise((resolve) => setTimeout(resolve, 85)); scheduler.stop(); assert.equal(scheduler.status().enabled, false); assert.ok(scheduler.status().recent.length >= 4);
  scheduler.configure({ enabled: false, intervalMs: 75 }); assert.equal(scheduler.status().enabled, false); assert.equal(scheduler.status().intervalMs, 75); assert.throws(() => scheduler.configure({ intervalMs: 10 }), /between 50 and 86400000/);
  scheduler.configure({ enabled: true, intervalMs: 50 }); assert.equal(scheduler.status().enabled, true); scheduler.stop(); assert.equal(scheduler.status().enabled, false);
  const bad = new ProactiveScanScheduler({ service: { scan() { throw new Error('synthetic scan down'); } }, db, intervalMs: 1000 }); const failed = await bad.runOnce(); assert.equal(failed.status, 'failed'); assert.match(failed.error, /synthetic scan down/); assert.equal(bad.status().last.status, 'failed');
});
