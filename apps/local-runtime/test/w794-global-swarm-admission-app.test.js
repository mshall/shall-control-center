// W794 WIRE-GLOBAL-SWARM-ADMISSION — real createApp wiring evidence.
//
// Real createApp + real DurablePromptScheduler + temp SQLite file + temp data
// dir. The scheduler worker seam is a deterministic barrier (no model/provider/
// tool/network call). Governed is the default; compat is the explicit legacy
// opt-out. A second test drives the REAL app central auth gate + loopback test
// IdP (127.0.0.1 only, synthetic users) for owner vs non-owner vs anonymous on
// the new owner-only swarm admission status/revoke routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function waitFor(predicate, timeoutMs = 5000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error(`waitFor(${label}) timed out after ${timeoutMs}ms`);
}

function withCleanShallEnv() {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_')) { saved.set(key, process.env[key]); delete process.env[key]; }
  }
  return () => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_')) delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  };
}

function tempRuntimeDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `w794-${label}-`));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  return { dir, dataDir, dbPath: join(dir, 'runtime.sqlite') };
}

async function http(runtime, method, path, body, headers = {}) {
  const h = { ...headers };
  const init = { method, headers: h };
  if (body !== undefined) {
    h['content-type'] = h['content-type'] ?? 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const raw = await res.text();
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, raw };
}

async function createProject(runtime, name) {
  const res = await http(runtime, 'POST', '/api/v1/projects', { workspaceId: runtime.bootstrap.workspaceId, name });
  assert.equal(res.status, 201, `project create: ${res.raw.slice(0, 300)}`);
  return res.body.project.id;
}

async function createPrompt(runtime, projectId, text) {
  const res = await http(runtime, 'POST', '/api/v1/prompts', { projectId, promptText: text, title: text.slice(0, 80), mode: 'ask' });
  assert.equal(res.status, 201, `prompt create: ${res.raw.slice(0, 300)}`);
  return res.body.id;
}

async function stopRuntime(runtime) {
  try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* already stopped */ }
  try { runtime?.db?.close(); } catch { /* already closed */ }
}

test('W794 governed default: the real scheduler path admits at most 7 concurrent prompt workers, defers the 8th/9th without calling their innerWorker, and admits the next when a lease frees', async () => {
  const restoreEnv = withCleanShallEnv();
  const paths = tempRuntimeDir('governed');
  let runtime = null;
  try {
    const started = [];
    const releases = new Map();
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    runtime = createApp({
      dbPath: paths.dbPath, dataDir: paths.dataDir, autoStartScheduler: false,
      // W876: this suite tests the GLOBAL SWARM gate with a stubbed worker; local-AI admission is out of scope (explicit opt-out).
      localAIAdmissionMode: 'off',
      v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 12, perProjectConcurrency: 12, pollMs: 10, leaseMs: 60000,
        heartbeatMs: 2000, monitorMs: 50,
        worker: async (run) => {
          calls += 1;
          active += 1;
          maxActive = Math.max(maxActive, active);
          started.push(run.id);
          await new Promise((resolve) => { releases.set(run.id, resolve); });
          active -= 1;
          return { status: 'completed', output: 'w794 deterministic fixture output' };
        },
      },
    });
    assert.equal(runtime.v7GlobalSwarmAdmissionMode, 'governed');
    assert.equal(runtime.globalSwarmAdmission, runtime.v7GlobalSwarmAdmission);
    const policy = runtime.v7GlobalSwarmAdmission.getPolicy();
    assert.equal(policy.maxGlobal, 8);
    assert.equal(policy.hardMaxGlobal, 8);
    assert.equal(policy.leadReserve, 1);
    assert.deepEqual(policy.reserveEligiblePriorities, ['lead']);

    const projectId = await createProject(runtime, 'W794 governed project');
    for (let i = 0; i < 9; i += 1) {
      const id = await createPrompt(runtime, projectId, `W794 governed prompt ${i}`);
      assert.ok(id.startsWith('pr_'));
    }
    runtime.scheduler.start();
    await waitFor(() => started.length === 7, 5000, '7 workers started');
    await sleep(250); // enough time for a hypothetical 8th/9th innerWorker to be launched
    assert.equal(started.length, 7, 'only 7 internal prompt workers may hold leases without a Lead lease');
    assert.equal(calls, 7);
    assert.equal(maxActive, 7);
    assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 7);
    // The deferred prompts are still queued (retryable), not failed/blocked.
    const queued = runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'queued'").get().c;
    assert.equal(queued, 2, 'the 8th and 9th prompts stay queued for a bounded retry');
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('failed','blocked','cancelled')").get().c, 0);
    const deferredRows = runtime.db.prepare('SELECT id, scheduled_for, error FROM prompt_runs WHERE status = \'queued\'').all();
    assert.equal(deferredRows.length, 2);
    for (const row of deferredRows) {
      assert.ok(row.scheduled_for && Date.parse(row.scheduled_for) > Date.now() - 1000, 'deferred row received a bounded date');
      assert.match(String(row.error), /swarm admission deferred/);
    }
    assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 7);

    // Free one seat: the scheduler re-claims a deferred prompt when its delay is due.
    const firstId = started[0];
    const releaseFirst = releases.get(firstId);
    releases.delete(firstId);
    releaseFirst();
    await waitFor(() => started.length === 8, 5000, 'next deferred worker admitted after release');
    assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 7);
    assert.equal(maxActive, 7, 'concurrent innerWorker calls never exceed 7');
    await sleep(150);
    assert.equal(started.length, 8, 'the second deferred prompt still waits for a seat');

    // Release everyone and let the last deferred prompt finish its retry delay.
    for (const release of [...releases.values()]) release();
    releases.clear();
    await waitFor(() => started.length === 9, 6000, 'last deferred worker admitted');
    await waitFor(() => releases.has(started[8]), 3000, 'last worker barrier reached');
    for (const release of [...releases.values()]) release();
    releases.clear();
    await waitFor(() => runtime.v7GlobalSwarmAdmission.status().activeCount === 0, 5000, 'all leases released');
    await waitFor(() => {
      const row = runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'completed'").get();
      return row.c === 9;
    }, 5000, 'all 9 prompts completed');
    assert.equal(calls, 9);
    assert.equal(maxActive, 7);
    assert.equal(runtime.v7GlobalSwarmAdmission.status().leases.length, 0);
  } finally {
    await stopRuntime(runtime);
    try { rmSync(paths.dir, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreEnv();
  }
});

test('W794 compat opt-out (legacy tests only): globalSwarmAdmissionMode=compat skips the prompt-worker gate so all 9 scheduled prompts run concurrently', async () => {
  const restoreEnv = withCleanShallEnv();
  const paths = tempRuntimeDir('compat');
  let runtime = null;
  try {
    const started = [];
    const releases = [];
    let active = 0;
    let maxActive = 0;
    runtime = createApp({
      dbPath: paths.dbPath, dataDir: paths.dataDir, autoStartScheduler: false,
      globalSwarmAdmissionMode: 'compat',
      // W876: local-AI admission is out of scope for this global-swarm compat suite.
      localAIAdmissionMode: 'off',
      v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 12, perProjectConcurrency: 12, pollMs: 10, leaseMs: 60000,
        heartbeatMs: 2000, monitorMs: 50,
        worker: async (run) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          started.push(run.id);
          await new Promise((resolve) => { releases.push(resolve); });
          active -= 1;
          return { status: 'completed', output: 'w794 compat fixture output' };
        },
      },
    });
    assert.equal(runtime.v7GlobalSwarmAdmissionMode, 'compat');
    // The service still exists (status/revoke routes stay functional) — only gating is opted out.
    assert.ok(runtime.v7GlobalSwarmAdmission && typeof runtime.v7GlobalSwarmAdmission.status === 'function');
    const projectId = await createProject(runtime, 'W794 compat project');
    for (let i = 0; i < 9; i += 1) await createPrompt(runtime, projectId, `W794 compat prompt ${i}`);
    runtime.scheduler.start();
    await waitFor(() => started.length === 9, 5000, 'all 9 compat workers start');
    assert.equal(maxActive, 9, 'compat has no governed admission gate (legacy tests only)');
    assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 0, 'compat prompt workers do not acquire leases');
    while (releases.length) releases.shift()();
    await waitFor(() => runtime.scheduler.active.size === 0, 5000, 'compat workers drain');
  } finally {
    await stopRuntime(runtime);
    try { rmSync(paths.dir, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Owner-only route test: real app central auth gate + loopback test IdP.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w794app.apps.googleusercontent.com';
const CLIENT_SECRET = 'w794-app-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43294/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-7941', email: 'w794-owner@example.invalid', email_verified: true, name: 'W794 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-7942', email: 'w794-second@example.invalid', email_verified: true, name: 'W794 Second' });
const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
];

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
  const idpResponse = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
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

function linkIdentity(runtime, { subject, ownerUserId }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w794-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w794-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w794-test-verified-identity' } });
}

test('W794 owner-only routes: anon 401, non-owner 403, loopback-IdP owner 200; status is token-free and accurate; owner revoke stops the stale holder; no secrets echoed', async () => {
  const provider = await startIdp();
  const restoreEnv = withCleanShallEnv();
  const paths = tempRuntimeDir('routes');
  let runtime = null;
  const SENTINEL = 'W794_SYNTHETIC_SENTINEL_DO_NOT_ECHO';
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      runtime = createApp({
        dbPath: paths.dbPath, dataDir: paths.dataDir, autoStartScheduler: false,
        v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0, authTestIdp: provider,
      });
      const ownerId = runtime.bootstrap.owner.id;
      await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId });
      const ownerCookie = await signIn(runtime.app);

      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w794_nonowner', runtime.bootstrap.tenantId, 'w794-nonowner@example.invalid', 'W794 Non Owner', 'engineer', 'active');
      runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(runtime.bootstrap.orgId, 'u_w794_nonowner', 'engineer');
      runtime.accountMigration.ensureAccountForUser('u_w794_nonowner');
      const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: 'u_w794_nonowner' });
      const nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

      // One synthetic active lease through the real admission service.
      const acquired = runtime.v7GlobalSwarmAdmission.acquire({
        agentId: 'w794-route-agent', deviceId: 'w794-route-device', role: 'worker', priority: 'normal', taskId: 'wi_w794',
      });
      assert.equal(acquired.admitted, true, JSON.stringify(acquired));
      const leaseId = acquired.lease.leaseId;
      const fencingToken = acquired.lease.fencingToken;

      const statusPath = '/api/v1/v7/swarm/admission/status';
      const revokePath = `/api/v1/v7/swarm/admission/leases/${encodeURIComponent(leaseId)}/revoke`;

      // Signed-out -> 401; signed-in non-owner -> 403 (central gate).
      assert.equal((await http(runtime, 'GET', statusPath)).status, 401);
      assert.equal((await http(runtime, 'POST', revokePath, {})).status, 401);
      assert.equal((await http(runtime, 'GET', statusPath, undefined, { cookie: nonOwnerCookie })).status, 403);
      assert.equal((await http(runtime, 'POST', revokePath, {}, { cookie: nonOwnerCookie })).status, 403);
      assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 1, 'denied callers cannot revoke');

      // Owner -> accurate token-free status.
      const ownerStatus = await http(runtime, 'GET', statusPath, undefined, { cookie: ownerCookie });
      assert.equal(ownerStatus.status, 200, ownerStatus.raw.slice(0, 300));
      assert.equal(ownerStatus.body.ok, true);
      assert.equal(ownerStatus.body.mode, 'governed');
      assert.equal(ownerStatus.body.enforced, true);
      assert.equal(ownerStatus.body.readOnly, true);
      assert.equal(ownerStatus.body.activeCount, 1);
      assert.equal(ownerStatus.body.policy.maxGlobal, 8);
      assert.equal(ownerStatus.body.policy.leadReserve, 1);
      assert.equal(ownerStatus.body.byDevice['w794-route-device'], 1);
      assert.equal(ownerStatus.body.active.total, 1);
      assert.ok(ownerStatus.body.perDevice && typeof ownerStatus.body.perDevice === 'object');
      assert.equal(ownerStatus.body.leases.length, 1);
      assert.equal(ownerStatus.body.leases[0].leaseId, leaseId);
      assert.equal(ownerStatus.body.leases[0].agentId, 'w794-route-agent');
      assert.equal(ownerStatus.body.leases[0].role, 'worker');
      assert.equal(ownerStatus.body.audit.acquire, 1);
      for (const forbidden of ['fencingToken', 'idempotencyKey', 'requestFingerprint']) {
        assert.equal(ownerStatus.raw.includes(forbidden), false, `status response must not include ${forbidden}`);
      }
      assert.equal(Object.prototype.hasOwnProperty.call(ownerStatus.body.leases[0], 'fencingToken'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(ownerStatus.body.leases[0], 'idempotencyKey'), false);
      assert.equal((await http(runtime, 'GET', `${statusPath}?sql=select`, undefined, { cookie: ownerCookie })).status, 400);
      assert.equal((await http(runtime, 'GET', statusPath, undefined, { cookie: ownerCookie })).status, 200);

      // Cross-site mutation is refused before the handler (CSRF fence).
      const csrf = await http(runtime, 'POST', revokePath, {}, { cookie: ownerCookie, 'sec-fetch-site': 'cross-site' });
      assert.equal(csrf.status, 403);
      assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 1);

      // Strict body: unknown fields are rejected without echoing their value.
      const echoProbe = await http(runtime, 'POST', revokePath, { apiKey: SENTINEL }, { cookie: ownerCookie });
      assert.equal(echoProbe.status, 400);
      assert.equal(echoProbe.raw.includes(SENTINEL), false);
      assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 1);

      // Owner revoke works; response and status never carry the fencing token.
      const revoked = await http(runtime, 'POST', revokePath, { reason: 'w794 owner revoke' }, { cookie: ownerCookie });
      assert.equal(revoked.status, 200, revoked.raw.slice(0, 300));
      assert.equal(revoked.body.revoked, true);
      assert.equal(revoked.body.idempotent, false);
      assert.equal(revoked.body.lease.state, 'revoked');
      assert.equal(revoked.body.lease.leaseId, leaseId);
      for (const forbidden of ['fencingToken', 'idempotencyKey', 'requestFingerprint']) {
        assert.equal(revoked.raw.includes(forbidden), false, `revoke response must not include ${forbidden}`);
      }
      assert.equal(Object.prototype.hasOwnProperty.call(revoked.body.lease, 'fencingToken'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(revoked.body.lease, 'idempotencyKey'), false);
      const afterStatus = await http(runtime, 'GET', statusPath, undefined, { cookie: ownerCookie });
      assert.equal(afterStatus.status, 200);
      assert.equal(afterStatus.body.activeCount, 0);
      assert.equal(afterStatus.body.leases.length, 0);
      assert.ok(afterStatus.body.audit.revoke >= 1);
      assert.equal(afterStatus.raw.includes('fencingToken'), false);

      // The stale holder can no longer renew/verify/release.
      assert.equal(runtime.v7GlobalSwarmAdmission.renew({ leaseId, fencingToken, agentId: 'w794-route-agent' }).reasonCode, 'revoked');
      assert.equal(runtime.v7GlobalSwarmAdmission.verifyLease({ leaseId, fencingToken, agentId: 'w794-route-agent' }).valid, false);
      assert.equal(runtime.v7GlobalSwarmAdmission.release({ leaseId, fencingToken, agentId: 'w794-route-agent' }).reasonCode, 'revoked');
      assert.equal(runtime.v7GlobalSwarmAdmission.status().activeCount, 0);

      // Idempotent owner repeat is still a 200 without leaking a token.
      const again = await http(runtime, 'POST', revokePath, {}, { cookie: ownerCookie });
      assert.equal(again.status, 200);
      assert.equal(again.body.idempotent, true);
      assert.equal(again.body.revoked, true);
      assert.equal(again.raw.includes('fencingToken'), false);

      // Unknown lease -> 404 with a fixed body (no lease/token data).
      const missing = await http(runtime, 'POST', `/api/v1/v7/swarm/admission/leases/no-such-lease/revoke`, {}, { cookie: ownerCookie });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.code, 'swarm_admission/not-found');
    });
  } finally {
    await stopRuntime(runtime);
    try { await provider?.close?.(); } catch { /* already closed */ }
    try { rmSync(paths.dir, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreEnv();
  }
});
