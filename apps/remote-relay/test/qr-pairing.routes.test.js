import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '@shall/shall-device';
import { ApprovalService } from '@shall/shall-policy';
import { verifyRemoteSession } from '@shall/shall-remote';
import { registerQrPairingRoutes } from '../src/qr-pairing.js';

function setup({ cookieSecure = false } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
  `);
  const app = new Hono();
  const clock = { date: new Date() };
  const service = registerQrPairingRoutes(app, { db, cookieSecure, now: () => clock.date });
  const devices = new DeviceService(db);
  const token = devices.createPairingToken({ userId: 'u1', label: 'Mobile remote', permissionProfile: 'operator' });
  const post = (path, body, headers = {}) => app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { db, app, service, devices, token, post, clock };
}

const cookieValue = (setCookie) => /^shall_remote_session=([^;]+)/.exec(setCookie)?.[1];

test('public route flow: claim is unauthenticated, credentials only after approval', async () => {
  const { db, service, token, post } = setup();

  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM devices').get().c), 0);

  let res = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'My iPhone' }, {
    'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
  });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('set-cookie'), null, 'claim must not issue a session cookie');
  const claim = await res.json();
  assert.equal(claim.status, 'pending');
  assert.equal(claim.permissionProfile, 'operator');
  assert.ok(claim.requestId && claim.pollToken);
  assert.equal(JSON.stringify(claim).includes('session'), false);

  // Pending completion: HTTP 202, no cookie, no device/session.
  res = await post('/api/v1/remote/pair/complete', claim);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('retry-after'), '2');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { status: 'pending', retryAfterSeconds: 2 });
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM remote_sessions').get().c), 0);

  res = await post('/api/v1/remote/pair/status', claim);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await res.json()).status, 'pending');

  // Owner approves through the existing approvals mechanism.
  const [pending] = service.listPending();
  new ApprovalService(db).decide(pending.approvalId, { decision: 'approved', decidedBy: 'u1' });
  res = await post('/api/v1/remote/pair/status', claim);
  assert.equal((await res.json()).status, 'approved');

  res = await post('/api/v1/remote/pair/complete', claim);
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /^shall_remote_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
  assert.ok(!cookie.includes('; Secure'), 'Secure is opt-in for TLS-terminated deployments');
  const body = await res.json();
  assert.equal(body.paired, true);
  assert.match(body.deviceId, /^d_/);
  assert.equal(body.permissionProfile, 'operator');
  const sessionToken = cookieValue(cookie);
  assert.ok(sessionToken && sessionToken.length >= 40);
  assert.ok(!JSON.stringify(body).includes(sessionToken), 'the session token must only travel in the HttpOnly cookie');
  const verified = verifyRemoteSession(db, sessionToken, { touch: false });
  assert.equal(verified.ok, true);
  assert.equal(verified.deviceId, body.deviceId);

  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(body.deviceId);
  assert.equal(device.name, 'My iPhone');
  assert.equal(device.os, 'ios', 'platform comes from the User-Agent header, not the client body');
  assert.equal(device.state, 'online');

  res = await post('/api/v1/remote/pair/complete', claim);
  assert.equal(res.status, 409);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM devices').get().c), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM remote_sessions').get().c), 1);
});

test('route errors are safe, generic and bounded', async () => {
  const { db, token, post } = setup();

  let res = await post('/api/v1/remote/pair/claim', { code: token.code });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'INVALID_NAME');

  res = await post('/api/v1/remote/pair/claim', { code: 'not-a-code', name: 'Phone' });
  assert.equal(res.status, 400);

  res = await post('/api/v1/remote/pair/claim', { code: 'ABCD2345', name: 'Phone' });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'pairing code is invalid or expired', code: 'INVALID_CODE' });

  res = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'x'.repeat(5000) });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  res = await post('/api/v1/remote/pair/claim', JSON.stringify({ code: token.code, name: 'Phone' }), { 'content-type': 'text/plain' });
  assert.equal(res.status, 415);

  res = await post('/api/v1/remote/pair/claim', '{"code":', {});
  assert.equal(res.status, 400);

  res = await post('/api/v1/remote/pair/claim', '[1,2,3]');
  assert.equal(res.status, 400);

  res = await post('/api/v1/remote/pair/status', { requestId: 'pr_qpr_' + '0'.repeat(24), pollToken: 'A'.repeat(43) });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'pairing request was not found', code: 'INVALID_REQUEST' });

  res = await post('/api/v1/remote/pair/complete', { requestId: 'junk', pollToken: 'short' });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);

  // The rejected malformed attempts did not consume the valid host code.
  res = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'Phone' });
  assert.equal(res.status, 201);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM devices').get().c), 0);
});

test('rejected / expired / completed responses map to safe HTTP statuses', async () => {
  const { service, token, post } = setup();
  let res = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'Phone' });
  const claim = await res.json();
  let [pending] = service.listPending();
  service.decide({ approvalId: pending.approvalId, decision: 'rejected', decidedBy: 'u1' });
  res = await post('/api/v1/remote/pair/complete', claim);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('set-cookie'), null);

  const second = setup();
  res = await second.post('/api/v1/remote/pair/claim', { code: second.token.code, name: 'Phone' });
  const c2 = await res.json();
  [pending] = second.service.listPending();
  second.service.decide({ approvalId: pending.approvalId, decision: 'approved', decidedBy: 'u1' });
  res = await second.post('/api/v1/remote/pair/complete', c2);
  assert.equal(res.status, 200);
  res = await second.post('/api/v1/remote/pair/complete', c2);
  assert.equal(res.status, 409);
  assert.equal(res.headers.get('set-cookie'), null);

  const third = setup();
  res = await third.post('/api/v1/remote/pair/claim', { code: third.token.code, name: 'Phone' });
  const c3 = await res.json();
  third.clock.date = new Date(Date.parse(c3.expiresAt) + 1000);
  res = await third.post('/api/v1/remote/pair/complete', c3);
  assert.equal(res.status, 410);
  assert.equal(res.headers.get('set-cookie'), null);
  res = await third.post('/api/v1/remote/pair/status', c3);
  assert.equal((await res.json()).status, 'expired');
});

test('routes registered before the auth middleware stay public; other paths still hit auth', async () => {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
  `);
  const app = new Hono();
  registerQrPairingRoutes(app, { db });
  let authHits = 0;
  app.use('*', async (c) => { authHits++; return c.json({ error: 'remote session required' }, 401); });
  const token = new DeviceService(db).createPairingToken({ userId: 'u1' });
  const res = await app.request('/api/v1/remote/pair/claim', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: token.code, name: 'Phone' }),
  });
  assert.equal(res.status, 201);
  assert.equal(authHits, 0, 'a public pairing handler must not fall through to auth');
  const blocked = await app.request('/api/v1/projects');
  assert.equal(blocked.status, 401);
  assert.equal(authHits, 1);
});

test('cookieSecure opt-in adds the Secure attribute', async () => {
  const { service, token, post } = setup({ cookieSecure: true });
  let res = await post('/api/v1/remote/pair/claim', { code: token.code, name: 'Phone' });
  const claim = await res.json();
  const [pending] = service.listPending();
  service.decide({ approvalId: pending.approvalId, decision: 'approved', decidedBy: 'u1' });
  res = await post('/api/v1/remote/pair/complete', claim);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /; Secure; Max-Age=\d+$/);
});
