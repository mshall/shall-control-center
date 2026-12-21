import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { SessionHandoffService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Handoff project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode,priority,error,steps_json) VALUES ('pr1','p1','Continue the approved booking implementation','Booking handoff','blocked','execute','high','Synthetic blocker','[{\"step\":\"Inspect\"}]')").run();
  db.prepare("INSERT INTO prompt_revisions (id,prompt_id,version,title,prompt_text,changed_by) VALUES ('rev1','pr1',1,'Booking handoff','Continue the approved booking implementation','owner')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status,tests_json,evidence) VALUES ('r1','pr1','p1','R1','Booking persists','implemented','[\"booking-test\"]','Synthetic test log')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('ac1','pr1','p1','Conflict prevented',100,100,'pending')").run();
  db.prepare("INSERT INTO action_items (id,project_id,prompt_id,title,kind,status) VALUES ('ai1','p1','pr1','Approve production step','approval','open')").run();
  db.prepare("INSERT INTO verification_runs (id,project_id,prompt_id,title,status,reviewer) VALUES ('vr1','p1','pr1','Independent QA','open','reviewer')").run();
  return db;
}

test('session handoff package is versioned, project-scoped, explicit and never grants permission', () => {
  const svc = new SessionHandoffService(setup());
  const h = svc.create({ projectId: 'p1', promptId: 'pr1', targetAgent: 'deepseek', targetProvider: 'deepseek', exclusions: 'Production operations', dataClassification: 'project_confidential', resourceBudget: { maxSpendUsd: 0, maxDurationMinutes: 30 } });
  assert.equal(h.version, 1); assert.equal(h.status, 'ready'); assert.equal(h.package.schemaVersion, 1);
  assert.equal(h.package.objective, 'Booking handoff'); assert.equal(h.package.ownerInstructions, 'Continue the approved booking implementation');
  assert.equal(h.package.requirements.length, 1); assert.equal(h.package.acceptanceCriteria.length, 1);
  assert.equal(h.package.outstandingWork.acceptanceCriteria.length, 1); assert.equal(h.package.outstandingWork.requirements.length, 1);
  assert.equal(h.package.outstandingWork.actionItems[0].title, 'Approve production step');
  assert.equal(h.package.permissions.authorizationGranted, false); assert.match(h.package.permissions.note, /separately authorized/);
  assert.ok(h.package.excludedByPolicy.includes('hidden provider reasoning')); assert.ok(h.package.excludedByPolicy.includes('secrets and credentials'));
  assert.equal(h.package.resourceBudget.maxSpendUsd, 0); assert.equal(h.package.exclusions, 'Production operations');
  assert.equal(h.package.failedAttempts[0].error, 'Synthetic blocker');
  assert.equal(h.package.nextRecommendedAction, 'Resolve owner action: Approve production step');
  assert.equal(h.packageHashValid, true); assert.equal(svc.verify(h.id).valid, true);
  const h2 = svc.create({ projectId: 'p1', promptId: 'pr1', exclusions: 'Unrelated projects' });
  assert.equal(h2.version, 2); assert.equal(svc.list({ projectId: 'p1', promptId: 'pr1' }).length, 2);
  assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.create({ projectId: 'p1', promptId: 'missing' }), /prompt not found/);
  assert.throws(() => svc.create({ projectId: 'p1', resourceBudget: { maxSpendUsd: 10 } }), /cannot authorize additional spending/);
  assert.throws(() => svc.create({ projectId: 'p1', dataClassification: 'public' }), /dataClassification/);
});

test('handoff ownership claim/revoke and tamper-evident verification', () => {
  const db = setup(); const svc = new SessionHandoffService(db);
  const h = svc.create({ projectId: 'p1', promptId: 'pr1', targetAgent: 'deepseek' });
  assert.throws(() => svc.assertOwner(h.id, { agent: 'deepseek' }), /status is ready|not claimed/);
  assert.throws(() => svc.claim(h.id, { agent: 'other-agent' }), /reserved for deepseek/);
  const claimed = svc.claim(h.id, { agent: 'deepseek', provider: 'deepseek' });
  assert.equal(claimed.status, 'claimed'); assert.equal(claimed.targetAgent, 'deepseek');
  assert.deepEqual(svc.assertOwner(h.id, { agent: 'deepseek' }).valid, true);
  assert.throws(() => svc.assertOwner(h.id, { agent: 'other-agent' }), /does not hold execution ownership/);
  assert.throws(() => svc.claim(h.id, { agent: 'deepseek' }), /only a ready package/);
  assert.throws(() => svc.revoke(h.id), /reason/);
  const revoked = svc.revoke(h.id, { reason: 'Synthetic provider became unavailable' });
  assert.equal(revoked.status, 'revoked');
  assert.throws(() => svc.assertOwner(h.id, { agent: 'deepseek' }), /execution ownership is not claimed/);
  const events = svc.events(h.id);
  assert.deepEqual(events.map((e) => e.type), ['created','claimed','revoked']);
  db.prepare('UPDATE handoff_packages SET package_json = ? WHERE id = ?').run('{"schemaVersion":1,"tampered":true}', h.id);
  const verified = svc.verify(h.id);
  assert.equal(verified.valid, false); assert.equal(verified.actualHash === verified.expectedHash, false);
  assert.equal(svc.get(h.id).packageHashValid, false);
});
