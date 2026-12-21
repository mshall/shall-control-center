import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '@shall/shall-device';
import { ApprovalService } from '@shall/shall-policy';
import { verifyRemoteSession } from '@shall/shall-remote';
import {
  QrPairingService, PairingError, QR_PAIRING_KIND, QR_PAIRING_SCOPE,
  QR_PAIRING_REQUEST_TTL_MS, QR_PAIRING_MAX_REQUEST_TTL_MS,
  buildRemoteSessionCookie, detectPlatformFromUserAgent,
} from '../src/qr-pairing.js';

function setup({ permissionProfile = 'operator', requestTtlMs } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u2','t1','other@synthetic.invalid','Other','engineer');
  `);
  const devices = new DeviceService(db);
  const clock = { date: new Date() };
  const service = new QrPairingService(db, {
    now: () => clock.date,
    ...(requestTtlMs === undefined ? {} : { requestTtlMs }),
  });
  const token = devices.createPairingToken({ userId: 'u1', label: 'Mobile remote', permissionProfile });
  return { db, devices, service, clock, token };
}

function assertPairingError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PairingError, `expected PairingError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

test('approval-gated flow: claim → approve (existing ApprovalService) → credentials once', () => {
  const { db, devices, service, token } = setup();
  const claim = service.claim({ code: ` ${token.code.toLowerCase()} `, name: '  My \n iPhone  ', os: 'ios', arch: 'web' });

  assert.equal(claim.status, 'pending');
  assert.match(claim.requestId, /^pr_qpr_[0-9a-f]{24}$/);
  assert.match(claim.pollToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(claim.permissionProfile, 'operator');
  const tokenRow = db.prepare('SELECT * FROM pairing_tokens WHERE id = ?').get(token.pairingId);
  assert.ok(tokenRow.used_at, 'claim consumes the host-issued code');
  assert.ok(Date.parse(claim.expiresAt) <= Date.parse(tokenRow.expires_at), 'request must not outlive the pairing code');
  assert.ok(Date.parse(claim.expiresAt) <= Date.now() + QR_PAIRING_REQUEST_TTL_MS + 1000);

  const pending = service.listPending();
  assert.equal(pending.length, 1);
  assert.match(pending[0].approvalId, /^ap_qpr_[0-9a-f]{24}$/);
  assert.equal(pending[0].requestId, claim.requestId);
  assert.equal(pending[0].requestedBy, 'My iPhone');
  assert.equal(pending[0].device.name, 'My iPhone');
  assert.equal(pending[0].device.os, 'ios');
  assert.equal(pending[0].permissionProfile, 'operator');
  assert.equal(pending[0].integrity, 'ok');
  assert.ok(!('pollToken' in pending[0]), 'pending listing must never expose the poll token');
  const approvalRow = db.prepare('SELECT * FROM approvals WHERE id = ?').get(pending[0].approvalId);
  assert.equal(approvalRow.kind, QR_PAIRING_KIND);
  assert.equal(approvalRow.scope, QR_PAIRING_SCOPE);
  assert.equal(approvalRow.status, 'pending');
  assert.equal(approvalRow.scope_id, claim.requestId);
  assert.equal(approvalRow.requested_by, 'My iPhone');
  assert.match(approvalRow.payload_hash, /^[0-9a-f]{64}$/);

  // Before approval: no credentials, no device row, no session row, no cookie.
  assert.deepEqual(service.complete({ requestId: claim.requestId, pollToken: claim.pollToken }), { status: 'pending' });
  assert.deepEqual(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }), { status: 'pending', expiresAt: claim.expiresAt });
  assert.equal(count(db, 'devices'), 0);
  assert.equal(count(db, 'remote_sessions'), 0);

  // The existing approvals service decides our row exactly like any other approval.
  const approvals = new ApprovalService(db);
  assert.deepEqual(approvals.decide(pending[0].approvalId, { decision: 'approved', decidedBy: 'u1' }), { id: pending[0].approvalId, status: 'approved' });
  assert.equal(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }).status, 'approved');
  assert.deepEqual(service.listPending(), []);

  const paired = service.complete({ requestId: claim.requestId, pollToken: claim.pollToken });
  assert.equal(paired.status, 'paired');
  assert.match(paired.deviceId, /^d_[0-9a-f]{16}$/);
  assert.match(paired.sessionId, /^rs_/);
  assert.equal(paired.permissionProfile, 'operator');
  assert.ok(paired.sessionToken.length >= 40);
  assert.ok(paired.maxAgeSeconds > 25 * 24 * 3600 && paired.maxAgeSeconds <= 30 * 24 * 3600);
  const verified = verifyRemoteSession(db, paired.sessionToken, { touch: false });
  assert.equal(verified.ok, true);
  assert.equal(verified.deviceId, paired.deviceId);
  assert.equal(verified.permissionProfile, 'operator');

  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(paired.deviceId);
  assert.equal(device.user_id, 'u1');
  assert.equal(device.name, 'My iPhone');
  assert.equal(device.os, 'ios');
  assert.equal(device.arch, 'web');
  assert.equal(device.state, 'online');
  assert.equal(device.public_key, null, 'browser pairing must not mint a device keypair');
  assert.ok(db.prepare('SELECT 1 AS ok FROM device_policies WHERE device_id = ?').get(paired.deviceId));
  const sessionRow = db.prepare('SELECT * FROM remote_sessions WHERE id = ?').get(paired.sessionId);
  assert.notEqual(sessionRow.token_hash, paired.sessionToken, 'session token is stored hashed only');

  // One-time: a second completion returns no new credentials.
  assert.deepEqual(service.complete({ requestId: claim.requestId, pollToken: claim.pollToken }), { status: 'completed' });
  assert.equal(count(db, 'devices'), 1);
  assert.equal(count(db, 'remote_sessions'), 1);
  assert.equal(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }).status, 'completed');

  // The legacy enrollment path cannot reuse the claimed code (defence in depth).
  assert.throws(() => devices.enroll({ code: token.code, name: 'Rogue', os: 'web', arch: 'web', agentVersion: 'x' }), /already used/i);
  assertPairingError(() => service.claim({ code: token.code, name: 'Again' }), 'INVALID_CODE', 401);

  // Neither the poll token nor the session token appears in stored payloads.
  for (const table of ['approvals', 'audit_events', 'pairing_tokens', 'devices', 'remote_sessions', 'device_policies']) {
    const dump = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(!dump.includes(claim.pollToken), `${table} must not contain the poll token`);
    assert.ok(!dump.includes(paired.sessionToken), `${table} must not contain the session token`);
  }
});

test('rejected request never issues credentials', () => {
  const { db, service, token } = setup();
  const claim = service.claim({ code: token.code, name: 'Phone' });
  const [{ approvalId }] = service.listPending();
  assert.deepEqual(service.decide({ approvalId, decision: 'rejected', decidedBy: 'u1' }), { approvalId, requestId: claim.requestId, status: 'rejected' });
  assert.equal(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }).status, 'rejected');
  assert.deepEqual(service.complete({ requestId: claim.requestId, pollToken: claim.pollToken }), { status: 'rejected' });
  assert.equal(count(db, 'devices'), 0);
  assert.equal(count(db, 'remote_sessions'), 0);
  assertPairingError(() => service.decide({ approvalId, decision: 'approved', decidedBy: 'u1' }), 'ALREADY_DECIDED', 409);
});

test('requests expire with their short TTL and are marked expired', () => {
  const { db, service, clock, token } = setup();
  const claim = service.claim({ code: token.code, name: 'Phone' });
  const [{ approvalId }] = service.listPending();
  clock.date = new Date(Date.parse(claim.expiresAt) + 1000);
  assert.equal(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }).status, 'expired');
  assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(approvalId).status, 'expired');
  assert.deepEqual(service.complete({ requestId: claim.requestId, pollToken: claim.pollToken }), { status: 'expired' });
  assert.equal(count(db, 'devices'), 0);
  assert.deepEqual(service.listPending(), []);

  // An unclaimed host code also expires (15-minute DeviceService TTL).
  const { service: s2, clock: c2, token: t2 } = setup();
  c2.date = new Date(Date.now() + 16 * 60 * 1000);
  assertPairingError(() => s2.claim({ code: t2.code, name: 'Phone' }), 'INVALID_CODE', 401);
});

test('integrity and owner checks block tampered approvals', () => {
  const { db, service, token } = setup();
  const claim = service.claim({ code: token.code, name: 'Phone' });
  const [{ approvalId }] = service.listPending();
  const approvals = new ApprovalService(db);
  approvals.decide(approvalId, { decision: 'approved', decidedBy: 'u1' });

  // Tamper with the stored request payload after approval → hash check fails.
  const event = db.prepare("SELECT id, payload_json FROM audit_events WHERE action = 'remote.pairing.requested'").get();
  const tampered = { ...JSON.parse(event.payload_json), device: { ...JSON.parse(event.payload_json).device, name: 'Other Device' } };
  db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?').run(JSON.stringify(tampered), event.id);
  assertPairingError(() => service.complete({ requestId: claim.requestId, pollToken: claim.pollToken }), 'REQUEST_INTEGRITY', 409);
  assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(approvalId).status, 'invalidated');
  assert.equal(count(db, 'devices'), 0);
  assert.equal(count(db, 'remote_sessions'), 0);

  // Approval by someone other than the pairing-token owner is refused at completion.
  const second = setup();
  const c2 = second.service.claim({ code: second.token.code, name: 'Phone' });
  const [{ approvalId: a2 }] = second.service.listPending();
  new ApprovalService(second.db).decide(a2, { decision: 'approved', decidedBy: 'u2' });
  assertPairingError(() => second.service.complete({ requestId: c2.requestId, pollToken: c2.pollToken }), 'INVALID_APPROVAL', 409);
  assert.equal(count(second.db, 'devices'), 0);
  assert.equal(second.db.prepare('SELECT status FROM approvals WHERE id = ?').get(a2).status, 'invalidated');

  // The module's own decision helper also enforces owner identity.
  const third = setup();
  third.service.claim({ code: third.token.code, name: 'Phone' });
  const [{ approvalId: a3 }] = third.service.listPending();
  assertPairingError(() => third.service.decide({ approvalId: a3, decision: 'approved', decidedBy: 'u2' }), 'FORBIDDEN', 403);
  assert.equal(third.db.prepare('SELECT status FROM approvals WHERE id = ?').get(a3).status, 'pending');
  assert.equal(third.service.decide({ approvalId: a3, decision: 'approved', decidedBy: 'u1' }).status, 'approved');
});

test('poll secrets: wrong token / requestId are rejected without an oracle', () => {
  const { service, token } = setup();
  const claim = service.claim({ code: token.code, name: 'Phone' });
  const wrongToken = 'A'.repeat(43);
  assertPairingError(() => service.status({ requestId: claim.requestId, pollToken: wrongToken }), 'INVALID_REQUEST', 401);
  assertPairingError(() => service.complete({ requestId: claim.requestId, pollToken: wrongToken }), 'INVALID_REQUEST', 401);
  assertPairingError(() => service.status({ requestId: 'pr_qpr_' + '0'.repeat(24), pollToken: claim.pollToken }), 'INVALID_REQUEST', 401);
  assertPairingError(() => service.status({ requestId: 'nonsense', pollToken: claim.pollToken }), 'INVALID_REQUEST', 401);
  assertPairingError(() => service.status({ requestId: claim.requestId, pollToken: 'short' }), 'INVALID_REQUEST', 401);
  // Only the legitimately claimed request exists; wrong requests did not consume anything else.
  assert.equal(service.status({ requestId: claim.requestId, pollToken: claim.pollToken }).status, 'pending');
});

test('service validates inputs and configuration', () => {
  const { db, service, token } = setup();
  assert.throws(() => new QrPairingService(null), /shared store handle/);
  assert.throws(() => new QrPairingService(db, { requestTtlMs: QR_PAIRING_MAX_REQUEST_TTL_MS + 1 }), /requestTtlMs/);
  assert.throws(() => new QrPairingService(db, { now: () => new Date('not a date') }).claim({ code: token.code, name: 'x' }), /invalid date/);
  assertPairingError(() => service.claim({ code: 'nope', name: 'x' }), 'INVALID_CODE', 400);
  assertPairingError(() => service.claim({ code: token.code, name: '   ' }), 'INVALID_NAME', 400);
  assertPairingError(() => service.claim({ code: 'ABCD2345', name: 'x' }), 'INVALID_CODE', 401);
  assertPairingError(() => service.decide({ approvalId: 'x', decision: 'maybe', decidedBy: 'u1' }), 'INVALID_DECISION', 400);
  assert.equal(detectPlatformFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'ios');
  assert.equal(detectPlatformFromUserAgent('Mozilla/5.0 (Linux; Android 15)'), 'android');
  assert.equal(detectPlatformFromUserAgent('curl/8'), 'web');
});

test('session cookie string carries the security attributes', () => {
  const cookie = buildRemoteSessionCookie('tok123', { maxAgeSeconds: 3600 });
  assert.equal(cookie, 'shall_remote_session=tok123; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600');
  assert.match(buildRemoteSessionCookie('tok123', { maxAgeSeconds: 3600, secure: true }), /; Secure; Max-Age=3600$/);
});

function count(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
}
