// IMM-02 — lifecycle delivery gate enforcement.
//
// Uses the REAL createV7LifecycleRuntime / createV7LifecycleIntegration against
// an in-memory SQLite harness and a temp git repository (synthetic fixtures
// only). The gate is the EXISTING lifecycleEvidenceAdapter -> evidenceGate.
// The governed default refuses to record delivery without a passing gate;
// explicit compat keeps legacy behaviour for old callers/tests only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  V7LifecycleError,
  createV7LifecycleRuntime,
  V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA,
} from '../src/lifecycleRuntime.js';
import { createV7LifecycleIntegration, LifecycleIntegrationError } from '../src/lifecycleIntegration.js';
import {
  lifecycleEvidenceCriterionId,
  readLifecycleEvidenceGateOptions,
  writeLifecycleEvidenceGateOptions,
  LIFECYCLE_EVIDENCE_GATE_OPTIONS_KEY_PREFIX,
} from '../src/lifecycleEvidenceAdapter.js';

const OWNER_ID = 'u_imm02_lifecycle';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'worker-imm02-lifecycle';
const CLOCK_START = Date.parse('2026-06-01T00:00:00Z');
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  '',
].join('\n');
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

function createHarness(db, runtimeOptions = {}) {
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-imm02', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-imm02', 'tenant-imm02', 'IMM02 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-imm02', 'org-imm02', 'IMM02 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-imm02', 'ws-imm02', 'IMM02 Project', 'greenfield', null);
  let tick = 0;
  const clock = () => CLOCK_START + (tick++) * 1000;
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock, ...runtimeOptions });
  let promptCounter = 0;
  let latest = null;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_imm02_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const runRow = (id, payload) => ({
    id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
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
      provider: 'local-imm02-provider', model: 'local-imm02-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    return outcome;
  };
  return { db, runtime, clock, dispatchPrompt, claimLatest };
}

function planBody(over = {}) {
  return {
    projectId: 'project-imm02',
    title: 'IMM-02 lifecycle delivery gate fixture',
    correlationId: 'corr-imm02-lifecycle-gate',
    goal: { id: 'goal-imm02', revision: 'g1', statement: 'Add a double() helper backed by recorded evidence.' },
    tasks: [{
      id: 'task-impl', title: 'Implement double() in feature.mjs', instructions: 'Create feature.mjs exporting double(x) and a test.',
      role: 'engineer', identity: 'engineer-1',
      acceptanceCriteria: [
        { id: 'crit-artifact-feature', statement: 'feature.mjs matches the accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(GOOD_FEATURE) } },
        { id: 'crit-artifact-test', statement: 'test.mjs matches the accepted SHA-256', verification: { type: 'artifact_sha256', name: 'test.mjs', sha256: sha256(TEST_JS) } },
        { id: 'crit-tests', statement: 'the feature-tests check exits 0', verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
      ],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
    ...over,
  };
}

const goodEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 0, outputSha256: sha256('fixture test pass') }],
  artifacts: [
    { name: 'feature.mjs', sha256: sha256(GOOD_FEATURE), bytes: GOOD_FEATURE.length },
    { name: 'test.mjs', sha256: sha256(TEST_JS), bytes: TEST_JS.length },
  ],
});

/** Drive a fresh run to ready_for_integration through the real runtime. */
async function buildReady(db, harness, plan = planBody()) {
  const created = harness.runtime.createRun(plan, { actor: ACTOR });
  const runId = created.runId;
  await harness.runtime.authorizeRun(runId, { expectedRevision: created.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
  await harness.claimLatest(() => ({ evidence: goodEvidence() }));
  let view = harness.runtime.getRun(runId);
  await harness.runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
  view = harness.runtime.getRun(runId);
  await harness.claimLatest(() => ({ verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence() }));
  view = harness.runtime.getRun(runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));
  return { runId, view };
}

function negativeControlsFor(doc) {
  const controls = [];
  for (const task of doc.tasks) {
    for (const criterion of task.acceptanceCriteria) {
      controls.push({
        criterionId: lifecycleEvidenceCriterionId(task.id, criterion.id),
        id: `negative:${task.id}:${criterion.id}`,
        command: `imm02-negative-control ${task.id} ${criterion.id}`,
        version: 'imm02-negative-control@1',
        outcome: 'failed',
        observedAt: doc.updatedAt,
        exitCode: 1,
      });
    }
  }
  return controls;
}

function gateOptionsFor(doc, extra = {}) {
  return {
    bindingFacts: { dependencies: `sha256:${sha256('imm02 fixture dependency lock')}`, dataset: 'imm02-fixture-dataset@1' },
    negativeControls: negativeControlsFor(doc),
    ...extra,
  };
}

function commitSha(value) { return sha256(value).slice(0, 40); }

/** Direct runtime-level enqueue with a synthetic integrated-candidate binding. */
function enqueueDirect(runtime, runId) {
  const binding = {
    candidateId: 'candidate-imm02-1',
    candidateSha: commitSha('candidate'),
    baseSha: commitSha('base'),
    changedFiles: ['feature.mjs', 'test.mjs'],
    repository: '/synthetic/imm02-target.git',
    targetBranch: 'main',
    checks: ['criterion:task-impl:crit-tests'],
  };
  const doc = runtime.recordIntegrationEnqueued(runId, { actor: ACTOR, binding });
  return { doc, binding };
}

function deliveryFor(binding) {
  const integratedSha = commitSha('integrated');
  return {
    integratedSha, verifiedRefSha: integratedSha, repository: binding.repository,
    targetBranch: binding.targetBranch, candidateId: binding.candidateId,
    baseSha: binding.baseSha, checks: [{ name: 'criterion:task-impl:crit-tests', passed: true }],
  };
}

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

test('IMM-02 lifecycle: governed is the default and delivery without recorded gate inputs is refused with the run left ready_for_integration', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    assert.equal(harness.runtime.evidenceGatePolicy, 'governed');
    const { runId } = await buildReady(db, harness);
    const { binding } = enqueueDirect(harness.runtime, runId);
    const delivery = deliveryFor(binding);

    // Read-only precondition for the integration adapter / app hook.
    const precondition = harness.runtime.checkDeliveryEvidenceGate(runId, { delivery });
    assert.equal(precondition.schema, V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA);
    assert.equal(precondition.allowed, false);
    assert.equal(precondition.verdict, 'blocked');
    assert.ok(precondition.blockerCodes.length > 0, 'blocked gate exposes explicit codes');

    const before = JSON.stringify(harness.runtime.getRun(runId));
    assert.throws(
      () => harness.runtime.recordIntegrationDelivered(runId, { actor: ACTOR, delivery }),
      (error) => error instanceof V7LifecycleError
        && error.code === 'lifecycle/evidence-gate-blocked'
        && error.status === 409
        && error.details.allowed === false
        && Array.isArray(error.details.missingFacts),
    );
    const after = harness.runtime.getRun(runId);
    assert.equal(after.status, 'ready_for_integration');
    assert.equal(after.delivery, null);
    assert.equal(after.evidenceGate, undefined);
    assert.equal(JSON.stringify(after), before, 'a blocked delivery leaves the persisted document untouched');
  } finally { db.close(); }
});

test('IMM-02 lifecycle: corrupt persisted gate options fail closed', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    const { runId } = await buildReady(db, harness);
    enqueueDirect(harness.runtime, runId);
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(`${LIFECYCLE_EVIDENCE_GATE_OPTIONS_KEY_PREFIX}${runId}`, '{not json', new Date().toISOString());
    const read = readLifecycleEvidenceGateOptions(db, runId);
    assert.equal(read.corrupt, true);
    const precondition = harness.runtime.checkDeliveryEvidenceGate(runId, { delivery: deliveryFor({ repository: '/synthetic/imm02-target.git', targetBranch: 'main' }) });
    assert.equal(precondition.allowed, false);
    assert.equal(precondition.reason, 'lifecycle/evidence-gate-options-invalid');
    assert.equal(precondition.blockerCodes.includes('options_corrupt'), true);
  } finally { db.close(); }
});

test('IMM-02 lifecycle: a blocked gate refuses delivery; recorded valid gate inputs let the real integration deliver with a stored pass summary', async () => {
  const db = new DatabaseSync(':memory:');
  const root = mkdtempSync(join(tmpdir(), 'shall-imm02-lifecycle-'));
  try {
    const harness = createHarness(db);
    const { runId } = await buildReady(db, harness);
    // A temp git repo for the real integration adapter.
    const base = join(root, 'base');
    execFileSync('git', ['init', '-q', '-b', 'main', base]);
    writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'imm02-fixture', private: true, type: 'module' }));
    writeFileSync(join(base, 'feature.mjs'), 'export function double(x) { return x; }\n');
    const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    for (const dir of [base]) {
      git(dir, ['config', 'user.email', 'imm02@shall.invalid']);
      git(dir, ['config', 'user.name', 'IMM02 Fixture']);
      git(dir, ['config', 'commit.gpgsign', 'false']);
      git(dir, ['add', '.']); git(dir, ['commit', '-qm', 'fixture baseline']);
    }
    const workspace = join(root, 'workspace');
    const target = join(root, 'target');
    execFileSync('git', ['clone', '-q', base, workspace]);
    execFileSync('git', ['clone', '-q', base, target]);
    for (const dir of [workspace, target]) {
      git(dir, ['config', 'user.email', 'imm02@shall.invalid']);
      git(dir, ['config', 'user.name', 'IMM02 Fixture']);
      git(dir, ['config', 'commit.gpgsign', 'false']);
    }
    writeFileSync(join(workspace, 'feature.mjs'), GOOD_FEATURE);
    writeFileSync(join(workspace, 'test.mjs'), TEST_JS);

    const integration = createV7LifecycleIntegration({
      db, ownerUserId: OWNER_ID, lifecycle: harness.runtime, now: harness.clock,
      resolveWorkspace: () => ({ directory: workspace }),
      runCommand: (argv) => ({ exitCode: 0, timedOut: false, denied: false, durationMs: 1, output: `fixture check ${argv.join(' ')} passed` }),
      // W787: legacy ungated-merge fixture — explicit compat for this test only.
      localCIMergeGateMode: 'compat',
    });
    const enqueued = integration.enqueue(runId, { repository: target, targetBranch: 'main', writerId: 'writer-imm02' }, { actor: ACTOR });
    const docBefore = harness.runtime.getRun(runId);

    // Blocked gate: maxAgeMs 1 ms with the fixture clock advancing seconds.
    writeLifecycleEvidenceGateOptions(db, runId, gateOptionsFor(docBefore, { maxAgeMs: 1 }), { now: Date.now() });
    const enqueuedDoc = harness.runtime.getRun(runId);
    const probeSha = commitSha('probe-delivery');
    const expired = harness.runtime.checkDeliveryEvidenceGate(runId, {
      delivery: {
        integratedSha: probeSha, verifiedRefSha: probeSha,
        repository: enqueuedDoc.integration.repository, targetBranch: enqueuedDoc.integration.targetBranch,
        baseSha: enqueuedDoc.integration.baseSha, candidateId: enqueuedDoc.integration.candidateId,
        checks: (enqueuedDoc.integration.checks ?? []).map((name) => ({ name, passed: true })),
      },
    });
    assert.equal(expired.allowed, false);
    assert.ok(expired.blockerCodes.length > 0, 'a non-passing gate exposes explicit blocker codes');

    // Record the valid gate inputs (rewrite removes the 1ms expiry) and deliver
    // through the REAL integration adapter.
    writeLifecycleEvidenceGateOptions(db, runId, gateOptionsFor(harness.runtime.getRun(runId)), { now: Date.now() });
    const integrated = integration.integrate(runId, { writerId: 'writer-imm02', token: enqueued.ownershipToken }, { actor: ACTOR });
    assert.equal(integrated.integrationStatus, 'integrated');
    const delivered = harness.runtime.getRun(runId);
    assert.equal(delivered.status, 'delivered');
    assert.equal(delivered.evidenceGate.schema, V7_LIFECYCLE_EVIDENCE_GATE_SCHEMA);
    assert.equal(delivered.evidenceGate.verdict, 'pass');
    assert.match(delivered.evidenceGate.reportDigest, /^sha256:[0-9a-f]{64}$/);
    assert.match(delivered.evidenceGate.planDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(delivered.evidenceGate.optionsSource, 'persisted');
    assert.equal(delivered.evidenceGate.candidateId, delivered.integration.candidateId);
    assert.equal(delivered.evidenceGate.planRevision, delivered.planRevision);
    const event = [...delivered.events].reverse().find((entry) => entry.type === 'integration_delivered');
    assert.equal(event.evidenceGate.verdict, 'pass');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('IMM-02 lifecycle: explicit compat mode keeps legacy delivery without a gate; a case-variant implementing reviewer is refused', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const compatDb = new DatabaseSync(':memory:');
    try {
      const compat = createHarness(compatDb, { evidenceGatePolicy: 'compat' });
      assert.equal(compat.runtime.evidenceGatePolicy, 'compat');
      const { runId } = await buildReady(compatDb, compat);
      const { binding } = enqueueDirect(compat.runtime, runId);
      const delivered = compat.runtime.recordIntegrationDelivered(runId, { actor: ACTOR, delivery: deliveryFor(binding) });
      assert.equal(delivered.status, 'delivered');
      assert.equal(delivered.evidenceGate, undefined, 'compat does not record a gate summary');
    } finally { compatDb.close(); }

    // review.identity differs only by case from task.identity: createRun's
    // exact-string check admitted it; the normalized outcome check must refuse.
    const harness = createHarness(db);
    const plan = planBody({ review: { role: 'code-reviewer', identity: 'ENGINEER-1' } });
    const created = harness.runtime.createRun(plan, { actor: ACTOR });
    const runId = created.runId;
    await harness.runtime.authorizeRun(runId, { expectedRevision: created.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
    await harness.claimLatest(() => ({ evidence: goodEvidence() }));
    let view = harness.runtime.getRun(runId);
    await harness.runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
    const result = await harness.claimLatest(() => ({ verdict: 'pass', findings: [], evidence: goodEvidence() }));
    view = harness.runtime.getRun(runId);
    assert.equal(result.code, 'lifecycle/self-review-refused');
    assert.equal(view.status, 'blocked');
    assert.equal(view.blockReason.code, 'lifecycle/self-review-refused');
  } finally { db.close(); }
});

// ---------------------------------------------------------------------------
// IMM-02 hook: the governed precondition is evaluated BEFORE updateTargetRef.
// A blocked gate must leave the target branch ref and the run untouched, and
// the same-token retry resumes once valid gate inputs exist. Explicit compat
// keeps the pre-IMM-02 integration flow (no gate evaluation).
// ---------------------------------------------------------------------------

function realIntegrationRepo(root) {
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'imm02-fixture', private: true, type: 'module' }));
  writeFileSync(join(base, 'feature.mjs'), 'export function double(x) { return x; }\n');
  const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  for (const dir of [base]) {
    git(dir, ['config', 'user.email', 'imm02@shall.invalid']);
    git(dir, ['config', 'user.name', 'IMM02 Fixture']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
    git(dir, ['add', '.']); git(dir, ['commit', '-qm', 'fixture baseline']);
  }
  const workspace = join(root, 'workspace');
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, workspace]);
  execFileSync('git', ['clone', '-q', base, target]);
  for (const dir of [workspace, target]) {
    git(dir, ['config', 'user.email', 'imm02@shall.invalid']);
    git(dir, ['config', 'user.name', 'IMM02 Fixture']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
  }
  writeFileSync(join(workspace, 'feature.mjs'), GOOD_FEATURE);
  writeFileSync(join(workspace, 'test.mjs'), TEST_JS);
  const ref = () => git(target, ['rev-parse', 'refs/heads/main']);
  return { base, workspace, target, git, ref };
}

test('IMM-02 lifecycle hook: governed blocked precondition leaves target ref unadvanced and run ready_for_integration; compat still integrates without a gate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shall-imm02-hook-'));
  const db = new DatabaseSync(':memory:');
  const compatRoot = mkdtempSync(join(tmpdir(), 'shall-imm02-hook-compat-'));
  const compatDb = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    assert.equal(harness.runtime.evidenceGatePolicy, 'governed');
    const { runId } = await buildReady(db, harness);
    const repos = realIntegrationRepo(root);
    const baseRef = repos.ref();
    const integration = createV7LifecycleIntegration({
      db, ownerUserId: OWNER_ID, lifecycle: harness.runtime, now: harness.clock,
      resolveWorkspace: () => ({ directory: repos.workspace }),
      runCommand: (argv) => ({ exitCode: 0, timedOut: false, denied: false, durationMs: 1, output: `fixture check ${argv.join(' ')} passed` }),
      // W787: legacy ungated-merge fixture — explicit compat for this test only.
      localCIMergeGateMode: 'compat',
    });
    const enqueued = integration.enqueue(runId, { repository: repos.target, targetBranch: 'main', writerId: 'writer-imm02' }, { actor: ACTOR });
    const docBefore = harness.runtime.getRun(runId);

    // No gate inputs recorded yet: the governed precondition must refuse
    // BEFORE the target branch ref is updated.
    assert.throws(
      () => integration.integrate(runId, { writerId: 'writer-imm02', token: enqueued.ownershipToken }, { actor: ACTOR }),
      (error) => error instanceof LifecycleIntegrationError
        && error.code === 'integration/evidence-gate-blocked'
        && error.status === 409
        && error.details?.refUpdated === false
        && error.details?.verdict === 'blocked'
        && Array.isArray(error.details?.blockerCodes),
    );
    assert.equal(repos.ref(), baseRef, 'the target branch ref was NOT advanced by the blocked gate');
    const afterBlocked = harness.runtime.getRun(runId);
    assert.equal(afterBlocked.status, 'ready_for_integration');
    assert.equal(afterBlocked.delivery, null);
    assert.equal(afterBlocked.evidenceGate, undefined);
    assert.equal(afterBlocked.events.some((event) => event.type === 'integration_delivered'), false,
      'the blocked gate never records an integration_delivered event');
    assert.ok(afterBlocked.revision >= docBefore.revision);

    // Still blocked on a same-token retry with no gate inputs (no ref move).
    assert.throws(
      () => integration.integrate(runId, { writerId: 'writer-imm02', token: enqueued.ownershipToken }, { actor: ACTOR }),
      (error) => error.code === 'integration/evidence-gate-blocked' && error.status === 409,
    );
    assert.equal(repos.ref(), baseRef);

    // Now record the valid gate inputs: the same-token retry resumes the
    // persisted integrating claim, passes the precondition, advances the ref
    // and records the pass summary on the delivered run.
    writeLifecycleEvidenceGateOptions(db, runId, gateOptionsFor(harness.runtime.getRun(runId)), { now: Date.now() });
    const integrated = integration.integrate(runId, { writerId: 'writer-imm02', token: enqueued.ownershipToken }, { actor: ACTOR });
    assert.equal(integrated.integrationStatus, 'integrated');
    assert.notEqual(repos.ref(), baseRef, 'the ref advances only after the gate allowed');
    assert.equal(repos.ref(), integrated.integratedSha);
    const delivered = harness.runtime.getRun(runId);
    assert.equal(delivered.status, 'delivered');
    assert.equal(delivered.evidenceGate.verdict, 'pass');
    assert.equal(delivered.delivery.integratedSha, repos.ref());

    // Explicit compat: no gate evaluation, legacy integration succeeds.
    const compat = createHarness(compatDb, { evidenceGatePolicy: 'compat' });
    assert.equal(compat.runtime.evidenceGatePolicy, 'compat');
    const builtCompat = await buildReady(compatDb, compat);
    const compatRepos = realIntegrationRepo(compatRoot);
    const compatIntegration = createV7LifecycleIntegration({
      db: compatDb, ownerUserId: OWNER_ID, lifecycle: compat.runtime, now: compat.clock,
      resolveWorkspace: () => ({ directory: compatRepos.workspace }),
      runCommand: (argv) => ({ exitCode: 0, timedOut: false, denied: false, durationMs: 1, output: `fixture check ${argv.join(' ')} passed` }),
      // W787: legacy ungated-merge fixture — explicit compat for this test only.
      localCIMergeGateMode: 'compat',
    });
    const compatEnqueued = compatIntegration.enqueue(builtCompat.runId, { repository: compatRepos.target, targetBranch: 'main', writerId: 'writer-imm02' }, { actor: ACTOR });
    const compatIntegrated = compatIntegration.integrate(builtCompat.runId, { writerId: 'writer-imm02', token: compatEnqueued.ownershipToken }, { actor: ACTOR });
    assert.equal(compatIntegrated.integrationStatus, 'integrated');
    const compatDelivered = compat.runtime.getRun(builtCompat.runId);
    assert.equal(compatDelivered.status, 'delivered');
    assert.equal(compatDelivered.evidenceGate, undefined, 'compat does not record a gate summary');
    assert.equal(compatRepos.ref(), compatIntegrated.integratedSha);
  } finally {
    db.close();
    compatDb.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(compatRoot, { recursive: true, force: true });
  }
});
