// V7.1 P1-04 / SW-467 — independent validation of the HTTP offline-outbox
// enqueue under SQLITE_FULL disk pressure (w461 fix).
//
// Scope: read-only validation. No source file is edited by this test.
//
// Real temp runtime + real owner loopback-IdP session + disposable temp SQLite
// FILE. Storage pressure is ONLY `PRAGMA max_page_count = page_count` on that
// temp file; the retry waits are the production setTimeout path (no injected
// sleep). No host disk, external network, provider, real owner data or secret
// is used. The only socket is the loopback test IdP during sign-in.
//
// Independent probes beyond w461's own test:
//  - restores capacity during the SECOND retry wait (after the first retry has
//    really failed) and measures the full ~3 s [1000, 2000] schedule on success;
//  - an attachment is included so the no-partial check covers all three outbox
//    tables, and the recovered create exposes exactly one attachment;
//  - while the page cap is active, a same-commandId replay is 200 duplicate and
//    a different-payload conflict is 409, both without any retry wait;
//  - `synced:true` is rejected: the API has no synchronous switch;
//  - a signed-in read-only observer in the owning organization gets 403
//    authz/forbidden, fast and without a storage-full retry, even under the cap;
//  - the other outbox statuses (400/401/403/404/413) keep their shape and stay
//    fast while the page cap is active.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS } from '../../../packages/shall-product/src/offlineOutbox.js';
import {
  OUTBOX_STORAGE_FULL_HTTP_STATUS,
  outboxStorageFullHttpBody,
  outboxStorageFullRetryFacts,
} from '../src/v7OutboxHttpWiring.js';

// ---------------------------------------------------------------------------
// Synthetic identity / loopback IdP configuration (no real secret or email)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w467outboxhttp.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts.
const CLIENT_SECRET = ['w467', 'outbox-http', 'validation', 'test-only'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43267/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4671',
  email: 'w467-owner@example.invalid',
  email_verified: true,
  name: 'W467 HTTP Outbox Validation Owner',
  picture: 'https://example.invalid/w467-owner.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-observer-4672',
  email: 'w467-observer@example.invalid',
  email_verified: true,
  name: 'W467 HTTP Outbox Validation Observer',
  picture: 'https://example.invalid/w467-observer.png',
});
const OBSERVER_USER_ID = 'u_w467_observer';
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
const SLOW_REQUEST_FENCE_MS = 1000;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function capAtCurrentPageCount(db) {
  const pageCount = db.prepare('PRAGMA page_count').get().page_count;
  db.exec(`PRAGMA max_page_count = ${pageCount}`);
  return pageCount;
}

function restoreCapacity(db, originalMaxPageCount) {
  db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`);
}

// Whole-table row digests (every column, sorted rows) for the no-partial-write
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

function outboxBody(projectId, commandId, promptText, extra = {}) {
  return {
    commandId,
    kind: 'prompt.create',
    scopeType: 'project',
    scopeId: projectId,
    payload: { promptText },
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Real runtime (temp SQLite FILE, gated loopback test IdP)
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

async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true,
      issuer: claim.issuer,
      subject: claim.subject,
      verifiedAt: new Date().toISOString(),
      method: 'w467-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId,
    issuer: ISSUER,
    subject,
    idempotencyKey: key,
  });
  return service.completeLink({
    claimId: claim.id,
    proofToken: proof.token,
    confirmation: { type: 'w467-synthetic-test-identity' },
  });
}

async function signIn(app, testUser = 0) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  assert.equal(authorizeUrl.hostname, '127.0.0.1', 'authorization URL must only target the loopback test IdP');
  authorizeUrl.searchParams.set('test_user', String(testUser));
  const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' });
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

async function withRuntime({ observer = false } = {}, run) {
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
      users: [OWNER_USER, OBSERVER_USER], issuer: ISSUER,
    });
    delete process.env.SHALL_TEST_ONLY_IDP;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w467-http-outbox-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'),
      dataDir: dir,
      autoStartScheduler: false,
      authTestIdp: provider,
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;
    await linkIdentity(runtime, {
      subject: OWNER_USER.sub, ownerUserId: bootstrap.owner.id, key: 'w467-link-owner',
    });
    const ownerCookie = await signIn(app, 0);
    const owner = clientFor(app, ownerCookie);

    let observerCookie = null;
    let observerClient = null;
    if (observer) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      const workspaceRow = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId);
      assert.ok(ownerRow?.tenant_id, 'bootstrap owner tenant must exist');
      assert.ok(workspaceRow?.org_id, 'bootstrap workspace organization must exist');
      db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(
        OBSERVER_USER_ID, ownerRow.tenant_id, OBSERVER_USER.email, 'W467 Validation Observer', 'org_owner', 'active',
      );
      db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(workspaceRow.org_id, OBSERVER_USER_ID, 'org_owner');
      await linkIdentity(runtime, {
        subject: OBSERVER_USER.sub, ownerUserId: OBSERVER_USER_ID, key: 'w467-link-observer',
      });
      // The identity-link flow requires a legacy org_owner; downgrade the
      // linked account afterwards to the documented read-only observer role.
      db.prepare("UPDATE users SET role = 'observer' WHERE id = ?").run(OBSERVER_USER_ID);
      db.prepare("UPDATE org_members SET org_role = 'observer' WHERE user_id = ?").run(OBSERVER_USER_ID);
      const observerAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(OBSERVER_USER_ID);
      assert.ok(observerAccount?.id, 'linked observer account must exist');
      for (const membership of db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(observerAccount.id)) {
        db.prepare("UPDATE shall_account_membership_roles SET role = 'observer' WHERE membership_id = ?")
          .run(membership.id);
      }
      observerCookie = await signIn(app, 1);
      observerClient = clientFor(app, observerCookie);
    }

    return await run({
      runtime, app, db, bootstrap, dir, provider, owner, ownerCookie,
      observer: observerClient, observerCookie, anonymous: clientFor(app, null),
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

async function timed(call) {
  const startedAt = performance.now();
  const response = await call();
  return { response, elapsedMs: Math.round(performance.now() - startedAt) };
}

function assertNoUnsafeHttpMaterial(text, headers, dir, label) {
  assert.doesNotMatch(text, /SQLITE|errcode|errorCode|ERR_SQLITE|stack|\.js:\d+/i,
    `${label}: the HTTP body must not expose raw SQLite/stack material`);
  assert.doesNotMatch(text, /\/(?:Users|tmp|var|private|home)\//,
    `${label}: the HTTP body must not expose an absolute filesystem path`);
  assert.equal(text.includes(dir), false, `${label}: the HTTP body must not include the runtime data dir`);
  assert.equal(text.includes('runtime.sqlite'), false, `${label}: the HTTP body must not include the DB filename`);
  const headerText = [...headers].map(([name, value]) => `${name}: ${value}`).join('\n');
  assert.equal(headerText.includes(dir), false, `${label}: response headers must not include the data dir`);
  assert.doesNotMatch(headerText, /SQLITE|errcode|errorCode|ERR_SQLITE|\.js:\d+/i,
    `${label}: response headers must not expose raw SQLite material`);
}

// ===========================================================================
// T1 — real owner POST /api/v1/outbox: terminal 507 after the full default
// schedule; exact safe facts; no partial rows; restore-after -> one create.
// ===========================================================================
test('W467 independent: owner POST /api/v1/outbox under real SQLITE_FULL waits the default [1000,2000] schedule (~3 s) then returns 507 storage/full with exact safe retry facts, no raw sqlite/stack/path, no outbox row/event/attachment or other partial write; after restore the same commandId creates once and replay/conflict stay idempotent (fast, 200/409) even with the cap active again', async (t) => {
  await withRuntime({}, async ({ runtime, app, db, bootstrap, dir, owner, ownerCookie }) => {
    const me = await owner.get('/api/v1/auth/me');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body?.signedIn, true);
    assert.equal(me.body?.isInstanceOwner, true);
    assert.equal(me.body?.principal?.userId, bootstrap.owner.id);

    assert.deepEqual([...OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS.delaysMs], [1000, 2000]);
    assert.deepEqual([...runtime.offlineOutbox.diskPressureRetry.delaysMs], [1000, 2000],
      'the canonical owner outbox service uses the default bounded retry schedule');
    assert.equal(typeof runtime.offlineOutbox.enqueueWithDiskPressureRetry, 'function');

    // Auth gate is live: anonymous outbox enqueue is still 401 before validation.
    const anonymous = await app.request('http://localhost/api/v1/outbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(outboxBody('p_unused', 'w467-anon', 'w467 anonymous must be rejected')),
    });
    assert.equal(anonymous.status, 401, 'auth gate must be live: anonymous POST /api/v1/outbox is 401');

    const projectId = await createProject(owner, bootstrap, 'W467 HTTP outbox disk validation project');
    const commandId = 'w467-http-outbox-disk-terminal';
    const attachment = Object.freeze({
      attachmentId: 'att-w467-1', sizeBytes: 42, sha256: 'ab'.repeat(32),
    });
    const requestBody = outboxBody(projectId, commandId, 'w467-http-outbox-' + 'y'.repeat(16384), {
      attachments: [attachment],
    });

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    try {
      const pageCount = capAtCurrentPageCount(db);
      assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, pageCount);
      const beforeTables = tableSnapshot(db);
      const beforeSessions = sessionRowsWithoutHeartbeat(db);
      const beforeCounts = outboxCounts(db);
      assert.deepEqual(beforeCounts, { rows: 0, events: 0, attachments: 0 });

      // Capture the default Hono error-handler stderr log for this one request:
      // a handled 507 must not log the raw SQLite error server-side.
      const originalConsoleError = console.error;
      const originalConsoleWarn = console.warn;
      let logged = '';
      console.error = (...args) => { logged += args.map(String).join(' ') + '\n'; };
      console.warn = (...args) => { logged += args.map(String).join(' ') + '\n'; };
      let response;
      let elapsedMs;
      const startedAt = performance.now();
      try {
        response = await app.request('http://localhost/api/v1/outbox', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ownerCookie },
          body: JSON.stringify(requestBody),
        });
        elapsedMs = Math.round(performance.now() - startedAt);
        response = { status: response.status, headers: response.headers, text: await response.text() };
      } finally {
        console.error = originalConsoleError;
        console.warn = originalConsoleWarn;
      }
      t.diagnostic(`W467 T1 507 elapsedMs=${elapsedMs}`);

      assert.equal(response.status, 507, response.text.slice(0, 400));
      assert.equal(response.headers.get('cache-control'), 'no-store');
      let body = null;
      try { body = JSON.parse(response.text); } catch { body = null; }
      assert.deepEqual(body, {
        error: STORAGE_FULL_ERROR,
        code: 'storage/full',
        retry: STORAGE_FULL_RETRY,
      });
      assert.deepEqual(Object.keys(body).sort(), ['code', 'error', 'retry']);
      assert.deepEqual(Object.keys(body.retry).sort(),
        ['attempts', 'delaysMs', 'escalated', 'exhausted', 'maxRetries', 'retries']);
      assert.ok(elapsedMs >= 3000,
        `the default bounded retry sleeps must be REAL wall time (observed ${elapsedMs} ms for 1000+2000)`);
      assert.ok(elapsedMs < 6000,
        `the bounded schedule must not run far past ~3 s (observed ${elapsedMs} ms)`);
      assert.equal(logged, '', 'a handled 507 must not log the raw SQLite error');
      assertNoUnsafeHttpMaterial(response.text, response.headers, dir, '507 body');

      // No outbox row, attachment or event may survive the failed attempts.
      assert.deepEqual(outboxCounts(db), beforeCounts);
      assert.equal(runtime.offlineOutbox.get(commandId), null,
        'no outbox entry may remain for the failed commandId');
      assert.equal(db.isTransaction, false, 'the failed attempts must not leave an open transaction');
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
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, pageCount,
        'the page cap must still be in force after the 507');

      // Lift the page cap; the SAME commandId + payload now enqueues exactly once.
      restoreCapacity(db, originalMaxPageCount);
      assert.ok(db.prepare('PRAGMA max_page_count').get().max_page_count > pageCount);
      const created = await owner.post('/api/v1/outbox', requestBody);
      assert.equal(created.status, 201, created.text.slice(0, 400));
      assert.equal(created.body?.duplicate, false);
      assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry'],
        'the success response shape must stay { entry, duplicate }');
      assert.equal(Object.keys(created.body.entry).includes('diskPressureRetry'), false,
        'the HTTP success shape must not add the internal diskPressureRetry field');
      assert.equal(created.body.entry.commandId, commandId);
      assert.equal(created.body.entry.state, 'pending');
      assert.equal(created.body.entry.attempts, 0);
      assert.equal(created.body.entry.attachments.length, 1);
      assert.equal(created.body.entry.attachments[0].attachmentId, attachment.attachmentId);
      assert.equal(created.body.entry.attachments[0].state, 'pending');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE command_id = ?').get(commandId).c, 1,
        'exactly one outbox row exists for the recovered commandId');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events WHERE command_id = ?').get(commandId).c, 1,
        'exactly one enqueued event exists for the recovered commandId');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_attachments WHERE command_id = ?').get(commandId).c, 1,
        'exactly one attachment row exists for the recovered commandId');
      const events = db.prepare('SELECT from_state, to_state, outcome, error_code FROM shall_offline_outbox_events WHERE command_id = ?').all(commandId)
        .map((row) => ({ ...row }));
      assert.deepEqual(events, [{ from_state: null, to_state: 'pending', outcome: 'enqueued', error_code: null }]);
      assert.deepEqual(outboxCounts(db), {
        rows: beforeCounts.rows + 1, events: beforeCounts.events + 1, attachments: beforeCounts.attachments + 1,
      });

      // Replay with the same commandId + payload -> 200 duplicate, same entry,
      // no extra rows/events. Cap the DB again first: idempotent replay and the
      // conflict check are read-only and must not enter a retry wait.
      capAtCurrentPageCount(db);
      const countsAfterCreate = outboxCounts(db);
      const replayTimed = await timed(() => owner.post('/api/v1/outbox', requestBody));
      t.diagnostic(`W467 T1 capped replay elapsedMs=${replayTimed.elapsedMs}`);
      const replay = replayTimed.response;
      assert.equal(replay.status, 200, replay.text.slice(0, 400));
      assert.equal(replay.body?.duplicate, true);
      assert.deepEqual(replay.body.entry, created.body.entry,
        'the replay must return the byte-identical existing entry');
      assert.ok(replayTimed.elapsedMs < SLOW_REQUEST_FENCE_MS,
        `a capped same-commandId replay must not sleep/retry (observed ${replayTimed.elapsedMs} ms)`);
      assert.deepEqual(outboxCounts(db), countsAfterCreate, 'an idempotent replay must add no row/event');

      // Same commandId with a different payload is still the existing 409 conflict.
      const conflictTimed = await timed(() => owner.post('/api/v1/outbox',
        outboxBody(projectId, commandId, 'w467-different-payload')));
      t.diagnostic(`W467 T1 capped conflict elapsedMs=${conflictTimed.elapsedMs}`);
      const conflict = conflictTimed.response;
      assert.equal(conflict.status, 409, conflict.text.slice(0, 400));
      assert.equal(conflict.body?.code, 'outbox/command-id-conflict');
      assert.ok(conflictTimed.elapsedMs < SLOW_REQUEST_FENCE_MS,
        `a capped commandId conflict must not sleep/retry (observed ${conflictTimed.elapsedMs} ms)`);
      assert.deepEqual(outboxCounts(db), countsAfterCreate,
        'the conflict must not modify the existing outbox rows');
    } finally {
      try { restoreCapacity(db, originalMaxPageCount); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// T2 — real capacity restored 400 ms into the FIRST 1000 ms retry wait.
// ===========================================================================
test('W467 independent: capacity restored by a real timer 400 ms into the first retry wait -> the same owner POST succeeds 201 after one real ~1000 ms wait (no second 2000 ms wait), one row/event, and a replay is 200 duplicate with the byte-identical entry and no extra row/event', async (t) => {
  await withRuntime({}, async ({ db, bootstrap, owner }) => {
    const projectId = await createProject(owner, bootstrap, 'W467 HTTP outbox first-wait restore');
    const commandId = 'w467-http-outbox-restore-first-wait';
    const requestBody = outboxBody(projectId, commandId, 'w467-first-wait-' + 'y'.repeat(16384));

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restoreTimer;
    try {
      capAtCurrentPageCount(db);
      const before = outboxCounts(db);
      let restoreFiredAt = null;
      let restored = false;
      restoreTimer = setTimeout(() => {
        try {
          restoreCapacity(db, originalMaxPageCount);
          restored = true;
          restoreFiredAt = performance.now();
        } catch { /* asserted via restored below */ }
      }, 400);

      const startedAt = performance.now();
      const created = await owner.post('/api/v1/outbox', requestBody);
      const responseAt = performance.now();
      const elapsedMs = Math.round(responseAt - startedAt);
      clearTimeout(restoreTimer);
      t.diagnostic(`W467 T2 restore-during-first-wait elapsedMs=${elapsedMs}`);

      assert.equal(created.status, 201, created.text.slice(0, 400));
      assert.equal(created.body?.duplicate, false);
      assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry']);
      assert.equal(restored, true, 'the timer must have lifted the page cap during the first wait');
      assert.ok(restoreFiredAt !== null && restoreFiredAt < responseAt,
        'capacity must be restored before the retry response resolves');
      assert.ok(restoreFiredAt - startedAt >= 350, 'the restore timer should have fired near 400 ms');
      assert.ok(elapsedMs >= 1000,
        `one real 1000 ms retry wait must occur before retrying (observed ${elapsedMs} ms)`);
      assert.ok(elapsedMs < 2700,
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
      try { restoreCapacity(db, originalMaxPageCount); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// T3 — real capacity restored 2400 ms in: after the first retry has failed
// (~1000 ms) and during the SECOND 2000 ms wait. Success therefore proves the
// whole [1000, 2000] schedule and the real ~3 s total wait.
// ===========================================================================
test('W467 independent: capacity restored by a real timer 2400 ms into the request (after the first retry really failed, during the second 2000 ms wait) -> the same owner POST succeeds 201 only after the full ~3000 ms [1000,2000] wait, one row/event, and the same-commandId replay is 200 duplicate with no extra row/event', async (t) => {
  await withRuntime({}, async ({ db, bootstrap, owner }) => {
    const projectId = await createProject(owner, bootstrap, 'W467 HTTP outbox second-wait restore');
    const commandId = 'w467-http-outbox-restore-second-wait';
    const requestBody = outboxBody(projectId, commandId, 'w467-second-wait-' + 'y'.repeat(16384));

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restoreTimer;
    try {
      capAtCurrentPageCount(db);
      const before = outboxCounts(db);
      let restoreFiredAt = null;
      let restored = false;
      restoreTimer = setTimeout(() => {
        try {
          restoreCapacity(db, originalMaxPageCount);
          restored = true;
          restoreFiredAt = performance.now();
        } catch { /* asserted via restored below */ }
      }, 2400);

      const startedAt = performance.now();
      const created = await owner.post('/api/v1/outbox', requestBody);
      const responseAt = performance.now();
      const elapsedMs = Math.round(responseAt - startedAt);
      clearTimeout(restoreTimer);
      t.diagnostic(`W467 T3 restore-during-second-wait elapsedMs=${elapsedMs}`);

      assert.equal(created.status, 201, created.text.slice(0, 400));
      assert.equal(created.body?.duplicate, false);
      assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry']);
      assert.equal(restored, true,
        'the timer must have restored capacity after the first retry failed (during the second wait)');
      assert.ok(restoreFiredAt !== null && restoreFiredAt < responseAt,
        'capacity must be restored before the final retry resolves');
      assert.ok(restoreFiredAt - startedAt >= 2300,
        `the restore timer should have fired near 2400 ms (observed ${Math.round(restoreFiredAt - startedAt)} ms)`);
      assert.ok(elapsedMs >= 3000,
        `the full real 1000+2000 ms retry schedule must elapse before the successful third attempt (observed ${elapsedMs} ms)`);
      assert.ok(elapsedMs < 6000,
        `the success must not run far past the full ~3 s schedule (observed ${elapsedMs} ms)`);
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
      try { restoreCapacity(db, originalMaxPageCount); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// T4 — API surface + auth/error negative controls while the page cap is active.
// ===========================================================================
test('W467 independent: there is no synced:true switch (rejected 400 outbox/invalid-input, no write); with the page cap active the signed-in observer in the owning organization is still 403 authz/forbidden and the unchanged 400/401/404/413 outbox errors stay fast and add no rows; after lifting the cap normal create/replay/conflict still work', async (t) => {
  await withRuntime({ observer: true }, async ({ runtime, app, db, bootstrap, dir, owner, ownerCookie, observer, anonymous }) => {
    const ownerMe = await owner.get('/api/v1/auth/me');
    assert.equal(ownerMe.status, 200, ownerMe.text);
    assert.equal(ownerMe.body?.signedIn, true);
    assert.equal(ownerMe.body?.isInstanceOwner, true);
    assert.equal(ownerMe.body?.principal?.userId, bootstrap.owner.id);

    assert.ok(observer, 'observer session must be available');
    const observerMe = await observer.get('/api/v1/auth/me');
    assert.equal(observerMe.status, 200, observerMe.text);
    assert.equal(observerMe.body?.signedIn, true);
    assert.equal(observerMe.body?.isInstanceOwner, false);
    assert.equal(observerMe.body?.principal?.userId, OBSERVER_USER_ID);
    assert.ok(Array.isArray(observerMe.body?.principal?.roles)
      && observerMe.body.principal.roles.includes('observer'),
    'the second signed-in account must be the read-only observer, not the instance owner');
    assert.notEqual(observerMe.body?.principal?.accountId, ownerMe.body?.principal?.accountId);

    const projectId = await createProject(owner, bootstrap, 'W467 HTTP outbox negative-controls project');

    // The API has no `synced` field: the allowed-field list rejects it before
    // the service is called, so there is no synchronous bypass to exercise.
    const syncedTimed = await timed(() => owner.post('/api/v1/outbox', {
      ...outboxBody(projectId, 'w467-synced-true', 'w467 synced is not an API field'),
      synced: true,
    }));
    assert.equal(syncedTimed.response.status, 400, syncedTimed.response.text.slice(0, 300));
    assert.equal(syncedTimed.response.body?.code, 'outbox/invalid-input');
    assert.match(String(syncedTimed.response.body?.error), /unexpected field: synced/);
    assert.equal(Object.keys(syncedTimed.response.body ?? {}).includes('retry'), false);
    assert.ok(syncedTimed.elapsedMs < SLOW_REQUEST_FENCE_MS,
      `a rejected synced field must not wait/retry (observed ${syncedTimed.elapsedMs} ms)`);
    assert.deepEqual(outboxCounts(db), { rows: 0, events: 0, attachments: 0 });

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    try {
      const pageCount = capAtCurrentPageCount(db);
      const beforeTables = tableSnapshot(db);
      const beforeSessions = sessionRowsWithoutHeartbeat(db);
      const beforeCounts = outboxCounts(db);

      // Anonymous 401 under the cap: the auth gate must win before any write.
      const anonymousTimed = await timed(() => anonymous.post('/api/v1/outbox',
        outboxBody(projectId, 'w467-anon-under-cap', 'anonymous must be rejected')));
      assert.equal(anonymousTimed.response.status, 401, anonymousTimed.response.text.slice(0, 200));
      assert.equal(anonymousTimed.response.body?.code, 'auth/not-signed-in');
      assert.ok(anonymousTimed.elapsedMs < SLOW_REQUEST_FENCE_MS);

      // Nonowner in the owning organization (observer role): 403, not 507.
      const observerTimed = await timed(() => observer.post('/api/v1/outbox',
        outboxBody(projectId, 'w467-observer-denied', 'w467 observer must not write the owner project')));
      t.diagnostic(`W467 T4 observer-403 elapsedMs=${observerTimed.elapsedMs}`);
      assert.equal(observerTimed.response.status, 403, observerTimed.response.text.slice(0, 300));
      assert.equal(observerTimed.response.body?.code, 'authz/forbidden');
      assert.equal(Object.keys(observerTimed.response.body ?? {}).includes('retry'), false);
      assert.equal(observerTimed.response.headers.get('cache-control'), 'no-store');
      assert.ok(observerTimed.elapsedMs < SLOW_REQUEST_FENCE_MS,
        `a nonowner authorization denial must not enter the storage-full retry wait (observed ${observerTimed.elapsedMs} ms)`);
      assert.equal(observerTimed.response.text.includes('w467-observer-denied'), false,
        'the authorization denial must not echo a commandId/payload');

      const cases = [
        {
          label: 'invalid commandId', body: outboxBody(projectId, '', 'w467 bad commandId'),
          status: 400, code: 'outbox/invalid-command-id',
        },
        {
          label: 'unsupported kind',
          body: { ...outboxBody(projectId, 'w467-bad-kind', 'w467 bad kind'), kind: 'prompt.cancel' },
          status: 400, code: 'outbox/unsupported-kind',
        },
        {
          label: 'unexpected top-level field',
          body: { ...outboxBody(projectId, 'w467-bad-field', 'w467 bad field'), extra: true },
          status: 400, code: 'outbox/invalid-input',
        },
        {
          label: 'invalid scope type',
          body: { ...outboxBody(projectId, 'w467-bad-scope', 'w467 bad scope'), scopeType: 'nope' },
          status: 400, code: 'outbox/invalid-scope',
        },
        {
          label: 'missing project',
          body: outboxBody('p_missing_w467', 'w467-missing-project', 'w467 missing project'),
          status: 404, code: 'outbox/not-found',
        },
        {
          label: 'invalid maxAttempts',
          body: outboxBody(projectId, 'w467-bad-attempts', 'w467 bad attempts', { maxAttempts: 999 }),
          status: 400, code: 'outbox/invalid-input',
        },
        {
          label: 'secret-like payload',
          body: outboxBody(projectId, 'w467-secret-payload', 'w467 secret payload', {
            payload: { promptText: 'w467 secret payload', accessToken: 'w467-not-a-real-token-value' },
          }),
          status: 400, code: 'outbox/secret-rejected',
        },
        {
          label: 'payload too large',
          body: outboxBody(projectId, 'w467-payload-too-large', 'z'.repeat(70 * 1024)),
          status: 413, code: 'outbox/payload-too-large',
        },
      ];
      for (const entry of cases) {
        const result = await timed(() => owner.post('/api/v1/outbox', entry.body));
        assert.equal(result.response.status, entry.status,
          `${entry.label}: expected ${entry.status}, got ${result.response.status}: ${result.response.text.slice(0, 300)}`);
        assert.equal(result.response.body?.code, entry.code, `${entry.label}: code`);
        assert.equal(typeof result.response.body?.error, 'string', `${entry.label}: error message must remain present`);
        assert.equal(Object.keys(result.response.body ?? {}).includes('retry'), false,
          `${entry.label}: only the 507 carries a retry block`);
        assert.equal(result.response.headers.get('cache-control'), 'no-store', `${entry.label}: no-store`);
        assert.ok(result.elapsedMs < SLOW_REQUEST_FENCE_MS,
          `${entry.label}: a non-storage error must not sleep/retry (observed ${result.elapsedMs} ms)`);
        assert.equal(result.response.text.includes('w467-not-a-real-token-value'), false,
          'the rejected credential value must never be echoed');
      }

      // No validation/authz failure in the capped matrix wrote anything.
      assert.deepEqual(outboxCounts(db), beforeCounts);
      const afterTables = tableSnapshot(db);
      assert.deepEqual(Object.keys(afterTables), Object.keys(beforeTables));
      for (const name of Object.keys(beforeTables)) {
        if (name === 'shall_account_sessions') continue;
        assert.deepEqual(afterTables[name], beforeTables[name],
          `table ${name} must be unchanged by the denied/failed requests`);
      }
      assert.deepEqual(sessionRowsWithoutHeartbeat(db), beforeSessions);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, pageCount);
      assert.equal(db.isTransaction, false);
    } finally {
      try { restoreCapacity(db, originalMaxPageCount); } catch { /* best effort */ }
    }

    // Normal statuses are unchanged after lifting the cap: 201 create, 200
    // replay, 409 conflict, exactly one row.
    const okId = 'w467-http-status-ok';
    const okBody = outboxBody(projectId, okId, 'w467 normal enqueue after negative controls');
    const created = await owner.post('/api/v1/outbox', okBody);
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(Object.keys(created.body).sort(), ['duplicate', 'entry']);
    assert.equal(created.body.duplicate, false);
    const replayed = await owner.post('/api/v1/outbox', okBody);
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal(replayed.body?.duplicate, true);
    assert.deepEqual(replayed.body.entry, created.body.entry);
    const conflict = await owner.post('/api/v1/outbox', outboxBody(projectId, okId, 'different payload'));
    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(conflict.body?.code, 'outbox/command-id-conflict');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, 1);
  });
});

// ===========================================================================
// T5 — static wiring/line gate + pure terminal-mapping contract.
// ===========================================================================
test('W467 static/pure: app.js stays at its 16284-line base under the 16285 gate, the ONE POST /api/v1/outbox enqueue call awaits enqueueWithDiskPressureRetry and maps outbox/storage-full to 507 via the helper; there is no synced field in the allowed list; the pure mapper returns exactly the six safe retry facts and strips SQLite/stack/path from poisoned terminal errors', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const appLines = appSource.split('\n').length - 1;
  assert.ok(appLines < 16285, `app.js line budget: ${appLines} < 16285`);
  assert.equal(appLines, 16284, 'the validated app.js must still be at its 16284-line base count');

  const routeStart = appSource.indexOf("app.post('/api/v1/outbox', outboxRoute(async (c) => {");
  assert.ok(routeStart > 0, 'POST /api/v1/outbox route must exist');
  const routeEnd = appSource.indexOf("app.post('/api/v1/outbox/flush'", routeStart);
  assert.ok(routeEnd > routeStart, 'POST /api/v1/outbox route must be before the flush route');
  const route = appSource.slice(routeStart, routeEnd);
  assert.equal((route.match(/await service\.enqueueWithDiskPressureRetry\(\{/g) ?? []).length, 1,
    'the HTTP POST /api/v1/outbox route must await the bounded retry seam exactly once');
  assert.equal(route.includes('service.enqueue({'), false, 'the synchronous enqueue call must be gone from the HTTP route');
  assert.equal((appSource.match(/await service\.enqueueWithDiskPressureRetry\(\{/g) ?? []).length, 1,
    'the awaited retry seam must remain the single such call in app.js');
  assert.equal(appSource.includes("'outbox/storage-full': 507"), true,
    'OUTBOX_HTTP_STATUS must map outbox/storage-full to 507');
  assert.equal(appSource.includes("from './v7OutboxHttpWiring.js'"), true);

  const allowed = route.match(/const allowed = new Set\(\[([^\]]*)\]\)/);
  assert.ok(allowed, 'the outbox POST allowed-field list must be present');
  assert.equal(/\bsynced\b/.test(allowed[1]), false,
    'the outbox POST API has no synchronous `synced` field (all enqueues use the awaited seam)');
  assert.equal(route.includes('storageFull'), false, 'the route does not branch on `synced` or another mode');

  const outboxRouteStart = appSource.indexOf('const outboxRoute = (handler) => async (c) => {');
  assert.ok(outboxRouteStart > 0);
  const outboxRoute = appSource.slice(outboxRouteStart, outboxRouteStart + 1500);
  assert.match(outboxRoute, /const storageFull = error\.code === 'outbox\/storage-full';/);
  assert.match(outboxRoute, /storageFull \? outboxStorageFullHttpBody\(error\) :/);
  assert.equal((outboxRoute.match(/outboxStorageFullHttpBody\(error\)/g) ?? []).length, 1);
  assert.match(outboxRoute, /return outboxNoStore\(c, storageFull \? outboxStorageFullHttpBody\(error\)[\s\S]*?, status\);/);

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

  // Malformed / partial details are reported honestly as null/[]/false,
  // never invented; arrays and non-objects degrade to the empty facts.
  const malformed = {
    details: {
      attempts: '3', retries: 2.5, delaysMs: [1000, '2000', 2000, null, 50.5], maxRetries: '2',
      exhausted: 'true', escalated: 1, code: 'SQLITE_FULL', path: '/tmp/x',
    },
  };
  assert.deepEqual(outboxStorageFullRetryFacts(malformed), {
    attempts: null, retries: null, delaysMs: [1000, 2000], maxRetries: null,
    exhausted: false, escalated: false,
  });
  assert.deepEqual(outboxStorageFullHttpBody({ code: 'outbox/storage-full' }).retry, {
    attempts: null, retries: null, delaysMs: [], maxRetries: null, exhausted: false, escalated: false,
  });
  assert.deepEqual(outboxStorageFullHttpBody({ details: [] }).retry, {
    attempts: null, retries: null, delaysMs: [], maxRetries: null, exhausted: false, escalated: false,
  });
  assert.deepEqual(outboxStorageFullRetryFacts(null), {
    attempts: null, retries: null, delaysMs: [], maxRetries: null, exhausted: false, escalated: false,
  });
  assert.deepEqual(outboxStorageFullHttpBody(null), {
    error: STORAGE_FULL_ERROR,
    code: 'storage/full',
    retry: { attempts: null, retries: null, delaysMs: [], maxRetries: null, exhausted: false, escalated: false },
  });
});
