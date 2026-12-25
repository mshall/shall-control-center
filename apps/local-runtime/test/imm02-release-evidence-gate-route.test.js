// IMM-02 — governed release provenance evidence-gate hook (releaseRoute.js,
// wired with the canonical server store by app.js).
//
// Synthetic temp SQLite + synthetic gateway-free goal gate bundles only. The
// release provenance route stays read-only: it re-evaluates persisted sealed
// goal evidence-gate bundles at the request's server clock, binds them to the
// running build/source digest and forces the reported verdict to Blocked (never
// Verified) when the gate is missing/stale/mismatched. Explicit compat is the
// documented legacy opt-out (option or SHALL_V7_RELEASE_EVIDENCE_GATE_MODE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  RELEASE_EVIDENCE_GATE_POLICY_ENV,
  RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA,
  RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA_UNAVAILABLE,
  RELEASE_PROVENANCE_ROUTE_PATH,
  buildReleaseProvenanceResponse,
  releaseEvidenceSourceDigest,
  resolveReleaseEvidenceGatePolicy,
} from '../src/releaseRoute.js';
import { digestEvidenceRecord } from '../../../packages/shall-product/src/evidenceGate.js';
import {
  goalEvidenceCriterionId,
  produceGoalEvidenceGate,
} from '../../../packages/shall-product/src/goalEvidenceGate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const ARTIFACT = 'b'.repeat(64);
const SOURCE = `sha256:${ARTIFACT}`;
const OTHER_SOURCE = `sha256:${'f'.repeat(64)}`;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function buildInfo() {
  return {
    schema: 'shall.runtimeBuildInfo.v1',
    version: '0.1.0', build: '301', commit: 'a'.repeat(40), channel: 'beta',
    artifactSha256: ARTIFACT, packageManifestSha256: 'c'.repeat(64),
    buildTime: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    appName: 'Vanthor Beta', bundleId: 'com.shall.controlcenter.beta', profileName: 'shall-control-center-beta', port: 3999,
  };
}

function times() {
  const now = Date.now();
  return { dispatchAt: now - 120_000, observedAt: now - 90_000, reviewedAt: now - 60_000, evaluatedAt: now - 30_000 };
}

function goalView() {
  return {
    id: 'goal_w784_release',
    revision: { number: 1, contentHash: 'hash-w784-release-revision-1' },
    acceptanceCriteria: [{ id: 'crit_a' }, { id: 'crit_b' }],
  };
}

function bindingFor(source) {
  return {
    sourceDigest: source,
    dependencies: [{ name: 'node', version: '24.15.0' }],
    model: { name: 'fixture-model', version: '1' },
    dataset: { name: 'synthetic', version: '1' },
    policy: { name: 'release-policy', version: '1' },
    build: { id: 'release-build-w784' },
    environment: { os: 'synthetic', arch: 'temp' },
  };
}

function planInput(t) {
  return {
    dispatchAt: t.dispatchAt, maxAgeMs: MAX_AGE_MS, requiredDomains: ['correctness'],
    declaredChangedFiles: ['src/a.js'],
    criteria: [
      { id: 'crit_a', title: 'Criterion A', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test a', version: '1' } },
      { id: 'crit_b', title: 'Criterion B', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test b', version: '1' } },
    ],
  };
}

function gateRecords(t, source, { pass = true } = {}) {
  const b = bindingFor(source);
  const evidence = ['crit_a', 'crit_b'].map((id) => ({
    id: `ev-${id}`, criterionId: goalEvidenceCriterionId(id), implementerId: 'worker-w784',
    outcome: 'passed', observedAt: t.observedAt, binding: b,
    test: { command: `test ${id === 'crit_a' ? 'a' : 'b'}`, version: '1' },
    metrics: { passRate: pass ? 1 : 0 }, integrated: true, integrationId: 'release-int-w784',
  }));
  const reviews = evidence.map((record) => ({
    id: `review-${record.id}`, reviewerId: 'independent-reviewer-w784', criterionId: record.criterionId,
    evidenceId: record.id, evidenceDigest: digestEvidenceRecord(record), candidateDigest: source,
    verdict: 'approved', reviewedAt: t.reviewedAt,
  }));
  return { b, evidence, reviews };
}

function produceBundle(db, { source = SOURCE, pass = true } = {}) {
  const t = times();
  const { b, evidence, reviews } = gateRecords(t, source, { pass });
  return produceGoalEvidenceGate({
    db, goal: goalView(), now: t.dispatchAt - 60_000, evaluatedAt: t.evaluatedAt, planInput: planInput(t),
    candidate: { id: 'release-candidate-w784', sourceDigest: source, integrated: true, integrationId: 'release-int-w784', actualChangedFiles: ['src/a.js'] },
    currentBinding: b, evidence, reviews, waivers: [],
  });
}

function openRuntime(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w784-release-'));
  const runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
    v7HostResourceFacts: () => ({}), ...options,
  });
  const cleanup = () => {
    try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
    try { runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { runtime, dir, cleanup };
}

async function getProvenance(app) {
  const res = await app.request(`http://localhost${RELEASE_PROVENANCE_ROUTE_PATH}`);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  return { status: res.status, body, text };
}

// ---------------------------------------------------------------------------
// Policy resolution and source digest derivation (pure)
// ---------------------------------------------------------------------------

test('IMM-02 release gate pure: governed by default, explicit compat opt-out by option/env, invalid values fail closed; expected digest is server-derived', () => {
  assert.equal(resolveReleaseEvidenceGatePolicy(undefined, {}), 'governed');
  assert.equal(resolveReleaseEvidenceGatePolicy('compat', {}), 'compat');
  assert.equal(resolveReleaseEvidenceGatePolicy(undefined, { [RELEASE_EVIDENCE_GATE_POLICY_ENV]: 'compat' }), 'compat');
  assert.equal(resolveReleaseEvidenceGatePolicy(undefined, { [RELEASE_EVIDENCE_GATE_POLICY_ENV]: 'GOVERNED' }), 'governed');
  assert.equal(resolveReleaseEvidenceGatePolicy('governed', { [RELEASE_EVIDENCE_GATE_POLICY_ENV]: 'compat' }), 'governed', 'explicit option wins');
  assert.throws(() => resolveReleaseEvidenceGatePolicy('nope', {}), TypeError);
  assert.equal(releaseEvidenceSourceDigest({ runtimeBuildInfo: { artifactSha256: ARTIFACT } }), SOURCE);
  assert.equal(releaseEvidenceSourceDigest({ runtimeBuildInfo: { commit: 'a'.repeat(40) } }), `commit:${'a'.repeat(40)}`);
  assert.equal(releaseEvidenceSourceDigest({ runtimeBuildInfo: null }), null);
  assert.equal(releaseEvidenceSourceDigest({}), null);
  // Legacy helper callers with no server db keep the read-only projection contract.
  const body = buildReleaseProvenanceResponse({
    now: () => new Date().toISOString(), runtimeRoot: REPO,
    runtimeVersion: '0.1.0', packageVersion: '0.1.0', runtimeBuildInfo: buildInfo(),
  });
  assert.equal('evidenceGate' in body, false, 'no db -> legacy helper projection unchanged');
  assert.equal(body.verified, false);
});

// ---------------------------------------------------------------------------
// Governed default: missing gate -> Blocked (not Unknown, never Verified)
// ---------------------------------------------------------------------------

test('IMM-02 release gate governed default: a missing sealed gate forces Blocked with a fixed code, no verified/release-ready claim (200 read-only)', async () => {
  const { runtime, cleanup } = openRuntime({ runtimeBuildInfo: buildInfo(), v7ReleaseEvidenceGateMode: 'governed' });
  try {
    const res = await getProvenance(runtime.app);
    assert.equal(res.status, 200);
    const body = res.body;
    assert.equal(body.status, 'Blocked');
    assert.equal(body.verified, false);
    assert.equal(body.report.status, 'Blocked', 'the forced blocked verdict is reflected in the report projection too');
    assert.equal(body.report.verified, false);
    assert.notEqual(body.releaseReady, true);
    assert.equal(body.evidenceGate.schema, RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA);
    assert.equal(body.evidenceGate.policy, 'governed');
    assert.equal(body.evidenceGate.allowed, false);
    assert.equal(body.evidenceGate.releaseReady, false);
    assert.equal(body.evidenceGate.verdict, 'blocked');
    assert.equal(body.evidenceGate.code, 'release/evidence-gate-required');
    assert.equal(body.evidenceGate.reason, 'release evidence gate is not satisfied');
    assert.equal(body.evidenceGate.expectedSourceDigest, SOURCE);
    assert.ok(Array.isArray(body.evidenceGate.blockerCodes));
  } finally { cleanup(); }
});

test('IMM-02 release gate governed: no trusted running build/source digest fails closed as Blocked', async () => {
  const { runtime, cleanup } = openRuntime({ v7ReleaseEvidenceGateMode: 'governed' });
  try {
    const res = await getProvenance(runtime.app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Blocked');
    assert.equal(res.body.verified, false);
    assert.equal(res.body.evidenceGate.allowed, false);
    assert.equal(res.body.evidenceGate.code, RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA_UNAVAILABLE);
    assert.equal(res.body.evidenceGate.expectedSourceDigest, null);
  } finally { cleanup(); }
});

// ---------------------------------------------------------------------------
// Matching bound pass -> allowed by the gate; exact digest match required
// ---------------------------------------------------------------------------

test('IMM-02 release gate governed: a sealed pass bound to the exact running source digest is allowed; another source digest is a mismatch -> Blocked', async () => {
  const { runtime, cleanup } = openRuntime({ runtimeBuildInfo: buildInfo(), v7ReleaseEvidenceGateMode: 'governed' });
  try {
    const produced = produceBundle(runtime.db);
    assert.equal(produced.verdict, 'pass');
    assert.equal(produced.bundle.goalRevision, 1);

    const allowed = await getProvenance(runtime.app);
    assert.equal(allowed.status, 200);
    assert.notEqual(allowed.body.status, 'Blocked', 'the matching bound pass does not force Blocked');
    assert.equal(allowed.body.evidenceGate.allowed, true);
    assert.equal(allowed.body.evidenceGate.verdict, 'pass');
    assert.equal(allowed.body.evidenceGate.code, null);
    assert.equal(allowed.body.evidenceGate.expectedSourceDigest, SOURCE);
    assert.equal(allowed.body.evidenceGate.releaseReady, false, 'gate pass alone never claims release readiness');
    assert.deepEqual(allowed.body.evidenceGate.passingGoalIds, ['goal_w784_release']);
    assert.equal(allowed.body.verified, false, 'source-checkout provenance stays not Verified');

    // Replace the bundle with a passing gate bound to a DIFFERENT source digest.
    const other = produceBundle(runtime.db, { source: OTHER_SOURCE });
    assert.equal(other.verdict, 'pass');
    const mismatched = await getProvenance(runtime.app);
    assert.equal(mismatched.status, 200);
    assert.equal(mismatched.body.status, 'Blocked');
    assert.equal(mismatched.body.verified, false);
    assert.equal(mismatched.body.evidenceGate.allowed, false);
    assert.equal(mismatched.body.evidenceGate.code, 'release/evidence-gate-source-mismatch');
  } finally { cleanup(); }
});

test('IMM-02 release gate governed: a bound but non-passing (stale/threshold) gate is Blocked with release/evidence-gate-blocked', async () => {
  const { runtime, cleanup } = openRuntime({ runtimeBuildInfo: buildInfo(), v7ReleaseEvidenceGateMode: 'governed' });
  try {
    const produced = produceBundle(runtime.db, { pass: false });
    assert.equal(produced.verdict, 'blocked');
    const res = await getProvenance(runtime.app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Blocked');
    assert.equal(res.body.verified, false);
    assert.equal(res.body.evidenceGate.allowed, false);
    assert.equal(res.body.evidenceGate.code, 'release/evidence-gate-blocked');
    assert.ok(res.body.evidenceGate.blockerCodes.length > 0);
  } finally { cleanup(); }
});

// ---------------------------------------------------------------------------
// Explicit compat opt-out: pre-IMM-02 provenance response preserved
// ---------------------------------------------------------------------------

test('IMM-02 release gate compat opt-out: explicit option restores the legacy Unknown source-checkout projection with no evidenceGate block', async () => {
  const { runtime, cleanup } = openRuntime({
    runtimeBuildInfo: buildInfo(), v7ReleaseEvidenceGateMode: 'compat',
  });
  try {
    const res = await getProvenance(runtime.app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Unknown');
    assert.equal(res.body.verified, false);
    assert.equal('evidenceGate' in res.body, false, 'compat is the pre-IMM-02 response shape');
    assert.equal(res.body.report.status, 'Unknown');
  } finally { cleanup(); }
});

test('IMM-02 release gate compat opt-out: SHALL_V7_RELEASE_EVIDENCE_GATE_MODE=compat via the environment preserves legacy behavior', async () => {
  const saved = process.env[RELEASE_EVIDENCE_GATE_POLICY_ENV];
  process.env[RELEASE_EVIDENCE_GATE_POLICY_ENV] = 'compat';
  const { runtime, cleanup } = openRuntime({ runtimeBuildInfo: buildInfo() });
  try {
    const res = await getProvenance(runtime.app);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Unknown');
    assert.equal('evidenceGate' in res.body, false);
  } finally {
    cleanup();
    if (saved === undefined) delete process.env[RELEASE_EVIDENCE_GATE_POLICY_ENV];
    else process.env[RELEASE_EVIDENCE_GATE_POLICY_ENV] = saved;
  }
});
