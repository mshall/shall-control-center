import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { SyntheticUserService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic testing project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const personaInput = {
  projectId: 'p1', name: 'First-time clinic owner', role: 'Clinic owner', goals: ['Complete onboarding', 'Invite one receptionist'],
  experienceLevel: 'novice', language: 'en', accessibilityNeeds: 'Large text preference', device: 'desktop',
  permissions: ['synthetic project only'], domainKnowledge: 'Clinic administration basics',
  expectedWorkflows: ['Register clinic', 'Invite staff'], expectedOutcomes: ['Onboarding complete'],
  allowedTestData: 'Synthetic clinic only, no patient data',
};

test('synthetic personas store role, accessibility needs, permissions and allowed test data per project', () => {
  const svc = new SyntheticUserService(setup());
  const p = svc.createPersona(personaInput);
  assert.equal(p.name, 'First-time clinic owner'); assert.equal(p.experienceLevel, 'novice');
  assert.deepEqual(p.permissions, ['synthetic project only']); assert.deepEqual(p.goals, ['Complete onboarding', 'Invite one receptionist']);
  assert.equal(p.allowedTestData, 'Synthetic clinic only, no patient data');
  assert.equal(svc.listPersonas({ projectId: 'p1' }).length, 1);
  assert.equal(svc.listPersonas({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.createPersona({ ...personaInput, experienceLevel: 'made_up' }), /invalid experience level/);
  assert.throws(() => svc.createPersona({ ...personaInput, role: '' }), /role/);
  assert.throws(() => svc.createPersona({ ...personaInput, projectId: 'missing' }), /project not found/);
});

test('synthetic journey results are evidence-bearing, clearly non-human, and summary counts include denominators', () => {
  const svc = new SyntheticUserService(setup());
  const persona = svc.createPersona(personaInput);
  const run = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Onboarding journey', environment: 'synthetic-test', applicationUrl: 'http://127.0.0.1/synthetic' });
  assert.equal(run.status, 'planned'); assert.equal(run.labels.notHumanResearch, true);
  assert.throws(() => svc.recordResult(run.id, { taskSuccess: true, interactions: 5, durationMs: 1000 }), /evidence/);
  assert.throws(() => svc.recordResult(run.id, { taskSuccess: true, interactions: -1, durationMs: 1000, evidence: 'x' }), /non-negative integer/);
  const done = svc.recordResult(run.id, { taskSuccess: true, interactions: 5, durationMs: 12345, validationFailures: 1, navigationIssues: 0, missingFeedback: 0, unnecessarySteps: 1, accessibilityIssues: 'Synthetic text-size issue', evidence: 'Synthetic browser journey evidence', notes: 'Synthetic only' });
  assert.equal(done.status, 'completed'); assert.equal(done.taskSuccess, true); assert.equal(done.validationFailures, 1);
  assert.match(done.accessibilityIssues, /text-size/);
  assert.equal(done.labels.evidenceType, 'synthetic_persona_result'); assert.equal(done.labels.notHumanResearch, true);
  assert.throws(() => svc.recordResult(run.id, { taskSuccess: false, interactions: 1, durationMs: 1, evidence: 'late' }), /only planned runs/);
  const second = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Failed synthetic journey' });
  svc.recordResult(second.id, { taskSuccess: false, interactions: 3, durationMs: 5000, validationFailures: 2, evidence: 'Synthetic failure evidence' });
  const closed = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Cancelled synthetic journey' });
  assert.throws(() => svc.closeRun(closed.id, { status: 'cancelled' }), /reason/);
  assert.equal(svc.closeRun(closed.id, { status: 'cancelled', reason: 'Synthetic environment unavailable' }).status, 'cancelled');
  const s = svc.summary({ projectId: 'p1' });
  assert.equal(s.personas, 1); assert.equal(s.totalRuns, 3); assert.equal(s.completedRuns, 2); assert.equal(s.successes, 1); assert.equal(s.failures, 1);
  assert.deepEqual(s.taskSuccessRate, { numerator: 1, denominator: 2, value: 0.5 });
  assert.equal(s.meanInteractions, 4); assert.equal(s.meanDurationMs, 8672.5);
  assert.match(s.note, /not genuine human usability research/);
  assert.equal(s.totalValidationFailures, 3);
});

function setupJourney() {
  const db = setup();
  const svc = new SyntheticUserService(db);
  const persona = svc.createPersona(personaInput);
  const run = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Local synthetic onboarding journey' });
  return { db, svc, persona, run };
}

test('local journey plans expose pending step state, synthetic labels and zero-denominator results', () => {
  const { svc, run } = setupJourney();
  const planned = svc.planJourney(run.id, { steps: [
    { key: 'status', title: 'API status is 200', kind: 'check', expect: { op: 'equals', value: 200 }, description: 'Observe the synthetic API status.' },
    { key: 'attachment', title: 'Attach owner evidence note', kind: 'evidence' },
  ] });
  assert.equal(planned.status, 'planned');
  assert.equal(planned.evidence, null);
  assert.equal(planned.taskSuccess, null);
  assert.equal(planned.labels.evidenceType, 'synthetic_persona_result');
  assert.equal(planned.labels.notHumanResearch, true);
  assert.equal(planned.journey.kind, 'local_deterministic_journey');
  assert.equal(planned.journey.version, 1);
  assert.equal(planned.journey.runner, 'local_deterministic_checks');
  assert.equal(planned.journey.runStatus, 'planned');
  assert.equal(planned.journey.stopOnFailure, false);
  assert.equal(planned.journey.finishedAt, null);
  assert.deepEqual(planned.journey.steps.map((step) => step.status), ['pending', 'pending']);
  assert.equal(planned.journey.steps[0].hasObserved, false);
  assert.equal(planned.journey.steps[0].observed, null);
  assert.equal(planned.journey.steps[0].attempts, 0);
  assert.equal(planned.journey.labels.synthetic, true);
  assert.equal(planned.journey.labels.syntheticOnly, true);
  assert.equal(planned.journey.labels.notHumanResearch, true);
  assert.equal(planned.journey.labels.humanResearch, false);
  assert.equal(planned.journey.labels.browserExecuted, false);
  assert.equal(planned.journey.labels.networkExecuted, false);
  assert.equal(planned.journey.labels.emulatorExecuted, false);
  assert.equal(planned.journey.labels.localChecksExecuted, true);
  assert.equal(planned.journey.capabilities.localDeterministicChecks, true);
  assert.equal(planned.journey.capabilities.ownerSuppliedEvidence, true);
  for (const key of ['browser', 'emulator', 'network', 'filesystem', 'shell', 'screenshots']) assert.equal(planned.journey.capabilities[key], false);
  assert.deepEqual(planned.journey.summary, {
    declaredSteps: 2, executedSteps: 0, passedSteps: 0, failedSteps: 0, skippedSteps: 0, pendingSteps: 2,
    attemptsTotal: 0, stepPassRate: null, completionRate: { numerator: 0, denominator: 2, value: 0 },
    allStepsPassed: false, stoppedOnFailure: false, pendingStepKeys: ['status', 'attachment'], failedStepKeys: [],
  });
  assert.deepEqual(svc.getJourney(run.id), planned.journey);
  assert.deepEqual(svc.getRun(run.id).journey, planned.journey);
  assert.equal(svc.listRuns({ projectId: 'p1' })[0].journey.steps.length, 2);
  assert.equal(svc.getJourney('missing'), null);
  assert.equal(svc.getRun('missing'), null);
});

test('journey plan validation rejects malformed or oversized declarations and keeps one plan per planned run', () => {
  const { svc, persona, run } = setupJourney();
  const plan = (steps, extra = {}) => svc.planJourney(run.id, { steps, ...extra });
  const step = { key: 'a', title: 'Step A', kind: 'check', expect: { op: 'equals', value: 1 } };
  assert.throws(() => svc.planJourney('missing', { steps: [step] }), /synthetic journey run not found/);
  assert.throws(() => plan([]), /non-empty array/);
  assert.throws(() => plan('nope'), /non-empty array/);
  assert.throws(() => plan(Array.from({ length: 21 }, (_, i) => ({ ...step, key: `k${i}` }))), /at most 20/);
  assert.throws(() => plan([step, { ...step }]), /duplicate step key/);
  assert.throws(() => plan([{ ...step, key: '1bad' }]), /step key/);
  assert.throws(() => plan([{ ...step, key: 'has space' }]), /step key/);
  assert.throws(() => plan([{ ...step, kind: 'browser' }]), /step kind/);
  assert.throws(() => plan([{ key: 'a', title: '', kind: 'check', expect: { op: 'equals', value: 1 } }]), /title/);
  assert.throws(() => plan([{ key: 'a', title: 'A', kind: 'check' }]), /expect is required/);
  assert.throws(() => plan([{ ...step, expect: { op: 'equals', value: 1, extra: true } }]), /unknown expect field/);
  assert.throws(() => plan([{ ...step, expect: { op: 'startsWith', value: 'x' } }]), /expect\.op/);
  assert.throws(() => plan([{ ...step, expect: { op: 'equals' } }]), /expect\.value is required/);
  assert.throws(() => plan([{ ...step, expect: { op: 'exists', value: 1 } }]), /exists expectation does not take a value/);
  assert.throws(() => plan([{ ...step, expect: { op: 'oneOf', value: [] } }]), /oneOf/);
  assert.throws(() => plan([{ ...step, expect: { op: 'oneOf', value: 'a' } }]), /oneOf/);
  assert.throws(() => plan([{ ...step, expect: { op: 'atLeast', value: '1' } }]), /finite number/);
  assert.throws(() => plan([{ ...step, typo: true }]), /unknown field/);
  assert.throws(() => plan([step], { stopOnFailure: 'yes' }), /stopOnFailure must be a boolean/);
  const oversized = Array.from({ length: 20 }, (_, i) => ({
    key: `k${i}`, title: 'Oversized declared step', kind: 'check', description: 'd'.repeat(480), expect: { op: 'equals', value: 'v'.repeat(500) },
  }));
  assert.throws(() => plan(oversized), /storage budget/);
  assert.equal(svc.getRun(run.id).journey, null);
  const declared = plan([step]);
  assert.equal(declared.journey.summary.pendingSteps, 1);
  assert.throws(() => plan([step]), /already has evidence/);
  assert.throws(() => svc.recordResult(run.id, { taskSuccess: true, interactions: 1, durationMs: 1, evidence: 'manual' }), /finishJourney/);
  const legacy = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Manual run' });
  svc.recordResult(legacy.id, { taskSuccess: true, interactions: 1, durationMs: 2, evidence: 'manual evidence' });
  assert.throws(() => svc.planJourney(legacy.id, { steps: [step] }), /only planned runs/);
  assert.throws(() => svc.planJourney(legacy.id, { steps: [] }), /only planned runs/);
});

test('deterministic checks evaluate owner-supplied observations for every supported op', () => {
  const { svc, persona, run } = setupJourney();
  const steps = [
    { key: 'equalsNumber', title: 'Status equals 200', kind: 'check', expect: { op: 'equals', value: 200 } },
    { key: 'equalsObject', title: 'Payload equals regardless of key order', kind: 'check', expect: { op: 'equals', value: { a: 1, b: [2, { c: 3 }] } } },
    { key: 'notEquals', title: 'State is not error', kind: 'check', expect: { op: 'notEquals', value: 'error' } },
    { key: 'includesText', title: 'Text includes saved', kind: 'check', expect: { op: 'includes', value: 'saved' } },
    { key: 'includesItem', title: 'List includes the owner role', kind: 'check', expect: { op: 'includes', value: { role: 'owner' } } },
    { key: 'exists', title: 'Email exists', kind: 'check', expect: { op: 'exists' } },
    { key: 'atLeast', title: 'Retries at least zero', kind: 'check', expect: { op: 'atLeast', value: 0 } },
    { key: 'atMost', title: 'Latency at most 250', kind: 'check', expect: { op: 'atMost', value: 250 } },
    { key: 'oneOf', title: 'Role is known', kind: 'check', expect: { op: 'oneOf', value: ['owner', 'admin'] } },
  ];
  svc.planJourney(run.id, { steps });
  const observations = {
    equalsNumber: 200,
    equalsObject: { b: [2, { c: 3 }], a: 1 },
    notEquals: 'ok',
    includesText: 'Draft saved successfully',
    includesItem: [{ role: 'viewer' }, { role: 'owner' }],
    exists: 'owner@example.invalid',
    atLeast: 2,
    atMost: 250,
    oneOf: 'owner',
  };
  let current = null;
  for (const [key, observed] of Object.entries(observations)) {
    current = svc.recordJourneyStep(run.id, key, { observed, ...(key === 'equalsNumber' ? { evidence: 'Synthetic fixture returned 200', note: ' observed locally ' } : {}) });
  }
  for (const step of current.journey.steps) {
    assert.equal(step.status, 'passed', `${step.key} should pass`);
    assert.equal(step.attempts, 1);
    assert.equal(step.hasObserved, true);
    assert.notEqual(step.observed, null);
    assert.equal(step.mismatch, null);
  }
  assert.deepEqual(current.journey.steps[1].observed, { b: [2, { c: 3 }], a: 1 });
  assert.equal(current.journey.steps[0].evidence, 'Synthetic fixture returned 200');
  assert.equal(current.journey.steps[0].note, 'observed locally');
  assert.equal(current.journey.summary.passedSteps, steps.length);
  assert.equal(current.journey.summary.executedSteps, steps.length);
  assert.deepEqual(current.journey.summary.stepPassRate, { numerator: 9, denominator: 9, value: 1 });
  assert.deepEqual(current.journey.summary.completionRate, { numerator: 9, denominator: 9, value: 1 });
  assert.equal(current.journey.summary.allStepsPassed, true);
  assert.equal(current.journey.summary.attemptsTotal, 9);
  assert.throws(() => svc.recordJourneyStep(run.id, 'equalsNumber', { observed: 200 }), /already passed/);
  assert.throws(() => svc.recordJourneyStep(run.id, 'nope', { observed: 1 }), /journey step not found/);

  const probe = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Validation probe journey' });
  svc.planJourney(probe.id, { steps: [{ key: 'value', title: 'Value check', kind: 'check', expect: { op: 'equals', value: 1 } }] });
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', {}), /observed is required/);
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: Number.NaN }), /JSON-serializable/);
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: 1n }), /JSON-serializable/);
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: () => 1 }), /JSON-serializable/);
  const circular = {}; circular.self = circular;
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: circular }), /JSON-serializable/);
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: 'x'.repeat(1501) }), /at most 1500/);
  assert.throws(() => svc.recordJourneyStep(probe.id, 'value', { observed: 1, extra: true }), /unknown step input field/);
  assert.equal(svc.getRun(probe.id).journey.steps[0].status, 'pending');
  assert.equal(svc.recordJourneyStep(probe.id, 'value', { observed: 1, evidence: ' Observed synthetic API status ', note: ' checked locally ' }).journey.steps[0].evidence, 'Observed synthetic API status');
});

test('evidence steps require owner evidence and deterministic check failures carry mismatch evidence', () => {
  const { svc, persona, run } = setupJourney();
  svc.planJourney(run.id, { steps: [
    { key: 'attach', title: 'Attach owner note', kind: 'evidence' },
    { key: 'asserted', title: 'Owner evidence with assertion', kind: 'evidence', expect: { op: 'equals', value: 'ready' } },
    { key: 'status', title: 'Status is ok', kind: 'check', expect: { op: 'equals', value: 'ok' } },
  ] });
  assert.throws(() => svc.recordJourneyStep(run.id, 'attach', {}), /evidence is required/);
  assert.throws(() => svc.recordJourneyStep(run.id, 'attach', { evidence: '   ' }), /evidence is required/);
  assert.equal(svc.getRun(run.id).journey.steps[0].status, 'pending');
  let current = svc.recordJourneyStep(run.id, 'attach', { evidence: '  Owner-supplied synthetic note  ', note: ' synthetic ' });
  assert.equal(current.journey.steps[0].status, 'passed');
  assert.equal(current.journey.steps[0].evidence, 'Owner-supplied synthetic note');
  assert.equal(current.journey.steps[0].note, 'synthetic');
  assert.equal(current.journey.steps[0].observed, null);
  assert.equal(current.journey.steps[0].hasObserved, false);
  assert.throws(() => svc.recordJourneyStep(run.id, 'asserted', { observed: 'ready' }), /evidence is required/);
  assert.throws(() => svc.recordJourneyStep(run.id, 'asserted', { evidence: 'observed ready' }), /observed is required/);
  current = svc.recordJourneyStep(run.id, 'asserted', { observed: 'ready', evidence: 'Ready badge seen in synthetic fixture' });
  assert.equal(current.journey.steps[1].status, 'passed');
  current = svc.recordJourneyStep(run.id, 'status', { observed: 'broken' });
  const failed = current.journey.steps[2];
  assert.equal(failed.status, 'failed');
  assert.match(failed.mismatch, /Expected equals "ok"/);
  assert.match(failed.mismatch, /broken/);
  assert.match(failed.evidence, /Expected equals "ok"/);
  assert.match(failed.evidence, /broken/);
  assert.equal(failed.attempts, 1);
  assert.deepEqual(current.journey.summary.failedStepKeys, ['status']);
  assert.deepEqual(current.journey.summary.stepPassRate, { numerator: 2, denominator: 3, value: 2 / 3 });
  assert.equal(current.journey.summary.allStepsPassed, false);
  current = svc.recordJourneyStep(run.id, 'status', { observed: 'ok', evidence: 'Second owner-observed status was ok' });
  assert.equal(current.journey.steps[2].status, 'passed');
  assert.equal(current.journey.steps[2].attempts, 2);
  assert.equal(current.journey.steps[2].evidence, 'Second owner-observed status was ok');
  assert.equal(current.journey.steps[2].mismatch, null);
  assert.equal(current.journey.summary.attemptsTotal, 4);
  assert.deepEqual(current.journey.summary.stepPassRate, { numerator: 3, denominator: 3, value: 1 });

  const other = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Failure evidence run' });
  svc.planJourney(other.id, { steps: [{ key: 'check', title: 'Value check', kind: 'check', expect: { op: 'equals', value: 1 } }] });
  const withOwnerEvidence = svc.recordJourneyStep(other.id, 'check', { observed: 2, evidence: 'Owner observed 2 in synthetic fixture' });
  assert.equal(withOwnerEvidence.journey.steps[0].status, 'failed');
  assert.equal(withOwnerEvidence.journey.steps[0].evidence, 'Owner observed 2 in synthetic fixture');
  assert.match(withOwnerEvidence.journey.steps[0].mismatch, /observed 2/);
});

test('check ops treat null and type-mismatched observations as deterministic failures rather than passes', () => {
  const { svc, run } = setupJourney();
  svc.planJourney(run.id, { steps: [
    { key: 'exists', title: 'Email exists', kind: 'check', expect: { op: 'exists' } },
    { key: 'atLeast', title: 'Count at least 2', kind: 'check', expect: { op: 'atLeast', value: 2 } },
    { key: 'includes', title: 'Includes owner', kind: 'check', expect: { op: 'includes', value: 'owner' } },
  ] });
  let current = svc.recordJourneyStep(run.id, 'exists', { observed: null });
  assert.equal(current.journey.steps[0].status, 'failed');
  assert.match(current.journey.steps[0].mismatch, /Expected exists; observed null/);
  current = svc.recordJourneyStep(run.id, 'atLeast', { observed: '2' });
  assert.equal(current.journey.steps[1].status, 'failed');
  assert.match(current.journey.steps[1].mismatch, /observed "2"/);
  current = svc.recordJourneyStep(run.id, 'includes', { observed: 'admin' });
  assert.equal(current.journey.steps[2].status, 'failed');
  assert.match(current.journey.steps[2].mismatch, /observed "admin"/);
  assert.equal(current.journey.summary.failedSteps, 3);
  assert.equal(current.journey.summary.passedSteps, 0);
  assert.deepEqual(current.journey.summary.stepPassRate, { numerator: 0, denominator: 3, value: 0 });
});

test('fail-fast journeys stop later steps, allow retrying the failed step, and finish with steps unexecuted', () => {
  const { svc, persona, run } = setupJourney();
  const steps = [
    { key: 'open', title: 'Open synthetic page', kind: 'check', expect: { op: 'equals', value: 'ok' } },
    { key: 'submit', title: 'Submit synthetic form', kind: 'check', expect: { op: 'equals', value: 'ok' } },
    { key: 'confirm', title: 'Attach confirmation evidence', kind: 'evidence' },
  ];
  svc.planJourney(run.id, { steps, stopOnFailure: true });
  svc.recordJourneyStep(run.id, 'open', { observed: 'ok', evidence: 'fixture open ok' });
  let current = svc.recordJourneyStep(run.id, 'submit', { observed: 'validation_error' });
  assert.equal(current.journey.steps[1].status, 'failed');
  assert.match(current.journey.steps[1].evidence, /validation_error/);
  assert.equal(current.journey.summary.stoppedOnFailure, true);
  assert.throws(() => svc.recordJourneyStep(run.id, 'confirm', { evidence: 'late evidence' }), /journey is stopped after failed step submit/);
  assert.throws(() => svc.finishJourney(run.id, { taskSuccess: true, interactions: 2, durationMs: 10 }), /derived/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: 2 }), /durationMs/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: -1, durationMs: 10 }), /non-negative integer/);
  const finished = svc.finishJourney(run.id, { interactions: 2, durationMs: 10, notes: 'Stopped after failed synthetic submit' });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.taskSuccess, false);
  assert.equal(finished.evidence.includes('synthetic-journey-state'), false);
  assert.match(finished.evidence, /Steps: 1\/3 passed, 1 failed, 0 skipped, 1 not executed/);
  assert.match(finished.evidence, /Submit synthetic form/);
  assert.notEqual(finished.journey.finishedAt, null);
  assert.equal(finished.journey.runStatus, 'completed');
  assert.equal(finished.journey.taskSuccess, false);
  assert.deepEqual(finished.journey.summary, {
    declaredSteps: 3, executedSteps: 2, passedSteps: 1, failedSteps: 1, skippedSteps: 0, pendingSteps: 1,
    attemptsTotal: 2, stepPassRate: { numerator: 1, denominator: 2, value: 0.5 },
    completionRate: { numerator: 2, denominator: 3, value: 2 / 3 },
    allStepsPassed: false, stoppedOnFailure: true, pendingStepKeys: ['confirm'], failedStepKeys: ['submit'],
  });
  assert.throws(() => svc.recordJourneyStep(run.id, 'submit', { observed: 'ok' }), /only planned runs/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1, durationMs: 1 }), /only planned runs/);

  const retryRun = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Fail-fast retry journey' });
  svc.planJourney(retryRun.id, { steps, stopOnFailure: true });
  svc.recordJourneyStep(retryRun.id, 'open', { observed: 'ok' });
  let retry = svc.recordJourneyStep(retryRun.id, 'submit', { observed: 'validation_error' });
  assert.equal(retry.journey.summary.stoppedOnFailure, true);
  retry = svc.recordJourneyStep(retryRun.id, 'submit', { observed: 'ok', evidence: 'retry observed ok' });
  assert.equal(retry.journey.steps[1].status, 'passed');
  assert.equal(retry.journey.steps[1].attempts, 2);
  assert.equal(retry.journey.summary.stoppedOnFailure, false);
  retry = svc.recordJourneyStep(retryRun.id, 'confirm', { evidence: 'confirmation recorded' });
  assert.equal(retry.journey.summary.passedSteps, 3);
  assert.equal(retry.journey.summary.allStepsPassed, true);
  const done = svc.finishJourney(retryRun.id, { interactions: 3, durationMs: 25 });
  assert.equal(done.status, 'completed');
  assert.equal(done.taskSuccess, true);
  assert.equal(done.interactions, 3);
  assert.equal(done.recordedBy, 'local_runner');
});

test('finishJourney requires resolved steps, supports reasoned skips, and derives taskSuccess from step state', () => {
  const { svc, run } = setupJourney();
  svc.planJourney(run.id, { steps: [
    { key: 'login', title: 'Login works', kind: 'check', expect: { op: 'equals', value: true } },
    { key: 'mobile', title: 'Mobile check', kind: 'check', expect: { op: 'exists' } },
  ] });
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1, durationMs: 1 }), /pending steps: login, mobile/);
  svc.recordJourneyStep(run.id, 'login', { observed: true });
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1, durationMs: 1 }), /pending steps: mobile/);
  assert.throws(() => svc.skipJourneyStep(run.id, 'login', { reason: 'not applicable' }), /only pending steps can be skipped/);
  assert.throws(() => svc.skipJourneyStep(run.id, 'mobile', {}), /reason/);
  assert.throws(() => svc.skipJourneyStep(run.id, 'mobile', { reason: '   ' }), /reason/);
  const skipped = svc.skipJourneyStep(run.id, 'mobile', { reason: 'No synthetic mobile profile configured' });
  assert.equal(skipped.journey.steps[1].status, 'skipped');
  assert.equal(skipped.journey.steps[1].reason, 'No synthetic mobile profile configured');
  assert.throws(() => svc.skipJourneyStep(run.id, 'mobile', { reason: 'again' }), /only pending steps can be skipped/);
  assert.throws(() => svc.recordJourneyStep(run.id, 'mobile', { observed: 'x' }), /is skipped/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1 }), /durationMs/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: -1, durationMs: 1 }), /non-negative integer/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1, durationMs: 1, validationFailures: -1 }), /non-negative integer/);
  assert.throws(() => svc.finishJourney(run.id, { interactions: 1, durationMs: 1, taskSuccess: false }), /derived/);
  const finished = svc.finishJourney(run.id, {
    interactions: 1, durationMs: 500, validationFailures: 2, navigationIssues: 1, missingFeedback: 1, unnecessarySteps: 3,
    recoveryNotes: 'recovered', accessibilityIssues: 'none observed', mobileIssues: 'mobile profile skipped', missingPermissions: 'none',
    evidence: 'Supplemental owner evidence', notes: 'Owner note for synthetic run', recordedBy: 'owner',
  });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.taskSuccess, false);
  assert.equal(finished.validationFailures, 2); assert.equal(finished.navigationIssues, 1); assert.equal(finished.missingFeedback, 1); assert.equal(finished.unnecessarySteps, 3);
  assert.equal(finished.recoveryNotes, 'recovered'); assert.equal(finished.accessibilityIssues, 'none observed'); assert.equal(finished.mobileIssues, 'mobile profile skipped'); assert.equal(finished.missingPermissions, 'none');
  assert.equal(finished.notes, 'Owner note for synthetic run'); assert.equal(finished.recordedBy, 'owner');
  assert.equal(finished.journey.evidence, finished.evidence);
  assert.match(finished.evidence, /^Supplemental owner evidence\n\nLocal deterministic journey evidence/);
  assert.match(finished.evidence, /reason: No synthetic mobile profile configured/);
  assert.equal(finished.labels.evidenceType, 'synthetic_persona_result'); assert.equal(finished.labels.notHumanResearch, true);
  assert.equal(finished.journey.labels.evidenceType, 'synthetic_persona_journey_steps');
  const summary = finished.journey.summary;
  assert.equal(summary.declaredSteps, 2); assert.equal(summary.executedSteps, 1); assert.equal(summary.passedSteps, 1); assert.equal(summary.skippedSteps, 1); assert.equal(summary.pendingSteps, 0); assert.equal(summary.failedSteps, 0);
  assert.deepEqual(summary.stepPassRate, { numerator: 1, denominator: 1, value: 1 });
  assert.deepEqual(summary.completionRate, { numerator: 1, denominator: 2, value: 0.5 });
  assert.equal(summary.allStepsPassed, false);
  const raw = svc.db.prepare('SELECT evidence FROM synthetic_journey_runs WHERE id = ?').get(run.id).evidence;
  assert.match(raw, /^synthetic-journey-state:v1\n/);
  assert.equal(raw.includes('"status":"skipped"'), true);
});

test('journey state persists in the existing evidence column across service instances and closeRun keeps the plan', () => {
  const { db, svc, persona, run } = setupJourney();
  const steps = [
    { key: 'a', title: 'First check', kind: 'check', expect: { op: 'equals', value: 'ok' } },
    { key: 'b', title: 'Second check', kind: 'check', expect: { op: 'equals', value: 2 } },
  ];
  svc.planJourney(run.id, { steps });
  const second = new SyntheticUserService(db);
  assert.equal(second.getRun(run.id).journey.steps[0].status, 'pending');
  second.recordJourneyStep(run.id, 'a', { observed: 'ok' });
  second.recordJourneyStep(run.id, 'b', { observed: 2 });
  const third = new SyntheticUserService(db);
  assert.equal(third.getRun(run.id).journey.steps[0].status, 'passed');
  assert.equal(third.getRun(run.id).journey.summary.allStepsPassed, true);
  const finished = third.finishJourney(run.id, { interactions: 2, durationMs: 12 });
  assert.equal(finished.taskSuccess, true);
  const fourth = new SyntheticUserService(db);
  assert.equal(fourth.getJourney(run.id).summary.allStepsPassed, true);
  assert.equal(fourth.getRun(run.id).journey.steps[1].status, 'passed');
  assert.equal(fourth.getRun(run.id).evidence.startsWith('Local deterministic journey evidence'), true);
  const legacy = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Legacy manual synthetic journey' });
  assert.equal(legacy.journey, null); assert.equal(svc.getJourney(legacy.id), null);
  const recorded = svc.recordResult(legacy.id, { taskSuccess: true, interactions: 1, durationMs: 50, evidence: 'manual synthetic evidence' });
  assert.equal(recorded.evidence, 'manual synthetic evidence'); assert.equal(recorded.journey, null);
  const closedRun = svc.createRun({ projectId: 'p1', personaId: persona.id, title: 'Closed local journey' });
  svc.planJourney(closedRun.id, { steps });
  svc.recordJourneyStep(closedRun.id, 'a', { observed: 'ok' });
  const closed = svc.closeRun(closedRun.id, { status: 'cancelled', reason: 'Synthetic environment unavailable' });
  assert.equal(closed.status, 'cancelled'); assert.equal(closed.notes, 'Synthetic environment unavailable');
  assert.equal(closed.evidence, null);
  assert.equal(closed.journey.runStatus, 'cancelled');
  assert.equal(closed.journey.steps[0].status, 'passed'); assert.equal(closed.journey.steps[1].status, 'pending');
  assert.equal(svc.getJourney(closedRun.id).steps.length, 2);
  assert.throws(() => svc.recordJourneyStep(closedRun.id, 'b', { observed: 2 }), /only planned runs/);
});

test('project summary reports journey step denominators over completed journey runs without changing legacy task success rates', () => {
  const { svc, persona, run: allPass } = setupJourney();
  const newRun = (title) => svc.createRun({ projectId: 'p1', personaId: persona.id, title });
  const ok = (key) => ({ key, title: `Check ${key}`, kind: 'check', expect: { op: 'equals', value: 'ok' } });

  svc.planJourney(allPass.id, { steps: [ok('a'), ok('b')] });
  svc.recordJourneyStep(allPass.id, 'a', { observed: 'ok' });
  svc.recordJourneyStep(allPass.id, 'b', { observed: 'ok' });
  svc.finishJourney(allPass.id, { interactions: 2, durationMs: 100 });

  const stopped = newRun('Stopped journey');
  svc.planJourney(stopped.id, { steps: [ok('a'), ok('b'), ok('c')], stopOnFailure: true });
  svc.recordJourneyStep(stopped.id, 'a', { observed: 'ok' });
  svc.recordJourneyStep(stopped.id, 'b', { observed: 'bad' });
  svc.finishJourney(stopped.id, { interactions: 2, durationMs: 50 });

  const skipped = newRun('Skipped step journey');
  svc.planJourney(skipped.id, { steps: [ok('a'), ok('b')] });
  svc.recordJourneyStep(skipped.id, 'a', { observed: 'ok' });
  svc.skipJourneyStep(skipped.id, 'b', { reason: 'Not applicable in this synthetic fixture' });
  svc.finishJourney(skipped.id, { interactions: 1, durationMs: 20 });

  const legacy = newRun('Legacy manual journey');
  svc.recordResult(legacy.id, { taskSuccess: true, interactions: 4, durationMs: 400, evidence: 'manual synthetic evidence' });

  const pending = newRun('Unfinished planned journey');
  svc.planJourney(pending.id, { steps: [ok('a'), ok('b'), ok('c'), ok('d')] });

  const summary = svc.summary({ projectId: 'p1' });
  assert.equal(summary.totalRuns, 5); assert.equal(summary.completedRuns, 4); assert.equal(summary.plannedRuns, 1);
  assert.equal(summary.successes, 2); assert.equal(summary.failures, 2);
  assert.deepEqual(summary.taskSuccessRate, { numerator: 2, denominator: 4, value: 0.5 });
  assert.equal(summary.journeySteps.completedJourneyRuns, 3);
  assert.equal(summary.journeySteps.declaredSteps, 7);
  assert.equal(summary.journeySteps.executedSteps, 5);
  assert.equal(summary.journeySteps.passedSteps, 4);
  assert.equal(summary.journeySteps.failedSteps, 1);
  assert.equal(summary.journeySteps.skippedSteps, 1);
  assert.equal(summary.journeySteps.pendingSteps, 1);
  assert.deepEqual(summary.journeySteps.stepPassRate, { numerator: 4, denominator: 5, value: 0.8 });
  assert.deepEqual(summary.journeySteps.completionRate, { numerator: 5, denominator: 7, value: 5 / 7 });
  assert.match(summary.journeySteps.note, /evaluated steps \(passed \+ failed\)/);
  assert.match(summary.journeySteps.note, /No browser, emulator or network was executed/);
  assert.equal(summary.meanInteractions, 2.3);
  const empty = svc.summary({ projectId: 'p2' });
  assert.equal(empty.journeySteps.stepPassRate, null); assert.equal(empty.journeySteps.completionRate, null);
  assert.equal(empty.journeySteps.completedJourneyRuns, 0); assert.equal(empty.journeySteps.declaredSteps, 0);
});

test('local journey runner performs no network work and keeps explicit synthetic labels', () => {
  const { svc, run } = setupJourney();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('fetch must not be called by the local journey runner'); };
  try {
    svc.planJourney(run.id, { steps: [
      { key: 'status', title: 'Synthetic status is 200', kind: 'check', expect: { op: 'equals', value: 200 } },
      { key: 'note', title: 'Owner note', kind: 'evidence' },
    ] });
    svc.recordJourneyStep(run.id, 'status', { observed: 200 });
    svc.recordJourneyStep(run.id, 'note', { evidence: 'Owner supplied observation, no browser ran' });
    const finished = svc.finishJourney(run.id, { interactions: 2, durationMs: 5 });
    assert.equal(finished.taskSuccess, true);
    assert.equal(fetchCalls, 0);
    assert.equal(finished.applicationUrl, null);
    assert.equal(finished.journey.runner, 'local_deterministic_checks');
    assert.equal(finished.journey.labels.syntheticOnly, true);
    assert.equal(finished.journey.labels.humanResearch, false);
    assert.equal(finished.journey.labels.browserExecuted, false);
    assert.equal(finished.journey.labels.networkExecuted, false);
    assert.equal(finished.journey.labels.localChecksExecuted, true);
    assert.equal(finished.labels.evidenceType, 'synthetic_persona_result');
    assert.equal(finished.labels.notHumanResearch, true);
    assert.equal(finished.journey.capabilities.browser, false);
    assert.equal(finished.journey.capabilities.network, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('journey evidence storage budget errors do not persist the rejected step state', () => {
  const { svc, run } = setupJourney();
  const steps = Array.from({ length: 10 }, (_, i) => ({ key: `e${i + 1}`, title: `Evidence step ${i + 1}`, kind: 'evidence' }));
  svc.planJourney(run.id, { steps });
  let threwAt = null;
  for (let i = 1; i <= 10; i++) {
    try { svc.recordJourneyStep(run.id, `e${i}`, { evidence: 'x'.repeat(1400) }); }
    catch (error) { threwAt = i; assert.match(error.message, /storage budget/); break; }
  }
  assert.ok(threwAt !== null && threwAt > 1 && threwAt <= 10, `expected a budget failure after some steps, got ${threwAt}`);
  const after = svc.getRun(run.id);
  assert.equal(after.journey.summary.passedSteps, threwAt - 1);
  assert.equal(after.journey.steps[threwAt - 1].status, 'pending');
  assert.equal(after.journey.steps[threwAt - 1].evidence, null);
  assert.equal(after.journey.summary.pendingSteps, 10 - (threwAt - 1));
});

test('finishJourney trims the human-readable evidence summary when JSON escaping fills the storage budget', () => {
  const { svc, run } = setupJourney();
  const steps = Array.from({ length: 5 }, (_, i) => ({ key: `q${i + 1}`, title: `Quoted evidence ${i + 1}`, kind: 'evidence' }));
  svc.planJourney(run.id, { steps });
  const tricky = `${'"\\\n'.repeat(150)}end`;
  for (let i = 1; i <= 5; i++) svc.recordJourneyStep(run.id, `q${i}`, { evidence: tricky });
  const finished = svc.finishJourney(run.id, { interactions: 5, durationMs: 10, evidence: 'Owner "quoted" note' });
  assert.equal(finished.taskSuccess, true);
  assert.equal(finished.journey.summary.passedSteps, 5);
  assert.equal(finished.journey.steps[0].evidence, tricky);
  assert.equal(finished.evidence.startsWith('Owner "quoted" note\n\nLocal deterministic journey evidence'), true);
  assert.equal(finished.evidence.endsWith('…'), true);
  assert.equal(finished.evidence.includes('synthetic-journey-state'), false);
  const raw = svc.db.prepare('SELECT evidence FROM synthetic_journey_runs WHERE id = ?').get(run.id).evidence;
  assert.equal(raw.length <= 8000, true);
  assert.match(raw, /^synthetic-journey-state:v1\n/);
});
