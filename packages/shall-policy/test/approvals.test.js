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
