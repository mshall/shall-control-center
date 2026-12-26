// V7.1 P1-04 / SW-461 — HTTP offline-outbox enqueue under real SQLITE_FULL
// disk pressure.
//
// Closes w452 finding F1: POST /api/v1/outbox used to call the synchronous
// service.enqueue(), so a page-capped temp DB turned SQLITE_FULL into an
// unhandled 500 with no retry facts and no bounded wait. The route now awaits
// OfflineOutboxService.enqueueWithDiskPressureRetry() (bounded default
// [1000,2000] ms) and maps the terminal `outbox/storage-full` OutboxError to
// the prompt-create 507 contract: { error, code:'storage/full', retry:{...} }
// with NO raw SQLite code/errcode/errorCode, stack or filesystem path.
//
// Real runtime + real owner loopback-IdP session + real temp SQLite FILE.
// Storage pressure is ONLY `PRAGMA max_page_count = page_count` on that temp
// file; real setTimeout waits (no injected sleep) are asserted by wall clock.
// No host disk, external network, real owner data or secret is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  OUTBOX_STORAGE_FULL_HTTP_STATUS,
  outboxStorageFullHttpBody,
  outboxStorageFullRetryFacts,
} from '../src/v7OutboxHttpWiring.js';

// ---------------------------------------------------------------------------
// Synthetic identity / loopback IdP configuration (no real secret or email)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w461outboxhttp.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts.
const CLIENT_SECRET = ['w461', 'outbox-http', 'test-only-client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43261/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4611',
  email: 'w461-owner@example.invalid',
  email_verified: true,
  name: 'W461 HTTP Outbox Owner',
  picture: 'https://example.invalid/w461-owner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const STORAGE_FULL_ERROR = 'the local database is full; free disk space and retry this outbox write';
const STORAGE_FULL_RETRY = Object.freeze({
  attempts: 3,
  retries: 2,
  delaysMs: [1000, 2000],
  maxRetries: 2,
  exhausted: true,
  escalated: true,
});

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function capAtCurrentPageCount(db) {
  const pageCount = db.prepare('PRAGMA page_count').get().page_count;
  db.exec(`PRAGMA max_page_count = ${pageCount}`);
  return pageCount;
}

function restoreCapacity(db) {
  db.exec('PRAGMA max_page_count = 100000');
}

// Whole-table row digests (every column, sorted rows) for a no-partial-write
// check. Only the documented auth-gate session heartbeat may differ; the
// caller excludes shall_account_sessions and asserts it separately.
function tableSnapshot(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    const normalized = rows.map((row) => JSON.stringify(row)).sort();
    out[name] = { rows: rows.length, digest: sha256(normalized.join('\n')) };
  }
  return out;
}

function sessionRowsWithoutHeartbeat(db) {
  return db.prepare('SELECT * FROM shall_account_sessions ORDER BY id').all().map((row) => {
    const copy = { ...row };
    delete copy.last_seen_at;
    delete copy.idle_expires_at;
    return JSON.stringify(copy);
  }).sort();
}

function outboxCounts(db) {
  return {
    rows: db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c,
    events: db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c,
    attachments: db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_attachments').get().c,
  };
}

function outboxBody(projectId, commandId, promptText) {
  return {
    commandId,
    kind: 'prompt.create',
    scopeType: 'project',
    scopeId: projectId,
    payload: { promptText },
  };
}

// ---------------------------------------------------------------------------
// Real owner-auth runtime (temp SQLite FILE, gated loopback test IdP)
// ---------------------------------------------------------------------------
function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function linkOwnerIdentity(runtime) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true,
      issuer: claim.issuer,
      subject: claim.subject,
      verifiedAt: new Date().toISOString(),
      method: 'w461-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id,
    issuer: ISSUER,
    subject: OWNER_USER.sub,
    idempotencyKey: `w461-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({
    claimId: claim.id,
    proofToken: proof.token,
    confirmation: { type: 'w461-synthetic-test-identity' },
  });
}

async function signInOwner(app) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeResponse = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(authorizeResponse.status, 302, `loopback IdP authorize returned ${authorizeResponse.status}`);
  const callback = new URL(authorizeResponse.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return `shall_web_session=${session}`;
}

async function withOwnerRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let provider;
  let dir;
  let runtime;
  try {
    process.env.SHALL_TEST_ONLY_IDP = '1';
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
    });
    delete process.env.SHALL_TEST_ONLY_IDP;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w461-http-outbox-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'),
      dataDir: dir,
      autoStartScheduler: false,
      authTestIdp: provider,
      v7WatchdogTickMs: 0,
    });
    await linkOwnerIdentity(runtime);
    const cookie = await signInOwner(runtime.app);
    const owner = clientFor(runtime.app, cookie);
    return await run({
      runtime, app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap, dir, provider, owner, cookie,
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.closeOfflineOutboxes?.(); } catch { /* best effort */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

async function createProject(owner, bootstrap, name) {
  const workspaces = await owner.get('/api/v1/workspaces');
  assert.equal(workspaces.status, 200, workspaces.text);
  const workspaceId = workspaces.body.workspaces[0].id ?? bootstrap.workspaceId;
  const createdProject = await owner.post('/api/v1/projects', { name, workspaceId });
  assert.equal(createdProject.status, 201, createdProject.text);
  return createdProject.body.project.id;
}

// ===========================================================================
// T1 — verified owner POST /api/v1/outbox under real page-capped SQLITE_FULL.
// ===========================================================================
test('W461 HTTP outbox: verified owner POST /api/v1/outbox under real SQLITE_FULL waits ~3 s with bounded [1000,2000] retries, returns 507 storage/full with exact retry facts and no raw sqlite/stack/path, leaves no partial row/event; restored capacity with the same commandId creates once and replay is idempotent', async (t) => {
  await withOwnerRuntime(async ({ runtime, app, db, bootstrap, dir, owner, cookie }) => {
    const me = await owner.get('/api/v1/auth/me');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body?.signedIn, true);
    assert.equal(me.body?.isInstanceOwner, true);
    assert.equal(me.body?.principal?.userId, bootstrap.owner.id);
    assert.equal(typeof runtime.offlineOutbox.enqueueWithDiskPressureRetry, 'function');

    // Auth gate is live: anonymous outbox enqueue is still 401.
    const anonymous = await app.request('http://localhost/api/v1/outbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(outboxBody('p_unused', 'w461-anon', 'w461 anonymous must be rejected')),
    });
    assert.equal(anonymous.status, 401, 'auth gate must be live: anonymous POST /api/v1/outbox is 401');

    const projectId = await createProject(owner, bootstrap, 'W461 HTTP outbox disk project');
    const commandId = 'w461-http-outbox-disk';
    const payloadText = 'w461-http-outbox-' + 'y'.repeat(16384);
    const requestBody = outboxBody(projectId, commandId, payloadText);

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restored = false;
    try {
      const pageCount = capAtCurrentPageCount(db);
      const beforeTables = tableSnapshot(db);
      const beforeSessions = sessionRowsWithoutHeartbeat(db);
      const beforeCounts = outboxCounts(db);

      // Capture the default Hono error-handler stderr log for this one request:
      // a handled 507 must not log the raw SQLite error server-side.
      const originalConsoleError = console.error;
      let logged = '';
      console.error = (...args) => { logged += args.map(String).join(' '); };
      let response;
      let text;
      const startedAt = Date.now();
      try {
        response = await app.request('http://localhost/api/v1/outbox', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify(requestBody),
        });
        text = await response.text();
      } finally {
        console.error = originalConsoleError;
      }
      const elapsedMs = Date.now() - startedAt;
      t.diagnostic(`W461 HTTP outbox 507 elapsedMs=${elapsedMs}`);

      assert.equal(response.status, 507, text.slice(0, 400));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      let body = null;
      try { body = JSON.parse(text); } catch { body = null; }
      assert.deepEqual(body, {
        error: STORAGE_FULL_ERROR,
        code: 'storage/full',
        retry: STORAGE_FULL_RETRY,
      });
      assert.ok(elapsedMs >= 3000,
        `the default bounded retry sleeps must be REAL wall time (observed ${elapsedMs} ms for 1000+2000)`);
      assert.ok(elapsedMs < 10_000, `bounded wait should not run far past 3 s (observed ${elapsedMs} ms)`);
      assert.equal(logged, '', 'a handled 507 must not log the raw SQLite error');

      // No raw SQLite/stack/path material in the HTTP body.
      assert.doesNotMatch(text, /SQLITE|errcode|errorCode|ERR_SQLITE|stack|\.js:\d+/i);
      assert.doesNotMatch(text, /\/(?:Users|tmp|var|private|home)\//);
      assert.equal(text.includes(dir), false, 'the response must not include the runtime data directory');
      assert.equal(text.includes('runtime.sqlite'), false, 'the response must not include a database path');

      // No outbox row, attachment or event may survive the failed attempts.
      assert.deepEqual(outboxCounts(db), beforeCounts);
      assert.equal(runtime.offlineOutbox.get(commandId), null,
        'no outbox entry may remain for the failed commandId');
      const afterTables = tableSnapshot(db);
      assert.deepEqual(Object.keys(afterTables), Object.keys(beforeTables));
      for (const name of Object.keys(beforeTables)) {
        if (name === 'shall_account_sessions') continue;
        assert.deepEqual(afterTables[name], beforeTables[name],
          `table ${name} must be byte-identical after the failed 507 attempt (no partial rows)`);
      }
      assert.equal(afterTables.shall_account_sessions.rows, beforeTables.shall_account_sessions.rows);
      assert.deepEqual(sessionRowsWithoutHeartbeat(db), beforeSessions,
        'only the auth-gate last_seen_at/idle_expires_at heartbeat may change');
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, pageCount,
        'the page cap must still be in force after the 507');

      // Lift the page cap; the SAME commandId + payload now enqueues exactly once.
      restoreCapacity(db);
      restored = true;
      const created = await owner.post('/api/v1/outbox', requestBody);
      assert.equal(created.status, 201, created.text.slice(0, 400));
      assert.equal(created.body?.duplicate, false);
      assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry'],
        'the success response shape must stay { entry, duplicate }');
      assert.equal(created.body.entry.commandId, commandId);
      assert.equal(created.body.entry.state, 'pending');
      assert.equal(created.body.entry.attempts, 0);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1,
        'exactly one outbox row exists for the recovered commandId');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events WHERE command_id = ?').get(commandId).c, 1,
        'exactly one enqueued event exists for the recovered commandId');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_attachments WHERE command_id = ?').get(commandId).c, 0);

      // Replay with the same commandId + payload -> 200 duplicate, same entry, no extra rows/events.
      const replay = await owner.post('/api/v1/outbox', requestBody);
      assert.equal(replay.status, 200, replay.text.slice(0, 400));
      assert.equal(replay.body?.duplicate, true);
      assert.deepEqual(replay.body.entry, created.body.entry,
        'the replay must return the byte-identical existing entry');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events WHERE command_id = ?').get(commandId).c, 1,
        'an idempotent replay must not append a second event');

      // Same commandId with a different payload is still the existing 409 conflict.
      const conflict = await owner.post('/api/v1/outbox', outboxBody(projectId, commandId, 'w461-different-payload'));
      assert.equal(conflict.status, 409, conflict.text.slice(0, 400));
      assert.equal(conflict.body?.code, 'outbox/command-id-conflict');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1);
    } finally {
      if (!restored) {
        try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
      }
    }
  });
});

// ===========================================================================
// T2 — real capacity restored 300 ms into the first 1000 ms retry wait.
// ===========================================================================
test('W461 HTTP outbox: capacity restored by a real timer 300 ms into the first retry wait -> the same POST succeeds 201 after one real 1000 ms wait (success body unchanged), then replay is 200 duplicate with one row/event', async (t) => {
  await withOwnerRuntime(async ({ db, bootstrap, owner }) => {
    const projectId = await createProject(owner, bootstrap, 'W461 HTTP outbox restore-during-wait');
    const commandId = 'w461-http-outbox-restore-during-wait';
    const requestBody = outboxBody(projectId, commandId, 'w461-restore-during-wait-' + 'y'.repeat(16384));

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restored = false;
    let restoreTimer;
    try {
      capAtCurrentPageCount(db);
      const before = outboxCounts(db);
      restoreTimer = setTimeout(() => {
        try { restoreCapacity(db); restored = true; } catch { /* asserted below via restored */ }
      }, 300);
      const startedAt = Date.now();
      const created = await owner.post('/api/v1/outbox', requestBody);
      const elapsedMs = Date.now() - startedAt;
      clearTimeout(restoreTimer);
      t.diagnostic(`W461 HTTP outbox restore-during-wait elapsedMs=${elapsedMs}`);

      assert.equal(created.status, 201, created.text.slice(0, 400));
      assert.equal(created.body?.duplicate, false);
      assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry']);
      assert.equal(restored, true, 'the timer must have lifted the page cap during the first wait');
      assert.ok(elapsedMs >= 1000,
        `one real 1000 ms retry wait must occur before retrying (observed ${elapsedMs} ms)`);
      assert.ok(elapsedMs < 3000,
        `the retry after the first wait must succeed without the 2000 ms second wait (observed ${elapsedMs} ms)`);
      assert.equal(created.body.entry.commandId, commandId);
      assert.equal(created.body.entry.state, 'pending');

      const after = outboxCounts(db);
      assert.deepEqual(after, { rows: before.rows + 1, events: before.events + 1, attachments: before.attachments },
        'exactly one row and one enqueued event must be added by the successful retry');

      const replay = await owner.post('/api/v1/outbox', requestBody);
      assert.equal(replay.status, 200, replay.text.slice(0, 400));
      assert.equal(replay.body?.duplicate, true);
      assert.deepEqual(replay.body.entry, created.body.entry);
      assert.deepEqual(outboxCounts(db), after, 'the replay must add no row and no event');
    } finally {
      clearTimeout(restoreTimer);
      if (!restored) {
        try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
      }
    }
  });
});

// ===========================================================================
// T3 — other outbox statuses unchanged + caller-owned transaction boundary.
// ===========================================================================
test('W461 HTTP outbox: other statuses stay unchanged (401/400/404/200/409), and a caller-owned transaction is not retried or taken over by the HTTP enqueue (fast raw failure, caller rolls back, restored capacity still creates normally)', async (t) => {
  await withOwnerRuntime(async ({ runtime, app, db, bootstrap, owner, cookie }) => {
    const projectId = await createProject(owner, bootstrap, 'W461 HTTP outbox status project');

    // Anonymous: auth gate still wins before validation.
    const anonymous = await app.request('http://localhost/api/v1/outbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(outboxBody(projectId, 'w461-anon-status', 'w461 anonymous')),
    });
    assert.equal(anonymous.status, 401);

    // Validation failures keep their existing status/code mapping.
    const badId = await owner.post('/api/v1/outbox', outboxBody(projectId, '', 'w461 bad id'));
    assert.equal(badId.status, 400);
    assert.equal(badId.body?.code, 'outbox/invalid-command-id');
    const badKind = await owner.post('/api/v1/outbox', { ...outboxBody(projectId, 'w461-bad-kind', 'x'), kind: 'prompt.delete' });
    assert.equal(badKind.status, 400);
    assert.equal(badKind.body?.code, 'outbox/unsupported-kind');
    const badField = await owner.post('/api/v1/outbox', { ...outboxBody(projectId, 'w461-bad-field', 'x'), extra: true });
    assert.equal(badField.status, 400);
    assert.equal(badField.body?.code, 'outbox/invalid-input');
    const missingProject = await owner.post('/api/v1/outbox', outboxBody('p_missing_w461', 'w461-missing-project', 'x'));
    assert.equal(missingProject.status, 404);
    assert.equal(missingProject.body?.code, 'outbox/not-found');

    // Normal create / replay / conflict behaviour is unchanged.
    const okBody = outboxBody(projectId, 'w461-http-status-ok', 'w461 normal enqueue');
    const created = await owner.post('/api/v1/outbox', okBody);
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry']);
    assert.equal(created.body.duplicate, false);
    const replayed = await owner.post('/api/v1/outbox', okBody);
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal(replayed.body?.duplicate, true);
    assert.deepEqual(replayed.body.entry, created.body.entry);
    const conflict = await owner.post('/api/v1/outbox', outboxBody(projectId, 'w461-http-status-ok', 'different'));
    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(conflict.body?.code, 'outbox/command-id-conflict');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, 1);

    // Caller-owned transaction: the seam must not sleep/retry inside it, nor
    // take over its boundary. The raw SQLite error is the transaction owner's.
    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restored = false;
    try {
      capAtCurrentPageCount(db);
      const before = outboxCounts(db);
      const commandId = 'w461-http-outbox-caller-tx';
      db.exec('BEGIN IMMEDIATE');
      assert.equal(db.isTransaction, true);
      const originalConsoleError = console.error;
      let logged = '';
      console.error = (...args) => { logged += args.map(String).join(' '); };
      let response;
      let text;
      const startedAt = Date.now();
      try {
        response = await app.request('http://localhost/api/v1/outbox', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify(outboxBody(projectId, commandId, 'w461-caller-tx-' + 'z'.repeat(16384))),
        });
        text = await response.text();
      } finally {
        console.error = originalConsoleError;
      }
      const elapsedMs = Date.now() - startedAt;
      t.diagnostic(`W461 HTTP outbox caller-owned-transaction elapsedMs=${elapsedMs}`);
      try { db.exec('ROLLBACK'); } catch { /* SQLite may already have aborted on SQLITE_FULL */ }
      assert.equal(db.isTransaction, false, 'the caller owns rollback and it leaves no open transaction');
      assert.equal(response.status, 500, `caller-owned transaction is not a retry seam (observed ${response.status}: ${text.slice(0, 120)})`);
      assert.ok(elapsedMs < 1000,
        `no 1000/2000 ms retry wait may run inside a caller-owned transaction (observed ${elapsedMs} ms)`);
      assert.match(logged, /database or disk is full/i,
        'the raw SQLite error reaches the transaction owner (Hono logs it)');
      assert.deepEqual(outboxCounts(db), before, 'the caller rollback leaves no outbox row/event');
      assert.equal(runtime.offlineOutbox.get(commandId), null);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

      // Restore capacity: the ordinary route path works again.
      restoreCapacity(db);
      restored = true;
      const after = await owner.post('/api/v1/outbox', outboxBody(projectId, commandId, 'w461-after-caller-tx'));
      assert.equal(after.status, 201, after.text);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1);
    } finally {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* best effort */ }
      if (!restored) {
        try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
      }
    }
  });
});

// ===========================================================================
// T4 — wiring budget + pure terminal mapping contract.
// ===========================================================================
test('W461 wiring contract: app.js stays under the 16149-line gate and awaits enqueueWithDiskPressureRetry; terminal mapping is 507 storage/full with whitelisted exact retry facts and never copies raw SQLite/stack/path data', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const appLines = appSource.split('\n').length - 1;
  assert.ok(appLines < 16149, `app.js line budget: ${appLines} < 16149`);
  assert.equal(appLines, 16148, 'the outbox route change must not grow app.js past its base line count');
  assert.equal((appSource.match(/await service\.enqueueWithDiskPressureRetry\(\{/g) ?? []).length, 1,
    'the HTTP POST /api/v1/outbox route must await the bounded retry seam exactly once');
  assert.equal(appSource.includes('service.enqueue({'), false, 'the synchronous enqueue call must be gone from the HTTP route');
  assert.equal(appSource.includes("'outbox/storage-full': 507"), true, 'OUTBOX_HTTP_STATUS must map outbox/storage-full to 507');
  assert.equal(appSource.includes('from \'./v7OutboxHttpWiring.js\''), true);

  assert.equal(OUTBOX_STORAGE_FULL_HTTP_STATUS, 507);

  // Poisoned terminal error: raw SQLite fields, message, stack and absolute
  // path must not survive the whitelist into the HTTP body.
  const terminal = new Error('SQLITE_FULL: database or disk is full at /Users/private/runtime.sqlite');
  terminal.code = 'ERR_SQLITE_ERROR';
  terminal.errcode = 13;
  terminal.stack = 'Error: SQLITE_FULL\n    at enqueue (/Users/private/apps/local-runtime/src/app.js:14751:9)';
  terminal.details = {
    exhausted: true, escalated: true, terminal: true,
    code: 'SQLITE_FULL', errcode: 13, errorCode: 'ERR_SQLITE_ERROR',
    attempts: 3, retries: 2, maxRetries: 2, delaysMs: [1000, 2000], maxDelayMs: 2000,
    path: '/Users/private/runtime.sqlite', stack: terminal.stack, message: terminal.message,
  };
  const body = outboxStorageFullHttpBody(terminal);
  assert.deepEqual(body, { error: STORAGE_FULL_ERROR, code: 'storage/full', retry: STORAGE_FULL_RETRY });
  assert.deepEqual(Object.keys(body).sort(), ['code', 'error', 'retry']);
  assert.deepEqual(Object.keys(body.retry).sort(),
    ['attempts', 'delaysMs', 'escalated', 'exhausted', 'maxRetries', 'retries']);
  assert.deepEqual(outboxStorageFullRetryFacts(terminal), STORAGE_FULL_RETRY);
  const json = JSON.stringify(body);
  for (const needle of ['SQLITE', 'errcode', 'errorCode', 'ERR_SQLITE_ERROR', 'terminal', 'maxDelayMs',
    '/Users/', 'runtime.sqlite', 'at enqueue', 'stack', 'message']) {
    assert.equal(json.includes(needle), false, `terminal HTTP body must not contain ${needle}`);
  }

  // Missing/malformed details are reported honestly as null/[]/false, never invented.
  assert.deepEqual(outboxStorageFullHttpBody({ code: 'outbox/storage-full' }).retry, {
    attempts: null, retries: null, delaysMs: [], maxRetries: null, exhausted: false, escalated: false,
  });
});
