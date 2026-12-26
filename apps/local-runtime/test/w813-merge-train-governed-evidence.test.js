// W813 — REAL default merge-train provider + GOVERNED (default) IMM-02
// lifecycle delivery evidence end-to-end through createApp.
//
// NO SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE=compat is set anywhere: the
// orthogonal IMM-02 lifecycle delivery gate is GOVERNED (default) and must
// pass for the composed train commits. The owner explicitly maps each
// predeclared criterion + negative control to trusted server-config CI command
// ids through the new owner-only delivery-evidence route; every check result
// and negative-control outcome is derived from the ACTUAL measured `node
// --test` CI result of the composed attempt (no request boolean / verdict).
// The w781 Local CI merge gate stays governed/default.
//
// Local-only: loopback IdP on 127.0.0.1, temp SQLite DB, temp git repos,
// synthetic files. No external network/provider/credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { normalizeMergeTrainCiConfig, createMergeTrainProviderRuntime } from '../src/mergeTrainProviderRuntime.js';
import { getIntegrationCandidate } from '../../../packages/shall-product/src/integrationQueue.js';
import { deliveryEvidenceAuthorizationBlockers } from '../src/mergeTrainDeliveryEvidence.js';

const CLIENT_ID = '1234567890-w808app.apps.googleusercontent.com';
const CLIENT_SECRET = 'w808-app-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43294/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-8081', email: 'w808-owner@example.invalid', email_verified: true, name: 'W808 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-8082', email: 'w808-second@example.invalid', email_verified: true, name: 'W808 Second' });

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE', 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE',
  'SHALL_V7_MERGE_TRAIN_CI_CONFIG',
];

const CLOCK_START = Date.parse('2026-12-25T10:00:00Z');
const COMMIT_DATE = '2026-12-25T09:50:00.000Z';
const SECRET_SENTINEL = 'W808_SYNTHETIC_SENTINEL_DO_NOT_ECHO';
const WRITER_ID = 'writer-w808-app';
const HOST_ARCH = process.arch === 'x64' ? 'x86_64' : process.arch;

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'W808 App Fixture',
  GIT_AUTHOR_EMAIL: 'w808-app@shall.invalid',
  GIT_COMMITTER_NAME: 'W808 App Fixture',
  GIT_COMMITTER_EMAIL: 'w808-app@shall.invalid',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_DATE: COMMIT_DATE,
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'w808-app', private: true, type: 'module' }),
  'README.md': '# W808 app fixture\n',
  'a.txt': 'alpha baseline w808\n',
  'b.txt': 'beta baseline w808\n',
  'a.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('baseline a.txt', () => { assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'alpha baseline w808\\n'); });",
    '',
  ].join('\n'),
  'b.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('baseline b.txt', () => { assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'beta baseline w808\\n'); });",
    '',
  ].join('\n'),
  'checks/secret-scan.mjs': [
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "for (const name of ['a.txt', 'b.txt']) {",
    "  const text = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');",
    "  assert.equal(text.includes('PRIVATE KEY'), false, `${name} must not contain a private key marker`);",
    "}",
    '',
  ].join('\n'),
  'checks/arch-smoke.mjs': [
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
    "assert.equal(pkg.type, 'module');",
    "assert.ok(readFileSync(new URL('../a.txt', import.meta.url), 'utf8').length > 0);",
    '',
  ].join('\n'),
  'neg-a.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('negative control a: injected wrong expectation must fail', () => { assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'NEGATIVE CONTROL EXPECTED FAILURE\\n'); });",
    '',
  ].join('\n'),
  'neg-b.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('negative control b: injected wrong expectation must fail', () => { assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'NEGATIVE CONTROL EXPECTED FAILURE\\n'); });",
    '',
  ].join('\n'),
};

const VARIANTS = [
  {
    id: 'A',
    files: {
      'a.txt': 'alpha from w808 candidate A\n',
      'a.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        "test('candidate A a.txt content', () => { assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'alpha from w808 candidate A\\n'); });",
        '',
      ].join('\n'),
    },
    testCommand: 'node --test a.test.mjs',
  },
  {
    id: 'B',
    files: {
      'b.txt': 'beta from w808 candidate B\n',
      'b.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        "test('candidate B b.txt content', () => { assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'beta from w808 candidate B\\n'); });",
        '',
      ].join('\n'),
    },
    testCommand: 'node --test b.test.mjs',
  },
];

// Trusted server-side CI suite config (the same shape the owner supplies via
// createApp option / SHALL_V7_MERGE_TRAIN_CI_CONFIG). Only argv arrays, node
// only, workspace-relative test/check files; real node --test on the composed
// worktree.
function ciConfig(overrides = {}) {
  return {
    schema: 'shall.v7.mergeTrainCi.config.v1',
    suiteId: 'w808-app-merge-train-suite',
    deviceId: 'w808-app-local-device',
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024,
    commands: [
      { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs', 'b.test.mjs'] },
      { id: 'secret-scan', category: 'security', argv: ['node', 'checks/secret-scan.mjs'] },
      { id: 'arch-smoke', category: 'architecture', argv: ['node', 'checks/arch-smoke.mjs'] },
      // Registered negative controls: they must actually FAIL (exit 1), so the
      // trusted config expects exit 1 (runner pass = exit equals expectation).
      { id: 'neg-a', category: 'test', argv: ['node', '--test', 'neg-a.test.mjs'], expectExitCode: 1 },
      { id: 'neg-b', category: 'test', argv: ['node', '--test', 'neg-b.test.mjs'], expectExitCode: 1 },
    ],
    ...overrides,
  };
}

function writeTree(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
}

function createRepos(variants = VARIANTS, baseFiles = BASE_FILES) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w808-app-')));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeTree(base, baseFiles);
  git(base, ['add', '-A']);
  git(base, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture baseline']);
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, target]);
  git(target, ['config', 'user.email', 'w808-app@shall.invalid']);
  git(target, ['config', 'user.name', 'W808 App Fixture']);
  git(target, ['config', 'commit.gpgsign', 'false']);
  const workspaces = {};
  for (const variant of variants) {
    const workspace = join(root, `workspace-${variant.id}`);
    execFileSync('git', ['clone', '-q', base, workspace]);
    writeTree(workspace, variant.files);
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
    title: `W808 app merge-train fixture ${variant.id}`,
    correlationId: `corr-w808-app-${variant.id}`,
    goal: { id: `goal-w808-app-${variant.id}`, revision: 'g1', statement: 'Fixture goal for the W808 default merge-train provider.' },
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
      verifiedAt: new Date().toISOString(), method: 'w808-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w808-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w808-test-verified-identity' } });
}

async function buildReadyRunViaApp(runtime, projectId, variant, clockMs) {
  const actor = { userId: runtime.bootstrap.owner.id };
  let latest = null;
  let promptCounter = 0;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    latest = { id: `pr_w808_${variant.id}_${promptCounter}`, payload };
    return { status: 201, body: { id: latest.id, status: 'queued' } };
  };
  const claimLatest = (resultForPhase) => {
    assert.ok(latest, 'a lifecycle prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(clockMs() + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.v7Lifecycle.admitPromptClaim(row, { ownerId: 'worker-w808' });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.v7Lifecycle.recordPromptOutcome(row, { ownerId: 'worker-w808' }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w808-provider', model: 'local-w808-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
  };
  let created = runtime.v7Lifecycle.createRun(planBody(projectId, variant), { actor });
  const runId = created.runId;
  await runtime.v7Lifecycle.authorizeRun(runId, { expectedRevision: created.revision, confirm: true, mode: 'execute' }, { actor, dispatchPrompt });
  claimLatest(() => ({ evidence: goodEvidence(variant) }));
  let view = runtime.v7Lifecycle.getRun(runId);
  await runtime.v7Lifecycle.advance(runId, { expectedRevision: view.revision }, { actor, dispatchPrompt });
  claimLatest(() => ({ verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence(variant) }));
  view = runtime.v7Lifecycle.getRun(runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));
  return runId;
}

function policyInput(ownerId, version = 1) {
  return {
    policyId: 'w808-app-policy', version,
    requiredTests: ['unit'], requiredSecurityChecks: ['secret-scan'],
    requiredArchitectureChecks: ['arch-smoke'], requiredArchitectures: [HOST_ARCH],
    freshness: { maxEvidenceAgeMs: 24 * 60 * 60 * 1000, maxFutureSkewMs: 60 * 60 * 1000 },
    // Explicit single-owner local policy: the owner's explicit composed-review
    // action is allowed to satisfy review + merge authorization. The w781
    // defaults (prohibitSelfApproval/prohibitSelfAuthorization true) stay the
    // production defaults; nothing here changes that.
    review: { minimumApprovals: 1, prohibitSelfApproval: false },
    ownership: { requiredOwnerId: ownerId, requiredBranch: 'main' },
    mergeAuthorization: { authorizedActors: [ownerId], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
    requiredRuntimeVersions: { node: process.version },
  };
}


function deliveryEvidenceRows(runIds) {
  const criteria = [];
  const negativeControls = [];
  for (const variant of Object.keys(runIds)) {
    const runId = runIds[variant];
    criteria.push({ runId, taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'unit' });
    for (const criterionId of ['crit-artifact-0', 'crit-artifact-1', 'crit-tests']) {
      negativeControls.push({ runId, taskId: 'task-impl', criterionId, commandId: variant === 'A' ? 'neg-a' : 'neg-b' });
    }
  }
  return { criteria, negativeControls };
}

function deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, runIds, extra = {}) {
  return {
    ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest,
    expectedReviewAuthorizationId: reviewId, ttlMs: 30 * 60 * 1000,
    ...deliveryEvidenceRows(runIds), ...extra,
  };
}

test('W813 governed (default) merge train: owner delivery-evidence mapping + prospective composed IMM-02 gate -> real CI -> merge + deliver; missing/stale inputs 409 before any ref move; replay idempotent', async () => {
  const idp = await startIdp();
  const repos = createRepos();
  const dir = mkdtempSync(join(tmpdir(), 'shall-w813-app-data-'));
  let runtime = null;
  let tick = 0;
  const clockMs = () => CLOCK_START + (tick += 1) * 1000;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      // Deliberately NO SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE: governed is the default.
    }, async () => {
      const appCiConfig = ciConfig();
      runtime = createApp({
        dbPath: join(dir, 'w813-app.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clockMs, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: appCiConfig,
      });
      const ownerId = runtime.bootstrap.owner.id;
      assert.equal(runtime.v7Lifecycle.evidenceGatePolicy, 'governed');
      assert.equal(runtime.v7Integration.localCIMergeGateMode, 'governed');
      assert.ok(runtime.v7MergeTrainProvider, 'default provider exists');

      const projectIds = {};
      for (const variant of VARIANTS) {
        const projectId = `p_w813_app_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W813 app project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w813_app_${variant.id}`, projectId, 'local', null, `w813-workspace-${variant.id}`, `file://invalid/w813-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of VARIANTS) runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, clockMs);

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: 'w813-link' });
      const ownerCookie = await signIn(runtime.app);
      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w813_nonowner', runtime.bootstrap.tenantId, 'w813-nonowner@example.invalid', 'W813 Non Owner', 'engineer', 'active');
      runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(runtime.bootstrap.orgId, 'u_w813_nonowner', 'engineer');
      runtime.accountMigration.ensureAccountForUser('u_w813_nonowner');
      const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w813_nonowner' });
      const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const reviewPath = '/api/v1/v7/local-ci/merge-train/review';
      const deliveryPath = '/api/v1/v7/local-ci/merge-train/delivery-evidence';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      const ownerStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(ownerStatus.status, 200, ownerStatus.raw);
      assert.equal(ownerStatus.body.evidenceGatePolicy, 'governed');
      assert.equal(ownerStatus.body.deliveryEvidence.requiredForGovernedDelivery, true);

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
      const snapshot1 = runtime.v7Integration.snapshot();
      const candidateIdA = snapshot1.bindings[runIds.A].candidateId;
      const candidateIdB = snapshot1.bindings[runIds.B].candidateId;
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const preRunStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      const queueDigest = preRunStatus.body.queueDigest;

      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(putPolicy.status, 200, putPolicy.raw);
      const reviewed = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie,
        body: { ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest, ttlMs: 30 * 60 * 1000 },
      });
      assert.equal(reviewed.status, 200, reviewed.raw);
      const reviewId = reviewed.body.authorizationId;

      // ---- no delivery evidence: governed preflight fails BEFORE any CI/ref move ----
      const missingEvidence = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(missingEvidence.status, 409, missingEvidence.raw);
      assert.equal(missingEvidence.body.code, 'merge_train/lifecycle_delivery_evidence_required');
      assert.ok(missingEvidence.body.details.missingProducers.includes('lifecycle_delivery_evidence_authorization'));
      assert.ok(missingEvidence.body.details.blockerCodes.includes('delivery_evidence_authorization_missing'));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');

      // ---- route auth + strict body ----
      const evidenceBody = deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, runIds);
      assert.equal((await request(runtime.app, 'POST', deliveryPath, { body: evidenceBody })).status, 401);
      assert.equal((await request(runtime.app, 'POST', deliveryPath, { cookie: nonOwnerCookie, body: evidenceBody })).status, 403);
      assert.equal((await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: evidenceBody, headers: { 'sec-fetch-site': 'cross-site' },
      })).status, 403);
      const oversized = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, padding: 'x'.repeat(17000) },
      });
      assert.equal(oversized.status, 413, oversized.raw);
      assert.equal(oversized.body.code, 'local_ci/body_too_large');
      const injected = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, allPassed: true, verdict: 'pass' },
      });
      assert.equal(injected.status, 400, injected.raw);
      assert.equal(injected.body.code, 'merge_train/invalid_body_field');
      assert.equal(injected.raw.includes('allPassed'), false, 'request field names are never echoed');
      const noConfirm = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, confirm: false },
      });
      assert.equal(noConfirm.status, 400, noConfirm.raw);
      assert.equal(noConfirm.body.code, 'merge_train/confirmation_required');
      const staleDigest = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, expectedQueueDigest: `sha256:${'0'.repeat(64)}` },
      });
      assert.equal(staleDigest.status, 409, staleDigest.raw);
      assert.equal(staleDigest.body.code, 'merge_train/queue_changed_review_required');
      const wrongToken = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, token: token + 1 },
      });
      assert.equal(wrongToken.status, 409, wrongToken.raw);
      assert.equal(wrongToken.body.details, undefined, 'the current writer lease token is never echoed');
      const unknownCommand = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, criteria: evidenceBody.criteria.map((row, i) => (i === 0 ? { ...row, commandId: 'not-a-config-command' } : row)) },
      });
      assert.equal(unknownCommand.status, 400, unknownCommand.raw);
      assert.equal(unknownCommand.body.code, 'merge_train/delivery_evidence_unknown_command');
      const unknownCriterion = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, criteria: evidenceBody.criteria.map((row, i) => (i === 0 ? { ...row, criterionId: 'not-a-declared-criterion' } : row)) },
      });
      assert.equal(unknownCriterion.status, 400, unknownCriterion.raw);
      assert.equal(unknownCriterion.body.code, 'merge_train/delivery_evidence_unknown_criterion');
      const missingNeg = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, negativeControls: evidenceBody.negativeControls.slice(0, -1) },
      });
      assert.equal(missingNeg.status, 400, missingNeg.raw);
      assert.equal(missingNeg.body.code, 'merge_train/delivery_evidence_missing_negative_control');
      const badReview = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie, body: { ...evidenceBody, expectedReviewAuthorizationId: 'mtrev_ffffffffffffffffff' },
      });
      assert.equal(badReview.status, 409, badReview.raw);
      assert.equal(badReview.body.code, 'merge_train/delivery_evidence_review_mismatch');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);

      // ---- valid owner delivery-evidence mapping bound to exact state/review ----
      const recorded = await request(runtime.app, 'POST', deliveryPath, { cookie: ownerCookie, body: evidenceBody });
      assert.equal(recorded.status, 200, recorded.raw);
      assert.equal(recorded.body.ok, true);
      assert.match(recorded.body.authorizationId, /^mtevd_[0-9a-f]+$/);
      assert.equal(recorded.body.deliveryEvidence.actorUserId, ownerId);
      assert.equal(recorded.body.deliveryEvidence.reviewAuthorizationId, reviewId);
      assert.equal(recorded.body.deliveryEvidence.queueDigest, queueDigest);
      assert.equal(recorded.body.deliveryEvidence.entries.length, 2);
      assert.equal(recorded.body.deliveryEvidence.criteria.length, 2);
      assert.equal(recorded.body.deliveryEvidence.negativeControls.length, 6);
      const auditDoc = runtime.v7Integration._loadDoc();
      assert.ok(auditDoc.mergeTrainDeliveryEvidenceAuthorizations.some((entry) => entry.authorizationId === recorded.body.authorizationId));
      assert.ok(auditDoc.audit.some((entry) => entry.type === 'merge_train_delivery_evidence_approved'));

      // Pure binding checks: queue/base/policy/candidate-set/TTL changes invalidate the authorization.
      const authRecord = recorded.body.deliveryEvidence;
      const baseBinding = {
        authorization: authRecord, repository: authRecord.repository, targetBranch: 'main',
        queueDigest, baseSha: targetBefore, policyDigest: authRecord.policyDigest,
        reviewAuthorizationId: reviewId, configDigest: authRecord.configDigest, suiteId: authRecord.suiteId,
        entries: authRecord.entries, nowMs: Date.parse(authRecord.approvedAt) + 1000, actorUserId: ownerId,
      };
      assert.deepEqual(deliveryEvidenceAuthorizationBlockers(baseBinding), []);
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, queueDigest: `sha256:${'1'.repeat(64)}` }).includes('delivery_evidence_queue_changed'));
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, baseSha: 'f'.repeat(40) }).includes('delivery_evidence_base_changed'));
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, policyDigest: `sha256:${'2'.repeat(64)}` }).includes('delivery_evidence_policy_changed'));
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, reviewAuthorizationId: 'mtrev_other' }).includes('delivery_evidence_review_changed'));
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, entries: authRecord.entries.slice(0, 1) }).includes('delivery_evidence_candidate_set_changed'));
      assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseBinding, nowMs: Date.parse(authRecord.expiresAt) + 1 }).includes('delivery_evidence_expired'));

      // ---- candidate/composed tree mismatch in the persisted authorization -> 409 before CI/ref ----
      const integrationKey = runtime.v7Integration.settingsKey;
      const rawIntegrationDoc = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(integrationKey).value_json;
      const tamperedDoc = JSON.parse(rawIntegrationDoc);
      const lastAuth = tamperedDoc.mergeTrainDeliveryEvidenceAuthorizations.at(-1);
      lastAuth.entries[0].treeHash = 'f'.repeat(40);
      runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tamperedDoc), integrationKey);
      const treeMismatch = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(treeMismatch.status, 409, treeMismatch.raw);
      assert.equal(treeMismatch.body.code, 'merge_train/lifecycle_delivery_evidence_required');
      assert.ok(treeMismatch.body.details.blockerCodes.includes('delivery_evidence_candidate_changed'), treeMismatch.raw);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(rawIntegrationDoc, integrationKey);

      // ---- policy change invalidates the evidence authorization (digest-bound) ----
      await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 2) });
      const stalePolicy = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(stalePolicy.status, 409, stalePolicy.raw);
      // The policy digest is bound into BOTH the composed review and the delivery evidence:
      // the run fails closed at the review preflight (no review for the new policy digest).
      assert.equal(stalePolicy.body.code, 'merge_train/composed_review_required');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      const restorePolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(restorePolicy.status, 200, restorePolicy.raw);

      // ---- tampered / mismatched delivery check cannot pass the governed gate ----
      const snapBefore = runtime.v7Integration.snapshot();
      const candidateA = snapBefore.queue.queues[Object.keys(snapBefore.queue.queues)[0]].candidates[candidateIdA];
      const fakeSha = candidateA.candidateSha;
      const tampered = runtime.v7Lifecycle.checkDeliveryEvidenceGate(runIds.A, {
        delivery: {
          integratedSha: fakeSha, verifiedRefSha: fakeSha, repository: realpathSync(repos.target), targetBranch: 'main',
          candidateId: candidateIdA, baseSha: targetBefore,
          checks: [{ name: `criterion:${runIds.A}:task-impl:crit-tests`, passed: false }],
        },
      });
      assert.equal(tampered.allowed, false);
      assert.equal(tampered.verdict, 'blocked');
      assert.ok(tampered.blockerCodes.length > 0);

      // ---- THE ACTUAL GOVERNED ROUTE (default governed IMM-02, no compat) ----
      const trained = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.equal(trained.body.idempotent, false);
      assert.deepEqual(trained.body.mergedCandidates.slice().sort(), [candidateIdA, candidateIdB].sort());
      assert.deepEqual(trained.body.isolatedCandidates, []);
      assert.equal(trained.body.delivered.length, 2, JSON.stringify(trained.body));
      assert.deepEqual(trained.body.deliveryPending, []);
      assert.equal(trained.body.train.status, 'completed');
      assert.equal(trained.body.train.ciRuns, 1);

      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.equal(tip, trained.body.train.tipShaAfter);
      assert.equal(trained.body.queueDigestAfter, trained.body.queueDigest);
      assert.equal(trained.body.queueBaseSha, tip);
      assert.notEqual(tip, targetBefore);
      assert.equal(readFileSync(join(repos.target, 'a.txt'), 'utf8'), VARIANTS[0].files['a.txt']);
      assert.equal(readFileSync(join(repos.target, 'b.txt'), 'utf8'), VARIANTS[1].files['b.txt']);
      assert.equal(git(repos.target, ['status', '--porcelain']), '');
      assert.equal(git(repos.target, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length, 1);

      const snapshot2 = runtime.v7Integration.snapshot();
      for (const [variant, runId, candidateId] of [['A', runIds.A, candidateIdA], ['B', runIds.B, candidateIdB]]) {
        const run = runtime.v7Lifecycle.getRun(runId);
        assert.equal(run.status, 'delivered', variant);
        assert.equal(run.delivery.status, 'delivered');
        assert.equal(run.evidenceGate.verdict, 'pass', JSON.stringify(run.evidenceGate));
        assert.equal(run.evidenceGate.optionsSource, 'argument');
        assert.ok(run.evidenceGate.reportDigest, 'governed gate report digest stored');
        const candidateInQueue = getIntegrationCandidate(snapshot2.queue, {
          repository: realpathSync(repos.target), targetBranch: 'main', candidateId,
        });
        assert.equal(run.delivery.integratedSha, candidateInQueue.integrated.integratedSha);
        assert.equal(snapshot2.bindings[runId].integratedSha, run.delivery.integratedSha);
        const criterionCheck = `criterion:${runId}:task-impl:crit-tests`;
        assert.ok(run.delivery.checks.some((check) => check.name === criterionCheck && check.passed === true), 'criterion check is on the delivery');
        assert.ok(candidateInQueue.integrated.checks.some((check) => check.name === criterionCheck && check.passed === true), 'queue candidate integrated checks carry the measured criterion check');
        assert.ok(candidateInQueue.integrated.checks.some((check) => check.name === 'merge-train:ci' && check.passed === true));
      }
      const persistedDoc = runtime.v7Integration._loadDoc();
      assert.equal(persistedDoc.mergeTrainDeliverySeals.length, 2);
      for (const seal of persistedDoc.mergeTrainDeliverySeals) {
        assert.equal(seal.schema, 'shall.v7Lifecycle.mergeTrain.deliverySeal.v1');
        assert.ok(typeof seal.trainId === 'string' && seal.trainId.length > 0, 'seal is bound to the actual trainId');
        assert.ok(seal.options.bindingFacts.dependencies['git:tree'] === seal.appliedTreeHash);
      }

      // ---- replay: true no-op (no CI, no ref movement, same delivery) ----
      const replay = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(replay.status, 200, replay.raw);
      assert.equal(replay.body.idempotent, true);
      assert.deepEqual(replay.body.mergedCandidates, []);
      assert.deepEqual(replay.body.delivered, []);
      assert.equal(replay.body.train.ciRuns, 0);
      assert.equal(replay.body.queueDigestAfter, trained.body.queueDigestAfter);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);

      const finalStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(finalStatus.status, 200, finalStatus.raw);
      assert.equal(finalStatus.body.evidenceGatePolicy, 'governed');
      assert.equal(finalStatus.body.deliveryEvidence.latest.authorizationId, recorded.body.authorizationId);
      assert.equal(finalStatus.body.lastRun.idempotent, true);
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('W813 governed merge train: a real composed node --test failure (failed criterion check) isolates the failing candidate under governed IMM-02, never moves the ref for it, and only the passing candidate merges + delivers', async () => {
  const failingVariantB = {
    id: 'B',
    files: {
      'b.txt': 'beta from w813 candidate B\n',
      'b.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        "test('candidate B test is intentionally wrong', () => { assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'THIS EXPECTATION IS WRONG\\n'); });",
        '',
      ].join('\n'),
    },
    testCommand: 'node --test b.test.mjs',
  };
  const variants = [VARIANTS[0], failingVariantB];
  const idp = await startIdp();
  const repos = createRepos(variants);
  const dir = mkdtempSync(join(tmpdir(), 'shall-w813-app-fail-'));
  let runtime = null;
  let tick = 0;
  const clockMs = () => CLOCK_START + (tick += 1) * 1000;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      runtime = createApp({
        dbPath: join(dir, 'w813-app-fail.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clockMs, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: ciConfig(),
      });
      const ownerId = runtime.bootstrap.owner.id;
      assert.equal(runtime.v7Lifecycle.evidenceGatePolicy, 'governed');
      const projectIds = {};
      for (const variant of variants) {
        const projectId = `p_w813_fail_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W813 fail project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w813_fail_${variant.id}`, projectId, 'local', null, `w813-fail-workspace-${variant.id}`, `file://invalid/w813-fail-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of variants) runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, clockMs);

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: 'w813-fail-link' });
      const ownerCookie = await signIn(runtime.app);
      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const reviewPath = '/api/v1/v7/local-ci/merge-train/review';
      const deliveryPath = '/api/v1/v7/local-ci/merge-train/delivery-evidence';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      const tokenA = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/enqueue`, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID },
      });
      assert.equal(tokenA.status, 200, tokenA.raw);
      const release = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/lease`, {
        cookie: ownerCookie, body: { action: 'release', writerId: WRITER_ID, token: tokenA.body.ownershipToken },
      });
      assert.equal(release.status, 200, release.raw);
      const tokenB = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.B}/integration/enqueue`, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID },
      });
      assert.equal(tokenB.status, 200, tokenB.raw);
      const token = tokenB.body.ownershipToken;
      const snapshot = runtime.v7Integration.snapshot();
      const candidateIdA = snapshot.bindings[runIds.A].candidateId;
      const candidateIdB = snapshot.bindings[runIds.B].candidateId;
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };

      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(putPolicy.status, 200, putPolicy.raw);
      const status0 = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      const reviewed = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie,
        body: { ...validTrainBody, confirm: true, expectedQueueDigest: status0.body.queueDigest, ttlMs: 30 * 60 * 1000 },
      });
      assert.equal(reviewed.status, 200, reviewed.raw);
      const evidence = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie,
        body: deliveryEvidenceBody(validTrainBody, status0.body.queueDigest, reviewed.body.authorizationId, runIds),
      });
      assert.equal(evidence.status, 200, evidence.raw);

      const trained = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.deepEqual(trained.body.mergedCandidates, [candidateIdA], 'only the passing candidate merges');
      assert.deepEqual(trained.body.isolatedCandidates, [candidateIdB], 'the failing criterion check isolates its candidate');
      assert.equal(trained.body.delivered.length, 1);
      assert.equal(trained.body.delivered[0].candidateId, candidateIdA);
      assert.ok(trained.body.train.ciRuns >= 2, 'actual CI ran on the failed train then on the passing candidate');
      const badOutcome = trained.body.candidates.find((c) => c.candidateId === candidateIdB);
      assert.equal(badOutcome.disposition, 'isolated');
      assert.equal(badOutcome.isolationReason, 'ci_failed');
      assert.equal(badOutcome.stage, 'ci');
      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.notEqual(tip, targetBefore);
      assert.equal(readFileSync(join(repos.target, 'a.txt'), 'utf8'), variants[0].files['a.txt']);
      assert.equal(readFileSync(join(repos.target, 'b.txt'), 'utf8'), BASE_FILES['b.txt'], 'the failing candidate content never landed');
      const snapshotAfter = runtime.v7Integration.snapshot();
      assert.equal(snapshotAfter.queue.queues[Object.keys(snapshotAfter.queue.queues)[0]].candidates[candidateIdB].status, 'conflict');
      const runA = runtime.v7Lifecycle.getRun(runIds.A);
      const runB = runtime.v7Lifecycle.getRun(runIds.B);
      assert.equal(runA.status, 'delivered');
      assert.equal(runA.evidenceGate.verdict, 'pass');
      assert.notEqual(runB.status, 'delivered');
      assert.equal(runB.delivery, null);
      assert.equal(runB.status, 'ready_for_integration');
      assert.ok(git(repos.target, ['merge-base', '--is-ancestor', runA.delivery.integratedSha, tip]) === '');
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('W813 governed merge train: a negative control that unexpectedly PASSES (exit 0 while the registered trusted command expects a failing exit) fails the real CI, never moves the ref and never delivers', async () => {
  const passingNegativeBase = {
    ...BASE_FILES,
    'neg-b.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('negative control b is defective: it passes', () => { assert.equal(1, 1); });",
      '',
    ].join('\n'),
  };
  const idp = await startIdp();
  const repos = createRepos(VARIANTS, passingNegativeBase);
  const dir = mkdtempSync(join(tmpdir(), 'shall-w813-app-neg-'));
  let runtime = null;
  let tick = 0;
  const clockMs = () => CLOCK_START + (tick += 1) * 1000;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      runtime = createApp({
        dbPath: join(dir, 'w813-app-neg.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clockMs, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: ciConfig(),
      });
      const ownerId = runtime.bootstrap.owner.id;
      const projectIds = {};
      for (const variant of VARIANTS) {
        const projectId = `p_w813_neg_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W813 neg project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w813_neg_${variant.id}`, projectId, 'local', null, `w813-neg-workspace-${variant.id}`, `file://invalid/w813-neg-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of VARIANTS) runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, clockMs);
      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: 'w813-neg-link' });
      const ownerCookie = await signIn(runtime.app);
      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const reviewPath = '/api/v1/v7/local-ci/merge-train/review';
      const deliveryPath = '/api/v1/v7/local-ci/merge-train/delivery-evidence';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      const tokenA = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/enqueue`, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID },
      });
      assert.equal(tokenA.status, 200, tokenA.raw);
      await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.A}/integration/lease`, {
        cookie: ownerCookie, body: { action: 'release', writerId: WRITER_ID, token: tokenA.body.ownershipToken },
      });
      const tokenB = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds.B}/integration/enqueue`, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID },
      });
      assert.equal(tokenB.status, 200, tokenB.raw);
      const token = tokenB.body.ownershipToken;
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      const status0 = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      const reviewed = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie,
        body: { ...validTrainBody, confirm: true, expectedQueueDigest: status0.body.queueDigest, ttlMs: 30 * 60 * 1000 },
      });
      assert.equal(reviewed.status, 200, reviewed.raw);
      const evidence = await request(runtime.app, 'POST', deliveryPath, {
        cookie: ownerCookie,
        body: deliveryEvidenceBody(validTrainBody, status0.body.queueDigest, reviewed.body.authorizationId, runIds),
      });
      assert.equal(evidence.status, 200, evidence.raw);

      const trained = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.deepEqual(trained.body.mergedCandidates, [], 'no candidate may merge when a mandatory negative control did not actually fail');
      assert.deepEqual(trained.body.delivered, []);
      assert.equal(trained.body.deliveryPending.length, 0);
      assert.ok(trained.body.train.ciRuns >= 1);
      assert.ok(trained.body.isolatedCandidates.length >= 1);
      const ciFailed = trained.body.candidates.find((c) => c.stage === 'ci');
      assert.ok(ciFailed, 'a candidate is isolated at the real CI stage');
      assert.equal(ciFailed.isolationReason, 'ci_failed');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      for (const runId of [runIds.A, runIds.B]) {
        const run = runtime.v7Lifecycle.getRun(runId);
        assert.equal(run.status, 'ready_for_integration');
        assert.equal(run.delivery, null);
      }
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// W821 (W820 audit F1/F3) — crash reconciliation from a gate-time pending
// snapshot. Local-only, real temp git + real node --test CI + loopback IdP.
// ---------------------------------------------------------------------------

function w821LazyProvider(real, extra = {}) {
  return {
    admission: (args) => real.admission(args),
    ciRunner: (ctx) => real.ciRunner(ctx),
    gateInputFor: (ctx) => real.gateInputFor(ctx),
    policy: (args) => real.policy(args),
    preflight: (args) => real.preflight(args),
    describe: () => real.describe(),
    deliveryEvidenceConfig: () => real.deliveryEvidenceConfig(),
    ...extra,
  };
}

async function withW821CrashApp(decorate, fn) {
  const idp = await startIdp();
  const variants = [VARIANTS[0]];
  const repos = createRepos(variants);
  const dir = mkdtempSync(join(tmpdir(), 'shall-w821-crash-'));
  let runtime = null;
  let now = CLOCK_START;
  const clock = { read: () => { now += 1000; return now; }, advance: (ms) => { now += ms; } };
  const state = { runtime: null };
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const cfg = ciConfig();
      const real = createMergeTrainProviderRuntime({
        getIntegrationDoc: () => state.runtime.v7Integration._loadDoc(),
        lifecycle: { getRun: (...args) => state.runtime.v7Lifecycle.getRun(...args) },
        evidenceStore: { getPolicy: () => state.runtime.v7LocalCIEvidenceStore.getPolicy() },
        ciConfig: cfg, now: () => clock.read(),
      });
      const extra = decorate ? decorate(real, { clock, repos, dir, state }) : {};
      runtime = createApp({
        dbPath: join(dir, 'w821-crash.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: () => clock.read(), v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: cfg, v7MergeTrainProvider: w821LazyProvider(real, extra),
      });
      state.runtime = runtime;
      await fn({ runtime, repos, dir, clock, cfg });
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function prepareW821SingleRun({ runtime, repos, clock }) {
  const ownerId = runtime.bootstrap.owner.id;
  const projectId = 'p_w821_crash';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W821 crash project', 'greenfield', 'active');
  runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
    .run('r_w821_crash', projectId, 'local', null, 'w821-crash-repo', 'file://invalid/w821-crash', 'main', repos.workspaces.A);
  const runId = await buildReadyRunViaApp(runtime, projectId, VARIANTS[0], () => clock.read());
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: 'w821-crash-link' });
  const ownerCookie = await signIn(runtime.app);
  const enq = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, {
    cookie: ownerCookie,
    // Keep the writer lease live across the synthetic post-gate TTL advance.
    body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, leaseMs: 24 * 60 * 60 * 1000 },
  });
  assert.equal(enq.status, 200, enq.raw);
  const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token: enq.body.ownershipToken };
  const putPolicy = await request(runtime.app, 'PUT', '/api/v1/v7/local-ci/policy', { cookie: ownerCookie, body: policyInput(ownerId, 1) });
  assert.equal(putPolicy.status, 200, putPolicy.raw);
  const statusRes = await request(runtime.app, 'GET', '/api/v1/v7/local-ci/merge-train/status', { cookie: ownerCookie });
  assert.equal(statusRes.status, 200, statusRes.raw);
  const queueDigest = statusRes.body.queueDigest;
  const reviewed = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/review', {
    cookie: ownerCookie,
    body: { ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest, ttlMs: 2 * 60 * 60 * 1000 },
  });
  assert.equal(reviewed.status, 200, reviewed.raw);
  const reviewId = reviewed.body.authorizationId;
  const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
    cookie: ownerCookie,
    body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, { A: runId }, { ttlMs: 10 * 60 * 1000 }),
  });
  assert.equal(evidence.status, 200, evidence.raw);
  const candidateId = runtime.v7Integration.snapshot().bindings[runId].candidateId;
  return { ownerId, ownerCookie, runId, candidateId, validTrainBody, queueDigest, reviewId, authorization: evidence.body.deliveryEvidence };
}

test('W821 F1/F3 crash reconciliation from a gate-time pending snapshot: the lost post-train seal state is rebuilt after the real ref moved; a tampered pending tree is refused; the exact snapshot delivers with zero extra CI', async () => {
  let capturedPendingDoc = null;
  let captureArmed = true;
  await withW821CrashApp((_real, { state }) => ({
    beforeRefUpdate: () => {
      if (!captureArmed) return;
      captureArmed = false;
      capturedPendingDoc = JSON.parse(JSON.stringify(state.runtime.v7Integration._loadDoc()));
    },
  }), async ({ runtime, repos, clock }) => {
    assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
    const prep = await prepareW821SingleRun({ runtime, repos, clock });
    const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
    const preTrainDoc = JSON.parse(JSON.stringify(runtime.v7Integration._loadDoc()));
    assert.equal(preTrainDoc.mergeTrainDeliveryPendingSeals, undefined);

    const originalDeliver = runtime.v7Lifecycle.recordIntegrationDelivered;
    let crashOnce = true;
    runtime.v7Lifecycle.recordIntegrationDelivered = (...args) => {
      if (crashOnce) {
        crashOnce = false;
        const error = new Error('w821 simulated crash after ref move before the post-train pending->seal write');
        error.code = 'w821/simulated_crash';
        throw error;
      }
      return originalDeliver(...args);
    };
    const crashed = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(crashed.status, 200, crashed.raw);
    assert.deepEqual(crashed.body.mergedCandidates, [prep.candidateId]);
    assert.equal(crashed.body.delivered.length, 0);
    const tipAfterMerge = git(repos.target, ['rev-parse', 'refs/heads/main']);
    assert.notEqual(tipAfterMerge, targetBefore);
    assert.equal(runtime.v7Lifecycle.getRun(prep.runId).status, 'ready_for_integration');
    assert.ok(capturedPendingDoc, 'beforeRefUpdate captured the gate-time pending snapshot doc');
    const capturedPending = capturedPendingDoc.mergeTrainDeliveryPendingSeals;
    assert.equal(capturedPending.length, 1);
    assert.equal(capturedPending[0].schema, 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1');
    assert.equal(capturedPending[0].appliedCommitSha, tipAfterMerge);
    assert.equal(capturedPending[0].appliedTreeHash, git(repos.target, ['rev-parse', `${tipAfterMerge}^{tree}`]));
    assert.equal(capturedPending[0].parentSha, git(repos.target, ['rev-parse', `${tipAfterMerge}^`]));
    assert.equal(typeof capturedPending[0].options.declaredChangedFiles?.[0], 'string');
    assert.ok(capturedPending[0].checks.some((check) => check.name === `criterion:${prep.runId}:task-impl:crit-tests` && check.passed === true));

    // Simulate the crash AFTER the ref move but BEFORE the post-train seal was
    // written: restore the pre-train queue/bindings, keep the gate-time pending
    // snapshot, and leave the real target ref at the moved composed commit.
    const crashDoc = JSON.parse(JSON.stringify(preTrainDoc));
    crashDoc.mergeTrainDeliveryPendingSeals = JSON.parse(JSON.stringify(capturedPending));
    const writeDoc = (doc) => runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(doc), runtime.v7Integration.settingsKey);
    writeDoc(crashDoc);

    // Expire the authorization TTL: reconciliation must still work from the
    // gate-time snapshot (validity was captured while it was live).
    clock.advance(60 * 60 * 1000);
    assert.ok(clock.read() > Date.parse(prep.authorization.expiresAt));

    // Tampered pending tree: refused by the real git tree check.
    const tamperedDoc = JSON.parse(JSON.stringify(crashDoc));
    tamperedDoc.mergeTrainDeliveryPendingSeals[0].appliedTreeHash = 'f'.repeat(40);
    writeDoc(tamperedDoc);
    const tampered = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(tampered.status, 409, tampered.raw);
    assert.ok(
      ['merge_train/composed_review_required', 'merge_train/lifecycle_delivery_evidence_required'].includes(tampered.body.code),
      `tampered pending must fail closed before delivery: ${tampered.raw}`,
    );
    assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);
    assert.equal(runtime.v7Lifecycle.getRun(prep.runId).status, 'ready_for_integration');
    assert.equal(runtime.v7Lifecycle.getRun(prep.runId).delivery, null);
    assert.equal((runtime.v7Integration._loadDoc().mergeTrainDeliverySeals ?? []).length, 0,
      'a tampered pending snapshot never becomes a seal');

    // Exact snapshot: reconciliation rebuilds the lost queue state + seal from
    // the persisted gate-time snapshot without running CI again.
    writeDoc(crashDoc);
    const reconciled = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(reconciled.status, 200, reconciled.raw);
    assert.deepEqual(reconciled.body.mergedCandidates, []);
    assert.equal(reconciled.body.train.ciRuns, 0, 'reconciliation runs no extra CI');
    assert.deepEqual(reconciled.body.delivered.map((d) => d.runId), [prep.runId]);
    assert.deepEqual(reconciled.body.deliveryPending, [], JSON.stringify(reconciled.body.deliveryPending));
    const run = runtime.v7Lifecycle.getRun(prep.runId);
    assert.equal(run.status, 'delivered');
    assert.equal(run.delivery.integratedSha, tipAfterMerge);
    assert.equal(run.evidenceGate.verdict, 'pass', JSON.stringify(run.evidenceGate));
    const finalDoc = runtime.v7Integration._loadDoc();
    assert.equal((finalDoc.mergeTrainDeliveryPendingSeals ?? []).length, 0, 'the pending snapshot is consumed exactly once');
    assert.equal(finalDoc.mergeTrainDeliverySeals.length, 1);
    const seal = finalDoc.mergeTrainDeliverySeals[0];
    assert.equal(seal.appliedCommitSha, tipAfterMerge);
    assert.equal(seal.appliedTreeHash, git(repos.target, ['rev-parse', `${tipAfterMerge}^{tree}`]));
    assert.equal(seal.parentSha, git(repos.target, ['rev-parse', `${tipAfterMerge}^`]));
    const queueKey = Object.keys(finalDoc.queue.queues).find((key) => key.includes('target'));
    const rebuiltCandidate = finalDoc.queue.queues[queueKey].candidates[prep.candidateId];
    assert.equal(rebuiltCandidate.status, 'integrated');
    assert.equal(rebuiltCandidate.integrated.integratedSha, tipAfterMerge);
    assert.ok(rebuiltCandidate.integrated.checks.some((check) => check.name === `criterion:${prep.runId}:task-impl:crit-tests` && check.passed === true));
    assert.equal(finalDoc.queue.queues[queueKey].baseSha, tipAfterMerge);
    assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);

    const replay = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(replay.status, 200, replay.raw);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.train.ciRuns, 0);
    assert.deepEqual(replay.body.delivered, []);
  });
});

test('W821 F1 ref check: a gate-time pending snapshot never delivers when the target ref does not contain the applied composed commit (crash before the ref move)', async () => {
  let capturedDoc = null;
  let armed = true;
  await withW821CrashApp((_real, { state }) => ({
    beforeRefUpdate: () => {
      if (!armed) return;
      armed = false;
      capturedDoc = JSON.parse(JSON.stringify(state.runtime.v7Integration._loadDoc()));
      const error = new Error('w821 simulated crash before the ref move');
      error.code = 'w821/simulated_pre_ref_crash';
      throw error;
    },
  }), async ({ runtime, repos, clock }) => {
    const prep = await prepareW821SingleRun({ runtime, repos, clock });
    const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
    const out = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(out.status, 200, out.raw);
    assert.deepEqual(out.body.mergedCandidates, []);
    assert.deepEqual(out.body.delivered, []);
    assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore, 'the hook aborted before the ref move');
    const runAfter = runtime.v7Lifecycle.getRun(prep.runId);
    assert.notEqual(runAfter.status, 'delivered');
    assert.equal(runAfter.delivery, null);
    assert.equal((runtime.v7Integration._loadDoc().mergeTrainDeliverySeals ?? []).length, 0);
    assert.ok(capturedDoc, 'the pending snapshot existed before the aborted ref move');
    assert.equal(capturedDoc.mergeTrainDeliveryPendingSeals.length, 1);
    assert.notEqual(capturedDoc.mergeTrainDeliveryPendingSeals[0].appliedCommitSha, targetBefore);

    // Put the pending snapshot back with the pre-train queue, ref still at the
    // base (no applied commit in the target history) and TTL expired.
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(capturedDoc), runtime.v7Integration.settingsKey);
    clock.advance(60 * 60 * 1000);
    const replay = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: prep.ownerCookie, body: prep.validTrainBody });
    assert.equal(replay.status, 409, replay.raw);
    assert.equal(replay.body.code, 'merge_train/lifecycle_delivery_evidence_required');
    assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore, 'the real ref does not contain appliedCommitSha');
    assert.equal(runtime.v7Lifecycle.getRun(prep.runId).status, 'ready_for_integration');
    assert.equal(runtime.v7Lifecycle.getRun(prep.runId).delivery, null);
    const doc = runtime.v7Integration._loadDoc();
    assert.equal((doc.mergeTrainDeliverySeals ?? []).length, 0, 'no seal is created from a pending snapshot whose ref never moved');
    assert.equal((doc.mergeTrainDeliveryPendingSeals ?? []).length, 1, 'the unusable snapshot is not consumed/delivered');
  });
});
