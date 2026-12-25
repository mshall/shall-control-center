// W808 — REAL default merge-train provider end-to-end through createApp.
//
// No trusted provider is injected: createApp builds the default provider from
// the owner's trusted server-side CI suite config. Real temp git repo, real
// lifecycle runs, real queue, real `node --test` CI on the composed disposable
// worktree, real w781 Local CI gate evidence (createLocalCIEvidence from the
// measured run), real composed-candidate owner review route, real merged ref +
// lifecycle delivery.
//
// The orthogonal IMM-02 lifecycle delivery evidence gate is set to `compat`
// exactly like the W805 app test (governed precheck for composed commits is
// still unavailable and fails closed separately — see w808 doc). The w781
// Local CI merge gate stays governed/default.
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
import { normalizeMergeTrainCiConfig } from '../src/mergeTrainProviderRuntime.js';
import { getIntegrationCandidate } from '../../../packages/shall-product/src/integrationQueue.js';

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

function createRepos(variants = VARIANTS) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w808-app-')));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeTree(base, BASE_FILES);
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

test('W808 app default provider: owner review → real node --test CI on composed worktree → w781 gate evidence → merged + delivered; fails closed without policy/review, refuses non-owner/body injection, replay is idempotent', async () => {
  const idp = await startIdp();
  const repos = createRepos();
  const dir = mkdtempSync(join(tmpdir(), 'shall-w808-app-data-'));
  let runtime = null;
  let tick = 0;
  const clockMs = () => CLOCK_START + (tick += 1) * 1000;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      // Orthogonal IMM-02 lifecycle delivery evidence gate (still fail-closed
      // under governed); the w781 Local CI merge gate stays governed/default.
      SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE: 'compat',
    }, async () => {
      const appCiConfig = ciConfig();
      const expectedConfigDigest = normalizeMergeTrainCiConfig(appCiConfig).configDigest;
      // NO v7MergeTrainProvider option: the real default provider is built
      // from the trusted server-side CI config.
      runtime = createApp({
        dbPath: join(dir, 'w808-app.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clockMs, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: appCiConfig,
      });
      const ownerId = runtime.bootstrap.owner.id;
      assert.equal(runtime.v7Integration.localCIMergeGateMode, 'governed');
      assert.ok(runtime.v7MergeTrainProvider, 'default provider exists when trusted CI config is present');
      assert.equal(runtime.v7MergeTrainCiConfigError, null);

      // ---- status without auth -------------------------------------------------
      assert.equal((await request(runtime.app, 'GET', '/api/v1/v7/local-ci/merge-train/status')).status, 401);

      // Two project/repository rows → two lifecycle-allowed workspaces.
      const projectIds = {};
      for (const variant of VARIANTS) {
        const projectId = `p_w808_app_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W808 app project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w808_app_${variant.id}`, projectId, 'local', null, `w808-workspace-${variant.id}`, `file://invalid/w808-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of VARIANTS) runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, clockMs);

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId });
      const ownerCookie = await signIn(runtime.app);

      // Signed-in non-owner (separate account); never the owner.
      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w808_nonowner', runtime.bootstrap.tenantId, 'w808-nonowner@example.invalid', 'W808 Non Owner', 'engineer', 'active');
      runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(runtime.bootstrap.orgId, 'u_w808_nonowner', 'engineer');
      runtime.accountMigration.ensureAccountForUser('u_w808_nonowner');
      const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w808_nonowner' });
      const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const reviewPath = '/api/v1/v7/local-ci/merge-train/review';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      // ---- owner status: default provider configured from trusted CI config ----
      const ownerStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(ownerStatus.status, 200, ownerStatus.raw);
      assert.equal(ownerStatus.body.configured, true);
      assert.deepEqual(ownerStatus.body.missingProducers, []);
      assert.equal(ownerStatus.body.localCIMergeGateMode, 'governed');
      assert.equal(ownerStatus.body.mergeTrainGate, 'w781-governed-always');
      assert.equal(ownerStatus.body.evidenceGatePolicy, 'compat');
      assert.equal(ownerStatus.body.providerInfo.kind, 'local-ci-composed-runner');
      assert.equal(ownerStatus.body.providerInfo.suiteId, 'w808-app-merge-train-suite');
      assert.equal(ownerStatus.body.providerInfo.configDigest, expectedConfigDigest);
      assert.equal(ownerStatus.body.providerInfo.composedReviewRequired, true);
      assert.equal(ownerStatus.body.composedReview.latest, null);

      // ---- auth: non-owner 403 on status/review/run; anon 401 on review/run ----
      assert.equal((await request(runtime.app, 'GET', statusPath, { cookie: nonOwnerCookie })).status, 403);
      assert.equal((await request(runtime.app, 'POST', reviewPath, { cookie: nonOwnerCookie, body: {} })).status, 403);
      assert.equal((await request(runtime.app, 'POST', runPath, { cookie: nonOwnerCookie, body: {} })).status, 403);
      assert.equal((await request(runtime.app, 'POST', reviewPath, { body: {} })).status, 401);
      assert.equal((await request(runtime.app, 'POST', runPath, { body: {} })).status, 401);
      const csrfReview = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie, body: {}, headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(csrfReview.status, 403, 'cross-site request is refused by the existing central CSRF fence');

      // ---- enqueue both lifecycle runs; last lease is current ----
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
      const preRunStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      const queueDigest = preRunStatus.body.queueDigest;
      assert.match(queueDigest, /^sha256:[0-9a-f]{64}$/);

      // ---- no owner policy: governed fail closed BEFORE any review/CI work ----
      const noPolicy = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(noPolicy.status, 409, noPolicy.raw);
      assert.equal(noPolicy.body.code, 'merge_train/policy_missing');
      assert.deepEqual(noPolicy.body.details.missingProducers, ['owner_policy']);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      const noPolicyReview = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie, body: { ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest },
      });
      assert.equal(noPolicyReview.status, 409, noPolicyReview.raw);
      assert.equal(noPolicyReview.body.code, 'merge_train/policy_missing');

      // ---- owner PUT policy through the existing w787 route ----
      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(putPolicy.status, 200, JSON.stringify(putPolicy.body));
      assert.equal(putPolicy.body.configured, true);

      // ---- missing composed-candidate review: fail closed, 409, no ref movement ----
      const missingReview = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(missingReview.status, 409, missingReview.raw);
      assert.equal(missingReview.body.code, 'merge_train/composed_review_required');
      assert.ok(missingReview.body.details.missingProducers.includes('composed_candidate_owner_review'));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');

      // ---- strict review body: never a caller-supplied reviewer / command / policy ----
      const reviewInjection = {
        ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest,
        reviewerId: SECRET_SENTINEL, command: `sh -c ${SECRET_SENTINEL}`, policy: { [SECRET_SENTINEL]: true },
      };
      const rejectedReview = await request(runtime.app, 'POST', reviewPath, { cookie: ownerCookie, body: reviewInjection });
      assert.equal(rejectedReview.status, 400, rejectedReview.raw);
      assert.equal(rejectedReview.body.code, 'merge_train/invalid_body_field');
      assert.equal(rejectedReview.raw.includes(SECRET_SENTINEL), false, 'request values are never echoed');
      const noConfirm = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie, body: { ...validTrainBody, expectedQueueDigest: queueDigest },
      });
      assert.equal(noConfirm.status, 400, noConfirm.raw);
      assert.equal(noConfirm.body.code, 'merge_train/confirmation_required');
      const staleDigest = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie, body: { ...validTrainBody, confirm: true, expectedQueueDigest: `sha256:${'0'.repeat(64)}` },
      });
      assert.equal(staleDigest.status, 409, staleDigest.raw);
      assert.equal(staleDigest.body.code, 'merge_train/queue_changed_review_required');
      const wrongTokenReview = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie, body: { ...validTrainBody, token: token + 1, confirm: true, expectedQueueDigest: queueDigest },
      });
      assert.equal(wrongTokenReview.status, 409, wrongTokenReview.raw);
      assert.equal(wrongTokenReview.body.code, 'integration_queue_merge_train/writer_unauthorized');
      assert.equal(wrongTokenReview.body.details, undefined, 'the current lease token is never echoed');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);

      // ---- valid owner composed-candidate review for the EXACT queue state ----
      const reviewed = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie,
        body: { ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest, ttlMs: 30 * 60 * 1000 },
      });
      assert.equal(reviewed.status, 200, reviewed.raw);
      assert.equal(reviewed.body.ok, true);
      assert.match(reviewed.body.authorizationId, /^mtrev_[0-9a-f]+$/);
      assert.equal(reviewed.body.review.actorUserId, ownerId, 'reviewer identity is the verified owner session');
      assert.equal(reviewed.body.review.schema, 'shall.v7Lifecycle.mergeTrain.composedReview.v1');
      assert.equal(reviewed.body.review.baseSha, targetBefore);
      assert.equal(reviewed.body.review.queueDigest, queueDigest);
      assert.deepEqual([...reviewed.body.review.candidateIds].sort(), [candidateIdA, candidateIdB].sort());
      assert.equal(reviewed.body.review.entries.length, 2);
      const queue1 = snapshot1.queue.queues[Object.keys(snapshot1.queue.queues)[0]];
      for (const candidateId of [candidateIdA, candidateIdB]) {
        const reviewEntry = reviewed.body.review.entries.find((entry) => entry.candidateId === candidateId);
        assert.ok(reviewEntry, `review entry exists for ${candidateId}`);
        assert.equal(reviewEntry.candidateSha, queue1.candidates[candidateId].candidateSha);
        assert.equal(reviewEntry.treeHash, git(repos.target, ['rev-parse', `${reviewEntry.candidateSha}^{tree}`]));
      }
      const auditDoc = runtime.v7Integration._loadDoc();
      assert.ok(auditDoc.mergeTrainReviewAuthorizations.some((entry) => entry.authorizationId === reviewed.body.authorizationId));
      assert.ok(auditDoc.audit.some((entry) => entry.type === 'merge_train_composed_review_approved' && entry.authorizationId === reviewed.body.authorizationId));

      // ---- policy change invalidates the review (digest-bound); restoring policy revalidates ----
      const putPolicyV2 = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 2) });
      assert.equal(putPolicyV2.status, 200, JSON.stringify(putPolicyV2.body));
      const stalePolicyRun = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(stalePolicyRun.status, 409, stalePolicyRun.raw);
      assert.equal(stalePolicyRun.body.code, 'merge_train/composed_review_required');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      const putPolicyV1 = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(putPolicyV1.status, 200, JSON.stringify(putPolicyV1.body));

      // ---- THE ACTUAL ROUTE: owner-only merge train with the REAL default provider ----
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

      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.equal(tip, trained.body.train.tipShaAfter);
      assert.equal(trained.body.queueDigestAfter, trained.body.queueDigest);
      assert.equal(trained.body.queueBaseSha, tip);
      assert.notEqual(tip, targetBefore);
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
        const candidateOutcome = trained.body.candidates.find((c) => c.candidateId === candidateId);
        assert.ok(candidateOutcome.gateBindingDigest.startsWith('sha256:'));
        assert.equal(snapshot2.bindings[runId].mergeTrain.gateBindingDigest, candidateOutcome.gateBindingDigest);
        assert.equal(git(repos.target, ['merge-base', '--is-ancestor', run.delivery.integratedSha, tip]), '');
      }

      // ---- replay: true no-op through the route (no CI, no ref movement) ----
      const replay = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(replay.status, 200, replay.raw);
      assert.equal(replay.body.idempotent, true);
      assert.deepEqual(replay.body.mergedCandidates, []);
      assert.deepEqual(replay.body.delivered, []);
      assert.equal(replay.body.train.ciRuns, 0, 'replay runs zero CI');
      assert.equal(replay.body.queueDigestAfter, trained.body.queueDigestAfter);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);

      // ---- GET status exposes lastRun, providerInfo, composed review, queues ----
      const finalStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(finalStatus.status, 200, finalStatus.raw);
      assert.equal(finalStatus.body.lastRun.idempotent, true);
      assert.equal(finalStatus.body.queueDigest, trained.body.queueDigestAfter);
      assert.equal(finalStatus.body.providerInfo.kind, 'local-ci-composed-runner');
      assert.equal(finalStatus.body.composedReview.latest.authorizationId, reviewed.body.authorizationId);
      const listed = finalStatus.body.queues.find((q) => q.target.targetBranch === 'main' && q.target.repository === realpathSync(repos.target));
      assert.ok(listed, 'the target queue is listed');
      assert.deepEqual(listed.candidates.map((c) => c.status), ['integrated', 'integrated']);
      assert.equal(listed.writerLease.token, undefined, 'status leases are sanitised (no ownership token)');

      // non-owner is still refused after the owner's successful run
      assert.equal((await request(runtime.app, 'POST', runPath, { cookie: nonOwnerCookie, body: validTrainBody })).status, 403);
      assert.equal((await request(runtime.app, 'POST', reviewPath, { cookie: nonOwnerCookie, body: {} })).status, 403);
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('W808 app default provider: a real composed node --test failure isolates the failing candidate (no delivery), never moves the ref for it, and only the passing candidate merges+delivers', async () => {
  const failingVariantB = {
    id: 'B',
    files: {
      'b.txt': 'beta from w808 candidate B\n',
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-w808-app-fail-'));
  let runtime = null;
  let tick = 0;
  const clockMs = () => CLOCK_START + (tick += 1) * 1000;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE: 'compat',
    }, async () => {
      runtime = createApp({
        dbPath: join(dir, 'w808-app-fail.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clockMs, v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: ciConfig(),
      });
      const ownerId = runtime.bootstrap.owner.id;
      const projectIds = {};
      for (const variant of variants) {
        const projectId = `p_w808_fail_${variant.id}`;
        projectIds[variant.id] = projectId;
        runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run(projectId, runtime.bootstrap.workspaceId, `W808 fail project ${variant.id}`, 'greenfield', 'active');
        runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
          .run(`r_w808_fail_${variant.id}`, projectId, 'local', null, `w808-fail-workspace-${variant.id}`, `file://invalid/w808-fail-${variant.id}`, 'main', repos.workspaces[variant.id]);
      }
      const runIds = {};
      for (const variant of variants) runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, clockMs);

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: 'w808-fail-link' });
      const ownerCookie = await signIn(runtime.app);
      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const reviewPath = '/api/v1/v7/local-ci/merge-train/review';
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

      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(putPolicy.status, 200, putPolicy.raw);
      const status0 = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      const reviewed = await request(runtime.app, 'POST', reviewPath, {
        cookie: ownerCookie,
        body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token, confirm: true, expectedQueueDigest: status0.body.queueDigest, ttlMs: 30 * 60 * 1000 },
      });
      assert.equal(reviewed.status, 200, reviewed.raw);

      const trained = await request(runtime.app, 'POST', runPath, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token },
      });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.deepEqual(trained.body.mergedCandidates, [candidateIdA], 'only the passing candidate merges');
      assert.deepEqual(trained.body.isolatedCandidates, [candidateIdB], 'the failing composed candidate is isolated');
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
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'delivered');
      assert.notEqual(runtime.v7Lifecycle.getRun(runIds.B).status, 'delivered');
      assert.equal(runtime.v7Lifecycle.getRun(runIds.B).delivery, null);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.B).status, 'ready_for_integration');
      assert.ok(git(repos.target, ['merge-base', '--is-ancestor', runtime.v7Lifecycle.getRun(runIds.A).delivery.integratedSha, tip]) === '');
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('W808 default provider is null without a trusted CI config (W805 fail-closed preserved); an invalid config from createApp fails safe and exposes only its error code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w808-app-noconfig-'));
  let noConfig = null;
  let badConfig = null;
  let fileConfig = null;
  try {
    noConfig = createApp({
      dbPath: join(dir, 'none.db'), dataDir: dir, autoStartScheduler: false,
      v7HostResourceFacts: () => ({}),
    });
    const ownerActor = { userId: noConfig.bootstrap.owner.id };
    assert.equal(noConfig.v7MergeTrainProvider, null);
    const status0 = noConfig.v7Integration.mergeTrainStatus({ actor: ownerActor });
    assert.equal(status0.configured, false);
    assert.deepEqual(status0.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
    assert.equal(status0.providerInfo, null);

    badConfig = createApp({
      dbPath: join(dir, 'bad.db'), dataDir: dir, autoStartScheduler: false,
      v7HostResourceFacts: () => ({}),
      v7MergeTrainCiConfig: ciConfig({ commands: [{ id: 'unit', category: 'test', argv: ['sh', '-c', 'id'] }] }),
    });
    assert.equal(badConfig.v7MergeTrainProvider, null, 'an injection-shaped config creates no provider');
    assert.equal(badConfig.v7MergeTrainCiConfigError, 'merge_train/ci_config_invalid');
    const badStatus = badConfig.v7Integration.mergeTrainStatus({ actor: { userId: badConfig.bootstrap.owner.id } });
    assert.equal(badStatus.configured, false);

    const configPath = join(dir, 'trusted-ci.json');
    writeFileSync(configPath, JSON.stringify(ciConfig()));
    fileConfig = createApp({
      dbPath: join(dir, 'file.db'), dataDir: dir, autoStartScheduler: false,
      v7HostResourceFacts: () => ({}),
      v7MergeTrainCiConfigPath: configPath,
    });
    assert.ok(fileConfig.v7MergeTrainProvider, 'trusted CI config file creates the default provider');
    const fileStatus = fileConfig.v7Integration.mergeTrainStatus({ actor: { userId: fileConfig.bootstrap.owner.id } });
    assert.equal(fileStatus.configured, true);
    assert.equal(fileStatus.providerInfo.suiteId, 'w808-app-merge-train-suite');
  } finally {
    for (const running of [noConfig, badConfig, fileConfig]) {
      try { await running?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
      try { running?.db?.close(); } catch { /* closed */ }
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
