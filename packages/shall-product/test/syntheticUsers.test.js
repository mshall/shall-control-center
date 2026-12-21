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
