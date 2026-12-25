// W787 — durable Local CI evidence/policy store + trusted gate provider tests.
// Synthetic DB rows only (in-memory SQLite); no network, no credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  createLocalCIEvidence,
  createLocalCIPolicy,
  localCISha256,
  normalizeLocalCIPolicy,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  createLocalCIEvidenceStore,
  createLocalCIGateProvider,
  resolveLocalCIMergeGateMode,
} from '../src/localCIEvidenceStore.js';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
const COMMIT = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const BASE = 'c'.repeat(40);

const POLICY_INPUT = {
  policyId: 'w787-store-policy',
  version: 1,
  requiredTests: ['unit'],
  requiredSecurityChecks: ['secret-scan'],
  requiredArchitectureChecks: ['arch-smoke'],
  requiredArchitectures: ['arm64'],
  freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
  review: { minimumApprovals: 1 },
  ownership: { requiredOwnerId: 'dev-1', requiredBranch: 'main' },
  mergeAuthorization: { authorizedActors: ['merger-1'], authorizedRoles: ['maintainer'], prohibitSelfAuthorization: false },
  requiredRuntimeVersions: { node: 'v24.15.0' },
};

function evidenceInput(overrides = {}) {
  const checks = overrides.checks ?? [
    { id: 'unit', category: 'test', status: 'pass' },
    { id: 'secret-scan', category: 'security', status: 'pass' },
    { id: 'arch-smoke', category: 'architecture', status: 'pass' },
  ];
  const { checks: _checks, ...rest } = overrides;
  return {
    evidenceId: 'ev-1',
    repoId: 'repo-1',
    branch: 'main',
    commitSha: COMMIT,
    treeHash: TREE,
    baseSha: BASE,
    candidateId: 'cand-1',
    mergeTrainId: null,
    deviceId: 'dev-1',
    os: 'darwin',
    architecture: 'arm64',
    runtimeVersions: { node: 'v24.15.0' },
    toolchainVersions: { git: '2.54.0' },
    lockfileHashes: { 'package-lock.json': sha('lock-1') },
    configHashes: { 'package.json': sha('config-1') },
    suiteId: 'suite-1',
    startedAt: iso(NOW - 180_000),
    endedAt: iso(NOW - 60_000),
    checks,
    artifactHashes: { 'artifact.txt': sha('artifact-1') },
    logDigest: sha('log-1'),
    policyId: POLICY_INPUT.policyId,
    policyVersion: 1,
    ...rest,
  };
}

function makeStore(options = {}) {
  const db = new DatabaseSync(':memory:');
  const store = createLocalCIEvidenceStore({ db, now: () => NOW, ...options });
  return { db, store };
}

const candidateFor = () => ({
  candidateId: 'cand-1',
  taskId: 'task-1',
  repoId: 'repo-1',
  branch: 'main',
  commitSha: COMMIT,
  treeHash: TREE,
  baseSha: BASE,
  targetTipSha: BASE,
  mergeTrainId: null,
  configHashes: { 'package.json': sha('config-1') },
  lockfileHashes: { 'package-lock.json': sha('lock-1') },
  runtimeVersions: { node: 'v24.15.0' },
  toolchainVersions: { git: '2.54.0' },
});

const requirementsFor = () => ({
  reviews: [{ reviewerId: 'reviewer-1', commitSha: COMMIT, state: 'approved', at: iso(NOW - 5_000) }],
  ownership: [{ ownerId: 'dev-1', taskId: 'task-1', branch: 'main', status: 'active' }],
  authorization: {
    authorizationId: 'auth-1', actorId: 'merger-1', role: 'maintainer', commitSha: COMMIT, baseSha: BASE,
    policyId: POLICY_INPUT.policyId, policyVersion: 1, issuedAt: iso(NOW - 5_000),
  },
});

// ---------------------------------------------------------------------------
// Evidence store
// ---------------------------------------------------------------------------

test('W787 store: ingests a sealed record idempotently, conflicts on same evidenceId with a different digest, and rejects digest/unknown-field forgeries', () => {
  const { store } = makeStore();
  const record = createLocalCIEvidence(evidenceInput());
  const first = store.ingestEvidence(record, { actorId: 'owner-1' });
  assert.equal(first.idempotent, false);
  assert.equal(first.metadata.digest, record.digest);
  assert.equal(first.metadata.evidenceId, 'ev-1');
  assert.equal(first.metadata.candidateId, 'cand-1');
  assert.equal(first.metadata.commitSha, COMMIT);
  assert.equal(first.metadata.treeHash, TREE);
  assert.equal(first.metadata.ingestedBy, 'owner-1');
  assert.deepEqual(store.getEvidenceByDigest(record.digest), record);
  assert.equal(store.evidenceCount(), 1);

  const again = store.ingestEvidence(record, { actorId: 'owner-1' });
  assert.equal(again.idempotent, true);
  assert.equal(again.metadata.digest, record.digest);
  assert.equal(store.evidenceCount(), 1, 'exact duplicate digest is idempotent, not a second row');

  // Same evidenceId, different body/digest => immutable conflict.
  const differing = createLocalCIEvidence(evidenceInput({ deviceId: 'dev-2' }));
  assert.notEqual(differing.digest, record.digest);
  assert.throws(() => store.ingestEvidence(differing), (error) => error.code === 'evidence/conflict' && error.status === 409);
  assert.equal(store.evidenceCount(), 1);

  // Digest mismatch (tampered field without resealing).
  const tampered = { ...record, deviceId: 'eviltwin' };
  assert.throws(() => store.ingestEvidence(tampered), (error) => error.code === 'evidence/digest_mismatch' && error.status === 400);

  // Forged UNKNOWN field with a recomputed self-consistent digest: the pure
  // validator would accept it; the store boundary must reject it.
  const { digest: _drop, ...body } = record;
  const forged = { ...body, approvalText: 'the LLM approved this merge' };
  forged.digest = localCISha256(forged);
  assert.throws(() => store.ingestEvidence(forged), (error) => error.code === 'evidence/unknown_field' && error.status === 400);

  const forgedCheck = { ...body, checks: body.checks.map((c, i) => (i === 0 ? { ...c, approvedByLLM: true } : c)) };
  forgedCheck.digest = localCISha256(forgedCheck);
  assert.throws(() => store.ingestEvidence(forgedCheck), (error) => error.code === 'evidence/unknown_field' && error.status === 400);

  const forgedOutcomes = { ...body, outcomes: { ...body.outcomes, approved: 0 } };
  forgedOutcomes.digest = localCISha256(forgedOutcomes);
  assert.throws(() => store.ingestEvidence(forgedOutcomes), (error) => error.code === 'evidence/unknown_field' && error.status === 400);

  assert.equal(store.evidenceCount(), 1, 'no invalid/forged record was persisted');
  assert.equal(store.getEvidenceByDigest('not-a-digest'), null);
  assert.equal(store.getEvidenceByEvidenceId('ev-1').digest, record.digest);
});

test('W787 store: bounded metadata list filters by candidateId/commitSha/treeHash and never exposes the raw record or check messages', () => {
  const { store } = makeStore();
  const a = createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-a', architecture: 'arm64', suiteId: 'suite-a' }));
  const b = createLocalCIEvidence(evidenceInput({
    evidenceId: 'ev-b', architecture: 'x86_64', suiteId: 'suite-b', deviceId: 'dev-2',
    checks: [
      { id: 'unit', category: 'test', status: 'pass', message: 'RAW CHECK MESSAGE SENTINEL' },
      { id: 'secret-scan', category: 'security', status: 'pass' },
    ],
  }));
  const other = createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-c', candidateId: 'cand-2', commitSha: 'd'.repeat(40) }));
  store.ingestEvidence(a); store.ingestEvidence(b); store.ingestEvidence(other);

  const byCandidate = store.listEvidence({ candidateId: 'cand-1' });
  assert.deepEqual(byCandidate.map((m) => m.evidenceId).sort(), ['ev-a', 'ev-b']);
  assert.deepEqual(store.listEvidence({ candidateId: 'cand-1', commitSha: COMMIT }).map((m) => m.evidenceId).sort(), ['ev-a', 'ev-b']);
  assert.deepEqual(store.listEvidence({ candidateId: 'cand-1', treeHash: TREE, commitSha: COMMIT }).length, 2);
  assert.deepEqual(store.listEvidence({ candidateId: 'cand-2' }).map((m) => m.evidenceId), ['ev-c']);
  assert.equal(store.listEvidence({ candidateId: 'cand-1', limit: 1 }).length, 1);
  const meta = store.listEvidence({ candidateId: 'cand-1' })[0];
  assert.equal(JSON.stringify(meta).includes('RAW CHECK MESSAGE SENTINEL'), false, 'list is metadata only');
  assert.equal(Object.prototype.hasOwnProperty.call(meta, 'record'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(meta, 'checks'), false);

  assert.throws(() => store.listEvidence({ commitSha: 'not-a-sha' }), (error) => error.code === 'local_ci_evidence/invalid_filter');
  assert.throws(() => store.listEvidence({ candidateId: '' }), (error) => error.code === 'local_ci_evidence/invalid_filter');
  assert.throws(() => store.listEvidence({ limit: 0 }), (error) => error.code === 'local_ci_evidence/invalid_limit');
  assert.throws(() => store.listEvidence({ limit: 201 }), (error) => error.code === 'local_ci_evidence/invalid_limit');

  // evidenceForDecision is exact on all of candidateId + commitSha + treeHash + policy.
  assert.deepEqual(store.evidenceForDecision({ candidateId: 'cand-1', commitSha: COMMIT, treeHash: TREE, policyId: POLICY_INPUT.policyId, policyVersion: 1 })
    .map((r) => r.evidenceId).sort(), ['ev-a', 'ev-b']);
  assert.equal(store.evidenceForDecision({ candidateId: 'cand-1', commitSha: COMMIT, treeHash: TREE, policyId: POLICY_INPUT.policyId, policyVersion: 2 }).length, 0);
  assert.equal(store.evidenceForDecision({ candidateId: 'cand-1', commitSha: 'e'.repeat(40), treeHash: TREE, policyId: POLICY_INPUT.policyId, policyVersion: 1 }).length, 0);
  assert.equal(store.evidenceForDecision({ candidateId: 'cand-1', commitSha: COMMIT, treeHash: 'f'.repeat(40), policyId: POLICY_INPUT.policyId, policyVersion: 1 }).length, 0);
});

test('W787 store: owner policy is absent by default, strictly validated, digest-sealed, tamper-evident and replaced atomically', () => {
  const { db, store } = makeStore();
  assert.equal(store.getPolicy(), null, 'no implicit policy exists');
  assert.deepEqual(store.policyMetadata(), null);

  assert.throws(() => store.putPolicy({ ...POLICY_INPUT, approvedByLLM: true }), (error) => error.code === 'local_ci_policy/unknown_field');
  assert.throws(() => store.putPolicy({ ...POLICY_INPUT, review: { ...POLICY_INPUT.review, approvalText: 'yes' } }), (error) => error.code === 'local_ci_policy/unknown_field');
  assert.throws(() => store.putPolicy({ ...POLICY_INPUT, ownership: { ...POLICY_INPUT.ownership, ownerOverride: 'x' } }), (error) => error.code === 'local_ci_policy/unknown_field');
  assert.throws(() => store.putPolicy({ ...POLICY_INPUT, mergeAuthorization: { ...POLICY_INPUT.mergeAuthorization, verbalConfirmation: true } }), (error) => error.code === 'local_ci_policy/unknown_field');
  assert.throws(() => store.putPolicy({ ...POLICY_INPUT, requiredTests: [] }), (error) => error.code === 'local_ci_policy/invalid');
  assert.throws(() => store.putPolicy({ policyId: 'x', requiredTests: ['unit'], requiredSecurityChecks: ['s'], mergeAuthorization: {} }), (error) => error.code === 'local_ci_policy/invalid');
  assert.equal(store.getPolicy(), null);

  const saved = store.putPolicy(POLICY_INPUT, { actorId: 'owner-1' });
  assert.equal(saved.digest, localCISha256(saved.policy));
  assert.equal(saved.updatedBy, 'owner-1');
  const stored = store.getPolicy();
  assert.equal(stored.policyId, POLICY_INPUT.policyId);
  assert.equal(stored.version, 1);
  assert.deepEqual(stored, normalizeLocalCIPolicy(POLICY_INPUT));
  assert.equal(store.policyMetadata().digest, saved.digest);

  // Tamper: change the stored body but not its digest => fail closed.
  db.prepare('UPDATE local_ci_policy_v1 SET policy_json = ? WHERE id = 1').run(JSON.stringify({ ...stored, requiredTests: [] }));
  assert.throws(() => store.getPolicy(), (error) => error.code === 'local_ci_policy/corrupt' && error.status === 503);
  db.prepare('UPDATE local_ci_policy_v1 SET policy_json = ? WHERE id = 1').run('{not-json');
  assert.throws(() => store.getPolicy(), (error) => error.code === 'local_ci_policy/corrupt');

  // Owner replacement heals the row atomically with a new digest/version.
  const v2 = store.putPolicy({ ...POLICY_INPUT, version: 2 }, { actorId: 'owner-1' });
  assert.notEqual(v2.digest, saved.digest);
  assert.equal(store.getPolicy().version, 2);
  assert.equal(store.policyMetadata().configured, true);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM local_ci_policy_v1').get().c), 1, 'exactly one policy row');
});

test('W787 store: gate provider fails closed without a policy, binds to exact candidate/commit/tree/policy evidence and records sanitised decisions', () => {
  const { store } = makeStore();
  const provider = createLocalCIGateProvider({ store, mode: 'governed' });
  const candidate = candidateFor();
  const requirements = requirementsFor();

  // No policy => explicit reject; no evidence consulted.
  const noPolicy = provider.evaluate({ candidate, requirements, now: NOW });
  assert.equal(noPolicy.allowed, false);
  assert.equal(noPolicy.code, 'local_ci_policy/missing');
  assert.ok(noPolicy.findingCodes.includes('local_ci_policy/missing'));

  store.putPolicy(POLICY_INPUT);

  // Policy exists but no evidence => evidence/missing.
  const noEvidence = provider.evaluate({ candidate, requirements, now: NOW });
  assert.equal(noEvidence.allowed, false);
  assert.ok(noEvidence.findingCodes.includes('evidence/missing'));

  // Exact-bound valid evidence passes.
  const valid = createLocalCIEvidence(evidenceInput());
  store.ingestEvidence(valid);
  const passed = provider.evaluate({ candidate, requirements, now: NOW, runId: 'run-1', attempt: 1 });
  assert.equal(passed.allowed, true, JSON.stringify(passed.findingCodes));
  assert.equal(passed.code, 'local_ci_merge_gate/passed');
  assert.ok(passed.bindingDigest.startsWith('sha256:'));
  assert.equal(passed.policyDigest, localCISha256(store.getPolicy()));

  // Evidence for a different commit/tree/policy is not part of this decision.
  store.ingestEvidence(createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-wrong-commit', commitSha: '9'.repeat(40) })));
  store.ingestEvidence(createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-wrong-tree', treeHash: '8'.repeat(40) })));
  store.ingestEvidence(createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-wrong-policy', policyId: 'other-policy' })));
  const stillPass = provider.evaluate({ candidate, requirements, now: NOW });
  assert.equal(stillPass.allowed, true);

  // Evidence for the same exact identity but a stale base is included and rejects.
  store.ingestEvidence(createLocalCIEvidence(evidenceInput({ evidenceId: 'ev-wrong-base', baseSha: '7'.repeat(40) })));
  const wrongBase = provider.evaluate({ candidate, requirements, now: NOW });
  assert.equal(wrongBase.allowed, false);
  assert.ok(wrongBase.findingCodes.includes('evidence/base_mismatch'));
  assert.equal(wrongBase.decision, 'reject');

  // Decisions are sanitised: codes + digests only, never messages or evidence bodies.
  const decisions = store.listDecisions();
  assert.ok(decisions.length >= 4);
  assert.equal(decisions[0].allowed, false);
  assert.ok(decisions[0].findingCodes.includes('evidence/base_mismatch'));
  const rawDecisions = JSON.stringify(decisions);
  assert.equal(rawDecisions.includes('"message"'), false);
  assert.equal(rawDecisions.includes('RAW CHECK MESSAGE'), false);
  assert.equal(rawDecisions.includes('secret-scan\u0000'), false);
  const status = store.status();
  assert.equal(status.mode, 'governed');
  assert.equal(status.evidenceCount, 5);
  assert.equal(status.policy.configured, true);
  assert.equal(status.policy.policyId, POLICY_INPUT.policyId);
  assert.equal(status.lastDecisions.length, decisions.length);
});

test('W787 store: merge gate mode resolves explicit > env > safe governed default; only governed|compat are accepted', () => {
  const saved = process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE;
  try {
    delete process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE;
    assert.equal(resolveLocalCIMergeGateMode(undefined), 'governed');
    assert.equal(resolveLocalCIMergeGateMode('compat'), 'compat');
    assert.equal(resolveLocalCIMergeGateMode('GOVERNED'), 'governed');
    process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE = 'compat';
    assert.equal(resolveLocalCIMergeGateMode(undefined), 'compat');
    assert.equal(resolveLocalCIMergeGateMode('governed'), 'governed', 'explicit option wins over env');
    assert.throws(() => resolveLocalCIMergeGateMode('off'), (error) => error.code === 'local_ci_gate/invalid_mode');
  } finally {
    if (saved === undefined) delete process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE;
    else process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE = saved;
  }
});
