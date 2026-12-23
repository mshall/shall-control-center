// V7.1 P0-03 + P0-11 — owner boundary sinks that were previously unwrapped.
//
// Every test runs a temp SQLite FILE through all 68 migrations, a temp dataDir,
// the gated loopback IdP owner (+ a signed-in non-owner where relevant), a
// fixed clock, temp repair/capture/backup fixtures and synthetic plugin
// fixtures. No live provider, network target, owner data or secret is used.
//
// SHALL_V7_BOUNDARY_FACADE / createApp v7BoundaryFacade is the switch:
//   * OFF (default): the existing routes are unchanged and form no boundary
//     state row and no v7.boundary.sink audit row;
//   * ON: permission proposal decide / grant create / grant revoke / revoke-all,
//     safe repair apply, explicit capture actions, plugin action + connection
//     begin/callback/disconnect/default, backup restore commit + retention
//     apply all pass the SAME facade final policy gate (exact-digest approval
//     consumed once, one classification snapshot, claims) and, for remote
//     destinations, egress's shared final gate BEFORE the effect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync,
  openSync, ftruncateSync, writeSync, closeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_EXECUTION_POLICY_STATE_KEY,
} from '../src/executionPolicyRuntime.js';
import {
  V7_EGRESS_STATE_KEY,
} from '../src/egressRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import { defineProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { createCredentialVault, createMemoryCredentialStore } from '../../../packages/shall-plugins/src/secure-store-contract.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STRONG_BACKUP_PASSPHRASE = 'synthetic-correct-horse-battery-staple-331';

const CLIENT_ID = '1234567890-w331test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w331-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43331/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const CAPTURE_ORIGIN = 'https://app.example.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3311', email: 'w331-owner@example.invalid', email_verified: true,
  name: 'W331 Owner', picture: 'https://example.invalid/w331-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-3312', email: 'w331-second@example.invalid', email_verified: true,
  name: 'W331 Second', picture: 'https://example.invalid/w331-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined, SHALL_V7_UNIFIED_SPENDING: undefined,
  SHALL_V7_EGRESS_ENFORCEMENT: undefined, SHALL_V7_BOUNDARY_FACADE: undefined,
  SHALL_CAPTURE_ALLOWED_ORIGINS: undefined,
  SHALL_PLUGIN_APPROVED_ROOTS: undefined, SHALL_PLUGIN_APPROVED_CONTEXTS: undefined, SHALL_PLUGIN_APPROVED_ORIGINS: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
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
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, params = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, 'auth start');
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, 'test IdP authorize');
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, 'auth callback');
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w331-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w331-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w331-test-verified-identity' } });
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w331-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W331 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return dir;
}

function writeOversizedLog(path, bytes = 5 * 1024 * 1024 + 2048) {
  const fd = openSync(path, 'wx', 0o600);
  try { ftruncateSync(fd, bytes); writeSync(fd, 'log-body', 0); } finally { closeSync(fd); }
}

function makeRepairRoots(base) {
  const roots = {
    dataDir: join(base, 'repair-data'), backupDir: join(base, 'repair-backups'),
    runDir: join(base, 'repair-run'), logDir: join(base, 'repair-logs'),
    cacheDir: join(base, 'repair-cache'), tempDir: join(base, 'repair-tmp'),
  };
  for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(roots.runDir, 'local-runtime.json'), `${JSON.stringify({ schema: 1, pid: 4242, state: 'running', host: '127.0.0.1' })}\n`);
  writeFileSync(join(roots.runDir, 'local-runtime.lock'), JSON.stringify({ pid: 4243, createdAt: iso(BASE) }));
  writeOversizedLog(join(roots.logDir, 'local-runtime.log'));
  const old = new Date(BASE - 30 * 24 * 60 * 60 * 1000);
  const oldTemp = new Date(BASE - 2 * 24 * 60 * 60 * 1000);
  writeFileSync(join(roots.cacheDir, 'old-cache.bin'), 'old cache bytes');
  utimesSync(join(roots.cacheDir, 'old-cache.bin'), old, old);
  writeFileSync(join(roots.cacheDir, 'fresh-cache.bin'), 'fresh cache bytes');
  writeFileSync(join(roots.tempDir, 'old-scratch.tmp'), 'old temp bytes');
  utimesSync(join(roots.tempDir, 'old-scratch.tmp'), oldTemp, oldTemp);
  writeFileSync(join(roots.tempDir, 'fresh-scratch.tmp'), 'fresh temp bytes');
  writeFileSync(join(roots.dataDir, 'owner-notes.txt'), 'owner data that must not change');
  writeFileSync(join(roots.backupDir, 'owner-backup.bak'), 'pre-existing owner backup');
  return roots;
}

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w331-test', ...extra,
  });
}

async function withSinkHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w331-sinks-'));
      const repo = fixtureRepo();
      const repairRoots = makeRepairRoots(dir);
      const clock = { now: BASE };
      const executionCalls = [];
      const localCalls = [];
      const pluginActionCalls = [];
      const connectionVerifyCalls = [];
      const realGit = createCatalogAdapters().find((adapter) => adapter.id === 'git');
      const gitStub = {
        ...realGit,
        healthCheck: async () => ({ ok: true, data: { available: true, version: 'w331-git-stub' } }),
        execute: async (actionId, params, ctx) => {
          pluginActionCalls.push({ actionId, params, ctx });
          return { ok: true, data: { stub: true, actionId }, meta: {} };
        },
      };
      const adapters = createCatalogAdapters().map((adapter) => (adapter.id === 'git' ? gitStub : adapter));
      const flow = defineProviderFlow({
        providerId: 'w331oauth',
        displayName: 'W331 synthetic OAuth provider',
        authorizationEndpoint: 'https://oauth.w331.invalid/authorize',
        tokenEndpoint: 'https://oauth.w331.invalid/token',
        clientId: 'w331-public-client-id',
        redirectUri: 'http://localhost/api/v1/plugins/connections/w331oauth/callback',
        scopes: { requested: ['read:account'] },
        capabilities: [{ id: 'account.read', title: 'Read the synthetic account', requiresScopes: ['read:account'] }],
      });
      const memoryStore = createMemoryCredentialStore();
      const runtime = createApp({
        dbPath: join(dir, 'w331.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7BoundaryFacade: options.facade === true,
        ...(options.facade === true ? {
          v7PromptCostEstimator: fixedEstimate(60),
          v7EgressRegion: 'test-region',
        } : {}),
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        executionRunner: async (args) => {
          executionCalls.push(args);
          return { output: 'controlled boundary sink reached', exitCode: 0, durationMs: 1 };
        },
        codingModelCall: async (args) => {
          localCalls.push(args);
          return args.chat ? 'W331 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
        },
        repairRoots,
        repairNow: () => new Date(clock.now),
        repairDiagnostics: async () => ({ checks: [] }),
        repairIsPidAlive: () => false,
        captureAllowedOrigins: [CAPTURE_ORIGIN],
        pluginAdapters: adapters,
        pluginConnectionFlows: [flow],
        pluginConnectionVerify: async (input) => {
          connectionVerifyCalls.push(input);
          return {
            identity: { subject: 'w331-fixture-account' },
            grantedScopes: ['read:account'],
            credentials: { accessToken: 'fixture-access-token' },
          };
        },
        pluginConnectionVaultFactory: () => createCredentialVault({ store: memoryStore }),
        v7BackupPassphrase: STRONG_BACKUP_PASSPHRASE,
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);
        const api = async (method, path, body, cookie = owner.cookie) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => api('GET', path, undefined, cookie);
        const post = (path, body, cookie) => api('POST', path, body ?? {}, cookie);
        const put = (path, body, cookie) => api('PUT', path, body ?? {}, cookie);
        const createProject = async (name = 'W331 sink project') => {
          const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name, repoPath: repo });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId: bootstrap.workspaceId };
        };
        const createManualPrompt = async (projectId, promptText = 'Synthetic manual execute prompt for W331.') => {
          const res = await post('/api/v1/prompts', {
            projectId, promptText, mode: 'execute', permissionMode: 'manual',
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          assert.ok(res.body.proposalId, `a manual proposal must be created: ${JSON.stringify(res.body)}`);
          return res.body;
        };
        const addRule = async (effect, extra = {}) => {
          const res = await post('/api/v1/v7/policy/rules', {
            effect, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra,
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.rule;
        };
        const revokeRule = async (policyId) => {
          const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
          assert.equal(res.status, 200, JSON.stringify(res.body));
        };
        const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
          .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
        const boundaryAuditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
        const stateRowCount = (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c;
        try {
          return await run({
            runtime, app, db, bootstrap, owner, clock, dir, repo, repairRoots,
            executionCalls, localCalls, pluginActionCalls, connectionVerifyCalls,
            api, get, post, put, createProject, createManualPrompt, addRule, revokeRule,
            auditRows, boundaryAuditCount, stateRowCount,
          });
        } finally {
          try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
          try { runtime.db.close(); } catch { /* already closed */ }
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      } catch (error) {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        throw error;
      }
    });
  } finally {
    await provider.close();
  }
}

async function installAndEnableGit(h) {
  const manifest = toPluginManifest('git');
  const installed = await h.post('/api/v1/plugins/install', { manifest });
  assert.equal(installed.status, 201, JSON.stringify(installed.body));
  const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
}

async function repairPreview(h) {
  const res = await h.post('/api/v1/repairs/preview', {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(res.body.fingerprint, /^[0-9a-f]{64}$/);
  return res.body.fingerprint;
}

// ===========================================================================
// 1. Flag OFF (default): every touched owner route is unchanged, no boundary
//    state row and no v7.boundary.sink audit row is created.
// ===========================================================================
test('V7.1 boundary sinks: flag OFF leaves permission, capture, repair and plugin routes unchanged and creates no boundary state or audit rows', async () => {
  await withSinkHarness({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive by default');
    const project = await h.createProject();
    const created = await h.createManualPrompt(project.id);
    assert.equal(created.status, 'waiting');
    assert.ok(created.proposalId);
    const decided = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');

    const opt = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));
    const notePath = join(h.repo, 'notes.txt');
    const preview = await h.post('/api/v1/capture/finder/preview', {
      userInitiated: true, workspaceId: h.bootstrap.workspaceId, action: 'review_code', selection: [notePath],
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(typeof preview.body.previewId, 'string');

    const fingerprint = await repairPreview(h);
    const applied = await h.post('/api/v1/repairs/apply', { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W331 Test Owner' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.ok, true);
    assert.equal(applied.body.outcome, 'applied');
    assert.equal(existsSync(join(h.repairRoots.runDir, 'local-runtime.lock')), false);

    await installAndEnableGit(h);
    const action = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(action.status, 200, JSON.stringify(action.body));
    assert.equal(action.body.ok, true);
    assert.equal(h.pluginActionCalls.length, 1, 'the plugin adapter executor ran exactly once');

    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} must not be created when the facade is OFF`);
    }
    assert.equal(h.boundaryAuditCount(), 0, 'no boundary sink audit row when OFF');
    assert.equal(h.executionCalls.length, 0);
  });
});

// ===========================================================================
// 2. Flag ON: the same owner operations are allowed by the default owner
//    policy, effects still happen, and a visible content-free allow audit row
//    carries the normalised operation facts.
// ===========================================================================
test('V7.1 boundary sinks: facade ON allows owner permission, capture, repair and plugin operations and audits each with normalised facts', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'facade is active');
    const project = await h.createProject();
    const created = await h.createManualPrompt(project.id);
    const decided = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');

    const opt = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));
    const notePath = join(h.repo, 'notes.txt');
    const preview = await h.post('/api/v1/capture/finder/preview', {
      userInitiated: true, workspaceId: h.bootstrap.workspaceId, action: 'review_code', selection: [notePath],
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.ok(preview.body.previewId);

    const fingerprint = await repairPreview(h);
    const applied = await h.post('/api/v1/repairs/apply', { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W331 Test Owner' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.ok, true);
    assert.equal(applied.body.outcome, 'applied');
    assert.equal(existsSync(join(h.repairRoots.runDir, 'local-runtime.lock')), false);

    await installAndEnableGit(h);
    const action = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(action.status, 200, JSON.stringify(action.body));
    assert.equal(action.body.ok, true);
    assert.equal(h.pluginActionCalls.length, 1, 'the allowed plugin action still reaches the adapter executor');

    const rows = h.auditRows();
    for (const kind of ['permission_proposal_decide', 'capture_opt_in', 'capture_finder_preview', 'repair_apply', 'plugin_action']) {
      const row = rows.find((entry) => entry.payload.kind === kind && entry.payload.allowed === true);
      assert.ok(row, `expected an allow audit row for ${kind}`);
      assert.equal(row.payload.schema, 'shall.executionBoundary.sink.v1');
      assert.equal(row.payload.decision, 'allow');
      assert.equal(row.payload.action, 'execute');
      assert.equal(row.payload.category, 'execute');
      assert.match(String(row.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
      assert.match(String(row.payload.operationId), /^prompt-run:sink_/);
      assert.ok(row.payload.destination && row.payload.destination.id && row.payload.destination.locality === 'local');
      assert.ok(row.payload.cost && row.payload.cost.basis === 'included');
    }
    const captureRow = rows.find((entry) => entry.payload.kind === 'capture_finder_preview' && entry.payload.allowed === true);
    assert.equal(captureRow.payload.classification, 'confidential', 'capture is a sensitive local-only classification');
    // the audit payload never carries the raw operation body/details text
    assert.equal(JSON.stringify(captureRow.payload).includes('review_code'), false);
    assert.equal(JSON.stringify(action.body).includes('executionBoundary'), false);
    assert.equal(h.executionCalls.length, 0, 'no prompt/provider executor was invoked by these routes');
  });
});

// ===========================================================================
// 3. Deny rules block the permission proposal approve direction / grant create
//    BEFORE any state change, but NOT the safety-reducing grant revoke /
//    revoke-all (W374-F2). The approve direction succeeds after rule revoke.
// ===========================================================================
test('V7.1 boundary sinks: a deny rule blocks permission proposal approve_once and grant create before effect, but safety-reducing grant revoke / revoke-all still succeed (W374-F2); revoking the rule restores approve', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const created = await h.createManualPrompt(project.id);
    const grantRes = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(grantRes.status, 201, JSON.stringify(grantRes.body));
    const grantId = grantRes.body.id;
    const secondGrantRes = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(secondGrantRes.status, 201, JSON.stringify(secondGrantRes.body));

    await h.addRule('deny', { policyId: 'w331-deny-execute' });

    const denied = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.executionBoundary.decision, 'deny');
    assert.equal(denied.body.executionBoundary.allowed, false);
    assert.match(String(denied.body.executionBoundary.operationDigest), /^sha256:[0-9a-f]{64}$/);
    const proposalAfter = await h.get(`/api/v1/permission-proposals/${created.proposalId}`);
    assert.equal(proposalAfter.body.state, 'pending', 'a denied decide must not approve the proposal');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(created.id).status, 'waiting',
      'a denied decide must not queue the prompt');

    const deniedGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(deniedGrant.status, 403, JSON.stringify(deniedGrant.body));
    assert.equal(deniedGrant.body.code, 'policy_denied');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, 2, 'no new grant was written');

    // W374-F2: safety-reducing revokes are never blocked by the execute deny.
    const allowedRevoke = await h.post(`/api/v1/permissions/grants/${grantId}/revoke`, { reason: 'w374-f2 safety revoke under execute-deny' });
    assert.equal(allowedRevoke.status, 200, JSON.stringify(allowedRevoke.body));
    assert.equal(allowedRevoke.body.status, 'revoked');

    const allowedAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w374-f2 safety revoke-all under execute-deny' });
    assert.equal(allowedAll.status, 200, JSON.stringify(allowedAll.body));
    assert.equal(allowedAll.body.revoked, 1);
    const status = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.deepEqual(status.body.activeGrants, [], 'W374-F2: the safety revokes leave no active grant');

    const deniedKinds = new Set(h.auditRows().filter((row) => row.payload.allowed === false).map((row) => row.payload.kind));
    for (const kind of ['permission_proposal_decide', 'permission_grant_create', 'permission_grant_revoke', 'permission_revoke_all']) {
      assert.ok(deniedKinds.has(kind), `expected a deny audit row for ${kind}`);
    }
    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.localCalls.length, 0);

    await h.revokeRule('w331-deny-execute');

    const decided = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');

    const grantAfterLift = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(grantAfterLift.status, 201, JSON.stringify(grantAfterLift.body));
    const revokedAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id });
    assert.equal(revokedAll.status, 200, JSON.stringify(revokedAll.body));
    assert.equal(revokedAll.body.revoked, 1);
  });
});

// ===========================================================================
// 4. Deny rules block the safe repair apply, capture preview and plugin action
//    boundaries BEFORE their executor / service side effect; revoking restores.
// ===========================================================================
test('V7.1 boundary sinks: a deny rule blocks repair apply, capture preview and plugin action before effect with zero executor calls', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const opt = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));
    await installAndEnableGit(h);
    await h.addRule('deny', { policyId: 'w331-deny-all-touched' });

    // --- safe repair apply: preview (read-only) still answers, apply is denied
    const fingerprint = await repairPreview(h);
    const lockPath = join(h.repairRoots.runDir, 'local-runtime.lock');
    const lockBefore = readFileSync(lockPath, 'utf8');
    const deniedApply = await h.post('/api/v1/repairs/apply', { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W331' });
    assert.equal(deniedApply.status, 403, JSON.stringify(deniedApply.body));
    assert.equal(deniedApply.body.code, 'policy_denied');
    assert.equal(deniedApply.body.executionBoundary.kind, 'repair_apply');
    assert.equal(readFileSync(lockPath, 'utf8'), lockBefore, 'denied repair apply left the file untouched');
    assert.equal(existsSync(join(h.repairRoots.dataDir, 'repair-audit.sqlite')), false, 'denied repair apply must not create the repair audit database');

    // --- capture preview denied before any preview is created
    const notePath = join(h.repo, 'notes.txt');
    const previewBody = { userInitiated: true, workspaceId: h.bootstrap.workspaceId, action: 'review_code', selection: [notePath] };
    const deniedPreview = await h.post('/api/v1/capture/finder/preview', previewBody);
    assert.equal(deniedPreview.status, 403, JSON.stringify(deniedPreview.body));
    assert.equal(deniedPreview.body.code, 'policy_denied');
    assert.equal(deniedPreview.body.executionBoundary.kind, 'capture_finder_preview');
    const listed = await h.get(`/api/v1/capture/previews?workspaceId=${h.bootstrap.workspaceId}`);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.equal(listed.body.previews.length, 0, 'denied capture preview created no preview');

    // --- plugin action denied before the adapter executor is invoked
    const deniedAction = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(deniedAction.status, 403, JSON.stringify(deniedAction.body));
    assert.equal(deniedAction.body.code, 'policy_denied');
    assert.equal(deniedAction.body.executionBoundary.kind, 'plugin_action');
    assert.equal(h.pluginActionCalls.length, 0, 'the plugin adapter executor was called zero times on deny');

    for (const kind of ['repair_apply', 'capture_finder_preview', 'plugin_action']) {
      assert.ok(h.auditRows().some((row) => row.payload.kind === kind && row.payload.allowed === false && row.payload.decision === 'deny'),
        `expected a deny audit row for ${kind}`);
    }
    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.localCalls.length, 0);

    await h.revokeRule('w331-deny-all-touched');

    const applied = await h.post('/api/v1/repairs/apply', { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W331' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.outcome, 'applied');
    assert.equal(existsSync(lockPath), false, 'allowed repair apply still removed the stale lock');

    const preview = await h.post('/api/v1/capture/finder/preview', previewBody);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.ok(preview.body.previewId);

    const action = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(action.status, 200, JSON.stringify(action.body));
    assert.equal(action.body.ok, true);
    assert.equal(h.pluginActionCalls.length, 1, 'allowed plugin action reached the adapter exactly once');
  });
});

// ===========================================================================
// 5. requires_approval binds the exact operation digest: approval issued from
//    the denial's operation facts unlocks one effect and is consumed once;
//    expired and wrong-digest approvals are denied with zero effect.
// ===========================================================================
test('V7.1 boundary sinks: requires_approval binds the exact operation digest, is consumed once, and expired/stale approvals are denied', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    await h.addRule('requires_approval', { policyId: 'w331-approval-execute' });

    // ---- exact approval unlocks one owner side effect ----------------------
    const p1 = await h.createManualPrompt(project.id, 'W331 approval-gated manual prompt one.');
    const first = await h.post(`/api/v1/permission-proposals/${p1.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'policy_requires_approval');
    assert.equal(first.body.executionBoundary.decision, 'requires_approval');
    const op = first.body.executionBoundary.operation;
    assert.ok(op && op.operationId && op.details, 'the denial exposes exact operation facts for an approval');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    assert.equal(typeof op.details.promptSha256, 'string');
    assert.equal((await h.get(`/api/v1/permission-proposals/${p1.proposalId}`)).body.state, 'pending',
      'requires_approval must not approve the proposal');

    const issued = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.approval.operationDigest, first.body.executionBoundary.operationDigest);

    const approved = await h.post(`/api/v1/permission-proposals/${p1.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.proposal.state, 'approved');
    assert.equal(approved.body.promptStatus, 'queued');

    const consumed = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.equal(consumed.consumed.filter((entry) => entry.approvalId === issued.body.approval.approvalId).length, 1,
      'the exact approval is consumed exactly once');
    assert.equal(consumed.approvals.find((entry) => entry.approvalId === issued.body.approval.approvalId).consumedAt != null, true);

    // Replay of the SAME immutable operation digest is denied (approval_consumed).
    const replay = await h.post(`/api/v1/permission-proposals/${p1.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.localCalls.length, 0);

    // ---- expired approval is denied ----------------------------------------
    const p2 = await h.createManualPrompt(project.id, 'W331 approval-gated manual prompt two.');
    const second = await h.post(`/api/v1/permission-proposals/${p2.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'policy_requires_approval');
    const op2 = second.body.executionBoundary.operation;
    const expiring = await h.post('/api/v1/v7/policy/approvals', {
      operation: op2, expiresAt: iso(h.clock.now + 60_000),
    });
    assert.equal(expiring.status, 201, JSON.stringify(expiring.body));
    h.clock.now += 120_000;
    const expired = await h.post(`/api/v1/permission-proposals/${p2.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(expired.status, 403, JSON.stringify(expired.body));
    assert.equal(expired.body.code, 'approval_expired');
    assert.equal((await h.get(`/api/v1/permission-proposals/${p2.proposalId}`)).body.state, 'pending',
      'an expired approval must not change the proposal');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2.id).status, 'waiting');

    // ---- an approval bound to a different digest does not authorize --------
    const p3 = await h.createManualPrompt(project.id, 'W331 approval-gated manual prompt three.');
    const third = await h.post(`/api/v1/permission-proposals/${p3.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(third.status, 403, JSON.stringify(third.body));
    assert.equal(third.body.code, 'policy_requires_approval');
    const op3 = third.body.executionBoundary.operation;
    const staleDetails = { ...op3.details, promptSha256: '0'.repeat(64) };
    const wrongDigest = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op3, details: staleDetails }, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrongDigest.status, 201, JSON.stringify(wrongDigest.body));
    assert.notEqual(wrongDigest.body.approval.operationDigest, third.body.executionBoundary.operationDigest);
    const stale = await h.post(`/api/v1/permission-proposals/${p3.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(stale.status, 403, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'policy_requires_approval', 'an approval for another digest does not authorize this operation');
    assert.equal((await h.get(`/api/v1/permission-proposals/${p3.proposalId}`)).body.state, 'pending');

    const deniedApprovalCodes = h.auditRows().filter((row) => row.payload.kind === 'permission_proposal_decide' && !row.payload.allowed)
      .map((row) => row.payload.code);
    assert.ok(deniedApprovalCodes.includes('policy_requires_approval'));
    assert.ok(deniedApprovalCodes.includes('approval_consumed'));
    assert.ok(deniedApprovalCodes.includes('approval_expired'));
  });
});

// ===========================================================================
// 6. Remote plugin connection begin is fail-closed through egress:
//    undeclared source = quarantine; declared internal + default local-only
//    policy = deny; declared confidential = local-only regardless of allowlist.
//    In every case the effect (authorization URL / attempt / network) is zero.
// ===========================================================================
test('V7.1 boundary sinks: identity-external plugin connection begin is fail-closed via egress (quarantine, local-only, confidential remote prohibited)', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    await h.createProject();
    const body = { returnTarget: { windowId: 'w331-window', route: '/plugins?tab=connected' } };

    const first = await h.post('/api/v1/plugins/connections/w331oauth/begin', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'quarantine_unknown_classification');
    assert.equal(first.body.executionBoundary.kind, 'plugin_connection_begin');
    assert.equal(first.body.executionBoundary.egress.allowed, false);
    const operationId = first.body.executionBoundary.operationId;
    assert.match(operationId, /^prompt-run:sink_plugin_connection_be_/);
    assert.equal(first.body.authorizationUrl, undefined, 'a denied begin never returns an authorization URL');
    assert.equal(h.connectionVerifyCalls.length, 0);

    let ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.ok(ledger.entries.length >= 1, 'an egress ledger entry is recorded for the denied remote attempt');
    assert.equal(ledger.entries.at(-1).operationId, operationId);
    assert.equal(ledger.entries.at(-1).code, 'quarantine_unknown_classification');
    assert.equal(JSON.stringify(ledger).includes('w331-window'), false, 'the egress ledger is content-free');

    // Owner declares the source classification (internal) → default local-only denies.
    const declare = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
    assert.equal(declare.status, 201, JSON.stringify(declare.body));
    const second = await h.post('/api/v1/plugins/connections/w331oauth/begin', body);
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'deny_local_only_policy');
    assert.equal(second.body.authorizationUrl, undefined);
    assert.equal(h.connectionVerifyCalls.length, 0);

    // Explicitly allow the exact destination/channel, then raise the source to
    // confidential: confidential is local-only regardless of policy/approval.
    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: destination.providerId, region: destination.region,
        maxClassification: 'internal', channels: ['dispatch'],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const raise = await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', operationId });
    assert.equal(raise.status, 201, JSON.stringify(raise.body));
    const third = await h.post('/api/v1/plugins/connections/w331oauth/begin', body);
    assert.equal(third.status, 403, JSON.stringify(third.body));
    // Confidential is refused on a remote destination by the policy layer BEFORE
    // egress (same pure classification rule egress also enforces); either code
    // is a denial and no remote attempt is allowed.
    assert.ok(['classification_remote_prohibited', 'deny_classification_remote_prohibited'].includes(third.body.code),
      JSON.stringify(third.body));
    assert.equal(third.body.authorizationUrl, undefined);
    assert.equal(h.connectionVerifyCalls.length, 0, 'no provider verification/network call was made on a denied begin');

    ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    const codes = ledger.entries.map((entry) => entry.code);
    assert.ok(codes.includes('quarantine_unknown_classification'));
    assert.ok(codes.includes('deny_local_only_policy'));
    assert.equal(ledger.entries.filter((entry) => entry.operationId === operationId).length, 2,
      'one redacted ledger entry per remote attempt that reached the egress gate');
    for (const entry of ledger.entries) {
      assert.notEqual(entry.decision, 'allow', 'no remote attempt was allowed');
    }
    assert.equal(h.boundaryAuditCount() > 0, true);
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'plugin_connection_begin' && row.payload.allowed === false));
  });
});

// ===========================================================================
// 7. Backup restore live apply: a deny rule blocks the staged live commit
//    before the file is written; after revoking the rule the same staging
//    commits and the live profile file is restored.
// ===========================================================================
test('V7.1 boundary sinks: a deny rule blocks backup staging live commit before the live write and the allowed commit restores it', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    await h.createProject();
    const brandPath = join(h.dir, 'brand.json');
    writeFileSync(brandPath, '{"brand":"w331-v1-backup"}');
    const created = await h.post('/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 1000));
    const backupId = created.body.backup.id;

    writeFileSync(brandPath, '{"brand":"w331-v2-current"}');
    const future = new Date(h.clock.now + 60_000);
    utimesSync(brandPath, future, future);
    const staged = await h.post(`/api/v1/v7/backups/${backupId}/stage`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    assert.ok(stagingId);

    await h.addRule('deny', { policyId: 'w331-deny-backup-live' });
    const denied = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.executionBoundary.kind, 'backup_restore_commit');
    assert.equal(denied.body.executionBoundary.classification, 'confidential');
    assert.equal(readFileSync(brandPath, 'utf8'), '{"brand":"w331-v2-current"}',
      'the denied live commit did not write the live profile file');
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'backup_restore_commit' && row.payload.allowed === false));

    await h.revokeRule('w331-deny-backup-live');
    const committed = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(committed.status, 200, JSON.stringify(committed.body).slice(0, 1000));
    assert.equal(committed.body.committed, true);
    assert.deepEqual(committed.body.liveAppliedPaths, ['profile/settings/brand.json']);
    assert.equal(readFileSync(brandPath, 'utf8'), '{"brand":"w331-v1-backup"}',
      'the allowed live commit restored the backed-up bytes');
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'backup_restore_commit' && row.payload.allowed === true
      && row.payload.classification === 'confidential'));
  });
});

// ===========================================================================
// 8. Full plugin connection lifecycle with the facade ON: begin → callback →
//    default → disconnect all pass policy + egress (exact egress approval for
//    the two remote stages); a deny rule blocks default/disconnect before the
//    live credential state changes.
// ===========================================================================
test('V7.1 boundary sinks: plugin connection begin/callback/default/disconnect pass the boundary and deny blocks before connection state changes', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    await h.createProject();
    const workspaceId = h.bootstrap.workspaceId;
    const beginBody = { returnTarget: { windowId: 'w331-window', route: '/plugins?tab=connected' } };

    // --- begin: declare internal, allow the exact destination, approve digest
    const first = await h.post('/api/v1/plugins/connections/w331oauth/begin', beginBody);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'quarantine_unknown_classification');
    const beginOperationId = first.body.executionBoundary.operationId;
    const declaredBegin = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId: beginOperationId });
    assert.equal(declaredBegin.status, 201, JSON.stringify(declaredBegin.body));
    const second = await h.post('/api/v1/plugins/connections/w331oauth/begin', beginBody);
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'deny_local_only_policy');
    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{ providerId: destination.providerId, region: destination.region, maxClassification: 'internal', channels: ['dispatch'] }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const third = await h.post('/api/v1/plugins/connections/w331oauth/begin', beginBody);
    assert.equal(third.status, 403, JSON.stringify(third.body));
    assert.equal(third.body.code, 'deny_approval_required', JSON.stringify(third.body));
    const egressApproval = async (digest) => {
      const res = await h.post('/api/v1/v7/egress/approvals', {
        operationDigest: digest, classification: 'internal', destination,
        channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.approval;
    };
    await egressApproval(third.body.executionBoundary.egress.operationDigest);
    const begun = await h.post('/api/v1/plugins/connections/w331oauth/begin', beginBody);
    assert.equal(begun.status, 200, JSON.stringify(begun.body));
    assert.equal(begun.body.ok, true);
    assert.ok(begun.body.authorizationUrl);
    const state = new URL(begun.body.authorizationUrl).searchParams.get('state');
    assert.ok(state);

    // --- callback: declare internal for its op, approve its exact digest
    const callbackPath = `/api/v1/plugins/connections/w331oauth/callback?code=w331-code&state=${encodeURIComponent(state)}`;
    const cb1 = await h.get(callbackPath);
    assert.equal(cb1.status, 403, JSON.stringify(cb1.body));
    assert.equal(cb1.body.code, 'quarantine_unknown_classification');
    assert.equal(cb1.body.executionBoundary.kind, 'plugin_connection_callback');
    const callbackOperationId = cb1.body.executionBoundary.operationId;
    assert.notEqual(callbackOperationId, beginOperationId, 'the callback is its own operation identity');
    await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId: callbackOperationId });
    const cb2 = await h.get(callbackPath);
    assert.equal(cb2.status, 403, JSON.stringify(cb2.body));
    // An approval exists for the begin digest but none for this exact callback
    // digest → the pure egress layer reports the digest mismatch.
    assert.equal(cb2.body.code, 'deny_approval_digest_mismatch', JSON.stringify(cb2.body));
    await egressApproval(cb2.body.executionBoundary.egress.operationDigest);
    const cb3 = await h.get(callbackPath);
    assert.equal(cb3.status, 200, JSON.stringify(cb3.body));
    assert.equal(cb3.body.ok, true);
    assert.equal(cb3.body.status, 'Connected');
    const connectionId = cb3.body.connection.id;
    assert.match(connectionId, /^conn_/);
    assert.equal(h.connectionVerifyCalls.length, 1, 'the provider verification ran exactly once, after both gates allowed');

    // --- default: allowed, then denied before effect under a deny rule
    const defaulted = await h.post(`/api/v1/plugins/connections/${connectionId}/default`, { workspaceId });
    assert.equal(defaulted.status, 200, JSON.stringify(defaulted.body));
    assert.equal(defaulted.body.ok, true);
    await h.addRule('deny', { policyId: 'w331-deny-connection' });
    const deniedDefault = await h.post(`/api/v1/plugins/connections/${connectionId}/default`, { workspaceId });
    assert.equal(deniedDefault.status, 403, JSON.stringify(deniedDefault.body));
    assert.equal(deniedDefault.body.code, 'policy_denied');
    assert.equal(deniedDefault.body.executionBoundary.kind, 'plugin_connection_default');
    const deniedDisconnect = await h.post(`/api/v1/plugins/connections/${connectionId}/disconnect`, { workspaceId });
    assert.equal(deniedDisconnect.status, 403, JSON.stringify(deniedDisconnect.body));
    assert.equal(deniedDisconnect.body.code, 'policy_denied');
    assert.equal(deniedDisconnect.body.executionBoundary.kind, 'plugin_connection_disconnect');
    const stillConnected = await h.get(`/api/v1/plugins/connections?workspaceId=${workspaceId}`);
    assert.ok(stillConnected.body.connections.some((connection) => connection.id === connectionId),
      'denied disconnect/default left the live connection in place');

    await h.revokeRule('w331-deny-connection');
    const disconnected = await h.post(`/api/v1/plugins/connections/${connectionId}/disconnect`, { workspaceId });
    assert.equal(disconnected.status, 200, JSON.stringify(disconnected.body));
    assert.equal(disconnected.body.ok, true);
    const after = await h.get(`/api/v1/plugins/connections?workspaceId=${workspaceId}`);
    assert.equal(after.body.connections.some((connection) => connection.id === connectionId), false,
      'the allowed disconnect removed the active connection');

    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.localCalls.length, 0);
  });
});

// ===========================================================================
// 9. Capture explicit consent / state-change actions pass the same gate: a
//    deny on consent leaves the preview unconsumed; after revoke, consent +
//    complete succeed and reach the real capture service.
// ===========================================================================
test('V7.1 boundary sinks: capture consent and complete pass the boundary; a deny blocks consent before the preview is consumed', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    await h.createProject();
    const opt = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));
    const notePath = join(h.repo, 'notes.txt');
    const previewRes = await h.post('/api/v1/capture/finder/preview', {
      userInitiated: true, workspaceId: h.bootstrap.workspaceId, action: 'review_code', selection: [notePath],
    });
    assert.equal(previewRes.status, 200, JSON.stringify(previewRes.body));
    const preview = previewRes.body;
    assert.ok(preview.previewId);
    assert.ok(preview.previewDigest);

    await h.addRule('deny', { policyId: 'w331-deny-capture-consent' });
    const denied = await h.post(`/api/v1/capture/previews/${preview.previewId}/consent`, {
      digest: preview.previewDigest, confirm: true,
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.executionBoundary.kind, 'capture_consent');
    const stillPreviewed = await h.get(`/api/v1/capture/previews/${preview.previewId}`);
    assert.equal(stillPreviewed.status, 200, JSON.stringify(stillPreviewed.body));
    assert.equal(stillPreviewed.body.state, 'previewed', 'a denied consent leaves the preview unconsumed');

    await h.revokeRule('w331-deny-capture-consent');
    const consent = await h.post(`/api/v1/capture/previews/${preview.previewId}/consent`, {
      digest: preview.previewDigest, confirm: true,
    });
    assert.equal(consent.status, 200, JSON.stringify(consent.body));
    assert.equal(consent.body.state, 'consented');
    assert.ok(consent.body.consentId);

    const complete = await h.post(`/api/v1/capture/previews/${preview.previewId}/complete`, {});
    assert.equal(complete.status, 200, JSON.stringify(complete.body));
    assert.equal(complete.body.state, 'completed');

    const kinds = h.auditRows().map((row) => row.payload.kind);
    for (const kind of ['capture_consent', 'capture_complete', 'capture_finder_preview', 'capture_opt_in']) {
      assert.ok(kinds.includes(kind), `expected a boundary audit row for ${kind}`);
    }
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'capture_consent' && row.payload.allowed === false
      && row.payload.code === 'policy_denied'));
  });
});

// ===========================================================================
// 10. Remaining explicit capture actions are wired: screenshot preview →
//     permission request → permission resolve → consent → cancel and the
//     owner capture revoke-all all pass the boundary gate when allowed.
// ===========================================================================
test('V7.1 boundary sinks: capture screenshot preview/permission request/permission resolve/cancel/revoke-all pass the gate', async () => {
  await withSinkHarness({ facade: true }, async (h) => {
    await h.createProject();
    const ws = h.bootstrap.workspaceId;
    const opt = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(opt.status, 200, JSON.stringify(opt.body));

    const created = await h.post('/api/v1/capture/screenshots/preview', {
      userInitiated: true, workspaceId: ws, action: 'ask_about', origin: CAPTURE_ORIGIN,
      image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const preview = created.body;
    assert.equal(preview.kind, 'screenshot');

    const requested = await h.post(`/api/v1/capture/previews/${preview.previewId}/permission/request`, {});
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    assert.equal(requested.body.state, 'permission_pending');

    const resolved = await h.post(`/api/v1/capture/previews/${preview.previewId}/permission/resolve`, { granted: true });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.state, 'previewed');
    assert.notEqual(resolved.body.previewDigest, preview.previewDigest);

    const consent = await h.post(`/api/v1/capture/previews/${preview.previewId}/consent`, {
      digest: resolved.body.previewDigest, confirm: true,
    });
    assert.equal(consent.status, 200, JSON.stringify(consent.body));
    assert.equal(consent.body.state, 'consented');

    const cancelled = await h.post(`/api/v1/capture/previews/${preview.previewId}/cancel`, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.state, 'cancelled');

    const revokeAll = await h.post('/api/v1/capture/revoke-all', { reason: 'w331 boundary sink test' });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));

    const kinds = new Set(h.auditRows().filter((row) => row.payload.allowed === true).map((row) => row.payload.kind));
    for (const kind of ['capture_screenshot_preview', 'capture_permission_request', 'capture_permission_resolve',
      'capture_consent', 'capture_cancel', 'capture_revoke_all']) {
      assert.ok(kinds.has(kind), `expected an allow audit row for ${kind}`);
    }
  });
});
