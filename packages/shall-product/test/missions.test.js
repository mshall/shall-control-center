import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { MissionService, ObjectiveService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const baseMission = () => ({
  projectId: 'p1', title: 'Commercial launch readiness', businessJustification: 'Synthetic objective',
  scope: 'Authorized product and tests', exclusions: 'Production operations and unrelated projects',
  successCriteria: ['Independent verification complete'], baseline: 'Prototype only', currentState: 'In progress',
  targetState: 'Launch criteria verified', autonomyLevel: 'L2', workforce: ['independent-reviewer'],
  authorizedWorkspaces: ['w1'], authorizedRepositories: ['synthetic-repo'], riskAppetite: 'low',
  verificationPolicy: 'Independent verification required', stopConditions: 'Owner denies further scope; spend > $0',
  escalationPolicy: 'Ask owner before production actions', resourceLimits: { maxCorrectionCycles: 2, maxSpendUsd: 0 },
  budget: '$0 additional', deadline: '2026-12-31',
});

test('mission create stores bounded fields and creation history over the objective register', () => {
  const db = setup(); const svc = new MissionService(db);
  const m = svc.create(baseMission());
  assert.equal(m.missionStatus, 'draft'); assert.equal(m.autonomyLevel, 'L2'); assert.deepEqual(m.workforce, ['independent-reviewer']);
  assert.deepEqual(m.resourceLimits, { maxCorrectionCycles: 2, maxSpendUsd: 0 });
  assert.equal(m.exclusions, 'Production operations and unrelated projects');
  assert.equal(m.history.length, 1); assert.equal(m.history[0].type, 'created');
  assert.throws(() => svc.create({ ...baseMission(), autonomyLevel: 'L9' }), /autonomyLevel/);
  assert.throws(() => svc.create({ ...baseMission(), resourceLimits: [] }), /JSON object/);
});

test('mission lifecycle validates transitions and evidence gates', () => {
  const svc = new MissionService(setup());
  const m = svc.create(baseMission());
  assert.throws(() => svc.transition(m.id, { to: 'active' }), /invalid mission transition draft → active/);
  for (const to of ['assessing','planning','ready','active','monitoring','reviewing']) svc.transition(m.id, { to });
  assert.equal(svc.get(m.id).missionStatus, 'reviewing');
  assert.throws(() => svc.transition(m.id, { to: 'verified' }), /verified requires evidence/);
  assert.equal(svc.transition(m.id, { to: 'verified', evidence: 'Independent verification evidence accepted' }).missionStatus, 'verified');
  assert.throws(() => svc.transition(m.id, { to: 'completed' }), /completed requires evidence/);
  assert.equal(svc.transition(m.id, { to: 'completed', evidence: 'All launch criteria evidence verified' }).missionStatus, 'completed');
  assert.equal(svc.get(m.id).status, 'completed');
  assert.throws(() => svc.update(m.id, { title: 'Silent change after completion' }), /history immutable/);
  const b = svc.create(baseMission()); svc.transition(b.id, { to: 'assessing' });
  assert.throws(() => svc.transition(b.id, { to: 'blocked' }), /requires a reason/);
  assert.equal(svc.transition(b.id, { to: 'blocked', note: 'Waiting on synthetic dependency' }).missionStatus, 'blocked');
});

test('mission updates and replanning preserve previous and new scope in history', () => {
  const db = setup(); const svc = new MissionService(db);
  const m = svc.create(baseMission());
  const updated = svc.update(m.id, { scope: 'Authorized product, tests and documentation' });
  assert.equal(updated.scope, 'Authorized product, tests and documentation');
  assert.ok(updated.history.some((e) => e.type === 'scope_changed' && e.detail.before.scope === 'Authorized product and tests'));
  const replanned = svc.replan(m.id, { reason: 'Owner approved new launch acceptance criterion', changes: { successCriteria: ['Independent verification complete', 'Arabic RTL verified'], targetState: 'Launch criteria plus RTL verified' } });
  assert.deepEqual(replanned.successCriteria, ['Independent verification complete', 'Arabic RTL verified']);
  const replan = replanned.history.find((e) => e.type === 'replanned');
  assert.ok(replan); assert.deepEqual(replan.detail.before.successCriteria, ['Independent verification complete']);
  assert.deepEqual(replan.detail.after.successCriteria, ['Independent verification complete', 'Arabic RTL verified']);
  assert.throws(() => svc.replan(m.id, { reason: '', changes: { scope: 'x' } }), /reason/);
  assert.throws(() => svc.update(m.id, { status: 'active' }), /transition or replan/);
});

test('mission history is append-only at storage level and existing objectives are missions', () => {
  const db = setup(); const svc = new MissionService(db); const objectives = new ObjectiveService(db);
  const legacy = objectives.create({ projectId: 'p1', title: 'Existing V4 objective', successCriteria: ['Must be verified'] });
  const asMission = svc.get(legacy.id);
  assert.equal(asMission.missionStatus, 'draft'); assert.equal(asMission.autonomyLevel, 'L1');
  objectives.update(legacy.id, { status: 'active' });
  assert.equal(svc.get(legacy.id).missionStatus, 'active');
  const m = svc.create(baseMission());
  const e = svc.history(m.id)[0];
  assert.throws(() => db.prepare("UPDATE mission_events SET summary = 'tampered' WHERE id = ?").run(e.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM mission_events WHERE id = ?').run(e.id), /append-only/);
  assert.equal(svc.list({ projectId: 'p1' }).length, 2);
  assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  assert.equal(svc.get('missing'), null);
});

function readyMission(svc, overrides = {}) {
  const m = svc.create({ ...baseMission(), ...overrides });
  svc.transition(m.id, { to: 'assessing' });
  svc.transition(m.id, { to: 'planning' });
  return m;
}
function activeMission(svc, overrides = {}) {
  const m = readyMission(svc, overrides);
  svc.transition(m.id, { to: 'ready' });
  svc.transition(m.id, { to: 'active' });
  return m;
}
const draftStep = { key: 'draft-plan', title: 'Draft the bounded change plan', description: 'Owner-supplied step' };
const reviewStep = { key: 'verify-plan', title: 'Independently verify the plan', dependsOn: ['draft-plan'] };

test('mission execution requires explicit owner authorization and a $0-bounded grant', () => {
  const svc = new MissionService(setup());
  const m = svc.create(baseMission());
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'worker' }), /requires the mission owner/);
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'owner' }), /cannot authorize execution while mission is draft/);
  svc.transition(m.id, { to: 'assessing' }); svc.transition(m.id, { to: 'planning' });
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner' }), /not owner-authorized/);
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxSpendUsd: 1 } }), /cannot authorize additional spending/);
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxSteps: 0 } }), /maxSteps must be an integer/);
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxThings: 1 } }), /unknown execution limit/);
  const authorized = svc.authorizeExecution(m.id, { actor: 'owner', note: 'Owner approves a bounded $0 slice', limits: { maxSteps: 3, maxActiveSteps: 1 }, idempotencyKey: 'auth-v1' });
  assert.equal(authorized.execution.authorized, true);
  assert.equal(authorized.execution.state, 'awaiting_activation');
  assert.equal(authorized.execution.authorization.authorizedBy, 'owner');
  assert.equal(authorized.execution.authorization.note, 'Owner approves a bounded $0 slice');
  assert.deepEqual(authorized.execution.authorization.limits, { maxSpendUsd: 0, maxSteps: 3, maxActiveSteps: 1, maxCorrectionCycles: 2 });
  assert.deepEqual(authorized.execution.limits, authorized.execution.authorization.limits);
  assert.deepEqual(authorized.execution.spend, { maxSpendUsd: 0, actualSpendUsd: 0 });
  assert.equal(authorized.history.at(-1).type, 'plan_changed');
  assert.equal(authorized.history.at(-1).detail.kind, 'execution_authorized');
  assert.throws(() => svc.authorizeExecution(m.id, { actor: 'owner' }), /already owner-authorized/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: 'ma_wrong' }), /authorizationId/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep], actor: 'worker', authorizationId: authorized.execution.authorization.id }), /requires the mission owner/);
  const cancelled = svc.create(baseMission()); svc.transition(cancelled.id, { to: 'cancelled', note: 'Synthetic cancel' });
  assert.throws(() => svc.authorizeExecution(cancelled.id, { actor: 'owner' }), /cannot authorize execution while mission is cancelled/);
  const owned = readyMission(svc, { owner: 'u1' });
  assert.throws(() => svc.authorizeExecution(owned.id, { actor: 'owner' }), /requires the mission owner \(u1\)/);
  assert.equal(svc.authorizeExecution(owned.id, { actor: 'u1' }).execution.authorization.authorizedBy, 'u1');
  const funded = readyMission(svc, { resourceLimits: { maxSpendUsd: 50, maxCorrectionCycles: 1 } });
  const capped = svc.authorizeExecution(funded.id, { actor: 'owner' });
  assert.equal(capped.execution.authorization.limits.maxSpendUsd, 0, 'metadata budget never widens the grant');
  assert.equal(capped.execution.authorization.limits.maxCorrectionCycles, 1);
  assert.equal(capped.execution.authorization.limits.maxSteps, 25);
  assert.throws(() => svc.authorizeExecution(readyMission(svc).id, { actor: 'owner', limits: { maxSteps: 26 } }), /cannot exceed the effective resource limit \(25\)/);
  assert.equal(svc.execution('missing'), null);
});

test('owner-supplied decomposition is validated, bounded and idempotent', () => {
  const svc = new MissionService(setup());
  const m = readyMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxSteps: 3 } });
  const auth = a.execution.authorization.id;
  assert.throws(() => svc.queueSteps(m.id, { steps: [], actor: 'owner', authorizationId: auth }), /non-empty array/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep, { ...draftStep, title: 'Duplicate draft key' }], actor: 'owner', authorizationId: auth }), /duplicate step key/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'x', title: 'Unknown dependency', dependsOn: ['missing'] }], actor: 'owner', authorizationId: auth }), /unknown dependency/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'a', title: 'A', dependsOn: ['b'] }, { key: 'b', title: 'B', dependsOn: ['a'] }], actor: 'owner', authorizationId: auth }), /cycle/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'self', title: 'Self', dependsOn: ['self'] }], actor: 'owner', authorizationId: auth }), /depend on itself/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'bad key', title: 'Bad key' }], actor: 'owner', authorizationId: auth }), /key must start/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'paid', title: 'Paid step', estimatedCostUsd: 1 }], actor: 'owner', authorizationId: auth }), /cannot authorize additional spending/);
  assert.equal(svc.get(m.id).history.length, a.history.length, 'rejected queue requests write no events');
  assert.throws(() => svc.queueSteps(m.id, { steps: ['s1','s2','s3','s4'].map((key) => ({ key, title: `Step ${key}` })), actor: 'owner', authorizationId: auth }), /step limit 3 would be exceeded/);
  const queued = svc.queueSteps(m.id, { steps: [reviewStep, draftStep], actor: 'owner', authorizationId: auth, idempotencyKey: 'plan-v1' });
  assert.deepEqual(queued.execution.steps.map((s) => s.key), ['verify-plan', 'draft-plan']);
  assert.equal(queued.execution.counts.queued, 2);
  assert.deepEqual(queued.execution.steps[0].dependsOn, ['draft-plan']);
  const queuedHistoryLength = queued.history.length;
  const replayed = svc.queueSteps(m.id, { steps: [reviewStep, draftStep], actor: 'owner', authorizationId: auth, idempotencyKey: 'plan-v1' });
  assert.equal(replayed.history.length, queuedHistoryLength);
  assert.equal(replayed.execution.steps.length, 2);
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth, idempotencyKey: 'plan-v1' }), /already used for a different request/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth }), /already exists/);
  const third = svc.queueSteps(m.id, { steps: [{ key: 'publish', title: 'Prepare the release note', dependsOn: ['verify-plan'] }], actor: 'owner', authorizationId: auth });
  assert.equal(third.execution.counts.total, 3);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'fourth', title: 'Over the limit' }], actor: 'owner', authorizationId: auth }), /step limit 3 would be exceeded/);

  const t = readyMission(svc);
  const ta = svc.authorizeExecution(t.id, { actor: 'owner', limits: { maxSteps: 5 } });
  const tauth = ta.execution.authorization.id;
  svc.update(t.id, { resourceLimits: { ...baseMission().resourceLimits, maxSteps: 50 } });
  assert.equal(svc.get(t.id).execution.limits.maxSteps, 5, 'later mission metadata cannot widen the grant');
  assert.throws(() => svc.queueSteps(t.id, { steps: ['a','b','c','d','e','f'].map((key) => ({ key, title: `Step ${key}` })), actor: 'owner', authorizationId: tauth }), /step limit 5 would be exceeded/);
  svc.update(t.id, { resourceLimits: { ...baseMission().resourceLimits, maxSteps: 1 } });
  assert.equal(svc.get(t.id).execution.limits.maxSteps, 1, 'later mission metadata can tighten the grant');
  assert.throws(() => svc.queueSteps(t.id, { steps: [{ key: 'one', title: 'One' }, { key: 'two', title: 'Two' }], actor: 'owner', authorizationId: tauth }), /step limit 1 would be exceeded/);
});

test('assignments are owner-gated, workforce-bound, idempotent and evidence-gated', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc, { workforce: ['independent-reviewer', 'second-reviewer'] });
  const a = svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxActiveSteps: 2 } });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth });
  assert.throws(() => svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'independent-reviewer', authorizationId: auth }), /requires the mission owner/);
  assert.throws(() => svc.assignStep(m.id, 'draft-plan', { assignee: 'stranger', actor: 'owner', authorizationId: auth }), /must be declared in mission\.workforce/);
  const assigned = svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  assert.equal(assigned.execution.steps[0].status, 'assigned');
  assert.equal(assigned.execution.steps[0].assignee, 'independent-reviewer');
  assert.equal(assigned.history.at(-1).detail.kind, 'step_assigned');
  const assignedHistoryLength = assigned.history.length;
  const again = svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  assert.equal(again.history.length, assignedHistoryLength, 'assigning the same worker is idempotent');
  assert.equal(again.execution.steps[0].assignee, 'independent-reviewer');
  assert.throws(() => svc.assignStep(m.id, 'draft-plan', { assignee: 'second-reviewer', actor: 'owner', authorizationId: auth }), /already assigned to "independent-reviewer"/);
  assert.throws(() => svc.startStep(m.id, 'draft-plan', { actor: 'second-reviewer', authorizationId: auth }), /only the assigned worker/);
  const started = svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  assert.equal(started.execution.steps[0].status, 'in_progress');
  assert.equal(started.execution.steps[0].attempts, 1);
  assert.deepEqual(started.execution.activeStepKeys, ['draft-plan']);
  const startedHistoryLength = started.history.length;
  assert.equal(svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }).history.length, startedHistoryLength);
  assert.throws(() => svc.submitStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }), /requires evidence/);
  assert.throws(() => svc.submitStep(m.id, 'draft-plan', { evidence: 'Synthetic log', actualCostUsd: 1, actor: 'independent-reviewer', authorizationId: auth }), /cannot authorize additional spending/);
  assert.equal(svc.get(m.id).execution.steps[0].status, 'in_progress');
  const submitted = svc.submitStep(m.id, 'draft-plan', { evidence: 'Synthetic test log and diff hash', summary: 'Ready for review', actor: 'independent-reviewer', authorizationId: auth });
  const submittedStep = submitted.execution.steps[0];
  assert.equal(submittedStep.status, 'submitted');
  assert.equal(submittedStep.submission.evidence, 'Synthetic test log and diff hash');
  assert.equal(submittedStep.submission.summary, 'Ready for review');
  assert.equal(submittedStep.submission.submittedBy, 'independent-reviewer');
  assert.equal(submitted.history.at(-1).detail.kind, 'step_submitted');
  assert.throws(() => svc.submitStep(m.id, 'draft-plan', { evidence: 'Again', actor: 'independent-reviewer', authorizationId: auth }), /awaiting verification/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Self approval', actor: 'independent-reviewer', authorizationId: auth }), /independent verification required/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Outsider approval', actor: 'outsider', authorizationId: auth }), /owner or a declared workforce member/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', actor: 'owner', authorizationId: auth }), /requires independent evidence/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'maybe', evidence: 'x', actor: 'owner', authorizationId: auth }), /decision must be accept or reject/);
  const verified = svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Independent rerun passed; evidence checked', actor: 'owner', authorizationId: auth, idempotencyKey: 'verify-v1' });
  const verifiedStep = verified.execution.steps[0];
  assert.equal(verifiedStep.status, 'verified');
  assert.equal(verifiedStep.verification.accepted, true);
  assert.equal(verifiedStep.verification.verifiedBy, 'owner');
  assert.equal(verifiedStep.verification.evidence, 'Independent rerun passed; evidence checked');
  assert.equal(verified.execution.counts.verified, 1);
  assert.equal(verified.history.at(-1).detail.kind, 'step_verified');
  const verifyReplay = svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Independent rerun passed; evidence checked', actor: 'owner', authorizationId: auth, idempotencyKey: 'verify-v1' });
  assert.equal(verifyReplay.history.length, verified.history.length, 'an identical verify retry is a no-op');
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Again', actor: 'owner', authorizationId: auth }), /already verified/);
});

test('active-step and dependency limits gate starts until a step is verified', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxActiveSteps: 1 } });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [
    { key: 'prepare', title: 'Prepare the bounded change' },
    { key: 'verify', title: 'Verify the change', dependsOn: ['prepare'] },
    { key: 'independent', title: 'Independent follow-up' },
  ], actor: 'owner', authorizationId: auth });
  for (const key of ['prepare', 'verify', 'independent']) svc.assignStep(m.id, key, { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  assert.throws(() => svc.startStep(m.id, 'verify', { actor: 'independent-reviewer', authorizationId: auth }), /dependencies are not verified/);
  const prepared = svc.startStep(m.id, 'prepare', { actor: 'independent-reviewer', authorizationId: auth });
  assert.deepEqual(prepared.execution.activeStepKeys, ['prepare']);
  assert.throws(() => svc.startStep(m.id, 'independent', { actor: 'independent-reviewer', authorizationId: auth }), /active step limit 1 reached/);
  svc.submitStep(m.id, 'prepare', { evidence: 'Prepared change and tests', actor: 'independent-reviewer', authorizationId: auth });
  assert.throws(() => svc.startStep(m.id, 'verify', { actor: 'independent-reviewer', authorizationId: auth }), /dependencies are not verified/, 'a submitted but unverified dependency does not satisfy the gate');
  const accepted = svc.verifyStep(m.id, 'prepare', { decision: 'accept', evidence: 'Independent check of prepared change', actor: 'owner', authorizationId: auth });
  assert.deepEqual(accepted.execution.activeStepKeys, []);
  assert.deepEqual(accepted.execution.readyStepKeys.sort(), ['independent', 'verify']);
  const verifying = svc.startStep(m.id, 'verify', { actor: 'independent-reviewer', authorizationId: auth });
  assert.deepEqual(verifying.execution.activeStepKeys, ['verify']);
  assert.throws(() => svc.startStep(m.id, 'independent', { actor: 'independent-reviewer', authorizationId: auth }), /active step limit 1 reached/);
  svc.submitStep(m.id, 'verify', { evidence: 'Verification log', actor: 'independent-reviewer', authorizationId: auth });
  svc.verifyStep(m.id, 'verify', { decision: 'accept', evidence: 'Owner accepted verification log', actor: 'owner', authorizationId: auth });
  const final = svc.startStep(m.id, 'independent', { actor: 'independent-reviewer', authorizationId: auth });
  assert.deepEqual(final.execution.activeStepKeys, ['independent']);
});

test('rejected evidence is recorded and the correction cycle limit blocks and escalates the step', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxCorrectionCycles: 2 } });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  svc.submitStep(m.id, 'draft-plan', { evidence: 'Evidence without the test log', actor: 'independent-reviewer', authorizationId: auth });
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'reject', actor: 'owner', authorizationId: auth }), /requires a note or evidence/);
  const r1 = svc.verifyStep(m.id, 'draft-plan', { decision: 'reject', note: 'Evidence is missing the test log', actor: 'owner', authorizationId: auth });
  let step = r1.execution.steps[0];
  assert.equal(step.status, 'assigned');
  assert.equal(step.corrections, 1);
  assert.equal(step.lastRejection.note, 'Evidence is missing the test log');
  assert.equal(step.lastRejection.rejectedBy, 'owner');
  assert.equal(r1.execution.escalations.length, 0);
  assert.equal(r1.history.at(-1).detail.kind, 'step_rejected');
  const restarted = svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  assert.equal(restarted.execution.steps[0].attempts, 2);
  svc.submitStep(m.id, 'draft-plan', { evidence: 'Evidence with test log attached', actor: 'independent-reviewer', authorizationId: auth });
  const r2 = svc.verifyStep(m.id, 'draft-plan', { decision: 'reject', evidence: 'Log hash mismatch', actor: 'owner', authorizationId: auth });
  step = r2.execution.steps[0];
  assert.equal(step.status, 'blocked');
  assert.equal(step.blockedReason, 'correction_cycle_limit');
  assert.equal(step.corrections, 2);
  assert.equal(r2.execution.openEscalations.length, 1);
  assert.equal(r2.execution.openEscalations[0].condition, 'correction_cycle_limit');
  assert.equal(r2.execution.openEscalations[0].source, 'correction_cycle_limit');
  assert.equal(r2.execution.openEscalations[0].raisedBy, 'system');
  assert.equal(r2.execution.openEscalations[0].stepKey, 'draft-plan');
  assert.equal(r2.execution.readyStepKeys.length, 0);
  assert.throws(() => svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }), /open escalation/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Late evidence', actor: 'owner', authorizationId: auth }), /status "blocked"/);
  const resolved = svc.resolveEscalation(m.id, { escalationId: r2.execution.openEscalations[0].id, resolution: 'Owner acknowledged the correction limit block', actor: 'owner' });
  assert.equal(resolved.execution.openEscalations.length, 0);
  assert.equal(resolved.execution.steps[0].status, 'blocked', 'resolving a correction-limit escalation does not silently reopen the step');
  assert.equal(resolved.execution.steps[0].blockedReason, 'correction_cycle_limit');
  assert.throws(() => svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }), /status "blocked"/);
});

test('owner stop halts all execution, blocks non-terminal steps and is recorded once', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner' });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep, { key: 'second', title: 'Second independent step' }], actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  svc.submitStep(m.id, 'draft-plan', { evidence: 'Awaiting independent verification', actor: 'independent-reviewer', authorizationId: auth });
  svc.assignStep(m.id, 'second', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  assert.throws(() => svc.stopExecution(m.id, { condition: 'owner_request', reason: 'Owner pause', actor: 'independent-reviewer' }), /requires the mission owner/);
  assert.throws(() => svc.stopExecution(m.id, { condition: '', reason: 'Owner pause', actor: 'owner' }), /condition/);
  assert.throws(() => svc.stopExecution(m.id, { condition: 'owner_request', reason: '', actor: 'owner' }), /reason/);
  const stopped = svc.stopExecution(m.id, { condition: 'owner_request', reason: 'Owner halted the bounded slice', actor: 'owner' });
  assert.equal(stopped.execution.state, 'stopped');
  assert.equal(stopped.execution.canPlan, false);
  assert.equal(stopped.execution.canExecute, false);
  assert.equal(stopped.execution.canVerify, false);
  assert.equal(stopped.execution.stop.condition, 'owner_request');
  assert.equal(stopped.execution.stop.stoppedBy, 'owner');
  assert.deepEqual(stopped.execution.readyStepKeys, []);
  const byKey = Object.fromEntries(stopped.execution.steps.map((s) => [s.key, s]));
  assert.equal(byKey['draft-plan'].status, 'blocked');
  assert.equal(byKey['draft-plan'].blockedReason, 'execution_stopped');
  assert.equal(byKey['draft-plan'].haltedFrom, 'submitted');
  assert.equal(byKey.second.status, 'blocked');
  assert.equal(byKey.second.haltedFrom, 'assigned');
  assert.equal(stopped.execution.counts.blocked, 2);
  assert.equal(stopped.execution.counts.verified, 0);
  const stoppedHistoryLength = stopped.history.length;
  const again = svc.stopExecution(m.id, { condition: 'another_condition', reason: 'Different wording', actor: 'owner' });
  assert.equal(again.history.length, stoppedHistoryLength, 'stop is idempotent and recorded once');
  assert.equal(again.execution.stop.condition, 'owner_request');
  assert.throws(() => svc.submitStep(m.id, 'draft-plan', { evidence: 'Late evidence', actor: 'independent-reviewer', authorizationId: auth }), /stopped/);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Late approval', actor: 'owner', authorizationId: auth }), /stopped/);
  assert.throws(() => svc.startStep(m.id, 'second', { actor: 'independent-reviewer', authorizationId: auth }), /stopped/);
  assert.throws(() => svc.assignStep(m.id, 'second', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth }), /stopped/);
  assert.throws(() => svc.queueSteps(m.id, { steps: [{ key: 'third', title: 'Never queued' }], actor: 'owner', authorizationId: auth }), /stopped/);
  assert.throws(() => svc.escalateExecution(m.id, { reason: 'Late escalation', actor: 'owner', authorizationId: auth }), /stopped/);
  assert.ok(svc.history(m.id).some((e) => e.type === 'note' && e.detail.kind === 'execution_stopped' && e.detail.condition === 'owner_request'));
});

test('escalation recording blocks its step, is resolvable by the owner only, and stop is terminal', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner', limits: { maxActiveSteps: 2 } });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep, { key: 'second', title: 'Independent second step' }], actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'second', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  assert.throws(() => svc.escalateExecution(m.id, { reason: 'Need owner decision', actor: 'outsider', authorizationId: auth }), /owner or a declared workforce member/);
  const escalated = svc.escalateExecution(m.id, { reason: 'Owner decision needed on scope', condition: 'scope_ambiguity', stepKey: 'draft-plan', actor: 'independent-reviewer', authorizationId: auth });
  let draft = escalated.execution.steps.find((s) => s.key === 'draft-plan');
  assert.equal(draft.status, 'blocked');
  assert.equal(draft.blockedReason, 'escalated');
  assert.equal(escalated.execution.openEscalations.length, 1);
  assert.equal(escalated.execution.openEscalations[0].condition, 'scope_ambiguity');
  assert.equal(escalated.history.at(-1).type, 'note');
  assert.equal(escalated.history.at(-1).detail.kind, 'escalation_recorded');
  assert.throws(() => svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }), /open escalation/);
  const oneStarted = svc.startStep(m.id, 'second', { actor: 'independent-reviewer', authorizationId: auth });
  assert.equal(oneStarted.execution.state, 'active');
  const missionEscalated = svc.escalateExecution(m.id, { reason: 'Owner should review the budget posture', actor: 'owner', authorizationId: auth });
  assert.equal(missionEscalated.execution.openEscalations.length, 2);
  assert.equal(missionEscalated.execution.state, 'active', 'a mission-level escalation is a recorded flag and does not stop execution');
  const stepEscalation = missionEscalated.execution.openEscalations.find((e) => e.stepKey === 'draft-plan');
  const missionEscalation = missionEscalated.execution.openEscalations.find((e) => !e.stepKey);
  assert.throws(() => svc.resolveEscalation(m.id, { escalationId: stepEscalation.id, resolution: 'x', actor: 'independent-reviewer' }), /requires the mission owner/);
  assert.throws(() => svc.resolveEscalation(m.id, { escalationId: 'esc_missing', resolution: 'x', actor: 'owner' }), /not found/);
  assert.throws(() => svc.resolveEscalation(m.id, { escalationId: stepEscalation.id, resolution: '', actor: 'owner' }), /resolution/);
  const resolved = svc.resolveEscalation(m.id, { escalationId: stepEscalation.id, resolution: 'Owner confirmed the scope is unchanged', actor: 'owner' });
  draft = resolved.execution.steps.find((s) => s.key === 'draft-plan');
  assert.equal(draft.status, 'assigned');
  assert.equal(draft.blockedReason, null);
  assert.equal(draft.assignee, 'independent-reviewer');
  assert.equal(resolved.execution.openEscalations.length, 1);
  assert.throws(() => svc.resolveEscalation(m.id, { escalationId: stepEscalation.id, resolution: 'Again', actor: 'owner' }), /already resolved/);
  const restarted = svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  assert.equal(restarted.execution.steps.find((s) => s.key === 'draft-plan').status, 'in_progress');
  const missionResolved = svc.resolveEscalation(m.id, { escalationId: missionEscalation.id, resolution: 'Owner reviewed the posture', actor: 'owner' });
  assert.equal(missionResolved.execution.openEscalations.length, 0);
  const third = svc.escalateExecution(m.id, { reason: 'Another owner decision', actor: 'owner', authorizationId: auth });
  assert.equal(third.execution.openEscalations.length, 1);
  svc.stopExecution(m.id, { condition: 'owner_request', reason: 'Terminal stop for this execution stream', actor: 'owner' });
  assert.throws(() => svc.resolveEscalation(m.id, { escalationId: third.execution.openEscalations[0].id, resolution: 'Too late', actor: 'owner' }), /stopped/);
  assert.throws(() => svc.escalateExecution(m.id, { reason: 'Too late', actor: 'owner', authorizationId: auth }), /stopped/);
});

test('removing a worker from mission.workforce blocks further start and submit', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner' });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  svc.update(m.id, { workforce: ['second-reviewer'] });
  assert.throws(() => svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth }), /no longer declared in mission\.workforce/);
  svc.update(m.id, { workforce: ['independent-reviewer'] });
  svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  svc.update(m.id, { workforce: ['second-reviewer'] });
  assert.throws(() => svc.submitStep(m.id, 'draft-plan', { evidence: 'Work after removal', actor: 'independent-reviewer', authorizationId: auth }), /no longer declared in mission\.workforce/);
  assert.equal(svc.get(m.id).execution.steps[0].status, 'in_progress');
});

test('lifecycle transitions still gate the ledger and replan/history behavior is preserved', () => {
  const svc = new MissionService(setup());
  const m = activeMission(svc);
  const a = svc.authorizeExecution(m.id, { actor: 'owner', idempotencyKey: 'auth-replay' });
  const auth = a.execution.authorization.id;
  svc.queueSteps(m.id, { steps: [draftStep], actor: 'owner', authorizationId: auth });
  svc.assignStep(m.id, 'draft-plan', { assignee: 'independent-reviewer', actor: 'owner', authorizationId: auth });
  svc.startStep(m.id, 'draft-plan', { actor: 'independent-reviewer', authorizationId: auth });
  svc.submitStep(m.id, 'draft-plan', { evidence: 'Synthetic evidence log', actor: 'independent-reviewer', authorizationId: auth });
  const suspended = svc.transition(m.id, { to: 'suspended', note: 'Owner review pause' });
  assert.equal(suspended.execution.state, 'inactive');
  assert.equal(suspended.execution.canVerify, false);
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Paused approval', actor: 'owner', authorizationId: auth }), /cannot verify steps while mission is suspended/);
  svc.transition(m.id, { to: 'active', note: 'Owner resumed review' });
  const verified = svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Independent verification accepted', actor: 'owner', authorizationId: auth });
  assert.equal(verified.execution.steps[0].status, 'verified');
  const replanned = svc.replan(m.id, { reason: 'Owner clarified the launch criterion', changes: { successCriteria: ['Independent verification complete', 'Evidence archived'] } });
  assert.deepEqual(replanned.successCriteria, ['Independent verification complete', 'Evidence archived']);
  assert.ok(replanned.history.some((e) => e.type === 'replanned'));
  assert.equal(replanned.execution.state, 'active');
  assert.throws(() => svc.verifyStep(m.id, 'draft-plan', { decision: 'accept', evidence: 'Again', actor: 'owner', authorizationId: auth }), /already verified/);
  const replayBefore = replanned.history.length;
  const replayedAuth = svc.authorizeExecution(m.id, { actor: 'owner', idempotencyKey: 'auth-replay' });
  assert.equal(replayedAuth.history.length, replayBefore, 'authorize replay is a no-op even after execution progressed');
  svc.transition(m.id, { to: 'monitoring' }); svc.transition(m.id, { to: 'reviewing' });
  svc.transition(m.id, { to: 'verified', evidence: 'All mission success criteria independently verified' });
  svc.transition(m.id, { to: 'completed', evidence: 'Owner accepted verified mission evidence' });
  assert.equal(svc.get(m.id).missionStatus, 'completed');
  assert.equal(svc.get(m.id).execution.state, 'inactive');
  assert.throws(() => svc.authorizeExecution(svc.create(baseMission()).id, { actor: 'owner' }), /mission is draft/);
  const allowedTypes = new Set(['created','updated','status_changed','scope_changed','requirement_changed','state_changed','plan_changed','replanned','milestone_changed','note','migrated']);
  assert.ok(svc.history(m.id).every((e) => allowedTypes.has(e.type)), 'execution events stay within the existing 0019 event-type CHECK');
  const kinds = new Set(svc.history(m.id).map((e) => e.detail.kind).filter(Boolean));
  for (const kind of ['execution_authorized','steps_queued','step_assigned','step_started','step_submitted','step_verified']) assert.ok(kinds.has(kind), `missing ${kind}`);
});
