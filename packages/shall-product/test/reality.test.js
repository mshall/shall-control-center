import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { RealityService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Reality project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const opts = { observedAt: new Date().toISOString(), sourceRevision: 'rev-1', environment: 'synthetic-test', freshnessTtlSeconds: 86400, confidence: 0.9 };

test('reality engine derives capability state from fresh evidence across seven dimensions', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'appointment-booking', name: 'Appointment Booking', businessOutcome: 'Book appointments without conflicts', currentRevision: 'rev-1', environment: 'synthetic-test' });
  assert.equal(cap.state, 'proposed'); assert.equal(cap.missingDimensions.length, 7);
  assert.deepEqual(cap.nextStep, { state: 'specified', dimension: 'requirements' });
  let c = svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'docs/requirements.md', ...opts });
  assert.equal(c.state, 'specified');
  c = svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  assert.equal(c.state, 'implemented');
  c = svc.addEvidence(cap.id, { dimension: 'integration', evidenceType: 'api_verification', reference: 'synthetic-api-test.json', ...opts });
  assert.equal(c.state, 'connected');
  c = svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'test_execution', reference: 'booking-test.log', ...opts });
  assert.equal(c.state, 'test_passing');
  c = svc.addEvidence(cap.id, { dimension: 'runtime', evidenceType: 'runtime_health', reference: 'runtime-health.json', ...opts });
  assert.equal(c.state, 'runtime_verified');
  c = svc.addEvidence(cap.id, { dimension: 'user_journey', evidenceType: 'synthetic_workflow', reference: 'journey-recording.json', ...opts });
  assert.equal(c.state, 'journey_verified');
  c = svc.addEvidence(cap.id, { dimension: 'business_outcome', evidenceType: 'business_metric', reference: 'synthetic-metric.json', ...opts });
  assert.equal(c.state, 'business_verified');
  c = svc.addEvidence(cap.id, { dimension: 'operational_readiness', evidenceType: 'runtime_health', reference: 'ops-readiness.json', ...opts });
  assert.equal(c.state, 'operationally_verified');
  assert.deepEqual(c.missingDimensions, []);
  assert.equal(c.freshness.fresh, 8); assert.equal(c.freshness.stale, 0);
  const proof = svc.proof(cap.id);
  assert.equal(proof.proof.length, 8); assert.equal(proof.verifiedState, 'operationally_verified');
  assert.equal(svc.readiness({ projectId: 'p1' }).ready, true);
});

test('reality evidence freshness: TTL, revision change and environment change make claims stale', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'freshness-check', name: 'Freshness check', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  assert.equal(svc.get(cap.id).state, 'implemented');
  const changed = svc.setRevision(cap.id, { revision: 'rev-2' });
  assert.equal(changed.state, 'proposed'); assert.equal(changed.freshness.stale, 2);
  assert.ok(changed.evidence.every((e) => e.staleReasons.includes('source_revision_changed')));
  const fresh = svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements-v2.md', ...opts, sourceRevision: 'rev-2' });
  assert.equal(fresh.state, 'specified');
  const env = svc.setRevision(cap.id, { revision: 'rev-2', environment: 'different-environment' });
  assert.equal(env.state, 'proposed'); assert.ok(env.evidence.find((e) => e.sourceRevision === 'rev-2').staleReasons.includes('environment_changed'));
  const expired = svc.create({ projectId: 'p1', featureKey: 'expired-evidence', name: 'Expired evidence' });
  const old = new Date(Date.now() - 10_000).toISOString();
  const res = svc.addEvidence(expired.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'old.md', observedAt: old, freshnessTtlSeconds: 1 });
  assert.equal(res.state, 'proposed'); assert.equal(res.evidence[0].stale, true); assert.deepEqual(res.evidence[0].staleReasons, ['ttl_expired']);
  assert.throws(() => svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'x', observedAt: new Date(Date.now() + 3600_000).toISOString() }), /cannot be in the future/);
  assert.throws(() => svc.addEvidence(cap.id, { dimension: 'made_up', evidenceType: 'commit', reference: 'x' }), /dimension/);
  assert.throws(() => svc.addEvidence(cap.id, { dimension: 'runtime', evidenceType: 'made_up', reference: 'x' }), /evidence type/);
});

test('mandatory unverified requirements cap the verified state and appear as blockers in SHOW ME PROOF', () => {
  const db = setup();
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('pr1','p1','Booking requirement','Booking','completed','plan')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('req1','pr1','p1','R1','Conflicting bookings must be prevented','implemented')").run();
  const svc = new RealityService(db);
  const cap = svc.create({ projectId: 'p1', featureKey: 'blocking-booking', name: 'Blocking booking', requirementIds: ['req1'], currentRevision: 'rev-1', environment: 'synthetic-test' });
  for (const [dimension, evidenceType, reference] of [
    ['requirements','source_reference','requirements.md'], ['implementation','commit','abc1234'], ['integration','api_verification','api.json'],
    ['implementation','test_execution','tests.log'], ['runtime','runtime_health','health.json'], ['user_journey','synthetic_workflow','journey.json'],
    ['business_outcome','business_metric','metric.json'], ['operational_readiness','runtime_health','ops.json'],
  ]) svc.addEvidence(cap.id, { dimension, evidenceType, reference, ...opts });
  const assessed = svc.get(cap.id);
  assert.equal(assessed.evidenceState, 'operationally_verified');
  assert.equal(assessed.verifiedState, 'test_passing'); assert.equal(assessed.state, 'test_passing');
  assert.equal(assessed.requirementBlocked, true); assert.equal(assessed.blockingRequirements[0].id, 'req1');
  assert.equal(assessed.nextStep.state, 'resolve_requirement_blockers');
  const proof = svc.proof(cap.id);
  assert.equal(proof.requirementBlockers[0].reason, 'requirement_not_verified');
  db.prepare("UPDATE prompt_requirements SET status='verified', evidence='Independent evidence', verified_by='reviewer', verified_at=? WHERE id='req1'").run(new Date().toISOString());
  assert.equal(svc.get(cap.id).state, 'operationally_verified');
});

test('incidents override the computed state and readiness is boolean facts without an arbitrary score', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'booking', name: 'Booking' });
  assert.equal(svc.readiness({ projectId: 'p1' }).ready, false);
  const incident = svc.reportIncident(cap.id, { state: 'degraded', reason: 'Synthetic dependency outage' });
  assert.equal(incident.state, 'degraded'); assert.equal(incident.incident.reason, 'Synthetic dependency outage');
  assert.throws(() => svc.reportIncident(cap.id, { state: 'degraded' }), /reason/);
  assert.equal(svc.clearIncident(cap.id).incident, null);
  assert.match(svc.readiness({ projectId: 'p1' }).policy, /no arbitrary score/);
  assert.throws(() => svc.readiness({ projectId: 'p2 ' }), /project not found/);
});
