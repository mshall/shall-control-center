// V6.4 O01 — offline outbox: deterministic simulation on REAL temp SQLite.
//
// Every test uses a fresh temp-db file via @shall/shall-store openStore (no
// mocks of the store). The clock is a mutable ISO string owned by the test and
// every executor is an in-memory fake: no network, timers or real auth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '@shall/shall-store';
import {
  OfflineOutboxService,
  OutboxError,
  classifyOutboxError,
  outboxBackoffDelay,
  redactOutboxText,
  assertOutboxTransition,
  canonicalOutboxJson,
  OUTBOX_AUTH_PAUSE_REASONS,
  OUTBOX_MAX_COMMAND_ID_LENGTH,
  OUTBOX_PAUSE_REASONS,
  OUTBOX_RESOLUTION_ACTIONS,
  OUTBOX_SCOPE_TYPES,
  OUTBOX_STATES,
  OUTBOX_TABLES,
  OUTBOX_TRANSITIONS,
} from '../src/offlineOutbox.js';

const T0 = '2026-12-22T09:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const sha = (text) => createHash('sha256').update(text).digest('hex');
// Synthetic credential-shaped fixtures are assembled at runtime so the repo secret scanner sees no literal key.
const syntheticSecret = (suffix = 'x') => ['sk', 'synthetic', 'proj', suffix.repeat(24)].join('-');

const base = (overrides = {}) => ({
  commandId: 'cmd_1',
  kind: 'prompt.create',
  scopeType: 'project',
  scopeId: 'proj_1',
  payload: { promptText: 'Ship the offline outbox' },
  ...overrides,
});

function openService(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-offline-outbox-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(join(dir, 'outbox.db'));
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const clock = { value: T0 };
  const service = new OfflineOutboxService(db, { now: () => clock.value, ...options });
  return { service, db, clock, dir };
}

/** Fake executor that records every call; handlers stay per-test. */
function executor(handlers = {}) {
  const calls = { execute: [], queryStatus: [], uploadAttachment: [] };
  const ex = {
    calls,
    async execute(entry, ctx) {
      calls.execute.push({ commandId: entry.commandId, entry, ctx });
      if (handlers.execute) return handlers.execute(entry, ctx, calls);
      return { status: 'acked', result: { ok: true } };
    },
  };
  if (handlers.queryStatus) {
    ex.queryStatus = async (entry, ctx) => {
      calls.queryStatus.push({ commandId: entry.commandId, entry, ctx });
      return handlers.queryStatus(entry, ctx, calls);
    };
  }
  if (handlers.uploadAttachment) {
    ex.uploadAttachment = async (attachment, entry, ctx) => {
      calls.uploadAttachment.push({ attachmentId: attachment.attachmentId, attachment, entry, ctx });
      return handlers.uploadAttachment(attachment, entry, ctx, calls);
    };
  }
  return ex;
}

const expectCode = (fn, code) => assert.throws(fn, (error) => error instanceof OutboxError && error.code === code);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

// ---------------------------------------------------------------------------
// Enqueue / serialization / validation
// ---------------------------------------------------------------------------

test('enqueue persists one pending entry, is idempotent by commandId + fingerprint, and rejects reuse for a different action', (t) => {
  const { service } = openService(t);
  const payload = { z: 1, a: { y: 2, x: 1 } };
  const first = service.enqueue(base({ payload }));
  assert.equal(first.duplicate, false);
  assert.equal(first.entry.commandId, 'cmd_1');
  assert.equal(first.entry.state, 'pending');
  assert.equal(first.entry.attempts, 0);
  assert.equal(first.entry.maxAttempts, 5);
  assert.equal(first.entry.createdAt, T0);
  assert.equal(first.entry.nextAttemptAt, T0);
  assert.equal(first.entry.needsReconcile, false);
  assert.equal(first.entry.payloadDigest, sha(canonicalOutboxJson(payload)));
  assert.equal('payload' in first.entry, false, 'payload text is omitted from the default view');

  // Same commandId and same canonical action (different key insertion order) → replay, no new row.
  const again = service.enqueue(base({ payload: { a: { x: 1, y: 2 }, z: 1 } }));
  assert.equal(again.duplicate, true);
  assert.equal(again.entry.commandId, 'cmd_1');
  assert.equal(service.counts().total, 1);
  assert.deepEqual(service.events({ commandId: 'cmd_1' }).map((e) => e.outcome), ['enqueued']);

  // Same commandId for a different action → hard conflict, nothing overwritten.
  expectCode(() => service.enqueue(base({ payload: { promptText: 'a different prompt' } })), 'outbox/command-id-conflict');
  expectCode(() => service.enqueue(base({ scopeId: 'proj_other' })), 'outbox/command-id-conflict');
  assert.equal(service.get('cmd_1').state, 'pending');

  // Same action under a new commandId is an independent entry.
  const other = service.enqueue(base({ commandId: 'cmd_2' }));
  assert.equal(other.duplicate, false);
  assert.equal(service.counts().total, 2);

  // includePayload opt-in returns the parsed payload (also on replay).
  const replayWithPayload = service.enqueue(base({ payload, includePayload: true }));
  assert.equal(replayWithPayload.duplicate, true);
  assert.deepEqual(replayWithPayload.entry.payload, payload);

  // Different scopeType for the same action text is still part of the fingerprint.
  expectCode(() => service.enqueue(base({ scopeType: 'conversation' })), 'outbox/command-id-conflict');
  assert.deepEqual([...OUTBOX_SCOPE_TYPES], ['project', 'conversation']);
});

test('commandId validation mirrors the prompt-queue idempotency contract (1..160 chars)', (t) => {
  const { service } = openService(t);
  assert.equal(OUTBOX_MAX_COMMAND_ID_LENGTH, 160);
  const max = 'c'.repeat(160);
  assert.equal(service.enqueue(base({ commandId: max })).entry.commandId, max);
  expectCode(() => service.enqueue(base({ commandId: 'c'.repeat(161) })), 'outbox/invalid-command-id');
  for (const bad of ['', '   ', null, undefined, 42, 'bad\nid', { id: 'x' }]) {
    expectCode(() => service.enqueue(base({ commandId: bad })), 'outbox/invalid-command-id');
  }
  assert.equal(service.counts().total, 1);
});

test('enqueue rejects non-JSON, circular, non-object and oversized payloads without writing a row', (t) => {
  const { service } = openService(t);
  expectCode(() => service.enqueue(base({ payload: { a: undefined } })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { a: NaN } })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { a: Infinity } })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { a: 10n } })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { a: () => 1 } })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { when: new Date() } })), 'outbox/invalid-payload');
  const circular = {}; circular.self = circular;
  expectCode(() => service.enqueue(base({ payload: circular })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: [] })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: null })), 'outbox/invalid-payload');
  expectCode(() => service.enqueue(base({ payload: { text: 'x'.repeat(65 * 1024) } })), 'outbox/payload-too-large');
  expectCode(() => service.enqueue(null), 'outbox/invalid-input');
  assert.deepEqual(service.counts(), { pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0, total: 0 });

  // canonical JSON rejects prototype-polluting keys.
  expectCode(() => canonicalOutboxJson(JSON.parse('{"__proto__":{"x":1}}')), 'outbox/invalid-payload');
});

test('credential-shaped payload keys and values are rejected and the secret never appears in the error', (t) => {
  const { service } = openService(t);
  const secret = syntheticSecret();
  let caught = null;
  try { service.enqueue(base({ payload: { note: 'x', apiKey: secret } })); } catch (error) { caught = error; }
  assert.equal(caught.code, 'outbox/secret-rejected');
  assert.ok(caught.message.includes('apiKey'));
  assert.equal(JSON.stringify({ message: caught.message, details: caught.details }).includes(secret), false);

  const bearerValue = 'a'.repeat(40);
  let second = null;
  try { service.enqueue(base({ commandId: 'cmd_2', payload: { promptText: `use Bearer ${bearerValue} today` } })); } catch (error) { second = error; }
  assert.equal(second.code, 'outbox/secret-rejected');
  assert.equal(JSON.stringify({ message: second.message, details: second.details }).includes(bearerValue), false);
  assert.equal(second.details.path, '$.promptText');

  // Nested credential-shaped key and a JWT-like value.
  expectCode(() => service.enqueue(base({ commandId: 'cmd_3', payload: { nested: { refreshToken: 'abc' } } })), 'outbox/secret-rejected');
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz';
  expectCode(() => service.enqueue(base({ commandId: 'cmd_4', payload: { promptText: `jwt ${jwt}` } })), 'outbox/secret-rejected');
  expectCode(() => service.enqueue(base({ commandId: 'cmd_5', payload: { promptText: 'see https://x.invalid/?access_token=abcdefgh12345678' } })), 'outbox/secret-rejected');
  // Ordinary prompt text mentioning the word "token" is not credential-shaped.
  const harmless = service.enqueue(base({ commandId: 'cmd_ok', payload: { promptText: 'Please rotate the token on Friday', tokenCount: 3 } }));
  assert.equal(harmless.duplicate, false);
  assert.equal(service.counts().total, 1);
});

test('validates scope, kind, attachment descriptors, filters and attempt bounds', (t) => {
  const { service } = openService(t);
  const digest = sha('hello');
  const good = service.enqueue(base({
    commandId: 'cmd_att',
    attachments: [{ attachmentId: 'att_1', sizeBytes: 5, sha256: digest.toUpperCase() }],
    maxAttempts: 3,
  }));
  assert.equal(good.entry.attachments.length, 1);
  assert.equal(good.entry.attachments[0].state, 'pending');
  assert.equal(good.entry.attachments[0].sha256, digest);
  assert.equal(good.entry.maxAttempts, 3);

  expectCode(() => service.enqueue(base({ commandId: 'x1', scopeType: 'workspace' })), 'outbox/invalid-scope');
  expectCode(() => service.enqueue(base({ commandId: 'x2', kind: 'Prompt create' })), 'outbox/invalid-input');
  expectCode(() => service.enqueue(base({ commandId: 'x3', scopeId: '' })), 'outbox/invalid-input');
  expectCode(() => service.enqueue(base({ commandId: 'x4', maxAttempts: 0 })), 'outbox/invalid-input');
  expectCode(() => service.enqueue(base({ commandId: 'x5', maxAttempts: 21 })), 'outbox/invalid-input');
  expectCode(() => service.enqueue(base({ commandId: 'x6', attachments: 'nope' })), 'outbox/invalid-attachments');
  expectCode(() => service.enqueue(base({ commandId: 'x7', attachments: [{ attachmentId: 'a', sizeBytes: 0, sha256: digest }] })), 'outbox/invalid-attachments');
  expectCode(() => service.enqueue(base({ commandId: 'x8', attachments: [{ attachmentId: 'a', sizeBytes: 1.5, sha256: digest }] })), 'outbox/invalid-attachments');
  expectCode(() => service.enqueue(base({ commandId: 'x9', attachments: [{ attachmentId: 'a', sizeBytes: 5, sha256: 'abc' }] })), 'outbox/invalid-attachments');
  expectCode(() => service.enqueue(base({ commandId: 'x10', attachments: [{ attachmentId: 'a', sizeBytes: 5, sha256: digest }, { attachmentId: 'a', sizeBytes: 6, sha256: digest }] })), 'outbox/invalid-attachments');
  expectCode(() => service.enqueue(base({
    commandId: 'x11',
    attachments: Array.from({ length: 33 }, (_, i) => ({ attachmentId: `a_${i}`, sizeBytes: 1, sha256: digest })),
  })), 'outbox/invalid-attachments');

  expectCode(() => service.list({ limit: 0 }), 'outbox/invalid-input');
  expectCode(() => service.list({ limit: 501 }), 'outbox/invalid-input');
  expectCode(() => service.list({ state: 'done' }), 'outbox/invalid-input');
  expectCode(() => service.list({ order: 'sideways' }), 'outbox/invalid-input');
  assert.equal(service.counts().total, 1);
});

// ---------------------------------------------------------------------------
// State machine, ack, ordering
// ---------------------------------------------------------------------------

test('state transitions are explicit and user actions are only accepted where meaningful', (t) => {
  assert.equal(OUTBOX_TRANSITIONS.acked.length, 0);
  assert.deepEqual([...OUTBOX_STATES], ['pending', 'inflight', 'acked', 'failed', 'conflict']);
  assert.doesNotThrow(() => assertOutboxTransition('pending', 'inflight'));
  assert.doesNotThrow(() => assertOutboxTransition('inflight', 'acked'));
  assert.doesNotThrow(() => assertOutboxTransition('conflict', 'pending'));
  assert.doesNotThrow(() => assertOutboxTransition('failed', 'failed'));
  for (const [from, to] of [['acked', 'pending'], ['acked', 'acked'], ['inflight', 'inflight'], ['conflict', 'inflight'], ['failed', 'acked']]) {
    assert.throws(() => assertOutboxTransition(from, to), (error) => error.code === 'outbox/invalid-transition');
  }
  assert.equal(OUTBOX_RESOLUTION_ACTIONS.length, 3);
  assert.ok(OUTBOX_PAUSE_REASONS.includes('session_expired'));
  assert.ok(OUTBOX_AUTH_PAUSE_REASONS.includes('revoked'));

  const { service } = openService(t);
  for (const name of OUTBOX_TABLES) {
    assert.ok(service.db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name), `${name} exists`);
  }
  service.enqueue(base());
  expectCode(() => service.resolve({ commandId: 'cmd_1', action: 'retry', now: T0 }), 'outbox/not-resolvable');
  expectCode(() => service.resolve({ commandId: 'cmd_1', action: 'bogus', now: T0 }), 'outbox/invalid-resolution');
  expectCode(() => service.resolve({ commandId: 'missing', action: 'retry', now: T0 }), 'outbox/not-found');
  assert.equal(service.get('cmd_1').state, 'pending');
});

test('dispatchNext acks once, records the result, and repeated calls are no-ops', async (t) => {
  const { service } = openService(t);
  const ex = executor();
  service.enqueue(base());

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.dispatched, true);
  assert.equal(first.outcome, 'acked');
  assert.equal(first.commandId, 'cmd_1');
  assert.equal(first.entry.state, 'acked');
  assert.deepEqual(first.entry.result, { ok: true });
  assert.equal(first.entry.attempts, 1);
  assert.equal(first.entry.ackedAt, T0);
  assert.equal(first.entry.needsReconcile, false);
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.execute[0].ctx.attempt, 1);
  assert.equal(ex.calls.execute[0].entry.payload.promptText, 'Ship the offline outbox');
  assert.equal(JSON.stringify(ex.calls.execute[0].entry).includes('lease'), false, 'executor never sees the lease token');

  const second = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(second.dispatched, false);
  assert.equal(second.reason, 'idle');
  assert.equal(ex.calls.execute.length, 1);
  assert.deepEqual(service.events({ commandId: 'cmd_1' }).map((e) => e.outcome), ['enqueued', 'claimed', 'acked']);

  const replay = service.enqueue(base());
  assert.equal(replay.duplicate, true);
  assert.equal(replay.entry.state, 'acked');
  assert.equal(service.counts().total, 1);

  service.enqueue(base({ commandId: 'cmd_2' }));
  const third = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(third.commandId, 'cmd_2');
  assert.equal(third.outcome, 'acked');

  // Without an executor a non-paused outbox reports the missing dependency.
  assert.equal((await service.dispatchNext({ now: T0 })).reason, 'executor_missing');
});

test('per-scope ordering holds later entries behind a retrying head while other scopes proceed', async (t) => {
  const { service } = openService(t);
  const seen = [];
  let failFirst = true;
  const ex = executor({
    execute(entry) {
      seen.push(entry.commandId);
      if (entry.commandId === 'p1_a' && failFirst) {
        failFirst = false;
        throw Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
      }
      return { status: 'acked', result: { id: entry.commandId } };
    },
    queryStatus(entry) {
      seen.push(`status:${entry.commandId}`);
      return { status: 'not_found' };
    },
  });
  service.enqueue(base({ commandId: 'p1_a' }));
  service.enqueue(base({ commandId: 'p1_b' }));
  service.enqueue(base({ commandId: 'p2_a', scopeId: 'proj_2' }));
  service.enqueue(base({ commandId: 'conv_a', scopeType: 'conversation', scopeId: 'proj_1' }));

  const first = await service.flush({ now: T0, executor: ex });
  assert.equal(first.stopped, 'blocked');
  assert.equal(service.get('p1_a').state, 'pending');
  assert.equal(service.get('p1_a').needsReconcile, true, 'a thrown execute error is ambiguous');
  assert.equal(service.get('p1_a').attempts, 1);
  assert.equal(service.get('p1_a').nextAttemptAt, at(1000));
  assert.equal(service.get('p1_b').state, 'pending');
  assert.equal(service.get('p1_b').attempts, 0, 'the blocked entry was never called');
  assert.equal(service.get('p2_a').state, 'acked');
  assert.equal(service.get('conv_a').state, 'acked');
  assert.deepEqual(seen, ['p1_a', 'p2_a', 'conv_a']);

  // Before the retry time the head is not due; the blocked entry still must not overtake it.
  const early = await service.dispatchNext({ now: at(999), executor: ex });
  assert.equal(early.dispatched, false);
  assert.equal(service.get('p1_b').state, 'pending');
  assert.equal(ex.calls.execute.length, 3);

  // At retry time: status query first (ambiguous outcome), not_found → same commandId is executed again, then p1_b.
  const second = await service.flush({ now: at(1000), executor: ex });
  assert.equal(second.stopped, 'idle');
  assert.equal(service.get('p1_a').state, 'acked');
  assert.equal(service.get('p1_b').state, 'acked');
  assert.deepEqual(seen.slice(3), ['status:p1_a', 'p1_a', 'p1_b']);
  assert.deepEqual(ex.calls.execute.filter((c) => c.commandId === 'p1_a').map((c) => c.ctx.attempt), [1, 2]);
  assert.equal(ex.calls.queryStatus.length, 1);

  // Scope type matters: a conversation named like the project does not share the queue.
  assert.equal(service.get('conv_a').state, 'acked');
});

test('conflict is user-visible, blocks its scope, and accept_remote unblocks the next entry', async (t) => {
  const { service } = openService(t);
  const ex = executor({
    execute(entry) {
      if (entry.commandId === 'c1') {
        return { status: 'conflict', conflict: { code: 'revision_conflict', message: 'The server has a newer revision.' } };
      }
      return { status: 'acked', result: { id: 'ok' } };
    },
  });
  service.enqueue(base({ commandId: 'c1' }));
  service.enqueue(base({ commandId: 'c2' }));

  const flushed = await service.flush({ now: T0, executor: ex });
  assert.equal(flushed.stopped, 'blocked');
  const c1 = service.get('c1');
  assert.equal(c1.state, 'conflict');
  assert.equal(c1.conflict.code, 'revision_conflict');
  assert.equal(c1.conflict.message, 'The server has a newer revision.');
  assert.deepEqual(c1.conflict.resolutionOptions, [...OUTBOX_RESOLUTION_ACTIONS]);
  assert.equal(c1.needsReconcile, false);
  assert.equal(service.get('c2').state, 'pending');
  assert.equal(service.get('c2').attempts, 0);
  assert.equal(service.conflicts().length, 1);
  assert.equal(service.conflicts()[0].commandId, 'c1');
  assert.equal(service.counts().conflict, 1);

  const blocked = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'blocked');
  assert.equal(ex.calls.execute.length, 1);

  expectCode(() => service.resolve({ commandId: 'c1', action: 'nonsense', now: T0 }), 'outbox/invalid-resolution');
  const accepted = service.resolve({ commandId: 'c1', action: 'accept_remote', now: T0 });
  assert.equal(accepted.state, 'acked');
  assert.equal(accepted.resolution, 'accepted_remote');
  assert.equal(accepted.ackedAt, T0);
  assert.equal(accepted.resolvedAt, T0);
  assert.equal(service.conflicts().length, 0);

  const next = await service.flush({ now: T0, executor: ex });
  assert.equal(next.stopped, 'idle');
  assert.equal(service.get('c2').state, 'acked');
  assert.equal(ex.calls.execute.length, 2);

  expectCode(() => service.resolve({ commandId: 'c1', action: 'retry', now: T0 }), 'outbox/already-resolved');
  assert.ok(service.events({ commandId: 'c1' }).some((e) => e.outcome === 'accepted_remote'));
});

test('conflict retry re-executes with the same commandId; discard releases the scope', async (t) => {
  const { service } = openService(t);
  let conflict = true;
  const ex = executor({
    execute(entry) {
      if (entry.commandId === 'c1' && conflict) return { status: 'conflict', conflict: { code: 'revision_conflict' } };
      return { status: 'acked', result: { id: entry.commandId } };
    },
  });
  service.enqueue(base({ commandId: 'c1' }));
  service.enqueue(base({ commandId: 'c2' }));
  await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(service.get('c1').state, 'conflict');

  conflict = false;
  const retried = service.resolve({ commandId: 'c1', action: 'retry', now: T0 });
  assert.equal(retried.state, 'pending');
  assert.equal(retried.attempts, 0);
  assert.equal(retried.conflict, null);
  assert.equal(retried.lastErrorCode, null);
  await service.flush({ now: T0, executor: ex });
  assert.equal(service.get('c1').state, 'acked');
  assert.equal(service.get('c2').state, 'acked');
  assert.deepEqual(ex.calls.execute.filter((c) => c.commandId === 'c1').map((c) => c.ctx.attempt), [1, 1]);
  assert.equal(ex.calls.execute.filter((c) => c.commandId === 'c1').length, 2);

  // discard path on a fresh service
  const second = openService(t);
  const ex2 = executor({
    execute(entry) {
      if (entry.commandId === 'd1') return { status: 'conflict', conflict: { code: 'revision_conflict' } };
      return { status: 'acked', result: { ok: true } };
    },
  });
  second.service.enqueue(base({ commandId: 'd1' }));
  second.service.enqueue(base({ commandId: 'd2' }));
  await second.service.dispatchNext({ now: T0, executor: ex2 });
  const discarded = second.service.resolve({ commandId: 'd1', action: 'discard', now: T0 });
  assert.equal(discarded.state, 'failed');
  assert.equal(discarded.resolution, 'discarded');
  assert.equal(discarded.resolvedAt, T0);
  await second.service.flush({ now: T0, executor: ex2 });
  assert.equal(second.service.get('d2').state, 'acked');
  expectCode(() => second.service.resolve({ commandId: 'd1', action: 'accept_remote', now: T0 }), 'outbox/already-resolved');
});

test('retryable failures are bounded by maxAttempts, then failed blocks the scope until user retry resets the budget', async (t) => {
  const { service } = openService(t);
  let fail = true;
  const ex = executor({
    execute(entry) {
      if (entry.commandId === 'c1' && fail) throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
      return { status: 'acked', result: { id: entry.commandId } };
    },
    queryStatus() { return { status: 'not_found' }; },
  });
  service.enqueue(base({ commandId: 'c1', maxAttempts: 2 }));
  service.enqueue(base({ commandId: 'c2' }));

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'retry');
  assert.equal(service.get('c1').attempts, 1);
  assert.equal(service.get('c1').needsReconcile, true);
  assert.equal(service.get('c1').nextAttemptAt, at(1000));
  assert.equal(service.get('c2').state, 'pending');

  const second = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(second.outcome, 'failed');
  const failed = service.get('c1');
  assert.equal(failed.state, 'failed');
  assert.equal(failed.attempts, 2);
  assert.equal(failed.lastErrorCode, 'ECONNREFUSED');
  assert.equal(failed.needsReconcile, false);

  const blocked = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'blocked');
  assert.equal(ex.calls.execute.length, 2, 'c2 was not called while c1 is failed');

  expectCode(() => service.resolve({ commandId: 'c1', action: 'accept_remote', now: at(2000) }), 'outbox/invalid-resolution');
  fail = false;
  const retried = service.resolve({ commandId: 'c1', action: 'retry', now: at(2000) });
  assert.equal(retried.state, 'pending');
  assert.equal(retried.attempts, 0);
  assert.equal(retried.lastErrorCode, null);
  assert.equal(retried.needsReconcile, false);

  const flushed = await service.flush({ now: at(2000), executor: ex });
  assert.equal(flushed.stopped, 'idle');
  assert.equal(service.get('c1').state, 'acked');
  assert.equal(service.get('c2').state, 'acked');
  assert.deepEqual(ex.calls.queryStatus.map((c) => c.commandId), ['c1']);
  assert.deepEqual(
    ex.calls.execute.filter((c) => c.commandId === 'c1').map((c) => c.ctx.attempt),
    [1, 2, 1],
    'user retry starts a fresh attempt budget',
  );
});

test('discarding a failed head unblocks the next entry without re-executing it', async (t) => {
  const { service } = openService(t);
  const ex = executor({
    execute(entry) {
      if (entry.commandId === 'f1') return { status: 'failed', error: { code: 'invalid_prompt' } };
      return { status: 'acked', result: { ok: true } };
    },
  });
  service.enqueue(base({ commandId: 'f1' }));
  service.enqueue(base({ commandId: 'f2' }));
  await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(service.get('f1').state, 'failed');
  assert.equal(service.get('f1').attempts, 1, 'a permanent failure is terminal on its first attempt');
  assert.equal(service.get('f1').lastErrorCode, 'invalid_prompt');
  assert.equal(service.get('f2').state, 'pending');

  const discarded = service.resolve({ commandId: 'f1', action: 'discard', now: T0 });
  assert.equal(discarded.state, 'failed');
  assert.equal(discarded.resolution, 'discarded');
  assert.equal(discarded.nextAttemptAt, null);
  await service.flush({ now: T0, executor: ex });
  assert.equal(service.get('f2').state, 'acked');
  assert.equal(ex.calls.execute.filter((c) => c.commandId === 'f1').length, 1);
});

test('backoff is deterministic exponential, capped by maxDelayMs, and retryAfterMs only extends it', async (t) => {
  assert.equal(outboxBackoffDelay(1), 1000);
  assert.equal(outboxBackoffDelay(2), 2000);
  assert.equal(outboxBackoffDelay(3), 4000);
  assert.equal(outboxBackoffDelay(10, { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000 }), 5000);
  assert.equal(outboxBackoffDelay(0, { baseDelayMs: 100, factor: 3, maxDelayMs: 100000 }), 100);
  assert.equal(outboxBackoffDelay(3, { baseDelayMs: 100, factor: 3, maxDelayMs: 100000 }), 900);

  const { service } = openService(t, { retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 5000, maxAttempts: 6 } });
  const times = [];
  const ex = executor({
    execute(entry, ctx) { times.push(ctx.now); throw Object.assign(new Error('offline'), { code: 'ECONNRESET' }); },
    queryStatus() { return { status: 'not_found' }; },
  });
  service.enqueue(base({ commandId: 'c1' }));
  const delays = [1000, 2000, 4000, 5000, 5000];
  let now = T0;
  for (let i = 0; i < 5; i += 1) {
    const result = await service.dispatchNext({ now, executor: ex });
    assert.equal(result.outcome, 'retry');
    assert.equal(service.get('c1').attempts, i + 1);
    assert.equal(service.get('c1').nextAttemptAt, new Date(Date.parse(now) + delays[i]).toISOString());
    const early = await service.dispatchNext({ now: new Date(Date.parse(service.get('c1').nextAttemptAt) - 1).toISOString(), executor: ex });
    assert.equal(early.dispatched, false);
    now = service.get('c1').nextAttemptAt;
  }
  const final = await service.dispatchNext({ now, executor: ex });
  assert.equal(final.outcome, 'failed');
  assert.equal(service.get('c1').state, 'failed');
  assert.equal(service.get('c1').attempts, 6);
  assert.equal(times.length, 6);

  // retryAfterMs may extend, never shorten; huge hints are capped by maxDelayMs.
  const { service: hinted } = openService(t, { retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 10000 } });
  let hint = 4000;
  const hintExecutor = executor({
    execute() { return { status: 'retry', error: { code: 'rate_limited' }, retryAfterMs: hint }; },
  });
  hinted.enqueue(base({ commandId: 'r1' }));
  let result = await hinted.dispatchNext({ now: T0, executor: hintExecutor });
  assert.equal(result.outcome, 'retry');
  assert.equal(hinted.get('r1').nextAttemptAt, at(4000));
  hint = 999999;
  await hinted.dispatchNext({ now: at(4000), executor: hintExecutor });
  assert.equal(hinted.get('r1').nextAttemptAt, at(4000 + 10000));
  hint = 1;
  await hinted.dispatchNext({ now: at(14000), executor: hintExecutor });
  assert.equal(hinted.get('r1').nextAttemptAt, at(14000 + 4000), 'attempt 3 backoff is 4000; a tiny hint does not shorten it');
});

// ---------------------------------------------------------------------------
// Ambiguous outcomes / reconnect reconciliation
// ---------------------------------------------------------------------------

test('an inflight entry whose lease expires is reclaimed; a late result is dropped and status query acks without re-execute', async (t) => {
  const { service } = openService(t, { leaseMs: 30_000 });
  const gate = deferred();
  let effects = 0;
  const ex = executor({
    execute() { effects += 1; return gate.promise; },
    queryStatus() { return { status: 'acked', result: { id: 'remote_1', recovered: true } }; },
  });
  service.enqueue(base({ commandId: 'c1' }));
  const inFlight = service.dispatchNext({ now: T0, executor: ex });
  while (ex.calls.execute.length === 0) await tick();

  assert.equal(service.get('c1').state, 'inflight');
  assert.equal(service.get('c1').attempts, 1);
  assert.equal(service.get('c1').ackedAt, null);
  // The lease is still live just before its expiry.
  assert.equal(service.recoverInflight({ now: at(29_999) }).recovered, 0);
  const recovered = service.recoverInflight({ now: at(30_000) });
  assert.deepEqual(recovered.commandIds, ['c1']);
  assert.equal(recovered.recovered, 1);
  const mid = service.get('c1');
  assert.equal(mid.state, 'pending');
  assert.equal(mid.needsReconcile, true);
  assert.equal(mid.attempts, 1);
  assert.equal(mid.lastErrorCode, 'lease_expired');
  assert.equal(mid.nextAttemptAt, at(30_000));
  assert.equal(service.recoverInflight({ now: at(30_000) }).recovered, 0, 'recovery is idempotent');
  assert.equal(ex.calls.queryStatus.length, 0);

  // The original sender wakes up after the lease was stolen. Its acked result must NOT overwrite the recovered row.
  gate.resolve({ status: 'acked', result: { id: 'stale' } });
  const late = await inFlight;
  assert.equal(late.outcome, 'lease_lost');
  assert.equal(service.get('c1').state, 'pending');
  assert.equal(service.get('c1').result, null);
  assert.equal(service.get('c1').needsReconcile, true);

  // Reconnect: status query says the receiver already applied the effect.
  const reconciled = await service.dispatchNext({ now: at(30_000), executor: ex });
  assert.equal(reconciled.outcome, 'reconciled_acked');
  const done = service.get('c1');
  assert.equal(done.state, 'acked');
  assert.deepEqual(done.result, { id: 'remote_1', recovered: true });
  assert.equal(done.needsReconcile, false);
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.queryStatus.length, 1);
  assert.equal(effects, 1, 'no duplicate execute/side effect');
  assert.deepEqual(service.events({ commandId: 'c1' }).map((e) => e.outcome), ['enqueued', 'claimed', 'lease_expired', 'reconciled_acked']);
});

test('ambiguous execute errors always reconcile by status query; pending polls wait and acked ends without re-execute', async (t) => {
  const { service } = openService(t);
  const ledger = new Map();
  const effects = [];
  let polls = 0;
  let failFirst = true;
  const ex = executor({
    execute(entry) {
      if (!ledger.has(entry.commandId)) {
        const row = { id: `pr_${effects.length + 1}`, promptText: entry.payload.promptText };
        ledger.set(entry.commandId, row);
        effects.push(row.id);
      }
      if (failFirst) {
        failFirst = false;
        throw Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' });
      }
      return { status: 'acked', result: { id: ledger.get(entry.commandId).id } };
    },
    queryStatus(entry) {
      polls += 1;
      assert.ok(ledger.has(entry.commandId));
      if (polls === 1) return { status: 'pending', retryAfterMs: 500 };
      return { status: 'acked', result: { id: ledger.get(entry.commandId).id } };
    },
  });
  service.enqueue(base({ commandId: 'c1' }));

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'retry');
  assert.equal(service.get('c1').needsReconcile, true);
  assert.equal(service.get('c1').nextAttemptAt, at(1000));
  assert.equal(effects.length, 1, 'the receiver applied the effect before the response was lost');
  assert.equal(service.get('c1').state, 'pending');

  // Reconcile says "still pending": keep needsReconcile, wait max(backoff, retryAfterMs) — never re-execute.
  const second = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(second.outcome, 'reconcile_pending');
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.queryStatus.length, 1);
  assert.equal(service.get('c1').needsReconcile, true);
  assert.equal(service.get('c1').nextAttemptAt, at(2000));

  // Next poll: remote acknowledges; entry is acked with exactly one execute call and one effect.
  const third = await service.dispatchNext({ now: at(2000), executor: ex });
  assert.equal(third.outcome, 'reconciled_acked');
  assert.equal(service.get('c1').state, 'acked');
  assert.deepEqual(service.get('c1').result, { id: 'pr_1' });
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.queryStatus.length, 2);
  assert.equal(effects.length, 1);
});

test('queryStatus not_found allows a safe retry with the SAME commandId; a deduping prompt receiver keeps one effect', async (t) => {
  const { service } = openService(t);
  const runs = new Map();
  const created = [];
  let dropsBeforeEffect = true;
  let loseReplyAfterEffect = true;
  const receiver = (entry) => {
    if (!runs.has(entry.commandId)) {
      const run = { id: `pr_${created.length + 1}`, projectId: entry.scopeId, promptText: entry.payload.promptText, commandId: entry.commandId };
      runs.set(entry.commandId, run);
      created.push(run.id);
    }
    return runs.get(entry.commandId);
  };
  const ex = executor({
    execute(entry) {
      if (dropsBeforeEffect) {
        dropsBeforeEffect = false;
        throw Object.assign(new Error('connection reset before send'), { code: 'ECONNRESET' });
      }
      const run = receiver(entry);
      if (loseReplyAfterEffect) {
        loseReplyAfterEffect = false;
        throw Object.assign(new Error('connection dropped after send'), { code: 'ECONNRESET' });
      }
      return { status: 'acked', result: { id: run.id, position: 1 } };
    },
    queryStatus(entry) {
      return runs.has(entry.commandId) ? { status: 'acked', result: { id: runs.get(entry.commandId).id } } : { status: 'not_found' };
    },
  });
  service.enqueue(base({ commandId: 'prompt-cmd-1', payload: { promptText: 'Run the offline plan' } }));

  // Attempt 1: thrown before reaching the receiver → ambiguous → status says not_found → safe re-execute with same id.
  await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(service.get('prompt-cmd-1').needsReconcile, true);
  assert.equal(created.length, 0);
  const second = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(second.outcome, 'retry');
  assert.equal(created.length, 1, 'the receiver created the prompt on attempt 2');
  assert.equal(service.get('prompt-cmd-1').needsReconcile, true);
  assert.equal(service.get('prompt-cmd-1').nextAttemptAt, at(3000), 'second attempt gets the 2000ms backoff');

  // Attempt 3: the receiver already has commandId → status query says acked → reconciled without another execute.
  const third = await service.dispatchNext({ now: at(3000), executor: ex });
  assert.equal(third.outcome, 'reconciled_acked');
  assert.equal(created.length, 1);
  assert.equal(runs.size, 1);
  assert.equal(ex.calls.execute.length, 2, 'execute ran for attempt 1 (threw early) and attempt 2; the ambiguous third never re-executed');
  assert.deepEqual(ex.calls.execute.map((c) => c.commandId), ['prompt-cmd-1', 'prompt-cmd-1']);
  assert.ok(ex.calls.execute.every((c) => c.commandId === 'prompt-cmd-1'));
  assert.deepEqual(service.get('prompt-cmd-1').result, { id: 'pr_1' });

  // Local reuse guard mirrors the prompt queue's 409 for the same commandId + different prompt.
  expectCode(() => service.enqueue(base({ commandId: 'prompt-cmd-1', payload: { promptText: 'A different prompt' } })), 'outbox/command-id-conflict');
  assert.equal(service.get('prompt-cmd-1').state, 'acked');
});

test('an ambiguous entry is parked, never blindly re-executed, when the executor has no queryStatus hook', async (t) => {
  const { service } = openService(t);
  const calls = [];
  const ex = {
    calls,
    async execute(entry) {
      calls.push(entry.commandId);
      throw Object.assign(new Error('socket timeout'), { code: 'ETIMEDOUT' });
    },
  };
  service.enqueue(base());
  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'retry');
  assert.equal(service.get('cmd_1').needsReconcile, true);

  const second = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(second.outcome, 'reconcile_unavailable');
  const parked = service.get('cmd_1');
  assert.equal(parked.state, 'pending');
  assert.equal(parked.needsReconcile, true);
  assert.equal(parked.lastErrorCode, 'status_query_unavailable');
  assert.equal(calls.length, 1, 'no blind re-execution without a status query');

  const third = await service.dispatchNext({ now: parked.nextAttemptAt, executor: ex });
  assert.equal(third.outcome, 'reconcile_unavailable');
  assert.equal(calls.length, 1);
  assert.equal(parked.attempts, 1, 'status queries do not burn execute attempts');
});

test('an explicit pending execute result is ambiguous and reconciles by status query without a second execute', async (t) => {
  const { service } = openService(t);
  let polls = 0;
  const ex = executor({
    execute() { return { status: 'pending' }; },
    queryStatus() {
      polls += 1;
      if (polls === 1) return { status: 'pending', retryAfterMs: 100 };
      return { status: 'acked', result: { id: 'r1' } };
    },
  });
  service.enqueue(base());
  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'pending');
  assert.equal(service.get('cmd_1').state, 'pending');
  assert.equal(service.get('cmd_1').needsReconcile, true);
  assert.equal(service.get('cmd_1').nextAttemptAt, T0);
  assert.equal(ex.calls.execute.length, 1);

  const second = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(second.outcome, 'reconcile_pending');
  assert.equal(service.get('cmd_1').needsReconcile, true);
  assert.equal(service.get('cmd_1').nextAttemptAt, at(1000), 'max(base backoff, pending retryAfterMs)');
  assert.equal(ex.calls.execute.length, 1);

  const third = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(third.outcome, 'reconciled_acked');
  assert.deepEqual(service.get('cmd_1').result, { id: 'r1' });
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.queryStatus.length, 2);
});

test('status query can resolve an ambiguous entry as conflict or failed without re-executing', async (t) => {
  const { service } = openService(t);
  const ex = executor({
    execute() { return { status: 'pending' }; },
    queryStatus(entry) {
      if (entry.commandId === 'q_conflict') return { status: 'conflict', conflict: { code: 'remote_changed' } };
      return { status: 'failed', error: { code: 'remote_rejected' } };
    },
  });
  service.enqueue(base({ commandId: 'q_conflict' }));
  service.enqueue(base({ commandId: 'q_failed', scopeId: 'proj_2' }));

  await service.dispatchNext({ now: T0, executor: ex }); // q_conflict → pending (ambiguous)
  const conflict = await service.dispatchNext({ now: T0, executor: ex }); // q_conflict → reconciled conflict
  assert.equal(conflict.outcome, 'conflict');
  assert.equal(service.get('q_conflict').state, 'conflict');
  assert.equal(service.get('q_conflict').conflict.code, 'remote_changed');
  assert.equal(service.get('q_conflict').attempts, 1);
  await service.dispatchNext({ now: T0, executor: ex }); // q_failed → pending (ambiguous)
  const failed = await service.dispatchNext({ now: T0, executor: ex }); // q_failed → reconciled failed
  assert.equal(failed.outcome, 'failed');
  assert.equal(service.get('q_failed').state, 'failed');
  assert.equal(service.get('q_failed').lastErrorCode, 'remote_rejected');
  assert.equal(ex.calls.execute.length, 2, 'each entry executed once; reconciliation never re-executed');
  assert.equal(ex.calls.queryStatus.length, 2);
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

test('host-reported attachment progress gates execution; monotonic, checksum-checked and durable', async (t) => {
  const { service } = openService(t);
  const digest = sha('hello');
  service.enqueue(base({ commandId: 'h1', attachments: [{ attachmentId: 'a1', sizeBytes: 5, sha256: digest }] }));
  const ex = executor();

  const blocked = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'blocked');
  assert.equal(ex.calls.execute.length, 0);
  assert.equal(service.get('h1').state, 'pending');
  assert.equal(service.get('h1').attempts, 0);

  let attachment = service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 3, now: T0 });
  assert.equal(attachment.state, 'uploading');
  assert.equal(attachment.uploadedBytes, 3);
  attachment = service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 3, now: T0 });
  assert.equal(attachment.uploadedBytes, 3, 'duplicate progress is idempotent');
  expectCode(() => service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 2 }), 'outbox/attachment-progress-regression');
  expectCode(() => service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 6 }), 'outbox/invalid-upload-progress');
  expectCode(() => service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 4, complete: true }), 'outbox/attachment-incomplete');
  expectCode(() => service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'missing', uploadedBytes: 1 }), 'outbox/attachment-not-found');
  assert.equal((await service.dispatchNext({ now: T0, executor: ex })).reason, 'blocked');
  assert.equal(ex.calls.execute.length, 0);

  expectCode(() => service.completeAttachment({ commandId: 'h1', attachmentId: 'a1', checksum: sha('wrong') }), 'outbox/attachment-checksum-mismatch');
  const complete = service.completeAttachment({ commandId: 'h1', attachmentId: 'a1', checksum: digest });
  assert.equal(complete.state, 'complete');
  assert.equal(complete.uploadedBytes, 5);
  assert.equal(service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 5, complete: true }).state, 'complete');

  const done = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(done.outcome, 'acked');
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.execute[0].entry.attachments[0].state, 'complete');
  assert.equal(ex.calls.execute[0].entry.attachments[0].sha256, digest);
  expectCode(() => service.recordAttachmentProgress({ commandId: 'h1', attachmentId: 'a1', uploadedBytes: 5, complete: true }), 'outbox/entry-not-pending');
});

test('executor-driven partial uploads resume from the durable offset and only then execute', async (t) => {
  const { service } = openService(t);
  const digest = sha('0123456789');
  const offsets = [];
  const ex = executor({
    uploadAttachment(attachment) {
      offsets.push(attachment.uploadedBytes);
      if (offsets.length === 1) return { uploadedBytes: 4, complete: false };
      if (offsets.length === 2) throw Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
      return { uploadedBytes: 10, complete: true, checksum: digest };
    },
    execute() { return { status: 'acked', result: { id: 'pr_1' } }; },
  });
  service.enqueue(base({ commandId: 'att_cmd', attachments: [{ attachmentId: 'att_1', sizeBytes: 10, sha256: digest }] }));

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'retry');
  let entry = service.get('att_cmd');
  assert.equal(entry.state, 'pending');
  assert.equal(entry.attachments[0].uploadedBytes, 4);
  assert.equal(entry.attachments[0].state, 'uploading');
  assert.equal(entry.attachments[0].lastErrorCode, null);
  assert.equal(entry.attempts, 1, 'the failed upload call consumed one attempt; the successful partial call did not');
  assert.equal(entry.nextAttemptAt, at(1000));
  assert.deepEqual(offsets, [0, 4]);
  assert.equal(ex.calls.execute.length, 0, 'the action never executed with an incomplete attachment');

  const flushed = await service.flush({ now: at(1000), executor: ex });
  assert.equal(flushed.stopped, 'idle');
  entry = service.get('att_cmd');
  assert.equal(entry.state, 'acked');
  assert.equal(entry.attachments[0].state, 'complete');
  assert.equal(entry.attachments[0].uploadedBytes, 10);
  assert.equal(entry.attempts, 2);
  assert.deepEqual(offsets, [0, 4, 4]);
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(ex.calls.execute[0].ctx.attempt, 2);
  assert.equal(ex.calls.execute[0].entry.attachments[0].state, 'complete');
  assert.deepEqual(service.events({ commandId: 'att_cmd' }).map((e) => e.outcome), ['enqueued', 'claimed', 'retry', 'claimed', 'attachment_complete', 'acked']);
});

test('invalid upload replies never mark an attachment complete and are bounded by maxAttempts', async (t) => {
  const { service } = openService(t, { retry: { maxAttempts: 2 } });
  const digest = sha('0123456789');
  const ex = executor({
    uploadAttachment(attachment, entry, ctx, calls) {
      const call = calls.uploadAttachment.length;
      if (call === 1) return { uploadedBytes: 4, complete: false };
      if (call === 2) return { uploadedBytes: 2, complete: false }; // regression
      return { uploadedBytes: 4, complete: true }; // claims complete but only 4/10 bytes
    },
    execute() { return { status: 'acked', result: { ok: true } }; },
  });
  service.enqueue(base({ commandId: 'bad_upload', attachments: [{ attachmentId: 'a1', sizeBytes: 10, sha256: digest }] }));

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'retry');
  let entry = service.get('bad_upload');
  assert.equal(entry.state, 'pending');
  assert.equal(entry.attachments[0].uploadedBytes, 4);
  assert.equal(entry.attachments[0].state, 'uploading');
  assert.equal(entry.attempts, 1);
  assert.equal(entry.lastErrorCode, 'invalid_upload_response');

  const second = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(second.outcome, 'failed');
  entry = service.get('bad_upload');
  assert.equal(entry.state, 'failed');
  assert.equal(entry.attempts, 2);
  assert.equal(entry.lastErrorCode, 'attachment_incomplete');
  assert.equal(entry.attachments[0].uploadedBytes, 4);
  assert.equal(entry.attachments[0].state, 'uploading');
  assert.equal(ex.calls.execute.length, 0);
});

// ---------------------------------------------------------------------------
// Session / authorization gate
// ---------------------------------------------------------------------------

test('expired session pauses the outbox without dropping entries; auth-verified resume delivers them in order', async (t) => {
  const { service } = openService(t);
  let authenticated = false;
  const ex = executor({
    execute(entry) {
      if (!authenticated) throw Object.assign(new Error('session expired'), { status: 401, code: 'session_expired' });
      return { status: 'acked', result: { id: entry.commandId } };
    },
  });
  service.enqueue(base({ commandId: 'c1' }));
  service.enqueue(base({ commandId: 'c2' }));

  const first = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(first.outcome, 'paused');
  const gate = service.gate();
  assert.equal(gate.paused, true);
  assert.equal(gate.reason, 'session_expired');
  assert.equal(gate.pausedAt, T0);
  const pausedEntry = service.get('c1');
  assert.equal(pausedEntry.state, 'pending');
  assert.equal(pausedEntry.attempts, 0, 'an auth refusal does not consume a retry attempt');
  assert.equal(pausedEntry.lastErrorCode, 'session_expired');
  assert.equal(pausedEntry.needsReconcile, false);
  assert.equal(service.counts().pending, 2);
  assert.equal(service.counts().total, 2);
  assert.equal(pausedEntry.payloadDigest, sha(canonicalOutboxJson(base().payload)));

  const blocked = await service.dispatchNext({ now: at(1000), executor: ex });
  assert.equal(blocked.dispatched, false);
  assert.equal(blocked.reason, 'paused');
  assert.equal(blocked.pauseReason, 'session_expired');
  assert.equal(ex.calls.execute.length, 1);
  assert.equal(service.pause('offline', { now: at(1500) }).reason, 'session_expired', 'first pause reason wins');

  expectCode(() => service.resume({ now: at(2000) }), 'outbox/auth-required');
  expectCode(() => service.resume({ now: at(2000), authVerified: false }), 'outbox/auth-required');
  assert.equal(service.gate().paused, true);

  authenticated = true;
  const resumed = service.resume({ now: at(2000), authVerified: true });
  assert.equal(resumed.resumed, true);
  assert.equal(service.gate().paused, false);
  const flushed = await service.flush({ now: at(2000), executor: ex });
  assert.equal(flushed.stopped, 'idle');
  assert.equal(service.get('c1').state, 'acked');
  assert.equal(service.get('c2').state, 'acked');
  assert.deepEqual(ex.calls.execute.map((c) => c.commandId), ['c1', 'c1', 'c2']);
  assert.equal(service.events().filter((e) => e.outcome === 'outbox_paused').length, 1);
  assert.equal(service.events().filter((e) => e.outcome === 'outbox_resumed').length, 1);
});

test('revocation (403) pauses and is never auto-resumed; the entries stay pending', async (t) => {
  const { service } = openService(t);
  const ex = executor({ execute() { throw Object.assign(new Error('account revoked'), { status: 403, code: 'account_revoked' }); } });
  service.enqueue(base());
  const result = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(result.outcome, 'paused');
  assert.equal(service.gate().reason, 'revoked');
  assert.equal(service.get('cmd_1').state, 'pending');
  assert.equal(service.get('cmd_1').attempts, 0);
  expectCode(() => service.resume({ now: at(1000), authVerified: false }), 'outbox/auth-required');

  for (let i = 0; i < 3; i += 1) {
    const blocked = await service.dispatchNext({ now: at(i * 1000 + 1000), executor: ex });
    assert.equal(blocked.reason, 'paused');
  }
  assert.equal(service.counts().pending, 1);
  assert.equal(service.counts().total, 1);
  assert.equal(ex.calls.execute.length, 1);

  // Generic 403 without a revocation code maps to auth_required (still paused).
  const generic = openService(t);
  const ex403 = executor({ execute() { throw Object.assign(new Error('forbidden'), { status: 403 }); } });
  generic.service.enqueue(base());
  await generic.service.dispatchNext({ now: T0, executor: ex403 });
  assert.equal(generic.service.gate().reason, 'auth_required');
  expectCode(() => generic.service.resume({ now: T0 }), 'outbox/auth-required');
  assert.equal(generic.service.resume({ now: T0, authVerified: true }).resumed, true);
});

test('explicit offline/manual pause stops dispatch, keeps entries, and resumes without an auth proof', async (t) => {
  const { service } = openService(t);
  const ex = executor();
  service.enqueue(base());

  const paused = service.pause('offline', { now: T0 });
  assert.equal(paused.paused, true);
  assert.equal(paused.reason, 'offline');
  assert.equal(service.pause('manual', { now: T0 }).reason, 'offline');
  const blocked = await service.dispatchNext({ now: T0, executor: ex });
  assert.equal(blocked.reason, 'paused');
  assert.equal(ex.calls.execute.length, 0);
  assert.equal(service.get('cmd_1').state, 'pending');
  expectCode(() => service.pause('because'), 'outbox/invalid-pause-reason');

  const resumed = service.resume({ now: at(5000) });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.gate.paused, false);
  const flushed = await service.flush({ now: at(5000), executor: ex });
  assert.equal(flushed.stopped, 'idle');
  assert.equal(service.get('cmd_1').state, 'acked');
  assert.equal(service.resume({ now: at(6000) }).resumed, false);
});

test('error classification and redaction are pure, bounded and never include message text', () => {
  assert.deepEqual(classifyOutboxError({ status: 401 }), { action: 'pause', reason: 'session_expired', code: 'http_401' });
  assert.deepEqual(classifyOutboxError({ status: 403 }), { action: 'pause', reason: 'auth_required', code: 'http_403' });
  assert.equal(classifyOutboxError({ code: 'account_revoked' }).reason, 'revoked');
  assert.equal(classifyOutboxError({ code: 'session_expired' }).action, 'pause');
  const conflict = classifyOutboxError({ status: 409 });
  assert.equal(conflict.action, 'conflict');
  assert.equal(conflict.code, 'http_409');
  assert.equal(classifyOutboxError({ status: 400, code: 'invalid_prompt' }).action, 'failed');
  assert.equal(classifyOutboxError({ status: 422 }).action, 'failed');
  assert.deepEqual(
    { action: classifyOutboxError({ status: 429, retryAfterMs: 2500 }).action, retryAfterMs: classifyOutboxError({ status: 429, retryAfterMs: 2500 }).retryAfterMs },
    { action: 'retry', retryAfterMs: 2500 },
  );
  assert.equal(classifyOutboxError({ status: 503 }).action, 'retry');
  const secret = `Bearer ${syntheticSecret()}`;
  const fromError = classifyOutboxError(Object.assign(new Error(`network said ${secret}`), { status: 500 }));
  assert.equal(fromError.action, 'retry');
  assert.equal(JSON.stringify(fromError).includes(secret), false, 'classification never carries message text');
  assert.equal(classifyOutboxError(Object.assign(new Error('aborted'), { name: 'AbortError' })).action, 'retry');
  assert.equal(classifyOutboxError(null).action, 'retry');

  const redacted = redactOutboxText(`Remote changed; Authorization: ${secret} and https://user:pass@example.invalid/?token=abcdefgh12345678`);
  assert.equal(redacted.includes(secret), false);
  assert.equal(redacted.includes('abcdefgh12345678'), false);
  assert.equal(redacted.includes('pass@'), false);
  assert.ok(redacted.includes('[redacted'));
  assert.ok(redactOutboxText('x'.repeat(1000), 320).length <= 320);
  assert.equal(redactOutboxText(null), '');
});

// ---------------------------------------------------------------------------
// Durability and privacy
// ---------------------------------------------------------------------------

test('entries, gate, attachments and reconciliation flags survive a database reopen', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-outbox-reopen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'outbox.db');
  let db = openStore(path);
  const clock = { value: T0 };
  let service = new OfflineOutboxService(db, { now: () => clock.value });

  service.enqueue(base({ commandId: 'durable_ack' }));
  service.enqueue(base({ commandId: 'durable_amb' }));
  service.enqueue(base({
    commandId: 'durable_att', scopeId: 'proj_2',
    attachments: [{ attachmentId: 'a1', sizeBytes: 4, sha256: sha('abcd') }],
  }));
  const first = executor();
  await service.dispatchNext({ now: T0, executor: first }); // durable_ack → acked
  assert.equal(service.get('durable_ack').state, 'acked');

  const failOnce = executor({
    execute() { throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }); },
    queryStatus() { return { status: 'acked', result: { id: 'remote_amb' } }; },
  });
  const ambiguous = await service.dispatchNext({ now: T0, executor: failOnce }); // durable_amb → ambiguous pending
  assert.equal(ambiguous.outcome, 'retry');
  assert.equal(service.get('durable_amb').needsReconcile, true);
  assert.equal(service.get('durable_amb').nextAttemptAt, at(1000));

  service.pause('session_expired', { now: at(1000) });
  db.close();

  db = openStore(path);
  t.after(() => { try { db.close(); } catch { /* closed */ } });
  service = new OfflineOutboxService(db, { now: () => clock.value });
  assert.equal(service.get('durable_ack').state, 'acked');
  assert.equal(service.get('durable_amb').state, 'pending');
  assert.equal(service.get('durable_amb').needsReconcile, true);
  assert.equal(service.get('durable_att').state, 'pending');
  assert.equal(service.get('durable_att').attachments[0].uploadedBytes, 0);
  assert.equal(service.gate().paused, true);
  assert.equal(service.gate().reason, 'session_expired');
  assert.deepEqual(service.counts(), { pending: 2, inflight: 0, acked: 1, failed: 0, conflict: 0, total: 3 });
  assert.deepEqual(service.events({ commandId: 'durable_ack' }).map((e) => e.outcome), ['enqueued', 'claimed', 'acked']);

  expectCode(() => service.resume({ now: at(2000) }), 'outbox/auth-required');
  service.resume({ now: at(2000), authVerified: true });
  service.recordAttachmentProgress({ commandId: 'durable_att', attachmentId: 'a1', uploadedBytes: 4, complete: true, now: at(2000) });

  const reopened = executor({
    queryStatus() { return { status: 'acked', result: { id: 'remote_amb' } }; },
  });
  const flushed = await service.flush({ now: at(2000), executor: reopened });
  assert.equal(flushed.stopped, 'idle');
  assert.equal(service.get('durable_amb').state, 'acked');
  assert.deepEqual(service.get('durable_amb').result, { id: 'remote_amb' });
  assert.equal(service.get('durable_att').state, 'acked');
  assert.deepEqual(reopened.calls.queryStatus.map((c) => c.commandId), ['durable_amb']);
  assert.deepEqual(reopened.calls.execute.map((c) => c.commandId), ['durable_att']);
});

test('executor messages and conflict text never persist secrets; list views omit payload text', async (t) => {
  const { service } = openService(t);
  const secret = syntheticSecret('z');
  const prompt = 'PRIVATE_PROMPT_TEXT_should_not_appear_in_list_views';
  const ex = executor({
    execute(entry) {
      if (entry.commandId === 'err') throw Object.assign(new Error(`Authorization: Bearer ${secret}`), { code: 'ETIMEDOUT', details: { authorization: secret } });
      return { status: 'conflict', conflict: { code: 'revision_conflict', message: `Remote changed; Authorization: Bearer ${secret}` } };
    },
  });
  service.enqueue(base({ commandId: 'err', payload: { promptText: prompt } }));
  service.enqueue(base({ commandId: 'conf', scopeId: 'proj_2', payload: { promptText: prompt } }));

  await service.dispatchNext({ now: T0, executor: ex }); // err → thrown, ambiguous pending
  await service.dispatchNext({ now: T0, executor: ex }); // conf → conflict
  const err = service.get('err');
  assert.equal(err.state, 'pending');
  assert.equal(err.lastErrorCode, 'ETIMEDOUT');
  assert.equal(err.needsReconcile, true);
  const conf = service.get('conf');
  assert.equal(conf.state, 'conflict');
  assert.equal(conf.conflict.message.includes(secret), false);
  assert.ok(conf.conflict.message.includes('[redacted]'));

  for (const table of OUTBOX_TABLES) {
    const rows = service.db.prepare(`SELECT * FROM ${table}`).all();
    assert.equal(JSON.stringify(rows).includes(secret), false, `${table} leaked the secret`);
  }
  assert.equal(JSON.stringify(service.events()).includes(secret), false);

  const listed = service.list();
  assert.equal(listed.length, 2);
  assert.equal('payload' in listed[0], false);
  assert.equal(JSON.stringify(listed).includes(prompt), false);
  assert.equal(JSON.stringify(service.conflicts()).includes(secret), false);
  const withPayload = service.get('err', { includePayload: true });
  assert.equal(withPayload.payload.promptText, prompt);
  assert.equal(withPayload.payloadDigest, sha(canonicalOutboxJson({ promptText: prompt })));
});

test('oversized or credential-shaped executor results are omitted, never persisted verbatim', async (t) => {
  const { service } = openService(t);
  const huge = executor({ execute() { return { status: 'acked', result: { text: 'x'.repeat(20 * 1024) } }; } });
  service.enqueue(base({ commandId: 'huge' }));
  await service.dispatchNext({ now: T0, executor: huge });
  assert.equal(service.get('huge').state, 'acked');
  assert.deepEqual(service.get('huge').result, { omitted: true, reason: 'result_too_large' });

  const leaky = executor({ execute() { return { status: 'acked', result: { promptText: 'ok', authorization: 'Bearer leaked-abcdefghijklmnop' } }; } });
  service.enqueue(base({ commandId: 'leaky', scopeId: 'proj_2' }));
  await service.dispatchNext({ now: T0, executor: leaky });
  assert.equal(service.get('leaky').state, 'acked');
  assert.deepEqual(service.get('leaky').result, { omitted: true, reason: 'result_not_storable' });
  assert.equal(JSON.stringify(service.db.prepare('SELECT result_json FROM shall_offline_outbox').all()).includes('leaked-abcdefghijklmnop'), false);
});
