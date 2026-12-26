// V10 R05 SW-583 — real HTTP Steer route evidence.
//
// What is REAL here:
//   * createApp() with a temp-file SQLite DB through all migrations and a temp
//     dataDir; the real Hono routes, the real central auth gate, a real
//     loopback synthetic IdP session for the owner and a signed-in non-owner,
//     the real DurablePromptScheduler claims/leases/finalize, the real
//     stop-control ledger + DB claim gate and the real prompt_revisions rows.
//   * The ONLY synthetic pieces are the deterministic gated worker body and the
//     injected fixed clock. No model/provider/network call; no OS process kill.
//   * No Keychain/SecureStore/credentials tests. Targeted keychain-free suite.
//
// What is exercised through POST /api/v1/prompts/:id/steer:
//   owner success (server-derived actor, body actor spoof ignored), signed-out
//   401, signed-in non-owner denial (and even a shared prompt write grant is
//   still 403 steer/owner-only), explicit 405 for non-POST methods, spoofed
//   identity headers refused, scoped project validation, invalid input,
//   revision conflicts with currentRevision, idempotent replay via body
//   commandId and Idempotency-Key, same-key-different-payload conflict,
//   concurrent same-command and concurrent revision races, Stop probe reported
//   without clearing the pause, restart persistence, and the next real claim
//   receiving the durable [Owner steer guidance] revision. Running/completed/
//   cancelled/tombstoned prompts are refused without a write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { PROMPT_STEER_SCHEMA, PROMPT_STEER_COMMAND_PREFIX } from '../../../packages/shall-product/src/promptSteer.js';

const BASE = Date.parse('2026-12-23T12:00:00.000Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { tries = 600, delay = 10, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

const CLIENT_ID = '1234567890-w583r05.apps.googleusercontent.com';
const CLIENT_SECRET = 'w583-r05-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43178/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w583r05-owner', email: 'w583r05-owner@example.invalid', email_verified: true,
  name: 'W583 R05 Owner', picture: 'https://example.invalid/w583-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w583r05-second', email: 'w583r05-second@example.invalid', email_verified: true,
  name: 'W583 R05 Second', picture: 'https://example.invalid/w583-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w583-r05-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w583-r05-test-verified-identity' },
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

function makeRuntime({ dir, clock, gated, provider, dbFile = 'steer-route.db' }) {
  return createApp({
    dbPath: join(dir, dbFile), dataDir: dir, autoStartScheduler: false,
    localAIAdmissionMode: 'off', // W876: queue/steer test with a stubbed worker; local-AI admission out of scope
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
    return { status: res.status, body: data };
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
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w583_second', ?, 'W583 Second Org')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w583_second', ?, 'w583-second@example.invalid', 'W583 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w583_second', 'u_w583_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w583_second', 'o_w583_second', 'W583 Second Workspace')").run();
}

async function withAuthRuntime(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w583-r05-'));
      const clock = { now: BASE };
      const gated = createGatedWorker();
      let runtime = makeRuntime({ dir, clock, gated, provider });
      try {
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w583-r05-link-owner');
        seedSecondAccount(runtime);
        await linkIdentity(runtime, 'u_w583_second', SECOND_USER.sub, 'w583-r05-link-second');
        const owner = await signIn(runtime.app);
        const second = await signIn(runtime.app, { params: { test_user: '1' } });
        const ctx = {
          dir, clock, gated, provider, ownerCookie: owner.cookie, secondCookie: second.cookie,
          get runtime() { return runtime; },
          api() { return apiFor(runtime.app, owner.cookie); },
          async restart() { await closeRuntime(runtime); runtime = makeRuntime({ dir, clock, gated, provider }); return runtime; },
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

function revisionCount(runtime, id) {
  return runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(id).c;
}

// ---------------------------------------------------------------------------
// 1. Owner-only real HTTP: 401/403/404, explicit 405, spoof refusal, scoped
//    project validation, success, idempotent replay, command/revision conflict
//    and concurrent idempotency/revision races.
// ---------------------------------------------------------------------------
test('V10 R05 steer route w583: real HTTP owner-only route enforces auth/405/spoof/scope, maps conflicts and replays idempotently', async () => {
  await withAuthRuntime(async (ctx) => {
    const runtime = ctx.runtime;
    const db = runtime.db;
    const api = ctx.api();
    const projectId = await createProject(api, runtime.bootstrap.workspaceId, 'W583 steer route');
    const otherProjectId = await createProject(api, runtime.bootstrap.workspaceId, 'W583 other project');
    const p = await createPrompt(api, projectId, 'steer route original text');
    const steerPath = `/api/v1/prompts/${p.id}/steer`;
    const original = rowOf(runtime, p.id);
    assert.equal(original.version, 1);
    assert.equal(original.status, 'queued');

    // Signed-out -> 401 from the real central auth gate, no state change.
    const anon = apiFor(runtime.app);
    const anonRes = await anon.post(steerPath, { projectId, expectedRevision: 1, guidance: 'anonymous steer' });
    assert.equal(anonRes.status, 401, JSON.stringify(anonRes.body));

    // Signed-in non-owner without access: hidden by the auth gate (403/404 authz).
    const second = apiFor(runtime.app, ctx.secondCookie);
    const denied = await second.post(steerPath, { projectId, expectedRevision: 1, guidance: 'non-owner steer' });
    assert.ok([403, 404].includes(denied.status), `non-owner steer -> ${denied.status} ${JSON.stringify(denied.body)}`);
    assert.match(String(denied.body?.code ?? ''), /^authz\//);
    assert.equal(rowOf(runtime, p.id).version, 1, 'a denied non-owner steer changed no revision');

    // Owner: explicit 405 + Allow: POST for every non-POST method.
    for (const method of ['GET', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const res = await runtime.app.request(`http://localhost${steerPath}`, {
        method, headers: { cookie: ctx.ownerCookie },
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status}`);
      assert.equal(res.headers.get('allow'), 'POST');
      if (method !== 'HEAD') assert.equal((await res.json()).code, 'steer/method-not-allowed');
    }
    assert.equal(rowOf(runtime, p.id).version, 1);

    // A shared prompt write grant passes the prompt-level authz gate but the
    // Steer service still refuses the non-owner: instance-owner-only.
    const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id)?.id;
    const secondAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get('u_w583_second')?.id;
    assert.ok(ownerAccountId && secondAccountId, 'both linked accounts exist');
    const share = runtime.resourceShareService.createShare({
      actorAccountId: ownerAccountId, resourceType: 'prompt', resourceId: p.id,
      accountId: secondAccountId, actions: ['read', 'write'],
    });
    assert.ok(share?.id, 'prompt write share created for the second account');
    const sharedSteer = await second.post(steerPath, { projectId, expectedRevision: 1, guidance: 'shared write grant must not steer' });
    assert.equal(sharedSteer.status, 403, `shared non-owner steer -> ${sharedSteer.status} ${JSON.stringify(sharedSteer.body)}`);
    assert.equal(sharedSteer.body.code, 'steer/owner-only');
    assert.equal(rowOf(runtime, p.id).version, 1, 'a shared write grant never authorizes Steer');

    // Spoofed identity header is rejected before the handler, no state change.
    const spoofHeader = await runtime.app.request(`http://localhost${steerPath}`, {
      method: 'POST',
      headers: { cookie: ctx.ownerCookie, 'content-type': 'application/json', 'x-shall-owner': 'true' },
      body: JSON.stringify({ projectId, expectedRevision: 1, guidance: 'spoofed owner header' }),
    });
    assert.equal(spoofHeader.status, 400, `spoofed header -> ${spoofHeader.status}`);
    assert.equal((await spoofHeader.json()).code, 'principal/self-asserted-identity');
    assert.equal(rowOf(runtime, p.id).version, 1);

    // Owner success: body-supplied actor fields are ignored; the session-derived
    // owner is recorded. Only version/prompt_text/metadata/steps move.
    const steered = await api.post(steerPath, {
      projectId, expectedRevision: 1, guidance: 'owner guidance via the real route', commandId: 'w583-owner-steer-1',
      actorUserId: 'u_attacker', ownerUserId: 'u_attacker', accountId: 'acc_attacker',
      role: 'owner', isInstanceOwner: true, actor: 'u_attacker',
    });
    assert.equal(steered.status, 200, JSON.stringify(steered.body));
    assert.equal(steered.body.steered, true);
    assert.equal(steered.body.promptId, p.id);
    assert.equal(steered.body.projectId, projectId);
    assert.equal(steered.body.version, 2);
    assert.equal(steered.body.expectedRevision, 1);
    assert.equal(steered.body.status, 'queued');
    assert.equal(steered.body.dispatchBlocked, false);
    assert.deepEqual(steered.body.blockedReasons, []);
    assert.equal(steered.body.guidance.actor, runtime.bootstrap.owner.id, 'server-derived actor, never the body fields');
    assert.equal(steered.body.guidance.fromRevision, 1);
    assert.equal(steered.body.guidance.toRevision, 2);
    assert.equal(steered.body.guidance.commandId, 'w583-owner-steer-1');
    assert.equal(steered.body.guidance.recordedAt, new Date(BASE).toISOString());
    assert.match(steered.body.guidance.id, /^stg_/);
    assert.match(steered.body.prompt.promptText, /steer route original text/);
    assert.match(steered.body.prompt.promptText, /\[Owner steer guidance\] rev 2/);
    assert.match(steered.body.prompt.promptText, /owner guidance via the real route/);
    assert.equal(steered.body.prompt.version, 2);

    const after = rowOf(runtime, p.id);
    assert.equal(after.status, 'queued', 'Steer never changes the prompt status');
    assert.equal(after.lease_owner, null, 'Steer never acquires or clears a lease');
    assert.equal(after.cancel_requested, 0, 'Steer never flags or clears cancel');
    assert.equal(after.version, 2);
    assert.match(after.prompt_text, /\[Owner steer guidance\] rev 2\nowner guidance via the real route\n\[\/Owner steer guidance\]/);
    const afterMeta = JSON.parse(after.metadata_json);
    assert.equal(afterMeta.steer.schema, PROMPT_STEER_SCHEMA);
    assert.equal(afterMeta.steer.lastRevision, 2);
    assert.equal(afterMeta.steer.guidance.length, 1);
    assert.equal(afterMeta.steer.guidance[0].actor, runtime.bootstrap.owner.id);
    const priorRevision = db.prepare('SELECT * FROM prompt_revisions WHERE prompt_id = ? ORDER BY rowid').all(p.id);
    assert.equal(priorRevision.length, 1);
    assert.equal(priorRevision[0].version, 1);
    assert.equal(priorRevision[0].prompt_text, 'steer route original text');
    assert.ok(JSON.parse(after.steps_json).some((step) => step.label === 'Steer guidance'));
    assert.ok(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`${PROMPT_STEER_COMMAND_PREFIX}w583-owner-steer-1`));
    const stopStatus = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(stopStatus.status, 200);
    assert.equal(stopStatus.body.display, 'active', 'Steer never creates or clears a Stop barrier');

    // Idempotent replay: identical response + idempotent:true, no extra revision.
    const replay = await api.post(steerPath, { projectId, expectedRevision: 1, guidance: 'owner guidance via the real route', commandId: 'w583-owner-steer-1' });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.version, 2);
    assert.equal(replay.body.guidance.id, steered.body.guidance.id);
    assert.equal(rowOf(runtime, p.id).version, 2);
    assert.equal(revisionCount(runtime, p.id), 1, 'a replay adds no revision snapshot');

    // Same commandId with a different payload is a command conflict.
    const commandConflict = await api.post(steerPath, { projectId, expectedRevision: 1, guidance: 'different guidance under same key', commandId: 'w583-owner-steer-1' });
    assert.equal(commandConflict.status, 409, JSON.stringify(commandConflict.body));
    assert.equal(commandConflict.body.code, 'steer/command-conflict');
    assert.equal(rowOf(runtime, p.id).version, 2);

    // Idempotency-Key header is accepted and replayed the same way.
    const viaHeader = await api.post(steerPath, { projectId, expectedRevision: 2, guidance: 'guidance via Idempotency-Key header' }, { 'idempotency-key': 'w583-header-key' });
    assert.equal(viaHeader.status, 200, JSON.stringify(viaHeader.body));
    assert.equal(viaHeader.body.version, 3);
    assert.equal(viaHeader.body.guidance.commandId, 'w583-header-key');
    const headerReplay = await api.post(steerPath, { projectId, expectedRevision: 2, guidance: 'guidance via Idempotency-Key header' }, { 'idempotency-key': 'w583-header-key' });
    assert.equal(headerReplay.status, 200);
    assert.equal(headerReplay.body.idempotent, true);
    assert.equal(headerReplay.body.version, 3);
    assert.equal(revisionCount(runtime, p.id), 2);
    const headerConflict = await api.post(steerPath, { projectId, expectedRevision: 2, guidance: 'different via header' }, { 'idempotency-key': 'w583-header-key' });
    assert.equal(headerConflict.status, 409);
    assert.equal(headerConflict.body.code, 'steer/command-conflict');

    // Stale expectedRevision -> 409 steer/revision-conflict with currentRevision.
    const stale = await api.post(steerPath, { projectId, expectedRevision: 2, guidance: 'stale writer must lose', commandId: 'w583-stale' });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'steer/revision-conflict');
    assert.equal(stale.body.currentRevision, 3);
    assert.equal(stale.body.expectedRevision, 2);
    assert.equal(stale.body.promptStatus, 'queued');
    assert.equal(rowOf(runtime, p.id).version, 3);
    assert.equal(revisionCount(runtime, p.id), 2);

    // Scoped project validation: body/query agreement, existence and prompt scope.
    const q = await createPrompt(api, projectId, 'scoped project prompt');
    const qPath = `/api/v1/prompts/${q.id}/steer`;
    const noProject = await api.post(qPath, { expectedRevision: 1, guidance: 'no project' });
    assert.equal(noProject.status, 400);
    assert.match(noProject.body.error, /projectId is required/);
    const mismatch = await api.post(`${qPath}?projectId=${otherProjectId}`, { projectId, expectedRevision: 1, guidance: 'mismatch' });
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.body.error, /must match/);
    const wrongProject = await api.post(qPath, { projectId: otherProjectId, expectedRevision: 1, guidance: 'wrong project' });
    assert.equal(wrongProject.status, 404, JSON.stringify(wrongProject.body));
    assert.equal(wrongProject.body.code, 'steer/not-found');
    const unknownProject = await api.post(qPath, { projectId: 'prj_missing_w583', expectedRevision: 1, guidance: 'unknown project' });
    assert.equal(unknownProject.status, 404);
    assert.match(unknownProject.body.error, /project not found/);
    assert.equal(rowOf(runtime, q.id).version, 1, 'refused scoped writes changed nothing');
    const viaQuery = await api.post(`${qPath}?projectId=${projectId}`, { expectedRevision: 1, guidance: 'query scoped steer' });
    assert.equal(viaQuery.status, 200, JSON.stringify(viaQuery.body));
    assert.equal(viaQuery.body.version, 2);

    // Invalid input: mapped 400s, no row/revision change.
    const r = await createPrompt(api, projectId, 'validation prompt');
    const rPath = `/api/v1/prompts/${r.id}/steer`;
    const badInputs = [
      [{ projectId, guidance: 'missing revision' }, /expectedRevision/, 'steer/invalid-input'],
      [{ projectId, expectedRevision: 0, guidance: 'zero revision' }, /expectedRevision/, 'steer/invalid-input'],
      [{ projectId, expectedRevision: 1, guidance: '   ' }, /guidance/, 'steer/invalid-input'],
      [{ projectId, expectedRevision: 1, guidance: 'x'.repeat(20001) }, /guidance/, 'steer/invalid-input'],
      [{ projectId, expectedRevision: 1, guidance: 'bad command id', commandId: 42 }, /commandId/, null],
      [{ projectId, expectedRevision: 1, guidance: 'bad command id', commandId: 'k'.repeat(161) }, /commandId/, null],
    ];
    for (const [body, message, code] of badInputs) {
      const res = await api.post(rPath, body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 80)} -> ${res.status} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.error ?? ''), message);
      if (code) assert.equal(res.body.code, code);
    }
    assert.equal(rowOf(runtime, r.id).version, 1);
    assert.equal(revisionCount(runtime, r.id), 0);

    // Concurrent same-commandId replays -> all 200, one revision and one guidance.
    const same = await createPrompt(api, projectId, 'concurrent same command prompt');
    const samePath = `/api/v1/prompts/${same.id}/steer`;
    const sameResults = await Promise.all([1, 2, 3, 4].map(() => api.post(samePath, {
      projectId, expectedRevision: 1, guidance: 'same concurrent guidance', commandId: 'w583-concurrent-same',
    })));
    for (const res of sameResults) assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(new Set(sameResults.map((res) => res.body.version)).size, 1);
    assert.equal(sameResults.filter((res) => res.body.idempotent === true).length, 3);
    assert.equal(revisionCount(runtime, same.id), 1);
    assert.equal(JSON.parse(rowOf(runtime, same.id).metadata_json).steer.guidance.length, 1);

    // Concurrent DIFFERENT commands with the same expectedRevision -> one winner.
    const race = await createPrompt(api, projectId, 'concurrent revision race prompt');
    const racePath = `/api/v1/prompts/${race.id}/steer`;
    const raceResults = await Promise.all([1, 2, 3, 4].map((n) => api.post(racePath, {
      projectId, expectedRevision: 1, guidance: `race candidate ${n}`, commandId: `w583-race-${n}`,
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
  });
});

// ---------------------------------------------------------------------------
// 2. Stop is reported and never cleared; Steer survives a process-level
//    restart; after a fresh digest-bound resume the NEXT real scheduler claim
//    receives the durable guidance revision.
// ---------------------------------------------------------------------------
test('V10 R05 steer route w583: Stop probe never clears a pause, guidance survives restart and reaches the next real claim', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W583 steer pause');
    const active = await createPrompt(api, projectId, 'active before pause');
    const queued = await createPrompt(api, projectId, 'queued before steer', { title: 'Queued to steer' });
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(active.id), { label: 'active prompt claimed' });

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w583 pause before steer',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const barrierId = pause.body.barrierId;
    assert.equal(pause.body.view.display, 'paused');

    ctx.gated.resolve(active.id, { status: 'completed', output: 'pre-pause run done' });
    await waitFor(() => rowOf(ctx.runtime, active.id).status === 'completed', { label: 'active prompt completed' });

    // Owner Steer through real HTTP while the pause barrier is active.
    const steered = await api.post(`/api/v1/prompts/${queued.id}/steer`, {
      projectId, expectedRevision: 1,
      guidance: 'Steer: use only the synthetic fixture and report the exact write.',
      commandId: 'w583-steer-paused',
    });
    assert.equal(steered.status, 200, JSON.stringify(steered.body));
    assert.equal(steered.body.steered, true);
    assert.equal(steered.body.version, 2);
    assert.equal(steered.body.status, 'queued', 'Steer leaves the status queued');
    assert.equal(steered.body.dispatchBlocked, true, 'the Stop probe is reported');
    assert.ok(steered.body.blockedReasons.some((blocker) => blocker.code === 'stop/claim-revoked'), JSON.stringify(steered.body.blockedReasons));
    assert.ok(steered.body.blockedReasons[0].barrierIds.includes(barrierId), 'the active pause barrier id is reported');

    const afterSteer = rowOf(ctx.runtime, queued.id);
    assert.equal(afterSteer.version, 2);
    assert.equal(afterSteer.status, 'queued');
    assert.equal(afterSteer.cancel_requested, 0);
    assert.equal(afterSteer.lease_owner, null);
    assert.match(afterSteer.prompt_text, /queued before steer/);
    assert.match(afterSteer.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.match(afterSteer.prompt_text, /Steer: use only the synthetic fixture/);

    // Stop is still paused with the same active barrier; Steer did not clear it.
    const statusAfter = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.body.display, 'paused');
    assert.equal(statusAfter.body.stopped, false);
    assert.ok(statusAfter.body.activeBarrierIds.includes(barrierId));

    // The paused queued prompt is not claimed; create/send-now remain blocked.
    await sleep(80);
    assert.equal(ctx.gated.pending.has(queued.id), false, 'Steer never dispatches the prompt');
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);
    const blockedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'still blocked after steer' });
    assert.equal(blockedCreate.status, 409, JSON.stringify(blockedCreate.body));
    assert.equal(blockedCreate.body.code, 'stop/claim-revoked');
    const blockedSend = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId });
    assert.equal(blockedSend.status, 409, JSON.stringify(blockedSend.body));
    assert.equal(blockedSend.body.code, 'stop/claim-revoked');
    assert.equal(rowOf(ctx.runtime, queued.id).version, 2, 'a refused send-now did not change the steered revision');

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

    // Post-restart the restored barrier still blocks the claim.
    ctx.runtime.scheduler.start();
    await sleep(80);
    assert.equal(ctx.gated.pending.has(queued.id), false, 'the restored barrier still blocks the steered prompt');
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);

    // Fresh digest-bound resume; the real scheduler then claims the steered revision.
    const preview = await afterRestart.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await afterRestart.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'w583-reauth-1', grantedAt: ctx.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    ctx.runtime.scheduler.kick();
    await waitFor(() => ctx.gated.pending.has(queued.id), { label: 'steered prompt claimed after resume' });
    const claimed = ctx.gated.calls.find((call) => call.id === queued.id);
    assert.ok(claimed, 'the next real claim exists');
    assert.match(claimed.promptText, /queued before steer/);
    assert.match(claimed.promptText, /\[Owner steer guidance\] rev 2/);
    assert.match(claimed.promptText, /Steer: use only the synthetic fixture/);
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
// 3. Only queued/waiting prompts are steerable: running -> steer/claimed,
//    completed -> steer/invalid-state, cancelled -> steer/cancelled or
//    invalid-state, tombstoned -> steer/deleted. No refusal writes a revision.
// ---------------------------------------------------------------------------
test('V10 R05 steer route w583: running/completed/cancelled/tombstoned prompts are refused and waiting prompts are steerable', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const runtime = ctx.runtime;
    const projectId = await createProject(api, runtime.bootstrap.workspaceId, 'W583 steer refusals');
    const running = await createPrompt(api, projectId, 'running prompt base');
    runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(running.id), { label: 'running prompt claimed' });

    // A waiting prompt is steerable (the lane is occupied by `running`).
    const waiting = await createPrompt(api, projectId, 'waiting prompt base', { queueOnly: true });
    assert.equal(waiting.status, 'waiting');
    const waited = await api.post(`/api/v1/prompts/${waiting.id}/steer`, {
      projectId, expectedRevision: Number(rowOf(runtime, waiting.id).version), guidance: 'waiting prompt guidance',
    });
    assert.equal(waited.status, 200, JSON.stringify(waited.body));
    assert.equal(waited.body.status, 'waiting');
    assert.equal(waited.body.version, 2);
    assert.equal(rowOf(runtime, waiting.id).status, 'waiting');

    // A claimed/running prompt -> 409 steer/claimed, unchanged.
    const runningBefore = rowOf(runtime, running.id);
    assert.equal(runningBefore.status, 'running');
    const claimed = await api.post(`/api/v1/prompts/${running.id}/steer`, {
      projectId, expectedRevision: Number(runningBefore.version), guidance: 'must not edit a running prompt',
    });
    assert.equal(claimed.status, 409, JSON.stringify(claimed.body));
    assert.equal(claimed.body.code, 'steer/claimed');
    assert.equal(claimed.body.promptStatus, 'running');
    const runningAfter = rowOf(runtime, running.id);
    assert.equal(runningAfter.prompt_text, runningBefore.prompt_text);
    assert.equal(runningAfter.version, runningBefore.version);
    assert.equal(revisionCount(runtime, running.id), 0);

    // Complete it -> now steer/invalid-state, still no write.
    ctx.gated.resolve(running.id, { status: 'completed', output: 'synthetic done' });
    await waitFor(() => rowOf(runtime, running.id).status === 'completed', { label: 'running prompt completed' });
    const completedBefore = rowOf(runtime, running.id);
    const completed = await api.post(`/api/v1/prompts/${running.id}/steer`, {
      projectId, expectedRevision: Number(completedBefore.version), guidance: 'too late',
    });
    assert.equal(completed.status, 409, JSON.stringify(completed.body));
    assert.equal(completed.body.code, 'steer/invalid-state');
    assert.equal(completed.body.promptStatus, 'completed');
    assert.equal(revisionCount(runtime, running.id), 0);

    // Cancelled prompt -> 409 (cancelled flag or invalid-state), unchanged.
    const cancelled = await createPrompt(api, projectId, 'cancel me prompt');
    const cancel = await api.post(`/api/v1/prompts/${cancelled.id}/cancel`, { projectId, reason: 'w583 steer refusal' });
    assert.ok([200, 202].includes(cancel.status), JSON.stringify(cancel.body));
    await waitFor(() => ['cancelled', 'cancelling'].includes(rowOf(runtime, cancelled.id).status), { label: 'prompt cancelled' });
    const cancelledBefore = rowOf(runtime, cancelled.id);
    const cancelledSteer = await api.post(`/api/v1/prompts/${cancelled.id}/steer`, {
      projectId, expectedRevision: Number(cancelledBefore.version), guidance: 'must not steer cancelled',
    });
    assert.equal(cancelledSteer.status, 409, JSON.stringify(cancelledSteer.body));
    assert.ok(['steer/cancelled', 'steer/invalid-state'].includes(cancelledSteer.body.code), JSON.stringify(cancelledSteer.body));
    const cancelledAfter = rowOf(runtime, cancelled.id);
    assert.equal(cancelledAfter.version, cancelledBefore.version);
    assert.equal(cancelledAfter.prompt_text, cancelledBefore.prompt_text);

    // Tombstoned prompt -> 409 steer/deleted, unchanged revision.
    const tomb = await createPrompt(api, projectId, 'tombstone me prompt');
    const del = await api.del(`/api/v1/prompts/${tomb.id}/queue`, {
      projectId, expectedRevision: Number(rowOf(runtime, tomb.id).version), commandId: 'w583-tombstone',
    });
    assert.ok([200, 202].includes(del.status), JSON.stringify(del.body));
    const tombBefore = rowOf(runtime, tomb.id);
    assert.ok(tombBefore.metadata_json.includes('tombstone'));
    const tombSteer = await api.post(`/api/v1/prompts/${tomb.id}/steer`, {
      projectId, expectedRevision: Number(tombBefore.version), guidance: 'must not steer deleted',
    });
    assert.equal(tombSteer.status, 409, JSON.stringify(tombSteer.body));
    assert.equal(tombSteer.body.code, 'steer/deleted');
    assert.equal(rowOf(runtime, tomb.id).version, tombBefore.version);
    assert.equal(rowOf(runtime, tomb.id).prompt_text, tombBefore.prompt_text);
  });
});
