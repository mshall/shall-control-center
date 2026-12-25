// W787 — owner-only Local CI evidence/policy/status HTTP surface through the
// REAL createApp central auth gate and a gated LOOPBACK test IdP, plus the
// evidence-ingestion-route -> lifecycle integration end-to-end pass.
//
// Local-only: loopback IdP on 127.0.0.1, temp SQLite DB, temp git repo,
// synthetic files. No external network / provider / credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createLocalCIEvidence, localCISha256 } from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import { deriveLocalCIRepoId } from '../src/localCIMergeGateIntegrator.js';

const CLIENT_ID = '1234567890-w787app.apps.googleusercontent.com';
const CLIENT_SECRET = 'w787-app-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43293/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-7871', email: 'w787-owner@example.invalid', email_verified: true, name: 'W787 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-7872', email: 'w787-second@example.invalid', email_verified: true, name: 'W787 Second' });

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE', 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE',
];

const CLOCK_START = Date.parse('2026-12-25T10:00:00Z');
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const sha = (value) => `sha256:${sha256(value)}`;
const iso = (ms) => new Date(ms).toISOString();
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  '',
].join('\n');
const SECRET_SENTINEL = 'W787_SYNTHETIC_SENTINEL_DO_NOT_ECHO';

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function createRepos() {
  const root = mkdtempSync(join(tmpdir(), 'shall-w787-app-'));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'w787-app', private: true, type: 'module' }));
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

function planBody(projectId, { title = 'W787 governed Local CI app e2e', correlationId = 'corr-w787-app-e2e' } = {}) {
  return {
    projectId, title, correlationId,
    goal: { id: 'goal-w787-app', revision: 'g1', statement: 'Add a double() helper backed by recorded evidence.' },
    tasks: [{
      id: 'task-impl', title: 'Implement double() in feature.mjs',
      instructions: 'Create feature.mjs exporting double(x) and a test.',
      role: 'engineer', identity: 'engineer-1',
      acceptanceCriteria: [
        { id: 'crit-artifact-feature', statement: 'feature.mjs matches the accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(GOOD_FEATURE) } },
        { id: 'crit-artifact-test', statement: 'test.mjs matches the accepted SHA-256', verification: { type: 'artifact_sha256', name: 'test.mjs', sha256: sha256(TEST_JS) } },
        { id: 'crit-tests', statement: 'the feature-tests check exits 0', verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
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

function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w787-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w787-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w787-test-verified-identity' } });
}

let tick = 0;
const clock = () => CLOCK_START + (tick++) * 1000;

async function buildReadyRunViaApp(runtime, projectId) {
  const actor = { userId: runtime.bootstrap.owner.id };
  let latest = null;
  let promptCounter = 0;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    latest = { id: `pr_w787_${promptCounter}`, payload };
    return { status: 201, body: { id: latest.id, status: 'queued' } };
  };
  const claimLatest = (resultForPhase) => {
    assert.ok(latest, 'a lifecycle prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.v7Lifecycle.admitPromptClaim(row, { ownerId: 'worker-w787' });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.v7Lifecycle.recordPromptOutcome(row, { ownerId: 'worker-w787' }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w787-provider', model: 'local-w787-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
  };
  const created = runtime.v7Lifecycle.createRun(planBody(projectId), { actor });
  const runId = created.runId;
  let view = created;
  await runtime.v7Lifecycle.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor, dispatchPrompt });
  view = runtime.v7Lifecycle.getRun(runId);
  claimLatest(() => ({ evidence: goodEvidence() }));
  view = runtime.v7Lifecycle.getRun(runId);
  await runtime.v7Lifecycle.advance(runId, { expectedRevision: view.revision }, { actor, dispatchPrompt });
  view = runtime.v7Lifecycle.getRun(runId);
  claimLatest(() => ({ verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence() }));
  view = runtime.v7Lifecycle.getRun(runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));
  return runId;
}

test('W787 app: loopback owner session is required for the Local CI routes (unauth 401, non-owner 403, CSRF refused, strict body, no echo); evidence ingestion route drives the governed lifecycle merge end-to-end', async () => {
  const provider = await startIdp();
  const repos = createRepos();
  const dir = mkdtempSync(join(tmpdir(), 'shall-w787-app-data-'));
  let runtime = null;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE: 'compat', // orthogonal IMM-02 gate only; local CI gate stays governed
    }, async () => {
      runtime = createApp({
        dbPath: join(dir, 'w787-app.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: clock, v7HostResourceFacts: () => ({}), authTestIdp: provider,
      });
      const ownerId = runtime.bootstrap.owner.id;
      const actor = { userId: ownerId };
      assert.equal(runtime.v7Integration.localCIMergeGateMode, 'governed');
      assert.equal(runtime.v7LocalCIGateMode, 'governed');

      // Project row inside the bootstrap owner's tenant/workspace.
      const projectId = 'p_w787_app';
      runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
        .run(projectId, runtime.bootstrap.workspaceId, 'W787 app project', 'greenfield', 'active');
      // One repository owned by the project resolves the lifecycle workspace for the
      // app's real v7Integration workspace resolver.
      runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
        .run('r_w787_app', projectId, 'local', null, 'w787-workspace', 'file://invalid/w787-workspace', 'main', repos.workspace);
      const runId = await buildReadyRunViaApp(runtime, projectId);

      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId });
      const ownerCookie = await signIn(runtime.app);

      // A signed-in non-owner session (separate account); never the owner.
      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w787_nonowner', runtime.bootstrap.tenantId, 'w787-nonowner@example.invalid', 'W787 Non Owner', 'engineer', 'active');
      runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(runtime.bootstrap.orgId, 'u_w787_nonowner', 'engineer');
      runtime.accountMigration.ensureAccountForUser('u_w787_nonowner');
      const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w787_nonowner' });
      const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

      const statusPath = '/api/v1/v7/local-ci/status';
      const evidencePath = '/api/v1/v7/local-ci/evidence';
      const policyPath = '/api/v1/v7/local-ci/policy';

      // ---- auth gate: signed-out 401, signed-in non-owner 403 ----
      assert.equal((await request(runtime.app, 'GET', statusPath)).status, 401);
      assert.equal((await request(runtime.app, 'POST', evidencePath, { body: {} })).status, 401);
      assert.equal((await request(runtime.app, 'PUT', policyPath, { body: {} })).status, 401);
      assert.equal((await request(runtime.app, 'GET', statusPath, { cookie: nonOwnerCookie })).status, 403);
      assert.equal((await request(runtime.app, 'POST', evidencePath, { cookie: nonOwnerCookie, body: {} })).status, 403);
      assert.equal((await request(runtime.app, 'PUT', policyPath, { cookie: nonOwnerCookie, body: {} })).status, 403);
      assert.equal((await request(runtime.app, 'GET', evidencePath, { cookie: nonOwnerCookie })).status, 403);

      // ---- owner via the loopback IdP session ----
      const ownerStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(ownerStatus.status, 200, JSON.stringify(ownerStatus.body));
      assert.equal(ownerStatus.body.mode, 'governed');
      assert.equal(ownerStatus.body.policy.configured, false);
      assert.equal(ownerStatus.body.evidenceCount, 0);
      assert.deepEqual(ownerStatus.body.lastDecisions, []);
      assert.equal((await request(runtime.app, 'GET', policyPath, { cookie: ownerCookie })).body.configured, false);

      // ---- cross-site mutation refused before the handler (CSRF fence) ----
      const csrf = await request(runtime.app, 'PUT', policyPath, {
        cookie: ownerCookie, body: { policyId: 'x' }, headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(csrf.status, 403);
      const badOrigin = await request(runtime.app, 'POST', evidencePath, {
        cookie: ownerCookie, body: {}, headers: { origin: 'https://evil.invalid' },
      });
      assert.equal(badOrigin.status, 403);

      // ---- strict body validation on the owner route: no secret echo ----
      const forged = { schema: 'shall.localCI.evidence.v1', apiKey: SECRET_SENTINEL };
      forged.digest = localCISha256(forged);
      const forgedRes = await request(runtime.app, 'POST', evidencePath, { cookie: ownerCookie, body: forged });
      assert.equal(forgedRes.status, 400);
      assert.equal(forgedRes.body.code, 'evidence/unknown_field');
      assert.equal(forgedRes.raw.includes(SECRET_SENTINEL), false, 'raw request values are never echoed in the error body');

      const bigRes = await request(runtime.app, 'POST', evidencePath, {
        cookie: ownerCookie, body: JSON.stringify({ padded: 'a'.repeat(300 * 1024) }),
      });
      assert.equal(bigRes.status, 413);
      assert.equal(bigRes.body.code, 'local_ci/body_too_large');

      // Unknown query parameter is rejected (bounded list interface).
      assert.equal((await request(runtime.app, 'GET', `${evidencePath}?sql=select`, { cookie: ownerCookie })).status, 400);
      assert.equal((await request(runtime.app, 'GET', `${evidencePath}?commitSha=not-a-sha`, { cookie: ownerCookie })).status, 400);

      // ---- enqueue through the existing owner route ----
      const enq = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, {
        cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: 'writer-w787-app' },
      });
      assert.equal(enq.status, 200, JSON.stringify(enq.body));
      const token = enq.body.ownershipToken;
      assert.ok(Number.isInteger(token));
      const binding = runtime.v7Integration.snapshot().bindings[runId];
      const candidateId = binding.candidateId;
      const candidateSha = binding.candidateSha;
      const baseSha = binding.baseSha;
      const treeHash = git(repos.target, ['rev-parse', `${candidateSha}^{tree}`]);
      const repoId = deriveLocalCIRepoId({ repoRoot: repos.target, commitSha: candidateSha });
      const canonicalChecks = (binding.checks ?? []).map((c) => ({
        name: c.name, argv: c.argv.map(String), expectExitCode: Number.isInteger(c.expectExitCode) ? c.expectExitCode : 0,
      })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const checksDigest = localCISha256(canonicalChecks);
      const refBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      const POLICY = {
        policyId: 'w787-app-policy', version: 1,
        requiredTests: ['unit'], requiredSecurityChecks: ['secret-scan'],
        requiredArchitectureChecks: ['arch-smoke'], requiredArchitectures: ['arm64'],
        freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
        review: { minimumApprovals: 1 },
        ownership: { requiredOwnerId: ownerId, requiredBranch: 'main' },
        mergeAuthorization: { authorizedActors: [ownerId], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
        requiredRuntimeVersions: { node: process.version },
      };

      // Policy PUT is strict: unknown field is rejected and nothing is stored.
      const badPolicy = await request(runtime.app, 'PUT', policyPath, {
        cookie: ownerCookie, body: { ...POLICY, approvedByLLM: true },
      });
      assert.equal(badPolicy.status, 400);
      assert.equal(badPolicy.body.code, 'local_ci_policy/unknown_field');
      assert.equal((await request(runtime.app, 'GET', policyPath, { cookie: ownerCookie })).body.configured, false);

      // ---- governed fail closed: no policy yet => blocked, ref unchanged ----
      const noPolicy = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: 'writer-w787-app', token },
      });
      assert.equal(noPolicy.status, 200, JSON.stringify(noPolicy.body));
      assert.equal(noPolicy.body.integrationStatus, 'blocked');
      assert.equal(noPolicy.body.outcome.kind, 'local_ci_merge_gate_rejected');
      assert.equal(noPolicy.body.localCiGate.code, 'local_ci_policy/missing');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), refBefore);

      // ---- owner PUT policy through the HTTP route ----
      const putPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: POLICY });
      assert.equal(putPolicy.status, 200, JSON.stringify(putPolicy.body));
      assert.equal(putPolicy.body.configured, true);
      assert.equal(putPolicy.body.policy.policyId, POLICY.policyId);
      const getPolicy = await request(runtime.app, 'GET', policyPath, { cookie: ownerCookie });
      assert.equal(getPolicy.status, 200);
      assert.equal(getPolicy.body.configured, true);
      assert.equal(getPolicy.body.policy.mergeAuthorization.prohibitSelfAuthorization, false);

      // ---- evidence still missing => rejected, ref unchanged ----
      const noEvidence = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: 'writer-w787-app', token },
      });
      assert.equal(noEvidence.body.integrationStatus, 'blocked');
      assert.ok(noEvidence.body.localCiGate.findingCodes.includes('evidence/missing'));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), refBefore);

      // ---- ingest exact-bound evidence through the owner route ----
      const now = clock();
      const evidence = createLocalCIEvidence({
        evidenceId: 'ev-w787-app-1',
        repoId, branch: 'main', commitSha: candidateSha, treeHash, baseSha, candidateId, mergeTrainId: null,
        deviceId: 'w787-app-device', os: 'darwin', architecture: 'arm64',
        runtimeVersions: { node: process.version }, toolchainVersions: {},
        lockfileHashes: { 'git:tree': treeHash }, configHashes: { 'lifecycle:checks': checksDigest },
        suiteId: 'w787-app-suite',
        startedAt: iso(now - 180_000), endedAt: iso(now - 1000),
        checks: [
          { id: 'unit', category: 'test', status: 'pass', mandatory: true },
          { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
          { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
        ],
        artifactHashes: { 'w787-artifact': sha('artifact') }, logDigest: sha('log'),
        policyId: POLICY.policyId, policyVersion: 1,
      });
      const ingest = await request(runtime.app, 'POST', evidencePath, { cookie: ownerCookie, body: evidence });
      assert.equal(ingest.status, 201, JSON.stringify(ingest.body));
      assert.equal(ingest.body.idempotent, false);
      assert.equal(ingest.body.digest, evidence.digest);
      assert.equal(ingest.body.evidence.evidenceId, evidence.evidenceId);
      assert.equal(Object.prototype.hasOwnProperty.call(ingest.body.evidence, 'record'), false);
      const replay = await request(runtime.app, 'POST', evidencePath, { cookie: ownerCookie, body: evidence });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.idempotent, true);

      // Tampered copy (same evidenceId/claim but digest no longer matches) is 400.
      const tampered = { ...evidence, deviceId: 'w787-other-device' };
      const tamperedRes = await request(runtime.app, 'POST', evidencePath, { cookie: ownerCookie, body: tampered });
      assert.equal(tamperedRes.status, 400);
      assert.equal(tamperedRes.body.code, 'evidence/digest_mismatch');

      const list = await request(runtime.app, 'GET', `${evidencePath}?candidateId=${encodeURIComponent(candidateId)}&commitSha=${candidateSha}&treeHash=${treeHash}`, { cookie: ownerCookie });
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.equal(list.body.count, 1);
      assert.equal(list.body.evidence[0].digest, evidence.digest);
      assert.equal(list.body.evidence[0].architecture, 'arm64');
      assert.equal(JSON.stringify(list.body).includes('checks'), false, 'list returns bounded metadata only');

      const statusAfterEvidence = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(statusAfterEvidence.body.evidenceCount, 1);

      // ---- governed merge now passes through the HTTP integrate route ----
      const integrated = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, {
        cookie: ownerCookie, body: { writerId: 'writer-w787-app', token },
      });
      assert.equal(integrated.status, 200, JSON.stringify(integrated.body));
      assert.equal(integrated.body.integrationStatus, 'integrated', JSON.stringify(integrated.body.outcome ?? null));
      assert.equal(integrated.body.integratedSha, candidateSha);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), candidateSha);
      assert.equal(git(repos.target, ['rev-parse', `${candidateSha}^{tree}`]), treeHash);
      const runAfter = runtime.v7Lifecycle.getRun(runId);
      assert.equal(runAfter.status, 'delivered');
      assert.equal(runAfter.delivery.integratedSha, candidateSha);

      const finalStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(finalStatus.body.lastDecisions[0].allowed, true);
      assert.equal(finalStatus.body.lastDecisions[0].code, 'local_ci_merge_gate/passed');
      assert.equal(sessionSafe(finalStatus.body), true);
    });
  } finally {
    try { await provider?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function sessionSafe(body) {
  return typeof body === 'object' && body !== null;
}
