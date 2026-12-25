// W787 — governed-by-default Local CI merge gate wired into the lifecycle
// integration path (real temp Git, synthetic files only).
//
// Each test drives the REAL createV7LifecycleRuntime (minimal temp SQLite
// schema) + REAL createV7LifecycleIntegration against a temp git repo. The
// orthogonal IMM-02 lifecycle evidence gate is set to explicit compat here so
// these tests isolate the Local CI merge gate under test; the Local CI gate
// itself stays governed unless a test explicitly asks for the documented
// compat opt-out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import { createV7LifecycleIntegration } from '../src/lifecycleIntegration.js';
import {
  createLocalCIEvidence, createLocalCIPolicy, localCISha256,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import { createLocalCIEvidenceStore } from '../src/localCIEvidenceStore.js';
import { deriveLocalCIRepoId } from '../src/localCIMergeGateIntegrator.js';

const OWNER_ID = 'u_w787_gate';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'worker-w787';
const CLOCK_START = Date.parse('2026-12-25T10:00:00Z');
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  '',
].join('\n');
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const sha = (value) => `sha256:${sha256(value)}`;
const iso = (ms) => new Date(ms).toISOString();

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}
function gitMaybe(dir, args) {
  try { return git(dir, args); } catch { return null; }
}

function createHarness(db) {
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-w787', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w787', 'tenant-w787', 'W787 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w787', 'org-w787', 'W787 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w787', 'ws-w787', 'W787 Project', 'greenfield', null);

  let tick = 0;
  const clock = () => CLOCK_START + (tick++) * 1000;
  // evidenceGatePolicy compat is the orthogonal IMM-02 lifecycle evidence gate;
  // the Local CI merge gate is injected explicitly per integration below.
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock, evidenceGatePolicy: 'compat' });
  let promptCounter = 0;
  let latest = null;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_w787_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const claimLatest = async (resultForPhase) => {
    assert.ok(latest, 'a prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.admitPromptClaim(row, { ownerId: WORKER_OWNER });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.recordPromptOutcome(row, { ownerId: WORKER_OWNER }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w787-provider', model: 'local-w787-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
    return outcome;
  };
  return { db, runtime, clock, dispatchPrompt, claimLatest };
}

function planBody() {
  return {
    projectId: 'project-w787',
    title: 'W787 governed local CI merge gate fixture',
    correlationId: 'corr-w787-local-ci-gate',
    goal: { id: 'goal-w787', revision: 'g1', statement: 'Add a double() helper backed by recorded evidence.' },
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

const goodEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 0, outputSha256: sha256('fixture test pass') }],
  artifacts: [
    { name: 'feature.mjs', sha256: sha256(GOOD_FEATURE), bytes: GOOD_FEATURE.length },
    { name: 'test.mjs', sha256: sha256(TEST_JS), bytes: TEST_JS.length },
  ],
});

function createRepos() {
  const root = mkdtempSync(join(tmpdir(), 'shall-w787-gate-'));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'w787-gate', private: true, type: 'module' }));
  writeFileSync(join(base, 'feature.mjs'), 'export function double(x) { return x; }\n');
  git(base, ['config', 'user.email', 'w787@shall.invalid']);
  git(base, ['config', 'user.name', 'W787 Fixture']);
  git(base, ['config', 'commit.gpgsign', 'false']);
  git(base, ['add', '.']);
  git(base, ['commit', '-qm', 'fixture baseline']);
  const workspace = join(root, 'workspace');
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, workspace]);
  execFileSync('git', ['clone', '-q', base, target]);
  for (const dir of [workspace, target]) {
    git(dir, ['config', 'user.email', 'w787@shall.invalid']);
    git(dir, ['config', 'user.name', 'W787 Fixture']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
  }
  writeFileSync(join(workspace, 'feature.mjs'), GOOD_FEATURE);
  writeFileSync(join(workspace, 'test.mjs'), TEST_JS);
  return { root, workspace, target };
}

const POLICY_INPUT = Object.freeze({
  policyId: 'w787-lifecycle-policy',
  version: 1,
  requiredTests: ['unit'],
  requiredSecurityChecks: ['secret-scan'],
  requiredArchitectureChecks: ['arch-smoke'],
  requiredArchitectures: ['arm64'],
  freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
  review: { minimumApprovals: 1 },
  ownership: { requiredOwnerId: OWNER_ID, requiredBranch: 'main' },
  mergeAuthorization: { authorizedActors: [OWNER_ID], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
  requiredRuntimeVersions: { node: process.version },
});

const GOOD_CHECKS = Object.freeze([
  { id: 'unit', category: 'test', status: 'pass', mandatory: true },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
  { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
]);

const WRITER_ID = 'writer-w787';
const defaultRunCommand = (argv) => ({
  exitCode: 0, timedOut: false, denied: false, durationMs: 1,
  output: `fixture check ${argv.join(' ')} passed`,
});

/**
 * Build a lifecycle run at ready_for_integration, then enqueue it into the
 * real lifecycle integration with a real temp git target repository.
 */
async function buildReadyFixture({ mode = 'governed', runCommand = null, injectStore = true } = {}) {
  const db = new DatabaseSync(':memory:');
  const repos = createRepos();
  const harness = createHarness(db);
  const { runtime, dispatchPrompt } = harness;
  try {
    const created = runtime.createRun(planBody(), { actor: ACTOR });
    const runId = created.runId;
    let view = created;
    await runtime.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt });
    view = runtime.getRun(runId);
    await harness.claimLatest(() => ({ evidence: goodEvidence() }));
    view = runtime.getRun(runId);
    await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
    view = runtime.getRun(runId);
    await harness.claimLatest(() => ({
      verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence(),
    }));
    view = runtime.getRun(runId);
    assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));

    const store = injectStore ? createLocalCIEvidenceStore({ db, now: harness.clock, mode }) : null;
    const integration = createV7LifecycleIntegration({
      db, ownerUserId: OWNER_ID, lifecycle: runtime, now: harness.clock,
      resolveWorkspace: () => ({ directory: repos.workspace }),
      runCommand: runCommand ?? defaultRunCommand,
      localCIMergeGateMode: mode,
      ...(mode === 'governed' && injectStore ? { localCIEvidenceStore: store } : {}),
    });
    const enqueued = integration.enqueue(runId, { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID }, { actor: ACTOR });
    assert.equal(typeof enqueued.ownershipToken, 'number');
    const snapshot = integration.snapshot();
    const binding = snapshot.bindings[runId];
    const candidateId = binding.candidateId;
    const candidateSha = binding.candidateSha;
    const baseSha = binding.baseSha;
    const treeHash = git(repos.target, ['rev-parse', `${candidateSha}^{tree}`]);
    const repoId = deriveLocalCIRepoId({ repoRoot: repos.target, commitSha: candidateSha });
    const canonicalChecks = (binding.checks ?? []).map((check) => ({
      name: check.name,
      argv: check.argv.map(String),
      expectExitCode: Number.isInteger(check.expectExitCode) ? check.expectExitCode : 0,
    })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const checksDigest = localCISha256(canonicalChecks);

    const makeEvidence = (overrides = {}) => {
      const now = harness.clock();
      const { checks = GOOD_CHECKS.map((c) => ({ ...c })), ageMs = 1000, ...rest } = overrides;
      return createLocalCIEvidence({
        evidenceId: 'ev-w787-1',
        repoId, branch: 'main', commitSha: candidateSha, treeHash, baseSha,
        candidateId, mergeTrainId: null,
        deviceId: 'w787-device', os: 'darwin', architecture: 'arm64',
        runtimeVersions: { node: process.version }, toolchainVersions: {},
        lockfileHashes: { 'git:tree': treeHash },
        configHashes: { 'lifecycle:checks': checksDigest },
        suiteId: 'w787-suite',
        startedAt: iso(now - ageMs - 120_000),
        endedAt: iso(now - ageMs),
        checks,
        artifactHashes: { 'w787-artifact': sha('artifact') },
        logDigest: sha('log'),
        policyId: POLICY_INPUT.policyId,
        policyVersion: POLICY_INPUT.version,
        ...rest,
      });
    };

    const putPolicy = (patch = {}) => store.putPolicy({
      ...POLICY_INPUT,
      ...patch,
    }, { actorId: OWNER_ID });

    return {
      db, repos, harness, runtime, runId, store, integration, enqueued,
      token: enqueued.ownershipToken, candidateId, candidateSha, baseSha, treeHash, repoId,
      checksDigest, makeEvidence, putPolicy,
      targetRef: () => git(repos.target, ['rev-parse', 'refs/heads/main']),
      cleanup: () => { try { db.close(); } catch { /* closed */ } rmSync(repos.root, { recursive: true, force: true }); },
    };
  } catch (error) {
    try { db.close(); } catch { /* closed */ }
    rmSync(repos.root, { recursive: true, force: true });
    throw error;
  }
}

const integrateOnce = (fx) => fx.integration.integrate(fx.runId, { writerId: WRITER_ID, token: fx.token }, { actor: ACTOR });

function assertGateRejectedUnchanged(fx, result, expectedCode) {
  assert.equal(result.integrationStatus, 'blocked', JSON.stringify(result.outcome?.mergeGate ?? null));
  assert.equal(result.outcome?.kind, 'local_ci_merge_gate_rejected');
  assert.equal(result.outcome?.code, 'local_ci_merge_gate_rejected');
  assert.equal(result.refUpdated, false);
  assert.equal(fx.targetRef(), fx.baseSha, 'the target ref must not move when the gate rejects');
  assert.equal(fx.runtime.getRun(fx.runId).status, 'ready_for_integration', 'lifecycle run stays ready, never delivered');
  assert.equal(fx.runtime.getRun(fx.runId).delivery, null);
  assert.equal(fx.integration.status(fx.runId).candidate.status, 'queued', 'candidate is requeued from the persisted claim state');
  assert.ok(Array.isArray(result.localCiGate.findingCodes));
  if (expectedCode) {
    assert.ok(result.localCiGate.findingCodes.includes(expectedCode),
      `expected ${expectedCode} in ${JSON.stringify(result.localCiGate.findingCodes)}`);
  }
}

// ---------------------------------------------------------------------------
// Governed default + full pass after owner policy + exact evidence
// ---------------------------------------------------------------------------

test('W787 governed gate: no policy fails closed, then owner policy + exact-bound evidence passes after requeue and the merge occurs', async () => {
  const fx = await buildReadyFixture();
  try {
    assert.equal(fx.integration.localCIMergeGateMode, 'governed');
    assert.equal(fx.integration.status(fx.runId).localCIMergeGateMode, 'governed');

    const first = integrateOnce(fx);
    assertGateRejectedUnchanged(fx, first, 'local_ci_policy/missing');
    assert.equal(first.localCiGate.code, 'local_ci_policy/missing');
    assert.equal(fx.runtime.getRun(fx.runId).status, 'ready_for_integration');

    // Requeue count incremented; the persisted pure queue state comes from the
    // pre-integrateCandidate claim state (not the in-memory blocked clone).
    const afterFirst = fx.integration.status(fx.runId);
    assert.equal(afterFirst.candidate.status, 'queued');
    assert.equal(afterFirst.candidate.requeueCount, 1);
    assert.equal(afterFirst.candidate.conflict, null);
    assert.ok(afterFirst.audit.some((entry) => entry.type === 'local_ci_merge_gate_rejected'));

    fx.putPolicy();
    const second = integrateOnce(fx);
    assertGateRejectedUnchanged(fx, second, 'evidence/missing');

    fx.store.ingestEvidence(fx.makeEvidence(), { actorId: OWNER_ID });
    const third = integrateOnce(fx);
    assert.equal(third.integrationStatus, 'integrated', JSON.stringify(third.outcome ?? null));
    assert.equal(fx.targetRef(), third.integratedSha);
    assert.equal(third.integratedSha, third.outcome.candidateSha, 'governed lifecycle merge is fast-forward');
    assert.equal(fx.targetRef(), fx.candidateSha);
    assert.equal(git(fx.repos.target, ['rev-parse', `${third.integratedSha}^{tree}`]), fx.treeHash);
    const delivered = fx.runtime.getRun(fx.runId);
    assert.equal(delivered.status, 'delivered');
    assert.equal(delivered.delivery.integratedSha, fx.candidateSha);

    const decisions = fx.store.listDecisions();
    assert.equal(decisions[0].allowed, true);
    assert.equal(decisions[0].code, 'local_ci_merge_gate/passed');
    assert.equal(decisions[0].runId, fx.runId);
    assert.ok(decisions[0].bindingDigest.startsWith('sha256:'));
    // Sanitised: no evidence/check message text is persisted as decision history.
    assert.equal(JSON.stringify(decisions).includes('"message"'), false);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// Every rejection class leaves the target ref unchanged and the change isolated
// ---------------------------------------------------------------------------

const rejectScenarios = [
  {
    name: 'stale evidence',
    evidence: (fx) => ({ ageMs: 2 * 60 * 60 * 1000 }),
    expected: 'evidence/stale',
  },
  {
    name: 'wrong commit (evidence bound to another commit)',
    evidence: (fx) => ({ commitSha: 'd'.repeat(40) }),
    expected: 'evidence/missing',
  },
  {
    name: 'wrong tree (evidence bound to another tree)',
    evidence: (fx) => ({ treeHash: 'e'.repeat(40) }),
    expected: 'evidence/missing',
  },
  {
    name: 'wrong base (evidence bound to another base)',
    evidence: (fx) => ({ baseSha: 'f'.repeat(40) }),
    expected: 'evidence/base_mismatch',
  },
  {
    name: 'mandatory check skipped',
    evidence: () => ({
      checks: GOOD_CHECKS.map((c) => (c.id === 'unit' ? { ...c, status: 'skip' } : { ...c })),
    }),
    expected: 'evidence/mandatory_skipped',
  },
  {
    name: 'security check missing',
    evidence: () => ({
      checks: GOOD_CHECKS.filter((c) => c.category !== 'security').map((c) => ({ ...c })),
    }),
    expected: 'evidence/required_security_missing',
  },
  {
    name: 'required architecture missing',
    policy: () => ({ requiredArchitectures: ['arm64', 'x86_64'] }),
    expected: 'evidence/architecture_missing',
  },
  {
    name: 'required review missing',
    policy: () => ({ review: { minimumApprovals: 1, requiredReviewers: ['reviewer-2'] } }),
    expected: 'reviews/required_reviewer_missing',
  },
];

for (const scenario of rejectScenarios) {
  test(`W787 governed gate rejects ${scenario.name} and leaves the target ref unchanged`, async () => {
    const fx = await buildReadyFixture();
    try {
      fx.putPolicy(scenario.policy ? scenario.policy() : {});
      fx.store.ingestEvidence(fx.makeEvidence(scenario.evidence ? scenario.evidence(fx) : {}), { actorId: OWNER_ID });
      const result = integrateOnce(fx);
      assertGateRejectedUnchanged(fx, result, scenario.expected);
      assert.equal(fx.runtime.getRun(fx.runId).status, 'ready_for_integration');
      assert.equal(fx.runtime.getRun(fx.runId).events.some((event) => event.type === 'integration_delivered'), false);
      // The failure is isolated: only this candidate was requeued; no other candidate exists and the target tree is untouched.
      const status = fx.integration.status(fx.runId);
      assert.equal(status.candidate.status, 'queued');
      assert.equal(status.candidate.integrated, null);
      assert.equal(git(fx.repos.target, ['status', '--porcelain=v1']), '');
    } finally { fx.cleanup(); }
  });
}

test('W787 governed gate fails closed when no trusted gate provider/store is wired (governed default cannot silently bypass)', async () => {
  const fx = await buildReadyFixture({ mode: 'governed', injectStore: false });
  try {
    const result = integrateOnce(fx);
    assertGateRejectedUnchanged(fx, result, 'local_ci_merge_gate/unavailable');
    assert.equal(result.localCiGate.code, 'local_ci_merge_gate/unavailable');
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// TOCTOU: target tip moved between combined checks and the ref update
// ---------------------------------------------------------------------------

test('W787 governed gate: target tip moved during combined checks rejects (target/base_moved), preserves the raced tip and requeues on the observed base', async () => {
  const race = { done: false, target: null };
  const fixturePromise = buildReadyFixture({
    runCommand: (argv) => {
      if (!race.done && race.target) {
        race.done = true;
        writeFileSync(join(race.target, 'race.txt'), 'owner race advance\n');
        git(race.target, ['add', '-A']);
        git(race.target, ['commit', '-qm', 'owner race advance']);
      }
      return defaultRunCommand(argv);
    },
  });
  const fx = await fixturePromise;
  try {
    race.target = fx.repos.target;
    fx.putPolicy();
    fx.store.ingestEvidence(fx.makeEvidence(), { actorId: OWNER_ID });
    const result = integrateOnce(fx);
    assert.equal(race.done, true, 'combined checks ran and moved the target');
    const racedSha = git(fx.repos.target, ['rev-parse', 'refs/heads/main']);
    assert.notEqual(racedSha, fx.baseSha);
    assert.equal(result.integrationStatus, 'blocked');
    assert.equal(result.refUpdated, false);
    assert.ok(result.localCiGate.findingCodes.includes('target/base_moved'),
      JSON.stringify(result.localCiGate.findingCodes));
    assert.equal(fx.targetRef(), racedSha, 'the raced owner commit is preserved; the candidate was not merged');
    assert.notEqual(fx.targetRef(), fx.candidateSha);
    const status = fx.integration.status(fx.runId);
    assert.equal(status.candidate.status, 'queued');
    assert.equal(status.queue.baseSha, racedSha, 'queue base was updated from the requeued state to the live raced tip');
    assert.equal(fx.runtime.getRun(fx.runId).status, 'ready_for_integration');
  } finally {
    race.target = null;
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Explicit compat opt-out (legacy ungated behaviour, clearly labelled)
// ---------------------------------------------------------------------------

test('W787 compat opt-out: explicit localCIMergeGateMode=compat runs the documented legacy ungated merge and is labelled in status', async () => {
  const fx = await buildReadyFixture({ mode: 'compat', injectStore: false });
  try {
    assert.equal(fx.integration.localCIMergeGateMode, 'compat');
    assert.equal(fx.integration.status(fx.runId).localCIMergeGateMode, 'compat');
    const result = integrateOnce(fx);
    assert.equal(result.integrationStatus, 'integrated', JSON.stringify(result.outcome ?? null));
    assert.equal(fx.targetRef(), result.integratedSha);
    assert.equal(fx.runtime.getRun(fx.runId).status, 'delivered');
  } finally { fx.cleanup(); }
});
