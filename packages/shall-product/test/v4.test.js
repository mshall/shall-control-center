import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  TraceabilityService, ObjectiveService, VerificationService, InboxService, ActionCenterService,
} from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('pr1','p1','Build traceability','Traceability task','completed','plan')").run();
  return db;
}

test('traceability: requirements map to versions, implementation, tests and independent verification', () => {
  const db = setup(); const svc = new TraceabilityService(db);
  const added = svc.addRequirements('pr1', { projectId: 'p1', requirements: [
    { key: 'R1', wording: 'Prompt must become a versioned requirement', humanReadable: 'Versioned prompt' },
    { key: 'R2', wording: 'Every requirement must have test evidence' },
  ] });
  assert.equal(added.length, 2); assert.equal(added[0].sourceVersion, 1);
  assert.throws(() => svc.update(added[0].id, { status: 'verified', evidence: 'evidence only' }), /verifiedBy/);
  assert.throws(() => svc.update(added[0].id, { status: 'tested', evidence: '', tests: [] }), /tests or evidence/);
  const implemented = svc.update(added[0].id, { status: 'implemented', assignedAgent: 'synthetic-builder', files: ['src/a.js'] });
  assert.equal(implemented.status, 'implemented'); assert.deepEqual(implemented.files, ['src/a.js']);
  let m = svc.matrix({ projectId: 'p1', promptId: 'pr1' });
  assert.equal(m.counts.total, 2); assert.equal(m.counts.implemented, 1); assert.equal(m.missingTests.length, 1);
  const verified = svc.update(added[0].id, { status: 'verified', evidence: 'Commit + test log', tests: ['traceability-test'], verifiedBy: 'independent-reviewer', commits: ['abc1234'] });
  assert.equal(verified.status, 'verified'); assert.ok(verified.verifiedAt);
  assert.equal(svc.matrix({ projectId: 'p1' }).unverified.length, 1);
  assert.throws(() => svc.addRequirements('pr1', { projectId: 'p1', requirements: [{ key: 'R1', wording: 'duplicate' }] }), /duplicate requirement key/);
  assert.throws(() => svc.update(added[1].id, { projectId: 'p2', status: 'blocked' }), /not found/);
});

test('objectives: scope, exclusions, success criteria and evidence-gated milestones', () => {
  const svc = new ObjectiveService(setup());
  const o = svc.create({ projectId: 'p1', title: 'Commercial launch readiness', businessJustification: 'Synthetic objective', scope: 'Authorized project only', exclusions: 'Production operations', successCriteria: ['Verified launch checklist'], dependencies: ['owner approval'], budget: '$0 additional', deadline: '2026-12-31' });
  assert.equal(o.status, 'draft'); assert.deepEqual(o.exclusions, 'Production operations');
  assert.equal(o.successCriteria.length, 1);
  assert.equal(svc.update(o.id, { status: 'active' }).status, 'active');
  const withMs = svc.addMilestone(o.id, { title: 'Independent verification', dueAt: '2026-12-20' });
  assert.equal(withMs.milestones.length, 1);
  const ms = withMs.milestones[0];
  assert.equal(svc.updateMilestone(ms.id, { status: 'in_progress' }).milestones[0].status, 'in_progress');
  assert.throws(() => svc.updateMilestone(ms.id, { status: 'done' }), /evidence/);
  assert.equal(svc.updateMilestone(ms.id, { status: 'done', evidence: 'Verified test log' }).milestones[0].status, 'done');
  assert.throws(() => svc.update(o.id, { status: 'completed' }), /evidence/);
  assert.equal(svc.update(o.id, { status: 'completed', evidence: 'All success criteria verified' }).status, 'completed');
});

test('verification: findings need reproducible evidence, fixes need corrective work, completion needs independence', () => {
  const db = setup(); const svc = new VerificationService(db);
  const run = svc.createRun({ projectId: 'p1', promptId: 'pr1', title: 'Independent QA of traceability', reviewer: 'independent-reviewer' });
  assert.equal(run.status, 'open'); assert.equal(run.independenceConfirmed, false);
  assert.throws(() => svc.completeRun(run.id, {}), /independence confirmation/);
  assert.throws(() => svc.addFinding(run.id, { title: 'Missing evidence', severity: 'high' }), /reproducible evidence/);
  const f = svc.addFinding(run.id, { title: 'Missing evidence gate', severity: 'high', reproducibleEvidence: 'POST verified without evidence returned 200; expected 400' });
  assert.equal(svc.getRun(run.id).openFindings, 1);
  assert.throws(() => svc.completeRun(run.id, { reviewer: 'independent-reviewer', independenceConfirmed: true }), /open finding/);
  assert.throws(() => svc.updateFinding(f.id, { status: 'fixed' }), /corrective prompt/);
  const fixed = svc.updateFinding(f.id, { status: 'fixed', correctivePromptId: 'pr1' });
  assert.equal(fixed.status, 'fixed');
  assert.throws(() => svc.completeRun(run.id, { reviewer: 'independent-reviewer', independenceConfirmed: true }), /open finding/);
  svc.updateFinding(f.id, { status: 'verified' });
  const done = svc.completeRun(run.id, { reviewer: 'independent-reviewer', independenceConfirmed: true, summary: 'No open findings' });
  assert.equal(done.status, 'completed'); assert.equal(done.openFindings, 0);
  const readiness = svc.readiness({ projectId: 'p1' });
  assert.equal(readiness.ready, true); assert.deepEqual(readiness.reasons, []);
  assert.equal(readiness.metrics.findingsVerified, 1);
  assert.match(readiness.evidencePolicy, /no arbitrary score/);
});

test('universal inbox aggregates action items and pending approvals without duplicating stores', () => {
  const db = setup();
  const actions = new ActionCenterService(db);
  actions.create({ projectId: 'p1', promptId: 'pr1', title: 'Clarify scope', kind: 'clarification', detail: 'Needs owner' });
  const p = db.prepare("INSERT INTO approvals (id,kind,scope,scope_id,payload_hash,status,requested_by,expires_at) VALUES ('ap1','deploy_test','project','p1','hash','pending','synthetic-agent',?)").run(new Date(Date.now() + 3600_000).toISOString());
  assert.ok(p.changes === 1);
  const inbox = new InboxService(db, actions).list({ projectId: 'p1' });
  assert.equal(inbox.counts.open, 2); assert.equal(inbox.counts.actions, 1); assert.equal(inbox.counts.approvals, 1);
  assert.equal(inbox.items.find((i) => i.source === 'approval').resolutionEndpoint, '/api/v1/approvals/ap1/decide');
  assert.equal(new InboxService(db, actions).list({ projectId: 'p2' }).counts.open, 0);
});
