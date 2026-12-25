import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import { ApprovalService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  return new ApprovalService(db);
}
const hash = (p) => createHash('sha256').update(JSON.stringify(p)).digest('hex');

test('request → approve → isApproved, fully audited', () => {
  const svc = setup();
  const payload = { action: 'export', dataClass: 'HIGHLY_CONFIDENTIAL' };
  const { id, payloadHash } = svc.request({ kind: 'export', scope: 'project', scopeId: 'p1', payload });
  assert.equal(payloadHash, hash(payload));
  const r = svc.decide(id, { decision: 'approved', decidedBy: 'owner', payload });
  assert.equal(r.status, 'approved');
  assert.equal(svc.isApproved({ kind: 'export', scope: 'project', scopeId: 'p1', payloadHash }), id);
  const audits = svc.db.prepare("SELECT action FROM audit_events WHERE action LIKE 'approval.%' ORDER BY ts").all();
  assert.deepEqual(audits.map((a) => a.action), ['approval.requested', 'approval.approved']);
});

test('decisions are final; tampered payload invalidates the approval', () => {
  const svc = setup();
  const { id } = svc.request({ kind: 'paid_api', scope: 'tenant', scopeId: 'personal', payload: { model: 'x' } });
  assert.throws(() => svc.decide(id, { decision: 'approved', decidedBy: 'owner', payload: { model: 'DIFFERENT' } }), /tamper/);
  assert.equal(svc.db.prepare('SELECT status FROM approvals WHERE id=?').get(id).status, 'invalidated');
  const { id: id2 } = svc.request({ kind: 'paid_api', scope: 'tenant', scopeId: 'personal', payload: { model: 'x' } });
  svc.decide(id2, { decision: 'approved', decidedBy: 'owner' });
  assert.throws(() => svc.decide(id2, { decision: 'rejected', decidedBy: 'owner' }), /decisions are final/);
});

test('expired approvals never authorize', () => {
  const svc = setup();
  const { id, payloadHash } = svc.request({ kind: 'backup', scope: 'tenant', scopeId: 'personal', payload: {}, ttlMs: -1000 });
  assert.throws(() => svc.decide(id, { decision: 'approved', decidedBy: 'owner' }), /expired/);
  assert.equal(svc.isApproved({ kind: 'backup', scope: 'tenant', scopeId: 'personal', payloadHash }), null);
});

test('list and sweepExpired', () => {
  const svc = setup();
  svc.request({ kind: 'a', scope: 's', scopeId: '1', payload: {}, ttlMs: -1 });
  svc.request({ kind: 'b', scope: 's', scopeId: '1', payload: {} });
  assert.equal(svc.list({ status: 'pending' }).length, 1);
  assert.equal(svc.list({ status: 'expired' }).length, 1);
  assert.equal(svc.list().length, 2);
});

// --- Injected ApprovalService clock (deterministic approvals; no wall-clock dependency) ---
function setupWithClock(now) {
  const db = openStore(':memory:');
  migrate(db);
  return new ApprovalService(db, { now });
}
const iso = (ms) => new Date(ms).toISOString();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

test('injected clock anchors request TTL, decide, decided_at and isApproved (not wall clock)', () => {
  const T = Date.parse('2026-12-25T18:00:00.000Z');
  let clockMs = T;
  const svc = setupWithClock(() => clockMs);
  const payload = { action: 'deploy', note: 'c1-approval-clock' };
  const { id, payloadHash } = svc.request({ kind: 'deploy', scope: 'project', scopeId: 'p-c1', payload, ttlMs: HOUR });
  assert.equal(svc.db.prepare('SELECT expires_at FROM approvals WHERE id = ?').get(id).expires_at, iso(T + HOUR), 'request TTL must be anchored to the injected clock');

  // T + 30 minutes is already in the past on the real wall clock (the L4 failure was after T + 1h) but inside the TTL.
  clockMs = T + 30 * MINUTE;
  const decided = svc.decide(id, { decision: 'approved', decidedBy: 'owner', payload });
  assert.equal(decided.status, 'approved');
  assert.equal(svc.db.prepare('SELECT decided_at FROM approvals WHERE id = ?').get(id).decided_at, iso(T + 30 * MINUTE), 'decided_at must come from the injected clock');
  assert.equal(svc.isApproved({ kind: 'deploy', scope: 'project', scopeId: 'p-c1', payloadHash }), id);

  clockMs = T + HOUR; // expires_at is exclusive
  assert.equal(svc.isApproved({ kind: 'deploy', scope: 'project', scopeId: 'p-c1', payloadHash }), null);
});

test('injected clock: decide expiry check, list and sweepExpired follow the same clock', () => {
  const T = Date.parse('2026-12-25T18:00:00.000Z');
  let clockMs = T;
  const svc = setupWithClock(() => clockMs);
  const pending = svc.request({ kind: 'tool', scope: 'project', scopeId: 'p-c1', payload: { n: 1 }, ttlMs: HOUR });
  const approved = svc.request({ kind: 'tool', scope: 'project', scopeId: 'p-c1', payload: { n: 2 }, ttlMs: 90 * MINUTE });
  svc.decide(approved.id, { decision: 'approved', decidedBy: 'owner' });
  assert.deepEqual(svc.list({ status: 'pending' }).map((r) => r.id), [pending.id]);
  assert.equal(svc.list().length, 2);

  clockMs = T + 61 * MINUTE;
  assert.throws(() => svc.decide(pending.id, { decision: 'approved', decidedBy: 'owner' }), /has expired/);
  assert.equal(svc.db.prepare('SELECT status FROM approvals WHERE id = ?').get(pending.id).status, 'expired');
  assert.equal(svc.isApproved({ kind: 'tool', scope: 'project', scopeId: 'p-c1', payloadHash: approved.payloadHash }), approved.id);
  assert.deepEqual(svc.list({ status: 'expired' }).map((r) => r.id), [pending.id]);

  clockMs = T + 90 * MINUTE;
  assert.equal(svc.isApproved({ kind: 'tool', scope: 'project', scopeId: 'p-c1', payloadHash: approved.payloadHash }), null);

  const sweepSvc = setupWithClock(() => clockMs); // clock is T + 90m here
  const a = sweepSvc.request({ kind: 'a', scope: 's', scopeId: '1', payload: {}, ttlMs: HOUR }); // expires T + 150m
  clockMs = T + 2 * HOUR;
  sweepSvc.request({ kind: 'b', scope: 's', scopeId: '1', payload: {}, ttlMs: 3 * HOUR }); // expires T + 300m
  clockMs = T + 151 * MINUTE;
  sweepSvc.sweepExpired();
  assert.deepEqual(sweepSvc.list({ status: 'expired' }).map((r) => r.id), [a.id]);
  assert.equal(sweepSvc.list({ status: 'pending' }).length, 1);
});

test('injected clock accepts Date, epoch milliseconds and ISO-8601 string', () => {
  const T = Date.parse('2026-12-25T18:00:00.000Z');
  for (const now of [() => new Date(T), () => T, () => iso(T)]) {
    const svc = setupWithClock(now);
    const { id } = svc.request({ kind: 'k', scope: 's', scopeId: '1', payload: {}, ttlMs: HOUR });
    assert.equal(svc.db.prepare('SELECT expires_at FROM approvals WHERE id = ?').get(id).expires_at, iso(T + HOUR));
    svc.decide(id, { decision: 'approved', decidedBy: 'owner' });
    assert.equal(svc.db.prepare('SELECT decided_at FROM approvals WHERE id = ?').get(id).decided_at, iso(T));
  }
});

test('omitted clock keeps real current-time defaults', () => {
  const db = openStore(':memory:');
  migrate(db);
  const svc = new ApprovalService(db);
  const beforeRequest = Date.now();
  const { id, payloadHash } = svc.request({ kind: 'real', scope: 's', scopeId: '1', payload: {}, ttlMs: HOUR });
  const afterRequest = Date.now();
  const row = svc.db.prepare('SELECT expires_at FROM approvals WHERE id = ?').get(id);
  assert.ok(row.expires_at >= iso(beforeRequest + HOUR) && row.expires_at <= iso(afterRequest + HOUR), 'default clock must be the real current time');
  const beforeDecide = Date.now();
  svc.decide(id, { decision: 'approved', decidedBy: 'owner' });
  const afterDecide = Date.now();
  const decidedAt = svc.db.prepare('SELECT decided_at FROM approvals WHERE id = ?').get(id).decided_at;
  assert.ok(decidedAt >= iso(beforeDecide) && decidedAt <= iso(afterDecide));
  assert.equal(svc.isApproved({ kind: 'real', scope: 's', scopeId: '1', payloadHash }), id);
});

test('invalid injected clocks fail clearly; request data cannot supply or override the clock', () => {
  assert.throws(() => setupWithClock('not-a-function'), /clock/i);
  for (const bad of [() => undefined, () => null, () => Number.NaN, () => new Date('not-a-date'), () => 'not-a-date', () => ({})]) {
    const svc = setupWithClock(bad);
    assert.throws(() => svc.request({ kind: 'x', scope: 's', scopeId: '1', payload: {} }), /clock/i);
    assert.throws(() => svc.sweepExpired(), /clock/i);
  }
  const throwing = setupWithClock(() => { throw new Error('clock exploded'); });
  assert.throws(() => throwing.sweepExpired(), /clock failed: clock exploded/);

  const T = Date.parse('2026-12-25T18:00:00.000Z');
  const svc = setupWithClock(() => T);
  const { id } = svc.request({ kind: 'x', scope: 's', scopeId: '1', payload: {}, ttlMs: HOUR, now: () => T + 999 * HOUR, at: iso(T + 999 * HOUR) });
  assert.equal(svc.db.prepare('SELECT expires_at FROM approvals WHERE id = ?').get(id).expires_at, iso(T + HOUR), 'caller-supplied clock fields must be ignored');
});
