// V7 / SW-452/P1-04/R05 — INDEPENDENT validation of the w442 bounded
// SQLITE_FULL retry at the two seams it changed:
//   1. the REAL owner-authenticated POST /api/v1/prompts HTTP route
//      (owner signed in through the gated loopback test IdP), with an
//      Idempotency-Key, under a page-capped temp runtime DB; and
//   2. OfflineOutboxService.enqueueWithDiskPressureRetry() on a temp outbox DB.
//
// This file is deliberately independent of w442's own test: it boots its own
// runtime, identity, DB and payloads, and uses REAL setTimeout retry waits
// (asserted by wall clock) for the ~3 s bounded schedule.
//
// Every DB here is a disposable temp SQLite file; storage pressure is ONLY
// `PRAGMA max_page_count = page_count` on that temp file. No host disk,
// partition, provider, external network, worker or real owner data is touched.
// The only socket is the loopback test IdP during owner sign-in.
//
// T4 was originally the defect probe for F1 (the HTTP POST /api/v1/outbox route
// still called the synchronous service.enqueue()). SW-461 wired the route to
// enqueueWithDiskPressureRetry() and mapped the terminal failure to 507
// storage/full, so T4 now asserts the fixed contract instead of the gap.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore } from '../../../packages/shall-store/src/migrate.js';
import {
  OfflineOutboxService,
  OutboxError,
  OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS,
  canonicalOutboxJson,
  isOutboxStorageFullError,
} from '../../../packages/shall-product/src/offlineOutbox.js';
import { evaluateInvariant } from '../../../packages/shall-product/src/faultLab.js';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

// ---------------------------------------------------------------------------
// Synthetic identity / loopback IdP configuration (no real secret or email)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w452diskval.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts.
const CLIENT_SECRET = ['w452', 'disk-validation', 'test-only-client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43252/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4521',
  email: 'w452-owner@example.invalid',
  email_verified: true,
  name: 'W452 Validation Owner',
  picture: 'https://example.invalid/w452-owner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const T0 = '2026-12-23T09:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const CHECKPOINT_ID = 'w452-validation-checkpoint';
const WRITE_ID = 'w452-validation-write';
const SCOPE_ID = 'w452-validation-scope';
const CHECKPOINT_PAYLOAD = { promptText: 'w452 durable checkpoint before SQLITE_FULL' };
const WRITE_PAYLOAD = { promptText: 'w452-validation-outbox-' + 'x'.repeat(16384) };

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  return dir;
}

function newService(db) {
  return new OfflineOutboxService(db, {
    now: () => T0,
    retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 10000, maxAttempts: 3 },
    leaseMs: 30_000,
  });
}

function writeInput(now = at(100)) {
  return {
    commandId: WRITE_ID,
    kind: 'prompt.create',
    scopeType: 'project',
    scopeId: SCOPE_ID,
    payload: WRITE_PAYLOAD,
    now,
  };
}

function checkpointInput() {
  return {
    commandId: CHECKPOINT_ID,
    kind: 'prompt.create',
    scopeType: 'project',
    scopeId: SCOPE_ID,
    payload: CHECKPOINT_PAYLOAD,
    now: T0,
  };
}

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
      method: 'w452-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id,
    issuer: ISSUER,
    subject: OWNER_USER.sub,
    idempotencyKey: `w452-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({
    claimId: claim.id,
    proofToken: proof.token,
    confirmation: { type: 'w452-synthetic-test-identity' },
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w452-validation-'));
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

// ===========================================================================
// T1 — owner-authenticated prompt create HTTP route under real SQLITE_FULL.
// ===========================================================================
test('W452 independent: verified owner POST /api/v1/prompts under real SQLITE_FULL waits ~3 s with retries [1000,2000], returns 507 storage/full + retry facts, and leaves no prompt/conversation/partial row; lifting the cap then the SAME Idempotency-Key creates exactly one prompt+conversation and replay is 200 idempotent', async (t) => {
  await withOwnerRuntime(async ({ app, db, bootstrap, owner }) => {
    // The real auth gate is live and this session is the verified instance owner.
    const me = await owner.get('/api/v1/auth/me');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body?.signedIn, true);
    assert.equal(me.body?.isInstanceOwner, true);
    assert.equal(me.body?.principal?.userId, bootstrap.owner.id);

    const anonymous = await app.request('http://localhost/api/v1/prompts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p_unused', promptText: 'w452 anonymous must be rejected' }),
    });
    assert.equal(anonymous.status, 401, 'auth gate must be live: anonymous POST /api/v1/prompts is 401');

    const workspaces = await owner.get('/api/v1/workspaces');
    assert.equal(workspaces.status, 200, workspaces.text);
    const workspaceId = workspaces.body.workspaces[0].id;
    const createdProject = await owner.post('/api/v1/projects', {
      name: 'W452 independent disk validation project', workspaceId,
    });
    assert.equal(createdProject.status, 201, createdProject.text);
    const projectId = createdProject.body.project.id;

    const count = (table) => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    assert.equal(count('prompt_runs'), 0);
    assert.equal(count('conversations'), 0);

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restored = false;
    try {
      const pageCount = capAtCurrentPageCount(db);
      const beforeTables = tableSnapshot(db);
      const beforeSessions = sessionRowsWithoutHeartbeat(db);

      const bigPrompt = `w452-owner-disk-full-${'x'.repeat(1024 * 1024)}`;
      const idempotencyKey = 'w452-owner-idempotency-key';

      const startedAt = Date.now();
      const failed = await owner.call('POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      const elapsedMs = Date.now() - startedAt;
      t.diagnostic(`W452 prompt-route 507 elapsedMs=${elapsedMs}`);

      assert.equal(failed.status, 507, failed.text.slice(0, 400));
      assert.equal(failed.body?.code, 'storage/full');
      assert.match(String(failed.body?.error), /full/i);
      assert.deepEqual(failed.body?.retry, {
        attempts: 3,
        retries: 2,
        delaysMs: [1000, 2000],
        maxRetries: 2,
        exhausted: true,
        escalated: true,
      });
      assert.ok(elapsedMs >= 3000,
        `the default bounded retry sleeps must be REAL wall time (observed ${elapsedMs} ms for 1000+2000)`);
      assert.equal(failed.body?.id, undefined, 'a failed 507 must not reveal/allocate a prompt id');
      assert.equal(failed.body?.conversationId, undefined);

      // No prompt / conversation / partial rows (whole-table digest, only the
      // documented auth-gate session heartbeat may differ).
      assert.equal(count('prompt_runs'), 0);
      assert.equal(count('conversations'), 0);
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

      // Lift the page cap; retry the SAME Idempotency-Key + prompt text.
      restoreCapacity(db);
      restored = true;
      const recovered = await owner.call('POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      assert.equal(recovered.status, 201, recovered.text.slice(0, 400));
      assert.equal(recovered.body?.idempotent, undefined, 'the first success is a create, not a replay');
      assert.equal(count('prompt_runs'), 1);
      assert.equal(count('conversations'), 1);

      const promptId = recovered.body.id;
      const storedPrompt = db.prepare('SELECT id, conversation_id, status, position FROM prompt_runs WHERE id = ?').get(promptId);
      assert.ok(storedPrompt, 'the recovered prompt row exists');
      assert.equal(storedPrompt.conversation_id, recovered.body.conversationId);
      assert.equal(storedPrompt.position, 1, 'the failed attempts must not consume a queue position');
      assert.equal(recovered.body.position, 1);
      assert.equal(recovered.body.queuePosition, 1);
      assert.equal(
        db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.commandId') = ?").get(idempotencyKey).c,
        1,
        'exactly one prompt_runs row carries the Idempotency-Key',
      );
      assert.equal(
        db.prepare('SELECT COUNT(*) c FROM conversations WHERE id = ?').get(recovered.body.conversationId).c,
        1,
        'exactly one conversation exists for the recovered prompt',
      );

      // Same key + same text -> 200 idempotent, same id, no new rows.
      const replay = await owner.call('POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      assert.equal(replay.status, 200, replay.text.slice(0, 400));
      assert.equal(replay.body?.idempotent, true);
      assert.equal(replay.body?.id, promptId);
      assert.equal(count('prompt_runs'), 1);
      assert.equal(count('conversations'), 1);

      // Same key + different text is still an idempotency conflict (not a second row).
      const conflict = await owner.call('POST', '/api/v1/prompts',
        { projectId, promptText: 'w452-owner-different-text' }, { 'idempotency-key': idempotencyKey });
      assert.equal(conflict.status, 409, conflict.text.slice(0, 400));
      assert.equal(conflict.body?.code, 'queue/command-conflict');
      assert.equal(count('prompt_runs'), 1);
      assert.equal(count('conversations'), 1);
    } finally {
      if (!restored) {
        try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
      }
    }
  });
});

// ===========================================================================
// T2 — outbox enqueueWithDiskPressureRetry, REAL default [1000,2000] timers.
// ===========================================================================
test('W452 independent: outbox enqueueWithDiskPressureRetry with the real default [1000,2000] timers waits ~3 s then throws terminal outbox/storage-full with exact retry facts; rollback leaves no partial row/event and the checkpoint survives reopen; restored capacity enqueues once and a replay/dispatch ack exactly once', async (t) => {
  const dir = tempDir(t, 'shall-w452-outbox-');
  const dbPath = join(dir, 'outbox.db');
  let db = openStore(dbPath);
  try {
    let service = newService(db);
    service.enqueue(checkpointInput());
    const checkpointBefore = service.get(CHECKPOINT_ID);
    const expectedDigest = sha256(canonicalOutboxJson(CHECKPOINT_PAYLOAD));
    assert.equal(checkpointBefore.state, 'pending');
    assert.equal(checkpointBefore.payloadDigest, expectedDigest);

    // A plain reopen proves the checkpoint is durable before pressure begins.
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');

    assert.deepEqual([...OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS.delaysMs], [1000, 2000]);
    const pageCount = capAtCurrentPageCount(db);
    const rowsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c;
    const eventsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c;
    assert.equal(rowsBefore, 1);
    assert.equal(eventsBefore, 1);

    // Sanity: this is a REAL SQLite storage-full error on the temp page-capped DB.
    let rawFullError = null;
    try { service.enqueue(writeInput()); } catch (error) { rawFullError = error; }
    assert.ok(rawFullError, 'the page-capped temp DB must reject the large outbox write');
    assert.equal(rawFullError.errcode, 13);
    assert.equal(rawFullError.errstr, 'database or disk is full');
    assert.equal(isOutboxStorageFullError(rawFullError), true);

    // No sleep injected: the real default timer schedule (1000 ms + 2000 ms).
    const startedAt = Date.now();
    let terminalError = null;
    try { await service.enqueueWithDiskPressureRetry(writeInput()); } catch (error) { terminalError = error; }
    const elapsedMs = Date.now() - startedAt;
    t.diagnostic(`W452 outbox terminal elapsedMs=${elapsedMs}`);

    assert.ok(terminalError instanceof OutboxError, 'exhaustion must surface an OutboxError');
    assert.equal(terminalError.code, 'outbox/storage-full');
    assert.ok(elapsedMs >= 3000,
      `the default [1000,2000] retry sleeps must be REAL wall time (observed ${elapsedMs} ms)`);
    assert.deepEqual(terminalError.details, {
      exhausted: true,
      escalated: true,
      terminal: true,
      code: 'SQLITE_FULL',
      errcode: 13,
      errorCode: 'ERR_SQLITE_ERROR',
      attempts: 3,
      retries: 2,
      maxRetries: 2,
      delaysMs: [1000, 2000],
      maxDelayMs: 2000,
    });

    // The faultLab criterion accepts the independently observed facts.
    const facts = {
      retries: terminalError.details.retries,
      maxRetries: terminalError.details.maxRetries,
      delaysMs: terminalError.details.delaysMs,
      maxDelayMs: terminalError.details.maxDelayMs,
      exhausted: terminalError.details.exhausted,
      escalated: terminalError.details.escalated,
    };
    assert.equal(evaluateInvariant('bounded_retry_backoff', facts).ok, true);

    // Rolled-back attempts left no partial row / attachment / event; the
    // pre-existing checkpoint is untouched, including its payload digest.
    assert.equal(service.get(WRITE_ID), null, 'no outbox row may survive the failed attempts');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, rowsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, eventsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_attachments').get().c, 0);
    assert.equal(service.counts().total, 1);
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');
    assert.equal(service.get(CHECKPOINT_ID).payloadDigest, expectedDigest);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, pageCount);

    // The checkpoint survives closing/reopening the DB after the failed retries.
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');
    assert.equal(service.get(CHECKPOINT_ID).payloadDigest, expectedDigest);
    assert.equal(service.get(WRITE_ID), null);

    // Lift the cap: the SAME commandId is now enqueued exactly once (0 retries).
    restoreCapacity(db);
    const recovered = await service.enqueueWithDiskPressureRetry(writeInput(at(200)));
    assert.equal(recovered.duplicate, false);
    assert.deepEqual(recovered.diskPressureRetry, { retries: 0, delaysMs: [] });
    assert.equal(recovered.entry.state, 'pending');
    assert.equal(service.counts().total, 2, 'exactly one new outbox row for the write');

    let effects = 0;
    const executor = {
      async execute(entry) {
        effects += 1;
        return { status: 'acked', result: { ok: true, commandId: entry.commandId } };
      },
    };
    const first = await service.dispatchNext({ now: at(200), executor });
    assert.equal(first.commandId, CHECKPOINT_ID);
    assert.equal(first.outcome, 'acked');
    const second = await service.dispatchNext({ now: at(200), executor });
    assert.equal(second.commandId, WRITE_ID);
    assert.equal(second.outcome, 'acked');
    assert.equal(effects, 2, 'one ack/effect per acknowledged action');
    assert.equal(service.get(CHECKPOINT_ID).state, 'acked');
    assert.equal(service.get(WRITE_ID).state, 'acked');

    // Replay (same commandId + payload) returns the byte-identical acked entry,
    // writes no extra row and dispatch is idle: no second ack.
    const settled = service.get(WRITE_ID);
    const replay = await service.enqueueWithDiskPressureRetry(writeInput(at(300)));
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), JSON.stringify(settled));
    assert.deepEqual(replay.diskPressureRetry, { retries: 0, delaysMs: [] });
    assert.equal(service.counts().total, 2);
    const idle = await service.dispatchNext({ now: at(300), executor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(effects, 2, 'replay must not apply a second effect');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

// ===========================================================================
// T3 — space restored by a REAL timer during the first 1000 ms retry wait.
// ===========================================================================
test('W452 independent: capacity restored by a real timer during the first [1000] retry wait succeeds with retries:1 / delaysMs:[1000], one row, one ack per action, and an idempotent replay', async (t) => {
  const dir = tempDir(t, 'shall-w452-restore-');
  const dbPath = join(dir, 'outbox.db');
  let db = openStore(dbPath);
  let restoreTimer = null;
  try {
    let service = newService(db);
    service.enqueue(checkpointInput());
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    capAtCurrentPageCount(db);

    // External cleanup frees space WHILE the service is inside its real sleep.
    restoreTimer = setTimeout(() => { restoreCapacity(db); }, 300);
    const startedAt = Date.now();
    const result = await service.enqueueWithDiskPressureRetry(writeInput());
    const elapsedMs = Date.now() - startedAt;
    t.diagnostic(`W452 outbox restored-during-wait elapsedMs=${elapsedMs}`);

    assert.deepEqual(result.diskPressureRetry, { retries: 1, delaysMs: [1000] },
      'the first retry after 1000 ms succeeds because space was restored during the wait');
    assert.equal(result.duplicate, false);
    assert.equal(result.entry.state, 'pending');
    assert.equal(service.counts().total, 2, 'exactly one row for the write');
    assert.ok(elapsedMs >= 1000, `the retry wait must be real wall time (observed ${elapsedMs} ms)`);

    let effects = 0;
    const executor = {
      async execute() { effects += 1; return { status: 'acked', result: { ok: true } }; },
    };
    const first = await service.dispatchNext({ now: at(200), executor });
    assert.equal(first.commandId, CHECKPOINT_ID);
    assert.equal(first.outcome, 'acked');
    const second = await service.dispatchNext({ now: at(200), executor });
    assert.equal(second.commandId, WRITE_ID);
    assert.equal(second.outcome, 'acked');
    assert.equal(effects, 2, 'one ack per acknowledged action');

    const ackedEntry = service.get(WRITE_ID);
    const replay = await service.enqueueWithDiskPressureRetry(writeInput(at(300)));
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), JSON.stringify(ackedEntry));
    assert.equal(replay.diskPressureRetry.retries, 0);
    const idle = await service.dispatchNext({ now: at(300), executor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(effects, 2, 'replay must not apply a second effect');
  } finally {
    if (restoreTimer) clearTimeout(restoreTimer);
    try { db.close(); } catch { /* already closed */ }
  }
});

// ===========================================================================
// T4 — F1 FIXED (w461): the HTTP /api/v1/outbox route awaits the retry seam.
// ===========================================================================
test('W452 independent F1 FIXED (w461): the HTTP POST /api/v1/outbox route awaits enqueueWithDiskPressureRetry — a real SQLITE_FULL waits ~3 s with retries [1000,2000], returns 507 storage/full + safe retry facts and writes no row/event; restored capacity enqueues the same commandId once and replay is 200 duplicate', async (t) => {
  const dir = tempDir(t, 'shall-w452-http-outbox-');
  const runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'),
    dataDir: dir,
    autoStartScheduler: false,
    v7WatchdogTickMs: 0,
  });
  t.after(() => {
    try { runtime.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* best effort */ }
  });
  let db = runtime.db;
  const legacy = clientFor(runtime.app, null);

  // Static wiring check: the route awaits the retry seam and maps its terminal error.
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(appSource.includes('await service.enqueueWithDiskPressureRetry({'), true,
    'the HTTP outbox route must await the bounded retry seam');
  assert.equal(appSource.includes("'outbox/storage-full': 507"), true,
    'OUTBOX_HTTP_STATUS must map the terminal outbox/storage-full to 507');

  const workspaces = await legacy.get('/api/v1/workspaces');
  assert.equal(workspaces.status, 200, workspaces.text);
  const workspaceId = workspaces.body.workspaces[0].id ?? runtime.bootstrap.workspaceId;
  const createdProject = await legacy.post('/api/v1/projects', {
    name: 'W452 HTTP outbox gap project', workspaceId,
  });
  assert.equal(createdProject.status, 201, createdProject.text);
  const projectId = createdProject.body.project.id;

  const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
  let restored = false;
  try {
    const pageCount = capAtCurrentPageCount(db);
    const outboxRowsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c;
    const outboxEventsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c;
    const commandId = 'w452-http-outbox-gap';

    // Capture the default Hono error-handler stderr log for this one request:
    // a handled 507 must not log the raw SQLITE_FULL server-side.
    const originalConsoleError = console.error;
    let logged = '';
    console.error = (...args) => { logged += args.map(String).join(' '); };
    let response;
    let text;
    const startedAt = Date.now();
    try {
      response = await runtime.app.request('http://localhost/api/v1/outbox', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          commandId,
          kind: 'prompt.create',
          scopeType: 'project',
          scopeId: projectId,
          payload: { promptText: 'w452-http-outbox-' + 'y'.repeat(16384) },
        }),
      });
      text = await response.text();
    } finally {
      console.error = originalConsoleError;
    }
    const elapsedMs = Date.now() - startedAt;
    t.diagnostic(`W452 HTTP outbox under SQLITE_FULL: status=${response.status} elapsedMs=${elapsedMs}`);

    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    assert.equal(response.status, 507,
      `the wired route must surface SQLITE_FULL as 507 storage/full (observed ${response.status}: ${text.slice(0, 200)})`);
    assert.equal(body?.code, 'storage/full');
    assert.match(String(body?.error), /full/i);
    assert.deepEqual(body?.retry, {
      attempts: 3,
      retries: 2,
      delaysMs: [1000, 2000],
      maxRetries: 2,
      exhausted: true,
      escalated: true,
    });
    assert.ok(elapsedMs >= 3000,
      `the default bounded retry sleeps must be REAL wall time (observed ${elapsedMs} ms for 1000+2000)`);
    assert.equal(logged, '', 'a handled 507 must not log the raw SQLITE_FULL error');
    assert.equal(/SQLITE_FULL|errcode|errorCode|stack/i.test(text), false,
      'the HTTP body must not carry raw SQLite fields, a stack or an error code from the driver');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, outboxRowsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, outboxEventsBefore);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

    // The service seam exists and the route is wired to it.
    assert.equal(typeof runtime.offlineOutbox.enqueueWithDiskPressureRetry, 'function');

    // Lift the page cap; the SAME commandId + payload enqueues exactly once,
    // and the replay is the existing idempotent 200 duplicate.
    restoreCapacity(db);
    restored = true;
    const requestBody = {
      commandId,
      kind: 'prompt.create',
      scopeType: 'project',
      scopeId: projectId,
      payload: { promptText: 'w452-http-outbox-' + 'y'.repeat(16384) },
    };
    const created = await legacy.post('/api/v1/outbox', requestBody);
    assert.equal(created.status, 201, created.text.slice(0, 400));
    assert.equal(created.body?.duplicate, false);
    assert.equal(created.body?.entry?.commandId, commandId);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, outboxRowsBefore + 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, outboxEventsBefore + 1);
    const replay = await legacy.post('/api/v1/outbox', requestBody);
    assert.equal(replay.status, 200, replay.text.slice(0, 400));
    assert.equal(replay.body?.duplicate, true);
    assert.deepEqual(replay.body?.entry, created.body?.entry);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, outboxRowsBefore + 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, outboxEventsBefore + 1);
  } finally {
    if (!restored) {
      try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
    }
  }
});

// ===========================================================================
// T5 — boundaries: defaults/validation, caller-owned tx, empty schedule,
// non-storage errors are not retried, restored capacity still works.
// ===========================================================================
test('W452 independent bounds: the retry schedule is the exported default [1000,2000]; invalid schedules are rejected; a caller-owned transaction propagates raw SQLITE_FULL without retry/sleep; an empty schedule is a one-attempt terminal; non-storage errors are not retried', async (t) => {
  const dir = tempDir(t, 'shall-w452-bounds-');
  const db = openStore(join(dir, 'outbox.db'));
  try {
    assert.deepEqual([...OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS.delaysMs], [1000, 2000]);
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: [2000, 1000] } }),
      /non-decreasing/,
    );
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: [0] } }),
      /non-decreasing/,
    );
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: 'soon' } }),
      /non-decreasing/,
    );

    const zero = new OfflineOutboxService(db, {
      now: () => T0,
      retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 10000, maxAttempts: 3 },
      diskPressureRetry: { delaysMs: [] },
    });
    capAtCurrentPageCount(db);

    // Empty schedule: one attempt, no sleep, terminal error.
    let sleepCalls = 0;
    let zeroError = null;
    try {
      await zero.enqueueWithDiskPressureRetry(writeInput(), { sleep: async () => { sleepCalls += 1; } });
    } catch (error) { zeroError = error; }
    assert.equal(zeroError?.code, 'outbox/storage-full');
    assert.equal(sleepCalls, 0);
    assert.equal(zeroError.details.attempts, 1);
    assert.equal(zeroError.details.retries, 0);
    assert.equal(zeroError.details.maxRetries, 0);
    assert.equal(zeroError.details.maxDelayMs, 0);
    assert.equal(zeroError.details.exhausted, true);
    assert.equal(zeroError.details.escalated, true);

    // A caller-owned transaction is not a safe retry seam: raw SQLite error
    // propagates, no sleep happens and the caller controls rollback.
    db.exec('BEGIN IMMEDIATE');
    let nestedError = null;
    try {
      await zero.enqueueWithDiskPressureRetry(writeInput(), { sleep: async () => { sleepCalls += 1; } });
    } catch (error) { nestedError = error; }
    try { db.exec('ROLLBACK'); } catch { /* SQLite may already have aborted on SQLITE_FULL */ }
    assert.equal(nestedError?.errcode, 13);
    assert.equal(nestedError?.code, 'ERR_SQLITE_ERROR');
    assert.equal(nestedError instanceof OutboxError, false);
    assert.equal(sleepCalls, 0);
    assert.equal(zero.get(WRITE_ID), null);

    // Restored capacity: a non-storage validation error is not retried/slept.
    restoreCapacity(db);
    let invalidError = null;
    try {
      await zero.enqueueWithDiskPressureRetry({ ...writeInput(at(200)), commandId: '' },
        { sleep: async () => { sleepCalls += 1; } });
    } catch (error) { invalidError = error; }
    assert.ok(invalidError instanceof OutboxError);
    assert.equal(invalidError.code, 'outbox/invalid-command-id');
    assert.equal(sleepCalls, 0, 'non-storage errors propagate immediately without retry');

    // An invalid sleep option is rejected, not silently ignored.
    await assert.rejects(
      () => zero.enqueueWithDiskPressureRetry(writeInput(at(200)), { sleep: 'not-a-function' }),
      /sleep must be a function/,
    );

    // With capacity restored the zero-retry policy enqueues exactly once.
    const okResult = await zero.enqueueWithDiskPressureRetry(writeInput(at(200)));
    assert.equal(okResult.duplicate, false);
    assert.equal(okResult.entry.state, 'pending');
    assert.deepEqual(okResult.diskPressureRetry, { retries: 0, delaysMs: [] });
    assert.equal(zero.counts().total, 1);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});
