// V7 / SW-442/P1-04/R05 — bounded automatic retry for SQLITE_FULL (full disk)
// at the safe offline-outbox enqueue seam and the atomic prompt-create
// transaction. Closes evidence gap G-W436-1 (w436 disk_pressure
// bounded_retry_backoff was unevidenced).
//
// Every database here is a disposable temp SQLite file; full disk is simulated
// ONLY by `PRAGMA max_page_count = page_count` on that temp file. No host
// disk, partition, file, network, provider or worker is touched.
//
// Retry semantics under test:
//   attempt 1 ──SQLITE_FULL──> wait 1000 ms ──> attempt 2 ──SQLITE_FULL──>
//   wait 2000 ms ──> attempt 3 ──SQLITE_FULL──> terminal `outbox/storage-full`
//   (exhausted/escalated). Each failed transaction is rolled back: no partial
//   row, earlier checkpoint rows and their payload digests survive. When space
//   is restored (before an attempt, or during a retry wait) exactly one row is
//   enqueued; the same commandId/payload replay is idempotent and one effect
//   is acked exactly once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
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

const T0 = '2026-12-23T12:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const CHECKPOINT_ID = 'w442-disk-checkpoint';
const WRITE_ID = 'w442-disk-write';
const SCOPE_ID = 'w442-disk-scope';
const CHECKPOINT_PAYLOAD = { promptText: 'w442 durable checkpoint before SQLITE_FULL' };
const WRITE_PAYLOAD = { promptText: 'x'.repeat(16384) };

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function capAtCurrentPageCount(db) {
  const pageCount = db.prepare('PRAGMA page_count').get().page_count;
  db.exec(`PRAGMA max_page_count = ${pageCount}`);
  return pageCount;
}

function restoreCapacity(db) {
  db.exec('PRAGMA max_page_count = 100000');
}

test('offline outbox: SQLITE_FULL retries [1000,2000] then terminal outbox/storage-full; no partial row and the prior checkpoint survives', async (t) => {
  const dir = tempDir(t, 'shall-w442-outbox-');
  const dbPath = join(dir, 'outbox.db');
  let db = openStore(dbPath);
  try {
    let service = newService(db);
    service.enqueue(checkpointInput());
    const checkpointBefore = service.get(CHECKPOINT_ID);
    const expectedDigest = sha256(canonicalOutboxJson(CHECKPOINT_PAYLOAD));
    assert.equal(checkpointBefore.state, 'pending');
    assert.equal(checkpointBefore.payloadDigest, expectedDigest);

    // Reopen: the checkpoint is durable before pressure begins.
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    const pageCount = capAtCurrentPageCount(db);
    const rowsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c;
    const eventsBefore = db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c;

    // Sanity: this is a REAL SQLite storage-full error on the temp page-capped DB.
    let rawFullError = null;
    try {
      service.enqueue(writeInput());
    } catch (error) {
      rawFullError = error;
    }
    assert.ok(rawFullError, 'a page-capped temp DB must reject the large write');
    assert.equal(rawFullError.errcode, 13);
    assert.equal(rawFullError.errstr, 'database or disk is full');
    assert.equal(isOutboxStorageFullError(rawFullError), true);

    // Bounded automatic retry: two sleeps, then a terminal escalated error.
    const sleeps = [];
    let terminalError = null;
    try {
      await service.enqueueWithDiskPressureRetry(writeInput(), {
        sleep: async (ms) => { sleeps.push(ms); },
      });
    } catch (error) {
      terminalError = error;
    }
    assert.ok(terminalError, 'retry budget exhaustion must surface a terminal error');
    assert.ok(terminalError instanceof OutboxError);
    assert.equal(terminalError.code, 'outbox/storage-full');
    assert.deepEqual(sleeps, [1000, 2000]);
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
    assert.deepEqual(OUTBOX_DISK_PRESSURE_RETRY_DEFAULTS.delaysMs, [1000, 2000]);

    // No partial row, no extra events, prior checkpoint unchanged.
    assert.equal(service.get(WRITE_ID), null, 'every failed attempt must roll back with no row');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox').get().c, rowsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_events').get().c, eventsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_offline_outbox_attachments').get().c, 0);
    assert.equal(service.counts().total, 1);
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');
    assert.equal(service.get(CHECKPOINT_ID).payloadDigest, expectedDigest);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

    // Failures and retries leave the durable checkpoint readable after reopen.
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');
    assert.equal(service.get(CHECKPOINT_ID).payloadDigest, expectedDigest);
    assert.equal(service.get(WRITE_ID), null);
    assert.equal(pageCount > 0, true);

    // Capacity restored: the same operation now enqueues once and is acked once.
    restoreCapacity(db);
    const afterRestoreSleeps = [];
    const enqueued = await service.enqueueWithDiskPressureRetry(writeInput(at(200)), {
      sleep: async (ms) => { afterRestoreSleeps.push(ms); },
    });
    assert.deepEqual(afterRestoreSleeps, [], 'a successful write needs no retry wait');
    assert.deepEqual(enqueued.diskPressureRetry, { retries: 0, delaysMs: [] });
    assert.equal(enqueued.duplicate, false);
    assert.equal(enqueued.entry.state, 'pending');
    assert.equal(service.counts().total, 2);

    let effects = 0;
    const executor = {
      async execute() { effects += 1; return { status: 'acked', result: { ok: true } }; },
    };
    const checkpointResult = await service.dispatchNext({ now: at(200), executor });
    assert.equal(checkpointResult.commandId, CHECKPOINT_ID);
    assert.equal(checkpointResult.outcome, 'acked');
    const writeResult = await service.dispatchNext({ now: at(200), executor });
    assert.equal(writeResult.commandId, WRITE_ID);
    assert.equal(writeResult.outcome, 'acked');
    assert.equal(service.get(CHECKPOINT_ID).state, 'acked');
    assert.equal(service.get(WRITE_ID).state, 'acked');
    assert.equal(effects, 2);

    // Idempotent replay: same commandId + payload returns the identical acked
    // entry, no extra row, and dispatch has nothing left to execute.
    const settled = service.get(WRITE_ID);
    const replay = await service.enqueueWithDiskPressureRetry(writeInput(at(300)), { sleep: async () => {} });
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), JSON.stringify(settled));
    assert.equal(service.counts().total, 2);
    const idle = await service.dispatchNext({ now: at(300), executor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(effects, 2);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

test('offline outbox: space restored during a retry sleep enqueues the same commandId once, acks one effect, and replays idempotently', async (t) => {
  const dir = tempDir(t, 'shall-w442-restore-');
  const dbPath = join(dir, 'outbox.db');
  let db = openStore(dbPath);
  try {
    let service = newService(db);
    service.enqueue(checkpointInput());
    db.close();
    db = openStore(dbPath);
    service = newService(db);
    capAtCurrentPageCount(db);

    const sleeps = [];
    const result = await service.enqueueWithDiskPressureRetry(writeInput(), {
      sleep: async (ms) => {
        sleeps.push(ms);
        // External cleanup frees space while the retry waits.
        restoreCapacity(db);
      },
    });
    assert.deepEqual(sleeps, [1000], 'the first retry succeeds after space is restored');
    assert.deepEqual(result.diskPressureRetry, { retries: 1, delaysMs: [1000] });
    assert.equal(result.duplicate, false);
    assert.equal(result.entry.state, 'pending');
    assert.equal(service.counts().total, 2, 'exactly one row for the write');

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
    const replay = await service.enqueueWithDiskPressureRetry(writeInput(at(300)), { sleep: async () => {} });
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), JSON.stringify(ackedEntry));
    assert.equal(replay.diskPressureRetry.retries, 0);
    const idle = await service.dispatchNext({ now: at(300), executor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(effects, 2, 'replay must not apply a second effect');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

test('negative controls: an auto-reset retry budget and the old no-retry 507 both fail bounded_retry_backoff; the product fixture passes', async (t) => {
  const dir = tempDir(t, 'shall-w442-negative-');
  const dbPath = join(dir, 'outbox.db');
  const db = openStore(dbPath);
  try {
    const service = newService(db);
    service.enqueue(checkpointInput());
    capAtCurrentPageCount(db);

    // Product fixture (positive): bounded retries then an escalated terminal error.
    const productDelays = [];
    let productError = null;
    try {
      await service.enqueueWithDiskPressureRetry(writeInput(), {
        sleep: async (ms) => { productDelays.push(ms); },
      });
    } catch (error) {
      productError = error;
    }
    assert.ok(productError instanceof OutboxError);
    const positiveFacts = {
      retries: productError.details.retries,
      maxRetries: productError.details.maxRetries,
      delaysMs: productDelays,
      maxDelayMs: productError.details.maxDelayMs,
      exhausted: productError.details.exhausted,
      escalated: productError.details.escalated,
    };
    assert.deepEqual(positiveFacts, {
      retries: 2,
      maxRetries: 2,
      delaysMs: [1000, 2000],
      maxDelayMs: 2000,
      exhausted: true,
      escalated: true,
    });
    assert.equal(evaluateInvariant('bounded_retry_backoff', positiveFacts).ok, true);

    // Deliberately broken control 1: the caller ignores the terminal
    // outbox/storage-full, waits another 1000 ms and manually retries once
    // more, exceeding the configured retry budget of 2.
    const resetDelays = [...productDelays, 1000];
    let resetError = null;
    try { service.enqueue(writeInput()); } catch (error) { resetError = error; }
    assert.equal(resetError?.errcode, 13, 'the reset attempt really hits SQLITE_FULL again');
    const resetFacts = {
      retries: 3,
      maxRetries: 2,
      delaysMs: resetDelays,
      maxDelayMs: 2000,
      exhausted: false,
      escalated: false,
    };
    const resetCheck = evaluateInvariant('bounded_retry_backoff', resetFacts);
    assert.equal(resetCheck.ok, false);
    assert.match(resetCheck.failures.join(' '), /exceeds maxRetries/);

    // Deliberately broken control 2: the pre-fix behavior — one enqueue throws
    // SQLITE_FULL, the caller reports it as a terminal 507 without any retry
    // schedule and without escalation facts.
    let noRetryError = null;
    try { service.enqueue(writeInput()); } catch (error) { noRetryError = error; }
    assert.equal(noRetryError?.errcode, 13);
    const noRetryFacts = {
      retries: 0,
      maxRetries: 2,
      delaysMs: [],
      maxDelayMs: 2000,
      exhausted: true,
      escalated: false,
    };
    const noRetryCheck = evaluateInvariant('bounded_retry_backoff', noRetryFacts);
    assert.equal(noRetryCheck.ok, false);
    assert.match(noRetryCheck.failures.join(' '), /exhausted without escalation/);

    // Both broken controls leave the DB intact and the checkpoint pending.
    assert.equal(service.get(WRITE_ID), null);
    assert.equal(service.get(CHECKPOINT_ID).state, 'pending');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

test('offline outbox: invalid retry schedules are rejected; an empty schedule is terminal after one attempt; caller-owned transactions propagate SQLITE_FULL without retrying', async (t) => {
  const dir = tempDir(t, 'shall-w442-boundary-');
  const db = openStore(join(dir, 'outbox.db'));
  try {
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: [2000, 1000] } }),
      /non-decreasing/,
    );
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: [0] } }),
      /non-decreasing/,
    );
    assert.throws(
      () => new OfflineOutboxService(db, { diskPressureRetry: { delaysMs: 'now' } }),
      /non-decreasing/,
    );

    const zero = new OfflineOutboxService(db, {
      now: () => T0,
      retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 10000, maxAttempts: 3 },
      diskPressureRetry: { delaysMs: [] },
    });
    capAtCurrentPageCount(db);

    // Empty schedule: one attempt, no sleep, terminal error.
    const zeroSleeps = [];
    let zeroError = null;
    try {
      await zero.enqueueWithDiskPressureRetry(writeInput(), { sleep: async (ms) => { zeroSleeps.push(ms); } });
    } catch (error) { zeroError = error; }
    assert.equal(zeroError?.code, 'outbox/storage-full');
    assert.deepEqual(zeroSleeps, []);
    assert.equal(zeroError.details.retries, 0);
    assert.equal(zeroError.details.maxRetries, 0);
    assert.equal(zeroError.details.attempts, 1);
    assert.equal(zeroError.details.maxDelayMs, 0);
    assert.equal(zeroError.details.exhausted, true);
    assert.equal(zeroError.details.escalated, true);

    // A caller-owned transaction is not a safe retry seam: the raw SQLite
    // error propagates, no sleep happens and the caller controls rollback.
    const nestedSleeps = [];
    db.exec('BEGIN IMMEDIATE');
    let nestedError = null;
    try {
      await zero.enqueueWithDiskPressureRetry(writeInput(), { sleep: async (ms) => { nestedSleeps.push(ms); } });
    } catch (error) { nestedError = error; }
    try { db.exec('ROLLBACK'); } catch { /* SQLite may already have aborted the transaction on SQLITE_FULL */ }
    assert.equal(nestedError?.errcode, 13);
    assert.equal(nestedError?.code, 'ERR_SQLITE_ERROR');
    assert.equal(nestedError instanceof OutboxError, false);
    assert.deepEqual(nestedSleeps, []);
    assert.equal(zero.get(WRITE_ID), null);

    // Restored capacity: the zero-retry policy now enqueues normally.
    restoreCapacity(db);
    const okResult = await zero.enqueueWithDiskPressureRetry(writeInput(at(200)));
    assert.equal(okResult.duplicate, false);
    assert.equal(okResult.entry.state, 'pending');
    assert.deepEqual(okResult.diskPressureRetry, { retries: 0, delaysMs: [] });
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});

/* ------------------------------------------------------------------ */
/* promptQueueOperations: atomic createPrompt under SQLITE_FULL       */
/* ------------------------------------------------------------------ */

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

function closeRuntime(ctx) {
  try { ctx?.runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

test('promptQueueOperations: createPrompt retries SQLITE_FULL [1000,2000] then returns 507 storage/full with retry facts; no partial rows; restored-capacity retry with the same Idempotency-Key creates exactly one prompt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w442-prompt-'));
  const runtime = createApp({
    dbPath: join(dir, 'v7.db'),
    dataDir: dir,
    autoStartScheduler: false,
    proactiveScanIntervalMs: 0,
    scheduleTickMs: 0,
    v7WatchdogTickMs: 0,
  });
  const ctx = { runtime, dir };
  t.after(() => closeRuntime(ctx));
  const { app, db } = runtime;
  try {
    const workspaces = await request(app, 'GET', '/api/v1/workspaces');
    assert.equal(workspaces.status, 200, workspaces.text);
    const workspaceId = workspaces.body.workspaces[0].id;
    const createdProject = await request(app, 'POST', '/api/v1/projects', { name: 'W442 Disk Retry Project', workspaceId });
    assert.equal(createdProject.status, 201, createdProject.text);
    const projectId = createdProject.body.project.id;
    const count = (table) => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;

    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    let restored = false;
    try {
      const promptsBefore = count('prompt_runs');
      const conversationsBefore = count('conversations');
      assert.equal(promptsBefore, 0);
      assert.equal(conversationsBefore, 0);
      capAtCurrentPageCount(db);

      const bigPrompt = `w442-disk-full-${'x'.repeat(1024 * 1024)}`;
      const idempotencyKey = 'w442-disk-prompt-key';
      const failed = await request(app, 'POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      assert.equal(failed.status, 507, failed.text.slice(0, 300));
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
      assert.equal(count('prompt_runs'), promptsBefore, 'no prompt row may persist after all failed attempts');
      assert.equal(count('conversations'), conversationsBefore, 'no orphan conversation row may persist');
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, db.prepare('PRAGMA page_count').get().page_count);

      // Restore capacity and retry the SAME request (same Idempotency-Key /
      // prompt text). It must create exactly one prompt and one conversation.
      restoreCapacity(db);
      restored = true;
      const recovered = await request(app, 'POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      assert.equal(recovered.status, 201, recovered.text.slice(0, 300));
      assert.equal(recovered.body?.idempotent, undefined);
      assert.equal(count('prompt_runs'), promptsBefore + 1);
      assert.equal(count('conversations'), conversationsBefore + 1);
      const stored = db.prepare('SELECT id, conversation_id, status FROM prompt_runs WHERE id = ?').get(recovered.body.id);
      assert.ok(stored, 'the recovered prompt row exists');
      assert.equal(stored.conversation_id, recovered.body.conversationId);

      // Replay of the same Idempotency-Key + text returns the existing prompt
      // (200 idempotent) and writes no additional rows.
      const replay = await request(app, 'POST', '/api/v1/prompts',
        { projectId, promptText: bigPrompt }, { 'idempotency-key': idempotencyKey });
      assert.equal(replay.status, 200, replay.text.slice(0, 300));
      assert.equal(replay.body?.idempotent, true);
      assert.equal(replay.body.id, recovered.body.id);
      assert.equal(count('prompt_runs'), promptsBefore + 1);
      assert.equal(count('conversations'), conversationsBefore + 1);
      assert.equal(
        db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(metadata_json, '$.commandId') = ?").get(idempotencyKey).c,
        1,
      );
    } finally {
      if (!restored) {
        try { db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`); } catch { /* best effort */ }
      }
    }
  } finally {
    closeRuntime(ctx);
  }
});
