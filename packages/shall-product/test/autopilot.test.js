import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { AutopilotService, DEFAULT_AUTOPILOT_CONFIG } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Autopilot project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('p1','p1','Implement booking','Booking prompt','completed','execute')").run();
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode,error) VALUES ('pfailed','p1','Failing prompt','Failed prompt','failed','execute','Synthetic failure')").run();
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('p2','p1','No definition prompt','Bare prompt','completed','execute')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('c1','p1','p1','Pending criterion',100,100,'pending')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status,evidence,verified_by) VALUES ('c2','p1','p1','Verified criterion',100,100,'verified','proof','reviewer')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('c3','p1','p1','Failed criterion',100,100,'failed')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('r1','p1','p1','R1','Pending requirement','pending')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status,tests_json) VALUES ('r2','p1','p1','R2','Implemented no tests','implemented','[]')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status,tests_json) VALUES ('r3','p1','p1','R3','Tested but not verified','tested','[\"test-a\"]')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status,evidence,verified_by) VALUES ('r4','p1','p1','R4','Verified requirement','verified','proof','reviewer')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('r5','p1','p1','R5','Superseded requirement','superseded')").run();
  return db;
}

test('autopilot finds exact requirement/criteria gaps without duplicate histories', () => {
  const svc = new AutopilotService(setup());
  const run = svc.analyze({ promptId: 'p1' });
  assert.equal(run.scope, 'prompt'); assert.equal(run.status, 'open'); assert.equal(run.gapCount, 5);
  const types = run.gaps.map((g) => `${g.sourceType}:${g.gapType}`).sort();
  assert.deepEqual(types, ['acceptance_criterion:criterion_failed','acceptance_criterion:criterion_pending','prompt_requirement:missing_tests','prompt_requirement:unimplemented_requirement','prompt_requirement:unverified_requirement']);
  assert.equal(run.gaps.some((g) => g.sourceId === 'c2'), false, 'verified criterion with evidence is not a gap');
  assert.equal(run.gaps.some((g) => g.sourceId === 'r4'), false, 'verified requirement is not a gap');
  assert.equal(run.gaps.some((g) => g.sourceId === 'r5'), false, 'superseded requirement is not a gap');
  assert.equal(run.config.maxSpendUsd, 0);
  const projectRun = svc.analyze({ projectId: 'p1' });
  assert.equal(projectRun.scope, 'project');
  assert.ok(projectRun.gaps.some((g) => g.gapType === 'prompt_failed'));
  assert.ok(projectRun.gaps.some((g) => g.gapType === 'missing_acceptance_definition'));
  assert.equal(svc.list({ projectId: 'p1' }).length, 2);
  assert.equal(svc.list({ projectId: 'p2' }).length, 0);
});

test('autopilot correction loop is evidence-gated and stops at configured limits', () => {
  const svc = new AutopilotService(setup());
  const run = svc.analyze({ promptId: 'p1', config: { maxCorrectionCycles: 2, maxDurationMinutes: 30 } });
  const gap = run.gaps[0];
  assert.throws(() => svc.updateGap(gap.id, { status: 'corrected' }), /corrective prompt id/);
  assert.throws(() => svc.updateGap(gap.id, { status: 'verified' }), /requires evidence/);
  const corrected = svc.updateGap(gap.id, { status: 'corrected', correctivePromptId: 'p1' });
  assert.equal(corrected.status, 'corrected'); assert.equal(svc.getRun(run.id).status, 'verifying');
  const verified = svc.updateGap(gap.id, { status: 'verified', evidence: 'Corrected work independently verified' });
  assert.equal(verified.status, 'verified');
  const plan = svc.plan(run.id);
  assert.equal(plan.correctivePlan.executionStatus, 'plan_only_not_executed');
  assert.equal(plan.correctivePlan.maxSpendUsd, 0);
  assert.equal(plan.correctivePlan.maxCorrectionCycles, 2);
  assert.equal(plan.correctivePlan.independentVerificationRequired, true);
  assert.throws(() => svc.analyze({ promptId: 'p1', config: { maxSpendUsd: 5 } }), /cannot authorize additional spending/);
  assert.throws(() => svc.analyze({ promptId: 'p1', config: { maxCorrectionCycles: 99 } }), /maxCorrectionCycles/);
  assert.throws(() => svc.stopRun(run.id), /reason/);
  const stopped = svc.stopRun(run.id, { reason: 'Owner stopped synthetic autopilot' });
  assert.equal(stopped.status, 'stopped');
  assert.throws(() => svc.updateGap(gap.id, { status: 'open' }), /stopped/);
  assert.deepEqual(DEFAULT_AUTOPILOT_CONFIG, { maxCorrectionCycles: 2, maxDurationMinutes: 60, maxSpendUsd: 0, requiredImprovementPercent: 10, repeatedFailureThreshold: 2 });
  assert.throws(() => svc.analyze({ promptId: 'p1', projectId: 'p2' }), /explicit project/);
});
