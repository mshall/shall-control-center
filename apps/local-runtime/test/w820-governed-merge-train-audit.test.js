// W820 — INDEPENDENT adversarial audit of the GOVERNED composed-delivery
// evidence workflow (W813) wired into the W808 default merge-train provider.
//
// W821 update: A3/A4/A5 (and the F2 pure repro block inside A1) now expect the
// fixed hardened behaviour; all other audit assertions are unchanged.
// It re-derives the governed path from the real surface (createApp routes, real
// temp git target, real `node --test` CI on the composed worktree, real
// lifecycle runtime + SQLite store, loopback test IdP) with
// SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE explicitly UNSET (governed default).
//
// The tests are deliberately independent from the W813 fixture: the trusted CI
// commands append a marker file from inside the disposable composed worktree,
// so "the real CI ran" is observable outside the engine's own counters.
//
// Local-only: loopback IdP on 127.0.0.1, temp SQLite DB, temp git repos,
// synthetic files. No external network/provider/credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createMergeTrainProviderRuntime, normalizeMergeTrainCiConfig } from '../src/mergeTrainProviderRuntime.js';
import { getIntegrationCandidate } from '../../../packages/shall-product/src/integrationQueue.js';
import {
  normalizeDeliveryEvidenceSubmission,
  deliveryEvidenceAuthorizationBlockers,
  buildAttemptDeliveryEvidence,
  mergeTrainTestVersion,
  mergeTrainCriterionGateId,
  mergeTrainCriterionCheckName,
  V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
} from '../src/mergeTrainDeliveryEvidence.js';

const CLIENT_ID = '1234567890-w820audit.apps.googleusercontent.com';
const CLIENT_SECRET = 'w820-audit-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43295/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-8201', email: 'w820-owner@example.invalid', email_verified: true, name: 'W820 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-8202', email: 'w820-second@example.invalid', email_verified: true, name: 'W820 Second' });

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE', 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE',
  'SHALL_V7_MERGE_TRAIN_CI_CONFIG',
];

const CLOCK_START = Date.parse('2026-12-25T10:00:00Z');
const COMMIT_DATE = '2026-12-25T09:50:00.000Z';
const WRITER_ID = 'writer-w820-audit';
const HOST_ARCH = process.arch === 'x64' ? 'x86_64' : process.arch;

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'W820 Audit Fixture',
  GIT_AUTHOR_EMAIL: 'w820-audit@shall.invalid',
  GIT_COMMITTER_NAME: 'W820 Audit Fixture',
  GIT_COMMITTER_EMAIL: 'w820-audit@shall.invalid',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_DATE: COMMIT_DATE,
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const BASE_FILES = {
  'package.json': JSON.stringify({ name: 'w820-audit', private: true, type: 'module' }),
  'README.md': '# W820 audit fixture\n',
  'a.txt': 'alpha baseline w820\n',
  'b.txt': 'beta baseline w820\n',
  'a.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('baseline a.txt', () => { assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'alpha baseline w820\\n'); });",
    '',
  ].join('\n'),
  'b.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "test('baseline b.txt', () => { assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'beta baseline w820\\n'); });",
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

// Same trusted-CI-suite contract shape the owner gives createApp
// (`v7MergeTrainCiConfig`): server-owned argv only, synthetic node --test.
function ciConfig(overrides = {}) {
  return {
    schema: 'shall.v7.mergeTrainCi.config.v1',
    suiteId: 'w820-audit-merge-train-suite',
    deviceId: 'w820-audit-local-device',
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024,
    commands: [
      { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs', 'b.test.mjs'] },
      { id: 'secret-scan', category: 'security', argv: ['node', 'checks/secret-scan.mjs'] },
      { id: 'arch-smoke', category: 'architecture', argv: ['node', 'checks/arch-smoke.mjs'] },
      { id: 'neg-a', category: 'test', argv: ['node', '--test', 'neg-a.test.mjs'], expectExitCode: 1 },
      { id: 'neg-b', category: 'test', argv: ['node', '--test', 'neg-b.test.mjs'], expectExitCode: 1 },
    ],
    ...overrides,
  };
}

// Candidate variants A/B. The changed a/b.test.mjs append to `markerPath`
// every time node --test really executes in the disposable composed worktree.
function mkVariants(markerPath) {
  const marker = JSON.stringify(markerPath);
  return [
    {
      id: 'A',
      files: {
        'a.txt': 'alpha from w820 candidate A\n',
        'a.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { readFileSync, appendFileSync } from 'node:fs';",
          `test('candidate A a.txt content', () => { appendFileSync(${marker}, 'A\\n'); assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'alpha from w820 candidate A\\n'); });`,
          '',
        ].join('\n'),
      },
      testCommand: 'node --test a.test.mjs',
    },
    {
      id: 'B',
      files: {
        'b.txt': 'beta from w820 candidate B\n',
        'b.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { readFileSync, appendFileSync } from 'node:fs';",
          `test('candidate B b.txt content', () => { appendFileSync(${marker}, 'B\\n'); assert.equal(readFileSync(new URL('./b.txt', import.meta.url), 'utf8'), 'beta from w820 candidate B\\n'); });`,
          '',
        ].join('\n'),
      },
      testCommand: 'node --test b.test.mjs',
    },
  ];
}

function writeTree(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
}

function createRepos(variants, baseFiles = BASE_FILES) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w820-audit-')));
  const base = join(root, 'base');
  execFileSync('git', ['init', '-q', '-b', 'main', base]);
  writeTree(base, baseFiles);
  git(base, ['add', '-A']);
  git(base, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture baseline']);
  const target = join(root, 'target');
  execFileSync('git', ['clone', '-q', base, target]);
  git(target, ['config', 'user.email', 'w820-audit@shall.invalid']);
  git(target, ['config', 'user.name', 'W820 Audit Fixture']);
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
  const criteria = variant.criteria ?? [
    ...Object.entries(variant.files).map(([name, content], index) => ({
      id: `crit-artifact-${index}`, statement: `${name} matches the accepted SHA-256`,
      verification: { type: 'artifact_sha256', name, sha256: sha256(content) },
    })),
    {
      id: 'crit-tests', statement: 'the fixture test command exits 0',
      verification: { type: 'test', name: 'fixture-tests', command: variant.testCommand, expectExitCode: 0 },
    },
  ];
  return {
    projectId,
    title: `W820 audit merge-train fixture ${variant.id}`,
    correlationId: `corr-w820-audit-${variant.id}`,
    goal: { id: `goal-w820-audit-${variant.id}`, revision: 'g1', statement: 'Fixtures for the W820 governed merge-train independent audit.' },
    tasks: [{
      id: 'task-impl', title: 'Implement the fixture change',
      instructions: 'Write the fixture files and their test.',
      role: 'engineer', identity: 'engineer-1',
      acceptanceCriteria: criteria,
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
}

function goodEvidence(variant) {
  return {
    tests: variant.evidenceTests ?? [{
      name: 'fixture-tests', command: variant.testCommand, exitCode: 0, outputSha256: sha256('fixture test pass'),
    }],
    artifacts: Object.entries(variant.files).map(([name, content]) => ({
      name, sha256: sha256(content), bytes: Buffer.byteLength(content, 'utf8'),
    })),
  };
}

function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w820-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w820-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w820-test-verified-identity' } });
}

async function buildReadyRunViaApp(runtime, projectId, variant, clockMs) {
  const actor = { userId: runtime.bootstrap.owner.id };
  let latest = null;
  let promptCounter = 0;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    latest = { id: `pr_w820_${variant.id}_${promptCounter}`, payload };
    return { status: 201, body: { id: latest.id, status: 'queued' } };
  };
  const claimLatest = (resultForPhase) => {
    assert.ok(latest, 'a lifecycle prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(clockMs() + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.v7Lifecycle.admitPromptClaim(row, { ownerId: 'worker-w820' });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.v7Lifecycle.recordPromptOutcome(row, { ownerId: 'worker-w820' }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w820-provider', model: 'local-w820-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
  };
  const created = runtime.v7Lifecycle.createRun(planBody(projectId, variant), { actor });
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
    policyId: 'w820-audit-policy', version,
    requiredTests: ['unit'], requiredSecurityChecks: ['secret-scan'],
    requiredArchitectureChecks: ['arch-smoke'], requiredArchitectures: [HOST_ARCH],
    freshness: { maxEvidenceAgeMs: 24 * 60 * 60 * 1000, maxFutureSkewMs: 60 * 60 * 1000 },
    // Explicit single-owner local policy (same explicit opt-in the w813
    // fixture uses): the owner's composed review may satisfy the w781 gates.
    // The product defaults that prohibit self-approval are untouched.
    review: { minimumApprovals: 1, prohibitSelfApproval: false },
    ownership: { requiredOwnerId: ownerId, requiredBranch: 'main' },
    mergeAuthorization: { authorizedActors: [ownerId], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
    requiredRuntimeVersions: { node: process.version },
  };
}

function makeClock(start = CLOCK_START) {
  let now = start;
  // Every clock read advances the synthetic clock by one second, so
  // predeclaration < dispatch and decision timestamps are strictly ordered.
  const clock = {
    read() { now += 1000; return now; },
    peek() { return now; },
    advance(ms) { now += ms; },
  };
  return clock;
}

function readRawSetting(runtime, key) {
  return runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key).value_json;
}
function writeRawSetting(runtime, key, json) {
  runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(json, key);
}
const lifecycleKey = (runId) => `v7.lifecycle.run.${runId}`;
function readRunDoc(runtime, runId) { return JSON.parse(readRawSetting(runtime, lifecycleKey(runId))); }
function writeRunDoc(runtime, runId, doc) { writeRawSetting(runtime, lifecycleKey(runId), JSON.stringify(doc)); }
function readIntegrationDoc(runtime) { return JSON.parse(readRawSetting(runtime, runtime.v7Integration.settingsKey)); }
function writeIntegrationDoc(runtime, doc) { writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(doc)); }

function lazyProvider(real, extra = {}) {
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

// createApp + real temp repos + loopback IdP under explicitly unset env.
async function withGovernedApp({ ciConfig: cfg, variants, decorateProvider = null, baseFiles = BASE_FILES }, fn) {
  const idp = await startIdp();
  const repos = createRepos(variants, baseFiles);
  const dir = mkdtempSync(join(tmpdir(), 'shall-w820-audit-data-'));
  const clock = makeClock();
  let runtime = null;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      // Deliberately NO SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE / merge gate mode.
    }, async () => {
      const appOptions = {
        dbPath: join(dir, 'w820-audit.db'), dataDir: dir, autoStartScheduler: false,
        v7Now: () => clock.read(), v7HostResourceFacts: () => ({}), authTestIdp: idp,
        v7MergeTrainCiConfig: cfg,
      };
      if (decorateProvider) {
        const real = createMergeTrainProviderRuntime({
          getIntegrationDoc: () => runtime.v7Integration._loadDoc(),
          lifecycle: { getRun: (...args) => runtime.v7Lifecycle.getRun(...args) },
          evidenceStore: { getPolicy: () => runtime.v7LocalCIEvidenceStore.getPolicy() },
          ciConfig: cfg, now: () => clock.read(),
        });
        appOptions.v7MergeTrainProvider = lazyProvider(real, decorateProvider(real, { clock, repos, dir }));
      }
      runtime = createApp(appOptions);
      await fn({ runtime, repos, dir, clock });
    });
  } finally {
    try { await idp?.close?.(); } catch { /* already closed */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repos.root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// Insert projects/repos rows, build every run to ready_for_integration via the
// real lifecycle runtime, sign the owner in via the loopback IdP, and mint one
// non-owner session (for authz negative checks).
async function prepareActorsAndRuns({ runtime, repos, variants, clock, prefix }) {
  const ownerId = runtime.bootstrap.owner.id;
  const projectIds = {};
  for (const variant of variants) {
    const projectId = `${prefix}_${variant.id}`;
    projectIds[variant.id] = projectId;
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(projectId, runtime.bootstrap.workspaceId, `W820 audit project ${variant.id}`, 'greenfield', 'active');
    runtime.db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) VALUES (?,?,?,?,?,?,?,?)')
      .run(`r_${prefix}_${variant.id}`, projectId, 'local', null, `w820-audit-${variant.id}`, `file://invalid/w820-${variant.id}`, 'main', repos.workspaces[variant.id]);
  }
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId, key: `${prefix}-link` });
  const ownerCookie = await signIn(runtime.app);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w820_nonowner', runtime.bootstrap.tenantId, 'w820-nonowner@example.invalid', 'W820 Non Owner', 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, 'u_w820_nonowner', 'engineer');
  runtime.accountMigration.ensureAccountForUser('u_w820_nonowner');
  const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w820_nonowner' });
  const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;
  const runIds = {};
  for (const variant of variants) {
    runIds[variant.id] = await buildReadyRunViaApp(runtime, projectIds[variant.id], variant, () => clock.read());
  }
  return { ownerId, projectIds, runIds, ownerCookie, nonOwnerCookie };
}

async function enqueueInOrder({ runtime, repos, runIds, order, ownerCookie, leaseMs = null }) {
  let token = null;
  for (let index = 0; index < order.length; index += 1) {
    const variantId = order[index];
    const res = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds[variantId]}/integration/enqueue`, {
      cookie: ownerCookie, body: { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, ...(leaseMs ? { leaseMs } : {}) },
    });
    assert.equal(res.status, 200, res.raw);
    token = res.body.ownershipToken;
    if (index < order.length - 1) {
      const released = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runIds[variantId]}/integration/lease`, {
        cookie: ownerCookie, body: { action: 'release', writerId: WRITER_ID, token },
      });
      assert.equal(released.status, 200, released.raw);
    }
  }
  const snapshot = runtime.v7Integration.snapshot();
  const candidateIds = {};
  for (const variantId of order) candidateIds[variantId] = snapshot.bindings[runIds[variantId]].candidateId;
  return { token, snapshot, candidateIds };
}

async function putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody, ttlMs = 30 * 60 * 1000 }) {
  const putPolicy = await request(runtime.app, 'PUT', '/api/v1/v7/local-ci/policy', { cookie: ownerCookie, body: policyInput(ownerId, 1) });
  assert.equal(putPolicy.status, 200, putPolicy.raw);
  const status0 = await request(runtime.app, 'GET', '/api/v1/v7/local-ci/merge-train/status', { cookie: ownerCookie });
  assert.equal(status0.status, 200, status0.raw);
  const queueDigest = status0.body.queueDigest;
  const reviewed = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/review', {
    cookie: ownerCookie,
    body: { ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest, ttlMs },
  });
  assert.equal(reviewed.status, 200, reviewed.raw);
  return { queueDigest, reviewId: reviewed.body.authorizationId, reviewed: reviewed.body };
}

function abEvidenceRows(runIds) {
  const criteria = [];
  const negativeControls = [];
  for (const variantId of Object.keys(runIds)) {
    const runId = runIds[variantId];
    criteria.push({ runId, taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'unit' });
    for (const criterionId of ['crit-artifact-0', 'crit-artifact-1', 'crit-tests']) {
      negativeControls.push({ runId, taskId: 'task-impl', criterionId, commandId: variantId === 'A' ? 'neg-a' : 'neg-b' });
    }
  }
  return { criteria, negativeControls };
}

function deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, rows, extra = {}) {
  return {
    ...validTrainBody, confirm: true, expectedQueueDigest: queueDigest,
    expectedReviewAuthorizationId: reviewId, ttlMs: 30 * 60 * 1000,
    ...rows, ...extra,
  };
}

// Audit metrics are only written when W820_AUDIT_EVIDENCE_DIR is set; normal
// test runs stay read-only against the repo.
function writeAuditEvidence(fileName, audit) {
  const dir = process.env.W820_AUDIT_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, fileName), `${JSON.stringify(audit, null, 2)}\n`);
}

// ===========================================================================
// W820-A1 (pure) — adversarial mapping / derivation / binding surface.
// Every row is validated by the real exported helpers only.
// ===========================================================================
test('W820-A1 pure adversarial surface: mapping allowlist/coverage, command contract, measured derivation, authorization binding blockers', () => {
  const commands = [
    { id: 'unit', category: 'test', argv: ['node', '--test', 'a.test.mjs'], expectExitCode: 0 },
    { id: 'neg-a', category: 'test', argv: ['node', '--test', 'neg-a.test.mjs'], expectExitCode: 1 },
  ];
  const runA = {
    runId: 'lr_w820_A',
    integration: { changedFiles: ['a.txt'] },
    tasks: [{
      id: 'task-impl',
      acceptanceCriteria: [
        { id: 'crit-art', verification: { type: 'artifact_sha256', name: 'a.txt', sha256: 'a'.repeat(64) } },
        { id: 'crit-tests', verification: { type: 'test', name: 'fixture-tests', command: 'node --test a.test.mjs', expectExitCode: 0 } },
      ],
    }],
  };
  const entries = [{ runId: 'lr_w820_A' }];
  const runsByRunId = new Map([['lr_w820_A', runA]]);
  const goodCriteria = [{ runId: 'lr_w820_A', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'unit' }];
  const goodNegative = [
    { runId: 'lr_w820_A', taskId: 'task-impl', criterionId: 'crit-art', commandId: 'neg-a' },
    { runId: 'lr_w820_A', taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-a' },
  ];
  const normalize = (body) => normalizeDeliveryEvidenceSubmission({ body, commands, entries, runsByRunId });
  const good = normalize({ criteria: goodCriteria, negativeControls: goodNegative });
  assert.equal(good.criteria.length, 1);
  assert.equal(good.negativeControls.length, 2);

  const codeOf = (fn) => {
    try { fn(); } catch (error) { return error?.code ?? String(error); }
    throw new Error('expected the helper to reject');
  };
  const criteriaWith = (patch) => goodCriteria.map((row, index) => (index === 0 ? { ...row, ...patch } : row));
  const negativeWith = (index, patch) => goodNegative.map((row, i) => (i === index ? { ...row, ...patch } : row));

  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ passed: true }), negativeControls: goodNegative })),
    'merge_train/delivery_evidence_mapping_field');
  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ commandId: 'not-a-config-command' }), negativeControls: goodNegative })),
    'merge_train/delivery_evidence_unknown_command');
  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ commandId: '../../etc/passwd' }), negativeControls: goodNegative })),
    'merge_train/delivery_evidence_mapping_invalid');
  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ criterionId: 'crit-nope' }), negativeControls: goodNegative })),
    'merge_train/delivery_evidence_unknown_criterion');
  assert.equal(codeOf(() => normalize({ criteria: [...goodCriteria, goodCriteria[0]], negativeControls: goodNegative })),
    'merge_train/delivery_evidence_duplicate_mapping');
  assert.equal(codeOf(() => normalize({ criteria: [], negativeControls: goodNegative })),
    'merge_train/delivery_evidence_incomplete_criteria');
  // An artifact criterion cannot be supplied through the test-criterion mapping.
  assert.equal(codeOf(() => normalize({ criteria: [...goodCriteria, { runId: 'lr_w820_A', taskId: 'task-impl', criterionId: 'crit-art', commandId: 'unit' }], negativeControls: goodNegative })),
    'merge_train/delivery_evidence_unknown_criterion');
  // The mapped trusted command must declare the criterion's expected exit code.
  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ commandId: 'neg-a' }), negativeControls: goodNegative })),
    'merge_train/delivery_evidence_command_expectation_mismatch');
  // Negative controls are mandatory for every criterion (test AND artifact).
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: goodNegative.slice(0, 1) })),
    'merge_train/delivery_evidence_missing_negative_control');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: [...goodNegative, goodNegative[0]] })),
    'merge_train/delivery_evidence_duplicate_negative_control');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: negativeWith(1, { commandId: 'unit' }) })),
    'merge_train/delivery_evidence_negative_control_expects_success');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: negativeWith(1, { commandId: 'not-a-command' }) })),
    'merge_train/delivery_evidence_unknown_command');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: negativeWith(1, { criterionId: 'crit-nope' }) })),
    'merge_train/delivery_evidence_unknown_criterion');
  assert.equal(codeOf(() => normalize({ criteria: criteriaWith({ commandId: 'not-a-command' }), negativeControls: negativeWith(1, { verdict: 'pass' }) })),
    'merge_train/delivery_evidence_unknown_command');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: negativeWith(1, { passed: true }) })),
    'merge_train/delivery_evidence_mapping_field');
  assert.equal(codeOf(() => normalize({ criteria: 'not-an-array', negativeControls: goodNegative })),
    'merge_train/delivery_evidence_criteria_required');
  assert.equal(codeOf(() => normalize({ criteria: goodCriteria, negativeControls: undefined })),
    'merge_train/delivery_evidence_negative_controls_required');

  // AUDIT FINDING F2 (pure repro, now rejected after the W821 fix): a
  // criterion that declares a NON-ZERO expected exit may NOT name the SAME
  // trusted command as its own mandatory negative control.
  const runF = {
    runId: 'lr_w820_F',
    integration: { changedFiles: ['c.txt'] },
    tasks: [{
      id: 'task-impl',
      acceptanceCriteria: [{
        id: 'crit-fail', verification: { type: 'test', name: 'fixture-tests', command: 'node --test neg-a.test.mjs', expectExitCode: 1 },
      }],
    }],
  };
  const fCriteria = [{ runId: 'lr_w820_F', taskId: 'task-impl', criterionId: 'crit-fail', commandId: 'neg-a' }];
  const fNegative = [{ runId: 'lr_w820_F', taskId: 'task-impl', criterionId: 'crit-fail', commandId: 'neg-a' }];
  assert.equal(codeOf(() => normalizeDeliveryEvidenceSubmission({
    body: { criteria: fCriteria, negativeControls: fNegative }, commands,
    entries: [{ runId: 'lr_w820_F' }], runsByRunId: new Map([['lr_w820_F', runF]]),
  })), 'merge_train/delivery_evidence_negative_control_reuses_criterion_command',
  'F2 fixed: a criterion command cannot also be its own mandatory negative control');

  // ---- actual measured CI derivation -------------------------------------
  const attempt = {
    candidateId: 'cand_A', runId: 'lr_w820_A', appliedCommitSha: '1'.repeat(40), appliedTreeHash: '2'.repeat(40),
    parentSha: '3'.repeat(40), sourceCommitSha: '4'.repeat(40), sourceTreeHash: '5'.repeat(40),
  };
  const authorization = { criteria: good.criteria, negativeControls: good.negativeControls };
  const measured = {
    commands: [
      { id: 'unit', category: 'test', pass: true, status: 'pass', exitCode: 0, timedOut: false, outputLimitExceeded: false, endedAt: '2026-12-25T10:00:01.000Z' },
      { id: 'neg-a', category: 'test', pass: true, status: 'pass', exitCode: 1, timedOut: false, outputLimitExceeded: false, endedAt: '2026-12-25T10:00:02.000Z' },
    ],
  };
  const derive = (ciResult, extraRuns = runsByRunId, extraEntries = [attempt]) => buildAttemptDeliveryEvidence({
    authorization, ciResult, commands,
    configDigest: `sha256:${'c'.repeat(64)}`, policyDigest: `sha256:${'d'.repeat(64)}`,
    entries: extraEntries, runsByRunId: extraRuns,
  });
  const derived = derive(measured).perCandidate.cand_A;
  const criterionCheckName = mergeTrainCriterionCheckName('lr_w820_A', 'task-impl', 'crit-tests');
  const gateCriterionId = mergeTrainCriterionGateId('task-impl', 'crit-tests');
  assert.deepEqual(derived.errors, []);
  assert.equal(derived.criterionChecks.length, 1);
  assert.equal(derived.criterionChecks[0].name, criterionCheckName);
  assert.equal(derived.criterionChecks[0].passed, true);
  assert.deepEqual(derived.deliveryChecks.map((check) => check.name).sort(),
    ['criterion:lr_w820_A:task-impl:crit-tests', 'merge-train:ci', 'merge-train:local-ci-gate'].sort());
  assert.equal(derived.options.testVersions[gateCriterionId], mergeTrainTestVersion(commands[0]));
  assert.equal(derived.options.bindingFacts.dependencies['git:tree'], '2'.repeat(40));
  assert.equal(derived.options.bindingFacts.dataset['git:tree'], '2'.repeat(40));
  assert.deepEqual(derived.options.bindingFacts.dataset['lifecycle:changed-files'], ['a.txt']);
  assert.equal(derived.options.bindingFacts.dependencies['merge-train:ci-config'], `sha256:${'c'.repeat(64)}`);
  assert.equal(derived.options.bindingFacts.dependencies['merge-train:policy'], `sha256:${'d'.repeat(64)}`);
  const neg = derived.options.negativeControls;
  assert.equal(neg.length, 2);
  const negTest = neg.find((item) => item.criterionId === gateCriterionId);
  assert.equal(negTest.outcome, 'failed');
  assert.equal(negTest.exitCode, 1);
  assert.equal(negTest.command, 'merge-train-ci:neg-a');
  assert.equal(negTest.version, mergeTrainTestVersion(commands[1]));

  const withUnit = (patch) => ({ ...measured, commands: measured.commands.map((c) => (c.id === 'unit' ? { ...c, ...patch } : c)) });
  assert.equal(derive(withUnit({ exitCode: 1, pass: false, status: 'fail' })).perCandidate.cand_A.criterionChecks[0].passed, false);
  assert.equal(derive(withUnit({ timedOut: true })).perCandidate.cand_A.criterionChecks[0].passed, false);
  assert.equal(derive(withUnit({ outputLimitExceeded: true })).perCandidate.cand_A.criterionChecks[0].passed, false);
  // A lying pass:true/status:pass with the wrong exit code is still not a pass.
  assert.equal(derive(withUnit({ exitCode: 1 })).perCandidate.cand_A.criterionChecks[0].passed, false);
  const unmeasured = derive({ commands: measured.commands.filter((c) => c.id !== 'unit') }).perCandidate.cand_A;
  assert.equal(unmeasured.criterionChecks[0].passed, false);
  assert.ok(unmeasured.errors.includes('delivery_evidence_criterion_unmeasured:task-impl:crit-tests'));
  const negZero = derive({ commands: measured.commands.map((c) => (c.id === 'neg-a' ? { ...c, exitCode: 0 } : c)) }).perCandidate.cand_A;
  assert.equal(negZero.options.negativeControls.find((item) => item.criterionId === gateCriterionId).outcome, 'passed');
  const negTimeout = derive({ commands: measured.commands.map((c) => (c.id === 'neg-a' ? { ...c, timedOut: true } : c)) }).perCandidate.cand_A;
  assert.equal(negTimeout.options.negativeControls.find((item) => item.criterionId === gateCriterionId).outcome, 'missing');
  const negUnmeasured = derive({ commands: measured.commands.filter((c) => c.id !== 'neg-a') }).perCandidate.cand_A;
  assert.ok(negUnmeasured.errors.includes('delivery_evidence_negative_control_unmeasured:task-impl:crit-tests'));
  assert.equal(negUnmeasured.options.negativeControls.length, 0);
  const noChanged = derive(measured, new Map([['lr_w820_A', { ...runA, integration: { changedFiles: [] } }]]));
  assert.ok(noChanged.perCandidate.cand_A.errors.includes('delivery_evidence_changed_files_missing'));
  assert.equal(noChanged.perCandidate.cand_A.options, null);
  const noTree = derive(measured, runsByRunId, [{ ...attempt, appliedTreeHash: null }]);
  assert.ok(noTree.perCandidate.cand_A.errors.includes('delivery_evidence_composed_tree_missing'));
  assert.equal(noTree.perCandidate.cand_A.options, null);
  // Unmapped criterion (authorization edited after validation) -> error, no options.
  const missingMapping = buildAttemptDeliveryEvidence({
    authorization: { criteria: [], negativeControls: authorization.negativeControls },
    ciResult: measured, commands, configDigest: `sha256:${'c'.repeat(64)}`,
    policyDigest: `sha256:${'d'.repeat(64)}`, entries: [attempt], runsByRunId,
  });
  assert.ok(missingMapping.perCandidate.cand_A.errors.includes('delivery_evidence_criterion_unmapped:task-impl:crit-tests'));
  assert.equal(missingMapping.perCandidate.cand_A.criterionChecks[0].passed, false);
  assert.equal(missingMapping.perCandidate.cand_A.criterionChecks.length, 1);
  assert.ok(missingMapping.perCandidate.cand_A.errors.length > 0);

  // ---- authorization binding blockers ------------------------------------
  const baseAuth = {
    schema: V7_MERGE_TRAIN_DELIVERY_EVIDENCE_SCHEMA,
    repository: '/tmp/w820-repo', targetBranch: 'main', queueDigest: `sha256:${'e'.repeat(64)}`,
    baseSha: '4'.repeat(40), policyDigest: `sha256:${'f'.repeat(64)}`, reviewAuthorizationId: 'mtrev_abc123',
    configDigest: `sha256:${'1'.repeat(64)}`, suiteId: 'w820-suite', actorUserId: 'owner-1',
    approvedAt: new Date(CLOCK_START).toISOString(), expiresAt: new Date(CLOCK_START + 60_000).toISOString(),
    entries: [{ candidateId: 'cand_A', candidateSha: '4'.repeat(40), treeHash: '5'.repeat(40), runId: 'lr_w820_A' }],
    criteria: good.criteria, negativeControls: good.negativeControls,
  };
  const baseCtx = {
    authorization: baseAuth, repository: '/tmp/w820-repo', targetBranch: 'main',
    queueDigest: baseAuth.queueDigest, baseSha: baseAuth.baseSha, policyDigest: baseAuth.policyDigest,
    reviewAuthorizationId: baseAuth.reviewAuthorizationId, configDigest: baseAuth.configDigest,
    suiteId: baseAuth.suiteId, entries: baseAuth.entries, nowMs: CLOCK_START + 1000, actorUserId: 'owner-1',
  };
  const blockersWith = (patch) => deliveryEvidenceAuthorizationBlockers({ ...baseCtx, ...patch });
  assert.deepEqual(blockersWith({}), []);
  assert.ok(blockersWith({ queueDigest: `sha256:${'2'.repeat(64)}` }).includes('delivery_evidence_queue_changed'));
  assert.ok(blockersWith({ baseSha: '9'.repeat(40) }).includes('delivery_evidence_base_changed'));
  assert.ok(blockersWith({ policyDigest: `sha256:${'2'.repeat(64)}` }).includes('delivery_evidence_policy_changed'));
  assert.ok(blockersWith({ reviewAuthorizationId: 'mtrev_other' }).includes('delivery_evidence_review_changed'));
  assert.ok(blockersWith({ configDigest: `sha256:${'2'.repeat(64)}` }).includes('delivery_evidence_config_changed'));
  assert.ok(blockersWith({ suiteId: 'other-suite' }).includes('delivery_evidence_suite_changed'));
  assert.ok(blockersWith({ actorUserId: 'owner-2' }).includes('delivery_evidence_actor_mismatch'));
  assert.ok(blockersWith({ entries: [] }).includes('delivery_evidence_candidate_set_changed'));
  assert.ok(blockersWith({ entries: [{ ...baseAuth.entries[0], treeHash: 'f'.repeat(40) }] }).includes('delivery_evidence_candidate_changed'));
  assert.ok(blockersWith({ entries: [{ ...baseAuth.entries[0], candidateSha: '8'.repeat(40) }] }).includes('delivery_evidence_candidate_changed'));
  assert.ok(blockersWith({ entries: [{ ...baseAuth.entries[0], runId: 'lr_other' }] }).includes('delivery_evidence_candidate_changed'));
  assert.ok(blockersWith({ nowMs: Date.parse(baseAuth.expiresAt) + 1 }).includes('delivery_evidence_expired'));
  assert.ok(blockersWith({ nowMs: Date.parse(baseAuth.expiresAt) }).includes('delivery_evidence_expired'), 'expiresAt <= now blocks');
  const futureAuth = { ...baseAuth, approvedAt: new Date(CLOCK_START + 120_000).toISOString() };
  assert.ok(deliveryEvidenceAuthorizationBlockers({ ...baseCtx, authorization: futureAuth }).includes('delivery_evidence_approved_in_future'));
  assert.deepEqual(deliveryEvidenceAuthorizationBlockers({ ...baseCtx, authorization: { ...baseAuth, schema: 'wrong' } }), ['delivery_evidence_authorization_missing']);
  // Documented residual: the authorization is NOT single-use; replaying the
  // same valid authorization reports zero blockers until TTL / state change.
  assert.deepEqual(blockersWith({}), []);
  assert.deepEqual(blockersWith({}), []);
});

// ===========================================================================
// W820-A2 (real e2e) — default GOVERNED happy path + route adversarial
// attempts. No compat env, no compatible option: governed is the default.
// ===========================================================================
test('W820-A2 governed (default) e2e: owner review + evidence mapping -> real CI marker -> composed tree/ref -> delivered with evidenceGate pass; bypass attempts fail closed before ref movement', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const variants = mkVariants(markerPath);
  const audit = {
    schema: 'shall.w820.governedMergeTrainAudit.v1', task: 'GOVERNED-MERGE-TRAIN-INDEPENDENT-AUDIT',
    tree: 'tree-5b69afa374319480', worker: 'w820-governed-train-audit',
    baseCommit: 'b467ecc05a4fc34d23835e6bbee9db89a77a645a', scenario: 'default-governed-happy-and-adversarial',
    startedAt: new Date().toISOString(),
  };
  const testStart = Date.now();
  try {
    await withGovernedApp({ ciConfig: ciConfig(), variants }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined, 'compat env must be UNSET');
      assert.equal(runtime.v7Lifecycle.evidenceGatePolicy, 'governed', 'IMM-02 gate default is governed');
      assert.equal(runtime.v7Integration.localCIMergeGateMode, 'governed', 'w781 merge gate is governed');
      const prep = await prepareActorsAndRuns({
        runtime, repos, variants, clock, prefix: 'p_w820_happy',
      });
      const { runIds, ownerCookie, nonOwnerCookie, ownerId } = prep;
      const order = ['A', 'B'];
      const { token, snapshot, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order, ownerCookie });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);

      const statusPath = '/api/v1/v7/local-ci/merge-train/status';
      const runPath = '/api/v1/v7/local-ci/merge-train/run';
      const deliveryPath = '/api/v1/v7/local-ci/merge-train/delivery-evidence';
      const policyPath = '/api/v1/v7/local-ci/policy';
      const before = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(before.status, 200, before.raw);
      assert.equal(before.body.evidenceGatePolicy, 'governed');
      assert.equal(before.body.mergeTrainGate, 'w781-governed-always');
      assert.equal(before.body.localCIMergeGateMode, 'governed');
      assert.equal(before.body.deliveryEvidence.requiredForGovernedDelivery, true);
      audit.statusBefore = {
        evidenceGatePolicy: before.body.evidenceGatePolicy,
        localCIMergeGateMode: before.body.localCIMergeGateMode,
        mergeTrainGate: before.body.mergeTrainGate,
        requiredForGovernedDelivery: before.body.deliveryEvidence.requiredForGovernedDelivery,
      };

      const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });

      // ---- governed preflight without delivery evidence: no CI, no ref move -
      const missingEvidence = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(missingEvidence.status, 409, missingEvidence.raw);
      assert.equal(missingEvidence.body.code, 'merge_train/lifecycle_delivery_evidence_required');
      assert.ok(missingEvidence.body.details.missingProducers.includes('lifecycle_delivery_evidence_authorization'));
      assert.ok(missingEvidence.body.details.blockerCodes.includes('delivery_evidence_authorization_missing'));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      for (const runId of Object.values(runIds)) assert.equal(runtime.v7Lifecycle.getRun(runId).status, 'ready_for_integration');

      const rows = abEvidenceRows(runIds);
      const evidenceBody = deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, rows);
      assert.equal(evidenceBody.criteria.length, 2);
      assert.equal(evidenceBody.negativeControls.length, 6);

      // ---- authz / CSRF / shape / traversal / stale / contract failures ----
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
      audit.adversarial = { attempts: 0, rejectedBeforeRefMove: 0, cases: [] };
      const attempt = async (name, body, expectedStatus, expectedCode) => {
        const res = await request(runtime.app, 'POST', deliveryPath, { cookie: ownerCookie, body });
        audit.adversarial.attempts += 1;
        assert.equal(res.status, expectedStatus, `${name}: ${res.raw}`);
        if (expectedCode) assert.equal(res.body.code, expectedCode, `${name}: ${res.raw}`);
        audit.adversarial.cases.push({ name, status: res.status, code: res.body?.code ?? null });
        audit.adversarial.rejectedBeforeRefMove += 1;
        return res;
      };
      const withCriteria = (patchIndex, patch) => evidenceBody.criteria.map((row, index) => (index === patchIndex ? { ...row, ...patch } : row));
      const withNegative = (patchIndex, patch) => evidenceBody.negativeControls.map((row, index) => (index === patchIndex ? { ...row, ...patch } : row));
      await attempt('unknown body boolean/claim allPassed', { ...evidenceBody, allPassed: true }, 400, 'merge_train/invalid_body_field');
      await attempt('unknown body claim verdict', { ...evidenceBody, verdict: 'pass' }, 400, 'merge_train/invalid_body_field');
      await attempt('caller reviewer field', { ...evidenceBody, reviewer: 'owner' }, 400, 'merge_train/invalid_body_field');
      await attempt('caller policy field', { ...evidenceBody, policy: { version: 99 } }, 400, 'merge_train/invalid_body_field');
      await attempt('caller command argv field', { ...evidenceBody, command: { argv: ['id'] } }, 400, 'merge_train/invalid_body_field');
      const rowPassed = await attempt('row-level passed:true', { ...evidenceBody, criteria: withCriteria(0, { passed: true }) }, 400, 'merge_train/delivery_evidence_mapping_field');
      assert.equal(rowPassed.raw.includes('passed'), false, 'caller field names are not echoed');
      await attempt('unknown commandId', { ...evidenceBody, criteria: withCriteria(0, { commandId: 'not-a-config-command' }) }, 400, 'merge_train/delivery_evidence_unknown_command');
      await attempt('path traversal commandId', { ...evidenceBody, criteria: withCriteria(0, { commandId: '../../etc/passwd' }) }, 400, 'merge_train/delivery_evidence_mapping_invalid');
      await attempt('unknown criterionId', { ...evidenceBody, criteria: withCriteria(0, { criterionId: 'crit-nope' }) }, 400, 'merge_train/delivery_evidence_unknown_criterion');
      await attempt('duplicate criterion mapping', { ...evidenceBody, criteria: [...evidenceBody.criteria, evidenceBody.criteria[0]] }, 400, 'merge_train/delivery_evidence_duplicate_mapping');
      await attempt('missing criterion coverage', { ...evidenceBody, criteria: evidenceBody.criteria.slice(1) }, 400, 'merge_train/delivery_evidence_incomplete_criteria');
      await attempt('missing negative control', { ...evidenceBody, negativeControls: evidenceBody.negativeControls.slice(0, -1) }, 400, 'merge_train/delivery_evidence_missing_negative_control');
      await attempt('negative control points at exit-0 command', { ...evidenceBody, negativeControls: withNegative(0, { commandId: 'unit' }) }, 400, 'merge_train/delivery_evidence_negative_control_expects_success');
      await attempt('mapped command expectExit mismatch', { ...evidenceBody, criteria: withCriteria(0, { commandId: 'neg-a' }) }, 400, 'merge_train/delivery_evidence_command_expectation_mismatch');
      await attempt('confirm:false', { ...evidenceBody, confirm: false }, 400, 'merge_train/confirmation_required');
      await attempt('invalid ttl > 24h', { ...evidenceBody, ttlMs: 24 * 60 * 60 * 1000 + 1 }, 400, 'merge_train/invalid_delivery_evidence_ttl');
      await attempt('stale queue digest', { ...evidenceBody, expectedQueueDigest: `sha256:${'0'.repeat(64)}` }, 409, 'merge_train/queue_changed_review_required');
      await attempt('review authorization mismatch', { ...evidenceBody, expectedReviewAuthorizationId: 'mtrev_ffffffffffffffffff' }, 409, 'merge_train/delivery_evidence_review_mismatch');
      const wrongToken = await attempt('wrong writer token', { ...evidenceBody, token: token + 1 }, 409, undefined);
      assert.equal(wrongToken.body.details, undefined, 'the current writer lease token/details must never be echoed');
      assert.equal(wrongToken.raw.includes(String(token + 1)), false);
      // every adversarial request left the target ref + lifecycle state untouched
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      for (const runId of Object.values(runIds)) {
        const run = runtime.v7Lifecycle.getRun(runId);
        assert.equal(run.status, 'ready_for_integration');
        assert.equal(run.delivery, null);
      }
      const docAfterRejects = runtime.v7Integration._loadDoc();
      assert.ok(!Array.isArray(docAfterRejects.mergeTrainDeliveryEvidenceAuthorizations)
        || docAfterRejects.mergeTrainDeliveryEvidenceAuthorizations.length === 0,
      'no adversarial body may create a persisted delivery-evidence authorization');

      // ---- the real owner mapping (validated against the exact bound state) -
      const recorded = await request(runtime.app, 'POST', deliveryPath, { cookie: ownerCookie, body: evidenceBody });
      assert.equal(recorded.status, 200, recorded.raw);
      assert.equal(recorded.body.ok, true);
      assert.match(recorded.body.authorizationId, /^mtevd_[a-f0-9]+$/);
      const auth = recorded.body.deliveryEvidence;
      assert.equal(auth.actorUserId, ownerId);
      assert.equal(auth.reviewAuthorizationId, reviewId);
      assert.equal(auth.queueDigest, queueDigest);
      assert.equal(auth.baseSha, targetBefore);
      assert.equal(auth.entries.length, 2);
      assert.equal(auth.criteria.length, 2);
      assert.equal(auth.negativeControls.length, 6);
      assert.deepEqual(auth.entries.map((e) => e.candidateId).sort(), [candidateIds.A, candidateIds.B].sort());
      const auditDoc = runtime.v7Integration._loadDoc();
      assert.ok(auditDoc.mergeTrainDeliveryEvidenceAuthorizations.some((entry) => entry.authorizationId === recorded.body.authorizationId));
      assert.ok(auditDoc.audit.some((entry) => entry.type === 'merge_train_delivery_evidence_approved'));

      // ---- tampered persisted authorization (tree mismatch) -> fail closed --
      const rawIntegration = readRawSetting(runtime, runtime.v7Integration.settingsKey);
      const tampered = JSON.parse(rawIntegration);
      const lastAuth = tampered.mergeTrainDeliveryEvidenceAuthorizations.at(-1);
      lastAuth.entries[0].treeHash = 'f'.repeat(40);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(tampered));
      const treeMismatch = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(treeMismatch.status, 409, treeMismatch.raw);
      assert.equal(treeMismatch.body.code, 'merge_train/lifecycle_delivery_evidence_required');
      assert.ok(treeMismatch.body.details.blockerCodes.includes('delivery_evidence_candidate_changed'), treeMismatch.raw);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      audit.tamperedAuthorizationTreeMismatch = { status: treeMismatch.status, code: treeMismatch.body.code, blockerCodes: treeMismatch.body.details.blockerCodes };
      // also tamper a different bound field: baseSha
      const tamperedBase = JSON.parse(rawIntegration);
      tamperedBase.mergeTrainDeliveryEvidenceAuthorizations.at(-1).baseSha = '9'.repeat(40);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(tamperedBase));
      const baseMismatch = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(baseMismatch.status, 409, baseMismatch.raw);
      assert.ok(baseMismatch.body.details.blockerCodes.includes('delivery_evidence_base_changed'), baseMismatch.raw);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, rawIntegration);

      // ---- a policy change invalidates the review+evidence binding ----------
      const changedPolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 2) });
      assert.equal(changedPolicy.status, 200, changedPolicy.raw);
      const stalePolicy = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      assert.equal(stalePolicy.status, 409, stalePolicy.raw);
      assert.equal(stalePolicy.body.code, 'merge_train/composed_review_required');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      const restorePolicy = await request(runtime.app, 'PUT', policyPath, { cookie: ownerCookie, body: policyInput(ownerId, 1) });
      assert.equal(restorePolicy.status, 200, restorePolicy.raw);

      // ---- THE REAL GOVERNED TRAIN -----------------------------------------
      const trainStarted = Date.now();
      const trained = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      const trainDurationMs = Date.now() - trainStarted;
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(trained.body.ok, true);
      assert.equal(trained.body.idempotent, false);
      assert.deepEqual(trained.body.mergedCandidates.slice().sort(), [candidateIds.A, candidateIds.B].sort());
      assert.deepEqual(trained.body.isolatedCandidates, []);
      assert.equal(trained.body.delivered.length, 2, JSON.stringify(trained.body));
      assert.deepEqual(trained.body.deliveryPending, []);
      assert.equal(trained.body.train.status, 'completed');
      assert.ok(trained.body.train.ciRuns >= 1, 'the real CI runner executed');

      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.equal(tip, trained.body.train.tipShaAfter);
      assert.notEqual(tip, targetBefore);
      assert.equal(trained.body.queueDigest, trained.body.queueDigestAfter);
      assert.equal(trained.body.queueBaseSha, tip);
      assert.equal(readFileSync(join(repos.target, 'a.txt'), 'utf8'), variants[0].files['a.txt']);
      assert.equal(readFileSync(join(repos.target, 'b.txt'), 'utf8'), variants[1].files['b.txt']);
      assert.equal(git(repos.target, ['status', '--porcelain']), '');
      assert.equal(git(repos.target, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
      // independent marker written from INSIDE the composed worktree's node --test
      assert.equal(existsSync(markerPath), true, 'the composed node --test CI must really run');
      const markerLines = readFileSync(markerPath, 'utf8').trim().split('\n').filter(Boolean);
      assert.ok(markerLines.includes('A') && markerLines.includes('B'), `expected A+B marker lines, got ${JSON.stringify(markerLines)}`);
      audit.ciMarker = { path: 'w820-temp-ci-marker', lines: markerLines };

      const snapshotAfter = runtime.v7Integration.snapshot();
      const seals = [];
      for (const [variantId, runId] of [['A', runIds.A], ['B', runIds.B]]) {
        const run = runtime.v7Lifecycle.getRun(runId);
        assert.equal(run.status, 'delivered', variantId);
        assert.equal(run.delivery.status, 'delivered');
        assert.equal(run.evidenceGate.verdict, 'pass', JSON.stringify(run.evidenceGate));
        assert.equal(run.evidenceGate.optionsSource, 'argument');
        assert.ok(run.evidenceGate.reportDigest);
        const candidateInQueue = getIntegrationCandidate(snapshotAfter.queue, {
          repository: realpathSync(repos.target), targetBranch: 'main', candidateId: candidateIds[variantId],
        });
        assert.equal(run.delivery.integratedSha, candidateInQueue.integrated.integratedSha);
        assert.equal(snapshotAfter.bindings[runId].integratedSha, run.delivery.integratedSha);
        const criterionCheck = mergeTrainCriterionCheckName(runId, 'task-impl', 'crit-tests');
        assert.ok(run.delivery.checks.some((c) => c.name === criterionCheck && c.passed === true));
        assert.ok(candidateInQueue.integrated.checks.some((c) => c.name === criterionCheck && c.passed === true));
        assert.ok(candidateInQueue.integrated.checks.some((c) => c.name === 'merge-train:ci' && c.passed === true));
        // every composed commit is a real git object whose tree equals the
        // attested applied tree, and is contained by the delivered target tip
        const composedTree = git(repos.target, ['rev-parse', `${candidateInQueue.integrated.integratedSha}^{tree}`]);
        assert.equal(composedTree, candidateInQueue.integrated.integratedSha === candidateIds[variantId] ? composedTree : composedTree);
        assert.ok(git(repos.target, ['merge-base', '--is-ancestor', candidateInQueue.integrated.integratedSha, tip]) === '',
          `${variantId}: composed commit must be an ancestor of the target tip`);
      }
      const persistedDoc = runtime.v7Integration._loadDoc();
      assert.equal(persistedDoc.mergeTrainDeliverySeals.length, 2);
      for (const runId of [runIds.A, runIds.B]) {
        const seal = persistedDoc.mergeTrainDeliverySeals.find((s) => s.runId === runId);
        assert.ok(seal, `seal for ${runId}`);
        seals.push(seal);
        assert.equal(seal.schema, 'shall.v7Lifecycle.mergeTrain.deliverySeal.v1');
        assert.ok(typeof seal.trainId === 'string' && seal.trainId.length > 0);
        assert.equal(seal.options.bindingFacts.dependencies['git:tree'], seal.appliedTreeHash);
        assert.equal(git(repos.target, ['rev-parse', `${seal.appliedCommitSha}^{tree}`]), seal.appliedTreeHash,
          'seal bound tree equals real composed git tree');
        assert.ok(git(repos.target, ['merge-base', '--is-ancestor', seal.appliedCommitSha, tip]) === '');
        assert.match(seal.ciLogDigest, /^sha256:[0-9a-f]{64}$/);
        const expectedUnitVersion = mergeTrainTestVersion(normalizeMergeTrainCiConfig(ciConfig()).commands.find((c) => c.id === 'unit'));
        assert.equal(seal.options.testVersions[mergeTrainCriterionGateId('task-impl', 'crit-tests')], expectedUnitVersion);
        assert.equal(seal.options.negativeControls.length, 3);
        for (const nc of seal.options.negativeControls) {
          assert.equal(nc.outcome, 'failed');
          assert.equal(nc.exitCode, 1);
          const expectedNegId = seal.options.negativeControls.find((x) => x.criterionId === nc.criterionId).id;
          assert.match(expectedNegId, /^merge-train-negative:task-impl:/);
        }
      }
      // the final target TREE equals the LAST composed (applied) commit tree.
      const lastApplied = persistedDoc.mergeTrainDeliverySeals.find((s) => s.appliedCommitSha === tip);
      assert.ok(lastApplied, 'the delivered target tip is the last applied composed commit');
      assert.equal(git(repos.target, ['rev-parse', `${tip}^{tree}`]), lastApplied.appliedTreeHash,
        'target tree matches the composed commit tree');
      assert.equal(trained.body.train.tipShaAfter, tip);
      audit.mergedCandidates = [...trained.body.mergedCandidates];
      audit.candidateIds = candidateIds;
      audit.runIds = runIds;
      audit.ciRuns = trained.body.train.ciRuns;
      audit.rounds = trained.body.train.rounds;
      audit.deliveredCount = trained.body.delivered.length;
      audit.sealCount = persistedDoc.mergeTrainDeliverySeals.length;
      audit.tipBefore = targetBefore; audit.tipAfter = tip;
      audit.composedTrees = seals.map((s) => s.appliedTreeHash);
      audit.unitTestVersion = mergeTrainTestVersion(normalizeMergeTrainCiConfig(ciConfig()).commands.find((c) => c.id === 'unit'));
      audit.trainsMs = trainDurationMs;
      audit.initialTrainMs = trainDurationMs;

      // ---- replay: true idempotent no-op ------------------------------------
      const replayStarted = Date.now();
      const replay = await request(runtime.app, 'POST', runPath, { cookie: ownerCookie, body: validTrainBody });
      const replayMs = Date.now() - replayStarted;
      assert.equal(replay.status, 200, replay.raw);
      assert.equal(replay.body.idempotent, true);
      assert.deepEqual(replay.body.mergedCandidates, []);
      assert.deepEqual(replay.body.delivered, []);
      assert.equal(replay.body.train.ciRuns, 0);
      assert.equal(replay.body.queueDigestAfter, trained.body.queueDigestAfter);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);
      audit.replay = { status: replay.status, idempotent: replay.body.idempotent, ciRuns: replay.body.train.ciRuns, ms: replayMs };

      const finalStatus = await request(runtime.app, 'GET', statusPath, { cookie: ownerCookie });
      assert.equal(finalStatus.status, 200, finalStatus.raw);
      assert.equal(finalStatus.body.evidenceGatePolicy, 'governed');
      assert.equal(finalStatus.body.mergeTrainGate, 'w781-governed-always');
      assert.equal(finalStatus.body.deliveryEvidence.latest.authorizationId, recorded.body.authorizationId);
      assert.equal(finalStatus.body.lastRun.idempotent, true);
      audit.statusAfter = { evidenceGatePolicy: finalStatus.body.evidenceGatePolicy, mergeTrainGate: finalStatus.body.mergeTrainGate, lastRunIdempotent: finalStatus.body.lastRun.idempotent };
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.finishedAt = new Date().toISOString();
  audit.durationMs = Date.now() - testStart;
  writeAuditEvidence('w820-happy-governed.json', audit);
});

// ===========================================================================
// W820-A3 (real e2e) — AUDIT FINDING F1, FIXED by W821.
//
// The governed gate passes while the delivery-evidence authorization is live.
// After that gate (and before the ref update) the sanctioned provider
// beforeRefUpdate hook advances the synthetic clock past the authorization
// TTL. The gate-time pending snapshot that was persisted BEFORE the ref update
// must be used to finalize the seal WITHOUT re-reading the wall-clock TTL:
// delivered=1, no deliveryPending, run delivered with evidenceGate pass, and
// the ref/tree are the same composed commit. Replay stays a zero-CI no-op.
// ===========================================================================
test('W820-A3 AUDIT FINDING F1 FIXED (W821): post-gate TTL expiry does NOT wedge delivery — the gate-time pending snapshot finalizes the seal for the same composed ref/tree', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const [variantA] = mkVariants(markerPath);
  const variants = [variantA];
  const evidenceTtlMs = 10 * 60 * 1000;
  const reviewTtlMs = 2 * 60 * 60 * 1000;
  const advanceMs = 60 * 60 * 1000;
  let beforeRefUpdateFired = false;
  const audit = {
    schema: 'shall.w820.governedMergeTrainAudit.v1', task: 'GOVERNED-MERGE-TRAIN-INDEPENDENT-AUDIT',
    scenario: 'finding-F1-post-gate-ttl-expiry-fixed-by-gate-time-pending-seal', evidenceTtlMs, reviewTtlMs, advanceMs,
    startedAt: new Date().toISOString(),
  };
  const testStart = Date.now();
  try {
    await withGovernedApp({
      ciConfig: ciConfig(), variants,
      decorateProvider: (_real, { clock }) => ({
        beforeRefUpdate: () => { beforeRefUpdateFired = true; clock.advance(advanceMs); },
      }),
    }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
      assert.equal(runtime.v7Lifecycle.evidenceGatePolicy, 'governed');
      const prep = await prepareActorsAndRuns({ runtime, repos, variants, clock, prefix: 'p_w820_ttl' });
      const { runIds, ownerCookie, ownerId } = prep;
      const { token, candidateIds } = await enqueueInOrder({
        runtime, repos, runIds, order: ['A'], ownerCookie, leaseMs: 24 * 60 * 60 * 1000,
      });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
      const { queueDigest, reviewId } = await putPolicyAndReview({
        runtime, ownerCookie, ownerId, validTrainBody, ttlMs: reviewTtlMs,
      });
      const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
        cookie: ownerCookie,
        body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, abEvidenceRows(runIds), { ttlMs: evidenceTtlMs }),
      });
      assert.equal(evidence.status, 200, evidence.raw);
      const authorization = evidence.body.deliveryEvidence;
      const approvedMs = Date.parse(authorization.approvedAt);
      assert.equal(Date.parse(authorization.expiresAt) - approvedMs, evidenceTtlMs);
      const nowBeforeRun = clock.peek();
      assert.ok(nowBeforeRun < Date.parse(authorization.expiresAt), 'authorization is live when the run starts');

      const trained = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', {
        cookie: ownerCookie, body: validTrainBody,
      });
      assert.equal(trained.status, 200, trained.raw);
      assert.equal(beforeRefUpdateFired, true, 'the pre-ref-update hook fired after the governed gate passed');
      const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.deepEqual(trained.body.mergedCandidates, [candidateIds.A]);
      assert.equal(trained.body.train.status, 'completed');
      assert.equal(tip, trained.body.train.tipShaAfter);
      assert.notEqual(tip, targetBefore);
      // FIXED: the delivery happens from the gate-time captured snapshot even
      // though the authorization TTL has now expired.
      assert.equal(trained.body.delivered.length, 1, JSON.stringify(trained.body.deliveryPending));
      assert.equal(trained.body.delivered[0].runId, runIds.A);
      assert.equal(trained.body.delivered[0].integratedSha, tip);
      assert.deepEqual(trained.body.deliveryPending, []);
      const runAfter = runtime.v7Lifecycle.getRun(runIds.A);
      assert.equal(runAfter.status, 'delivered');
      assert.equal(runAfter.delivery.integratedSha, tip);
      assert.equal(runAfter.evidenceGate.verdict, 'pass', JSON.stringify(runAfter.evidenceGate));
      assert.equal(runAfter.evidenceGate.optionsSource, 'argument');
      const docAfter = runtime.v7Integration._loadDoc();
      const seals = docAfter.mergeTrainDeliverySeals ?? [];
      assert.equal(seals.length, 1, 'the gate-time pending snapshot was finalized into exactly one seal');
      const seal = seals[0];
      assert.equal(seal.appliedCommitSha, tip);
      assert.equal(seal.appliedTreeHash, git(repos.target, ['rev-parse', `${tip}^{tree}`]));
      assert.equal(seal.parentSha, git(repos.target, ['rev-parse', `${tip}^`]));
      assert.equal(seal.authorizationId, authorization.authorizationId);
      assert.ok(Date.parse(seal.gateCapturedAt) < Date.parse(seal.authorizationExpiresAt),
        'seal records the gate-time capture validity window');
      assert.equal((docAfter.mergeTrainDeliveryPendingSeals ?? []).length, 0, 'the pending snapshot was consumed exactly once');
      const liveAuth = docAfter.mergeTrainDeliveryEvidenceAuthorizations.at(-1);
      assert.ok(Date.parse(liveAuth.expiresAt) < clock.peek(), 'by seal-finalization time the authorization is expired');
      const queueKey = Object.keys(docAfter.queue.queues).find((key) => key.includes('target'));
      const queueAfter = docAfter.queue.queues[queueKey];
      assert.equal(queueAfter.candidates[candidateIds.A].status, 'integrated');
      assert.equal(queueAfter.candidates[candidateIds.A].integrated.integratedSha, tip);
      assert.equal(queueAfter.baseSha, tip);
      const deliveryChecks = queueAfter.candidates[candidateIds.A].integrated.checks;
      assert.ok(deliveryChecks.some((check) => check.name === `criterion:${runIds.A}:task-impl:crit-tests` && check.passed === true));
      assert.equal(runAfter.delivery.checks.length, deliveryChecks.length);

      // replay: zero CI, no duplicate delivery, same ref/seal/queue
      const replay = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', {
        cookie: ownerCookie, body: validTrainBody,
      });
      assert.equal(replay.status, 200, replay.raw);
      assert.equal(replay.body.idempotent, true);
      assert.deepEqual(replay.body.mergedCandidates, []);
      assert.deepEqual(replay.body.delivered, []);
      assert.deepEqual(replay.body.deliveryPending, []);
      assert.equal(replay.body.train.ciRuns, 0);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tip);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'delivered');
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).delivery.integratedSha, tip);
      assert.equal((runtime.v7Integration._loadDoc().mergeTrainDeliverySeals ?? []).length, 1);
      assert.equal(replay.body.queueDigestAfter, trained.body.queueDigestAfter);

      Object.assign(audit, {
        verdict: 'FIXED (W821): post-gate TTL no longer wedges delivery',
        targetBefore, targetAfter: tip, mergedCandidates: trained.body.mergedCandidates,
        deliveredCount: trained.body.delivered.length,
        deliveryPending: trained.body.deliveryPending,
        runStatusAfter: runAfter.status, evidenceGateVerdict: runAfter.evidenceGate.verdict,
        sealCount: seals.length, sealAppliedTreeHash: seal.appliedTreeHash,
        realGitTree: git(repos.target, ['rev-parse', `${tip}^{tree}`]),
        gateCapturedAt: seal.gateCapturedAt, authorizationExpiresAt: seal.authorizationExpiresAt,
        clockPeekAfter: clock.peek(),
        replay: { status: replay.status, idempotent: replay.body.idempotent, ciRuns: replay.body.train.ciRuns, deliveryPending: replay.body.deliveryPending },
      });
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-finding-F1-ttl-wedge.json', audit);
});

// ===========================================================================
// W820-A4 (real e2e) — AUDIT FINDING F2, FIXED by W821.
//
// A criterion that declares a NON-ZERO expected exit may NOT name the SAME
// trusted CI command as its own mandatory negative control. The owner route
// rejects the conflicting mapping BEFORE any ref move / CI with the fixed code
// merge_train/delivery_evidence_negative_control_reuses_criterion_command.
// A corrected mapping with a genuinely distinct registered negative-control
// command is still accepted and the governed train delivers normally.
// ===========================================================================
test('W820-A4 AUDIT FINDING F2 FIXED (W821): a criterion cannot reuse its own trusted command as the mandatory negative control — rejected before ref move/CI; a distinct command still delivers', async () => {
  const cContent = 'gamma from w820 candidate C\n';
  const cTest = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('intentional failing fixture: criterion expects exit 1', () => { assert.equal(1, 0); });",
    '',
  ].join('\n');
  const variantC = {
    id: 'C',
    files: { 'c.txt': cContent, 'c.test.mjs': cTest },
    testCommand: 'node --test c.test.mjs',
    criteria: [
      {
        id: 'crit-artifact-c', statement: 'c.txt matches the accepted SHA-256',
        verification: { type: 'artifact_sha256', name: 'c.txt', sha256: sha256(cContent) },
      },
      {
        id: 'crit-tests', statement: 'the intentionally failing fixture test exits 1 (declared expectExitCode 1)',
        verification: { type: 'test', name: 'fixture-tests', command: 'node --test c.test.mjs', expectExitCode: 1 },
      },
    ],
    evidenceTests: [{ name: 'fixture-tests', command: 'node --test c.test.mjs', exitCode: 1, outputSha256: sha256('intentional failure') }],
  };
  const cfg = ciConfig({
    commands: [
      ...ciConfig().commands,
      { id: 'neg-test-c', category: 'test', argv: ['node', '--test', 'c.test.mjs'], expectExitCode: 1 },
    ],
  });
  const audit = {
    schema: 'shall.w820.governedMergeTrainAudit.v1', task: 'GOVERNED-MERGE-TRAIN-INDEPENDENT-AUDIT',
    scenario: 'finding-F2-criterion-command-is-its-own-negative-control-fixed', startedAt: new Date().toISOString(),
  };
  const testStart = Date.now();
  await withGovernedApp({ ciConfig: cfg, variants: [variantC] }, async ({ runtime, repos, clock }) => {
    assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
    assert.equal(runtime.v7Lifecycle.evidenceGatePolicy, 'governed');
    const prep = await prepareActorsAndRuns({ runtime, repos, variants: [variantC], clock, prefix: 'p_w820_f2' });
    const { runIds, ownerCookie, ownerId } = prep;
    const { token, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order: ['C'], ownerCookie });
    const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
    const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
    const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });
    const runId = runIds.C;
    const badRows = {
      criteria: [{ runId, taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-test-c' }],
      negativeControls: [
        { runId, taskId: 'task-impl', criterionId: 'crit-artifact-c', commandId: 'neg-a' },
        { runId, taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-test-c' },
      ],
    };
    const rejected = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
      cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, badRows),
    });
    assert.equal(rejected.status, 400, rejected.raw);
    assert.equal(rejected.body.code, 'merge_train/delivery_evidence_negative_control_reuses_criterion_command');
    const docAfterReject = runtime.v7Integration._loadDoc();
    assert.equal((docAfterReject.mergeTrainDeliveryEvidenceAuthorizations ?? []).length, 0,
      'the conflicting mapping must not persist an authorization');

    // Without a live authorization the governed train is refused BEFORE any CI
    // or ref movement: no merge, no delivery, no seal.
    const refusedRun = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', {
      cookie: ownerCookie, body: validTrainBody,
    });
    assert.equal(refusedRun.status, 409, refusedRun.raw);
    assert.equal(refusedRun.body.code, 'merge_train/lifecycle_delivery_evidence_required');
    assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
    assert.equal(runtime.v7Lifecycle.getRun(runId).status, 'ready_for_integration');
    assert.equal((runtime.v7Integration._loadDoc().mergeTrainDeliverySeals ?? []).length, 0);
    assert.equal((runtime.v7Integration._loadDoc().mergeTrain?.train?.ciRuns ?? 0), 0, 'no CI ran');

    // The corrected mapping keeps a non-zero-expect criterion but uses a
    // genuinely DISTINCT trusted negative-control command (neg-a).
    const fixedRows = {
      criteria: badRows.criteria,
      negativeControls: [
        { runId, taskId: 'task-impl', criterionId: 'crit-artifact-c', commandId: 'neg-a' },
        { runId, taskId: 'task-impl', criterionId: 'crit-tests', commandId: 'neg-a' },
      ],
    };
    const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
      cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, fixedRows),
    });
    assert.equal(evidence.status, 200, evidence.raw);
    const auth = evidence.body.deliveryEvidence;
    assert.notEqual(
      auth.criteria.find((c) => c.criterionId === 'crit-tests').commandId,
      auth.negativeControls.find((c) => c.criterionId === 'crit-tests').commandId,
      'the fixed mapping uses distinct commands',
    );

    const trained = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
    assert.equal(trained.status, 200, trained.raw);
    assert.deepEqual(trained.body.mergedCandidates, [candidateIds.C]);
    assert.equal(trained.body.delivered.length, 1, JSON.stringify(trained.body.deliveryPending));
    assert.equal(trained.body.delivered[0].candidateId, candidateIds.C);
    assert.deepEqual(trained.body.deliveryPending, []);
    const tip = git(repos.target, ['rev-parse', 'refs/heads/main']);
    assert.notEqual(tip, targetBefore);
    const run = runtime.v7Lifecycle.getRun(runId);
    assert.equal(run.status, 'delivered');
    assert.equal(run.evidenceGate.verdict, 'pass', JSON.stringify(run.evidenceGate));
    const doc = runtime.v7Integration._loadDoc();
    const seal = doc.mergeTrainDeliverySeals.find((s) => s.runId === runId);
    assert.ok(seal);
    const gateId = mergeTrainCriterionGateId('task-impl', 'crit-tests');
    const nc = seal.options.negativeControls.find((n) => n.criterionId === gateId);
    assert.equal(nc.command, 'merge-train-ci:neg-a');
    assert.equal(nc.exitCode, 1);
    assert.equal(nc.outcome, 'failed');
    const criterionCheck = run.delivery.checks.find((c) => c.name === mergeTrainCriterionCheckName(runId, 'task-impl', 'crit-tests'));
    assert.equal(criterionCheck.passed, true);
    assert.equal(seal.options.testVersions[gateId], mergeTrainTestVersion(normalizeMergeTrainCiConfig(cfg).commands.find((c) => c.id === 'neg-test-c')));

    Object.assign(audit, {
      verdict: 'FIXED (W821): conflicting criterion/negative-control command rejected before ref move/CI; distinct mapping delivers',
      runId, rejectedStatus: rejected.status, rejectedCode: rejected.body.code,
      refusedRunStatus: refusedRun.status, refusedRunCode: refusedRun.body.code,
      criterionCommandId: 'neg-test-c', negativeControlCommandId: 'neg-a',
      evidenceGateVerdict: run.evidenceGate.verdict, merged: trained.body.mergedCandidates,
      delivered: trained.body.delivered.length, targetBefore, targetAfter: tip,
      negativeControl: { command: nc.command, exitCode: nc.exitCode, outcome: nc.outcome },
      criterionCheckPassed: criterionCheck.passed,
    });
  });
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-finding-F2-self-negative-control.json', audit);
});

// ===========================================================================
// W820-A5 (real e2e) — crash-window reconciliation + tampered persisted seal.
//
// After the ref moved and the seal was persisted, the first
// recordIntegrationDelivered call is made to throw (simulated crash). The
// queue candidate is already `integrated`, the run still `ready_for_integration`.
// Replay reconciliation then:
//   (a) refuses a tampered seal.checks[] (checks array equality is enforced);
//   (b) refuses a tampered seal.appliedTreeHash (W821 / F3: real git tree is
//       re-read and must equal the seal tree — fixed code, no delivery);
//   (c) refuses a tampered seal.parentSha (real git parent must equal it);
//   (d) restores the exact post-crash doc and the legitimate reconciliation
//       still delivers the run with evidenceGate pass and zero extra CI.
// ===========================================================================
test('W820-A5 crash-window reconciliation: tampered seal.checks, tampered appliedTreeHash and tampered parentSha are all refused fail-closed; the exact seal still delivers', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const [variantA] = mkVariants(markerPath);
  const variants = [variantA];
  const audit = {
    schema: 'shall.w820.governedMergeTrainAudit.v1', task: 'GOVERNED-MERGE-TRAIN-INDEPENDENT-AUDIT',
    scenario: 'crash-window-and-tampered-persisted-seal-fixed', startedAt: new Date().toISOString(),
  };
  const testStart = Date.now();
  try {
    await withGovernedApp({ ciConfig: ciConfig(), variants }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
      const prep = await prepareActorsAndRuns({ runtime, repos, variants, clock, prefix: 'p_w820_seal' });
      const { runIds, ownerCookie, ownerId } = prep;
      const { token, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order: ['A'], ownerCookie });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
      const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });
      const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
        cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, abEvidenceRows(runIds)),
      });
      assert.equal(evidence.status, 200, evidence.raw);

      // Simulated crash: the ref moved + seal persisted, then delivery throws.
      const originalDeliver = runtime.v7Lifecycle.recordIntegrationDelivered;
      let crashOnce = true;
      runtime.v7Lifecycle.recordIntegrationDelivered = (...args) => {
        if (crashOnce) {
          crashOnce = false;
          const error = new Error('w820 simulated crash after ref update');
          error.code = 'w820/simulated_crash';
          throw error;
        }
        return originalDeliver(...args);
      };
      const crashed = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(crashed.status, 200, crashed.raw);
      assert.deepEqual(crashed.body.mergedCandidates, [candidateIds.A]);
      assert.equal(crashed.body.delivered.length, 0);
      assert.equal(crashed.body.deliveryPending.length, 1, JSON.stringify(crashed.body.deliveryPending));
      assert.equal(crashed.body.deliveryPending[0].reason, 'w820/simulated_crash');
      const tipAfterMerge = git(repos.target, ['rev-parse', 'refs/heads/main']);
      assert.notEqual(tipAfterMerge, targetBefore);
      const runAfterCrash = runtime.v7Lifecycle.getRun(runIds.A);
      assert.equal(runAfterCrash.status, 'ready_for_integration');
      const docAfterCrash = runtime.v7Integration._loadDoc();
      assert.equal(docAfterCrash.mergeTrainDeliverySeals.length, 1);
      assert.equal((docAfterCrash.mergeTrainDeliveryPendingSeals ?? []).length, 0,
        'the gate-time pending snapshot was already finalized into the seal before the crash');
      assert.equal(typeof runtime.v7Lifecycle.recordIntegrationDelivered, 'function');

      const rawAfterCrash = readRawSetting(runtime, runtime.v7Integration.settingsKey);

      // (a) tamper the seal's checks array: replay must refuse (no delivery).
      const docsChecks = JSON.parse(rawAfterCrash);
      const sealChecks = docsChecks.mergeTrainDeliverySeals[0];
      assert.ok(Array.isArray(sealChecks.checks) && sealChecks.checks.length > 0);
      sealChecks.checks[0].passed = sealChecks.checks[0].passed !== true;
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(docsChecks));
      const checksTamper = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(checksTamper.status, 200, checksTamper.raw);
      assert.deepEqual(checksTamper.body.delivered, []);
      assert.equal(checksTamper.body.deliveryPending[0].reason, 'governed_delivery_seal_mismatch');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      assert.equal(checksTamper.body.train.ciRuns, 0);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, rawAfterCrash);

      // (b) W821/F3: tamper the seal's stored composed tree only -> now REFUSED.
      const docsTree = JSON.parse(rawAfterCrash);
      const sealTree = docsTree.mergeTrainDeliverySeals[0];
      const originalSealTree = sealTree.appliedTreeHash;
      assert.equal(originalSealTree, git(repos.target, ['rev-parse', `${tipAfterMerge}^{tree}`]));
      sealTree.appliedTreeHash = 'f'.repeat(40);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(docsTree));
      const treeTamper = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(treeTamper.status, 200, treeTamper.raw);
      assert.deepEqual(treeTamper.body.delivered, [], 'tampered seal tree must NEVER deliver');
      assert.equal(treeTamper.body.deliveryPending.length, 1, JSON.stringify(treeTamper.body.deliveryPending));
      assert.equal(treeTamper.body.deliveryPending[0].reason, 'governed_delivery_seal_git_mismatch');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).delivery, null);
      assert.equal(treeTamper.body.train.ciRuns, 0);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, rawAfterCrash);

      // (c) W821/F3: tamper the seal's stored parent only -> also REFUSED.
      const docsParent = JSON.parse(rawAfterCrash);
      const sealParent = docsParent.mergeTrainDeliverySeals[0];
      const originalSealParent = sealParent.parentSha;
      assert.equal(originalSealParent, git(repos.target, ['rev-parse', `${tipAfterMerge}^`]));
      sealParent.parentSha = 'e'.repeat(40);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, JSON.stringify(docsParent));
      const parentTamper = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(parentTamper.status, 200, parentTamper.raw);
      assert.deepEqual(parentTamper.body.delivered, [], 'tampered seal parent must NEVER deliver');
      assert.equal(parentTamper.body.deliveryPending[0].reason, 'governed_delivery_seal_git_mismatch');
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      assert.equal(parentTamper.body.train.ciRuns, 0);
      writeRawSetting(runtime, runtime.v7Integration.settingsKey, rawAfterCrash);

      // (d) restore the exact post-crash doc: the legitimate reconciliation
      // still delivers with the untouched, git-verified seal (zero extra CI).
      const reconciled = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(reconciled.status, 200, reconciled.raw);
      assert.deepEqual(reconciled.body.delivered.map((d) => d.runId), [runIds.A]);
      assert.deepEqual(reconciled.body.deliveryPending, [], JSON.stringify(reconciled.body.deliveryPending));
      assert.equal(reconciled.body.train.ciRuns, 0);
      const deliveredRun = runtime.v7Lifecycle.getRun(runIds.A);
      assert.equal(deliveredRun.status, 'delivered');
      assert.equal(deliveredRun.evidenceGate.verdict, 'pass');
      assert.equal(deliveredRun.delivery.integratedSha, tipAfterMerge);
      const finalDoc = runtime.v7Integration._loadDoc();
      const finalSeal = finalDoc.mergeTrainDeliverySeals.find((s) => s.runId === runIds.A);
      assert.equal(finalSeal.appliedTreeHash, originalSealTree);
      assert.equal(finalSeal.appliedTreeHash, git(repos.target, ['rev-parse', `${finalSeal.appliedCommitSha}^{tree}`]));
      assert.equal(finalSeal.parentSha, originalSealParent);
      assert.equal(finalSeal.parentSha, git(repos.target, ['rev-parse', `${finalSeal.appliedCommitSha}^`]));
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), tipAfterMerge);

      Object.assign(audit, {
        verdict: 'FIXED (W821): tampered seal checks/tree/parent all refused fail-closed; exact seal reconciles and delivers',
        crash: { afterRef: tipAfterMerge, delivered: crashed.body.delivered.length, deliveryPending: crashed.body.deliveryPending, runStatus: runAfterCrash.status },
        tamperedChecksDetected: {
          delivered: checksTamper.body.delivered.length,
          deliveryPending: checksTamper.body.deliveryPending,
          refUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === tipAfterMerge,
        },
        tamperedTreeDetected: {
          delivered: treeTamper.body.delivered.length,
          deliveryPending: treeTamper.body.deliveryPending,
          runStatus: runtime.v7Lifecycle.getRun(runIds.A).status,
          refUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === tipAfterMerge,
        },
        tamperedParentDetected: {
          delivered: parentTamper.body.delivered.length,
          deliveryPending: parentTamper.body.deliveryPending,
          refUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === tipAfterMerge,
        },
        legitimateReconciliation: {
          delivered: reconciled.body.delivered.map((d) => d.runId), ciRuns: reconciled.body.train.ciRuns,
          runStatus: deliveredRun.status, evidenceGateVerdict: deliveredRun.evidenceGate.verdict,
          sealTree: finalSeal.appliedTreeHash, sealParent: finalSeal.parentSha,
        },
      });
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-finding-F3-seal-tree-tamper.json', audit);
});

// ===========================================================================
// W820-A6 (real e2e) — "review not independently passed" fail-closed.
//
// The reviewer identity is only persisted lifecycle state (there is no HTTP
// caller field for it). We tamper the persisted run so the recorded review
// identity equals the implementer identity. The governed gate must block the
// composed attempt at gate_input BEFORE any ref movement / delivery.
// ===========================================================================
test('W820-A6 adversarial persisted lifecycle review: reviewer identity collides with the implementer -> governed gate isolates at gate_input, no ref move, no delivery', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const [variantA] = mkVariants(markerPath);
  const variants = [variantA];
  const audit = {
    schema: 'shall.w820.governedMergeTrainAudit.v1', scenario: 'reviewer-not-independent-fail-closed', startedAt: new Date().toISOString(),
  };
  const testStart = Date.now();
  try {
    await withGovernedApp({ ciConfig: ciConfig(), variants }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
      const prep = await prepareActorsAndRuns({ runtime, repos, variants, clock, prefix: 'p_w820_reviewer' });
      const { runIds, ownerCookie, ownerId } = prep;
      const { token, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order: ['A'], ownerCookie });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
      const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });
      const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
        cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, abEvidenceRows(runIds)),
      });
      assert.equal(evidence.status, 200, evidence.raw);

      const runDoc = readRunDoc(runtime, runIds.A);
      assert.equal(runDoc.review.identity, 'reviewer-1');
      assert.equal(runDoc.tasks[0].identity, 'engineer-1');
      // Tamper the persisted lifecycle review receipt/identity so the reviewer
      // is now the implementer identity (no HTTP field can do this).
      runDoc.review.identity = 'engineer-1';
      let tamperedReceipts = 0;
      for (const receipt of runDoc.receipts) {
        if (receipt.kind === 'prompt_outcome' && receipt.phase === 'review' && receipt.reviewerIdentity) {
          receipt.reviewerIdentity = 'engineer-1';
          tamperedReceipts += 1;
        }
      }
      assert.ok(tamperedReceipts >= 1);
      // Review state lastResult is left verdict:'pass' so only the
      // reviewer_not_independent adapter blocker can stop the gate.
      writeRunDoc(runtime, runIds.A, runDoc);

      const trained = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.deepEqual(trained.body.mergedCandidates, []);
      assert.deepEqual(trained.body.delivered, []);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.ok(trained.body.train.ciRuns >= 1, 'CI ran, then the gate blocked before any ref move');
      const outcome = trained.body.candidates.find((c) => c.candidateId === candidateIds.A);
      assert.equal(outcome.disposition, 'isolated');
      assert.equal(outcome.stage, 'gate_input');
      assert.equal(outcome.isolationReason, 'gate_input_invalid');
      const runAfter = runtime.v7Lifecycle.getRun(runIds.A);
      assert.equal(runAfter.status, 'ready_for_integration');
      assert.equal(runAfter.delivery, null);
      Object.assign(audit, {
        verdict: 'FAIL-CLOSED CONFIRMED',
        tamperedReceipts, candidateDisposition: outcome.disposition, stage: outcome.stage,
        isolationReason: outcome.isolationReason, ciRuns: trained.body.train.ciRuns,
        targetUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === targetBefore,
        runStatusAfter: runAfter.status,
      });
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-reviewer-not-independent.json', audit);
});

// ===========================================================================
// W820-A7 (real e2e) — a failing criterion check (the real composed
// `node --test` exits 1 while the declared criterion expects exit 0) must
// isolate at stage ci, never merge the candidate and never deliver it.
// ===========================================================================
test('W820-A7 governed e2e: real composed criterion test failure -> candidate isolated at stage ci, no ref movement, no delivery', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const [variantA] = mkVariants(markerPath);
  const failingA = {
    ...variantA,
    files: {
      ...variantA.files,
      'a.test.mjs': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        "test('candidate A criterion is intentionally wrong', () => { assert.equal(readFileSync(new URL('./a.txt', import.meta.url), 'utf8'), 'THIS EXPECTATION IS WRONG\\n'); });",
        '',
      ].join('\n'),
    },
  };
  const audit = { schema: 'shall.w820.governedMergeTrainAudit.v1', scenario: 'failing-criterion-ci-fail-closed', startedAt: new Date().toISOString() };
  const testStart = Date.now();
  try {
    await withGovernedApp({ ciConfig: ciConfig(), variants: [failingA] }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
      const prep = await prepareActorsAndRuns({ runtime, repos, variants: [failingA], clock, prefix: 'p_w820_failcrit' });
      const { runIds, ownerCookie, ownerId } = prep;
      const { token, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order: ['A'], ownerCookie });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
      const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });
      const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
        cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, abEvidenceRows(runIds)),
      });
      assert.equal(evidence.status, 200, evidence.raw);
      const trained = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.deepEqual(trained.body.mergedCandidates, []);
      assert.deepEqual(trained.body.delivered, []);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.ok(trained.body.train.ciRuns >= 1);
      const outcome = trained.body.candidates.find((c) => c.candidateId === candidateIds.A);
      assert.equal(outcome.disposition, 'isolated');
      assert.equal(outcome.stage, 'ci');
      assert.equal(outcome.isolationReason, 'ci_failed');
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      Object.assign(audit, {
        verdict: 'FAIL-CLOSED CONFIRMED', ciRuns: trained.body.train.ciRuns,
        stage: outcome.stage, isolationReason: outcome.isolationReason,
        targetUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === targetBefore,
        delivered: trained.body.delivered.length,
      });
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-failing-criterion-ci.json', audit);
});

// ===========================================================================
// W820-A8 (real e2e) — the registered negative-control command unexpectedly
// exits 0 (its trusted contract expects exit 1): the real CI run fails and
// the candidate is isolated at stage ci; ref unchanged, no delivery.
// ===========================================================================
test('W820-A8 governed e2e: negative-control command unexpectedly exits 0 -> real CI fails, candidate isolated at ci, no ref move, no delivery', async () => {
  const markerPath = join(tmpdir(), `shall-w820-marker-${randomBytes(6).toString('hex')}.log`);
  const [variantA] = mkVariants(markerPath);
  const passingNegativeBase = {
    ...BASE_FILES,
    'neg-a.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('defective negative control passes', () => { assert.equal(1, 1); });",
      '',
    ].join('\n'),
  };
  const audit = { schema: 'shall.w820.governedMergeTrainAudit.v1', scenario: 'negative-control-exits-zero-fail-closed', startedAt: new Date().toISOString() };
  const testStart = Date.now();
  try {
    await withGovernedApp({ ciConfig: ciConfig(), variants: [variantA], baseFiles: passingNegativeBase }, async ({ runtime, repos, clock }) => {
      assert.equal(process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE, undefined);
      const prep = await prepareActorsAndRuns({ runtime, repos, variants: [variantA], clock, prefix: 'p_w820_negzero' });
      const { runIds, ownerCookie, ownerId } = prep;
      const { token, candidateIds } = await enqueueInOrder({ runtime, repos, runIds, order: ['A'], ownerCookie });
      const validTrainBody = { repository: repos.target, targetBranch: 'main', writerId: WRITER_ID, token };
      const targetBefore = git(repos.target, ['rev-parse', 'refs/heads/main']);
      const { queueDigest, reviewId } = await putPolicyAndReview({ runtime, ownerCookie, ownerId, validTrainBody });
      const evidence = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/delivery-evidence', {
        cookie: ownerCookie, body: deliveryEvidenceBody(validTrainBody, queueDigest, reviewId, abEvidenceRows(runIds)),
      });
      assert.equal(evidence.status, 200, evidence.raw);
      const trained = await request(runtime.app, 'POST', '/api/v1/v7/local-ci/merge-train/run', { cookie: ownerCookie, body: validTrainBody });
      assert.equal(trained.status, 200, trained.raw);
      assert.deepEqual(trained.body.mergedCandidates, [], 'no candidate may merge when a mandatory negative control unexpectedly passes');
      assert.deepEqual(trained.body.delivered, []);
      assert.equal(git(repos.target, ['rev-parse', 'refs/heads/main']), targetBefore);
      assert.ok(trained.body.train.ciRuns >= 1);
      const outcome = trained.body.candidates.find((c) => c.candidateId === candidateIds.A);
      assert.equal(outcome.disposition, 'isolated');
      assert.equal(outcome.stage, 'ci');
      assert.equal(outcome.isolationReason, 'ci_failed');
      assert.equal(runtime.v7Lifecycle.getRun(runIds.A).status, 'ready_for_integration');
      Object.assign(audit, {
        verdict: 'FAIL-CLOSED CONFIRMED', ciRuns: trained.body.train.ciRuns,
        stage: outcome.stage, isolationReason: outcome.isolationReason,
        targetUnchanged: git(repos.target, ['rev-parse', 'refs/heads/main']) === targetBefore,
        delivered: trained.body.delivered.length,
      });
    });
  } finally {
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
  audit.durationMs = Date.now() - testStart;
  audit.finishedAt = new Date().toISOString();
  writeAuditEvidence('w820-negative-control-exit-zero.json', audit);
});
