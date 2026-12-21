import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { RealityService, REALITY_RECEIPT_KINDS } from '../src/index.js';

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

const receiptBase = (overrides = {}) => ({
  kind: 'test',
  command: 'node --test packages/shall-product/test/reality.test.js',
  exitCode: 0,
  outputDigest: 'A'.repeat(64),
  outputExcerpt: '4 tests, 4 pass',
  observedAt: new Date().toISOString(),
  sourceRevision: 'rev-1',
  environment: 'synthetic-test',
  freshnessTtlSeconds: 86400,
  confidence: 0.9,
  provenance: { source: 'owner-terminal', recordedBy: 'owner@synthetic.invalid', note: 'synthetic local run' },
  ...overrides,
});

test('reality receipts: a passing local test receipt becomes fresh evidence and moves the matrix', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-matrix', name: 'Receipt matrix', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  svc.addEvidence(cap.id, { dimension: 'integration', evidenceType: 'api_verification', reference: 'api.json', ...opts });
  assert.equal(svc.get(cap.id).state, 'connected');
  const observedAt = new Date().toISOString();
  const result = svc.ingestReceipt(cap.id, receiptBase({ observedAt }));
  assert.equal(result.deduped, false);
  assert.equal(result.receipt.status, 'passed');
  assert.equal(result.receipt.exitCode, 0);
  assert.equal(result.receipt.countsAsEvidence, true);
  assert.equal(result.receipt.outputDigest, `sha256:${'a'.repeat(64)}`);
  assert.equal(result.receipt.observedAt, observedAt);
  assert.equal(result.receipt.stale, false);
  assert.deepEqual(result.receipt.staleReasons, []);
  assert.deepEqual(result.receipt.provenance, receiptBase().provenance);
  assert.equal(result.receipt.incident, null);
  assert.equal(result.capability.state, 'test_passing');
  assert.equal(result.capability.evidence.length, 4);
  const evidence = result.capability.evidence.find((e) => e.id === result.receipt.evidenceId);
  assert.ok(evidence);
  assert.equal(evidence.reference, `receipt://${result.receipt.id}`);
  assert.equal(evidence.evidenceType, 'test_execution');
  assert.equal(evidence.dimension, 'implementation');
  assert.equal(evidence.verifiedBy, 'owner@synthetic.invalid');
  assert.equal(evidence.confidence, 0.9);
  assert.equal(evidence.freshnessTtlSeconds, 86400);
  assert.equal(evidence.stale, false);
  assert.equal(svc.proof(cap.id).proof.some((e) => e.id === result.receipt.evidenceId), true);
  const listed = svc.listReceipts(cap.id);
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0], result.receipt);
  assert.deepEqual(svc.getReceipt(result.receipt.id), result.receipt);
  assert.equal(svc.getReceipt('rr_missing'), null);
  assert.equal(svc.getReceipt(), null);
});

test('reality receipts: explicit receipt fields are validated and rejected writes leave no state behind', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-validation', name: 'Receipt validation', currentRevision: 'rev-1', environment: 'synthetic-test' });
  const base = receiptBase();
  assert.throws(() => svc.ingestReceipt('missing', base), /capability not found/);
  assert.throws(() => svc.ingestReceipt(cap.id, null), /receipt must be an object/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, kind: 'deploy' }), /kind must be command, test or browser_run/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, command: '   ' }), /command must be text/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, shell: true }), /unknown receipt field: shell/);
  for (const exitCode of [undefined, '0', -1, 256, 1.5, null]) assert.throws(() => svc.ingestReceipt(cap.id, { ...base, exitCode }), /exitCode must be an integer between 0 and 255/);
  for (const outputDigest of [undefined, '', 'deadbeef', 'sha256:zzzz', 123]) assert.throws(() => svc.ingestReceipt(cap.id, { ...base, outputDigest }), /outputDigest must be a SHA-256 hex digest/);
  for (const outputExcerpt of [undefined, '', '   ', 'x'.repeat(4001)]) assert.throws(() => svc.ingestReceipt(cap.id, { ...base, outputExcerpt }), /outputExcerpt must be text/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, observedAt: undefined }), /observedAt must be an ISO timestamp/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, observedAt: 'not-a-date' }), /observedAt must be an ISO timestamp/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, observedAt: new Date(Date.now() + 3600_000).toISOString() }), /cannot be in the future/);
  for (const freshnessTtlSeconds of [0, -1, 1.5, 31536001, 'x']) assert.throws(() => svc.ingestReceipt(cap.id, { ...base, freshnessTtlSeconds }), /freshnessTtlSeconds must be/);
  for (const confidence of [-0.1, 1.1, 'x']) assert.throws(() => svc.ingestReceipt(cap.id, { ...base, confidence }), /confidence must be/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, dimension: 'made_up' }), /dimension/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, evidenceType: 'browser_trace' }), /evidenceType is not valid for a test receipt/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, provenance: undefined }), /provenance must be an object/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, provenance: { source: 'owner-terminal' } }), /provenance\.recordedBy must be text/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, provenance: { ...base.provenance, extra: 'x' } }), /unknown provenance field/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, incident: { state: 'regressed', reason: 'no' } }), /incident can only be linked to a failed receipt/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, exitCode: 1, incident: { state: 'bad', reason: 'x' } }), /incident state must be/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, exitCode: 1, incident: { state: 'regressed' } }), /incident\.reason must be text/);
  assert.throws(() => svc.ingestReceipt(cap.id, { ...base, exitCode: 1, incident: { state: 'regressed', reason: 'x', extra: true } }), /unknown incident field/);
  assert.equal(svc.get(cap.id).state, 'proposed');
  assert.equal(svc.get(cap.id).evidence.length, 0);
  assert.deepEqual(svc.listReceipts(cap.id), []);
  assert.throws(() => svc.listReceipts(cap.id, { status: 'other' }), /status must be passed or failed/);
  assert.throws(() => svc.listReceipts(cap.id, { incidentLinked: 'yes' }), /incidentLinked must be a boolean/);
  assert.throws(() => svc.listReceipts('missing'), /capability not found/);
});

test('reality receipts: TTL, revision and environment changes make receipts stale and replay cannot relabel an old run', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-staleness', name: 'Receipt staleness', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  svc.addEvidence(cap.id, { dimension: 'integration', evidenceType: 'api_verification', reference: 'api.json', ...opts });
  const firstObserved = new Date().toISOString();
  const first = svc.ingestReceipt(cap.id, receiptBase({ observedAt: firstObserved })).receipt;
  assert.equal(svc.get(cap.id).state, 'test_passing');

  svc.setRevision(cap.id, { revision: 'rev-2' });
  let capability = svc.get(cap.id);
  assert.equal(capability.state, 'proposed');
  const revisionStale = svc.getReceipt(first.id);
  assert.equal(revisionStale.stale, true);
  assert.ok(revisionStale.staleReasons.includes('source_revision_changed'));
  const staleEvidence = capability.evidence.find((e) => e.id === first.evidenceId);
  assert.equal(staleEvidence.stale, true);
  assert.ok(staleEvidence.staleReasons.includes('source_revision_changed'));

  const replay = svc.ingestReceipt(cap.id, receiptBase({ observedAt: firstObserved }));
  assert.equal(replay.deduped, true);
  assert.equal(replay.receipt.stale, true);
  assert.equal(svc.get(cap.id).evidence.length, 4);
  assert.equal(svc.listReceipts(cap.id).length, 1);
  assert.throws(() => svc.ingestReceipt(cap.id, receiptBase({ observedAt: firstObserved, sourceRevision: 'rev-2' })), /receipt already recorded with different values/);
  assert.equal(svc.get(cap.id).evidence.length, 4);

  const secondObserved = new Date(Date.parse(firstObserved) + 1000).toISOString();
  const second = svc.ingestReceipt(cap.id, receiptBase({ observedAt: secondObserved, sourceRevision: 'rev-2' }));
  assert.equal(second.deduped, false);
  assert.equal(second.receipt.stale, false);
  svc.addEvidence(cap.id, { ...opts, dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements-v2.md', sourceRevision: 'rev-2' });
  svc.addEvidence(cap.id, { ...opts, dimension: 'implementation', evidenceType: 'commit', reference: 'def5678', sourceRevision: 'rev-2' });
  svc.addEvidence(cap.id, { ...opts, dimension: 'integration', evidenceType: 'api_verification', reference: 'api-v2.json', sourceRevision: 'rev-2' });
  assert.equal(svc.get(cap.id).state, 'test_passing');

  svc.setRevision(cap.id, { revision: 'rev-2', environment: 'different-environment' });
  capability = svc.get(cap.id);
  assert.equal(capability.evidence.every((e) => e.staleReasons.includes('environment_changed')), true);
  assert.equal(svc.getReceipt(second.receipt.id).staleReasons.includes('environment_changed'), true);

  const thirdObserved = new Date(Date.parse(firstObserved) + 2000).toISOString();
  const third = svc.ingestReceipt(cap.id, receiptBase({ observedAt: thirdObserved, sourceRevision: 'rev-2', environment: 'different-environment' }));
  assert.equal(third.receipt.stale, false);
  svc.addEvidence(cap.id, { ...opts, dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements-v3.md', sourceRevision: 'rev-2', environment: 'different-environment' });
  svc.addEvidence(cap.id, { ...opts, dimension: 'implementation', evidenceType: 'commit', reference: 'ghi9012', sourceRevision: 'rev-2', environment: 'different-environment' });
  svc.addEvidence(cap.id, { ...opts, dimension: 'integration', evidenceType: 'api_verification', reference: 'api-v3.json', sourceRevision: 'rev-2', environment: 'different-environment' });
  assert.equal(svc.get(cap.id).state, 'test_passing');

  const expiredCap = svc.create({ projectId: 'p1', featureKey: 'receipt-expired', name: 'Receipt expired', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(expiredCap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(expiredCap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  const old = new Date(Date.now() - 10_000).toISOString();
  const expired = svc.ingestReceipt(expiredCap.id, receiptBase({ observedAt: old, freshnessTtlSeconds: 1 }));
  assert.equal(expired.receipt.stale, true);
  assert.deepEqual(expired.receipt.staleReasons, ['ttl_expired']);
  assert.equal(expired.capability.state, 'implemented');
  assert.equal(expired.capability.freshness.stale, 1);
  const expiredEvidence = expired.capability.evidence.find((e) => e.id === expired.receipt.evidenceId);
  assert.equal(expiredEvidence.stale, true);
  assert.deepEqual(expiredEvidence.staleReasons, ['ttl_expired']);
});

test('reality receipts: identical ingestion dedupes, changed payload conflicts, and distinct runs stay distinct', () => {
  const db = setup(); const svc = new RealityService(db);
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-dedupe', name: 'Receipt dedupe', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  const base = receiptBase();
  const first = svc.ingestReceipt(cap.id, base);
  const second = svc.ingestReceipt(cap.id, receiptBase({ ...base, provenance: { ...base.provenance } }));
  assert.equal(second.deduped, true);
  assert.equal(second.receipt.id, first.receipt.id);
  assert.equal(second.capability.evidence.length, 3);
  assert.equal(svc.listReceipts(cap.id).length, 1);
  assert.equal(svc.get(cap.id).freshness.fresh, 3);
  for (const change of [{ outputExcerpt: 'changed excerpt' }, { freshnessTtlSeconds: 3600 }, { confidence: 0.5 }, { provenance: { ...base.provenance, note: 'changed' } }, { environment: 'another-env' }, { dimension: 'runtime' }]) {
    assert.throws(() => svc.ingestReceipt(cap.id, receiptBase({ ...base, ...change })), /receipt already recorded with different values/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) c FROM reality_receipts').get().c, 1);
  assert.equal(svc.get(cap.id).evidence.length, 3);

  const nextObserved = new Date(Date.parse(base.observedAt) + 1000).toISOString();
  const next = svc.ingestReceipt(cap.id, receiptBase({ ...base, observedAt: nextObserved }));
  assert.equal(next.deduped, false);
  assert.notEqual(next.receipt.id, first.receipt.id);
  assert.equal(svc.listReceipts(cap.id).length, 2);
  assert.equal(svc.get(cap.id).evidence.length, 4);

  const other = svc.create({ projectId: 'p1', featureKey: 'receipt-dedupe-other', name: 'Other receipt dedupe', currentRevision: 'rev-1', environment: 'synthetic-test' });
  const copied = svc.ingestReceipt(other.id, base);
  assert.equal(copied.deduped, false);
  assert.notEqual(copied.receipt.id, first.receipt.id);
  assert.equal(copied.receipt.capabilityId, other.id);

  assert.equal(svc.listReceipts(cap.id, { status: 'passed' }).length, 2);
  assert.equal(svc.listReceipts(cap.id, { status: 'failed' }).length, 0);
  assert.equal(svc.listReceipts(cap.id, { incidentLinked: true }).length, 0);
});

test('reality receipts: failed runs never count as passing evidence and can link explicitly to an incident', () => {
  const svc = new RealityService(setup());
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-failures', name: 'Receipt failures', currentRevision: 'rev-1', environment: 'synthetic-test' });
  svc.addEvidence(cap.id, { dimension: 'requirements', evidenceType: 'source_reference', reference: 'requirements.md', ...opts });
  svc.addEvidence(cap.id, { dimension: 'implementation', evidenceType: 'commit', reference: 'abc1234', ...opts });
  svc.addEvidence(cap.id, { dimension: 'integration', evidenceType: 'api_verification', reference: 'api.json', ...opts });
  const passing = svc.ingestReceipt(cap.id, receiptBase({ observedAt: new Date().toISOString() }));
  assert.equal(passing.capability.state, 'test_passing');
  const evidenceBefore = passing.capability.evidence.length;

  const failedObserved = new Date(Date.parse(passing.receipt.observedAt) + 1000).toISOString();
  const failed = svc.ingestReceipt(cap.id, receiptBase({ observedAt: failedObserved, exitCode: 2, outputDigest: 'b'.repeat(64), outputExcerpt: '1 test failed' }));
  assert.equal(failed.deduped, false);
  assert.equal(failed.receipt.status, 'failed');
  assert.equal(failed.receipt.countsAsEvidence, false);
  assert.equal(failed.receipt.evidenceId, null);
  assert.equal(failed.receipt.stale, false);
  assert.equal(failed.receipt.incident, null);
  assert.equal(failed.capability.state, 'test_passing');
  assert.equal(failed.capability.evidence.length, evidenceBefore);
  assert.equal(failed.capability.incident, null);
  assert.equal(svc.proof(cap.id).proof.length, evidenceBefore);
  assert.equal(svc.listReceipts(cap.id, { status: 'failed' }).length, 1);
  assert.equal(svc.listReceipts(cap.id, { incidentLinked: true }).length, 0);

  const incidentObserved = new Date(Date.parse(failedObserved) + 1000).toISOString();
  const linked = svc.ingestReceipt(cap.id, receiptBase({
    observedAt: incidentObserved, exitCode: 1, outputDigest: 'c'.repeat(64), outputExcerpt: 'browser run crashed',
    incident: { state: 'regressed', reason: 'Synthetic command failure' },
  }));
  assert.equal(linked.receipt.status, 'failed');
  assert.equal(linked.capability.state, 'regressed');
  assert.equal(linked.capability.incident.state, 'regressed');
  assert.equal(linked.capability.incident.reason, `Synthetic command failure [receipt ${linked.receipt.id}]`);
  assert.deepEqual({ state: linked.receipt.incident.state, reason: linked.receipt.incident.reason }, { state: 'regressed', reason: 'Synthetic command failure' });
  assert.equal(linked.receipt.incident.at, linked.receipt.createdAt);
  assert.equal(linked.capability.evidence.length, evidenceBefore);
  assert.equal(svc.listReceipts(cap.id, { incidentLinked: true }).length, 1);
  assert.equal(svc.listReceipts(cap.id, { status: 'failed' }).length, 2);

  const replay = svc.ingestReceipt(cap.id, receiptBase({
    observedAt: incidentObserved, exitCode: 1, outputDigest: 'c'.repeat(64), outputExcerpt: 'browser run crashed',
    incident: { state: 'regressed', reason: 'Synthetic command failure' },
  }));
  assert.equal(replay.deduped, true);
  assert.equal(replay.capability.state, 'regressed');
  svc.clearIncident(cap.id);
  assert.equal(svc.get(cap.id).state, 'test_passing');
  const afterClear = svc.ingestReceipt(cap.id, receiptBase({
    observedAt: incidentObserved, exitCode: 1, outputDigest: 'c'.repeat(64), outputExcerpt: 'browser run crashed',
    incident: { state: 'regressed', reason: 'Synthetic command failure' },
  }));
  assert.equal(afterClear.deduped, true);
  assert.equal(afterClear.capability.incident, null);
  assert.equal(afterClear.capability.state, 'test_passing');
  assert.equal(svc.getReceipt(linked.receipt.id).incident.state, 'regressed');

  const neverPassed = svc.create({ projectId: 'p1', featureKey: 'receipt-failed-only', name: 'Failed only', currentRevision: 'rev-1', environment: 'synthetic-test' });
  for (const [dimension, evidenceType, reference] of [['requirements','source_reference','requirements.md'], ['implementation','commit','abc1234'], ['integration','api_verification','api.json']]) {
    svc.addEvidence(neverPassed.id, { dimension, evidenceType, reference, ...opts });
  }
  const onlyFailure = svc.ingestReceipt(neverPassed.id, receiptBase({ observedAt: new Date().toISOString(), exitCode: 3, outputDigest: 'd'.repeat(64), outputExcerpt: 'failed' }));
  assert.equal(onlyFailure.capability.state, 'connected');
  assert.equal(onlyFailure.capability.evidence.some((e) => e.evidenceType === 'test_execution'), false);
});

test('reality receipts: command, test and browser-run kinds map to kind-appropriate evidence without bypassing the matrix', () => {
  const svc = new RealityService(setup());
  assert.deepEqual(REALITY_RECEIPT_KINDS, ['command','test','browser_run']);
  const cap = svc.create({ projectId: 'p1', featureKey: 'receipt-kinds', name: 'Receipt kinds', currentRevision: 'rev-1', environment: 'synthetic-test' });
  for (const [dimension, evidenceType, reference] of [
    ['requirements','source_reference','requirements.md'], ['implementation','commit','abc1234'], ['integration','api_verification','api.json'],
  ]) svc.addEvidence(cap.id, { dimension, evidenceType, reference, ...opts });
  assert.equal(svc.get(cap.id).state, 'connected');
  let observed = Date.now();
  const stamp = () => new Date(observed += 1000).toISOString();

  const command = svc.ingestReceipt(cap.id, receiptBase({ kind: 'command', command: 'npm run build', observedAt: stamp(), outputDigest: '1'.repeat(64) }));
  assert.equal(command.receipt.dimension, 'implementation');
  assert.equal(command.receipt.evidenceType, 'build_output');
  assert.equal(command.capability.state, 'connected');

  const testRun = svc.ingestReceipt(cap.id, receiptBase({ kind: 'test', command: 'npm test', observedAt: stamp(), outputDigest: '2'.repeat(64) }));
  assert.equal(testRun.receipt.dimension, 'implementation');
  assert.equal(testRun.receipt.evidenceType, 'test_execution');
  assert.equal(testRun.capability.state, 'test_passing');

  const browserRun = svc.ingestReceipt(cap.id, receiptBase({ kind: 'browser_run', command: 'node scripts/browser-smoke.mjs', observedAt: stamp(), outputDigest: '3'.repeat(64) }));
  assert.equal(browserRun.receipt.dimension, 'runtime');
  assert.equal(browserRun.receipt.evidenceType, 'browser_trace');
  assert.equal(browserRun.capability.state, 'runtime_verified');

  const journeyRun = svc.ingestReceipt(cap.id, receiptBase({ kind: 'browser_run', command: 'node scripts/journey.mjs', evidenceType: 'synthetic_workflow', dimension: 'user_journey', observedAt: stamp(), outputDigest: '4'.repeat(64) }));
  assert.equal(journeyRun.receipt.dimension, 'user_journey');
  assert.equal(journeyRun.receipt.evidenceType, 'synthetic_workflow');
  assert.equal(journeyRun.capability.state, 'journey_verified');
  assert.equal(journeyRun.capability.freshness.fresh, 7);

  const api = svc.ingestReceipt(cap.id, receiptBase({ kind: 'command', command: 'node scripts/api-check.mjs', evidenceType: 'api_verification', observedAt: stamp(), outputDigest: '5'.repeat(64) }));
  assert.equal(api.receipt.evidenceType, 'api_verification');

  assert.throws(() => svc.ingestReceipt(cap.id, receiptBase({ kind: 'browser_run', command: 'bad', evidenceType: 'test_execution', observedAt: stamp(), outputDigest: '6'.repeat(64) })), /evidenceType is not valid for a browser_run receipt/);
  assert.throws(() => svc.ingestReceipt(cap.id, receiptBase({ kind: 'command', command: 'bad', evidenceType: 'test_execution', observedAt: stamp(), outputDigest: '7'.repeat(64) })), /evidenceType is not valid for a command receipt/);
  assert.equal(svc.listReceipts(cap.id).length, 5);
});
