// V10 R05 SW-590 — independent validation of the SW-583 Steer HTTP route + queue UI.
//
// This file is NOT a copy of the w583 subject tests: it re-derives the expected
// contract from docs/implementation/workstreams/v10-r05-queue-http-steer-fault-evidence.md
// and drives the real createApp() runtime through its public HTTP surface only
// (plus read-only SQLite row inspection to prove what did and did not change).
//
// REAL here: temp-file SQLite through all migrations, temp dataDir, the real
// Hono routes and central auth gate, a real loopback synthetic IdP session for
// the owner and a signed-in non-owner, the real DurablePromptScheduler claims,
// the real stop-control ledger and prompt_revisions rows. The ONLY synthetic
// pieces are the deterministic gated worker body and the injected fixed clock.
// No model/provider/network call; no OS process kill.
//
// Keychain-free: no Keychain/SecureStore/credentials module or test is imported
// or executed; only this file and its temp directories are touched.
//
// The optional live-Chromium case at the bottom is opt-in:
//   SHALL_V10_R05_W590_BROWSER=1 node --test apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-12-23T14:00:00.000Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { tries = 800, delay = 10, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

const CLIENT_ID = '1234567890-w590r05.apps.googleusercontent.com';
const CLIENT_SECRET = 'w590-r05-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43290/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w590r05-owner', email: 'w590r05-owner@example.invalid', email_verified: true,
  name: 'W590 R05 Owner', picture: 'https://example.invalid/w590-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w590r05-second', email: 'w590r05-second@example.invalid', email_verified: true,
  name: 'W590 R05 Second', picture: 'https://example.invalid/w590-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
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
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, ownerUserId, subject, idempotencyKey) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w590-r05-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w590-r05-test-verified-identity' },
  });
}

function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts, promptText: run.prompt_text });
    if (ctx.signal?.aborted) return Promise.resolve({ status: 'cancelled', error: String(ctx.signal.reason ?? '') });
    return new Promise((resolve) => {
      const entry = { resolve };
      pending.set(run.id, entry);
      const settleCancelled = () => {
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolve({ status: 'cancelled', error: String(ctx.signal?.reason ?? 'reason') });
      };
      ctx.signal?.addEventListener('abort', settleCancelled, { once: true });
      if (ctx.signal?.aborted) settleCancelled();
    });
  };
  return {
    worker, calls, pending,
    resolve(runId, result = { status: 'completed', output: 'synthetic done' }) {
      const entry = pending.get(runId);
      if (!entry) throw new Error(`no pending synthetic worker for ${runId}`);
      pending.delete(runId);
      entry.resolve(result);
    },
  };
}

function makeRuntime({ dir, clock, gated, provider, dbFile = 'steer-validation.db' }) {
  return createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, dbFile), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    authTestIdp: provider,
    queueUndoWindowMs: 120_000, queueCancelAckTimeoutMs: 300,
    pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 10,
      worker: gated.worker,
    },
  });
}

async function closeRuntime(runtime) {
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 150 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}

function apiFor(app, cookie = null) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data, headers: res.headers };
  };
  return {
    raw: call,
    post: (path, body, headers = {}) => call('POST', path, body ?? {}, headers),
    get: (path) => call('GET', path),
    patch: (path, body) => call('PATCH', path, body ?? {}),
    del: (path, body) => call('DELETE', path, body ?? {}),
  };
}

function seedSecondAccount(runtime) {
  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w590_second', ?, 'W590 Second Org')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w590_second', ?, 'w590-second@example.invalid', 'W590 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w590_second', 'u_w590_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w590_second', 'o_w590_second', 'W590 Second Workspace')").run();
}

async function withAuthRuntime(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w590-r05-'));
      const clock = { now: BASE };
      const gated = createGatedWorker();
      let runtime = makeRuntime({ dir, clock, gated, provider });
      try {
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w590-r05-link-owner');
        seedSecondAccount(runtime);
        await linkIdentity(runtime, 'u_w590_second', SECOND_USER.sub, 'w590-r05-link-second');
        const owner = await signIn(runtime.app);
        const second = await signIn(runtime.app, { params: { test_user: '1' } });
        const ctx = {
          dir, clock, gated, provider, ownerCookie: owner.cookie, secondCookie: second.cookie,
          get runtime() { return runtime; },
          api() { return apiFor(runtime.app, owner.cookie); },
          secondApi() { return apiFor(runtime.app, second.cookie); },
          async restart() {
            await closeRuntime(runtime);
            runtime = makeRuntime({ dir, clock, gated, provider });
            return runtime;
          },
        };
        return await run(ctx);
      } finally {
        await closeRuntime(runtime);
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    await provider.close();
  }
}

async function createProject(api, workspaceId, name) {
  const res = await api.post('/api/v1/projects', { name, workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createPrompt(api, projectId, promptText, extra = {}) {
  const res = await api.post('/api/v1/prompts', { projectId, promptText, mode: 'ask', ...extra });
  assert.equal(res.status, 201, `prompt create failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

function rowOf(runtime, id) {
  return runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
}

function revisionRows(runtime, id) {
  return runtime.db.prepare('SELECT * FROM prompt_revisions WHERE prompt_id = ? ORDER BY rowid').all(id);
}

function revisionCount(runtime, id) {
  return revisionRows(runtime, id).length;
}

// The ONLY columns a Steer is allowed to move: the appended prompt text, its
// optimistic version, the structured steer metadata, the recorded step and
// updated_at. Everything else (status, lease_*, heartbeat_at, attempts,
// cancel_requested, position, priority, scheduled_for, started_at, ...) is
// compared byte-for-byte below.
const STEER_ALLOWED_COLUMNS = new Set(['prompt_text', 'version', 'metadata_json', 'steps_json', 'updated_at']);
function frozenColumns(runtime, id) {
  const row = rowOf(runtime, id);
  const out = {};
  for (const key of Object.keys(row)) {
    if (!STEER_ALLOWED_COLUMNS.has(key)) out[key] = row[key];
  }
  return JSON.parse(JSON.stringify(out));
}

// ---------------------------------------------------------------------------
// 1. Owner-only real HTTP surface: signed-out 401, non-owner denial even with
//    a shared prompt WRITE grant, spoof header refused, body actor ignored,
//    explicit 405 + Allow: POST.
// ---------------------------------------------------------------------------
test('V10 R05 steer validation w590: owner-only gate, shared-grant denial, spoof refusal, 405/Allow', async () => {
  await withAuthRuntime(async (ctx) => {
    const runtime = ctx.runtime;
    const db = runtime.db;
    const api = ctx.api();
    const projectId = await createProject(api, runtime.bootstrap.workspaceId, 'W590 owner-only gate');
    const p = await createPrompt(api, projectId, 'owner-only gate original');
    const steerPath = `/api/v1/prompts/${p.id}/steer`;
    const before = JSON.parse(JSON.stringify(rowOf(runtime, p.id)));
    assert.equal(before.version, 1);
    assert.equal(before.status, 'queued');

    // Signed-out POST -> 401 from the real central session gate, no write.
    const anon = apiFor(runtime.app);
    const anonRes = await anon.post(steerPath, { projectId, expectedRevision: 1, guidance: 'anonymous steer must fail' });
    assert.equal(anonRes.status, 401, JSON.stringify(anonRes.body));
    assert.equal(rowOf(runtime, p.id).version, 1);

    // Signed-in non-owner with no access: denied by the authz gate (403/404).
    const second = ctx.secondApi();
    const noShare = await second.post(steerPath, { projectId, expectedRevision: 1, guidance: 'unshared non-owner' });
    assert.ok([403, 404].includes(noShare.status), `unshared non-owner -> ${noShare.status} ${JSON.stringify(noShare.body)}`);
    assert.match(String(noShare.body?.code ?? ''), /^authz\//);
    assert.equal(rowOf(runtime, p.id).version, 1);

    // Share the prompt read+write with the second account. Prove the grant is
    // live (read works), then prove Steer is STILL refused for the non-owner.
    const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id)?.id;
    const secondAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get('u_w590_second')?.id;
    assert.ok(ownerAccountId && secondAccountId, 'both linked accounts exist');
    const share = runtime.resourceShareService.createShare({
      actorAccountId: ownerAccountId, resourceType: 'prompt', resourceId: p.id,
      accountId: secondAccountId, actions: ['read', 'write'],
    });
    assert.ok(share?.id, 'prompt read+write share created');
    const sharedRead = await second.get(`/api/v1/prompts/${p.id}?projectId=${projectId}`);
    assert.equal(sharedRead.status, 200, `shared read should be allowed, got ${sharedRead.status} ${JSON.stringify(sharedRead.body)}`);
    const sharedSteer = await second.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'shared write grant must not authorize instance-owner Steer',
    });
    assert.equal(sharedSteer.status, 403, JSON.stringify(sharedSteer.body));
    assert.equal(sharedSteer.body.code, 'steer/owner-only');
    assert.equal(rowOf(runtime, p.id).version, 1, 'shared write grant never authorizes Steer');

    // Caller-supplied identity header is refused before the handler.
    const spoofHeader = await runtime.app.request(`http://localhost${steerPath}`, {
      method: 'POST',
      headers: { cookie: ctx.ownerCookie, 'content-type': 'application/json', 'x-shall-owner': 'true' },
      body: JSON.stringify({ projectId, expectedRevision: 1, guidance: 'spoofed owner header' }),
    });
    assert.equal(spoofHeader.status, 400, `spoofed header -> ${spoofHeader.status}`);
    assert.equal((await spoofHeader.json()).code, 'principal/self-asserted-identity');
    assert.equal(rowOf(runtime, p.id).version, 1);

    // Body actor / owner / role fields are ignored: the session owner is recorded.
    const steered = await api.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'owner guidance via real HTTP', commandId: 'w590-gate-1',
      actorUserId: 'u_attacker', ownerUserId: 'u_attacker', accountId: 'acc_attacker',
      role: 'owner', isInstanceOwner: true, actor: 'u_attacker',
    });
    assert.equal(steered.status, 200, JSON.stringify(steered.body));
    assert.equal(steered.body.steered, true);
    assert.equal(steered.body.version, 2);
    assert.equal(steered.body.guidance.actor, runtime.bootstrap.owner.id, 'server-derived actor, not the body actor');
    assert.equal(steered.body.guidance.fromRevision, 1);
    assert.equal(steered.body.guidance.toRevision, 2);
    const afterMeta = JSON.parse(rowOf(runtime, p.id).metadata_json);
    assert.equal(afterMeta.steer.guidance[0].actor, runtime.bootstrap.owner.id);
    assert.equal(JSON.stringify(afterMeta).includes('u_attacker'), false, 'spoofed actor is never persisted');

    // Non-POST methods: explicit 405 + Allow: POST (auth gate still first for anon).
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const res = await runtime.app.request(`http://localhost${steerPath}`, {
        method, headers: { cookie: ctx.ownerCookie },
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status}`);
      assert.equal(res.headers.get('allow'), 'POST');
      if (method !== 'HEAD') assert.equal((await res.json()).code, 'steer/method-not-allowed');
    }
    const anonGet = await runtime.app.request(`http://localhost${steerPath}`, { method: 'GET' });
    assert.equal(anonGet.status, 401, 'signed-out non-POST is rejected by the auth gate before the 405 handler');
    assert.equal(rowOf(runtime, p.id).version, 2, 'refused methods did not move the row');
  });
});

// ---------------------------------------------------------------------------
// 2. expectedRevision conflicts never overwrite; commandId / Idempotency-Key
//    replay the same response; same key + different payload is a conflict;
//    concurrent same-command and concurrent revision races settle to one win.
// ---------------------------------------------------------------------------
test('V10 R05 steer validation w590: revision conflict, idempotent replay, command conflict, concurrent races', async () => {
  await withAuthRuntime(async (ctx) => {
    const runtime = ctx.runtime;
    const api = ctx.api();
    const projectId = await createProject(api, runtime.bootstrap.workspaceId, 'W590 revision/idempotency');
    const p = await createPrompt(api, projectId, 'revision original prompt text');
    const steerPath = `/api/v1/prompts/${p.id}/steer`;

    // Invalid input is mapped to 400 and changes nothing.
    for (const [body, pattern] of [
      [{ projectId, expectedRevision: 1, guidance: '   ' }, /guidance/],
      [{ projectId, guidance: 'missing revision' }, /expectedRevision/],
      [{ projectId, expectedRevision: 0, guidance: 'zero revision' }, /expectedRevision/],
      [{ projectId, expectedRevision: 1, guidance: 'x'.repeat(20001) }, /guidance/],
    ]) {
      const res = await api.post(steerPath, body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 80)} -> ${res.status}`);
      assert.equal(res.body.code, 'steer/invalid-input');
      assert.match(String(res.body.error), pattern);
    }
    assert.equal(rowOf(runtime, p.id).version, 1);
    assert.equal(revisionCount(runtime, p.id), 0);

    // First steer: 1 -> 2, guidance appended, pre-steer snapshot captured.
    const first = await api.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'first owner guidance', commandId: 'w590-key-1',
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.version, 2);
    assert.equal(first.body.expectedRevision, 1);
    assert.equal(first.body.status, 'queued');
    assert.match(first.body.prompt.promptText, /revision original prompt text/);
    assert.match(first.body.prompt.promptText, /\[Owner steer guidance\] rev 2\nfirst owner guidance\n\[\/Owner steer guidance\]/);
    const afterFirst = rowOf(runtime, p.id);
    assert.equal(afterFirst.version, 2);
    const firstRevisions = revisionRows(runtime, p.id);
    assert.equal(firstRevisions.length, 1);
    assert.equal(firstRevisions[0].version, 1);
    assert.equal(firstRevisions[0].prompt_text, 'revision original prompt text');
    assert.equal(firstRevisions[0].changed_by, runtime.bootstrap.owner.id);
    assert.equal(firstRevisions[0].created_at, new Date(BASE).toISOString());

    // Same key + same payload replays the identical result, no extra revision.
    const replay = await api.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'first owner guidance', commandId: 'w590-key-1',
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.version, 2);
    assert.equal(replay.body.guidance.id, first.body.guidance.id);
    assert.equal(replay.body.prompt.promptText, first.body.prompt.promptText);
    assert.equal(rowOf(runtime, p.id).version, 2, 'replay adds no revision');
    assert.equal(revisionCount(runtime, p.id), 1);
    assert.equal(rowOf(runtime, p.id).prompt_text, afterFirst.prompt_text);

    // Same key + different payload/guidance/revision is a command conflict.
    for (const body of [
      { projectId, expectedRevision: 1, guidance: 'different guidance under the same key', commandId: 'w590-key-1' },
      { projectId, expectedRevision: 2, guidance: 'first owner guidance', commandId: 'w590-key-1' },
    ]) {
      const conflict = await api.post(steerPath, body);
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
      assert.equal(conflict.body.code, 'steer/command-conflict');
    }
    assert.equal(rowOf(runtime, p.id).version, 2);
    assert.equal(revisionCount(runtime, p.id), 1);

    // Stale expectedRevision -> 409 steer/ no overwrite: exact currentRevision reported.
    const stale = await api.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'STALE-WRITER-MUST-NOT-WRITE', commandId: 'w590-stale-1',
    });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'steer/revision-conflict');
    assert.equal(stale.body.currentRevision, 2);
    assert.equal(stale.body.expectedRevision, 1);
    assert.equal(stale.body.promptStatus, 'queued');
    assert.equal(rowOf(runtime, p.id).version, 2);
    assert.equal(rowOf(runtime, p.id).prompt_text.includes('STALE-WRITER-MUST-NOT-WRITE'), false);
    assert.equal(revisionCount(runtime, p.id), 1);
    assert.equal(
      runtime.db.prepare('SELECT 1 AS present FROM workforce_settings WHERE key = ?').get('v7steer:w590-stale-1'),
      undefined,
      'a refused steer writes no idempotency receipt',
    );

    // Idempotency-Key header is honored and replays the same way.
    const viaHeader = await api.post(steerPath, {
      projectId, expectedRevision: 2, guidance: 'guidance via Idempotency-Key header',
    }, { 'idempotency-key': 'w590-header-key' });
    assert.equal(viaHeader.status, 200, JSON.stringify(viaHeader.body));
    assert.equal(viaHeader.body.version, 3);
    assert.equal(viaHeader.body.guidance.commandId, 'w590-header-key');
    const headerReplay = await api.post(steerPath, {
      projectId, expectedRevision: 2, guidance: 'guidance via Idempotency-Key header',
    }, { 'idempotency-key': 'w590-header-key' });
    assert.equal(headerReplay.status, 200);
    assert.equal(headerReplay.body.idempotent, true);
    assert.equal(headerReplay.body.version, 3);
    assert.equal(revisionCount(runtime, p.id), 2);
    const headerConflict = await api.post(steerPath, {
      projectId, expectedRevision: 2, guidance: 'different guidance via the header key',
    }, { 'idempotency-key': 'w590-header-key' });
    assert.equal(headerConflict.status, 409);
    assert.equal(headerConflict.body.code, 'steer/command-conflict');

    // Prompt text carries both guidance blocks, in order.
    const afterHeader = rowOf(runtime, p.id);
    assert.equal(afterHeader.version, 3);
    assert.ok(afterHeader.prompt_text.indexOf('first owner guidance') < afterHeader.prompt_text.indexOf('guidance via Idempotency-Key header'));
    assert.equal(revisionCount(runtime, p.id), 2);

    // Concurrent DIFFERENT commands with the same expectedRevision: exactly one winner.
    const race = await createPrompt(api, projectId, 'concurrent revision race prompt');
    const racePath = `/api/v1/prompts/${race.id}/steer`;
    const raceResults = await Promise.all([1, 2, 3, 4].map((n) => api.post(racePath, {
      projectId, expectedRevision: 1, guidance: `race candidate ${n}`, commandId: `w590-race-${n}`,
    })));
    const winners = raceResults.filter((res) => res.status === 200);
    const conflicts = raceResults.filter((res) => res.status === 409);
    assert.equal(winners.length, 1, JSON.stringify(raceResults.map((res) => [res.status, res.body?.code])));
    assert.equal(conflicts.length, 3);
    for (const res of conflicts) {
      assert.equal(res.body.code, 'steer/revision-conflict');
      assert.equal(res.body.currentRevision, 2);
    }
    assert.equal(rowOf(runtime, race.id).version, 2);
    assert.equal(revisionCount(runtime, race.id), 1);
    assert.equal(JSON.parse(rowOf(runtime, race.id).metadata_json).steer.guidance.length, 1);

    // Concurrent SAME commandId: all 200, exactly one revision and one guidance.
    const same = await createPrompt(api, projectId, 'concurrent same command prompt');
    const samePath = `/api/v1/prompts/${same.id}/steer`;
    const sameResults = await Promise.all([1, 2, 3, 4].map(() => api.post(samePath, {
      projectId, expectedRevision: 1, guidance: 'same concurrent guidance', commandId: 'w590-concurrent-same',
    })));
    for (const res of sameResults) assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(new Set(sameResults.map((res) => res.body.version)).size, 1);
    assert.equal(new Set(sameResults.map((res) => res.body.guidance.id)).size, 1);
    assert.equal(sameResults.filter((res) => res.body.idempotent === true).length, 3);
    assert.equal(revisionCount(runtime, same.id), 1);
    assert.equal(JSON.parse(rowOf(runtime, same.id).metadata_json).steer.guidance.length, 1);
  });
});

// ---------------------------------------------------------------------------
// 3. Stop pause is reported, never cleared. Guidance is durable across a
//    process-level restart; the next REAL scheduler claim sees it; create and
//    send-now stay blocked; no status/lease/scheduler field changes.
// ---------------------------------------------------------------------------
test('V10 R05 steer validation w590: Stop stays paused, restart keeps guidance, next real claim receives it', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W590 Stop + restart');
    const active = await createPrompt(api, projectId, 'active before pause');
    const queued = await createPrompt(api, projectId, 'queued before steer', { title: 'Queued to steer' });
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(active.id), { label: 'active prompt claimed' });

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w590 pause before steer',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const barrierId = pause.body.barrierId;
    assert.equal(pause.body.view.display, 'paused');

    ctx.gated.resolve(active.id, { status: 'completed', output: 'pre-pause run done' });
    await waitFor(() => rowOf(ctx.runtime, active.id).status === 'completed', { label: 'active prompt completed' });
    const stopStateBefore = JSON.stringify(
      ctx.runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get('v7.stopControl.state.v1'),
    );
    const stopGatesBefore = JSON.stringify(
      ctx.runtime.db.prepare('SELECT * FROM stop_control_gates ORDER BY barrier_id').all(),
    );

    const beforeSteer = JSON.parse(JSON.stringify(rowOf(ctx.runtime, queued.id)));
    assert.equal(beforeSteer.status, 'queued');
    assert.equal(beforeSteer.lease_owner, null);
    assert.equal(beforeSteer.cancel_requested, 0);
    const frozenBefore = frozenColumns(ctx.runtime, queued.id);

    // Owner Steer through real HTTP while the pause barrier is active.
    const steered = await api.post(`/api/v1/prompts/${queued.id}/steer`, {
      projectId, expectedRevision: 1,
      guidance: 'Steer: use only the synthetic fixture and report the exact write.',
      commandId: 'w590-steer-paused',
    });
    assert.equal(steered.status, 200, JSON.stringify(steered.body));
    assert.equal(steered.body.steered, true);
    assert.equal(steered.body.version, 2);
    assert.equal(steered.body.status, 'queued', 'Steer leaves the status queued');
    assert.equal(steered.body.dispatchBlocked, true, 'the Stop probe is reported');
    assert.ok(steered.body.blockedReasons.some((b) => b.code === 'stop/claim-revoked'), JSON.stringify(steered.body.blockedReasons));
    assert.ok(steered.body.blockedReasons[0].barrierIds.includes(barrierId), 'the active pause barrier id is reported');

    const afterSteer = rowOf(ctx.runtime, queued.id);
    assert.equal(afterSteer.version, 2);
    assert.equal(afterSteer.status, 'queued');
    assert.equal(afterSteer.cancel_requested, 0);
    assert.equal(afterSteer.lease_owner, null);
    assert.match(afterSteer.prompt_text, /queued before steer/);
    assert.match(afterSteer.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.match(afterSteer.prompt_text, /Steer: use only the synthetic fixture/);
    assert.deepEqual(frozenColumns(ctx.runtime, queued.id), frozenBefore,
      'status/lease/position/priority/scheduler-timing/cancel fields must be byte-identical after Steer');
    const afterMeta = JSON.parse(afterSteer.metadata_json);
    assert.equal(afterMeta.steer.guidance.length, 1);
    assert.equal(afterMeta.steer.lastRevision, 2);
    assert.equal(afterMeta.steer.guidance[0].text, 'Steer: use only the synthetic fixture and report the exact write.');
    assert.ok(JSON.parse(afterSteer.steps_json).some((s) => s.label === 'Steer guidance'));
    assert.equal(revisionCount(ctx.runtime, queued.id), 1, 'pre-steer prompt_text snapshot exists');
    assert.equal(revisionRows(ctx.runtime, queued.id)[0].prompt_text, 'queued before steer');
    assert.equal(
      JSON.stringify(ctx.runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get('v7.stopControl.state.v1')),
      stopStateBefore,
      'the stop-control state row is byte-identical after the Steer probe',
    );
    assert.equal(
      JSON.stringify(ctx.runtime.db.prepare('SELECT * FROM stop_control_gates ORDER BY barrier_id').all()),
      stopGatesBefore,
      'the stop-control gate projection is byte-identical after the Steer probe',
    );

    // Stop is still paused with the SAME active barrier; Steer did not clear it.
    const statusAfter = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.body.display, 'paused');
    assert.equal(statusAfter.body.stopped, false);
    assert.ok(statusAfter.body.activeBarrierIds.includes(barrierId));

    // The paused queued prompt is not claimed; create/send-now remain blocked.
    await sleep(100);
    assert.equal(ctx.gated.pending.has(queued.id), false, 'Steer never dispatches the prompt');
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);
    const blockedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'still blocked after steer' });
    assert.equal(blockedCreate.status, 409, JSON.stringify(blockedCreate.body));
    assert.equal(blockedCreate.body.code, 'stop/claim-revoked');
    const blockedSend = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId });
    assert.equal(blockedSend.status, 409, JSON.stringify(blockedSend.body));
    assert.equal(blockedSend.body.code, 'stop/claim-revoked');
    assert.equal(rowOf(ctx.runtime, queued.id).version, 2, 'a refused send-now did not change the steered revision');
    const statusStill = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(statusStill.body.display, 'paused');
    assert.deepEqual(statusStill.body.activeBarrierIds, [barrierId]);

    // ---- process-level restart on the same SQLite file + dataDir ----
    await ctx.restart();
    const afterRestart = ctx.api();
    const restoredStop = await afterRestart.get('/api/v1/v7/stop-control/status');
    assert.equal(restoredStop.status, 200, JSON.stringify(restoredStop.body));
    assert.equal(restoredStop.body.display, 'paused');
    assert.deepEqual(restoredStop.body.activeBarrierIds, [barrierId]);
    const restoredPrompt = await afterRestart.get(`/api/v1/prompts/${queued.id}?projectId=${projectId}`);
    assert.equal(restoredPrompt.status, 200, JSON.stringify(restoredPrompt.body));
    assert.equal(restoredPrompt.body.version, 2);
    assert.match(restoredPrompt.body.prompt_text ?? restoredPrompt.body.promptText ?? '', /\[Owner steer guidance\] rev 2/);
    assert.match(restoredPrompt.body.prompt_text ?? restoredPrompt.body.promptText ?? '', /Steer: use only the synthetic fixture/);
    const restoredRevisions = await afterRestart.get(`/api/v1/prompts/${queued.id}/revisions?projectId=${projectId}`);
    assert.equal(restoredRevisions.status, 200, JSON.stringify(restoredRevisions.body));
    assert.equal(restoredRevisions.body.revisions.length, 1, 'the pre-steer snapshot survives the restart');

    // After restart the restored barrier still blocks the claim.
    ctx.runtime.scheduler.start();
    await sleep(100);
    assert.equal(ctx.gated.pending.has(queued.id), false, 'the restored barrier still blocks the steered prompt');
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);
    assert.equal(rowOf(ctx.runtime, queued.id).status, 'queued');

    // Fresh digest-bound resume; the real scheduler then claims the steered revision.
    const preview = await afterRestart.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await afterRestart.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'w590-reauth-1', grantedAt: ctx.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    ctx.runtime.scheduler.kick();
    await waitFor(() => ctx.gated.pending.has(queued.id), { label: 'steered prompt claimed after resume' });
    const claimed = ctx.gated.calls.find((call) => call.id === queued.id);
    assert.ok(claimed, 'the next real claim exists');
    assert.match(claimed.promptText, /queued before steer/);
    assert.match(claimed.promptText, /\[Owner steer guidance\] rev 2/);
    assert.match(claimed.promptText, /Steer: use only the synthetic fixture and report the exact write\./);
    assert.equal(rowOf(ctx.runtime, queued.id).status, 'running');
    ctx.gated.resolve(queued.id, { status: 'completed', output: 'steered run done' });
    await waitFor(() => rowOf(ctx.runtime, queued.id).status === 'completed', { label: 'steered prompt completed' });

    // A completed prompt is no longer steerable.
    const tooLate = await afterRestart.post(`/api/v1/prompts/${queued.id}/steer`, {
      projectId, expectedRevision: Number(rowOf(ctx.runtime, queued.id).version), guidance: 'too late',
    });
    assert.equal(tooLate.status, 409, JSON.stringify(tooLate.body));
    assert.equal(tooLate.body.code, 'steer/invalid-state');
  });
});

// ---------------------------------------------------------------------------
// 4. Only queued/waiting prompts are steerable; running/cancelled/tombstoned
//    are refused and no refusal writes a revision or mutates the row.
// ---------------------------------------------------------------------------
test('V10 R05 steer validation w590: queued/waiting accepted, running/cancelled/tombstoned refused unchanged', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const runtime = ctx.runtime;
    const projectId = await createProject(api, runtime.bootstrap.workspaceId, 'W590 eligibility');
    const running = await createPrompt(api, projectId, 'running prompt base');
    runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(running.id), { label: 'running prompt claimed' });

    // A waiting prompt (queueOnly while the lane is occupied) is steerable.
    const waiting = await createPrompt(api, projectId, 'waiting prompt base', { queueOnly: true });
    assert.equal(waiting.status, 'waiting');
    const waitingBefore = JSON.parse(JSON.stringify(rowOf(runtime, waiting.id)));
    const waited = await api.post(`/api/v1/prompts/${waiting.id}/steer`, {
      projectId, expectedRevision: Number(waitingBefore.version), guidance: 'waiting prompt guidance',
    });
    assert.equal(waited.status, 200, JSON.stringify(waited.body));
    assert.equal(waited.body.status, 'waiting');
    assert.equal(waited.body.version, 2);
    const waitingAfter = rowOf(runtime, waiting.id);
    assert.equal(waitingAfter.status, 'waiting');
    assert.equal(waitingAfter.lease_owner, null);
    assert.match(waitingAfter.prompt_text, /\[Owner steer guidance\] rev 2\nwaiting prompt guidance/);
    assert.equal(revisionCount(runtime, waiting.id), 1);

    // A claimed/running prompt -> 409 steer/claimed, row untouched.
    const runningBefore = JSON.parse(JSON.stringify(rowOf(runtime, running.id)));
    assert.equal(runningBefore.status, 'running');
    const claimedRes = await api.post(`/api/v1/prompts/${running.id}/steer`, {
      projectId, expectedRevision: Number(runningBefore.version), guidance: 'must not edit a running prompt',
    });
    assert.equal(claimedRes.status, 409, JSON.stringify(claimedRes.body));
    assert.equal(claimedRes.body.code, 'steer/claimed');
    assert.equal(claimedRes.body.promptStatus, 'running');
    assert.deepEqual(JSON.parse(JSON.stringify(rowOf(runtime, running.id))), runningBefore, 'running row is byte-identical');
    assert.equal(revisionCount(runtime, running.id), 0);

    // Complete it -> steer/invalid-state, still no write.
    ctx.gated.resolve(running.id, { status: 'completed', output: 'synthetic done' });
    await waitFor(() => rowOf(runtime, running.id).status === 'completed', { label: 'running prompt completed' });
    const completedBefore = JSON.parse(JSON.stringify(rowOf(runtime, running.id)));
    const completedRes = await api.post(`/api/v1/prompts/${running.id}/steer`, {
      projectId, expectedRevision: Number(completedBefore.version), guidance: 'too late for completed',
    });
    assert.equal(completedRes.status, 409, JSON.stringify(completedRes.body));
    assert.equal(completedRes.body.code, 'steer/invalid-state');
    assert.equal(completedRes.body.promptStatus, 'completed');
    assert.deepEqual(JSON.parse(JSON.stringify(rowOf(runtime, running.id))), completedBefore, 'completed row is byte-identical');
    assert.equal(revisionCount(runtime, running.id), 0);

    // Cancelled through the real route -> 409 (cancelled flag or invalid-state), unchanged.
    const cancelled = await createPrompt(api, projectId, 'cancel me prompt');
    const cancel = await api.post(`/api/v1/prompts/${cancelled.id}/cancel`, { projectId, reason: 'w590 steer refusal' });
    assert.ok([200, 202].includes(cancel.status), JSON.stringify(cancel.body));
    await waitFor(() => ['cancelled', 'cancelling'].includes(rowOf(runtime, cancelled.id).status), { label: 'prompt cancelled' });
    const cancelledBefore = JSON.parse(JSON.stringify(rowOf(runtime, cancelled.id)));
    const cancelledSteer = await api.post(`/api/v1/prompts/${cancelled.id}/steer`, {
      projectId, expectedRevision: Number(cancelledBefore.version), guidance: 'must not steer cancelled',
    });
    assert.equal(cancelledSteer.status, 409, JSON.stringify(cancelledSteer.body));
    assert.ok(['steer/cancelled', 'steer/invalid-state'].includes(cancelledSteer.body.code), JSON.stringify(cancelledSteer.body));
    assert.deepEqual(JSON.parse(JSON.stringify(rowOf(runtime, cancelled.id))), cancelledBefore, 'cancelled row is byte-identical');
    assert.equal(revisionCount(runtime, cancelled.id), 0);

    // Explicit cancel_requested flag on an otherwise queued row -> steer/cancelled.
    const flagged = await createPrompt(api, projectId, 'cancel-flagged queued prompt');
    runtime.db.prepare('UPDATE prompt_runs SET cancel_requested = 1 WHERE id = ?').run(flagged.id);
    const flaggedBefore = JSON.parse(JSON.stringify(rowOf(runtime, flagged.id)));
    const flaggedRes = await api.post(`/api/v1/prompts/${flagged.id}/steer`, {
      projectId, expectedRevision: Number(flaggedBefore.version), guidance: 'must not steer cancel-flagged',
    });
    assert.equal(flaggedRes.status, 409, JSON.stringify(flaggedRes.body));
    assert.equal(flaggedRes.body.code, 'steer/cancelled');
    assert.deepEqual(JSON.parse(JSON.stringify(rowOf(runtime, flagged.id))), flaggedBefore, 'cancel-flagged row is byte-identical');
    assert.equal(revisionCount(runtime, flagged.id), 0);

    // Tombstoned prompt -> 409 steer/deleted, unchanged revision/text.
    const tomb = await createPrompt(api, projectId, 'tombstone me prompt');
    const del = await api.del(`/api/v1/prompts/${tomb.id}/queue`, {
      projectId, expectedRevision: Number(rowOf(runtime, tomb.id).version), commandId: 'w590-tombstone',
    });
    assert.ok([200, 202].includes(del.status), JSON.stringify(del.body));
    const tombBefore = JSON.parse(JSON.stringify(rowOf(runtime, tomb.id)));
    assert.ok(String(tombBefore.metadata_json).includes('tombstone'));
    const tombRes = await api.post(`/api/v1/prompts/${tomb.id}/steer`, {
      projectId, expectedRevision: Number(tombBefore.version), guidance: 'must not steer deleted',
    });
    assert.equal(tombRes.status, 409, JSON.stringify(tombRes.body));
    assert.equal(tombRes.body.code, 'steer/deleted');
    assert.deepEqual(JSON.parse(JSON.stringify(rowOf(runtime, tomb.id))), tombBefore, 'tombstoned row is byte-identical');
    assert.equal(revisionCount(runtime, tomb.id), 0);

    // Wrong / missing prompt+project scope is a mapped 404, never a silent write.
    const wrongProject = await api.post(`/api/v1/prompts/${waiting.id}/steer`, {
      projectId: 'prj_w590_missing', expectedRevision: 2, guidance: 'wrong project',
    });
    assert.equal(wrongProject.status, 404, JSON.stringify(wrongProject.body));
    assert.match(String(wrongProject.body.error), /project not found|not found/i);
    assert.equal(rowOf(runtime, waiting.id).version, 2);
  });
});

// ---------------------------------------------------------------------------
// 5. OPT-IN live Chromium (keychain-free, loopback only, legacy local mode):
//    real /v3 queue UI renders Steer only for queued/waiting; explicit confirm
//    is disabled until non-whitespace guidance exists; a real out-of-band queue
//    edit produces a real 409 that preserves typed guidance + Reload; Stop is
//    never cleared and still blocks create/send-now; Escape returns focus.
//
//    Run with:  SHALL_V10_R05_W590_BROWSER=1 \
//               node --test apps/local-runtime/test/v10-r05-steer-route-ui-validation.test.js
// ---------------------------------------------------------------------------
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const BROWSER_RUN = process.env.SHALL_V10_R05_W590_BROWSER === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = BROWSER_RUN ? loadPlaywright() : null;
const BROWSER_SKIP = !BROWSER_RUN
  ? 'opt-in live Chromium UI validation: set SHALL_V10_R05_W590_BROWSER=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

function createBrowserWorkerControl() {
  const gates = new Map();
  const started = [];
  const worker = async (run, ctx = {}) => {
    started.push(run.id);
    return await new Promise((resolveOutcome) => {
      let settled = false;
      const done = (outcome) => { if (!settled) { settled = true; resolveOutcome(outcome); } };
      gates.set(run.id, () => done({ status: 'completed', output: `deterministic validation completion for ${run.id}` }));
      if (ctx.signal) ctx.signal.addEventListener('abort', () => done({ status: 'cancelled' }), { once: true });
    });
  };
  const releaseAll = () => { for (const [id, gate] of [...gates]) { gates.delete(id); gate(); } };
  return { worker, started, gates, releaseAll };
}

test('V10 R05 steer validation w590 browser: visible only queued/waiting, disabled confirm, real 409 + Reload, Stop preserved, Escape focus', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w590-r05-browser-validation@shall.test';
  process.env.SHALL_OWNER_NAME = 'W590 R05 Browser Validation Owner';

  const { serve } = await import('@hono/node-server');
  const tempBase = mkdtempSync(join(tmpdir(), 'shall-w590-steer-browser-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  const control = createBrowserWorkerControl();
  let runtime = null; let server = null; let browser = null; let page = null;
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const serverErrors = [];
  const steerPosts = [];

  try {
    runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath: ':memory:', dataDir, autoStartScheduler: true,
      queueUndoWindowMs: 120000,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000,
        heartbeatMs: 5000, monitorMs: 10, worker: control.worker,
      },
    });
    const ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non JSON */ }
      return { status: res.status, body: json };
    };
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'W590 R05 Steering Browser Validation' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const getPrompt = async (id) => {
      const res = await api('GET', `/api/v1/prompts/${id}?projectId=${projectId}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const createPrompt = async (promptText, extra = {}) => {
      const res = await api('POST', '/api/v1/prompts', { projectId, promptText, mode: 'ask', ...extra });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };

    const active = await createPrompt('W590 browser active prompt');
    await waitFor(() => control.gates.has(active.id), { label: 'active prompt claimed by the real scheduler' });
    const waiting = await createPrompt('W590 browser waiting prompt', { queueOnly: true });
    assert.equal(waiting.status, 'waiting', 'queueOnly prompt is waiting while the lane is busy');
    const queued = await createPrompt('W590 browser queued prompt original');

    browser = await chromium.launch({ headless: true });
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })).newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('response', async (res) => {
      const req = res.request();
      let pathname = res.url();
      try { pathname = new URL(pathname).pathname; } catch { /* keep url */ }
      if (res.status() >= 400) serverErrors.push(`${res.status()} ${req.method()} ${pathname}`);
      if (req.method() === 'POST' && pathname.endsWith('/steer')) {
        let body = null; try { body = await res.json(); } catch { /* non JSON */ }
        steerPosts.push({ status: res.status(), body });
      }
    });

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });
    await page.waitForFunction(() => {
      const text = (document.querySelector('.queue-tray-counts')?.textContent || '').replace(/\s+/g, ' ');
      return text.includes('1 running') && text.includes('2 queued') && text.includes('1 waiting');
    }, null, { timeout: 30000 });

    // 1. Visibility: only the queued + waiting rows expose Steer; running never does.
    await page.waitForFunction(() => document.querySelectorAll('[data-queue-steer]').length === 2, null, { timeout: 15000 });
    const steerIds = await page.$$eval('[data-queue-steer]', (els) => els.map((el) => el.getAttribute('data-queue-steer')).sort());
    assert.deepEqual(steerIds, [queued.id, waiting.id].sort(), 'Steer is offered for exactly the queued and waiting prompts');
    assert.equal(await page.locator(`[data-queue-row="${active.id}"] [data-queue-steer]`).count(), 0, 'a running row never offers Steer');
    const queuedSteer = page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`);
    assert.equal((await queuedSteer.innerText()).trim(), 'Steer…', 'visible label is distinct from Edit/Send now/Delete');
    const ariaLabel = await queuedSteer.getAttribute('aria-label');
    assert.match(ariaLabel, /^Steer pending prompt W590 browser queued prompt original: add guidance for its next run$/);
    assert.match(await queuedSteer.getAttribute('title'), /does not send, stop or resume work and does not clear Stop\./);

    // 2. Explicit confirmation dialog: labels, described-by help, focus, disabled until text.
    await queuedSteer.click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#v3-modal-box h2').innerText(), /Steer this pending prompt\?/);
    assert.equal(await page.locator('#v3-modal-box').getAttribute('role'), 'dialog');
    assert.equal(await page.locator('#v3-modal-box').getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator('#v3-modal-box').getAttribute('aria-labelledby'), 'v3-modal-title');
    assert.equal(await page.locator('label[for="queue-steer-guidance"]').innerText(), 'Guidance for its next run');
    assert.equal(await page.locator('#queue-steer-guidance').getAttribute('aria-describedby'), 'queue-steer-help');
    assert.match(await page.locator('#queue-steer-help').innerText(), /Running prompts cannot be steered; the queue status and Stop stay unchanged/);
    assert.match(await page.locator('.queue-steer-modal').innerText(), /it does not send the prompt now, change its status, stop or resume anything, or clear a Stop/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'queue-steer-guidance', 'focus starts in the guidance textarea');
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), true, 'Confirm steer is disabled before any guidance is typed');
    assert.equal(steerPosts.length, 0, 'opening the dialog never POSTs');

    await page.fill('#queue-steer-guidance', '   ');
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), true, 'whitespace-only guidance keeps Confirm steer disabled');
    const guidance1 = 'Owner guidance: use only the synthetic fixture and report the exact write.';
    await page.fill('#queue-steer-guidance', guidance1);
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), false, 'Confirm steer enables after real text is typed');
    assert.equal(steerPosts.length, 0, 'typing guidance never auto-submits');
    assert.equal((await getPrompt(queued.id)).version, 1, 'typing guidance never mutates the prompt');

    // 3. Put a real Stop pause in place, then confirm through the UI.
    const pause = await api('POST', '/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w590 browser validation pause',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const barrierId = pause.body.barrierId;
    assert.equal(pause.body.view.display, 'paused');

    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /Steer guidance recorded at revision 2/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
    await waitFor(() => steerPosts.length === 1, { label: 'one real POST /steer' });
    assert.equal(steerPosts[0].status, 200, JSON.stringify(steerPosts[0].body));
    assert.equal(steerPosts[0].body.steered, true);
    assert.equal(steerPosts[0].body.version, 2);
    assert.equal(steerPosts[0].body.dispatchBlocked, true, 'the response reports that dispatch is still blocked');
    assert.ok(steerPosts[0].body.blockedReasons.some((b) => b.code === 'stop/claim-revoked'), JSON.stringify(steerPosts[0].body.blockedReasons));
    assert.match(await page.locator('#v3-queue-ui').innerText(), /dispatch is still blocked by Stop/);
    const afterSteer = await getPrompt(queued.id);
    assert.equal(afterSteer.version, 2, 'the API sees the steered revision');
    assert.equal(afterSteer.status, 'queued', 'Steer never changes status');
    assert.equal(afterSteer.lease_owner, null, 'Steer never acquires a lease');
    assert.equal(afterSteer.cancel_requested, 0, 'Steer never flags cancellation');
    assert.match(afterSteer.prompt_text, /W590 browser queued prompt original/);
    assert.match(afterSteer.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.ok(afterSteer.prompt_text.includes(guidance1));
    assert.equal(await page.locator(`[data-queue-row="${active.id}"]`).getAttribute('data-queue-status'), 'running', 'the running prompt is untouched');
    assert.equal(
      await page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`).count(), 1,
      'the still-queued prompt keeps its Steer control after the success close',
    );

    // Stop is STILL paused with the same barrier; create and send-now remain blocked.
    const stopAfter = await api('GET', '/api/v1/v7/stop-control/status');
    assert.equal(stopAfter.status, 200);
    assert.equal(stopAfter.body.display, 'paused');
    assert.ok(stopAfter.body.activeBarrierIds.includes(barrierId), 'the same Stop barrier is still active after UI steer');
    const blockedCreate = await api('POST', '/api/v1/prompts', { projectId, promptText: 'W590 browser still blocked create' });
    assert.equal(blockedCreate.status, 409, JSON.stringify(blockedCreate.body));
    assert.equal(blockedCreate.body.code, 'stop/claim-revoked');
    const blockedSend = await api('POST', `/api/v1/prompts/${queued.id}/send-now`, { projectId });
    assert.equal(blockedSend.status, 409, JSON.stringify(blockedSend.body));
    assert.equal(blockedSend.body.code, 'stop/claim-revoked');
    assert.equal((await getPrompt(queued.id)).version, 2, 'refused send-now changed nothing');

    // Observe where focus lands after the success close (recorded, not assumed).
    const focusAfterSuccess = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName ?? null, id: el?.id ?? null, steer: el?.getAttribute?.('data-queue-steer') ?? null };
    });

    // 4. Real out-of-band queue edit -> real 409 -> typed guidance preserved -> Reload -> Confirm.
    await page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    const guidance2 = 'Owner guidance after a concurrent queue edit.';
    await page.fill('#queue-steer-guidance', guidance2);
    const patched = await api('PATCH', `/api/v1/prompts/${queued.id}/queue`, {
      projectId, expectedRevision: 2, promptText: 'W590 browser queued prompt edited out-of-band', commandId: 'w590-browser-queue-edit',
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.version, 3);
    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /now revision 3/.test(document.querySelector('#queue-steer-notice')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.inputValue('#queue-steer-guidance'), guidance2, 'typed guidance survives the conflict');
    assert.match(await page.locator('#queue-steer-notice').innerText(), /Nothing was overwritten/);
    assert.equal(await page.locator('#queue-steer-reload').isVisible(), true, 'Reload queue is offered');
    await waitFor(() => steerPosts.length === 2, { label: 'the conflicting POST /steer' });
    assert.equal(steerPosts[1].status, 409, JSON.stringify(steerPosts[1].body));
    assert.equal(steerPosts[1].body.code, 'steer/revision-conflict');
    assert.equal(steerPosts[1].body.currentRevision, 3);
    assert.equal((await getPrompt(queued.id)).version, 3, 'the conflicting steer did not overwrite the queue edit');

    await page.locator('#queue-steer-reload').click();
    await page.waitForFunction(() => /Reloaded the queue: this prompt is now revision 3/.test(document.querySelector('#queue-steer-notice')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.inputValue('#queue-steer-guidance'), guidance2, 'Reload keeps the typed guidance');
    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /Steer guidance recorded at revision 4/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
    await waitFor(() => steerPosts.length === 3, { label: 'the post-Reload POST /steer' });
    assert.equal(steerPosts[2].status, 200, JSON.stringify(steerPosts[2].body));
    assert.equal(steerPosts[2].body.version, 4);
    const afterConflict = await getPrompt(queued.id);
    assert.equal(afterConflict.version, 4);
    assert.equal(afterConflict.status, 'queued');
    assert.match(afterConflict.prompt_text, /edited out-of-band/);
    assert.match(afterConflict.prompt_text, /\[Owner steer guidance\] rev 4/);
    assert.ok(afterConflict.prompt_text.includes(guidance2));
    const stopStill = await api('GET', '/api/v1/v7/stop-control/status');
    assert.equal(stopStill.body.display, 'paused', 'Steer/Reload never clears the Stop pause');
    assert.ok(stopStill.body.activeBarrierIds.includes(barrierId));

    // 5. Escape closes the dialog and returns focus to the rerendered Steer control.
    await page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'queue-steer-guidance');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.queue-steer-modal', { state: 'hidden', timeout: 5000 });
    assert.equal(await page.evaluate(() => document.getElementById('v3-modal').hidden), true, 'Escape closes the modal');
    await page.waitForFunction((id) => document.activeElement?.getAttribute('data-queue-steer') === id, queued.id, { timeout: 5000 });
    assert.equal(steerPosts.length, 3, 'Escape sends nothing');

    // 6. The waiting prompt's dialog is dismissible without sending.
    await page.locator(`[data-queue-row="${waiting.id}"] [data-queue-steer="${waiting.id}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    await page.locator('#queue-steer-cancel').click();
    await page.waitForSelector('.queue-steer-modal', { state: 'hidden', timeout: 5000 });
    await page.waitForFunction((id) => document.activeElement?.getAttribute('data-queue-steer') === id, waiting.id, { timeout: 5000 });
    assert.equal(steerPosts.length, 3, 'Keep without steering sends nothing');
    assert.equal((await getPrompt(waiting.id)).version, 1, 'the waiting prompt was not modified');
    assert.equal((await getPrompt(waiting.id)).status, 'waiting');

    // Console/network hygiene: only the one intentional 409 may appear.
    assert.deepEqual(pageErrors, [], 'no JS page errors');
    assert.deepEqual(failedRequests, [], 'no failed requests');
    assert.deepEqual(serverErrors, [`409 POST /api/v1/prompts/${queued.id}/steer`], `only the intentional conflict: ${JSON.stringify(serverErrors)}`);
    const unexpectedConsole = consoleErrors.filter((text) => !/status of 409/.test(text));
    assert.deepEqual(unexpectedConsole, [], `no console errors besides the intentional 409: ${JSON.stringify(consoleErrors)}`);

    t.diagnostic(`w590 browser observation after success close: focus=${JSON.stringify(focusAfterSuccess)}`);
  } finally {
    try { control.releaseAll(); } catch { /* best effort */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
