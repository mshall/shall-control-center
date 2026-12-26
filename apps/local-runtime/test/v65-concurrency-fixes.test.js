// V6.5 concurrency fixes (w160) — deterministic regressions for the three
// observations recorded by the v65 concurrency stress matrix (w159):
//
//   OBS-1  concurrent onBusy:'replace' must attribute the cancellation to the
//          replacer that actually won the claim (never a losing contender).
//   OBS-2  send-now during an emergency pause_workspace freeze must report the
//          precise dispatch_frozen blocker (queue/blocked) before any claim.
//   OBS-3  prompt-create commandId text conflicts must carry the stable
//          queue/command-conflict code.
//
// Real seams only: auth-gated createApp on a temp-file SQLite database, a
// loopback test IdP owner session, the real scheduler and the real emergency
// service / DB dispatch-gate triggers. The only fake is the model worker body
// (a deterministic Promise gate), exactly like v65-concurrency-stress.test.js.
//
// Iterations: SHALL_V65_CONCURRENCY_FIXES_ITERATIONS (default 6, clamped 1..40).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const ITERATIONS = (() => {
  const raw = Number(process.env.SHALL_V65_CONCURRENCY_FIXES_ITERATIONS ?? 6);
  return Number.isInteger(raw) && raw >= 1 && raw <= 40 ? raw : 6;
})();
const SMALL = Math.min(ITERATIONS, 4);

const CLIENT_ID = '1234567890-w160concurrencyfixes.apps.googleusercontent.com';
const CLIENT_SECRET = 'w160-concurrency-fixes-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43160/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w160concurrencyfixes-owner', email: 'w160-concurrency-fixes-owner@example.invalid', email_verified: true,
  name: 'W160 Concurrency Fixes Owner', picture: 'https://example.invalid/w160-owner.png',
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-concurrency-fixes-'));
  return { dir, dbPath: join(dir, 'fixes.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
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
  assert.equal(startRes.status, 200, `loopback IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const response = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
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
      verifiedAt: new Date().toISOString(), method: 'w160-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w160-test-verified-identity' },
  });
}

// The only non-real part: the model worker body (a deterministic Promise gate).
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
  return { worker, started, gates };
}

// Records every response and fails the test on any 5xx / SQLite busy surface.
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
  // A real in-flight request whose JSON body arrives after delayMs.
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

async function withAuthRuntime(run) {
  const provider = await startIdp([OWNER_USER]);
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const temp = tempDirectory();
      const control = controlledWorker();
      let runtime = null;
      try {
        runtime = createApp({
          dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, queueUndoWindowMs: 120_000,
          localAIAdmissionMode: 'off', // W876: queue/claim test with a stubbed worker; local-AI admission out of scope
          scheduler: {
            concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000,
            heartbeatMs: 5_000, monitorMs: 10, worker: control.worker,
          },
        });
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w160-concurrency-fixes-link-owner');
        const ownerSession = await signIn(runtime.app);
        const client = makeClient(runtime.app);
        const listed = await client.request(ownerSession.cookie, 'GET', '/api/v1/workspaces');
        assert.equal(listed.status, 200, 'owner session can list workspaces');
        return await run({
          runtime, app: runtime.app, db: runtime.db, scheduler: runtime.scheduler,
          control, temp, cookie: ownerSession.cookie,
          request: client.request, requestDelayed: client.requestDelayed,
          observed: client.observed, workspaceId: listed.body.workspaces[0].id,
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

async function drainScheduler(runtime, ids = [], reason = 'concurrency-fixes cleanup') {
  pauseScheduler(runtime);
  for (const id of ids) {
    try { runtime.scheduler.cancel(id, reason); } catch { /* cleanup */ }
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
  return counts;
}

function assertNoTransientGroom(db) {
  const left = db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.sendNowGroom') IS NOT NULL").get().c;
  assert.equal(left, 0, 'no transient sendNowGroom metadata may survive');
}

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

// ---------------------------------------------------------------------------
// OBS-1 — concurrent onBusy:'replace' cancellation attribution.
// ---------------------------------------------------------------------------
test('V6.5 concurrency fixes OBS-1: concurrent onBusy:replace attributes the cancelled run to the actual claim winner', async (t) => {
  await withAuthRuntime(async ({ runtime, request, cookie, db, control, workspaceId }) => {
    const rng = makeRng('w160-replace-attribution');
    let twoWay = 0;
    let threeWay = 0;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Replace attribution ${i}`);
      const [a, b, c] = [
        await createPrompt(request, cookie, project.id, { promptText: `attr-A-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `attr-B-${i}` }),
        await createPrompt(request, cookie, project.id, { promptText: `attr-C-${i}` }),
      ];
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const first = await request(cookie, 'POST', `/api/v1/prompts/${a.id}/send-now`, { projectId: project.id });
      assert.equal(first.status, 200, first.text.slice(0, 300));
      assert.equal(first.body.action, 'claimed');
      assert.deepEqual(control.started.slice(iterationStart), [a.id]);

      const contenders = i % 2 === 0 ? [b, c] : [c, b];
      const results = await Promise.all(shuffle(contenders, rng).map(async (prompt) => ({
        promptId: prompt.id,
        response: await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, onBusy: 'replace', commandId: `w160-replace-${i}-${prompt.id}`,
        }),
      })));
      const winners = results.filter((r) => r.response.status === 200);
      const losers = results.filter((r) => r.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one replace request may win: ${results.map((r) => r.response.status + ':' + (r.response.body.code ?? ''))}`);
      assert.equal(losers.length, 1);
      const winner = winners[0];
      const loser = losers[0];
      const winnerId = winner.promptId;
      const loserId = loser.promptId;
      assert.equal(winner.response.body.action, 'replaced_and_claimed');
      assert.equal(winner.response.body.promptId, winnerId);
      assert.equal(winner.response.body.replacedPromptId, a.id);
      assert.equal(loser.response.status, 409);
      assert.equal(loser.response.body.code, 'queue/lane-busy');
      assert.equal(loser.response.body.replacedPromptId, a.id);
      assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'cancel_acknowledged'));
      assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'project_lane_busy'));

      const old = db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(a.id);
      assert.equal(old.status, 'cancelled');
      assert.equal(old.cancel_requested, 1);
      assert.equal(old.cancel_reason, `replaced by send-now of ${winnerId}`,
        `cancel_reason must name the winning replacer ${winnerId}, not the loser ${loserId}: got ${old.cancel_reason}`);
      assert.notEqual(old.cancel_reason, `replaced by send-now of ${loserId}`);

      const winnerRow = db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(winnerId);
      assert.equal(winnerRow.status, 'running');
      assert.equal(winnerRow.lease_owner, runtime.scheduler.ownerId);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(loserId).status, 'queued');
      assert.deepEqual(control.started.slice(iterationStart), [a.id, winnerId]);
      assert.equal(runtime.scheduler.active.size, 1);
      assert.deepEqual(winner.response.body.counts, dbQueueCounts(db, project.id));
      await assertQueueListConsistent(request, cookie, db, project.id);
      assertNoTransientGroom(db);

      await drainScheduler(runtime, [winnerId, loserId]);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(a.id).status, 'cancelled');
      assert.equal(runtime.scheduler.active.size, 0);
      twoWay += 1;
    }

    // A wider 3-contender batch must still name the single claim winner exactly.
    for (let i = 0; i < SMALL; i += 1) {
      const project = await createProject(request, cookie, workspaceId, `Replace attribution wide ${i}`);
      const prompts = [];
      for (let k = 0; k < 4; k += 1) prompts.push(await createPrompt(request, cookie, project.id, { promptText: `wide-${i}-${k}` }));
      const [running, ...contenders] = prompts;
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const first = await request(cookie, 'POST', `/api/v1/prompts/${running.id}/send-now`, { projectId: project.id });
      assert.equal(first.status, 200, first.text.slice(0, 300));
      assert.equal(first.body.action, 'claimed');
      const results = await Promise.all(shuffle(contenders, rng).map(async (prompt) => ({
        promptId: prompt.id,
        response: await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
          projectId: project.id, onBusy: 'replace', commandId: `w160-replace-wide-${i}-${prompt.id}`,
        }),
      })));
      const winners = results.filter((r) => r.response.status === 200);
      const losers = results.filter((r) => r.response.status !== 200);
      assert.equal(winners.length, 1, `exactly one of the 3 replace contenders wins: ${results.map((r) => r.response.status + ':' + (r.response.body.code ?? ''))}`);
      assert.equal(losers.length, 2);
      const winnerId = winners[0].promptId;
      for (const loser of losers) {
        assert.equal(loser.response.status, 409);
        assert.equal(loser.response.body.code, 'queue/lane-busy');
        assert.equal(loser.response.body.replacedPromptId, running.id);
        assert.ok(loser.response.body.reasons.some((reason) => reason.code === 'cancel_acknowledged'));
      }
      const old = db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(running.id);
      assert.equal(old.status, 'cancelled');
      assert.equal(old.cancel_requested, 1);
      assert.equal(old.cancel_reason, `replaced by send-now of ${winnerId}`,
        `cancel_reason must name the winning replacer ${winnerId}: got ${old.cancel_reason}`);
      for (const loser of losers) assert.notEqual(old.cancel_reason, `replaced by send-now of ${loser.promptId}`);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(winnerId).status, 'running');
      assert.deepEqual(control.started.slice(iterationStart), [running.id, winnerId]);
      await assertQueueListConsistent(request, cookie, db, project.id);
      await drainScheduler(runtime, [winnerId, ...losers.map((loser) => loser.promptId)]);
      threeWay += 1;
    }

    t.diagnostic(`OBS-1 replace attribution: ${twoWay} x 2-way + ${threeWay} x 3-way concurrent replace races → cancel_reason named the winning replacer every time`);
  });
});

// ---------------------------------------------------------------------------
// OBS-3 — prompt-create commandId text conflict has a stable machine code.
// ---------------------------------------------------------------------------
test('V6.5 concurrency fixes OBS-3: prompt-create commandId text conflicts carry queue/command-conflict', async (t) => {
  await withAuthRuntime(async ({ request, cookie, db, workspaceId }) => {
    const project = await createProject(request, cookie, workspaceId, 'Prompt create conflict code');

    // Sequential conflict (both body commandId and Idempotency-Key header forms).
    const commandId = 'w160-create-seq';
    const text = 'w160 sequential create text';
    const first = await request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId });
    assert.equal(first.status, 201, first.text.slice(0, 300));
    const promptId = first.body.id;
    const conversationsBefore = db.prepare('SELECT COUNT(*) c FROM conversations WHERE project_id = ?').get(project.id).c;

    const replay = await request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: text, commandId });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.id, promptId);

    const conflict = await request(cookie, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'w160 a different prompt text', commandId,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'queue/command-conflict');
    assert.equal(conflict.body.error, 'idempotency key was already used with a different prompt');

    const headerConflict = await request(cookie, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'w160 header different prompt text',
    }, { headers: { 'idempotency-key': commandId } });
    assert.equal(headerConflict.status, 409);
    assert.equal(headerConflict.body.code, 'queue/command-conflict');
    assert.match(String(headerConflict.body.error), /idempotency key/i);

    const rows = db.prepare("SELECT id, prompt_text FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").all(project.id, commandId);
    assert.equal(rows.length, 1, 'a conflicted commandId never creates a second prompt row');
    assert.equal(rows[0].id, promptId);
    assert.equal(rows[0].prompt_text, text, 'the winning text is never overwritten');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM conversations WHERE project_id = ?').get(project.id).c, conversationsBefore,
      'conflicted replays never create conversations');

    // Concurrent mixed texts: one 201 winner, same-text peers replay 200, the
    // other text is 409 with the same stable code, and exactly one row exists.
    let concurrentConflicts = 0;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const cid = `w160-create-mixed-${i}`;
      const texts = ['A', 'B', 'A', 'B', 'A', 'B'].map((side) => `w160 create mixed ${i} ${side}`);
      const results = await Promise.all(texts.map(async (candidate) => ({
        text: candidate,
        response: await request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id, promptText: candidate, commandId: cid }),
      })));
      const created = results.filter((r) => r.response.status === 201);
      assert.equal(created.length, 1, `exactly one create wins commandId: ${results.map((r) => r.response.status)}`);
      const winnerText = created[0].text;
      for (const result of results) {
        if (result.response.status === 201) continue;
        if (result.text === winnerText) {
          assert.equal(result.response.status, 200);
          assert.equal(result.response.body.idempotent, true);
          assert.equal(result.response.body.id, created[0].response.body.id);
        } else {
          assert.equal(result.response.status, 409);
          assert.match(String(result.response.body.error), /idempotency key/i);
          assert.equal(result.response.body.code, 'queue/command-conflict');
          concurrentConflicts += 1;
        }
      }
      const stored = db.prepare("SELECT id, prompt_text FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = ?").all(project.id, cid);
      assert.equal(stored.length, 1);
      assert.equal(stored[0].prompt_text, winnerText);
    }
    assert.equal(concurrentConflicts, ITERATIONS * 3, 'every non-winner text in the mixed batch conflicted with the stable code');
    await assertQueueListConsistent(request, cookie, db, project.id);
    t.diagnostic(`OBS-3 prompt-create conflict: sequential + ${ITERATIONS} x 6-request mixed-text batches → queue/command-conflict, one row per commandId`);
  });
});

// ---------------------------------------------------------------------------
// OBS-2 — send-now during an emergency pause_workspace freeze.
// ---------------------------------------------------------------------------
test('V6.5 concurrency fixes OBS-2: send-now during a pause_workspace freeze reports dispatch_frozen before claiming', async (t) => {
  await withAuthRuntime(async ({ runtime, request, requestDelayed, cookie, db, control, workspaceId }) => {
    const project = await createProject(request, cookie, workspaceId, 'Emergency freeze blocker');

    let frozenPrechecks = 0;
    for (let i = 0; i < ITERATIONS; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `freeze blocker ${i}` });
      const before = db.prepare('SELECT priority, created_at, version, attempts FROM prompt_runs WHERE id = ?').get(prompt.id);
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const stopRes = await request(cookie, 'POST', '/api/v1/emergency/stops', {
        control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, reason: `w160 freeze ${i}`,
      });
      assert.equal(stopRes.status, 201, stopRes.text.slice(0, 300));
      assert.equal(stopRes.body.status, 'confirmed');
      assert.equal(stopRes.body.active, true);
      const stopId = stopRes.body.stopId;

      // The DB trigger still blocks a raw scheduler tick while the freeze is on.
      runtime.scheduler.tick();
      runtime.scheduler.tick();
      assert.equal(control.started.slice(iterationStart).length, 0, 'no worker may start while paused');
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'queued');

      const blocked = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
        projectId: project.id, commandId: `w160-freeze-send-${i}`,
      });
      assert.equal(blocked.status, 409, blocked.text.slice(0, 300));
      assert.equal(blocked.body.code, 'queue/blocked');
      assert.ok(Array.isArray(blocked.body.reasons));
      const frozen = blocked.body.reasons.find((reason) => reason.code === 'dispatch_frozen');
      assert.ok(frozen, `send-now must report dispatch_frozen: ${JSON.stringify(blocked.body.reasons)}`);
      assert.equal(frozen.stopId, stopId);
      assert.equal(frozen.control, 'pause_workspace');
      assert.equal(frozen.status, 'confirmed');
      assert.deepEqual(frozen.scope, { type: 'workspace', id: workspaceId });
      assert.equal(blocked.body.reasons.some((reason) => reason.code === 'claim_not_acquired'), false,
        'the precise blocker replaces the generic claim-not-acquired error');

      const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'queued');
      assert.equal(row.version, before.version, 'a frozen send-now never bumps the revision');
      assert.equal(row.priority, before.priority);
      assert.equal(row.created_at, before.created_at);
      assert.equal(row.attempts, before.attempts);
      assert.equal(row.lease_owner, null);
      assert.equal(JSON.parse(row.metadata_json || '{}').sendNowGroom, undefined);
      assert.equal(runtime.scheduler.active.size, 0);
      assert.equal(control.started.slice(iterationStart).length, 0, 'the frozen send-now did not launch a worker');

      // Both queue read surfaces expose the same precise blocker.
      const single = await request(cookie, 'GET', `/api/v1/prompts/${prompt.id}?projectId=${project.id}`);
      assert.equal(single.status, 200);
      assert.ok(single.body.blockedReasons.some((reason) => reason.code === 'dispatch_frozen' && reason.stopId === stopId));
      const list = await request(cookie, 'GET', `/api/v1/prompts?projectId=${project.id}&limit=500`);
      assert.equal(list.status, 200);
      const listedRun = list.body.runs.find((run) => run.id === prompt.id);
      assert.ok(listedRun.blockedReasons.some((reason) => reason.code === 'dispatch_frozen' && reason.stopId === stopId));
      await assertQueueListConsistent(request, cookie, db, project.id);
      frozenPrechecks += 1;

      const resumed = await request(cookie, 'POST', `/api/v1/emergency/stops/${stopId}/resume`, { reason: 'w160 cleanup' });
      assert.equal(resumed.status, 200, resumed.text.slice(0, 300));
      assert.equal(resumed.body.status, 'resumed');
      assert.equal(resumed.body.active, false);
      const afterResume = await request(cookie, 'GET', `/api/v1/prompts/${prompt.id}?projectId=${project.id}`);
      assert.equal(afterResume.body.blockedReasons.some((reason) => reason.code === 'dispatch_frozen'), false);

      const sent = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, { projectId: project.id });
      assert.equal(sent.status, 200, sent.text.slice(0, 300));
      assert.equal(sent.body.action, 'claimed');
      assert.equal(sent.body.status, 'running');
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'running');
      assert.deepEqual(control.started.slice(iterationStart), [prompt.id]);
      await drainScheduler(runtime, [prompt.id]);
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'cancelled');
      assertNoTransientGroom(db);
    }

    // Concurrent freeze vs send-now: either the claim commits first and the
    // confirmed stop cancels it, or the freeze wins and send-now gets the
    // precise dispatch_frozen blocker. Never both, never a 5xx.
    for (let i = 0; i < SMALL; i += 1) {
      const prompt = await createPrompt(request, cookie, project.id, { promptText: `freeze race ${i}` });
      runtime.scheduler.started = true;
      const iterationStart = control.started.length;
      const stopBody = { control: 'pause_workspace', scope: { type: 'workspace', id: workspaceId }, reason: `w160 freeze race ${i}` };
      const stopEntry = () => (i % 2 === 0
        ? requestDelayed(cookie, 'POST', '/api/v1/emergency/stops', stopBody, 30)
        : request(cookie, 'POST', '/api/v1/emergency/stops', stopBody));
      const sendEntry = () => request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/send-now`, {
        projectId: project.id, commandId: `w160-freeze-race-send-${i}`,
      });
      const entries = i % 2 === 0
        ? [{ label: 'stop', run: stopEntry }, { label: 'send', run: sendEntry }]
        : [{ label: 'send', run: sendEntry }, { label: 'stop', run: stopEntry }];
      const results = await Promise.all(entries.map(async (entry) => ({ ...entry, response: await entry.run() })));
      const stop = results.find((result) => result.label === 'stop').response;
      const send = results.find((result) => result.label === 'send').response;
      assert.equal(stop.status, 201, stop.text.slice(0, 300));
      const stopId = stop.body.stopId;
      assert.ok([200, 409].includes(send.status), `send-now must be 200 or 409, got ${send.status}`);
      if (send.status === 200) {
        assert.equal(send.body.action, 'claimed');
        assert.deepEqual(control.started.slice(iterationStart), [prompt.id]);
        assert.equal(stop.body.status, 'requested');
        await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status === 'cancelled',
          { label: 'emergency-frozen claim cancelled by scheduler abort' });
        assert.match(String(db.prepare('SELECT cancel_reason FROM prompt_runs WHERE id = ?').get(prompt.id).cancel_reason), /emergency:pause_workspace/);
        await waitFor(() => runtime.scheduler.active.size === 0, { label: 'scheduler drained after emergency abort' });
        await waitFor(async () => {
          const reconciled = await request(cookie, 'POST', `/api/v1/emergency/stops/${stopId}/reconcile`, {});
          assert.equal(reconciled.status, 200);
          return reconciled.body.status === 'confirmed' ? reconciled : null;
        }, { label: 'emergency stop confirmed after cancellation' });
      } else {
        assert.equal(send.status, 409);
        assert.equal(send.body.code, 'queue/blocked');
        const frozen = send.body.reasons.find((reason) => reason.code === 'dispatch_frozen');
        assert.ok(frozen, `expected a precise dispatch_frozen blocker: ${JSON.stringify(send.body.reasons)}`);
        assert.equal(frozen.stopId, stopId);
        assert.equal(stop.body.status, 'confirmed');
        assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'queued');
        assert.equal(control.started.slice(iterationStart).length, 0);
        const cancelled = await request(cookie, 'POST', `/api/v1/prompts/${prompt.id}/cancel`, { projectId: project.id, reason: 'w160 cleanup' });
        assert.equal(cancelled.status, 200, cancelled.text.slice(0, 200));
      }
      const resumed = await request(cookie, 'POST', `/api/v1/emergency/stops/${stopId}/resume`, { reason: 'w160 cleanup' });
      assert.equal(resumed.status, 200, resumed.text.slice(0, 300));
      assert.equal(resumed.body.status, 'resumed');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM emergency_stops WHERE resumed_at IS NULL').get().c, 0);
      assertNoTransientGroom(db);
      await assertQueueListConsistent(request, cookie, db, project.id);
    }
    assert.equal(frozenPrechecks, ITERATIONS);
    assert.equal(new Set(control.started).size, control.started.length, 'no prompt was ever started twice');
    t.diagnostic(`OBS-2 freeze blocker: ${frozenPrechecks} sequential freezes → 409 queue/blocked(dispatch_frozen) with no claim; ${SMALL} freeze/send-now races stayed 200/409`);
  });
});
