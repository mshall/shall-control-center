import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import { assertPrivateBind, isTailscaleAddress, verifyDeviceRequest, signRequest } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  db.prepare("INSERT INTO devices (id, user_id, name, state, public_key) VALUES ('d1','u1','phone','online',?)").run(pub);
  db.prepare("INSERT INTO devices (id, user_id, name, state, public_key) VALUES ('d_rev','u1','old','revoked',?)").run(pub);
  return { db, priv };
}

test('bind policy: private ranges allowed, public refused', () => {
  assert.ok(assertPrivateBind('127.0.0.1'));
  assert.ok(assertPrivateBind('100.101.102.103')); // tailnet
  assert.ok(assertPrivateBind('192.168.1.10'));
  assert.throws(() => assertPrivateBind('0.0.0.0'), /refuses to bind/);
  assert.throws(() => assertPrivateBind('8.8.8.8'), /refuses to bind/);
  assert.throws(() => assertPrivateBind('203.0.113.5'), /private networks only/);
  assert.ok(isTailscaleAddress('100.64.1.1'));
  assert.ok(!isTailscaleAddress('100.63.1.1'));
  assert.ok(!isTailscaleAddress('100.128.1.1'));
});

test('valid device signature verifies; wrong key and revoked device fail', () => {
  const { db, priv } = setup();
  const body = JSON.stringify({ a: 1 });
  const sig = signRequest(priv, { method: 'POST', path: '/api/v1/state/summary', body });
  const ok = verifyDeviceRequest(db, { deviceId: 'd1', ...sig, method: 'POST', path: '/api/v1/state/summary', body });
  assert.equal(ok.ok, true);
  const other = generateKeyPairSync('ed25519');
  const bad = signRequest(other.privateKey.export({ type: 'pkcs8', format: 'pem' }), { method: 'POST', path: '/api/v1/state/summary', body });
  assert.equal(verifyDeviceRequest(db, { deviceId: 'd1', ...bad, method: 'POST', path: '/api/v1/state/summary', body }).ok, false);
  assert.match(verifyDeviceRequest(db, { deviceId: 'd_rev', ...sig, method: 'POST', path: '/x', body }).reason, /revoked/);
});

test('replay protection: stale timestamps rejected; tampered body fails', () => {
  const { db, priv } = setup();
  const sig = signRequest(priv, { method: 'GET', path: '/api/v1/models' });
  assert.equal(verifyDeviceRequest(db, { deviceId: 'd1', ...sig, method: 'GET', path: '/api/v1/models' }).ok, true);
  assert.match(verifyDeviceRequest(db, { deviceId: 'd1', ...sig, method: 'GET', path: '/api/v1/models', timestamp: '2020-01-01T00:00:00Z' }).reason, /replay window/);
  // body tamper → hash mismatch
  const sig2 = signRequest(priv, { method: 'POST', path: '/x', body: 'original' });
  assert.equal(verifyDeviceRequest(db, { deviceId: 'd1', ...sig2, method: 'POST', path: '/x', body: 'tampered' }).ok, false);
});
