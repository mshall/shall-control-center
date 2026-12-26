// V6.5 concurrency stress — real auth-gated createApp over a temp-file SQLite
// database (all migrations through 0065), a loopback test IdP owner session,
// the real Hono routes and the real DurablePromptScheduler with a gated
// deterministic worker. Every race is a Promise.all batch of 4-8 concurrent
// in-process HTTP requests. No product code is modified and no model/provider
// call is made.
//
// Iterations: SHALL_V65_CONCURRENCY_ITERATIONS (default 6, clamped 1..40).
// Batch size per race is bounded to 4-6 requests; an iteration runs the next
// race only after the previous one was asserted and drained, so the test is
// deterministic and repeatable (seeded order shuffles only).
//
// Real seams: createApp({ dbPath: <temp file>, authTestIdp, scheduler: { worker } })
// and the real createApp() auth gate. The worker body is a Promise gate (no
// model, no provider, no tool, no network) exactly like v65-goals-queue-api.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const ITERATIONS = (() => {
  const raw = Number(process.env.SHALL_V65_CONCURRENCY_ITERATIONS ?? 6);
  return Number.isInteger(raw) && raw >= 1 && raw <= 40 ? raw : 6;
})();
const SMALL = Math.min(ITERATIONS, 4);

const CLIENT_ID = '1234567890-w159concurrency.apps.googleusercontent.com';
const CLIENT_SECRET = 'w159-concurrency-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43159/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w159concurrency-owner', email: 'w159-concurrency-owner@example.invalid', email_verified: true,
  name: 'W159 Concurrency Owner', picture: 'https://example.invalid/w159-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w159concurrency-second', email: 'w159-concurrency-second@example.invalid', email_verified: true,
  name: 'W159 Concurrency Second', picture: 'https://example.invalid/w159-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeoutMs = 3000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp(users) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET, users, issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDirectory() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-concurrency-stress-'));
  return {
    dir,
    dbPath: join(dir, 'stress.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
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
  assert.equal(startRes.status, 200, `loopback IdP start failed: ${await startRes.clone().text()}`);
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

async function linkIdentity(runtime, ownerUserId, subject, key) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w159-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w159-test-verified-identity' },
  });
}

// The only non-real part: the model worker body. Claims, leases, finalize,
// Goal guard, Goal rounds, HTTP routes, auth and SQLite are all production code.
function controlledWorker() {
  const started = [];
  const gates = new Map();
  const worker = async (run, { signal }) => {
    started.push(run.id);
    if (signal?.aborted) return { status: 'cancelled' };
    await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        gates.delete(run.id);
        resolve(value);
      };
      gates.set(run.id, () => finish({ status: 'completed', output: 'synthetic completion' }));
      signal?.addEventListener('abort', () => finish({ status: 'cancelled' }), { once: true });
      if (signal?.aborted) finish({ status: 'cancelled' });
    });
    return signal?.aborted
      ? { status: 'cancelled' }
      : { status: 'completed', output: 'synthetic completion' };
  };
  const release = (id) => {
    const gate = gates.get(id);
    if (gate) { gates.delete(id); gate(); }
  };
  return { worker, started, gates, release };
}

// Records and asserts every response: no 5xx, no SQLite busy/locked surface.
function makeClient(app) {
  const observed = [];
  async function record(res, method, path) {
    const text = await res.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    const code = parsed && typeof parsed === 'object' ? parsed.code : undefined;
    observed.push({ method, path, status: res.status, code });
    assert.ok(res.status < 500, `${method} ${path} returned ${res.status}: ${text.slice(0, 400)}`);
    assert.equal(/SQLITE_BUSY|database is locked/i.test(text), false,
      `${method} ${path} surfaced a SQLite busy/locked error: ${text.slice(0, 300)}`);
    return { status: res.status, body: parsed, headers: res.headers, text };
  }
  async function request(cookie, method, path, body, opts = {}) {
    const headers = { ...(opts.headers ?? {}) };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(`http://localhost${path}`, {
      method, headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return record(res, method, path);
  }
  // A real in-flight request whose JSON body arrives after delayMs. Used to
  // widen a genuinely concurrent two-request window (the handler awaits the
  // body) without changing any product code or route order.
  async function requestDelayed(cookie, method, path, body, delayMs) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(encoder.encode(JSON.stringify(body)));
          controller.close();
        }, delayMs);
      },
    });
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
      body: stream, duplex: 'half',
    });
    return record(res, method, path);
  }
  return { request, requestDelayed, observed };
}

// Real auth-gated createApp on an isolated temp SQLite file + loopback IdP.
async function withAuthRuntime(run, options = {}) {
  const users = options.users ?? [OWNER_USER, SECOND_USER];
  const provider = await startIdp(users);
  try {
    return await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const temp = tempDirectory();
      const control = controlledWorker();
      let runtime = null;
      try {
        runtime = createApp({
          dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, queueUndoWindowMs: 120_000,
          localAIAdmissionMode: 'off', // W876: queue/claim stress test with a stubbed worker; local-AI admission out of scope
          scheduler: {
            concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000,
            heartbeatMs: 5_000, monitorMs: 10, worker: control.worker,
            ...(options.scheduler ?? {}),
          },
          ...(options.appOptions ?? {}),
        });
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w159-concurrency-link-owner');
        const ownerSession = await signIn(runtime.app);
        const client = makeClient(runtime.app);
        const listed = await client.request(ownerSession.cookie, 'GET', '/api/v1/workspaces');
        assert.equal(listed.status, 200, 'owner session can list workspaces');
        return await run({
          runtime, app: runtime.app, db: runtime.db, scheduler: runtime.scheduler,
          control, provider, temp, cookie: ownerSession.cookie,
          request: client.request, requestDelayed: client.requestDelayed, observed: client.observed,
          workspaceId: listed.body.workspaces[0].id,
        });
      } finally {
        if (runtime) {
          try { await runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* test cleanup */ }
          try { runtime.db.close(); } catch { /* already closed */ }
        }
        temp.cleanup();
      }
    });
  } finally {
    await provider.close();
  }
}

function pauseScheduler(runtime) {
  runtime.scheduler.started = false;
  if (runtime.scheduler.timer) {
    clearTimeout(runtime.scheduler.timer);
    runtime.scheduler.timer = null;
  }
}

async function drainScheduler(runtime, ids = []) {
  pauseScheduler(runtime);
  for (const id of ids) {
    try { runtime.scheduler.cancel(id, 'concurrency-stress cleanup'); } catch { /* cleanup */ }
  }
  await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler active map to drain' });
}

async function createProject(request, cookie, workspaceId, name) {
  const created = await request(cookie, 'POST', '/api/v1/projects', { name, workspaceId });
  assert.equal(created.status, 201, `project create failed: ${created.text.slice(0, 300)}`);
  return created.body.project;
}

async function createPrompt(request, cookie, projectId, body = {}) {
  const created = await request(cookie, 'POST', '/api/v1/prompts', { projectId, promptText: 'synthetic prompt', ...body });
  assert.equal(created.status, 201, `prompt create failed: ${created.text.slice(0, 300)}`);
  return created.body;
}

async function createActiveGoal(request, cookie, projectId, { title, acceptanceCriteria = [{ id: 'c1', text: 'done' }] }) {
  const created = await request(cookie, 'POST', '/api/v1/goals', {
    projectId, title, objective: 'Concurrency stress goal', acceptanceCriteria,
  });
  assert.equal(created.status, 201, `goal create failed: ${created.text.slice(0, 300)}`);
  const goal = created.body.goal;
  const activated = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/activate`, {});
  assert.equal(activated.status, 200, `goal activate failed: ${activated.text.slice(0, 300)}`);
  assert.equal(activated.body.goal.state, 'active');
  return activated.body.goal;
}

function dbQueueCounts(db, projectId) {
  const visible = "json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NULL";
  const count = (where) => db.prepare(`SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND ${where}`).get(projectId).c;
  return {
    queued: count(`status = 'queued' AND ${visible}`),
    waiting: count(`status = 'waiting' AND ${visible}`),
    running: count(`status = 'running'`),
    deleted: count(`json_extract(COALESCE(metadata_json,'{}'),'$.tombstone') IS NOT NULL`),
    total: count(visible),
  };
}

async function assertQueueListConsistent(request, cookie, db, projectId) {
  const counts = dbQueueCounts(db, projectId);
  const list = await request(cookie, 'GET', `/api/v1/prompts?projectId=${projectId}&limit=500`);
  assert.equal(list.status, 200);
  assert.equal(list.body.total, counts.total, 'list total matches DB visible rows');
  assert.equal(list.body.queued, counts.queued, 'list queued matches DB');
  assert.equal(list.body.waiting, counts.waiting, 'list waiting matches DB');
  assert.equal(list.body.running, counts.running, 'list running matches DB');
  assert.equal(list.body.runs.some((run) => run.tombstoned === true), false, 'default list hides tombstones');
  const all = await request(cookie, 'GET', `/api/v1/prompts?projectId=${projectId}&limit=500&includeDeleted=1`);
  assert.equal(all.status, 200);
  assert.equal(all.body.total, counts.total + counts.deleted, 'includeDeleted total matches DB');
  assert.equal(all.body.runs.filter((run) => run.tombstoned === true).length, counts.deleted);
  return counts;
}

function assertNoTransientGroom(db) {
  const left = db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.sendNowGroom') IS NOT NULL").get().c;
  assert.equal(left, 0, 'no transient sendNowGroom metadata may survive a race');
}

// Deterministic seeded shuffle so request ordering varies across iterations
// while every run of the suite follows the same reproducible sequence.
function makeRng(seedText) {
  let state = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    state ^= seedText.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rng) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// entries: [{ label, run: () => Promise<response>, ...meta }] — shuffles and
// invokes them all in one Promise.all batch (bounded 4-8).
async function raceEntries(entries, rng) {
  const ordered = shuffle(entries, rng);
  return Promise.all(ordered.map(async (entry) => ({ ...entry, response: await entry.run() })));
}

function tally(labels) {
  const out = {};
  for (const label of labels) out[label] = (out[label] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------------------
// 1. Boot: real auth-gated temp-file runtime + loopback IdP owner session.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: real auth-gated createApp on a temp SQLite file with a loopback IdP owner session', async () => {
  await withAuthRuntime(async ({ runtime, request, cookie, temp, control, db, workspaceId }) => {
    assert.equal(existsSync(temp.dbPath), true, 'the SQLite database is a real temp file');
    const migrations = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
    assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections', 'all migrations through the head are applied');
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('prompt_runs', 'prompt_revisions', 'shall_offline_outbox', 'shall_resource_shares', 'emergency_stops', 'goals')
      ORDER BY name`).all().map((row) => row.name);
    assert.deepEqual(tables, ['emergency_stops', 'goals', 'prompt_revisions', 'prompt_runs', 'shall_offline_outbox', 'shall_resource_shares']);

    // Signed-out requests on every raced surface are rejected by the real gate.
    for (const [method, path, body] of [
      ['GET', '/api/v1/workspaces'],
      ['POST', '/api/v1/projects', { name: 'x', workspaceId: 'w_x' }],
      ['POST', '/api/v1/prompts', { projectId: 'p_x', promptText: 'x' }],
      ['GET', '/api/v1/goals'],
      ['POST', '/api/v1/shares', { accountId: 'acc_x', resourceType: 'workspace', resourceId: 'w_x', actions: ['read'] }],
      ['POST', '/api/v1/outbox', { commandId: 'c', kind: 'prompt.create', scopeType: 'project', scopeId: 'p_x', payload: { promptText: 'x' } }],
      ['POST', '/api/v1/emergency/stops', { control: 'pause_workspace', scopeId: 'w_x' }],
    ]) {
      const res = await request(null, method, path, body);
      assert.equal(res.status, 401, `${method} ${path} must require a live session`);
      assert.equal(res.body.code, 'auth/not-signed-in');
    }

    const me = await request(cookie, 'GET', '/api/v1/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.signedIn, true);
    assert.equal(me.body.isInstanceOwner, true);
    assert.equal(me.body.principal.status, 'active');
    const account = db.prepare('SELECT user_id FROM shall_accounts WHERE id = ?').get(me.body.principal.accountId);
    assert.equal(account.user_id, runtime.bootstrap.owner.id, 'the IdP-linked session resolves to the bootstrap owner');

    const project = await createProject(request, cookie, workspaceId, 'Concurrency boot');
    const prompt = await createPrompt(request, cookie, project.id, { promptText: 'boot prompt' });
    assert.equal(prompt.status, 'queued');
    const row = db.prepare('SELECT id, project_id, version FROM prompt_runs WHERE id = ?').get(prompt.id);
    assert.equal(row.project_id, project.id);
    assert.equal(row.version, 1);

    // The scheduler is real; only the worker body is a deterministic gate.
    assert.equal(typeof runtime.scheduler.tick, 'function');
    assert.equal(typeof runtime.scheduler.cancel, 'function');
    assert.equal(runtime.scheduler.started, false, 'autoStartScheduler:false keeps the test deterministic');
    assert.equal(control.started.length, 0);
    assert.ok(runtime.scheduler.active instanceof Map, 'the real scheduler exposes its active entry map');
  });
});

// ---------------------------------------------------------------------------
// 2. Double-click send-now with the same commandId → one claim, one effect.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: double-click send-now with the same commandId dedupes to one claim and one worker effect', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-send-now-command-dedupe');
    for (let i = 0; i < ITERATIONS; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Send-now dedupe ${i}`);
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `send-now dedupe ${i}` });
      runtime.scheduler.started = true;
      const commandId = `w159-sn-dedupe-${i}`;
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: `click-${k}`,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, { projectId: project.id, commandId }),
      }));
      const results = await raceEntries(batch, rng);
      for (const result of results) {
        assert.equal(result.response.status, 200,
          `double-click must replay 200, got ${result.response.status} ${result.response.text.slice(0, 200)}`);
        assert.equal(result.response.body.promptId, prompt.id);
        assert.equal(result.response.body.action, 'claimed');
        assert.equal(result.response.body.status, 'running');
      }
      const originals = results.filter((r) => r.response.body.idempotent !== true);
      assert.equal(originals.length, 1, 'exactly one original claim result; the rest are idempotent replays');
      assert.equal(control.started.filter((id) => id === prompt.id).length, 1, 'the worker was launched exactly once');
      assert.equal(runtime.scheduler.active.size, 1, 'exactly one active scheduler entry');
      assert.deepEqual(originals[0].response.body.counts, dbQueueCounts(db, project.id));
      const row = db.prepare('SELECT status, lease_owner, version FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'running');
      assert.equal(row.lease_owner, runtime.scheduler.ownerId);
      assert.equal(row.version, 1);

      // Same commandId with any different payload is rejected and adds no effect.
      const conflict = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
        projectId: project.id, commandId, onBusy: 'next',
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.code, 'queue/command-conflict');
      assert.equal(control.started.filter((id) => id === prompt.id).length, 1);

      pauseScheduler(runtime);
      control.release(prompt.id);
      await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'completed',
        { label: 'send-now dedupe prompt completion' });
      await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after dedupe' });
      const done = db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(done.status, 'completed');
      assert.equal(done.lease_owner, null, 'no lease owner stays after finalize');
      await assertQueueListConsistent(request, cookie, db, project.id);
      assertNoTransientGroom(db);
    }
    assert.equal(control.started.length, ITERATIONS, 'exactly one worker start per prompt across all iterations');
    assert.equal(new Set(control.started).size, control.started.length, 'no prompt was ever started twice');
    t.diagnostic(`send-now same commandId: ${ITERATIONS} iterations x 4 concurrent clicks → 200 replays, 1 claim/effect each`);
  });
});

// ---------------------------------------------------------------------------
// 3a. Parallel send-now on one idle lane → one winner, precise conflicts.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: parallel send-now on an idle lane has one claim winner and precise lane-busy conflicts', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-parallel-send-now-idle');
    for (let i = 0; i < ITERATIONS; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Parallel send-now ${i}`);
      const prompts = [];
      for (let k = 0; k < 4; k += 1) {
        prompts.push(await createPrompt(request, cookie, project.id, { promptText: `parallel send-now ${i}-${k}` }));
      }
      runtime.scheduler.started = true;
      const before = control.started.length;
      const batch = prompts.map((prompt, k) => ({
        label: prompt.id,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, commandId: `w159-parallel-sn-${i}-${k}`,
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((r) => r.response.status === 200);
      const losers = results.filter((r) => r.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one send-now may claim the lane, got statuses ${results.map((r) => r.response.status)}`);
      assert.equal(losers.length, 3);
      const winner = winners[0];
      const winnerId = winner.response.body.promptId;
      assert.equal(winner.response.body.action, 'claimed');
      assert.equal(winner.response.body.status, 'running');
      for (const loser of losers) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'queue/lane-busy');
        const projectBusy = loser.response.body.reasons.find((reason) => reason.code === 'project_lane_busy');
        assert.ok(projectBusy, 'project_lane_busy reason is present');
        assert.deepEqual(projectBusy.runningPromptIds, [winnerId], 'the conflict names the actual running prompt');
        assert.equal(loser.response.body.lane.globalActive, 1);
        assert.equal(loser.response.body.lane.projectRunningIds.length, 1);
        assert.deepEqual(loser.response.body.options, ['next', 'parallel', 'replace']);
      }
      assert.deepEqual(control.started.slice(before), [winnerId], 'only the winner launched the worker');
      assert.equal(runtime.scheduler.active.size, 1);
      const running = db.prepare("SELECT id, lease_owner FROM prompt_runs WHERE project_id = ? AND status = 'running'").all(project.id);
      assert.equal(running.length, 1);
      assert.equal(running[0].id, winnerId);
      assert.equal(running[0].lease_owner, runtime.scheduler.ownerId);
      // Every loser prompt is still queued (not mutated by a rejected send-now).
      const untouched = prompts.filter((prompt) => prompt.id !== winnerId);
      for (const prompt of untouched) {
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'queued');
      }
      assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
      await assertQueueListConsistent(request, cookie, db, project.id);
      assertNoTransientGroom(db);

      pauseScheduler(runtime);
      control.release(winnerId);
      await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(winnerId).status === 'completed',
        { label: 'parallel send-now winner completion' });
      await drainScheduler(runtime, untouched.map((prompt) => prompt.id));
      for (const prompt of untouched) {
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'cancelled');
      }
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    assert.equal(control.started.length, ITERATIONS);
    assert.equal(new Set(control.started).size, control.started.length, 'one worker start per winning prompt');
    t.diagnostic(`parallel send-now: ${ITERATIONS} iterations x 4 concurrent requests → 1 x 200 + 3 x 409 queue/lane-busy`);
  });
});

// ---------------------------------------------------------------------------
// 3b. Busy lane: block reasons + concurrent parallel forks (one winner).
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: busy-lane block conflicts + concurrent parallel forks produce exactly one independent fork', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-parallel-fork-race');
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Parallel fork ${i}`);
      const [a, b, c] = [
        await createPrompt(request, cookie, project.id, { promptText: `fork-A-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `fork-B-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `fork-C-${i}` }),
      ];
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const first = await request(cookie, 'POST', `/api/v1/prompts/${a.id}/send-now`, { projectId: project.id });
      assert.equal(first.status, 200, first.text.slice(0, 300));
      assert.equal(first.body.action, 'claimed');
      assert.deepEqual(control.started.slice(iterationStart), [a.id]);

      // Concurrent block-mode send-now requests on the busy lane: all conflict
      // with the same accurate reason and change nothing.
      const blockBatch = [
        { label: 'b1', target: b.id, commandId: `w159-block-${i}-b1` },
        { label: 'b2', target: c.id, commandId: `w159-block-${i}-b2` },
        { label: 'b3', target: b.id, commandId: `w159-block-${i}-b3` },
        { label: 'b4', target: c.id, commandId: `w159-block-${i}-b4` },
      ].map(({ label, target, commandId }) => ({
        label,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${target}/send-now`, { projectId: project.id, commandId }),
      }));
      const blocked = await raceEntries(blockBatch, rng);
      for (const result of blocked) {
        assert.equal(result.response.status, 409);
        assert.equal(result.response.body.code, 'queue/lane-busy');
        assert.deepEqual(result.response.body.lane.projectRunningIds, [a.id]);
        assert.equal(result.response.body.lane.projectRunningIds.length, 1);
        assert.ok(result.response.body.reasons.some((reason) => reason.code === 'project_lane_busy'));
        assert.deepEqual(result.response.body.options, ['next', 'parallel', 'replace']);
      }
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(b.id).status, 'queued');
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(c.id).status, 'queued');
      assert.deepEqual(control.started.slice(iterationStart), [a.id]);

      // Four concurrent parallel attempts on the same two source prompts: the
      // first is allowed to fork into the second global slot, the rest see the
      // now-full global lane and are refused before they can create a row.
      const forkBatch = [
        { label: 'b-front', target: b.id, commandId: `w159-fork-${i}-b1` },
        { label: 'c-front', target: c.id, commandId: `w159-fork-${i}-c1` },
        { label: 'b-back', target: b.id, commandId: `w159-fork-${i}-b2` },
        { label: 'c-back', target: c.id, commandId: `w159-fork-${i}-c2` },
      ].map(({ label, target, commandId }) => ({
        label,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${target}/send-now`, {
          projectId: project.id, onBusy: 'parallel', commandId,
        }),
      }));
      const forked = await raceEntries(forkBatch, rng);
      const forkWinners = forked.filter((r) => r.response.status === 200);
      const forkLosers = forked.filter((r) => r.response.status !== 200);
      assert.equal(forkWinners.length, 1, `exactly one parallel fork may claim: ${forked.map((r) => r.response.status)}`);
      const forkWinner = forkWinners[0];
      assert.equal(forkWinner.response.body.action, 'parallel_fork');
      assert.equal(forkWinner.response.body.sent, true);
      assert.equal(forkWinner.response.body.originalPromptStatus, 'queued');
      const forkId = forkWinner.response.body.forkPromptId;
      assert.ok(forkId);
      assert.equal(forkWinner.response.body.fork.id, forkId);
      assert.equal(forkWinner.response.body.fork.parentPromptId, null);
      assert.equal(forkWinner.response.body.fork.independentContext, true);
      for (const loser of forkLosers) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'queue/lane-busy');
        assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'global_lane_busy'));
        assert.deepEqual(loser.response.body.options, ['next', 'replace']);
      }
      const forkRows = db.prepare("SELECT id, status, parent_prompt_id, dependencies_json, lease_owner, context_json FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.forkOf') IS NOT NULL").all(project.id);
      assert.equal(forkRows.length, 1, 'exactly one fork row exists');
      assert.equal(forkRows[0].id, forkId);
      assert.equal(forkRows[0].status, 'running');
      assert.equal(forkRows[0].parent_prompt_id, null);
      assert.equal(forkRows[0].dependencies_json, '[]');
      assert.equal(forkRows[0].lease_owner, runtime.scheduler.ownerId);
      const sourceRow = db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(forkWinner.response.body.originalPromptId);
      const forkContext = JSON.parse(forkRows[0].context_json);
      const sourceContext = JSON.parse(sourceRow.context_json);
      assert.notEqual(forkContext.executionId, sourceContext.executionId, 'the fork has its own execution context');
      assert.equal(forkWinner.response.body.originalPromptId === b.id || forkWinner.response.body.originalPromptId === c.id, true);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(b.id).status, 'queued');
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(c.id).status, 'queued');
      assert.deepEqual(control.started.slice(iterationStart).sort(), [a.id, forkId].sort());
      assert.equal(runtime.scheduler.active.size, 2);
      assert.deepEqual(forkWinner.response.body.counts, dbQueueCounts(db, project.id));
      await assertQueueListConsistent(request, cookie, db, project.id);

      await drainScheduler(runtime, [a.id, b.id, c.id, forkId]);
      assert.equal(runtime.scheduler.active.size, 0);
      assert.deepEqual(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.forkOf') IS NOT NULL").get(project.id).c, 1);
    }
    t.diagnostic(`parallel fork race: ${SMALL} iterations x 4 concurrent onBusy:parallel → one 200 fork, others 409 queue/lane-busy`);
  });
});

// ---------------------------------------------------------------------------
// 3c. Busy-lane run-next: two accepted markers drain sequentially.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: two concurrent run-next markers claim sequentially and the project never has two running prompts', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Run-next ${i}`);
      const [a, b, c] = [
        await createPrompt(request, cookie, project.id, { promptText: `next-A-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `next-B-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `next-C-${i}` }),
      ];
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const first = await request(cookie, 'POST', `/api/v1/prompts/${a.id}/send-now`, { projectId: project.id });
      assert.equal(first.status, 200);
      assert.equal(first.body.action, 'claimed');

      // Two different prompts both arm "next" while the lane is held by A;
      // 4 concurrent requests (2 markers with distinct commandIds per prompt).
      const nextBatch = [b, c].flatMap((prompt, k) => [0, 1].map((j) => ({
        label: `${prompt.id}-${j}`,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, onBusy: 'next', commandId: `w159-next-${i}-${k}-${j}`,
        }),
      })));
      const nexts = await Promise.all(nextBatch.map((entry) => entry.run()));
      assert.equal(nexts.length, 4);
      for (const res of nexts) {
        assert.equal(res.status, 202, res.text.slice(0, 200));
        assert.equal(res.body.action, 'run_next_pending');
        assert.equal(res.body.accepted, true);
        assert.equal(res.body.status, 'queued');
        assert.deepEqual(res.body.waitingFor, [a.id]);
      }
      const markers = db.prepare("SELECT id FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.sendNowNext') IS NOT NULL ORDER BY id").all(project.id).map((r) => r.id).sort();
      assert.deepEqual(markers, [b.id, c.id].sort());
      assert.deepEqual(control.started.slice(iterationStart), [a.id]);

      // Releasing A lets the two watchers race for the single per-project slot.
      control.release(a.id);
      const firstRunning = await waitFor(() => {
        const running = db.prepare("SELECT id FROM prompt_runs WHERE project_id = ? AND status = 'running'").all(project.id);
        return running.length === 1 && running[0].id !== a.id ? running[0] : null;
      }, { label: 'one run-next watcher claims after A completes' });
      const otherId = firstRunning.id === b.id ? c.id : b.id;
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(otherId).status, 'queued');
      assert.equal(runtime.scheduler.active.size, 1, 'only one active entry after the third claim');
      assert.deepEqual(control.started.slice(iterationStart), [a.id, firstRunning.id], 'exactly one of the two next markers launched the worker');
      assert.equal(db.prepare("SELECT json_extract(metadata_json, '$.sendNowNext') v FROM prompt_runs WHERE id = ?").get(firstRunning.id).v, null,
        'the claim clears its own next marker');

      control.release(firstRunning.id);
      await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(otherId).status === 'running',
        { label: 'the second run-next marker claims after the lane frees again' });
      assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'running'").get(project.id).c, 1);
      assert.equal(runtime.scheduler.active.size, 1);
      assert.deepEqual(control.started.slice(iterationStart), [a.id, firstRunning.id, otherId], 'the other marker is claimed second, never twice');

      control.release(otherId);
      await waitFor(() => {
        const rows = db.prepare("SELECT id, status, lease_owner FROM prompt_runs WHERE project_id = ?").all(project.id);
        return rows.length === 3 && rows.every((row) => row.status === 'completed' && row.lease_owner === null);
      }, { label: 'all three run-next prompts complete with no lease owner' });
      await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after run-next' });
      assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.sendNowNext') IS NOT NULL").get(project.id).c, 0);
      assert.equal(new Set(control.started).size, control.started.length, 'every prompt was started exactly once');
      await assertQueueListConsistent(request, cookie, db, project.id);
      pauseScheduler(runtime);
    }
    t.diagnostic(`run-next race: ${SMALL} iterations, 4 concurrent next requests (2 prompts x 2) → sequential claims, max 1 running per project`);
  });
});

// ---------------------------------------------------------------------------
// 3d. Busy-lane replace race: one replaces+claims, the other gets lane-busy.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: two concurrent replace requests cancel once and exactly one replaces+claims', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-replace-race');
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Replace race ${i}`);
      const [a, b, c] = [
        await createPrompt(request, cookie, project.id, { promptText: `replace-A-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `replace-B-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `replace-C-${i}` }),
      ];
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const first = await request(cookie, 'POST', `/api/v1/prompts/${a.id}/send-now`, { projectId: project.id });
      assert.equal(first.status, 200);
      assert.equal(first.body.action, 'claimed');
      assert.deepEqual(control.started.slice(iterationStart), [a.id]);

      const batch = [b, c].map((prompt) => ({
        label: prompt.id,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, onBusy: 'replace', commandId: `w159-replace-${i}-${prompt.id}`,
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((r) => r.response.status === 200);
      const losers = results.filter((r) => r.response.status !== 200);
      assert.equal(winners.length, 1, `one replace request must win: ${results.map((r) => r.response.status + ':' + (r.response.body.code ?? ''))}`);
      assert.equal(losers.length, 1);
      const winner = winners[0];
      const loser = losers[0];
      const winnerId = winner.response.body.promptId;
      const loserId = loser.response.body.promptId ?? (winnerId === b.id ? c.id : b.id);
      assert.equal(winner.response.body.action, 'replaced_and_claimed');
      assert.equal(winner.response.body.replacedPromptId, a.id);
      assert.equal(winner.response.body.sent, true);
      assert.equal(loser.response.status, 409);
      assert.equal(loser.response.body.code, 'queue/lane-busy');
      assert.equal(loser.response.body.replacedPromptId, a.id);
      assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'cancel_acknowledged'),
        'the conflict reports that the old run was already cancelled');
      assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'project_lane_busy'));

      const old = db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(a.id);
      assert.equal(old.status, 'cancelled');
      assert.equal(old.cancel_requested, 1);
      // Both concurrent replace requests call scheduler.cancel(A) before awaiting
      // its acknowledgement; the last writer can be a contender that then loses
      // the claim race. The winner-attributed audit text must name the actual
      // winner, never the losing contender.
      assert.equal(
        old.cancel_reason, `replaced by send-now of ${winnerId}`,
        `cancel reason must name the winning replacer, not ${loserId}: got ${old.cancel_reason}`,
      );
      const winRow = db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(winnerId);
      assert.equal(winRow.status, 'running');
      assert.equal(winRow.lease_owner, runtime.scheduler.ownerId);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(loserId).status, 'queued');
      assert.deepEqual(control.started.slice(iterationStart), [a.id, winnerId]);
      assert.equal(runtime.scheduler.active.size, 1);
      assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
      await assertQueueListConsistent(request, cookie, db, project.id);
      assertNoTransientGroom(db);

      await drainScheduler(runtime, [winnerId, loserId]);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(a.id).status, 'cancelled');
      assert.equal(runtime.scheduler.active.size, 0);
    }
    t.diagnostic(`replace race: ${SMALL} iterations x 2 concurrent onBusy:replace → 1 x 200 + 1 x 409 lane-busy(cancel_acknowledged); cancel_reason named the winning replacer in ${SMALL}/${SMALL} iterations`);
  });
});

// ---------------------------------------------------------------------------
// 4. Concurrent edits with the same expectedRevision → one revision owner.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: concurrent queue edits with one expectedRevision produce exactly one revision owner', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-edit-same-revision');
    const project = await createProject(request, cookie, workspaceId, 'Edit races');
    let revisionTotal = 0;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const baseText = `edit-base-${i}`;
      const prompt = await createPrompt(request, cookie, project.id, { promptText: baseText });
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        text: `edit-winner-${i}-${k}`,
        run: () => request(cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
          projectId: project.id, expectedRevision: 1, promptText: `edit-winner-${i}-${k}`,
          commandId: `w159-edit-${i}-${k}`,
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((r) => r.response.status === 200);
      const conflicts = results.filter((r) => r.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one edit may win the revision: ${results.map((r) => r.response.status)}`);
      assert.equal(conflicts.length, 3);
      const winner = winners[0];
      assert.equal(winner.response.body.changed, true);
      assert.equal(winner.response.body.version, 2);
      for (const conflict of conflicts) {
        assert.equal(conflict.response.status, 409);
        assert.equal(conflict.response.body.code, 'queue/revision-conflict');
        assert.equal(conflict.response.body.currentRevision, 2);
        assert.equal(conflict.response.body.expectedRevision, 1);
      }
      const row = db.prepare('SELECT prompt_text, version, status FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.prompt_text, winner.text, 'the winning text is the only text that survives');
      assert.equal(row.version, 2);
      assert.equal(row.status, 'queued');
      const revisions = db.prepare('SELECT version, prompt_text FROM prompt_revisions WHERE prompt_id = ? ORDER BY version').all(prompt.id);
      assert.equal(revisions.length, 1, 'one losing snapshot (the original) and no second writer');
      assert.equal(revisions[0].version, 1);
      assert.equal(revisions[0].prompt_text, baseText);
      revisionTotal += revisions.length;
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    assert.equal(revisionTotal, ITERATIONS);
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM (SELECT prompt_id, version FROM prompt_revisions GROUP BY prompt_id, version HAVING COUNT(*) > 1)`).get().c, 0,
      'prompt_revisions never gets two rows for the same (prompt, version)');

    // Same commandId + same payload: all 200; exactly one original edit.
    for (let i = 0; i < SMALL; i += 1) {
      const baseText = `edit-dedupe-base-${i}`;
      const prompt = await createPrompt(request, cookie, project.id, { promptText: baseText });
      const commandId = `w159-edit-dedupe-${i}`;
      const text = `edit-dedupe-text-${i}`;
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
          projectId: project.id, expectedRevision: 1, promptText: text, commandId,
        }),
      }));
      const results = await raceEntries(batch, rng);
      for (const result of results) assert.equal(result.response.status, 200, result.response.text.slice(0, 200));
      assert.equal(results.filter((r) => r.response.body.idempotent !== true).length, 1, 'one original edit result');
      assert.equal(db.prepare('SELECT version, prompt_text FROM prompt_runs WHERE id = ?').get(prompt.id).version, 2);
      assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(prompt.id).prompt_text, text);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c, 1);
    }

    // Same commandId + different payload: one edit wins, the rest command-conflict.
    for (let i = 0; i < SMALL; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `edit-conflict-base-${i}` });
      const commandId = `w159-edit-conflict-${i}`;
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        text: `edit-conflict-text-${i}-${k}`,
        run: () => request(cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
          projectId: project.id, expectedRevision: 1, promptText: `edit-conflict-text-${i}-${k}`, commandId,
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((r) => r.response.status === 200);
      assert.equal(winners.length, 1, 'one commandId can only ever own one payload');
      for (const loser of results.filter((r) => r.response.status !== 200)) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'queue/command-conflict');
      }
      const row = db.prepare('SELECT version, prompt_text FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.version, 2);
      assert.equal(row.prompt_text, winners[0].text, 'only the commandId owner payload is stored');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c, 1);
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
    t.diagnostic(`edit races: ${ITERATIONS} x 4 concurrent edits on expectedRevision 1 → 1 winner + 3 x 409; same/diff commandId replay covered with ${SMALL}`);
  });
});

// ---------------------------------------------------------------------------
// 5a. Delete vs edit — exactly one winner, no overwrite of the losing action.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: queue delete races edit — exactly one winner and no partial overwrite', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-delete-vs-edit');
    const project = await createProject(request, cookie, workspaceId, 'Delete vs edit');
    const outcomes = { deleteWon: 0, editWon: 0 };
    for (let i = 0; i < ITERATIONS; i += 1) {
      const baseText = `delete-edit-base-${i}`;
      const prompt = await createPrompt(request, cookie, project.id, { promptText: baseText });
      const editTexts = [`delete-edit-new-a-${i}`, `delete-edit-new-b-${i}`];
      const batch = [
        {
          label: 'delete-a', kind: 'delete',
          run: () => request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, commandId: `w159-delete-edit-del-a-${i}`,
          }),
        },
        {
          label: 'delete-b', kind: 'delete',
          run: () => request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, commandId: `w159-delete-edit-del-b-${i}`,
          }),
        },
        {
          label: 'edit-a', kind: 'edit', text: editTexts[0],
          run: () => request(cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, promptText: editTexts[0], commandId: `w159-delete-edit-edit-a-${i}`,
          }),
        },
        {
          label: 'edit-b', kind: 'edit', text: editTexts[1],
          run: () => request(cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, promptText: editTexts[1], commandId: `w159-delete-edit-edit-b-${i}`,
          }),
        },
      ];
      const results = await raceEntries(batch, rng);
      const winners = results.filter((result) => result.response.status === 200);
      const losers = results.filter((result) => result.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one of the four delete/edit requests may win: ${results.map((r) => r.response.status)}`);
      const winner = winners[0];
      const row = db.prepare('SELECT status, version, prompt_text, metadata_json, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(prompt.id);
      const tombstone = JSON.parse(row.metadata_json || '{}').tombstone ?? null;
      if (winner.kind === 'delete') {
        for (const loser of losers) {
          assert.equal(loser.response.status, 409);
          assert.equal(loser.response.body.code, 'queue/deleted');
        }
        assert.equal(row.status, 'cancelled');
        assert.ok(tombstone, 'the winning delete tombstoned the prompt');
        assert.equal(row.version, 2);
        assert.equal(row.prompt_text, baseText, 'a losing edit never leaked its text');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c, 0);
        assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
        outcomes.deleteWon += 1;
      } else {
        for (const loser of losers) {
          assert.equal(loser.response.status, 409);
          assert.equal(loser.response.body.code, 'queue/revision-conflict');
          assert.equal(loser.response.body.currentRevision, 2);
        }
        assert.equal(winner.response.body.changed, true);
        assert.equal(winner.response.body.version, 2);
        assert.equal(row.status, 'queued');
        assert.equal(tombstone, null);
        assert.equal(row.version, 2);
        assert.equal(row.prompt_text, winner.text, 'the winning edit is the only stored text');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c, 1);
        assert.equal(db.prepare('SELECT prompt_text FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).prompt_text, baseText);
        assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
        outcomes.editWon += 1;
      }
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    assert.equal(outcomes.deleteWon + outcomes.editWon, ITERATIONS);
    t.diagnostic(`delete vs edit: ${ITERATIONS} iterations x 4 concurrent (2 delete + 2 edit) → delete won ${outcomes.deleteWon}, edit won ${outcomes.editWon}`);
  });
});

// ---------------------------------------------------------------------------
// 5b. Delete vs send-now — exactly one winner, no claim after tombstone.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: queue delete races send-now — either a real claim or a tombstone, never both', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-delete-vs-sendnow');
    const project = await createProject(request, cookie, workspaceId, 'Delete vs send-now');
    const outcomes = { deleteWon: 0, sendWon: 0 };
    for (let i = 0; i < ITERATIONS; i += 1) {
      const baseText = `delete-send-base-${i}`;
      const prompt = await createPrompt(request, cookie, project.id, { promptText: baseText });
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const batch = [
        {
          label: 'delete-a', kind: 'delete',
          run: () => request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, commandId: `w159-delete-send-del-a-${i}`,
          }),
        },
        {
          label: 'delete-b', kind: 'delete',
          run: () => request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, commandId: `w159-delete-send-del-b-${i}`,
          }),
        },
        {
          label: 'send-a', kind: 'send',
          run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
            projectId: project.id, commandId: `w159-delete-send-send-a-${i}`,
          }),
        },
        {
          label: 'send-b', kind: 'send',
          run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
            projectId: project.id, commandId: `w159-delete-send-send-b-${i}`,
          }),
        },
      ];
      const results = await raceEntries(batch, rng);
      const winners = results.filter((result) => result.response.status === 200);
      const losers = results.filter((result) => result.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one of the four delete/send-now requests may win: ${results.map((r) => r.response.status)}`);
      const winner = winners[0];
      const row = db.prepare('SELECT status, version, prompt_text, metadata_json, lease_owner FROM prompt_runs WHERE id = ?').get(prompt.id);
      const tombstone = JSON.parse(row.metadata_json || '{}').tombstone ?? null;
      if (winner.kind === 'send') {
        for (const loser of losers) {
          assert.equal(loser.response.status, 409);
          assert.equal(loser.response.body.code, 'queue/claimed');
        }
        assert.equal(winner.response.body.action, 'claimed');
        assert.equal(winner.response.body.status, 'running');
        assert.equal(row.status, 'running');
        assert.equal(row.version, 1);
        assert.equal(row.lease_owner, runtime.scheduler.ownerId);
        assert.equal(tombstone, null, 'a rejected delete never writes a tombstone');
        assert.deepEqual(control.started.slice(iterationStart), [prompt.id], 'one claimed worker for the send-now winner');
        assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
        await assertQueueListConsistent(request, cookie, db, project.id);
        pauseScheduler(runtime);
        control.release(prompt.id);
        await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'completed',
          { label: 'delete vs send-now winner completion' });
        await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after delete-vs-send-now' });
        const done = db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(done.status, 'completed');
        assert.equal(done.lease_owner, null);
        outcomes.sendWon += 1;
      } else {
        for (const loser of losers) {
          assert.equal(loser.response.status, 409);
          assert.equal(loser.response.body.code, 'queue/deleted');
        }
        assert.equal(row.status, 'cancelled');
        assert.equal(row.version, 2);
        assert.equal(row.prompt_text, baseText);
        assert.ok(tombstone, 'the winning delete tombstoned the prompt');
        assert.equal(control.started.slice(iterationStart).length, 0, 'send-now must not launch a worker after losing to delete');
        assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
        pauseScheduler(runtime);
        await assertQueueListConsistent(request, cookie, db, project.id);
        outcomes.deleteWon += 1;
      }
      assertNoTransientGroom(db);
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
    assert.equal(outcomes.deleteWon + outcomes.sendWon, ITERATIONS);
    assert.equal(control.started.length, outcomes.sendWon, 'one worker start per send-now winner and none for delete wins');
    assert.equal(new Set(control.started).size, control.started.length);
    t.diagnostic(`delete vs send-now: ${ITERATIONS} iterations x 4 concurrent (2 delete + 2 send-now) → delete won ${outcomes.deleteWon}, send-now won ${outcomes.sendWon}`);
  });
});

// ---------------------------------------------------------------------------
// 6. Delete + Undo races, concurrent restores, and the 410 expiry window.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: delete + Undo restore races — both succeed in order or one 409/410, never a double restore', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-delete-restore');
    const project = await createProject(request, cookie, workspaceId, 'Delete and Undo races');
    const outcomes = { restoreAfterDelete: 0, restoreBeforeDelete: 0 };

    for (let i = 0; i < ITERATIONS; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `undo-race-base-${i}` });
      const batch = [
        {
          label: 'delete',
          run: () => request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
            projectId: project.id, expectedRevision: 1, commandId: `w159-undo-race-del-${i}`,
          }),
        },
        {
          label: 'restore',
          run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/queue/restore`, {
            projectId: project.id, commandId: `w159-undo-race-restore-${i}`,
          }),
        },
      ];
      const results = await raceEntries(batch, rng);
      const del = results.find((result) => result.label === 'delete').response;
      const restore = results.find((result) => result.label === 'restore').response;
      assert.equal(del.status, 200, `the delete itself always wins its own revision: ${del.text.slice(0, 200)}`);
      assert.equal(del.body.version, 2);
      assert.equal(restore.status === 200 || restore.status === 409, true, `restore must be 200 or 409, got ${restore.status}`);
      if (restore.status === 409) assert.equal(restore.body.code, 'queue/not-tombstoned');
      const row = db.prepare('SELECT status, version, metadata_json, cancel_requested, cancel_reason, prompt_text, steps_json FROM prompt_runs WHERE id = ?').get(prompt.id);
      const tombstone = JSON.parse(row.metadata_json || '{}').tombstone ?? null;
      if (restore.status === 200) {
        assert.equal(restore.body.restored, true);
        assert.equal(restore.body.status, 'queued');
        assert.equal(restore.body.version, 3);
        assert.equal(row.status, 'queued');
        assert.equal(row.version, 3);
        assert.equal(tombstone, null);
        assert.equal(row.cancel_requested, 0);
        assert.equal(row.cancel_reason, null);
        assert.equal(row.prompt_text, `undo-race-base-${i}`);
        assert.deepEqual(restore.body.counts, dbQueueCounts(db, project.id));
        const labels = JSON.parse(row.steps_json || '[]').map((step) => step.label);
        assert.equal(labels.filter((label) => label === 'Removed from queue').length, 1);
        assert.equal(labels.filter((label) => label === 'Queue delete undone').length, 1);
        outcomes.restoreAfterDelete += 1;
      } else {
        assert.equal(row.status, 'cancelled');
        assert.equal(row.version, 2);
        assert.ok(tombstone, 'the prompt is still tombstoned when Undo arrived first');
        assert.equal(row.cancel_requested, 1);
        assert.equal(row.cancel_reason, 'queue_deleted');
        assert.deepEqual(del.body.counts, dbQueueCounts(db, project.id));
        outcomes.restoreBeforeDelete += 1;
      }
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    assert.equal(outcomes.restoreAfterDelete + outcomes.restoreBeforeDelete, ITERATIONS);

    // After a successful delete, 4 concurrent restores with distinct commandIds:
    // exactly one may restore, the others see queue/not-tombstoned.
    for (let i = 0; i < SMALL; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `undo-many-base-${i}` });
      const del = await request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
        projectId: project.id, expectedRevision: 1, commandId: `w159-undo-many-del-${i}`,
      });
      assert.equal(del.status, 200);
      const undoToken = del.body.undoToken;
      assert.ok(undoToken);
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/queue/restore`, {
          projectId: project.id, undoToken, commandId: `w159-undo-many-restore-${i}-${k}`,
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((result) => result.response.status === 200);
      assert.equal(winners.length, 1, 'exactly one concurrent Undo may restore the tombstone');
      for (const loser of results.filter((result) => result.response.status !== 200)) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'queue/not-tombstoned');
      }
      const row = db.prepare('SELECT status, version, metadata_json, steps_json FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'queued');
      assert.equal(row.version, 3);
      assert.equal(JSON.parse(row.metadata_json || '{}').tombstone, undefined);
      const labels = JSON.parse(row.steps_json || '[]').map((step) => step.label);
      assert.equal(labels.filter((label) => label === 'Queue delete undone').length, 1, 'exactly one restore step');
    }

    // Same commandId on concurrent Undo: all 200; one original and three idempotent replays.
    for (let i = 0; i < SMALL; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `undo-dedupe-base-${i}` });
      const del = await request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
        projectId: project.id, expectedRevision: 1, commandId: `w159-undo-dedupe-del-${i}`,
      });
      assert.equal(del.status, 200);
      const commandId = `w159-undo-dedupe-restore-${i}`;
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/queue/restore`, {
          projectId: project.id, undoToken: del.body.undoToken, commandId,
        }),
      }));
      const results = await raceEntries(batch, rng);
      for (const result of results) assert.equal(result.response.status, 200, result.response.text.slice(0, 200));
      assert.equal(results.filter((result) => result.response.body.idempotent !== true).length, 1);
      const row = db.prepare('SELECT status, version, steps_json FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'queued');
      assert.equal(row.version, 3, 'idempotent replays do not bump the revision again');
      const labels = JSON.parse(row.steps_json || '[]').map((step) => step.label);
      assert.equal(labels.filter((label) => label === 'Queue delete undone').length, 1);
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
    t.diagnostic(`delete+restore race: ${ITERATIONS} iterations → restore-after-delete ${outcomes.restoreAfterDelete}, restore-before-delete ${outcomes.restoreBeforeDelete}`);
  });

  // Expired Undo window: every concurrent restore is 410 and the tombstone is untouched.
  await withAuthRuntime(async ({ request, cookie, db, workspaceId }) => {
    const project = await createProject(request, cookie, workspaceId, 'Undo expiry');
    for (let i = 0; i < SMALL; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `undo-expired-${i}` });
      const del = await request(cookie, 'DELETE', `/api/v1/prompts/${prompt.id}/queue`, {
        projectId: project.id, expectedRevision: 1, commandId: `w159-undo-expired-del-${i}`,
      });
      assert.equal(del.status, 200);
      assert.equal(del.body.undoWindowMs, 40);
      await sleep(120);
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/queue/restore`, {
          projectId: project.id, undoToken: del.body.undoToken, commandId: `w159-undo-expired-restore-${i}-${k}`,
        }),
      }));
      const results = await Promise.all(batch.map((entry) => entry.run()));
      for (const res of results) {
        assert.equal(res.status, 410, res.text.slice(0, 200));
        assert.equal(res.body.code, 'queue/undo-expired');
      }
      const row = db.prepare('SELECT status, version, metadata_json, steps_json FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'cancelled');
      assert.equal(row.version, 2, 'a 410 Undo never mutates the tombstone');
      assert.ok(JSON.parse(row.metadata_json || '{}').tombstone);
      const labels = JSON.parse(row.steps_json || '[]').map((step) => step.label);
      assert.equal(labels.filter((label) => label === 'Queue delete undone').length, 0);
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
  }, { appOptions: { queueUndoWindowMs: 40 } });
});

// ---------------------------------------------------------------------------
// 7. Duplicate prompt create with the same commandId (same/different text).
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: duplicate prompt create with one commandId yields one row for same and different text', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-prompt-create-dedupe');
    const project = await createProject(request, cookie, workspaceId, 'Prompt create races');
    const issued = new Set();

    // 6 concurrent identical creates: exactly one 201, five idempotent 200.
    for (let i = 0; i < ITERATIONS; i += 1) {
      const commandId = `w159-create-same-${i}`;
      const text = `create same ${i}`;
      issued.add(commandId);
      const batch = Array.from({ length: 6 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId }),
      }));
      const results = await raceEntries(batch, rng);
      const created = results.filter((result) => result.response.status === 201);
      const replays = results.filter((result) => result.response.status === 200);
      assert.equal(created.length, 1, `exactly one create wins the commandId, statuses ${results.map((r) => r.response.status)}`);
      assert.equal(replays.length, 5);
      const id = created[0].response.body.id;
      for (const replay of replays) {
        assert.equal(replay.response.body.idempotent, true);
        assert.equal(replay.response.body.id, id, 'every replay returns the one existing row');
      }
      assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").get(project.id, commandId).c, 1);
      assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(id).prompt_text, text);
    }

    // 6 concurrent creates with the same commandId but two different texts:
    // the winner's text is stored; same-text peers replay, the other text 409s.
    for (let i = 0; i < ITERATIONS; i += 1) {
      const commandId = `w159-create-mixed-${i}`;
      issued.add(commandId);
      const texts = ['A', 'B', 'A', 'B', 'A', 'B'].map((side) => `create mixed ${i} ${side}`);
      const batch = texts.map((text, k) => ({
        label: k,
        text,
        run: () => request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId }),
      }));
      const results = await raceEntries(batch, rng);
      const created = results.filter((result) => result.response.status === 201);
      assert.equal(created.length, 1, 'one winner only');
      const winnerText = created[0].text;
      for (const result of results) {
        if (result.response.status === 201) continue;
        if (result.text === winnerText) {
          assert.equal(result.response.status, 200);
          assert.equal(result.response.body.idempotent, true);
          assert.equal(result.response.body.id, created[0].response.body.id);
        } else {
          assert.equal(result.response.status, 409, 'same commandId + different text must conflict');
          assert.match(String(result.response.body.error), /idempotency key/i);
          assert.equal(result.response.body.code, 'queue/command-conflict', 'the conflict carries a stable machine code');
        }
      }
      const rows = db.prepare("SELECT id, prompt_text FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").all(project.id, commandId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].prompt_text, winnerText, 'the stored text is the winner text, never overwritten');
    }

    // A sequential create followed by 4 concurrent duplicates must not create
    // extra conversations or rows.
    for (let i = 0; i < SMALL; i += 1) {
      const commandId = `w159-create-seq-${i}`;
      issued.add(commandId);
      const text = `create sequential ${i}`;
      const first = await request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId });
      assert.equal(first.status, 201);
      const conversationId = first.body.conversationId;
      const conversationsBefore = db.prepare('SELECT COUNT(*) c FROM conversations WHERE project_id = ?').get(project.id).c;
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId }),
      }));
      const replays = await Promise.all(batch.map((entry) => entry.run()));
      for (const replay of replays) {
        assert.equal(replay.status, 200);
        assert.equal(replay.body.idempotent, true);
        assert.equal(replay.body.id, first.body.id);
      }
      assert.equal(db.prepare('SELECT COUNT(*) c FROM conversations WHERE project_id = ?').get(project.id).c, conversationsBefore,
        'idempotent replays do not create extra conversations');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, \'$.commandId\') = ?').get(project.id, commandId).c, 1);
      assert.equal(conversationId.length > 0, true);
    }

    const rows = db.prepare("SELECT json_extract(metadata_json, '$.commandId') AS commandId FROM prompt_runs WHERE project_id = ?").all(project.id);
    assert.equal(rows.length, issued.size, 'one prompt row per issued commandId');
    assert.deepEqual(rows.map((row) => row.commandId).sort(), [...issued].sort());
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM (SELECT json_extract(metadata_json, '$.commandId') AS cid
      FROM prompt_runs WHERE project_id = ? GROUP BY cid HAVING COUNT(*) > 1)`).get(project.id).c, 0);
    await assertQueueListConsistent(request, cookie, db, project.id);
    t.diagnostic(`prompt create dedupe: ${issued.size} commandIds → ${rows.length} prompt rows (same text replay, different text 409)`);
  });
});

// ---------------------------------------------------------------------------
// 8. Goal pause vs dispatch: freeze blocks the claim, or the in-flight claim
//    completes and is cancelled by pause? (Pause never aborts an in-flight run.)
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: Goal pause vs send-now dispatch — either blocked by the freeze or one claimed round', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w159-goal-pause-vs-dispatch');
    const project = await createProject(request, cookie, workspaceId, 'Goal pause vs dispatch');
    const outcomes = { claimedBeforePause: 0, blockedByPause: 0 };
    for (let i = 0; i < ITERATIONS; i += 1) {
      const goal = await createActiveGoal(request, cookie, project.id, { title: `pause dispatch ${i}` });
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `goal dispatch ${i}`, goalId: goal.id });
      assert.equal(prompt.status, 'queued');
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const batch = [
        {
          label: 'pause-a', kind: 'pause',
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: `race pause ${i} a` }),
        },
        {
          label: 'pause-b', kind: 'pause',
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: `race pause ${i} b` }),
        },
        {
          label: 'send-a', kind: 'send',
          run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
            projectId: project.id, commandId: `w159-goal-pause-${i}-a`,
          }),
        },
        {
          label: 'send-b', kind: 'send',
          run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
            projectId: project.id, commandId: `w159-goal-pause-${i}-b`,
          }),
        },
      ];
      const results = await raceEntries(batch, rng);
      const pauses = results.filter((result) => result.kind === 'pause').map((result) => result.response);
      const sends = results.filter((result) => result.kind === 'send').map((result) => result.response);
      for (const pause of pauses) {
        assert.equal(pause.status, 200, `goal pause must succeed: ${pause.text.slice(0, 200)}`);
        assert.equal(pause.body.goal.state, 'paused');
      }
      const heldTotal = pauses.reduce((sum, pause) => sum + Number(pause.body.heldPromptCount ?? 0), 0);
      const sendWins = sends.filter((send) => send.status === 200);
      let goalView = (await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal;
      assert.equal(goalView.state, 'paused');
      assert.equal(goalView.revision.number, 1, 'pause does not bump the goal revision');

      if (sendWins.length > 0) {
        assert.equal(sendWins.length, 1, 'at most one concurrent send-now may claim the prompt');
        const send = sendWins[0];
        assert.equal(send.body.action, 'claimed');
        assert.equal(send.body.status, 'running');
        assert.equal(heldTotal, 0, 'a claimed/running prompt was never held (pause never aborts in-flight work)');
        for (const loser of sends.filter((res) => res.status !== 200)) {
          assert.equal(loser.status, 409, loser.text.slice(0, 200));
          assert.ok(['queue/claimed', 'queue/blocked'].includes(loser.body.code), `unexpected losing send code ${loser.body.code}`);
        }
        assert.deepEqual(control.started.slice(iterationStart), [prompt.id], 'one claim launched one worker');
        assert.equal(goalView.roundGuard.roundsUsed, 1, 'the claim consumed exactly one goal dispatch round');
        const row = db.prepare('SELECT status, lease_owner, version FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(row.status, 'running');
        assert.equal(row.lease_owner, runtime.scheduler.ownerId);
        assert.equal(row.version, 1);
        assert.deepEqual(send.body.counts, dbQueueCounts(db, project.id));
        await assertQueueListConsistent(request, cookie, db, project.id);
        pauseScheduler(runtime);
        control.release(prompt.id);
        await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'completed',
          { label: 'goal-claimed prompt completes after pause' });
        await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after goal pause race' });
        const done = db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(done.status, 'completed');
        assert.equal(done.lease_owner, null, 'no stuck lease after the in-flight goal run finishes');
        goalView = (await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal;
        assert.equal(goalView.state, 'paused', 'the goal stays paused after the in-flight run finishes');
        assert.equal(goalView.roundGuard.roundsUsed, 1, 'no extra dispatch round was consumed');
        outcomes.claimedBeforePause += 1;
      } else {
        assert.equal(sends.length, 2);
        for (const send of sends) {
          assert.equal(send.status, 409, send.text.slice(0, 200));
          assert.equal(send.body.code, 'queue/blocked');
          const codes = send.body.reasons.map((reason) => reason.code);
          assert.ok(codes.some((code) => ['goal_paused', 'goal_not_active', 'dispatch_frozen'].includes(code)),
            `blocked reasons must name the goal freeze, got ${JSON.stringify(codes)}`);
        }
        assert.equal(heldTotal, 1, 'exactly one pause held the queued prompt; the idempotent pause held nothing extra');
        assert.equal(control.started.slice(iterationStart).length, 0, 'no worker launched for a blocked dispatch');
        assert.equal(goalView.roundGuard.roundsUsed, 0, 'a blocked dispatch consumes no goal round');
        const row = db.prepare('SELECT status, version, metadata_json FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(row.status, 'waiting');
        assert.equal(row.version, 2, 'the goal hold bumps the prompt revision exactly once');
        const meta = JSON.parse(row.metadata_json);
        assert.ok(meta.goalHold && meta.goalHold[goal.id], 'the pause wrote a durable per-goal hold');
        // A scheduler tick while goal-held cannot claim the prompt.
        runtime.scheduler.tick();
        runtime.scheduler.tick();
        assert.equal(control.started.slice(iterationStart).length, 0);
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'waiting');
        // A second send-now is blocked for the same precise reason.
        const again = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, commandId: `w159-goal-pause-again-${i}`,
        });
        assert.equal(again.status, 409);
        assert.equal(again.body.code, 'queue/blocked');
        assert.ok(again.body.reasons.some((reason) => ['goal_paused', 'goal_not_active', 'dispatch_frozen'].includes(reason.code)));
        assert.equal(control.started.slice(iterationStart).length, 0);
        await assertQueueListConsistent(request, cookie, db, project.id);
        await drainScheduler(runtime, [prompt.id]);
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'cancelled');
        outcomes.blockedByPause += 1;
      }
      assert.equal(db.prepare("SELECT COUNT(*) c FROM goal_attachments WHERE goal_id = ? AND detached_at IS NULL AND prompt_run_id IS NOT NULL").get(goal.id).c, 1,
        'exactly one prompt attachment exists for the goal');
      assert.equal(db.prepare("SELECT COUNT(*) c FROM goal_events WHERE goal_id = ? AND type = 'paused'").get(goal.id).c, 1,
        'pause produced exactly one goal event');
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
    assert.equal(outcomes.claimedBeforePause + outcomes.blockedByPause, ITERATIONS);
    assert.equal(new Set(control.started).size, control.started.length, 'no prompt was ever started twice');
    t.diagnostic(`goal pause vs send-now: ${ITERATIONS} iterations x 4 concurrent (2 pause + 2 send-now) → claimed-before-pause ${outcomes.claimedBeforePause}, blocked-by-pause ${outcomes.blockedByPause}`);
  });
});

// ---------------------------------------------------------------------------
// 9. Goal revise vs pause + parallel revise → one revision owner.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: Goal revise vs pause and parallel revise keep a single revision owner', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-goal-revise-pause');
    const project = await createProject(request, cookie, workspaceId, 'Goal revise races');

    for (let i = 0; i < ITERATIONS; i += 1) {
      const goal = await createActiveGoal(request, cookie, project.id, { title: `revise pause base ${i}` });
      const revisedTitles = [`revise pause new a ${i}`, `revise pause new b ${i}`];
      const batch = [
        {
          label: 'revise-a', kind: 'revise', title: revisedTitles[0],
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/revise`, {
            expectedRevision: 1, changes: { title: revisedTitles[0] }, summary: 'concurrency stress revise',
          }),
        },
        {
          label: 'revise-b', kind: 'revise', title: revisedTitles[1],
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/revise`, {
            expectedRevision: 1, changes: { title: revisedTitles[1] }, summary: 'concurrency stress revise',
          }),
        },
        {
          label: 'pause-a', kind: 'pause',
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: 'concurrency stress pause a' }),
        },
        {
          label: 'pause-b', kind: 'pause',
          run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: 'concurrency stress pause b' }),
        },
      ];
      const results = await raceEntries(batch, rng);
      const reviseResults = results.filter((result) => result.kind === 'revise');
      const reviseWinners = reviseResults.filter((result) => result.response.status === 200);
      const pauses = results.filter((result) => result.kind === 'pause').map((result) => result.response);
      assert.equal(reviseWinners.length, 1, `exactly one revise may win expectedRevision 1: ${reviseResults.map((r) => r.response.status)}`);
      for (const loser of reviseResults.filter((result) => result.response.status !== 200)) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'goals/conflict');
        assert.equal(loser.response.body.details.currentRevision, 2);
      }
      for (const pause of pauses) {
        assert.equal(pause.status, 200, pause.text.slice(0, 200));
        assert.equal(pause.body.goal.state, 'paused');
      }
      const winningTitle = reviseWinners[0].title;
      assert.equal(reviseWinners[0].response.body.goal.revision.number, 2);
      const view = (await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal;
      assert.equal(view.state, 'paused');
      assert.equal(view.title, winningTitle, 'only the winning revise title survives');
      assert.equal(view.revision.number, 2);
      assert.equal(view.roundGuard.roundsUsed, 0);
      const row = db.prepare('SELECT current_revision, title, state FROM goals WHERE id = ?').get(goal.id);
      assert.equal(row.current_revision, 2);
      assert.equal(row.title, winningTitle);
      assert.equal(row.state, 'paused');
      const versions = db.prepare('SELECT version FROM goal_revisions WHERE goal_id = ? ORDER BY version').all(goal.id).map((r) => r.version);
      assert.deepEqual(versions, [1, 2], 'the goal has exactly one revision per version number');
      assert.equal(db.prepare(`SELECT COUNT(*) c FROM (SELECT version FROM goal_revisions WHERE goal_id = ? GROUP BY version HAVING COUNT(*) > 1)`).get(goal.id).c, 0);
      const eventRows = db.prepare("SELECT type, COUNT(*) c FROM goal_events WHERE goal_id = ? GROUP BY type").all(goal.id);
      const events = Object.fromEntries(eventRows.map((r) => [r.type, r.c]));
      assert.equal(events.paused, 1, 'one pause event (the second pause is an idempotent view)');
      assert.equal(events.revised, 1, 'one revise event (the losing revise wrote nothing)');
    }

    for (let i = 0; i < SMALL; i += 1) {
      const goal = await createActiveGoal(request, cookie, project.id, { title: `double revise base ${i}` });
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        title: `double revise new ${i}-${k}`,
        run: () => request(cookie, 'POST', `/api/v1/goals/${goal.id}/revise`, {
          expectedRevision: 1, changes: { title: `double revise new ${i}-${k}` }, summary: 'parallel revise',
        }),
      }));
      const results = await raceEntries(batch, rng);
      const winners = results.filter((result) => result.response.status === 200);
      assert.equal(winners.length, 1, `exactly one revise may win expectedRevision 1: ${results.map((r) => r.response.status)}`);
      for (const loser of results.filter((result) => result.response.status !== 200)) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'goals/conflict');
        assert.equal(loser.response.body.details.currentRevision, 2);
      }
      const view = (await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal;
      assert.equal(view.title, winners[0].title, 'the winner title is the only stored title');
      assert.equal(view.revision.number, 2);
      assert.equal(view.revision.changedFields?.includes('title') ?? true, true);
      const row = db.prepare('SELECT current_revision, title FROM goals WHERE id = ?').get(goal.id);
      assert.equal(row.current_revision, 2);
      assert.equal(row.title, winners[0].title);
      const versions = db.prepare('SELECT version FROM goal_revisions WHERE goal_id = ? ORDER BY version').all(goal.id).map((r) => r.version);
      assert.deepEqual(versions, [1, 2]);
    }
    t.diagnostic(`goal revise vs pause: ${ITERATIONS} iterations x 4 concurrent (2 revise + 2 pause) → 1 revise wins at revision 2, pauses 200; ${SMALL} x 4 parallel revise → 1 x 200 + 3 x 409 goals/conflict`);
  });
});

async function prepareSecondAccount(context) {
  const { runtime, app, request } = context;
  const ownerUser = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w159_second';
  const userId = 'u_w159_second_owner';
  const workspaceId = 'w_w159_second';
  const projectId = 'p_w159_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, ownerUser.tenant_id, 'W159 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, ownerUser.tenant_id, 'w159-concurrency-second@example.invalid', 'W159 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W159 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W159 Second Project', 'greenfield', 'active');
  await linkIdentity(runtime, userId, SECOND_USER.sub, 'w159-concurrency-link-second');
  const otherSession = await signIn(app, { params: { test_user: '1' } });
  const me = await request(otherSession.cookie, 'GET', '/api/v1/auth/me');
  assert.equal(me.status, 200);
  assert.notEqual(me.body.principal.accountId, runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id);
  return { accountId: me.body.principal.accountId, userId, cookie: otherSession.cookie };
}

// ---------------------------------------------------------------------------
// 10. Share duplicate create / revoke race.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: share duplicate create and revoke races keep one active grant and one audit event', async (t) => {
  await withAuthRuntime(async (context) => {
    const { request, cookie, db, workspaceId } = context;
    const second = await prepareSecondAccount(context);
    const rng = makeRng('w159-share-races');

    // 4 concurrent identical creates: one 201, three shares/already-exists.
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Share duplicate ${i}`);
      const body = { accountId: second.accountId, resourceType: 'project', resourceId: project.id, actions: ['read'] };
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k, run: () => request(cookie, 'POST', '/api/v1/shares', body),
      }));
      const results = await raceEntries(batch, rng);
      const created = results.filter((result) => result.response.status === 201);
      const dups = results.filter((result) => result.response.status !== 201);
      assert.equal(created.length, 1, `exactly one share create may win: ${results.map((r) => r.response.status)}`);
      assert.equal(dups.length, 3);
      const share = created[0].response.body.share;
      assert.ok(/^share_/.test(share.id));
      assert.equal(share.accountId, second.accountId);
      assert.equal(share.resourceType, 'project');
      assert.equal(share.resourceId, project.id);
      assert.equal(share.active, true);
      for (const dup of dups) {
        assert.equal(dup.response.status, 409);
        assert.equal(dup.response.body.code, 'shares/already-exists');
        assert.equal(dup.response.body.details.shareId, share.id, 'all conflicts name the one winning share');
      }
      const rows = db.prepare("SELECT id, revoked_at FROM shall_resource_shares WHERE resource_type = 'project' AND resource_id = ?").all(project.id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, share.id);
      assert.equal(rows[0].revoked_at, null);
      const audit = await request(cookie, 'GET', `/api/v1/shares/audit?shareId=${share.id}`);
      assert.equal(audit.status, 200);
      assert.equal(audit.body.events.length, 1);
      assert.equal(audit.body.events[0].event, 'share_created');

      // 4 concurrent revokes of the same share: idempotent 200, one revoke audit.
      const revokeBatch = Array.from({ length: 4 }, (_, k) => ({
        label: k,
        run: () => request(cookie, 'POST', `/api/v1/shares/${share.id}/revoke`, { reason: `duplicate revoke ${i}` }),
      }));
      const revokes = await raceEntries(revokeBatch, rng);
      const revokedAts = new Set();
      for (const revoke of revokes) {
        assert.equal(revoke.response.status, 200, revoke.response.text.slice(0, 200));
        assert.ok(revoke.response.body.share.revokedAt, 'every revoke view is revoked');
        revokedAts.add(revoke.response.body.share.revokedAt);
      }
      assert.equal(revokedAts.size, 1, 'idempotent revokes report the same revokedAt');
      const afterAudit = await request(cookie, 'GET', `/api/v1/shares/audit?shareId=${share.id}`);
      assert.equal(afterAudit.body.events.length, 2, 'one create + one revoke, never one per concurrent caller');
      assert.equal(afterAudit.body.events.filter((event) => event.event === 'share_revoked').length, 1);
      assert.equal(db.prepare("SELECT COUNT(*) c FROM shall_resource_share_audit WHERE share_id = ? AND event = 'share_revoked'").get(share.id).c, 1);
      const inactive = await request(cookie, 'GET', `/api/v1/shares?resourceType=project&resourceId=${project.id}&includeInactive=1`);
      assert.equal(inactive.status, 200);
      assert.equal(inactive.body.shares.length, 1);
      assert.equal(inactive.body.shares[0].active, false);
      const activeList = await request(cookie, 'GET', `/api/v1/shares?resourceType=project&resourceId=${project.id}`);
      assert.equal(activeList.body.shares.length, 0);
    }

    // Create vs revoke race: either the duplicate create loses (grant revoked),
    // or the revoke lands first and the create is a new active grant. Never
    // two active grants, never a missing audit pair.
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Share create vs revoke ${i}`);
      const body = { accountId: second.accountId, resourceType: 'project', resourceId: project.id, actions: ['read'] };
      const first = await request(cookie, 'POST', '/api/v1/shares', body);
      assert.equal(first.status, 201);
      const shareId = first.body.share.id;
      const batch = [
        { label: 'create-a', kind: 'create', run: () => request(cookie, 'POST', '/api/v1/shares', body) },
        { label: 'create-b', kind: 'create', run: () => request(cookie, 'POST', '/api/v1/shares', body) },
        { label: 'revoke-a', kind: 'revoke', run: () => request(cookie, 'POST', `/api/v1/shares/${shareId}/revoke`, { reason: 'create-vs-revoke' }) },
        { label: 'revoke-b', kind: 'revoke', run: () => request(cookie, 'POST', `/api/v1/shares/${shareId}/revoke`, { reason: 'create-vs-revoke' }) },
      ];
      const results = await raceEntries(batch, rng);
      const creates = results.filter((result) => result.kind === 'create').map((result) => result.response);
      const revokes = results.filter((result) => result.kind === 'revoke').map((result) => result.response);
      const revokedAts = new Set();
      for (const revoke of revokes) {
        assert.equal(revoke.status, 200, revoke.text.slice(0, 200));
        assert.ok(revoke.body.share.revokedAt);
        revokedAts.add(revoke.body.share.revokedAt);
      }
      assert.equal(revokedAts.size, 1, 'both concurrent revokes report the same revokedAt');
      const createWins = creates.filter((create) => create.status === 201);
      assert.ok(createWins.length <= 1, 'at most one create may win');
      for (const create of creates) {
        assert.ok([201, 409].includes(create.status), `create must be 201 or 409, got ${create.status}`);
        if (create.status === 409) assert.equal(create.body.code, 'shares/already-exists');
      }
      const rows = db.prepare("SELECT id, revoked_at FROM shall_resource_shares WHERE resource_type = 'project' AND resource_id = ? ORDER BY id").all(project.id);
      const activeRows = rows.filter((row) => row.revoked_at === null);
      assert.equal(activeRows.length, createWins.length === 1 ? 1 : 0, 'exactly one active grant iff a create won after the revoke');
      const activeGroups = db.prepare(`SELECT account_id, resource_type, resource_id, COUNT(*) c FROM shall_resource_shares
        WHERE revoked_at IS NULL GROUP BY account_id, resource_type, resource_id HAVING c > 1`).all();
      assert.equal(activeGroups.length, 0, 'never two active grants for the same account+resource');
      for (const row of rows) {
        const eventRows = db.prepare('SELECT event, COUNT(*) c FROM shall_resource_share_audit WHERE share_id = ? GROUP BY event').all(row.id);
        const counts = Object.fromEntries(eventRows.map((r) => [r.event, r.c]));
        assert.equal(counts.share_created, 1);
        assert.equal(counts.share_revoked ?? 0, row.revoked_at ? 1 : 0, 'revoke audit exists exactly for revoked shares');
      }
      const activeList = await request(cookie, 'GET', `/api/v1/shares?resourceType=project&resourceId=${project.id}`);
      assert.equal(activeList.status, 200);
      assert.equal(activeList.body.shares.length, activeRows.length);
      for (const row of activeRows) assert.ok(activeList.body.shares.some((share) => share.id === row.id));
    }
    t.diagnostic(`share races: ${SMALL} x 4 concurrent duplicate creates → 1 x 201 + 3 x 409; ${SMALL} x 4 concurrent revokes → 200 idempotent, 1 revoke audit; ${SMALL} x 4 create-vs-revoke races stable`);
  });
});

// ---------------------------------------------------------------------------
// 11. Outbox duplicate enqueue + concurrent flush.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: outbox duplicate enqueue and concurrent flush yield one prompt row per commandId and nothing inflight', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, workspaceId }) => {
    const rng = makeRng('w159-outbox-races');
    const project = await createProject(request, cookie, workspaceId, 'Outbox races');
    const commands = [];

    // Same commandId + same payload: one 201 + three duplicate 200.
    for (let i = 0; i < ITERATIONS; i += 1) {
      const commandId = `w159-outbox-same-${i}`;
      const promptText = `outbox same ${i}`;
      const body = { commandId, kind: 'prompt.create', scopeType: 'project', scopeId: project.id, payload: { promptText } };
      const batch = Array.from({ length: 4 }, (_, k) => ({
        label: k, run: () => request(cookie, 'POST', '/api/v1/outbox', body),
      }));
      const results = await raceEntries(batch, rng);
      const created = results.filter((result) => result.response.status === 201);
      const dups = results.filter((result) => result.response.status === 200);
      assert.equal(created.length, 1, `exactly one enqueue may create: ${results.map((r) => r.response.status)}`);
      assert.equal(dups.length, 3);
      for (const dup of dups) {
        assert.equal(dup.response.body.duplicate, true);
        assert.equal(dup.response.body.entry.commandId, commandId);
      }
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1);
      commands.push({ commandId, promptText });
    }

    // Same commandId, mixed payloads: one row; same-text peers replay, other text 409s.
    for (let i = 0; i < ITERATIONS; i += 1) {
      const commandId = `w159-outbox-mixed-${i}`;
      const texts = ['A', 'B', 'A', 'B', 'A', 'B'].map((side) => `outbox mixed ${i} ${side}`);
      const batch = texts.map((promptText, k) => ({
        label: k, promptText,
        run: () => request(cookie, 'POST', '/api/v1/outbox', {
          commandId, kind: 'prompt.create', scopeType: 'project', scopeId: project.id, payload: { promptText },
        }),
      }));
      const results = await raceEntries(batch, rng);
      const created = results.filter((result) => result.response.status === 201);
      assert.equal(created.length, 1, 'one outbox enqueue winner per commandId');
      const winnerText = created[0].promptText;
      for (const result of results) {
        if (result.response.status === 201) continue;
        if (result.promptText === winnerText) {
          assert.equal(result.response.status, 200);
          assert.equal(result.response.body.duplicate, true);
        } else {
          assert.equal(result.response.status, 409);
          assert.equal(result.response.body.code, 'outbox/command-id-conflict');
        }
      }
      const stored = db.prepare('SELECT payload_json FROM shall_offline_outbox WHERE command_id = ?').all(commandId);
      assert.equal(stored.length, 1);
      assert.equal(JSON.parse(stored[0].payload_json).promptText, winnerText);
      commands.push({ commandId, promptText: winnerText });
    }

    // A few more plain pending commands so the flush has a larger drain.
    for (let i = 0; i < SMALL; i += 1) {
      const commandId = `w159-outbox-extra-${i}`;
      const promptText = `outbox extra ${i}`;
      const created = await request(cookie, 'POST', '/api/v1/outbox', {
        commandId, kind: 'prompt.create', scopeType: 'project', scopeId: project.id, payload: { promptText },
      });
      assert.equal(created.status, 201);
      commands.push({ commandId, promptText });
    }
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, commands.length);

    // 4 concurrent flushes + duplicate/conflicting enqueues in the same batch.
    const first = commands[0];
    const second = commands[1];
    const batch = [
      ...Array.from({ length: 4 }, (_, k) => ({
        label: `flush-${k}`, kind: 'flush',
        run: () => request(cookie, 'POST', '/api/v1/outbox/flush', { limit: 100 }),
      })),
      {
        label: 'duplicate-enqueue', kind: 'duplicate',
        run: () => request(cookie, 'POST', '/api/v1/outbox', {
          commandId: first.commandId, kind: 'prompt.create', scopeType: 'project', scopeId: project.id,
          payload: { promptText: first.promptText },
        }),
      },
      {
        label: 'conflict-enqueue', kind: 'conflict',
        run: () => request(cookie, 'POST', '/api/v1/outbox', {
          commandId: second.commandId, kind: 'prompt.create', scopeType: 'project', scopeId: project.id,
          payload: { promptText: 'outbox conflicting text during flush' },
        }),
      },
    ];
    const results = await raceEntries(batch, rng);
    const flushes = results.filter((result) => result.kind === 'flush');
    const duplicate = results.find((result) => result.kind === 'duplicate').response;
    const conflict = results.find((result) => result.kind === 'conflict').response;
    for (const flush of flushes) assert.equal(flush.response.status, 200, flush.response.text.slice(0, 200));
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'outbox/command-id-conflict');

    const totalProcessed = flushes.reduce((sum, flush) => sum + flush.response.body.processed, 0);
    assert.equal(totalProcessed, commands.length, 'exactly one dispatch result per pending command across the concurrent flushers');
    const seen = new Map();
    for (const flush of flushes) {
      for (const result of flush.response.body.results) {
        assert.equal(seen.has(result.commandId), false, `command ${result.commandId} was dispatched by more than one concurrent flush`);
        assert.equal(result.outcome, 'acked');
        seen.set(result.commandId, result);
      }
    }
    assert.equal(seen.size, commands.length);
    const biggest = [...flushes].sort((a, b) => b.response.body.processed - a.response.body.processed)[0];
    assert.equal(biggest.response.body.processed, commands.length, 'one flusher drained the whole runnable scope');
    assert.equal(biggest.response.body.counts.pending, 0);
    assert.equal(biggest.response.body.counts.inflight, 0);
    assert.equal(biggest.response.body.counts.acked, commands.length);
    assert.equal(biggest.response.body.counts.total, commands.length);

    const entries = db.prepare('SELECT command_id, state, attempts, lease_token, lease_expires_at, last_error_code, next_attempt_at FROM shall_offline_outbox ORDER BY seq').all();
    assert.equal(entries.length, commands.length);
    for (const entry of entries) {
      assert.equal(entry.state, 'acked');
      assert.equal(entry.attempts, 1, 'a concurrent flush never double-attempted a command');
      assert.equal(entry.lease_token, null, 'no stuck inflight lease token');
      assert.equal(entry.lease_expires_at, null);
      assert.equal(entry.last_error_code, null);
      assert.equal(entry.next_attempt_at, null);
    }
    const byCommand = new Map(commands.map((command) => [command.commandId, command.promptText]));
    const promptRows = db.prepare("SELECT id, prompt_text, status, json_extract(metadata_json, '$.commandId') AS cid FROM prompt_runs WHERE project_id = ?").all(project.id);
    assert.equal(promptRows.length, commands.length, 'one prompt row per outbox commandId (no duplicate remote effect)');
    for (const row of promptRows) {
      assert.equal(byCommand.get(row.cid), row.prompt_text, 'the prompt text matches the accepted outbox payload');
      assert.equal(row.status, 'queued');
    }
    assert.equal(new Set(promptRows.map((row) => row.id)).size, commands.length);
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM (SELECT json_extract(metadata_json, '$.commandId') AS cid FROM prompt_runs
      WHERE project_id = ? GROUP BY cid HAVING COUNT(*) > 1)`).get(project.id).c, 0);
    const badEvents = db.prepare(`SELECT command_id,
      SUM(CASE WHEN to_state = 'inflight' THEN 1 ELSE 0 END) AS claimed,
      SUM(CASE WHEN to_state = 'acked' THEN 1 ELSE 0 END) AS acked
      FROM shall_offline_outbox_events GROUP BY command_id HAVING claimed <> 1 OR acked <> 1`).all();
    assert.equal(badEvents.length, 0, 'every outbox command was claimed once and acked once');

    const listed = await request(cookie, 'GET', '/api/v1/outbox?limit=100');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.counts.total, commands.length);
    assert.equal(listed.body.counts.acked, commands.length);
    assert.equal(listed.body.counts.inflight, 0);
    assert.equal(listed.body.counts.pending, 0);
    assert.equal(listed.body.entries.every((entry) => entry.state === 'acked'), true);
    await assertQueueListConsistent(request, cookie, db, project.id);
    t.diagnostic(`outbox races: ${commands.length} commandIds → one acked row + one prompt each; 4 concurrent flushes drained ${totalProcessed} (sum), duplicates/conflicts rejected cleanly`);
  });
});

// ---------------------------------------------------------------------------
// 12. Emergency pause_workspace freeze vs send-now claim race.
// ---------------------------------------------------------------------------
test('V6.5 concurrency stress: emergency pause_workspace freeze vs send-now keeps expected 200/409 outcomes and no running prompt under freeze', async (t) => {
  await withAuthRuntime(async ({ runtime, request, requestDelayed, cookie, db, control, workspaceId }) => {
    const project = await createProject(request, cookie, workspaceId, 'Emergency freeze race');
    const outcomes = { claimedThenFrozen: 0, frozenFirst: 0 };
    for (let i = 0; i < ITERATIONS; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `emergency race ${i}` });
      const before = db.prepare('SELECT priority, created_at, version FROM prompt_runs WHERE id = ?').get(prompt.id);
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const stopBody = {
        control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, reason: `concurrency freeze ${i}`,
      };
      const stopEntry = {
        label: 'stop',
        // Even iterations: the stop request is already in flight but its JSON
        // body arrives after send-now, so the claim commits first and the stop
        // must observe + cancel that running target. Odd iterations keep both
        // bodies immediate so the freeze usually commits first.
        run: () => (i % 2 === 0
          ? requestDelayed(cookie, 'POST', '/api/v1/emergency/stops', stopBody, 30)
          : request(cookie, 'POST', '/api/v1/emergency/stops', stopBody)),
      };
      // Three identical double-click send-now requests (same commandId):
      // 3 sends + 1 stop = a 4-request concurrent batch.
      const sendEntries = [0, 1, 2].map((k) => ({
        label: `send-${k}`,
        run: () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, commandId: `w159-emergency-send-${i}`,
        }),
      }));
      // Alternate the invocation order so both interleavings are exercised.
      const ordered = i % 2 === 0 ? [stopEntry, ...sendEntries] : [...sendEntries, stopEntry];
      const results = await Promise.all(ordered.map(async (entry) => ({ ...entry, response: await entry.run() })));
      const stop = results.find((result) => result.label === 'stop').response;
      const sends = results.filter((result) => result.label.startsWith('send')).map((result) => result.response);
      assert.equal(sends.length, 3);
      for (const candidate of sends) {
        assert.ok([200, 409].includes(candidate.status), `send-now must be 200 or 409, got ${candidate.status}: ${candidate.text.slice(0, 200)}`);
      }
      const sendWins = sends.filter((candidate) => candidate.status === 200);
      const send = sendWins.length ? sendWins.find((candidate) => candidate.body.idempotent !== true) : sends[0];
      if (sendWins.length) {
        assert.equal(sendWins.length, 3, 'one claim + two same-commandId replays, or all blocked');
        assert.equal(sendWins.filter((candidate) => candidate.body.idempotent !== true).length, 1, 'exactly one original claim result');
        for (const replay of sendWins.filter((candidate) => candidate !== send)) {
          assert.equal(replay.body.idempotent, true);
          assert.equal(replay.body.action, 'claimed');
        }
      }
      assert.equal(stop.status, 201, stop.text.slice(0, 300));
      const stopId = stop.body.stopId;
      assert.equal(typeof stopId, 'string');

      if (sendWins.length > 0) {
        // The claim committed first: the freeze must find it as a pending
        // running target and cancel it; no second worker or claim is allowed.
        assert.equal(send.body.action, 'claimed');
        assert.equal(send.body.status, 'running');
        assert.deepEqual(control.started.slice(iterationStart), [prompt.id]);
        assert.equal(stop.body.status, 'requested', `expected a requested stop for a running target, got ${stop.body.status}`);
        assert.ok(stop.body.pending.some((pending) => pending.id === prompt.id), 'the claimed run is a pending target');
        await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'cancelled',
          { label: 'emergency-frozen claimed run is cancelled by the scheduler abort' });
        const cancelledRow = db.prepare('SELECT status, cancel_requested, cancel_reason, lease_owner FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(cancelledRow.cancel_requested, 1);
        assert.match(String(cancelledRow.cancel_reason), /emergency:pause_workspace/);
        assert.equal(cancelledRow.lease_owner, null);
        await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after emergency abort' });
        const confirmed = await waitFor(async () => {
          const reconciled = await request(cookie, 'POST', `/api/v1/emergency/stops/${stopId}/reconcile`, {});
          assert.equal(reconciled.status, 200);
          return reconciled.body.status === 'confirmed' ? reconciled : null;
        }, { label: 'emergency stop confirm after cancellation' });
        assert.equal(confirmed.body.pending.length, 0);
        assert.match(String(db.prepare('SELECT cancel_reason FROM prompt_runs WHERE id = ?').get(prompt.id).cancel_reason), /emergency:pause_workspace/);
        assert.deepEqual(control.started.slice(iterationStart), [prompt.id], 'only one worker claim happened before the freeze');
        outcomes.claimedThenFrozen += 1;
      } else {
        // The freeze committed first: every claim must be refused and rolled
        // back (no status/attempts/priority/created_at residue).
        for (const blocked of sends) {
          assert.equal(blocked.status, 409, blocked.text.slice(0, 200));
          assert.equal(blocked.body.code, 'queue/blocked');
          assert.ok(Array.isArray(blocked.body.reasons));
          const frozen = blocked.body.reasons.find((reason) => reason.code === 'dispatch_frozen');
          assert.ok(frozen, 'send-now reports the precise dispatch_frozen blocker');
          assert.equal(frozen.stopId, stopId);
          assert.equal(frozen.control, 'pause_workspace');
          assert.equal(blocked.body.reasons.some((reason) => reason.code === 'claim_not_acquired'), false,
            'a pre-existing freeze never falls through to the generic claim-not-acquired error');
        }
        assert.equal(stop.body.status, 'confirmed', 'a queued-only pause_workspace confirms immediately');
        assert.ok(stop.body.effects.some((effect) => effect.kind === 'prompt_run' && effect.id === prompt.id && effect.effect === 'queued_preserved'));
        assert.equal(stop.body.pending.length, 0);
        const row = db.prepare('SELECT status, version, priority, created_at, metadata_json, lease_owner, attempts FROM prompt_runs WHERE id = ?').get(prompt.id);
        assert.equal(row.status, 'queued');
        assert.equal(row.version, before.version, 'the blocked claim did not bump the prompt revision');
        assert.equal(row.priority, before.priority, 'the blocked claim restored the display priority');
        assert.equal(row.created_at, before.created_at, 'the blocked claim restored created_at');
        assert.equal(row.lease_owner, null);
        assert.equal(row.attempts, 0);
        assert.equal(JSON.parse(row.metadata_json || '{}').sendNowGroom, undefined, 'the transient sendNowGroom metadata was restored');
        assert.equal(control.started.slice(iterationStart).length, 0, 'no worker launched while the workspace is frozen');
        runtime.scheduler.tick();
        runtime.scheduler.tick();
        assert.equal(control.started.slice(iterationStart).length, 0);
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'queued');
        outcomes.frozenFirst += 1;
      }

      const resumed = await request(cookie, 'POST', `/api/v1/emergency/stops/${stopId}/resume`, { reason: 'concurrency stress cleanup' });
      assert.equal(resumed.status, 200, resumed.text.slice(0, 200));
      assert.equal(resumed.body.status, 'resumed');
      assert.equal(resumed.body.active, false);
      pauseScheduler(runtime);
      if (send.status !== 200) {
        const cancel = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/cancel`, {
          projectId: project.id, reason: 'concurrency stress cleanup',
        });
        assert.equal(cancel.status, 200, cancel.text.slice(0, 200));
      }
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'cancelled');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM emergency_stops WHERE resumed_at IS NULL').get().c, 0, 'no emergency stop stays active');
      assertNoTransientGroom(db);
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    await assertQueueListConsistent(request, cookie, db, project.id);
    assert.equal(outcomes.claimedThenFrozen + outcomes.frozenFirst, ITERATIONS);
    assert.equal(new Set(control.started).size, control.started.length, 'no prompt was ever started twice');
    t.diagnostic(`emergency freeze vs send-now: ${ITERATIONS} iterations x 4 concurrent (stop + 3 same-commandId send-now) → claimed-then-cancelled ${outcomes.claimedThenFrozen}, frozen-first ${outcomes.frozenFirst}`);
  });
});
