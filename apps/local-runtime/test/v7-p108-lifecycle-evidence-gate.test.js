// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// V10 QA-01 / V7.1 P0-08 — persisted lifecycle evidence -> evidenceGate adapter.
//
// The lifecycle documents in these tests are produced by the REAL
// createV7LifecycleRuntime against a minimal temp SQLite schema, then driven
// through the REAL createV7LifecycleIntegration against a temp git repository
// (real git commands; the combined-check command runner is an injected
// deterministic fixture). Worker/reviewer evidence uses the real recorded
// lifecycle evidence/receipt shapes. The pure adapter maps those documents
// into evidenceGate and the pure evidenceGate core evaluates them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import { createV7LifecycleIntegration } from '../src/lifecycleIntegration.js';
import { evaluateEvidenceGate } from '../../../packages/shall-product/src/evidenceGate.js';
import {
  LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA,
  LIFECYCLE_EVIDENCE_LIFECYCLE_SCHEMA,
  LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA,
  LifecycleEvidenceAdapterError,
  evaluateLifecycleEvidenceGate,
  evaluateLifecycleEvidenceFromSqlite,
  lifecycleEvidenceCriterionId,
  loadLifecycleEvidenceSources,
  mapLifecycleEvidenceGateInput,
  verifyLifecycleEvidenceDelivery,
} from '../src/lifecycleEvidenceAdapter.js';

const OWNER_ID = 'u_w335_adapter';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'worker-w335-adapter';
const CLOCK_START = Date.parse('2026-06-01T00:00:00Z');
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const BAD_FEATURE = 'export function double(x) { return x + 1; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  '',
].join('\n');
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const cloneJson = (value) => JSON.parse(JSON.stringify(value));

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

function createHarness(db) {
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-w335', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w335', 'tenant-w335', 'W335 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w335', 'org-w335', 'W335 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w335', 'ws-w335', 'W335 Project', 'greenfield', null);

  let tick = 0;
  const clock = () => CLOCK_START + (tick++) * 1000;
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock });
  let promptCounter = 0;
  let latest = null;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_w335_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const runRow = (id, payload) => ({
    id,
    metadata_json: JSON.stringify(payload.metadata),
    attempts: 1,
    lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
  });
  const claimLatest = async (resultForPhase) => {
    assert.ok(latest, 'a prompt was dispatched');
    const { id, payload } = latest;
    const row = runRow(id, payload);
    const claim = runtime.admitPromptClaim(row, { ownerId: WORKER_OWNER });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.recordPromptOutcome(row, { ownerId: WORKER_OWNER }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w335-provider', model: 'local-w335-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
    return outcome;
  };
  return { db, runtime, clock, dispatchPrompt, claimLatest };
}

function planBody() {
  return {
    projectId: 'project-w335',
    title: 'W335 lifecycle evidence gate fixture',
    correlationId: 'corr-w335-lifecycle-gate',
    goal: { id: 'goal-w335', revision: 'g1', statement: 'Add a double() helper backed by recorded evidence.' },
    tasks: [{
      id: 'task-impl',
      title: 'Implement double() in feature.mjs',
      instructions: 'Create feature.mjs exporting double(x) and a test.',
      role: 'engineer',
      identity: 'engineer-1',
      acceptanceCriteria: [
        {
          id: 'crit-artifact-feature', statement: 'feature.mjs matches the accepted SHA-256',
          verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(GOOD_FEATURE) },
        },
        {
          id: 'crit-artifact-test', statement: 'test.mjs matches the accepted SHA-256',
          verification: { type: 'artifact_sha256', name: 'test.mjs', sha256: sha256(TEST_JS) },
        },
        {
          id: 'crit-tests', statement: 'the feature-tests check exits 0',
          verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 },
        },
      ],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
}

const badEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 1, outputSha256: sha256('fixture test failure') }],
  artifacts: [
    { name: 'feature.mjs', sha256: sha256(BAD_FEATURE), bytes: BAD_FEATURE.length },
    { name: 'test.mjs', sha256: sha256(TEST_JS), bytes: TEST_JS.length },
  ],
});
const goodEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 0, outputSha256: sha256('fixture test pass') }],
  artifacts: [
    { name: 'feature.mjs', sha256: sha256(GOOD_FEATURE), bytes: GOOD_FEATURE.length },
    { name: 'test.mjs', sha256: sha256(TEST_JS), bytes: TEST_JS.length },
  ],
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function writeFiles(directory) {
  writeFileSync(join(directory, 'feature.mjs'), GOOD_FEATURE);
  writeFileSync(join(directory, 'test.mjs'), TEST_JS);
}

function createRepos() {
  const root = mkdtempSync(join(tmpdir(), 'shall-w335-adapter-'));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'w335-adapter', private: true, type: 'module' }));
  writeFileSync(join(base, 'feature.mjs'), 'export function double(x) { return x; }\n');
  for (const dir of [base]) {
    git(dir, ['config', 'user.email', 'w335@shall.invalid']);
    git(dir, ['config', 'user.name', 'W335 Fixture']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
    git(dir, ['add', '.']);
    git(dir, ['commit', '-qm', 'fixture baseline']);
  }
  const workspace = join(root, 'workspace');
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, workspace]);
  execFileSync('git', ['clone', '-q', base, target]);
  for (const dir of [workspace, target]) {
    git(dir, ['config', 'user.email', 'w335@shall.invalid']);
    git(dir, ['config', 'user.name', 'W335 Fixture']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
  }
  writeFiles(workspace);
  return { root, workspace, target };
}

async function buildDeliveredFixture({ withCorrections = false } = {}) {
  const db = new DatabaseSync(':memory:');
  const repos = createRepos();
  try {
    const harness = createHarness(db);
    const { runtime, dispatchPrompt } = harness;
    const created = runtime.createRun(planBody(), { actor: ACTOR });
    const runId = created.runId;
    let view = created;
    await runtime.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt });
    view = runtime.getRun(runId);

    if (withCorrections) {
      await harness.claimLatest(() => ({ evidence: badEvidence() }));
      view = runtime.getRun(runId);
      await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
      view = runtime.getRun(runId);
      await harness.claimLatest(() => ({
        verdict: 'defect', reviewedBy: 'reviewer-1', findings: [],
        evidence: badEvidence(),
      }));
      view = runtime.getRun(runId);
      await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
      view = runtime.getRun(runId);
    }

    await harness.claimLatest(() => ({ evidence: goodEvidence() }));
    view = runtime.getRun(runId);
    await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
    view = runtime.getRun(runId);
    await harness.claimLatest(() => ({
      verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence(),
    }));
    view = runtime.getRun(runId);
    assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));

    const integration = createV7LifecycleIntegration({
      db, ownerUserId: OWNER_ID, lifecycle: runtime, now: harness.clock,
      resolveWorkspace: () => ({ directory: repos.workspace }),
      runCommand: (argv) => ({ exitCode: 0, timedOut: false, denied: false, durationMs: 1, output: `fixture check ${argv.join(' ')} passed` }),
      // W787: this legacy lifecycle evidence-gate acceptance fixture exercises
      // the pre-existing ungated merge; the Local CI merge gate stays governed
      // by default and is opted out explicitly here only.
      localCIMergeGateMode: 'compat',
    });
    const enqueued = integration.enqueue(runId, { repository: repos.target, targetBranch: 'main', writerId: 'writer-w335' }, { actor: ACTOR });
    assert.equal(typeof enqueued.ownershipToken, 'number');
    const integrated = integration.integrate(runId, { writerId: 'writer-w335', token: enqueued.ownershipToken }, { actor: ACTOR });
    assert.equal(integrated.integrationStatus, 'integrated');
    const doc = runtime.getRun(runId);
    const snapshot = integration.snapshot();
    assert.equal(doc.status, 'delivered');
    return { doc, snapshot, runId };
  } finally {
    db.close();
    rmSync(repos.root, { recursive: true, force: true });
  }
}

let deliveredPromise = null;
function getDeliveredFixture() {
  if (!deliveredPromise) deliveredPromise = buildDeliveredFixture();
  return deliveredPromise;
}

function gateIds(doc) {
  const ids = [];
  for (const task of doc.tasks) for (const criterion of task.acceptanceCriteria) ids.push(lifecycleEvidenceCriterionId(task.id, criterion.id));
  return ids;
}

function optionsFor(doc, snapshot, extra = {}) {
  const negativeControls = [];
  for (const task of doc.tasks) {
    for (const criterion of task.acceptanceCriteria) {
      const criterionId = lifecycleEvidenceCriterionId(task.id, criterion.id);
      negativeControls.push({
        criterionId,
        id: `negative:${task.id}:${criterion.id}`,
        command: `w335-negative-control ${task.id} ${criterion.id}`,
        version: 'w335-negative-control@1',
        outcome: 'failed',
        observedAt: doc.updatedAt,
        exitCode: 1,
      });
    }
  }
  return {
    now: Date.parse(doc.updatedAt) + 1000,
    integrationState: snapshot,
    bindingFacts: { dependencies: `sha256:${sha256('w335 fixture dependency lock')}`, dataset: 'w335-fixture-dataset@1' },
    negativeControls,
    ...extra,
  };
}

function criterionById(report, id) {
  return report.criteria.find((criterion) => criterion.id === id);
}

test('V10 QA-01 adapter: the real delivered lifecycle document maps into evidenceGate and passes only with independent review, negative controls and the integrated candidate', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  assert.equal(doc.schema, LIFECYCLE_EVIDENCE_LIFECYCLE_SCHEMA);
  assert.equal(snapshot.schema, LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA);
  assert.equal(doc.status, 'delivered');
  assert.equal(doc.delivery.verifiedRefSha, doc.delivery.integratedSha);
  assert.ok(doc.delivery.checks.length > 0);

  const before = JSON.stringify(doc);
  const options = optionsFor(doc, snapshot);
  const bundle = evaluateLifecycleEvidenceGate(doc, options);
  assert.equal(bundle.schema, LIFECYCLE_EVIDENCE_ADAPTER_SCHEMA);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.verdict, 'pass', JSON.stringify({ blockers: bundle.blockers?.slice(0, 20), missing: bundle.missingFacts, prov: bundle.provenance }));
  assert.equal(bundle.gateVerdict, 'pass');
  assert.equal(bundle.report.verdict, 'pass');
  assert.deepEqual([...bundle.report.blockers], []);
  assert.equal(bundle.report.criteria.length, 3);
  assert.ok(bundle.report.criteria.every((criterion) => criterion.status === 'verified' && criterion.verified === true));
  assert.equal(bundle.report.scoring.mandatoryVerified, 3);
  assert.equal(bundle.report.scoring.verifiedWeight, 3);
  assert.equal(bundle.report.diff.matches, true);
  assert.deepEqual(bundle.report.diff.declared, ['feature.mjs', 'test.mjs']);
  assert.deepEqual(bundle.report.diff.actual, ['feature.mjs', 'test.mjs']);
  assert.deepEqual(bundle.report.diff.unexpected, []);
  assert.deepEqual(bundle.report.diff.missing, []);

  const testId = lifecycleEvidenceCriterionId('task-impl', 'crit-tests');
  const testCriterion = criterionById(bundle.report, testId);
  assert.equal(testCriterion.status, 'verified');
  assert.equal(testCriterion.evidence.metrics.exit_code, 0);
  assert.equal(testCriterion.negativeControls[0].failsAsRequired, true);
  assert.equal(testCriterion.test.command, 'node --test test.mjs');
  assert.match(testCriterion.test.version, /^recorded-output-sha256:[0-9a-f]{64}$/);
  assert.match(testCriterion.evidence.evidenceDigest, /^sha256:[0-9a-f]{64}$/);

  for (const outcome of bundle.report.reviewOutcomes) {
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.reviewerId, 'reviewer-1');
    assert.notEqual(outcome.reviewerId, testCriterion.evidence.implementerId);
  }
  for (const review of bundle.input.reviews) {
    assert.equal(review.verdict, 'approved');
    assert.equal(review.candidateDigest, bundle.candidate.sourceDigest);
    assert.notEqual(review.reviewerId, 'engineer-1');
  }
  assert.equal(bundle.input.evidence.length, 3);
  assert.ok(bundle.input.evidence.every((record) => record.integrated === true && record.integrationId === bundle.candidate.integrationId));

  // Plan predeclaration timestamps are the persisted plan/dispatch event times.
  const planned = doc.events.find((event) => event.type === 'run_planned');
  const dispatched = doc.events.find((event) => event.type === 'task_dispatch_intent');
  assert.equal(bundle.plan.predeclaredAt, Date.parse(planned.at));
  assert.equal(bundle.plan.dispatchAt, Date.parse(dispatched.at));
  assert.ok(bundle.plan.predeclaredAt < bundle.plan.dispatchAt);

  assert.equal(bundle.binding.sourceDigest.startsWith('sha256:'), true);
  assert.equal(bundle.binding.environment.runId, doc.runId);
  assert.equal(bundle.binding.build.integratedSha, doc.delivery.integratedSha);
  assert.equal(bundle.binding.policy.grantId, doc.authorization.grantId);

  // A real recorded tool version replaces the receipt-derived version token.
  const withVersion = evaluateLifecycleEvidenceGate(doc, { ...options, testVersions: { [testId]: 'node:test@24.15.0' } });
  assert.equal(withVersion.verdict, 'pass');
  assert.equal(criterionById(withVersion.report, testId).test.version, 'node:test@24.15.0');

  assert.equal(JSON.stringify(doc), before, 'mapping and evaluation must not mutate the lifecycle document');
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.report), true);
  assert.equal(Object.isFrozen(bundle.plan), true);
  assert.equal(Object.isFrozen(bundle.binding), true);

  // The exportable input really is an evidenceGate input and yields the same report.
  const mapped = mapLifecycleEvidenceGateInput(doc, options);
  assert.ok(mapped.input);
  const direct = evaluateEvidenceGate(mapped.input, { now: options.now });
  assert.equal(direct.verdict, 'pass');
  assert.equal(direct.reportDigest, bundle.report.reportDigest);
});

test('V10 QA-01 adapter: a defect -> correction -> re-review delivered run uses the final attempt evidence only', async () => {
  const { doc, snapshot } = await buildDeliveredFixture({ withCorrections: true });
  assert.equal(doc.tasks[0].attempt, 2);
  assert.equal(doc.reviewState.attempt, 2);
  assert.ok(doc.evidence.some((entry) => entry.attempt === 1), 'the persisted document retains the old attempt evidence');
  assert.ok(doc.evidence.some((entry) => entry.attempt === 2 && entry.phase === 'review'));

  const bundle = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot));
  assert.equal(bundle.verdict, 'pass');
  assert.ok(bundle.report.criteria.every((criterion) => criterion.status === 'verified'));
  assert.ok(bundle.input.evidence.every((record) => record.id.endsWith(':2')));
  const testCriterion = criterionById(bundle.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(testCriterion.evidence.metrics.exit_code, 0);
  assert.equal(testCriterion.evidence.observedAt, Date.parse(doc.evidence.find((entry) => entry.attempt === 2 && entry.phase !== 'review' && entry.criterionId === 'crit-tests').at));
});

test('V10 QA-01 adapter: a reviewer who is the implementer is refused and never verifies', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const tampered = cloneJson(doc);
  tampered.review.identity = 'engineer-1';
  for (const receipt of tampered.receipts) {
    if (receipt.phase === 'review' && receipt.reviewerIdentity === 'reviewer-1') receipt.reviewerIdentity = 'engineer-1';
  }
  const bundle = evaluateLifecycleEvidenceGate(tampered, optionsFor(tampered, snapshot));
  assert.equal(bundle.verdict, 'blocked');
  assert.ok(bundle.report);
  assert.equal(bundle.report.verdict, 'blocked');
  for (const criterion of bundle.report.criteria) {
    assert.equal(criterion.status, 'pending_review');
    assert.equal(criterion.verified, false);
    assert.ok(criterion.reasonCodes.includes('self_review_rejected'));
  }
  assert.ok(bundle.report.blockers.some((blocker) => blocker.code === 'self_review_rejected'));
  assert.ok(bundle.adapterBlockers.some((blocker) => blocker.code === 'reviewer_not_independent'));
});

test('V10 QA-01 adapter: claimed satisfaction without recorded observations is not evidence and blocks', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const tampered = cloneJson(doc);
  for (const entry of tampered.evidence) {
    entry.satisfied = true;
    entry.reason = 'test-exit-code-matched';
    entry.observed = null;
  }
  assert.equal(tampered.reviewState.lastResult.verdict, 'pass');
  const bundle = evaluateLifecycleEvidenceGate(tampered, optionsFor(tampered, snapshot));
  assert.equal(bundle.verdict, 'blocked');
  assert.ok(bundle.report);
  assert.equal(bundle.input.evidence.length, 0);
  assert.ok(bundle.report.criteria.every((criterion) => criterion.status === 'missing'));
  assert.ok(bundle.report.blockers.some((blocker) => blocker.code === 'evidence_missing'));
  assert.equal(bundle.report.scoring.verifiedWeight, 0);
});

test('V10 QA-01 adapter: the integrated diff must equal the declared file set in both directions', async () => {
  const { doc, snapshot } = await getDeliveredFixture();

  const narrowed = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot, { declaredChangedFiles: ['feature.mjs'] }));
  assert.equal(narrowed.verdict, 'blocked');
  assert.equal(narrowed.report.diff.matches, false);
  assert.deepEqual(narrowed.report.diff.declared, ['feature.mjs']);
  assert.deepEqual(narrowed.report.diff.actual, ['feature.mjs', 'test.mjs']);
  assert.deepEqual(narrowed.report.diff.unexpected, ['test.mjs']);
  assert.ok(narrowed.report.blockers.some((blocker) => blocker.code === 'changed_files_mismatch'));

  const widened = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot, { declaredChangedFiles: ['feature.mjs', 'test.mjs', 'ghost.mjs'] }));
  assert.equal(widened.verdict, 'blocked');
  assert.equal(widened.report.diff.matches, false);
  assert.deepEqual(widened.report.diff.missing, ['ghost.mjs']);
  assert.ok(widened.report.blockers.some((blocker) => blocker.code === 'changed_files_mismatch'));

  // Mutating the actual integrated diff in the queue snapshot also blocks: the
  // queue candidate changedFiles no longer equal the lifecycle integration record.
  const changed = cloneJson(snapshot);
  for (const queue of Object.values(changed.queue.queues)) {
    const candidate = Object.values(queue.candidates)[0];
    candidate.changedFiles = ['feature.mjs'];
  }
  const drifted = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, changed));
  assert.equal(drifted.verdict, 'blocked');
  assert.equal(drifted.report, null);
  assert.ok(drifted.blockers.some((blocker) => blocker.code === 'integration_state_changed_files_mismatch'));
});

test('V10 QA-01 adapter: a source or dependency edit after the recorded evidence makes it stale and blocks', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const baseline = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot));
  assert.equal(baseline.verdict, 'pass');

  const staleSource = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot, {
    currentBinding: { sourceDigest: `sha256:${'f'.repeat(64)}` },
  }));
  assert.equal(staleSource.verdict, 'blocked');
  assert.ok(staleSource.report);
  assert.equal(staleSource.candidate.sourceDigest, `sha256:${'f'.repeat(64)}`);
  const staleTest = criterionById(staleSource.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(staleTest.status, 'stale');
  assert.equal(staleTest.verified, false);
  assert.ok(staleTest.reasonCodes.includes('evidence_stale_binding'));
  assert.ok(staleTest.mismatchedBindingFields.includes('sourceDigest'));
  assert.ok(staleSource.report.blockers.some((blocker) => blocker.code === 'evidence_stale_binding'));

  const staleDeps = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot, {
    currentBinding: { dependencies: 'sha256:changed-dependencies' },
  }));
  assert.equal(staleDeps.verdict, 'blocked');
  const depsTest = criterionById(staleDeps.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(depsTest.status, 'stale');
  assert.ok(depsTest.mismatchedBindingFields.includes('dependencies'));

  const expired = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot, { maxAgeMs: 1000 }));
  assert.equal(expired.verdict, 'blocked');
  const expiredTest = criterionById(expired.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(expiredTest.status, 'stale');
  assert.ok(expiredTest.reasonCodes.includes('evidence_expired'));
});

test('V10 QA-01 adapter: a failed integrated combined check is surfaced as a failed criterion and blocks even with a green recorded worker receipt', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const tamperedDoc = cloneJson(doc);
  const tamperedState = cloneJson(snapshot);
  const checkName = `criterion:${doc.runId}:task-impl:crit-tests`;
  const deliveryCheck = tamperedDoc.delivery.checks.find((check) => check.name === checkName);
  assert.ok(deliveryCheck);
  deliveryCheck.passed = false;
  for (const queue of Object.values(tamperedState.queue.queues)) {
    const candidate = Object.values(queue.candidates)[0];
    const integratedCheck = candidate.integrated.checks.find((check) => check.name === checkName);
    assert.ok(integratedCheck);
    integratedCheck.passed = false;
  }
  const bundle = evaluateLifecycleEvidenceGate(tamperedDoc, optionsFor(tamperedDoc, tamperedState));
  assert.equal(bundle.verdict, 'blocked');
  assert.ok(bundle.report);
  assert.equal(bundle.report.verdict, 'blocked');
  const testCriterion = criterionById(bundle.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(testCriterion.status, 'failed');
  assert.equal(testCriterion.evidence.outcome, 'failed');
  assert.ok(testCriterion.reasonCodes.includes('evidence_failed'));
  // The untampered artifact criteria remain verified: one failing mandatory
  // criterion still blocks the gate (no green aggregate hides it).
  assert.equal(bundle.report.scoring.mandatoryVerified, 2);
  assert.equal(bundle.report.scoring.mandatoryUnverified, 1);
  assert.ok(bundle.report.blockers.some((blocker) => blocker.code === 'evidence_failed'));
});

test('V10 QA-01 adapter: missing test receipts and missing reviewer observations block', async () => {
  const { doc, snapshot } = await getDeliveredFixture();

  const noReceipt = cloneJson(doc);
  noReceipt.tasks[0].attemptArtifacts.tests = [];
  const withoutReceipt = evaluateLifecycleEvidenceGate(noReceipt, optionsFor(noReceipt, snapshot));
  assert.equal(withoutReceipt.verdict, 'blocked');
  assert.ok(withoutReceipt.report);
  const missingTest = criterionById(withoutReceipt.report, lifecycleEvidenceCriterionId('task-impl', 'crit-tests'));
  assert.equal(missingTest.status, 'missing');
  assert.ok(missingTest.reasonCodes.includes('evidence_missing'));
  assert.ok(withoutReceipt.report.blockers.some((blocker) => blocker.code === 'evidence_missing'));

  const noReviewEvidence = cloneJson(doc);
  noReviewEvidence.evidence = noReviewEvidence.evidence.filter((entry) => entry.phase !== 'review');
  assert.equal(noReviewEvidence.reviewState.lastResult.verdict, 'pass');
  const withoutReview = evaluateLifecycleEvidenceGate(noReviewEvidence, optionsFor(noReviewEvidence, snapshot));
  assert.equal(withoutReview.verdict, 'blocked');
  assert.ok(withoutReview.report);
  assert.ok(withoutReview.report.criteria.every((criterion) => criterion.status === 'pending_review'));
  assert.ok(withoutReview.report.blockers.some((blocker) => blocker.code === 'independent_review_missing'));
});

test('V10 QA-01 adapter: negative controls are mandatory and a passed negative control does not count', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const options = optionsFor(doc, snapshot);
  const testId = lifecycleEvidenceCriterionId('task-impl', 'crit-tests');

  const missing = evaluateLifecycleEvidenceGate(doc, {
    ...options,
    negativeControls: options.negativeControls.filter((control) => control.criterionId !== testId),
  });
  assert.equal(missing.verdict, 'blocked');
  assert.equal(missing.report, null);
  assert.ok(missing.missingFacts.includes(`negativeControls:${testId}`));
  assert.ok(missing.blockers.some((blocker) => blocker.code === 'negative_control_required'));

  const passedControl = cloneJson(options);
  passedControl.negativeControls.find((control) => control.criterionId === testId).outcome = 'passed';
  const passed = evaluateLifecycleEvidenceGate(doc, passedControl);
  assert.equal(passed.verdict, 'blocked');
  assert.ok(passed.report);
  const criterion = criterionById(passed.report, testId);
  assert.equal(criterion.status, 'failed');
  assert.ok(criterion.reasonCodes.includes('negative_control_did_not_fail'));
  assert.ok(passed.report.blockers.some((blocker) => blocker.code === 'negative_control_did_not_fail'));
});

test('V10 QA-01 adapter: missing dependency/dataset binding facts block instead of being defaulted', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const options = optionsFor(doc, snapshot);
  delete options.bindingFacts;
  const bundle = evaluateLifecycleEvidenceGate(doc, options);
  assert.equal(bundle.verdict, 'blocked');
  assert.equal(bundle.report, null);
  assert.ok(bundle.missingFacts.includes('binding.dependencies'));
  assert.ok(bundle.missingFacts.includes('binding.dataset'));
  assert.ok(bundle.blockers.some((blocker) => blocker.code === 'binding_fact_missing'));
  assert.equal(bundle.binding, null);

  const mapped = mapLifecycleEvidenceGateInput(doc, options);
  assert.equal(mapped.input, null);
});

test('V10 QA-01 adapter: delivery proof is checked against the lifecycle record, delivery event and integration state', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const verified = verifyLifecycleEvidenceDelivery(doc, snapshot);
  assert.equal(verified.verified, true);
  assert.deepEqual([...verified.reasons], []);

  const withoutState = evaluateLifecycleEvidenceGate(doc, { ...optionsFor(doc, snapshot), integrationState: null });
  assert.equal(withoutState.verdict, 'pass');
  assert.equal(withoutState.provenance.delivery.integrationStateSupplied, false);

  const badRef = cloneJson(doc);
  badRef.delivery.verifiedRefSha = 'd'.repeat(40);
  const badRefResult = evaluateLifecycleEvidenceGate(badRef, optionsFor(badRef, snapshot));
  assert.equal(badRefResult.verdict, 'blocked');
  assert.equal(badRefResult.report, null);
  assert.ok(badRefResult.blockers.some((blocker) => blocker.code === 'verified_ref_sha_mismatch'));

  const badState = cloneJson(snapshot);
  for (const queue of Object.values(badState.queue.queues)) {
    const candidate = Object.values(queue.candidates)[0];
    candidate.integrated.integratedSha = 'e'.repeat(40);
  }
  const badStateResult = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, badState));
  assert.equal(badStateResult.verdict, 'blocked');
  assert.equal(badStateResult.report, null);
  assert.ok(badStateResult.blockers.some((blocker) => blocker.code === 'integration_state_integrated_sha_mismatch'));
});

test('V10 QA-01 adapter: free-text lifecycle fields and integration tokens are never copied into the bundle', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const marker = 'W335_PRIVATE_SENTINEL_5b7d1e';
  const tampered = cloneJson(doc);
  const tamperedState = cloneJson(snapshot);
  tampered.title = `${marker} title`;
  tampered.goal.statement = `${marker} goal statement`;
  tampered.tasks[0].title = `${marker} task title`;
  tampered.tasks[0].instructions = `${marker} instructions`;
  tampered.tasks[0].acceptanceCriteria[0].statement = `${marker} criterion statement`;
  tampered.prDraft.title = `${marker} pr title`;
  tampered.findings.push({
    id: 'fd_w335_marker', criterionId: 'crit-tests', taskId: 'task-impl', statement: `${marker} finding`,
    severity: 'high', status: 'resolved', attempt: 1, at: tampered.updatedAt, stale: false,
  });
  tampered.blockReason = { code: 'x', message: `${marker} block reason`, at: tampered.updatedAt };
  tampered.lastDispatchError = { message: `${marker} dispatch error` };
  tampered.integration.ownershipToken = marker;
  tamperedState.bindings[doc.runId].ownershipToken = marker;
  for (const queue of Object.values(tamperedState.queue.queues)) {
    const candidate = Object.values(queue.candidates)[0];
    candidate.integrated.checks[0].message = `${marker} check output`;
  }
  tampered.delivery.checks[0].message = `${marker} delivery check message`;

  const bundle = evaluateLifecycleEvidenceGate(tampered, optionsFor(tampered, tamperedState));
  assert.equal(bundle.verdict, 'pass');
  const serialized = JSON.stringify(bundle);
  assert.equal(serialized.includes(marker), false);
  assert.equal(serialized.includes('W335_PRIVATE_SENTINEL'), false);
  // The generated titles are id-derived, not the criterion statement.
  assert.equal(JSON.stringify(bundle).includes('criterion statement'), false);
});

test('V10 QA-01 adapter: mapping is deterministic, leaves inputs untouched and the exported input reproduces the report', async () => {
  const { doc, snapshot } = await getDeliveredFixture();
  const options = optionsFor(doc, snapshot);
  const docBefore = JSON.stringify(doc);
  const snapshotBefore = JSON.stringify(snapshot);
  const optionsBefore = JSON.stringify(options);

  const first = evaluateLifecycleEvidenceGate(doc, options);
  const second = evaluateLifecycleEvidenceGate(doc, options);
  assert.equal(first.report.reportDigest, second.report.reportDigest);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(doc), docBefore);
  assert.equal(JSON.stringify(snapshot), snapshotBefore);
  assert.equal(JSON.stringify(options), optionsBefore);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.report), true);
  assert.equal(Object.isFrozen(first.input), true);

  const clocked = evaluateLifecycleEvidenceGate(doc, { ...options, now: undefined, clock: () => options.now });
  assert.equal(clocked.report.reportDigest, first.report.reportDigest);

  const mapped = mapLifecycleEvidenceGateInput(doc, options);
  assert.ok(mapped.input);
  const direct = evaluateEvidenceGate(mapped.input, { now: options.now });
  assert.equal(direct.reportDigest, first.report.reportDigest);
  assert.equal(direct.verdict, 'pass');

  assert.throws(() => evaluateLifecycleEvidenceGate(doc, { ...options, now: undefined }), (error) => (
    error instanceof LifecycleEvidenceAdapterError && error.code === 'lifecycle_evidence/missing_clock'
  ));
  assert.throws(() => evaluateLifecycleEvidenceGate(doc, { ...options, unknown: true }), (error) => (
    error instanceof LifecycleEvidenceAdapterError && error.code === 'lifecycle_evidence/invalid_options'
  ));
  assert.throws(() => evaluateLifecycleEvidenceGate({ schema: 'wrong' }, options), (error) => (
    error instanceof LifecycleEvidenceAdapterError && error.code === 'lifecycle_evidence/invalid_document'
  ));
  assert.throws(() => evaluateLifecycleEvidenceGate(doc, { ...options, bindingFacts: { nope: 1 } }), (error) => (
    error instanceof LifecycleEvidenceAdapterError && error.code === 'lifecycle_evidence/invalid_binding_facts'
  ));

  // Source scan: no wall-clock reads, randomness, network or filesystem writes.
  const source = readFileSync(new URL('../src/lifecycleEvidenceAdapter.js', import.meta.url), 'utf8');
  for (const banned of ['Date.now(', 'Math.random(', 'fetch(', 'writeFileSync', 'appendFileSync']) {
    assert.equal(source.includes(banned), false, `adapter must not contain ${banned}`);
  }
  assert.equal(source.includes('readOnly: true'), true);
});

test('V10 QA-01 adapter: the optional SQLite loader reads the persisted rows read-only and reproduces the same report', async () => {
  const { doc, snapshot, runId } = await getDeliveredFixture();
  const directory = mkdtempSync(join(tmpdir(), 'shall-w335-sqlite-'));
  const dbPath = join(directory, 'state.sqlite');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    insert.run(`v7.lifecycle.run.${runId}`, JSON.stringify(doc), doc.updatedAt);
    insert.run('v7.lifecycle.integration.state', JSON.stringify(snapshot), doc.updatedAt);
    db.close();

    const fileBefore = sha256(readFileSync(dbPath));
    const options = optionsFor(doc, snapshot);
    delete options.integrationState;
    const fromSqlite = evaluateLifecycleEvidenceFromSqlite(dbPath, runId, options);
    const direct = evaluateLifecycleEvidenceGate(doc, optionsFor(doc, snapshot));
    assert.equal(fromSqlite.verdict, 'pass');
    assert.equal(fromSqlite.report.reportDigest, direct.report.reportDigest);
    assert.equal(sha256(readFileSync(dbPath)), fileBefore, 'the read-only loader must not change the database file bytes');

    const reader = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const sources = loadLifecycleEvidenceSources(reader, runId);
      assert.equal(sources.runId, runId);
      assert.equal(sources.lifecycleDoc.status, 'delivered');
      assert.equal(sources.integrationState.schema, LIFECYCLE_EVIDENCE_INTEGRATION_STATE_SCHEMA);
      assert.equal(Object.isFrozen(sources), true);
      assert.throws(() => loadLifecycleEvidenceSources(reader, 'lr_does_not_exist'), (error) => (
        error instanceof LifecycleEvidenceAdapterError && error.code === 'lifecycle_evidence/run_not_found'
      ));
    } finally {
      reader.close();
    }
    assert.equal(sha256(readFileSync(dbPath)), fileBefore);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
