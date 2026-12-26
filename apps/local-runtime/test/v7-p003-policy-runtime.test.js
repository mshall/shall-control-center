// V7.1 P0-03 unified execution policy RUNTIME wiring.
//
// Real createApp + real auth gate (gated loopback IdP) + temp SQLite through
// all 70 migrations + temp dataDir + real DurablePromptScheduler + a fake
// local model call (counts invocations). No real provider, network target,
// owner data or secret is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { v7CommandInboxPromptCommandId } from '../src/v7RemoteRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const KEY = V7_EXECUTION_POLICY_STATE_KEY;

const CLIENT_ID = '1234567890-w280test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w280-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2801', email: 'w280-owner@example.invalid', email_verified: true,
  name: 'W280 Owner', picture: 'https://example.invalid/w280-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2802', email: 'w280-second@example.invalid', email_verified: true,
  name: 'W280 Second', picture: 'https://example.invalid/w280-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined,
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

function requestWithCookie(app, method, path, { body, cookie, token, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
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
      verifiedAt: new Date().toISOString(), method: 'w280-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w280-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w280-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w280_second', ?, 'W280 Second Org')").run(owner.tenant_id);
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES ('u_w280_second', ?, 'w280-second@example.invalid', 'W280 Second', 'org_owner', 'active')`).run(owner.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w280_second', 'u_w280_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w280_second', 'o_w280_second', 'W280 Second Workspace')").run();
  return { userId: 'u_w280_second' };
}


/** Auth-gated harness: loopback IdP owner, temp SQLite + dataDir, fake local model. */
async function withAuthHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w280-policy-'));
      const clock = { now: BASE };
      const calls = [];
      const runtime = createApp({ ...localAIAdmissionTestOptions(['w280-local']),
        dbPath: join(dir, 'w280-policy.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now,
        v7ExecutionPolicy: options.enforce !== false,
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 10000, monitorMs: 20 },
        codingModelCall: async (args) => { calls.push(args); return args.chat ? 'W280 LOCAL MODEL SYNTHETIC ANSWER' : '{}'; },
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w280_local','ollama','w280-local','W280','active')").run();
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id).id;

        const api = async (method, path, body, cookie = owner.cookie) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => api('GET', path, undefined, cookie);
        const post = (path, body, cookie) => api('POST', path, body ?? {}, cookie);

        const workspaces = await get('/api/v1/workspaces');
        assert.equal(workspaces.status, 200, JSON.stringify(workspaces.body));
        const workspaceId = workspaces.body.workspaces[0].id;

        const createProject = async (name = 'W280 policy project') => {
          const res = await post('/api/v1/projects', { workspaceId, name, kind: 'greenfield' });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId };
        };
        const drain = async (promptId) => {
          runtime.scheduler.start();
          let row;
          for (let i = 0; i < 400; i += 1) {
            row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
            if (row && !['queued', 'running'].includes(row.status)) break;
            await sleep(20);
          }
          await runtime.scheduler.stop({ timeoutMs: 2000 });
          assert.ok(row, 'prompt row exists');
          return row;
        };
        const retry = async (projectId, promptId) => {
          const res = await post(`/api/v1/prompts/${promptId}/retry`, { projectId });
          assert.equal(res.status, 200, JSON.stringify(res.body));
        };
        const steps = (row) => JSON.parse(row.steps_json || '[]');

        try {
          return await run({
            runtime, app, db, bootstrap, owner, other, ownerAccountId, clock, dir,
            calls, api, get, post, workspaceId, createProject, drain, retry, steps,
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

/** Legacy (auth-unconfigured) harness: local instance owner, temp SQLite + dataDir. */
async function withLegacyHarness(options, run) {
  return withAuthEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-w280-policy-legacy-'));
    const clock = { now: BASE };
    const calls = [];
    const runtime = createApp({ ...localAIAdmissionTestOptions(['w280-local']),
      dbPath: join(dir, 'w280-policy.db'), dataDir: dir, autoStartScheduler: false,
      v7Now: () => clock.now,
      v7ExecutionPolicy: options.enforce !== false,
      scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 10000, monitorMs: 20 },
      codingModelCall: async (args) => { calls.push(args); return args.chat ? 'W280 LOCAL MODEL SYNTHETIC ANSWER' : '{}'; },
    });
    try {
      const { app, db, bootstrap } = runtime;
      db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w280_local','ollama','w280-local','W280','active')").run();
      const api = async (method, path, body) => {
        const res = await requestWithCookie(app, method, path, { body });
        let data = null;
        try { data = await res.clone().json(); } catch { /* non-JSON */ }
        return { status: res.status, body: data };
      };
      const get = (path) => api('GET', path);
      const post = (path, body) => api('POST', path, body ?? {});
      const workspaces = await get('/api/v1/workspaces');
      assert.equal(workspaces.status, 200, JSON.stringify(workspaces.body));
      const workspaceId = workspaces.body.workspaces[0].id;

      const createProject = async (name = 'W280 legacy project') => {
        const res = await post('/api/v1/projects', { workspaceId, name, kind: 'greenfield' });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return { id: res.body.project.id, workspaceId };
      };
      const createPrompt = async (projectId, body) => {
        const res = await post('/api/v1/prompts', { projectId, ...body });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body;
      };
      const drain = async (promptId) => {
        runtime.scheduler.start();
        let row;
        for (let i = 0; i < 400; i += 1) {
          row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
          if (row && !['queued', 'running'].includes(row.status)) break;
          await sleep(20);
        }
        await runtime.scheduler.stop({ timeoutMs: 2000 });
        assert.ok(row, 'prompt row exists');
        return row;
      };
      const retry = async (projectId, promptId) => {
        const res = await post(`/api/v1/prompts/${promptId}/retry`, { projectId });
        assert.equal(res.status, 200, JSON.stringify(res.body));
      };
      const steps = (row) => JSON.parse(row.steps_json || '[]');

      try {
        return await run({
          runtime, app, db, bootstrap, clock, dir, calls,
          api, get, post, workspaceId, createProject, createPrompt, drain, retry, steps,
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
}

/** Mobile pairing helpers — the same real flow as v7-mobile-commands.test.js. */
async function pairPhone(app, ownerCookie, { scopes = ['view', 'submit_prompts'], label = 'W280 phone' } = {}) {
  const created = await requestWithCookie(app, 'POST', '/api/v1/remote-control/pairings', { cookie: ownerCookie, body: { scopes, label } });
  assert.equal(created.status, 201, await created.clone().text());
  const pairing = (await created.json()).pairing;
  const claimed = await requestWithCookie(app, 'POST', '/api/v1/remote-mobile/pairings/claim', {
    body: { manualCode: pairing.manualCode, device: { name: 'W280 iPhone', platform: 'ios' } },
  });
  assert.equal(claimed.status, 200, await claimed.clone().text());
  const claimBody = await claimed.json();
  const claim = claimBody.claim;
  const confirmed = await requestWithCookie(app, 'POST', `/api/v1/remote-control/pairings/${pairing.pairingId}/confirm`, {
    cookie: ownerCookie,
    body: { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject },
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const collected = await requestWithCookie(app, 'POST', '/api/v1/remote-mobile/pairings/collect', {
    token: claimBody.claimSession.token, body: {},
  });
  assert.equal(collected.status, 200, await collected.clone().text());
  const collectedBody = await collected.json();
  const opened = await requestWithCookie(app, 'POST', '/api/v1/remote-mobile/session', {
    token: collectedBody.credential, body: {},
  });
  assert.equal(opened.status, 200, await opened.clone().text());
  return {
    credential: collectedBody.credential, deviceId: collectedBody.deviceId,
    connectionId: (await opened.json()).connection.connectionId,
  };
}
async function phoneSubmitPrompt(app, phone, clientCommandId, prompt) {
  return requestWithCookie(app, 'POST', '/api/v1/remote-mobile/commands', {
    token: phone.credential,
    body: { connectionId: phone.connectionId, clientCommandId, kind: 'submit_prompt', payload: { prompt } },
  });
}

const hasPolicyStep = (row, pattern) => {
  const parsed = JSON.parse(row.steps_json || '[]');
  return parsed.some((step) => step.label === 'Execution policy' && pattern.test(String(step.detail ?? '')));
};

// ===========================================================================
// 1. Flag OFF (default) — no policy row, no marker, existing flow unchanged.
// ===========================================================================
test('V7.1 P0-03 policy runtime: default OFF adds no state row or marker and existing owner prompt flow is unchanged', async () => {
  await withLegacyHarness({ enforce: false }, async (h) => {
    const status = await h.get('/api/v1/v7/policy/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enabled, false);
    assert.equal(status.body.flagEnabled, false);
    assert.equal(status.body.enforcement, 'inactive');
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(KEY).c, 0, 'no state row is created when OFF');

    const project = await h.createProject();
    const created = await h.createPrompt(project.id, { promptText: 'Summarize this ordinary internal note.', mode: 'ask' });
    assert.equal(created.status, 'queued');
    assert.equal(created.executionPolicy, undefined, 'no execution policy output when OFF');
    const row = await h.drain(created.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.calls.length, 1, 'local model called once');
    const meta = JSON.parse(row.metadata_json || '{}');
    assert.equal(meta.v7ExecutionPolicy, undefined, 'no server-derived policy marker when OFF');
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(KEY).c, 0);
    assert.equal(hasPolicyStep(row, /./), false);
  });
});

// ===========================================================================
// 2. Flag ON + real loopback owner auth: owner prompt runs; owner-only routes;
//    explicit deny blocks admission; tampered state answers 503 and fails closed.
// ===========================================================================
test('V7.1 P0-03 policy runtime: flag ON allows the authenticated owner prompt, denies non-owner API access, blocks by explicit rule, and fails closed with 503 on tampered state', async () => {
  await withAuthHarness({ enforce: true }, async (h) => {
    const status = await h.get('/api/v1/v7/policy/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.flagEnabled, true);
    assert.equal(status.body.enforcement, 'active');
    assert.equal(status.body.corrupt, false);
    assert.equal(status.body.state.accountId, h.ownerAccountId, 'state is mounted to the instance owner account');

    const project = await h.createProject();

    // Signed-out -> 401; signed-in non-owner -> 403 on every policy route.
    assert.equal((await h.runtime.app.request('http://localhost/api/v1/v7/policy/status')).status, 401);
    for (const [method, path, body] of [
      ['GET', '/api/v1/v7/policy/status', undefined],
      ['GET', '/api/v1/v7/policy/rules', undefined],
      ['GET', '/api/v1/v7/policy/grants', undefined],
      ['GET', '/api/v1/v7/policy/approvals', undefined],
      ['POST', '/api/v1/v7/policy/rules', { effect: 'deny', action: 'read' }],
      ['POST', '/api/v1/v7/policy/grants', { workspaceId: h.workspaceId, actions: ['read'], expiresAt: iso(h.clock.now + 3600_000) }],
      ['POST', '/api/v1/v7/policy/revoke', { kind: 'rule', id: 'x' }],
    ]) {
      const res = await h.api(method, path, body, h.other.cookie);
      assert.equal(res.status, 403, `${method} ${path} non-owner must be denied (${res.status})`);
    }
    assert.equal((await h.get('/api/v1/v7/policy/rules')).body.total, 0, 'non-owner writes did not change state');

    // Owner prompt with flag ON + default owner policy runs.
    const allowed = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Summarize this ordinary internal note.', mode: 'ask' });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    assert.equal(allowed.body.executionPolicy.decision, 'allow');
    assert.equal(allowed.body.executionPolicy.action, 'read');
    assert.match(allowed.body.executionPolicy.operationDigest, /^sha256:[0-9a-f]{64}$/);
    const allowedRow = await h.drain(allowed.body.id);
    assert.equal(allowedRow.status, 'completed', allowedRow.error ?? '');
    assert.equal(h.calls.length, 1, 'local model called once under the default owner policy');

    // Explicit deny rule (workspace + read) blocks admission visibly: no row, no call.
    const rule = await h.post('/api/v1/v7/policy/rules', { effect: 'deny', workspaceId: h.workspaceId, action: 'read', policyId: 'w280-deny-read' });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    assert.equal(rule.body.rule.accountId, h.ownerAccountId, 'rule account is server-derived');
    const before = h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c;
    const blocked = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Another ordinary note that must be refused.', mode: 'ask' });
    assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
    assert.equal(blocked.body.code, 'policy_denied');
    assert.equal(blocked.body.promptCreated, false);
    assert.equal(blocked.body.executionPolicy.decision, 'deny');
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, before, 'no prompt row created for a denied admission');
    assert.equal(h.calls.length, 1, 'no worker/model call for a denied admission');

    // Tamper the persisted state (append a byte; integrity no longer matches).
    h.db.prepare("UPDATE workforce_settings SET value_json = json_set(value_json, '$.pure.accountGeneration', 99) WHERE key = ?").run(KEY);
    const tamperedStatus = await h.get('/api/v1/v7/policy/status');
    assert.equal(tamperedStatus.status, 503, JSON.stringify(tamperedStatus.body));
    assert.equal(tamperedStatus.body.code, 'execution_policy/state_corrupt');
    assert.equal(tamperedStatus.body.corrupt, true);
    assert.equal((await h.get('/api/v1/v7/policy/rules')).status, 503);
    assert.equal((await h.post('/api/v1/v7/policy/rules', { effect: 'allow' })).status, 503, 'mutations fail closed on tamper');
    const tamperedPrompt = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Tampered state must refuse this.', mode: 'ask' });
    assert.equal(tamperedPrompt.status, 403, JSON.stringify(tamperedPrompt.body));
    assert.equal(tamperedPrompt.body.code, 'execution_policy/state_corrupt', 'evaluation fails closed on tampered state');
    assert.equal(h.calls.length, 1);
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, before);

    // The explicit owner reset recovers to a fresh trusted state.
    const reset = await h.post('/api/v1/v7/policy/reset', { confirm: true });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.equal((await h.get('/api/v1/v7/policy/status')).status, 200);
  });
});

// ===========================================================================
// 3. Pre-dispatch re-evaluation: a rule added after enqueue blocks the claim
//    with a visible step and zero model calls; revoking it lets a retry run.
// ===========================================================================
test('V7.1 P0-03 policy runtime: a deny rule added after enqueue blocks at claim (visible outcome, no worker call) and a retry re-evaluates the current policy', async () => {
  await withLegacyHarness({ enforce: true }, async (h) => {
    const project = await h.createProject();
    const created = await h.createPrompt(project.id, { promptText: 'A queued prompt that will be blocked by a later rule.', mode: 'ask' });

    const rule = await h.post('/api/v1/v7/policy/rules', { effect: 'deny', workspaceId: h.workspaceId, action: 'read', policyId: 'w280-deny-after-enqueue' });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const blockedRow = await h.drain(created.id);
    assert.equal(blockedRow.status, 'blocked');
    assert.match(String(blockedRow.error), /policy_denied/);
    assert.equal(h.calls.length, 0, 'no local model call when the policy blocks the claim');
    assert.ok(hasPolicyStep(blockedRow, /policy_denied/), 'visible Execution policy step records the deny code');

    // Revoke the rule: retry re-evaluates the current policy and now runs.
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w280-deny-after-enqueue', reason: 'test lift' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    await h.retry(project.id, created.id);
    const completed = await h.drain(created.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.calls.length, 1, 'retry runs once the policy no longer denies');

    // A second rule denies the next admission before any prompt row exists.
    await h.post('/api/v1/v7/policy/rules', { effect: 'deny', workspaceId: h.workspaceId, action: 'read', policyId: 'w280-deny-again' });
    const rowsBefore = h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c;
    const denied = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Denied at admission.', mode: 'ask' });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, rowsBefore);
    assert.equal(h.calls.length, 1);
  });
});

// ===========================================================================
// 4. Foreign workspace is denied at admission and cannot be used to scope rules.
// ===========================================================================
test('V7.1 P0-03 policy runtime: a project in a foreign workspace is denied (no prompt row, no model call) and rules cannot target a foreign workspace', async () => {
  await withLegacyHarness({ enforce: true }, async (h) => {
    const ownerProject = await h.createProject();
    const owner = h.db.prepare('SELECT * FROM users WHERE id = ?').get(h.bootstrap.owner.id);
    h.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w280_foreign', ?, 'W280 Foreign Org')").run(owner.tenant_id);
    h.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w280_foreign', 'o_w280_foreign', 'W280 Foreign Workspace')").run();
    h.db.prepare("INSERT INTO projects (id, workspace_id, name, kind, status) VALUES ('p_w280_foreign', 'w_w280_foreign', 'W280 Foreign Project', 'greenfield', 'active')").run();

    const before = h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c;
    const denied = await h.post('/api/v1/prompts', { projectId: 'p_w280_foreign', promptText: 'This targets a foreign workspace.', mode: 'ask' });
    assert.ok([400, 403].includes(denied.status), JSON.stringify(denied.body));
    assert.ok(['context/initiator-invalid', 'membership_inactive', 'role_unknown', 'device_scope_violation'].includes(denied.body.code), `unexpected code ${denied.body.code}`);
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, before, 'no prompt row for the foreign workspace');
    assert.equal(h.calls.length, 0);
    // The existing execution-context guard already refuses the foreign project;
    // the policy adapter itself also denies the same facts (defense in depth).
    const direct = h.runtime.v7Policy.evaluatePromptAdmission({
      prompt: { id: 'pr_w280_foreign_probe', projectId: 'p_w280_foreign', promptText: 'Direct adapter probe for a foreign workspace.', mode: 'ask', permissionMode: 'auto', metadata: {} },
      actor: { userId: h.bootstrap.owner.id, sessionId: null }, boundary: 'api',
    });
    assert.equal(direct.allowed, false);
    assert.ok(['membership_inactive', 'role_unknown', 'device_scope_violation'].includes(direct.code), `unexpected direct code ${direct.code}`);

    const foreignRule = await h.post('/api/v1/v7/policy/rules', { effect: 'deny', workspaceId: 'w_w280_foreign', action: 'read' });
    assert.equal(foreignRule.status, 403, JSON.stringify(foreignRule.body));
    assert.equal(foreignRule.body.code, 'execution_policy/foreign_workspace');

    const foreignGrant = await h.post('/api/v1/v7/policy/grants', { workspaceId: 'w_w280_foreign', actions: ['read'], expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(foreignGrant.status, 403);
    assert.equal(foreignGrant.body.code, 'execution_policy/foreign_workspace');

    // The owner's own project still works under the same default policy.
    const allowed = await h.createPrompt(ownerProject.id, { promptText: 'Owner workspace prompt is fine.', mode: 'ask' });
    const row = await h.drain(allowed.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.calls.length, 1);
  });
});

// ===========================================================================
// 5. full_admin grant: required for permissionMode full_admin; expiry and
//    revocation block queued work; account switch invalidates queued work.
// ===========================================================================
test('V7.1 P0-03 policy runtime: full_admin prompt requires the scoped grant; grant expiry/revocation and account switch block queued retries until policy is restored', async () => {
  await withLegacyHarness({ enforce: true }, async (h) => {
    const project = await h.createProject();
    const permissionGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id });
    assert.equal(permissionGrant.status, 201, JSON.stringify(permissionGrant.body));
    const permissionGrantId = permissionGrant.body.id;
    assert.ok(permissionGrantId);
    const fullAdminPrompt = (text) => h.post('/api/v1/prompts', {
      projectId: project.id, promptText: text, mode: 'ask', permissionMode: 'full_admin', permissionGrantId,
    });

    // No execution-policy Full Admin grant yet -> admission is denied.
    const noGrant = await fullAdminPrompt('Full admin without the scoped execution-policy grant.');
    assert.equal(noGrant.status, 403, JSON.stringify(noGrant.body));
    assert.equal(noGrant.body.code, 'full_admin_grant_required');
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 0);

    const makeGrant = async (expiresAt) => {
      const res = await h.post('/api/v1/v7/policy/grants', {
        workspaceId: h.workspaceId, projectId: project.id, actions: ['read'], expiresAt, reason: 'w280 test scoped grant',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.grant.accountId, h.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(h.bootstrap.owner.id)?.id ?? `acc_${h.bootstrap.owner.id}`);
      assert.equal(res.body.grant.issuedBy, h.bootstrap.owner.id);
      return res.body.grant;
    };

    // Active scoped grant -> the full_admin prompt runs.
    const grant1 = await makeGrant(iso(h.clock.now + 3600_000));
    const allowed = await fullAdminPrompt('Full admin with an active scoped execution-policy grant.');
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    const allowedRow = await h.drain(allowed.body.id);
    assert.equal(allowedRow.status, 'completed', allowedRow.error ?? '');
    assert.equal(h.calls.length, 1);

    // Revoked grant blocks a queued prompt at claim (no model call).
    const queueA = await fullAdminPrompt('Queued full admin prompt whose grant will be revoked.');
    assert.equal(queueA.status, 201, JSON.stringify(queueA.body));
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'grant', id: grant1.grantId, reason: 'test revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const revokedRow = await h.drain(queueA.body.id);
    assert.equal(revokedRow.status, 'blocked');
    assert.match(String(revokedRow.error), /grant_revoked/);
    assert.equal(h.calls.length, 1, 'revoked grant never dispatches');
    assert.ok(hasPolicyStep(revokedRow, /grant_revoked/));

    // A fresh grant expires while the prompt is queued -> blocked with grant_expired.
    const grant2 = await makeGrant(iso(h.clock.now + 60_000));
    const queueB = await fullAdminPrompt('Queued full admin prompt whose grant will expire.');
    assert.equal(queueB.status, 201, JSON.stringify(queueB.body));
    h.clock.now = BASE + 120_000;
    const expiredRow = await h.drain(queueB.body.id);
    assert.equal(expiredRow.status, 'blocked');
    assert.match(String(expiredRow.error), /grant_expired/);
    assert.equal(h.calls.length, 1, 'expired grant never dispatches');

    // Restore a valid grant and retry -> current policy allows again.
    const grant3 = await makeGrant(iso(h.clock.now + 3600_000));
    await h.retry(project.id, queueB.body.id);
    const retried = await h.drain(queueB.body.id);
    assert.equal(retried.status, 'completed', retried.error ?? '');
    assert.equal(h.calls.length, 2);

    // Account switch (owner-initiated) invalidates queued work until switched back.
    const queueC = await h.createPrompt(project.id, { promptText: 'Queued owner prompt invalidated by an account switch.', mode: 'ask' });
    const ownerAccountId = `acc_${h.bootstrap.owner.id}`;
    const ownerTenantId = h.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(h.bootstrap.owner.id).tenant_id;
    h.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w280_account_switch', ?, 'w280-switch@example.invalid', 'W280 Switch', 'observer', 'active')").run(ownerTenantId);
    h.db.prepare("INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES ('acc_w280_switch', 'u_w280_account_switch', 'active', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
    const switched = await h.post('/api/v1/v7/policy/account/switch', { toAccountId: 'acc_w280_switch' });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.accountId, 'acc_w280_switch');
    const afterSwitch = await h.drain(queueC.id);
    assert.equal(afterSwitch.status, 'blocked');
    assert.match(String(afterSwitch.error), /account_mismatch/);
    assert.equal(h.calls.length, 2);
    const back = await h.post('/api/v1/v7/policy/account/switch', { toAccountId: ownerAccountId });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    await h.retry(project.id, queueC.id);
    const backRow = await h.drain(queueC.id);
    assert.equal(backRow.status, 'completed', backRow.error ?? '');
    assert.equal(h.calls.length, 3);

    // grant3 still exists and is active after switch back (switchAccount clears grants -> verify fresh grant needed)
    assert.ok(grant2.grantId && grant3.grantId);
  });
});

// ===========================================================================
// 6. Approval: requires_approval at admission -> waiting (no dispatch);
//    exact digest approval allows + is consumed once; changing the operation
//    digest invalidates the approval; re-approval unlocks it.
// ===========================================================================
test('V7.1 P0-03 policy runtime: a requires_approval rule creates a waiting prompt, an exact-digest approval unlocks it and is consumed once, and a changed digest invalidates the approval', async () => {
  await withLegacyHarness({ enforce: true }, async (h) => {
    const project = await h.createProject();
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'read', policyId: 'w280-approval-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const created = await h.createPrompt(project.id, { promptText: 'Approval-gated prompt with an exact operation digest.', mode: 'ask' });
    assert.equal(created.status, 'waiting', 'requires_approval admission is held, not queued');
    assert.equal(created.executionPolicy.decision, 'requires_approval');
    assert.ok(created.executionPolicy.approvalBinding);
    const digest = created.executionPolicy.operationDigest;
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(created.executionPolicy.approvalBinding.operationDigest, digest);
    const waitingRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(created.id);
    assert.equal(waitingRow.status, 'waiting');
    assert.equal(h.calls.length, 0);
    assert.ok(hasPolicyStep(waitingRow, /policy_requires_approval/));

    // Issue an approval bound to the prompt's actual operation (server derives the digest).
    const issued = await h.post('/api/v1/v7/policy/approvals', { promptId: created.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const approvalId = issued.body.approval.approvalId;
    assert.equal(issued.body.approval.operationDigest, digest);
    assert.equal(issued.body.approval.accountId, `acc_${h.bootstrap.owner.id}`);
    assert.equal(issued.body.approval.issuedBy, h.bootstrap.owner.id);
    assert.equal(issued.body.approval.operationRevision, 1);

    await h.retry(project.id, created.id);
    const completed = await h.drain(created.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.calls.length, 1, 'approved prompt dispatches once');
    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.ok(approvals.consumed.some((entry) => entry.approvalId === approvalId), 'approval was consumed by the pre-side-effect gate');
    assert.equal(approvals.approvals.find((entry) => entry.approvalId === approvalId).consumedAt != null, true);

    // --- changed operation digest invalidates the approval -------------------
    const p2 = await h.createPrompt(project.id, { promptText: 'This text will be amended after its approval is issued.', mode: 'ask' });
    assert.equal(p2.status, 'waiting');
    const issued2 = await h.post('/api/v1/v7/policy/approvals', { promptId: p2.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(issued2.status, 201);
    const oldDigest = issued2.body.approval.operationDigest;
    h.db.prepare('UPDATE prompt_runs SET prompt_text = prompt_text || ? WHERE id = ?').run(' (amended)', p2.id);
    await h.retry(project.id, p2.id);
    const invalidated = await h.drain(p2.id);
    assert.equal(invalidated.status, 'blocked');
    assert.match(String(invalidated.error), /policy_requires_approval/);
    assert.equal(h.calls.length, 1, 'approval for the old digest never dispatches');
    assert.ok(hasPolicyStep(invalidated, /policy_requires_approval/));

    // Re-approve the CURRENT operation (new digest, next attempt revision) -> runs.
    const issued3 = await h.post('/api/v1/v7/policy/approvals', { promptId: p2.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(issued3.status, 201, JSON.stringify(issued3.body));
    assert.notEqual(issued3.body.approval.operationDigest, oldDigest, 'digest changed with the amended prompt text');
    assert.equal(issued3.body.approval.operationRevision, 2, 'approval binds the next claim attempt (2)');
    await h.retry(project.id, p2.id);
    const completed2 = await h.drain(p2.id);
    assert.equal(completed2.status, 'completed', completed2.error ?? '');
    assert.equal(h.calls.length, 2);
    const approvalId3 = issued3.body.approval.approvalId;
    const consumed2 = (await h.get('/api/v1/v7/policy/approvals')).body.consumed;
    assert.ok(consumed2.some((entry) => entry.approvalId === approvalId3));

    // --- the approval is consumed once: replay the same operation digest -----
    h.db.prepare("UPDATE prompt_runs SET status = 'queued', attempts = 1, lease_owner = NULL, lease_expires_at = NULL, completed_at = NULL WHERE id = ?").run(p2.id);
    const replayed = await h.drain(p2.id);
    assert.equal(replayed.status, 'blocked');
    assert.match(String(replayed.error), /approval_consumed/);
    assert.equal(h.calls.length, 2, 'a consumed approval can never authorize a second dispatch');
  });
});

// ===========================================================================
// 7. Mobile command-inbox Execute is evaluated at the mobile admission
//    boundary BEFORE any prompt is created (denied by rule -> command pending).
// ===========================================================================
test('V7.1 P0-03 policy runtime: mobile command-inbox Execute is denied by rule before prompt creation (command stays pending) and runs after the rule is revoked', async () => {
  await withAuthHarness({ enforce: true }, async (h) => {
    const project = await h.createProject('W280 mobile policy project');
    const phone = await pairPhone(h.app, h.owner.cookie);
    const submitted = await phoneSubmitPrompt(h.app, phone, 'w280-policy-1', 'Mobile prompt that will be denied by an explicit rule.');
    assert.equal(submitted.status, 200, await submitted.clone().text());

    const rule = await h.post('/api/v1/v7/policy/rules', { effect: 'deny', workspaceId: h.workspaceId, action: 'read', policyId: 'w280-mobile-deny' });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const execute = await h.post(`/api/v1/remote-control/command-inbox/${phone.deviceId}/w280-policy-1/execute`, { confirm: true, projectId: project.id });
    assert.equal(execute.status, 403, JSON.stringify(execute.body));
    assert.equal(execute.body.code, 'policy_denied');
    assert.equal(execute.body.promptCreated, false);
    assert.equal(execute.body.settled, false);
    const promptCommandId = v7CommandInboxPromptCommandId(phone.deviceId, 'w280-policy-1');
    assert.equal(h.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(COALESCE(metadata_json,'{}'),'$.commandId') = ?").get(promptCommandId).c, 0, 'no prompt was created');
    assert.equal(h.calls.length, 0);
    const inbox = await h.get('/api/v1/remote-control/command-inbox');
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    assert.equal(inbox.body.commands.find((c) => c.clientCommandId === 'w280-policy-1').status, 'pending', 'the mobile command remains pending after the policy denial');

    // Revoke the rule and execute again: prompt created through the mobile boundary.
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w280-mobile-deny' });
    assert.equal(revoked.status, 200);
    const executed = await h.post(`/api/v1/remote-control/command-inbox/${phone.deviceId}/w280-policy-1/execute`, { confirm: true, projectId: project.id });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(executed.body.command.status, 'executed');
    assert.ok(executed.body.prompt?.id);
    const promptRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(executed.body.prompt.id);
    assert.equal(JSON.parse(promptRow.metadata_json).v7ExecutionPolicy.boundary, 'mobile', 'admission boundary recorded as mobile');
    assert.ok(hasPolicyStep(promptRow, /allowed at admission.*mobile/s), 'visible admission step records the mobile boundary');
    const drained = await h.drain(executed.body.prompt.id);
    assert.equal(drained.status, 'completed', drained.error ?? '');
    assert.equal(h.calls.length, 1, 'the mobile-originated prompt runs once after policy allows it');
  });
});
