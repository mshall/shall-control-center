// V10 R05 — real queue/HTTP runtime evidence for the
// `concurrent_pause_cancel_steer_send_now` scenario.
//
// What is REAL here:
//   * createApp() with a temp-file SQLite DB through all migrations and a temp
//     dataDir; the real Hono routes, real central auth gate, real loopback
//     synthetic IdP (owner + a signed-in non-owner), real DurablePromptScheduler
//     claims/leases/finalize, real stop-control ledger + DB trigger gates,
//     real queue operations (create/edit/send-now/cancel), real prompt_revisions.
//   * The ONLY synthetic pieces are the deterministic gated worker body and the
//     injected fixed clock. No model/provider/network call; no OS process kill.
//   * Steer: this base ships NO Steer route/UI/worker hook (help says
//     unavailable). The new backend module packages/shall-product/src/promptSteer.js
//     is exercised directly against the SAME runtime DB because app.js/v3-client
//     are owned by another worker in this wave; its route wiring contract is
//     documented in docs/implementation/workstreams/
//     v10-r05-queue-http-steer-fault-evidence.md. No HTTP Steer claim is made.
//
// Targeted keychain-free suite only. No full npm test, no Keychain/SecureStore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  createPromptSteerService, PromptSteerError, PROMPT_STEER_SCHEMA, PROMPT_STEER_COMMAND_PREFIX,
} from '../../../packages/shall-product/src/promptSteer.js';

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

const CLIENT_ID = '1234567890-w577r05.apps.googleusercontent.com';
const CLIENT_SECRET = 'w577-r05-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43177/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w577r05-owner', email: 'w577r05-owner@example.invalid', email_verified: true,
  name: 'W577 R05 Owner', picture: 'https://example.invalid/w577-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w577r05-second', email: 'w577r05-second@example.invalid', email_verified: true,
  name: 'W577 R05 Second', picture: 'https://example.invalid/w577-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w577-r05-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w577-r05-test-verified-identity' },
  });
}

function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const stubborn = new Set();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts, promptText: run.prompt_text });
    if (ctx.signal?.aborted) return Promise.resolve({ status: 'cancelled', error: String(ctx.signal.reason ?? '') });
    return new Promise((resolve) => {
      const entry = { resolve };
      pending.set(run.id, entry);
      const settleCancelled = () => {
        if (stubborn.has(run.id)) return; // deliberately ignores abort for the unrecoverable in-flight case
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolve({ status: 'cancelled', error: String(ctx.signal?.reason ?? 'reason') });
      };
      ctx.signal?.addEventListener('abort', settleCancelled, { once: true });
      if (ctx.signal?.aborted) settleCancelled();
    });
  };
  return {
    worker, calls, pending, stubborn,
    ignoreAbort(runId) { stubborn.add(runId); },
    resolve(runId, result = { status: 'completed', output: 'synthetic done' }) {
      const entry = pending.get(runId);
      if (!entry) throw new Error(`no pending synthetic worker for ${runId}`);
      pending.delete(runId);
      entry.resolve(result);
    },
  };
}

function makeRuntime({ dir, clock, gated, provider, dbFile = 'queue-http-steer.db' }) {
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
  const call = async (method, path, body) => {
    const headers = {};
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
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body ?? {}),
    patch: (path, body) => call('PATCH', path, body ?? {}),
    del: (path, body) => call('DELETE', path, body ?? {}),
  };
}

function seedSecondAccount(runtime) {
  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w577_second', ?, 'W577 Second Org')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w577_second', ?, 'w577-second@example.invalid', 'W577 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w577_second', 'u_w577_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w577_second', 'o_w577_second', 'W577 Second Workspace')").run();
}

// The real auth-gated runtime: temp SQLite/dataDir + loopback synthetic IdP
// owner/nonowner. `restart` closes the process-level runtime and opens the SAME
// durable files (the same cookie stays valid because sessions live in SQLite).
async function withAuthRuntime(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w577-r05-'));
      const clock = { now: BASE };
      const gated = createGatedWorker();
      let runtime = makeRuntime({ dir, clock, gated, provider });
      try {
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w577-r05-link-owner');
        seedSecondAccount(runtime);
        await linkIdentity(runtime, 'u_w577_second', SECOND_USER.sub, 'w577-r05-link-second');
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

function makeSteerService(ctx) {
  const runtime = ctx.runtime;
  const ownerAccount = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id);
  return {
    ownerAccountId: ownerAccount?.id ?? null,
    service: createPromptSteerService({
      db: runtime.db,
      ownerUserId: runtime.bootstrap.owner.id,
      isInstanceOwner: (authContext) => Boolean(ownerAccount?.id && authContext?.principal?.accountId === ownerAccount.id),
      now: () => new Date(ctx.clock.now).toISOString(),
      dispatchBlockers: (row) => {
        const decision = runtime.v7StopControl.admitClaim({ scope: runtime.v7StopControl.scopeForPromptRun(row) });
        return decision.admitted ? [] : [{
          code: decision.code ?? 'stop/claim-revoked', message: decision.reason ?? 'a stop-control barrier blocks this claim',
          barrierIds: decision.barrierIds ?? [], barrierKind: decision.barrierKind ?? null,
        }];
      },
    }),
  };
}

function ownerAuthContext(ctx) {
  return { principal: { accountId: ctx.ownerAccountId, userId: ctx.runtime.bootstrap.owner.id } };
}

// ---------------------------------------------------------------------------
// 1. Real HTTP owner vs non-owner across Stop/Steer/Send now/cancel/queue edit/
//    emergency. Signed-out 401; signed-in non-owner 403; owner allowed; the
//    denied calls changed nothing. Steer is owner-only in the new backend
//    module (module-level — no HTTP Steer route is claimed).
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: loopback IdP owner vs non-owner gates Stop, emergency, Send now, cancel, queue edit and Steer', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 owner isolation');
    const p = await createPrompt(api, projectId, 'owner isolation original');
    const anon = apiFor(ctx.runtime.app);

    // Signed-out data routes are 401 from the real central auth gate.
    assert.equal((await anon.get('/api/v1/v7/stop-control/status')).status, 401);
    assert.equal((await anon.get(`/api/v1/prompts?projectId=${projectId}`)).status, 401);
    assert.equal((await anon.post('/api/v1/prompts', { projectId, promptText: 'anonymous' })).status, 401);

    // Signed-in non-owner is denied on every route family in this scenario.
    const second = apiFor(ctx.runtime.app, ctx.secondCookie);
    const denied = [
      ['GET', '/api/v1/v7/stop-control/status'],
      ['POST', '/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'non-owner emergency' }],
      ['GET', `/api/v1/prompts?projectId=${projectId}`],
      ['POST', '/api/v1/prompts', { projectId, promptText: 'non-owner create' }],
      ['PATCH', `/api/v1/prompts/${p.id}/queue`, { projectId, expectedRevision: 1, promptText: 'non-owner edit' }],
      ['POST', `/api/v1/prompts/${p.id}/send-now`, { projectId }],
      ['POST', `/api/v1/prompts/${p.id}/cancel`, { projectId, reason: 'non-owner cancel' }],
    ];
    for (const [method, path, body] of denied) {
      const res = await second.raw(method, path, body);
      // The stop-control family returns 403 authz/route-not-wired; the
      // project/prompt family hides resources from a non-owner as 404
      // authz/not-found. Both are denials from the central auth gate.
      assert.ok([403, 404].includes(res.status), `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.code ?? ''), /^authz\//, `${method} ${path} code`);
    }
    assert.equal((await ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get()).c, 1, 'no non-owner prompt row was written');
    const stillOwner = ctx.runtime.db.prepare('SELECT prompt_text, version, status FROM prompt_runs WHERE id = ?').get(p.id);
    assert.equal(stillOwner.prompt_text, 'owner isolation original');
    assert.equal(stillOwner.version, 1);
    assert.equal(stillOwner.status, 'queued');
    assert.equal((await api.get('/api/v1/v7/stop-control/status')).body.display, 'active', 'a denied non-owner changed no barrier');

    // Steer backend: non-owner auth context rejected 403, owner accepted with
    // explicit revision; the owner's real session-derived account is used.
    const { service, ownerAccountId } = makeSteerService(ctx);
    ctx.ownerAccountId = ownerAccountId;
    assert.ok(ownerAccountId, 'the linked owner has a shall_accounts row');
    let thrown = null;
    try {
      service.steer({
        authContext: { principal: { accountId: 'acc_w577_nonowner', userId: 'u_w577_second' } },
        promptId: p.id, projectId, expectedRevision: 1, guidance: 'non-owner steer must not apply',
      });
    } catch (error) { thrown = error; }
    assert.ok(thrown instanceof PromptSteerError, 'non-owner steer throws');
    assert.equal(thrown.code, 'steer/owner-only');
    assert.equal(thrown.status, 403);
    assert.equal(ctx.runtime.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(p.id).version, 1, 'denied steer changed no revision');

    const steered = service.steer({
      authContext: ownerAuthContext(ctx),
      promptId: p.id, projectId, expectedRevision: 1, guidance: 'Owner: keep this bounded to the synthetic project.',
      commandId: 'w577-owner-steer-1',
    });
    assert.equal(steered.version, 2);
    assert.equal(steered.steered, true);
    assert.equal(steered.guidance.actor, ctx.runtime.bootstrap.owner.id);
    assert.equal(steered.guidance.fromRevision, 1);
    assert.equal(steered.guidance.toRevision, 2);
    assert.equal(ctx.runtime.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(p.id).version, 2);
  });
});

// ---------------------------------------------------------------------------
// 2. Durable Stop survives restart; blocked create/retry/send-now; queue edit
//    and Steer checkpoint survive; steered instruction is what the next real
//    scheduler claim runs after resume; Stop is never cleared by Steer.
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: pause survives restart, blocked new work/retry/send-now; queued edit + Steer checkpoint before the next real claim', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 durable pause');
    const active = await createPrompt(api, projectId, 'active before pause');
    const queued = await createPrompt(api, projectId, 'original queued text', { title: 'Queued original' });
    const waiting = await createPrompt(api, projectId, 'waiting for retry', { queueOnly: true });
    assert.equal(waiting.status, 'waiting');

    const edited = await api.patch(`/api/v1/prompts/${queued.id}/queue`, {
      projectId, expectedRevision: 1, promptText: 'edited by queue before pause', title: 'Queued edited', commandId: 'w577-qedit-before-pause',
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.version, 2);

    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(active.id), { label: 'active prompt claimed' });
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(active.id).status, 'running');

    const pauseRes = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w577 durable pause',
    });
    assert.equal(pauseRes.status, 201, JSON.stringify(pauseRes.body));
    const barrierId = pauseRes.body.barrierId;
    assert.equal(pauseRes.body.view.display, 'paused');
    assert.equal(pauseRes.body.view.stopped, false);

    // The active pre-pause run may finish naturally; the queued prompt must not
    // be claimed under the durable pause barrier.
    ctx.gated.resolve(active.id, { status: 'completed', output: 'pre-pause run done' });
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(active.id).status === 'completed', { label: 'active prompt completed' });

    const { service, ownerAccountId } = makeSteerService(ctx);
    ctx.ownerAccountId = ownerAccountId;
    assert.equal(service.commandPrefix, PROMPT_STEER_COMMAND_PREFIX);
    const steered = service.steer({
      authContext: ownerAuthContext(ctx),
      promptId: queued.id, projectId, expectedRevision: 2,
      guidance: 'Steer: use only the synthetic fixture and report the exact write.',
      commandId: 'w577-steer-before-resume',
    });
    assert.equal(steered.steered, true);
    assert.equal(steered.version, 3);
    assert.equal(steered.status, 'queued');
    assert.equal(steered.dispatchBlocked, true, 'Stop is reported as still blocking dispatch');
    assert.ok(steered.blockedReasons.some((blocker) => blocker.code === 'stop/claim-revoked'), JSON.stringify(steered.blockedReasons));

    // Steer replay: same commandId+payload is identical and adds no revision.
    const replay = service.steer({
      authContext: ownerAuthContext(ctx),
      promptId: queued.id, projectId, expectedRevision: 2,
      guidance: 'Steer: use only the synthetic fixture and report the exact write.',
      commandId: 'w577-steer-before-resume',
    });
    assert.equal(replay.idempotent, true);
    assert.equal(replay.version, 3);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(queued.id).c, 2, 'one queue-edit snapshot + one steer snapshot, not a duplicate');

    // Old revision must conflict and change nothing (conflict reporting, no silent overwrite).
    let conflict = null;
    try {
      service.steer({
        authContext: ownerAuthContext(ctx), promptId: queued.id, projectId,
        expectedRevision: 2, guidance: 'stale writer must lose', commandId: 'w577-steer-stale',
      });
    } catch (error) { conflict = error; }
    assert.ok(conflict instanceof PromptSteerError);
    assert.equal(conflict.code, 'steer/revision-conflict');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.details.currentRevision, 3);
    assert.equal(conflict.details.expectedRevision, 2);
    assert.match(ctx.runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(queued.id).prompt_text, /bounded|synthetic fixture/);

    // While paused: retry and new admission are refused explicitly; send-now
    // is refused and does NOT claim or leave a pending-next marker.
    const deniedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'must stay blocked' });
    assert.equal(deniedCreate.status, 409, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'stop/claim-revoked');
    const deniedRetry = await api.post(`/api/v1/prompts/${waiting.id}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'stop/claim-revoked');
    const deniedSend = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId });
    assert.equal(deniedSend.status, 409, `send-now under pause must be refused: ${JSON.stringify(deniedSend.body)}`);
    assert.equal(deniedSend.body.code, 'stop/claim-revoked');
    const duringPause = ctx.runtime.db.prepare('SELECT status, version, metadata_json FROM prompt_runs WHERE id = ?').get(queued.id);
    assert.equal(duringPause.status, 'queued');
    assert.equal(duringPause.version, 3);
    assert.equal(JSON.parse(duringPause.metadata_json).sendNowNext, undefined, 'a refused send-now leaves no pending-next marker');
    await sleep(60);
    assert.equal(ctx.gated.pending.has(queued.id), false, 'the paused queued prompt is never claimed');
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);

    // Durable checkpoint in SQLite before any restart: revisions + steer
    // metadata + barrier row all exist and agree on the same revision.
    const storedMeta = JSON.parse(ctx.runtime.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(queued.id).metadata_json);
    assert.equal(storedMeta.steer.schema, PROMPT_STEER_SCHEMA);
    assert.equal(storedMeta.steer.guidance.length, 1);
    assert.equal(storedMeta.steer.lastRevision, 3);
    const revisionRows = await api.get(`/api/v1/prompts/${queued.id}/revisions?projectId=${projectId}`);
    assert.equal(revisionRows.status, 200, JSON.stringify(revisionRows.body));
    assert.deepEqual(revisionRows.body.revisions.map((r) => [r.version, r.promptText]), [
      [1, 'original queued text'], [2, 'edited by queue before pause'],
    ]);
    const barrierRow = ctx.runtime.db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'v7.stopControl.state.v1'").get();
    assert.ok(barrierRow, 'the stop-control durable state row exists before the restart');
    assert.equal(JSON.parse(barrierRow.value_json).state.barriers.find((b) => b.id === barrierId)?.status, 'active');

    // ---- process-level restart on the same SQLite file + dataDir ----
    await ctx.restart();
    const afterRestart = ctx.api();
    const restored = await afterRestart.get('/api/v1/v7/stop-control/status');
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.display, 'paused');
    assert.equal(restored.body.stopped, false);
    assert.deepEqual(restored.body.activeBarrierIds, [barrierId]);
    const restoredPrompt = await afterRestart.get(`/api/v1/prompts/${queued.id}?projectId=${projectId}`);
    assert.equal(restoredPrompt.status, 200, JSON.stringify(restoredPrompt.body));
    assert.equal(restoredPrompt.body.version, 3);
    assert.match(restoredPrompt.body.prompt_text ?? restoredPrompt.body.promptText ?? '', /Steer: use only the synthetic fixture/);
    const restoredRevisions = await afterRestart.get(`/api/v1/prompts/${queued.id}/revisions?projectId=${projectId}`);
    assert.equal(restoredRevisions.body.revisions.length, 2);

    // Post-restart the barrier still blocks new work; scheduler cannot claim.
    const blockedAgain = await afterRestart.post('/api/v1/prompts', { projectId, promptText: 'blocked after restart' });
    assert.equal(blockedAgain.status, 409, JSON.stringify(blockedAgain.body));
    assert.equal(blockedAgain.body.code, 'stop/claim-revoked');
    const blockedSendAgain = await afterRestart.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId });
    assert.equal(blockedSendAgain.status, 409, JSON.stringify(blockedSendAgain.body));
    assert.equal(blockedSendAgain.body.code, 'stop/claim-revoked');
    ctx.runtime.scheduler.start();
    await sleep(80);
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queued.id).status, 'queued', 'still queued after restart under the restored barrier');
    assert.equal(ctx.gated.pending.has(queued.id), false);
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);

    // Safe resume with a CURRENT preview digest, then the real scheduler claims
    // the steered revision and the worker receives the durable guidance text.
    const preview = await afterRestart.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await afterRestart.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'w577-reauth-1', grantedAt: ctx.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    ctx.runtime.scheduler.kick();
    await waitFor(() => ctx.gated.pending.has(queued.id), { label: 'steered prompt claimed after resume' });
    const claimedRun = ctx.gated.calls.find((call) => call.id === queued.id);
    assert.ok(claimedRun, 'the next real claim exists');
    assert.match(claimedRun.promptText, /edited by queue before pause/);
    assert.match(claimedRun.promptText, /\[Owner steer guidance\] rev 3/);
    assert.match(claimedRun.promptText, /Steer: use only the synthetic fixture/);
    ctx.gated.resolve(queued.id, { status: 'completed', output: 'steered run done' });
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queued.id).status === 'completed', { label: 'steered prompt completed' });
    const admitted = await afterRestart.post('/api/v1/prompts', { projectId, promptText: 'admitted after resume' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  });
});

// ---------------------------------------------------------------------------
// 3. Emergency stop via real HTTP: blocks new work/retry, cancels via scheduler
//    cancel, reports the in-flight unrecoverable task + effect, never shows
//    Stopped while unresolved, explicit reconciliation, no duplicate effects
//    on repeated emergency/effect calls, stale digest conflict, clean resume.
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: emergency blocks new work, reports in-flight unrecoverable tasks/effects (never Stopped), reconciles once with no duplicate effects', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 emergency');
    const p1 = await createPrompt(api, projectId, 'emergency: active stubborn run');
    const p2 = await createPrompt(api, projectId, 'emergency: queued run');
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(p1.id), { label: 'p1 claimed before emergency' });
    ctx.gated.ignoreAbort(p1.id); // the active worker does not acknowledge cancellation

    const emergency = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'emergency', reason: 'w577 synthetic emergency',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    assert.equal(emergency.body.barrier.kind, 'emergency');
    assert.equal(emergency.body.view.stopped, false);
    assert.equal(emergency.body.view.display, 'stopping');
    const signal = emergency.body.signals[0];
    assert.ok(signal, 'the active prompt has a cooperative cancel signal');
    const taskId = signal.taskId;
    assert.equal('pid' in signal, false, 'signals are worker-addressed, never pid-addressed');
    assert.equal(signal.ackState, 'acknowledged');
    const legacyStopId = emergency.body.legacyEmergency?.stopId;
    assert.ok(legacyStopId, JSON.stringify(emergency.body.legacyEmergency));
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM emergency_stops WHERE idempotency_key = ?').get(`stop-control:${emergency.body.barrierId}`).c, 1);

    // Repeated emergency click: same barrier + same linked stop + no new signal.
    const repeatEmergency = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'repeat click' });
    assert.equal(repeatEmergency.status, 200, JSON.stringify(repeatEmergency.body));
    assert.equal(repeatEmergency.body.changed, false);
    assert.equal(repeatEmergency.body.idempotent, true);
    assert.equal(repeatEmergency.body.barrierId, emergency.body.barrierId);
    assert.deepEqual(repeatEmergency.body.signals, []);
    assert.equal(repeatEmergency.body.legacyEmergency.stopId, legacyStopId);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM emergency_stops WHERE idempotency_key = ?').get(`stop-control:${emergency.body.barrierId}`).c, 1);

    // The stubborn in-flight run remains active: the ledger must say so, never Stopped.
    const whileInFlight = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(whileInFlight.status, 200);
    assert.equal(whileInFlight.body.display, 'stopping');
    assert.equal(whileInFlight.body.stopped, false);
    assert.equal(whileInFlight.body.label, 'Stopping');
    assert.ok(whileInFlight.body.tasks.active >= 1, JSON.stringify(whileInFlight.body.tasks));
    assert.ok(whileInFlight.body.unresolvedTaskIds.includes(taskId), JSON.stringify(whileInFlight.body.unresolvedTaskIds));

    // New admission + retry stay blocked; queued work is cancelled by the
    // linked legacy emergency freeze and retry is refused.
    const deniedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'must stay blocked by emergency' });
    assert.equal(deniedCreate.status, 409, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'stop/claim-revoked');
    assert.equal(deniedCreate.body.barrierKind, 'emergency');
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2.id).status === 'cancelled', { label: 'p2 cancelled by emergency freeze' });
    const deniedRetry = await api.post(`/api/v1/prompts/${p2.id}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'stop/claim-revoked');

    // Declare the in-flight remote effect as unrecoverable/unknown.
    const effect = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'w577-eff-remote-1', taskId, classification: 'unknown', label: 'synthetic provider write has no receipt',
    });
    assert.equal(effect.status, 200, JSON.stringify(effect.body));
    assert.equal(effect.body.changed, true);
    assert.deepEqual(effect.body.view.unresolvedEffectIds, ['w577-eff-remote-1']);
    assert.equal(effect.body.view.stopped, false);
    const effectReplay = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'w577-eff-remote-1', taskId, classification: 'unknown', label: 'synthetic provider write has no receipt',
    });
    assert.equal(effectReplay.status, 200, JSON.stringify(effectReplay.body));
    assert.equal(effectReplay.body.changed, false, 'same effectId+classification is idempotent, no duplicate effect');
    assert.equal(ctx.runtime.v7StopControl.snapshot().effects.length, 1);

    // While unresolved: not Stopped, resume preview blocked.
    const unresolved = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(unresolved.body.stopped, false);
    assert.ok(unresolved.body.unresolvedEffectIds.includes('w577-eff-remote-1'));
    const previewBefore = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(previewBefore.body.allowed, false);
    assert.ok(previewBefore.body.blockers.some((blocker) => blocker.code === 'unresolved_tasks'));
    assert.ok(previewBefore.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));

    // A state change invalidates the old digest (conflict reporting, not silent overwrite).
    const staleDigest = previewBefore.body.resumeToken;
    ctx.gated.resolve(p1.id, { status: 'failed', error: 'synthetic in-flight task eventually exits' });
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1.id).status === 'cancelled', { label: 'p1 finalized cancelled after stubborn exit' });
    const afterTaskEnd = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(afterTaskEnd.body.tasks.active, 0);
    assert.equal(afterTaskEnd.body.display, 'reconciling');
    assert.equal(afterTaskEnd.body.stopped, false, 'unresolved effect still forbids Stopped');
    assert.equal(afterTaskEnd.body.label, 'Reconciling');
    // Blockers are checked before reauthorization: the old digest attempt is
    // reported as resume-blocked (never as a silent success).
    const blockedResumeAttempt = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true, reauthorization: { id: 'w577-reauth-blocked-attempt', grantedAt: ctx.clock.now, digest: staleDigest },
    });
    assert.equal(blockedResumeAttempt.status, 409, JSON.stringify(blockedResumeAttempt.body));
    assert.equal(blockedResumeAttempt.body.code, 'stop/resume-blocked');

    const previewBlocked = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(previewBlocked.body.allowed, false);
    assert.ok(previewBlocked.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));
    const resumeBlocked = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true, reauthorization: { id: 'w577-reauth-blocked', grantedAt: ctx.clock.now, digest: previewBlocked.body.resumeToken },
    });
    assert.equal(resumeBlocked.status, 409, JSON.stringify(resumeBlocked.body));
    assert.equal(resumeBlocked.body.code, 'stop/resume-blocked');

    // Explicit owner reconciliation with evidence; a second reconcile conflicts.
    const reconciled = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'w577-eff-remote-1', outcome: 'not_applied', evidence: 'synthetic audit: no provider write was recorded',
    });
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.view.display, 'stopped');
    assert.equal(reconciled.body.view.stopped, true);
    assert.equal(reconciled.body.effect.reconciliation.actor, ctx.runtime.bootstrap.owner.id);
    const reconcileAgain = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'w577-eff-remote-1', outcome: 'not_applied', evidence: 'duplicate owner click',
    });
    assert.equal(reconcileAgain.status, 409, JSON.stringify(reconcileAgain.body));
    assert.equal(reconcileAgain.body.code, 'stop/effect-already-reconciled');

    // An allowed preview digest is invalidated by ANY later state change:
    // adding a resolved effect bumps the state revision, so the old digest is
    // reported as stale rather than accepted.
    const previewAllowed = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(previewAllowed.status, 200, JSON.stringify(previewAllowed.body));
    assert.equal(previewAllowed.body.allowed, true, JSON.stringify(previewAllowed.body.blockers));
    const addResolvedEffect = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'w577-eff-resolved-after-reconcile', taskId, classification: 'none',
      label: 'no side effect for the already terminal attempt (revision change only)',
    });
    assert.equal(addResolvedEffect.status, 200, JSON.stringify(addResolvedEffect.body));
    const staleResume = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true, reauthorization: { id: 'w577-reauth-stale', grantedAt: ctx.clock.now, digest: previewAllowed.body.resumeToken },
    });
    assert.equal(staleResume.status, 409, JSON.stringify(staleResume.body));
    assert.equal(staleResume.body.code, 'stop/reauthorization-stale');

    // Fresh digest-bound resume releases the barrier and the ONE linked stop.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true, reauthorization: { id: 'w577-reauth-final', grantedAt: ctx.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.view.display, 'active');
    assert.ok(resumed.body.legacyEmergency.resumed.includes(legacyStopId), JSON.stringify(resumed.body.legacyEmergency));
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(legacyStopId).status, 'resumed');

    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after emergency resume' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
    const afterResume = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(afterResume.body.display, 'active');
    assert.equal(afterResume.body.stopped, false);
  });
});

// ---------------------------------------------------------------------------
// 4. Real HTTP queue concurrency: queued edit/revision race (one winner, all
//    conflicts reported), same-commandId concurrent replay, send-now vs cancel
//    race, duplicate prompt create, send-now replay after claim + after cancel
//    with ZERO duplicate claims/side effects.
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: revision race reports conflicts, duplicate request replays are idempotent, send-now vs cancel never double-applies', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 queue races');

    // ---- queued edit/revision race: 4 concurrent writers, one expectedRevision ----
    const raced = await createPrompt(api, projectId, 'race base text');
    const raceCalls = [1, 2, 3, 4].map((n) => api.patch(`/api/v1/prompts/${raced.id}/queue`, {
      projectId, expectedRevision: 1, promptText: `race winner candidate ${n}`, commandId: `w577-qedit-race-${n}`,
    }));
    const raceResults = await Promise.all(raceCalls);
    const winners = raceResults.filter((r) => r.status === 200);
    const conflicts = raceResults.filter((r) => r.status === 409);
    assert.equal(winners.length, 1, JSON.stringify(raceResults.map((r) => [r.status, r.body?.code])));
    assert.equal(conflicts.length, 3);
    for (const conflict of conflicts) {
      assert.equal(conflict.body.code, 'queue/revision-conflict');
      assert.equal(conflict.body.currentRevision, 2);
      assert.equal(conflict.body.expectedRevision, 1);
    }
    assert.equal(winners[0].body.version, 2);
    const afterRace = await api.get(`/api/v1/prompts/${raced.id}?projectId=${projectId}`);
    assert.equal(afterRace.body.version, 2);
    assert.match(afterRace.body.prompt_text, /^race winner candidate \d$/);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(raced.id).c, 1, 'one historical snapshot only — no silent overwrites');

    // ---- same-commandId concurrent queue edit replays identically ----
    const replayPrompt = await createPrompt(api, projectId, 'replay base text');
    const sameCalls = [1, 2, 3, 4].map(() => api.patch(`/api/v1/prompts/${replayPrompt.id}/queue`, {
      projectId, expectedRevision: 1, promptText: 'same idempotent edit', commandId: 'w577-qedit-same-1',
    }));
    const sameResults = await Promise.all(sameCalls);
    assert.deepEqual(sameResults.map((r) => r.status), [200, 200, 200, 200], JSON.stringify(sameResults.map((r) => [r.status, r.body?.code])));
    for (const result of sameResults) assert.equal(result.body.version, 2);
    assert.equal(sameResults.filter((r) => r.body.idempotent === true).length, 3, 'the three replays carry idempotent:true');
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(replayPrompt.id).c, 1, 'replay adds no second snapshot');
    const reused = await api.patch(`/api/v1/prompts/${replayPrompt.id}/queue`, {
      projectId, expectedRevision: 1, promptText: 'different payload with same commandId', commandId: 'w577-qedit-same-1',
    });
    assert.equal(reused.status, 409);
    assert.equal(reused.body.code, 'queue/command-conflict');

    // ---- duplicate prompt create (body commandId + Idempotency-Key header) ----
    const created = await api.post('/api/v1/prompts', {
      projectId, promptText: 'one durable prompt only', commandId: 'w577-create-1',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const replayedCreate = await api.post('/api/v1/prompts', {
      projectId, promptText: 'one durable prompt only', commandId: 'w577-create-1',
    });
    assert.equal(replayedCreate.status, 200, JSON.stringify(replayedCreate.body));
    assert.equal(replayedCreate.body.idempotent, true);
    assert.equal(replayedCreate.body.id, created.body.id);
    assert.equal(ctx.runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.commandId') = 'w577-create-1'").get().c, 1);
    const conflictingCreate = await api.post('/api/v1/prompts', {
      projectId, promptText: 'same key different prompt text', commandId: 'w577-create-1',
    });
    assert.equal(conflictingCreate.status, 409, JSON.stringify(conflictingCreate.body));
    assert.equal(conflictingCreate.body.code, 'queue/command-conflict');

    // ---- send-now claims a queued prompt (real scheduler), replay adds no claim ----
    const older = await createPrompt(api, projectId, 'older high priority should be skipped by send-now', { priority: 'high' });
    const target = await createPrompt(api, projectId, 'target send-now prompt');
    ctx.runtime.scheduler.start();
    const sent = await api.post(`/api/v1/prompts/${target.id}/send-now`, {
      projectId, onBusy: 'block', expectedRevision: 1, commandId: 'w577-send-1',
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.action, 'claimed');
    assert.equal(sent.body.sent, true);
    assert.equal(sent.body.status, 'running');
    assert.ok(ctx.gated.pending.has(target.id), 'the selected prompt was really claimed');
    assert.equal(ctx.gated.pending.has(older.id), false, 'the older queued prompt was not claimed');
    const callsAfterClaim = ctx.gated.calls.filter((call) => call.id === target.id).length;
    assert.equal(callsAfterClaim, 1);

    const replaySend = await api.post(`/api/v1/prompts/${target.id}/send-now`, {
      projectId, onBusy: 'block', expectedRevision: 1, commandId: 'w577-send-1',
    });
    assert.equal(replaySend.status, 200, JSON.stringify(replaySend.body));
    assert.equal(replaySend.body.idempotent, true);
    assert.equal(replaySend.body.action, 'claimed');
    assert.equal(ctx.gated.calls.filter((call) => call.id === target.id).length, 1, 'send-now replay caused no second claim');
    const conflictSend = await api.post(`/api/v1/prompts/${target.id}/send-now`, {
      projectId, onBusy: 'next', expectedRevision: 1, commandId: 'w577-send-1',
    });
    assert.equal(conflictSend.status, 409, JSON.stringify(conflictSend.body));
    assert.equal(conflictSend.body.code, 'queue/command-conflict');

    // cancel an already-claimed prompt (cooperative 202), then replay send-now:
    // the stored receipt is replayed but no new claim is made.
    const cancelled = await api.post(`/api/v1/prompts/${target.id}/cancel`, { projectId, reason: 'w577 cancel after send-now' });
    assert.equal(cancelled.status, 202, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.cancelling, target.id);
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(target.id).status === 'cancelled', { label: 'cancelled after send-now' });
    const replayAfterCancel = await api.post(`/api/v1/prompts/${target.id}/send-now`, {
      projectId, onBusy: 'block', expectedRevision: 1, commandId: 'w577-send-1',
    });
    assert.equal(replayAfterCancel.status, 200, JSON.stringify(replayAfterCancel.body));
    assert.equal(replayAfterCancel.body.idempotent, true);
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(target.id).status, 'cancelled');
    assert.equal(ctx.gated.calls.filter((call) => call.id === target.id).length, 1, 'replay after cancel re-claimed nothing');
    const sendCancelled = await api.post(`/api/v1/prompts/${target.id}/send-now`, { projectId });
    assert.equal(sendCancelled.status, 409, JSON.stringify(sendCancelled.body));
    assert.equal(sendCancelled.body.code, 'queue/invalid-state');

    // ---- send-now vs cancel race, repeated with fresh prompts ----
    const raceSummary = { sendNowWon: 0, cancelWon: 0 };
    for (let i = 0; i < 5; i += 1) {
      const prompt = await createPrompt(api, projectId, `send-now vs cancel race ${i}`);
      const [sendRes, cancelRes] = await Promise.all([
        api.post(`/api/v1/prompts/${prompt.id}/send-now`, { projectId, commandId: `w577-race-send-${i}` }),
        api.post(`/api/v1/prompts/${prompt.id}/cancel`, { projectId, reason: 'w577 race cancel' }),
      ]);
      const sendClaimed = sendRes.status === 200 && sendRes.body?.action === 'claimed';
      const cancelWon = cancelRes.status === 200 && cancelRes.body?.status === 'cancelled';
      assert.ok(
        (sendClaimed && cancelRes.status === 202) || (cancelWon && sendRes.status === 409),
        `unexpected race outcome: send=${sendRes.status} ${JSON.stringify(sendRes.body)} cancel=${cancelRes.status} ${JSON.stringify(cancelRes.body)}`,
      );
      if (sendClaimed) {
        raceSummary.sendNowWon += 1;
        assert.equal(sendRes.body.sent, true);
      } else {
        raceSummary.cancelWon += 1;
        assert.equal(cancelWon, true);
        assert.equal(sendRes.body.code, 'queue/invalid-state');
      }
      await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'cancelled', {
        label: `race ${i} prompt cancelled/finalized`,
      });
      assert.ok(ctx.gated.calls.filter((call) => call.id === prompt.id).length <= 1, 'at most one claim per raced prompt');
    }
    assert.equal(raceSummary.sendNowWon + raceSummary.cancelWon, 5);
    // No race left pending work or a dangling groom marker.
    assert.equal(ctx.runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.sendNowGroom') IS NOT NULL").get().c, 0);
    assert.equal(ctx.runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.sendNowNext') IS NOT NULL").get().c, 0);
  });
});

// ---------------------------------------------------------------------------
// 5. W577-F1 — Stop vs Send now. With a pause barrier active and a busy lane,
//    send-now used to return 202 accepted and persist sendNowNext even though
//    the stop-control DB gate would never let the prompt be claimed. The
//    stop-control wrapper now fails closed BEFORE any queue marker mutation;
//    after a fresh resume the same send-now next works and claims next.
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: send-now under an active Stop is refused before any marker; after resume next claims the selected prompt', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 send-now vs stop');
    const active = await createPrompt(api, projectId, 'stays active through pause');
    const queued = await createPrompt(api, projectId, 'busy-lane target for send-now next');
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(active.id), { label: 'active prompt claimed' });
    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w577 send-now stop gate',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const barrierId = pause.body.barrierId;

    const sendNext = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId, onBusy: 'next', commandId: 'w577-send-under-stop' });
    assert.equal(sendNext.status, 409, JSON.stringify(sendNext.body));
    assert.equal(sendNext.body.code, 'stop/claim-revoked');
    assert.equal(sendNext.body.barrierKind, 'pause');
    assert.ok(sendNext.body.barrierIds.includes(barrierId));
    const sendReplace = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId, onBusy: 'replace' });
    assert.equal(sendReplace.status, 409, JSON.stringify(sendReplace.body));
    assert.equal(sendReplace.body.code, 'stop/claim-revoked');
    const sendBlock = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId, onBusy: 'block' });
    assert.equal(sendBlock.status, 409, JSON.stringify(sendBlock.body));
    assert.equal(sendBlock.body.code, 'stop/claim-revoked');

    // No 202 acceptance, no pending-next marker, no claim, no version bump.
    const rowDuringStop = ctx.runtime.db.prepare('SELECT status, version, metadata_json FROM prompt_runs WHERE id = ?').get(queued.id);
    assert.equal(rowDuringStop.status, 'queued');
    assert.equal(rowDuringStop.version, 1);
    assert.equal(JSON.parse(rowDuringStop.metadata_json).sendNowNext, undefined);
    assert.equal(JSON.parse(rowDuringStop.metadata_json).sendNowGroom, undefined);
    assert.equal(ctx.gated.pending.has(queued.id), false);
    assert.equal(ctx.gated.calls.filter((call) => call.id === queued.id).length, 0);
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(active.id).status, 'running', 'pause never cancels or signals the active run');
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(`v65q:w577-send-under-stop`).c, 0, 'a refused send-now stores no command receipt');

    // Positive control after a fresh digest-bound resume: send-now next is
    // accepted, persists its marker, and the real scheduler claims it next.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true, reauthorization: { id: 'w577-send-stop-reauth', grantedAt: ctx.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    const acceptedNext = await api.post(`/api/v1/prompts/${queued.id}/send-now`, { projectId, onBusy: 'next', commandId: 'w577-send-after-resume' });
    assert.equal(acceptedNext.status, 202, JSON.stringify(acceptedNext.body));
    assert.equal(acceptedNext.body.action, 'run_next_pending');
    assert.equal(acceptedNext.body.accepted, true);
    const rowAfterAccept = ctx.runtime.db.prepare('SELECT status, metadata_json FROM prompt_runs WHERE id = ?').get(queued.id);
    assert.equal(rowAfterAccept.status, 'queued');
    assert.ok(JSON.parse(rowAfterAccept.metadata_json).sendNowNext, 'the accepted next intent is durably recorded after resume');
    ctx.gated.resolve(active.id, { status: 'completed', output: 'active run done' });
    await waitFor(() => ctx.gated.pending.has(queued.id), { label: 'queued next target claimed after active completes' });
    ctx.gated.resolve(queued.id, { status: 'completed', output: 'next target done' });
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queued.id).status === 'completed', { label: 'next target completed' });
  });
});

// ---------------------------------------------------------------------------
// 6. Steer backend semantics against the SAME runtime SQLite: validation,
//    claimed/cancelled/deleted refusal, concurrent steer revision race, same
//    commandId replay, command conflict, guidance history read-back, legacy
//    bootstrap-owner path and fail-closed missing owner identity.
// ---------------------------------------------------------------------------
test('V10 R05 queue/HTTP w577: Steer backend revision race, replay/conflict, claimed/cancelled/tombstoned refusal and owner fail-closed', async () => {
  await withAuthRuntime(async (ctx) => {
    const api = ctx.api();
    const projectId = await createProject(api, ctx.runtime.bootstrap.workspaceId, 'W577 steer backend');
    const { service, ownerAccountId } = makeSteerService(ctx);
    ctx.ownerAccountId = ownerAccountId;
    const auth = ownerAuthContext(ctx);

    // ---- concurrent Steer writers with ONE expectedRevision: exactly one wins ----
    const raced = await createPrompt(api, projectId, 'steer race base text');
    const results = await Promise.all([1, 2, 3, 4].map((n) => Promise.resolve().then(() => service.steer({
      authContext: auth, promptId: raced.id, projectId, expectedRevision: 1,
      guidance: `steer race candidate ${n}`, commandId: `w577-steer-race-${n}`,
    })).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }))));
    const ok = results.filter((r) => r.ok);
    const conflicts = results.filter((r) => !r.ok);
    assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.ok ? 'ok' : r.error?.code)));
    assert.equal(conflicts.length, 3);
    for (const conflict of conflicts) {
      assert.equal(conflict.error.code, 'steer/revision-conflict');
      assert.equal(conflict.error.status, 409);
      assert.equal(conflict.error.details.currentRevision, 2);
      assert.equal(conflict.error.details.expectedRevision, 1);
    }
    assert.equal(ok[0].value.version, 2);
    assert.equal(ctx.runtime.db.prepare('SELECT version, prompt_text FROM prompt_runs WHERE id = ?').get(raced.id).version, 2);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(raced.id).c, 1);
    const raceMeta = JSON.parse(ctx.runtime.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(raced.id).metadata_json);
    assert.equal(raceMeta.steer.guidance.length, 1, 'one guidance record, no silent overwrite');

    // ---- same commandId concurrent Steer: identical replay, one revision ----
    const same = await createPrompt(api, projectId, 'steer replay base text');
    const sameResults = await Promise.all([1, 2, 3, 4].map(() => Promise.resolve().then(() => service.steer({
      authContext: auth, promptId: same.id, projectId, expectedRevision: 1,
      guidance: 'same durable steering guidance', commandId: 'w577-steer-same-1',
    }))));
    assert.equal(sameResults.every((r) => r.version === 2), true);
    assert.equal(sameResults.filter((r) => r.idempotent === true).length, 3);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(same.id).c, 1);
    assert.equal(service.guidanceHistory({ promptId: same.id, projectId }).guidance.length, 1);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(`${PROMPT_STEER_COMMAND_PREFIX}w577-steer-same-1`).c, 1);
    let commandConflict = null;
    try {
      service.steer({
        authContext: auth, promptId: same.id, projectId, expectedRevision: 1,
        guidance: 'same commandId but different guidance', commandId: 'w577-steer-same-1',
      });
    } catch (error) { commandConflict = error; }
    assert.equal(commandConflict?.code, 'steer/command-conflict');
    assert.equal(commandConflict?.status, 409);
    assert.equal(ctx.runtime.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(same.id).version, 2, 'conflict changed nothing');

    // ---- input validation: explicit revision + non-empty guidance ----
    for (const patch of [{ expectedRevision: undefined }, { expectedRevision: 0 }, { expectedRevision: 1.5 }, { guidance: '   ' }, { guidance: 42 }]) {
      let invalid = null;
      try {
        service.steer({ authContext: auth, promptId: same.id, projectId, expectedRevision: 1, guidance: 'valid text', ...patch });
      } catch (error) { invalid = error; }
      assert.equal(invalid?.code, 'steer/invalid-input', JSON.stringify(patch));
      assert.equal(invalid?.status, 400);
    }

    // Cancelled queued leftovers will never be claimed, so the next queued
    // prompt in this project is the one the real scheduler claims.
    for (const leftover of [raced.id, same.id]) {
      const cancelledLeftover = await api.post(`/api/v1/prompts/${leftover}/cancel`, { projectId, reason: 'w577 steer case cleanup' });
      assert.equal(cancelledLeftover.status, 200, JSON.stringify(cancelledLeftover.body));
    }

    // ---- claimed/running prompt is never mutated ----
    const running = await createPrompt(api, projectId, 'steer claimed base text');
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.gated.pending.has(running.id), { label: 'steer running prompt claimed' });
    let claimedError = null;
    try {
      service.steer({ authContext: auth, promptId: running.id, projectId, expectedRevision: 1, guidance: 'must not mutate a running prompt' });
    } catch (error) { claimedError = error; }
    assert.equal(claimedError?.code, 'steer/claimed');
    assert.equal(claimedError?.status, 409);
    assert.equal(ctx.runtime.db.prepare('SELECT prompt_text, version FROM prompt_runs WHERE id = ?').get(running.id).prompt_text, 'steer claimed base text');
    assert.equal(ctx.runtime.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(running.id).version, 1);
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(running.id).c, 0);

    // ---- a cancelled prompt and a tombstoned prompt are refused with no mutation ----
    const cancelled = await createPrompt(api, projectId, 'steer cancelled base text');
    const cancelRes = await api.post(`/api/v1/prompts/${cancelled.id}/cancel`, { projectId, reason: 'w577 steer cancelled case' });
    assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));
    let cancelledError = null;
    try {
      service.steer({ authContext: auth, promptId: cancelled.id, projectId, expectedRevision: 1, guidance: 'too late' });
    } catch (error) { cancelledError = error; }
    assert.equal(cancelledError?.code, 'steer/invalid-state');
    assert.equal(ctx.runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(cancelled.id).prompt_text, 'steer cancelled base text');

    const deleted = await createPrompt(api, projectId, 'steer deleted base text');
    const deleteRes = await api.del(`/api/v1/prompts/${deleted.id}/queue`, { projectId, expectedRevision: 1, commandId: 'w577-steer-delete-1' });
    assert.equal(deleteRes.status, 200, JSON.stringify(deleteRes.body));
    let deletedError = null;
    try {
      service.steer({ authContext: auth, promptId: deleted.id, projectId, expectedRevision: 1, guidance: 'tombstoned' });
    } catch (error) { deletedError = error; }
    assert.equal(deletedError?.code, 'steer/deleted');
    assert.equal(ctx.runtime.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(deleted.id).version, 2);

    // ---- legacy no-auth path uses the server bootstrap owner; missing owner fails closed ----
    const legacy = await createPrompt(api, projectId, 'steer legacy base text');
    const legacyResult = service.steer({ promptId: legacy.id, projectId, expectedRevision: 1, guidance: 'legacy local owner steering' });
    assert.equal(legacyResult.version, 2);
    assert.equal(legacyResult.guidance.actor, ctx.runtime.bootstrap.owner.id);
    const noOwnerService = createPromptSteerService({ db: ctx.runtime.db, now: () => new Date(ctx.clock.now).toISOString() });
    let noOwnerError = null;
    try {
      noOwnerService.steer({ promptId: legacy.id, projectId, expectedRevision: 2, guidance: 'no actor' });
    } catch (error) { noOwnerError = error; }
    assert.equal(noOwnerError?.code, 'steer/owner-only');
    assert.equal(noOwnerError?.status, 403);

    ctx.gated.resolve(running.id, { status: 'completed', output: 'running prompt done' });
    await waitFor(() => ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(running.id).status === 'completed', { label: 'running prompt completed' });
  });
});
