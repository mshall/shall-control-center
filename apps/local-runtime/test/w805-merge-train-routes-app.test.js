// W805 — owner-only integration-queue merge train RUNTIME ROUTE through the
// REAL createApp central auth gate + gated loopback test IdP.
//
// Local-only: loopback IdP on 127.0.0.1, temp SQLite DB, temp git repos,
// synthetic files. No external network/provider/credentials.
//
// The merge-train CI runner + composed-candidate evidence/review producer is
// the TRUSTED SERVER-SIDE provider injected into createApp (the seam the task
// allows for tests). Request fields can never supply or override it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createLocalCIEvidence, localCISha256 } from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import { getIntegrationCandidate } from '../../../packages/shall-product/src/integrationQueue.js';

const CLIENT_ID = '1234567890-w805app.apps.googleusercontent.com';
const CLIENT_SECRET = 'w805-app-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43293/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-8051', email: 'w805-owner@example.invalid', email_verified: true, name: 'W805 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-8052', email: 'w805-second@example.invalid', email_verified: true, name: 'W805 Second' });

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE', 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE',
];

const CLOCK_START = Date.parse('2026-12-25T10:00:00Z');
const COMMIT_DATE = '2026-12-25T09:50:00.000Z';
const EVIDENCE_STARTED_AT = new Date(CLOCK_START - 180_000).toISOString();
const EVIDENCE_ENDED_AT = new Date(CLOCK_START - 1_000).toISOString();
const AUTH_ISSUED_AT = new Date(CLOCK_START - 60_000).toISOString();
const AUTH_EXPIRES_AT = new Date(CLOCK_START + 24 * 60 * 60 * 1000).toISOString();
const SECRET_SENTINEL = 'W805_SYNTHETIC_SENTINEL_DO_NOT_ECHO';
const WRITER_ID = 'writer-w805-app';

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const sha = (value) => `sha256:${sha256(value)}`;

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'W805 App Fixture',
  GIT_AUTHOR_EMAIL: 'w805-app@shall.invalid',
  GIT_COMMITTER_NAME: 'W805 App Fixture',
  GIT_COMMITTER_EMAIL: 'w805-app@shall.invalid',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_DATE: COMMIT_DATE,
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const VARIANTS = [
  {
    id: 'A',
    files: {
      'a.txt': 'alpha from app candidate A\n',
      'a.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('app candidate A fixture', () => { assert.equal(1 + 1, 2); });\n",
    },
    testCommand: 'node --test a.test.mjs',
  },
  {
    id: 'B',
    files: {
      'b.txt': 'beta from app candidate B\n',
      'b.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('app candidate B fixture', () => { assert.equal(2 + 2, 4); });\n",
    },
    testCommand: 'node --test b.test.mjs',
  },
];

function createRepos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w805-app-')));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'w805-app', private: true, type: 'module' }));
  writeFileSync(join(base, 'README.md'), '# W805 app fixture\n');
  git(base, ['add', '-A']);
  git(base, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture baseline']);
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, target]);
  git(target, ['config', 'user.email', 'w805-app@shall.invalid']);
  git(target, ['config', 'user.name', 'W805 App Fixture']);
  git(target, ['config', 'commit.gpgsign', 'false']);
  const workspaces = {};
  for (const variant of VARIANTS) {
    const workspace = join(root, `workspace-${variant.id}`);
    execFileSync('git', ['clone', '-q', base, workspace]);
    for (const [name, content] of Object.entries(variant.files)) writeFileSync(join(workspace, name), content);
    workspaces[variant.id] = workspace;
  }
  return { root, base, target, workspaces };
}

async function withAuthEnv(overrides, run) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) if (value !== undefined) process.env[key] = value;
    return await run();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `test IdP authorize status ${idpResponse.status}`);
  const callbackUrl = new URL(idpResponse.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

async function request(app, method, path, { cookie, body, headers: extra } = {}) {
  const headers = { ...(extra ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  return { status: res.status, body: parsed, raw };
}

function planBody(projectId, variant) {
  return {
    projectId,
    title: `W805 app merge-train fixture ${variant.id}`,
    correlationId: `corr-w805-app-${variant.id}`,
    goal: { id: `goal-w805-app-${variant.id}`, revision: 'g1', statement: 'Fixture goal for the merge train app route.' },
    tasks: [{
      id: 'task-impl', title: 'Implement the fixture change',
      instructions: 'Write the fixture files and their test.',
      role: 'engineer', identity: 'engineer-1',
      acceptanceCriteria: [
        ...Object.entries(variant.files).map(([name, content], index) => ({
          id: `crit-artifact-${index}`, statement: `${name} matches the accepted SHA-256`,
          verification: { type: 'artifact_sha256', name, sha256: sha256(content) },
        })),
        {
          id: 'crit-tests', statement: 'the fixture test command exits 0',
          verification: { type: 'test', name: 'fixture-tests', command: variant.testCommand, expectExitCode: 0 },
        },
      ],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
}

function goodEvidence(variant) {
  return {
    tests: [{ name: 'fixture-tests', command: variant.testCommand, exitCode: 0, outputSha256: sha256('fixture test pass') }],
    artifacts: Object.entries(variant.files).map(([name, content]) => ({
      name, sha256: sha256(content), bytes: Buffer.byteLength(content, 'utf8'),
    })),
  };
}

function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w805-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w805-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w805-test-verified-identity' } });
}

let tick = 0;
const clock = () => CLOCK_START + (tick++) * 1000;

async function buildReadyRunViaApp(runtime, projectId, variant) {
  const actor = { userId: runtime.bootstrap.owner.id };
  let latest = null;
  let promptCounter = 0;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    latest = { id: `pr_w805_${variant.id}_${promptCounter}`, payload };
    return { status: 201, body: { id: latest.id, status: 'queued' } };
  };
  const claimLatest = (resultForPhase) => {
    assert.ok(latest, 'a lifecycle prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.v7Lifecycle.admitPromptClaim(row, { ownerId: 'worker-w805' });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.v7Lifecycle.recordPromptOutcome(row, { ownerId: 'worker-w805' }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w805-provider', model: 'local-w805-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
  };
  const created = runtime.v7Lifecycle.createRun(planBody(projectId, variant), { actor });
  const runId = created.runId;
  let view = created;
  await runtime.v7Lifecycle.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor, dispatchPrompt });
  view = runtime.v7Lifecycle.getRun(runId);
  claimLatest(() => ({ evidence: goodEvidence(variant) }));
  view = runtime.v7Lifecycle.getRun(runId);
  await runtime.v7Lifecycle.advance(runId, { expectedRevision: view.revision }, { actor, dispatchPrompt });
  view = runtime.v7Lifecycle.getRun(runId);
  claimLatest(() => ({ verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence(variant) }));
  view = runtime.v7Lifecycle.getRun(runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));
  return runId;
}

function policyInput(ownerId) {
  return {
    policyId: 'w805-app-policy', version: 1,
    requiredTests: ['unit'], requiredSecurityChecks: ['secret-scan'],
    requiredArchitectureChecks: ['arch-smoke'], requiredArchitectures: ['arm64'],
    freshness: { maxEvidenceAgeMs: 24 * 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
    review: { minimumApprovals: 1 },
    ownership: { requiredOwnerId: ownerId, requiredBranch: 'main' },
    mergeAuthorization: { authorizedActors: [ownerId], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
    requiredRuntimeVersions: { node: process.version },
  };
}

function policyChecks() {
  return [
    { id: 'unit', category: 'test', status: 'pass', mandatory: true },
    { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
    { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
  ];
}

function findRunForCandidate(runtime, candidateId) {
  const snapshot = runtime.v7Integration.snapshot();
  for (const [runId, binding] of Object.entries(snapshot.bindings)) {
    if (binding.candidateId === candidateId) return { runId, run: runtime.v7Lifecycle.getRun(runId) };
  }
  return null;
}

/** Test-only trusted provider injected into createApp (server-side seam). */
function makeAppMergeTrainProvider(getRuntime, getTarget) {
  const state = { admissionCalls: 0, ciCalls: 0, gateCalls: 0, gateContexts: [], ciContexts: [] };
  const provider = {
    admission: ({ candidate, run }) => {
      state.admissionCalls += 1;
      if (!run) return null;
      const reviewed = run.reviewState?.lastResult?.verdict === 'pass' && run.reviewState?.needsRereview !== true;
      const eligible = run.status === 'ready_for_integration' && !run.stop;
      return {
        branch: `lifecycle/${candidate.id}`,
        treeHash: git(getTarget(), ['rev-parse', `${candidate.candidateSha}^{tree}`]),
        priority: 10, risk: 0.2, estimatedCiDurationMs: 1000, dependencies: [],
        requiredEvidence: ['unit'], satisfiedEvidence: ['unit'],
        reviewed, eligible, gateDecision: { decision: 'pass' },
      };
    },
    ciRunner: (ctx) => {
      state.ciCalls += 1;
      state.ciContexts.push(ctx);
      const head = git(ctx.workspacePath, ['rev-parse', 'HEAD']);
      const tree = git(ctx.workspacePath, ['rev-parse', 'HEAD^{tree}']);
      if (head !== ctx.commitSha || tree !== ctx.treeHash) {
        return { status: 'fail', detail: 'disposable worktree is not at the exact composed commit/tree' };
      }
      return {
        status: 'pass',
        architectures: { arm64: { checks: policyChecks() } },
        artifacts: { 'fixture-results.json': sha('results') },
        logDigest: sha('log'),
        detail: 'injected trusted runner observed the composed worktree',
      };
    },
    gateInputFor: (ctx) => {
      state.gateCalls += 1;
      state.gateContexts.push(ctx);
      const runtime = getRuntime();
      const policy = runtime.v7LocalCIEvidenceStore.getPolicy();
      assert.ok(policy, 'owner-configured policy is available at gate input time');
      assert.equal(ctx.ciResult?.status, 'pass');
      const reviews = [];
      for (const entry of ctx.entries) {
        const found = findRunForCandidate(runtime, entry.candidateId);
        assert.ok(found, `lifecycle run exists for entry ${entry.candidateId}`);
        assert.equal(found.run.reviewState?.lastResult?.verdict, 'pass');
        reviews.push({
          id: `w805-app-review-${ctx.trainId}-${entry.candidateId}`,
          reviewerId: found.run.review.identity,
          role: found.run.review.role,
          state: 'approved',
          commitSha: ctx.commitSha,
          at: found.run.reviewState.lastResult.at,
        });
      }
      const configHashes = { 'merge-train:policy': localCISha256(policy) };
      const lockfileHashes = { 'git:tree': ctx.treeHash };
      const runtimeVersions = { node: process.version };
      const evidenceSet = policy.requiredArchitectures.map((arch) => createLocalCIEvidence({
        evidenceId: `w805-app-ev-${arch}-${ctx.trainId.slice(-10)}-${ctx.attempt}-${ctx.ciAttempt}`,
        repoId: ctx.repoId, branch: ctx.branch, commitSha: ctx.commitSha,
        treeHash: ctx.treeHash, baseSha: ctx.baseSha,
        candidateId: ctx.trainId, mergeTrainId: ctx.trainId,
        deviceId: `w805-app-device-${arch}`, os: 'darwin', architecture: arch,
        runtimeVersions, toolchainVersions: {},
        lockfileHashes, configHashes,
        suiteId: 'w805-app-merge-train-suite',
        startedAt: EVIDENCE_STARTED_AT, endedAt: EVIDENCE_ENDED_AT,
        checks: policyChecks(),
        artifactHashes: { 'fixture-results.json': sha('results') },
        logDigest: sha('log'),
        policyId: policy.policyId, policyVersion: policy.version,
      }));
      return {
        evidenceSet,
        candidate: { configHashes, lockfileHashes, runtimeVersions, toolchainVersions: {}, taskId: ctx.trainId },
        requirements: {
          reviews,
          ownership: { ownerId: runtime.bootstrap.owner.id, taskId: ctx.trainId, branch: ctx.branch, status: 'active' },
          authorization: {
            authorizationId: `w805-app-owner-train:${ctx.trainId}:${ctx.attempt}`,
            actorId: runtime.bootstrap.owner.id,
            role: 'owner',
            commitSha: ctx.commitSha,
            baseSha: ctx.baseSha,
            policyId: policy.policyId,
            policyVersion: policy.version,
            issuedAt: AUTH_ISSUED_AT,
            expiresAt: AUTH_EXPIRES_AT,
          },
        },
      };
    },
    policy: () => getRuntime().v7LocalCIEvidenceStore.getPolicy(),
    config: { maxTrainSize: 4 },
    commitDate: COMMIT_DATE,
  };
  return { provider, state };
}

test('W805 app route: loopback owner-only merge-train run is reachable through createApp and merges both candidates; anon 401, non-owner 403, CSRF/strict body rejected, direct single integrate stays governed and replay is idempotent', async () => {
  const idp = await startIdp();
  const repos = createRepos();
  const dir = mkdtempSync(join(tmpdir(), 'shall-w805-app-data-'));
  let runtime = null;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE: 'compat', // orthogonal IMM-02 gate only; local CI gate stays governed
    }, async () => {
      const mergeTrainHook = makeAppMergeTrainProvider(() => runtime, () => repos.target);
      runtime = createApp({
        dbPath: join(dir, 'w805-app.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clock, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainProvider: mergeTrainHook.provider,
      });
      const ownerId = runtime.bootstrap.owner.id;
      assert.equal(runtime.v7Integration.localCIMergeGateMode, 'governed');

      // Two project/repository rows → two lifecycle-allowed workspaces.
      const projectIds = {};
      for (const variant of VARIANTS) {
        const projectId = `p_w805_app_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W805 app project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w805_app_${variant.id}`, projectId, 'local', null, `w805-workspace-${variant.id}`, `file://invalid/w805-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of VARIANTS) {
        runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant);
      }

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId });
      const ownerCookie = await signIn(runtime.app);

      // A signed-in non-owner session (separate account); never the owner.
      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w805_nonowner', runtime.bootstrap.tenantId, 'w805-nonowner@example.invalid', 'W805 Non Owner', 'engineer', 'active');
      runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(runtime.bootstrap.orgId, 'u_w805_nonowner', 'engineer');
      runtime.accountMigration.ensureAccountForUser('u_w805_nonowner');
      const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w805_nonowner' });
      const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      // ---- auth gate: signed-out 401, signed-in non-owner 403 ----
      assert.equal((await request(runtime.app, 'GET', statusPath)).status, 401);
      assert.equal((await request(runtime.app, 'POST', runPath, { body: {} })).status, 401);
      assert.equal((await request(runtime.app, 'GET', statusPath, { cookie: nonOwnerCookie })).status, 403);
      assert.equal((await request(runtime.app, 'POST', runPath, { cookie: nonOwnerCookie, body: {} })).status, 403);

      // ---- owner via the loopback IdP session ----
      const ownerStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(ownerStatus.status, 200, JSON.stringify(ownerStatus.body));
      assert.equal(ownerStatus.body.configured, true);
      assert.deepEqual(ownerStatus.body.missingProducers, []);
      assert.equal(ownerStatus.body.localCIMergeGateMode, 'governed');
      assert.equal(ownerStatus.body.mergeTrainGate, 'w781-governed-always');
      assert.equal(ownerStatus.body.lastRun, null);
      assert.equal(ownerStatus.body.queues.length, 0);

      // ---- CSRF fence (existing central middleware) ----
      const csrf = await request(runtime.app, 'POST', runPath, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main' }, headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(csrf.status, 403);
      const badOrigin = await request(runtime.app, 'POST', runPath, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main' }, headers: { origin: 'https://evil.invalid' },
      });
      assert.equal(badOrigin.status, 403);

      // ---- strict body allowlist: policy/evidence/review/command overrides refused, no echo ----
      const injection = {
        repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token: 1,
        command: `sh -c ${SECRET_SENTINEL}`, policy: { [SECRET_SENTINEL]: true },
        evidence: [SECRET_SENTINEL], reviews: [SECRET_SENTINEL], authorization: { [SECRET_SENTINEL]: true },
        ciRunner: SECRET_SENTINEL, gateInputFor: SECRET_SENTINEL,
      };
      const injected = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: injection });
      assert.equal(injected.status, 400, injected.raw);
      assert.equal(injected.body.code, 'merge_train/invalid_body_field');
      assert.equal(injected.raw.includes(SECRET_SENTINEL), false, 'request values are never echoed');
      const bigRes = await request(runtime.app, 'POST', runPath, {
        cookie: ownerCookie, body: JSON.stringify({ valid: 'a'.repeat(20 * 1024) }),
      });
      assert.equal(bigRes.status, 413);
      assert.equal(bigRes.body.code, 'local_ci/body_too_large');
      const notJson = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: '{not-json' });
      assert.equal(notJson.status, 400);
      assert.equal(notJson.body.code, 'merge_train/invalid_json');
      assert.equal(mergeTrainHook.state.ciCalls, 0, 'rejected requests run no CI');

      // ---- enqueue both lifecycle runs; release between enqueues; last lease is current ----
      const enq = async (runId) => {
        const res = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, {
          cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        return res.body.ownershipToken;
      };
      const tokenA = await enq(runIds.A);
      const releaseA = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/lease`, {
        cookie: ownerCookie, body: { action: 'release', writerId: WRITER_ID, token: tokenA },
      });
      assert.equal(releaseA.status, 200, JSON.stringify(releaseA.body));
      const token = await enq(runIds.B);
      assert.ok(Number.isSafeInteger(token));
      const snapshot1 = runtime.v7Integration.snapshot();
      const candidateIdA = snapshot1.bindings[runIds.A].candidateId;
      const candidateIdB = snapshot1.bindings[runIds.B].candidateId;
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };

      // ---- wrong lease token: rejected before CI, no side effect ----
      const wrongToken = await request(runtime.app, 'POST', runPath, {
        cookie: ownerCookie, body: { ...validTrainBody, token: token + 1 },
      });
      assert.equal(wrongToken.status, 409, wrongToken.raw);
      assert.equal(wrongToken.body.code, 'integration_queue_merge_train/writer_unauthorized');
      assert.equal(wrongToken.body.details, undefined);
      assert.equal(mergeTrainHook.state.ciCalls, 0);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);

      // ---- no owner policy => governed gate fails closed BEFORE any train work ----
      const noPolicy = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(noPolicy.status, 409, noPolicy.raw);
      assert.equal(noPolicy.body.code, 'merge_train/policy_missing');
      assert.deepEqual(noPolicy.body.details.missingProducers, ['owner_policy']);
      assert.equal(mergeTrainHook.state.ciCalls, 0);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);

      // ---- owner PUT policy through the existing w787 route ----
      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId) });
      assert.equal(putPolicy.status, 200, JSON.stringify(putPolicy.body));
      assert.equal(putPolicy.body.configured, true);

      // ---- direct single-candidate integrate path stays governed: no evidence => blocked, ref unchanged ----
      const directBefore = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: WRITER_ID, token },
      });
      assert.equal(directBefore.status, 200, JSON.stringify(directBefore.body));
      assert.equal(directBefore.body.integrationStatus, 'blocked');
      assert.equal(directBefore.body.outcome.kind, 'local_ci_merge_gate_rejected');
      assert.ok(directBefore.body.localCiGate.findingCodes.includes('evidence/missing'), JSON.stringify(directBefore.body.localCiGate));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      assert.equal(mergeTrainHook.state.ciCalls, 0, 'the w781 gate blocked before any train CI');
      assert.equal(mergeTrainHook.state.gateCalls, 0);

      // ---- THE ACTUAL ROUTE: owner-only train run with the injected trusted provider ----
      const trained = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.equal(trained.body.idempotent, false);
      assert.deepEqual(trained.body.mergedCandidates.slice().sort(), [candidateIdA, candidateIdB].sort());
      assert.deepEqual(trained.body.isolatedCandidates, []);
      assert.equal(trained.body.delivered.length, 2);
      assert.deepEqual(trained.body.deliveryPending, []);
      assert.equal(trained.body.train.status, 'completed');
      assert.equal(trained.body.train.ciRuns, 1);
      assert.equal(mergeTrainHook.state.ciCalls, 1);
      assert.equal(mergeTrainHook.state.gateCalls, 1);
      const gateCtx = mergeTrainHook.state.gateContexts[0];
      assert.equal(gateCtx.entryCandidateIds.length, 2);
      assert.equal(gateCtx.candidateId, gateCtx.trainId);

      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.equal(tip, trained.body.train.tipShaAfter);
      assert.equal(trained.body.queueDigestAfter, trained.body.queueDigest);
      assert.equal(trained.body.queueBaseSha, tip);
      assert.notEqual(tip, targetBefore);
      assert.equal(gateCtx.commitSha, tip);
      assert.equal(gateCtx.treeHash, git(repos.target, ['rev-parse', `${tip}^{tree}`]));
      assert.equal(git(repos.target, ['merge-base', '--is-ancestor', targetBefore, tip]), '');
      assert.equal(readFileSync(join(repos.target, 'a.txt'), 'utf8'), VARIANTS[0].files['a.txt']);
      assert.equal(readFileSync(join(repos.target, 'b.txt'), 'utf8'), VARIANTS[1].files['b.txt']);
      assert.equal(git(repos.target, ['status', '--porcelain']), '');
      assert.equal(git(repos.target, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length, 1);

      const snapshot2 = runtime.v7Integration.snapshot();
      for (const [variant, runId, candidateId] of [['A', runIds.A, candidateIdA], ['B', runIds.B, candidateIdB]]) {
        const run = runtime.v7Lifecycle.getRun(runId);
        assert.equal(run.status, 'delivered', variant);
        assert.equal(run.delivery.status, 'delivered');
        const candidateInQueue = getIntegrationCandidate(snapshot2.queue, {
          repository: repos.target, targetBranch: 'main', candidateId,
        });
        assert.equal(run.delivery.integratedSha, candidateInQueue.integrated.integratedSha);
        assert.equal(snapshot2.bindings[runId].integratedSha, run.delivery.integratedSha);
        assert.equal(snapshot2.bindings[runId].mergeTrain.trainId, gateCtx.trainId);
        const candidateOutcome = trained.body.candidates.find((c) => c.candidateId === candidateId);
        assert.equal(snapshot2.bindings[runId].mergeTrain.gateBindingDigest, candidateOutcome.gateBindingDigest);
        assert.ok(candidateOutcome.gateBindingDigest.startsWith('sha256:'));
        assert.equal(git(repos.target, ['merge-base', '--is-ancestor', run.delivery.integratedSha, tip], { allowFailure: true }), '');
      }

      // ---- replay: true no-op through the route ----
      const replay = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(replay.status, 200, replay.raw);
      assert.equal(replay.body.idempotent, true);
      assert.deepEqual(replay.body.mergedCandidates, []);
      assert.deepEqual(replay.body.delivered, []);
      assert.equal(replay.body.queueDigestAfter, trained.body.queueDigestAfter);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);
      assert.equal(mergeTrainHook.state.ciCalls, 1);
      assert.equal(mergeTrainHook.state.gateCalls, 1);

      // ---- GET status exposes lastRun + queue state (owner only) ----
      const finalStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(finalStatus.status, 200, finalStatus.raw);
      assert.equal(finalStatus.body.lastRun.idempotent, true, 'lastRun is the last invocation (the idempotent replay)');
      assert.deepEqual(finalStatus.body.lastRun.mergedCandidates, []);
      assert.equal(finalStatus.body.queueDigest, trained.body.queueDigestAfter);
      const listed = finalStatus.body.queues.find((q) => q.target.targetBranch === 'main' && q.target.repository === realpathSync(repos.target));
      assert.ok(listed, 'the target queue is listed');
      assert.deepEqual(listed.candidates.map((c) => c.status), ['integrated', 'integrated']);
      assert.equal(listed.writerLease.token, undefined, 'status leases are sanitised (no ownership token)');

      // ---- post-train single-candidate integrate cannot double-deliver ----
      const atTip = [runIds.A, runIds.B].find((runId) => snapshot2.bindings[runId].integratedSha === tip);
      const other = [runIds.A, runIds.B].find((runId) => runId !== atTip);
      const eventsBefore = [runIds.A, runIds.B].map((runId) => runtime.v7Lifecycle.getRun(runId).events.length);
      const replayDirect = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${atTip}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: WRITER_ID, token },
      });
      assert.equal(replayDirect.status, 200, replayDirect.raw);
      assert.equal(replayDirect.body.integrationStatus, 'integrated');
      assert.equal(replayDirect.body.idempotent, true);
      const otherDirect = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${other}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: WRITER_ID, token },
      });
      assert.equal(otherDirect.status, 409, otherDirect.raw);
      assert.equal(otherDirect.body.code, 'integration/integrated-ref-mismatch');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);
      assert.equal(mergeTrainHook.state.ciCalls, 1);
      assert.equal(mergeTrainHook.state.gateCalls, 1);
      assert.deepEqual([runIds.A, runIds.B].map((runId) => runtime.v7Lifecycle.getRun(runId).events.length), eventsBefore);

      // non-owner is still refused after the owner's successful run
      assert.equal((await request(runtime.app, 'POST', runPath, { cookie: nonOwnerCookie, body: validTrainBody })).status, 403);
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
