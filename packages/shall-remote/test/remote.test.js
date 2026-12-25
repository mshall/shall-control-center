import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import { assertPrivateBind, isTailscaleAddress, verifyDeviceRequest, signRequest, createDeviceReplayGuard } from '../src/index.js';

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

test('replay guard consumes a valid signature once and rejects its replay within the timestamp window', () => {
  const { db, priv } = setup();
  const guard = createDeviceReplayGuard();
  const body = JSON.stringify({ state: 'online' });
  const sig = signRequest(priv, { method: 'POST', path: '/api/v1/devices/d1/heartbeat', body });
  const request = { deviceId: 'd1', ...sig, method: 'POST', path: '/api/v1/devices/d1/heartbeat', body, replayGuard: guard };
  assert.equal(verifyDeviceRequest(db, request).ok, true);
  const replay = verifyDeviceRequest(db, request);
  assert.equal(replay.ok, false);
  assert.match(replay.reason, /replayed/);
  assert.equal(guard.size(), 1);
  // A fresh signature for the same request (new timestamp ⇒ new signature) is not a replay.
  const freshTimestamp = new Date(Date.now() + 5).toISOString();
  const freshPayload = `POST\n/api/v1/devices/d1/heartbeat\n${freshTimestamp}\n${createHash('sha256').update(body).digest('hex')}`;
  const fresh = { timestamp: freshTimestamp, signature: sign(null, Buffer.from(freshPayload), priv).toString('base64') };
  assert.equal(verifyDeviceRequest(db, { ...request, ...fresh }).ok, true);
  // Without a guard the pure verifier keeps its stateless contract.
  const stateless = signRequest(priv, { method: 'GET', path: '/api/v1/models' });
  assert.equal(verifyDeviceRequest(db, { deviceId: 'd1', ...stateless, method: 'GET', path: '/api/v1/models' }).ok, true);
  assert.equal(verifyDeviceRequest(db, { deviceId: 'd1', ...stateless, method: 'GET', path: '/api/v1/models' }).ok, true);
  // Invalid signatures are refused before a replay slot is consumed.
  const before = guard.size();
  const tampered = verifyDeviceRequest(db, { ...request, ...fresh, body: 'tampered' });
  assert.equal(tampered.ok, false);
  assert.equal(guard.size(), before);
});

test('replay guard bounds memory and expires old entries', () => {
  let at = Date.parse('2026-12-25T00:00:00.000Z');
  const guard = createDeviceReplayGuard({ windowMs: 1000, maxEntries: 2, now: () => at });
  const s1 = Buffer.from([1]).toString('base64'); const s2 = Buffer.from([2]).toString('base64'); const s3 = Buffer.from([3]).toString('base64');
  assert.equal(guard.consume({ deviceId: 'd1', signature: s1, timestamp: new Date(at).toISOString() }), true);
  assert.equal(guard.consume({ deviceId: 'd1', signature: s1, timestamp: new Date(at).toISOString() }), false);
  assert.equal(guard.consume({ deviceId: 'd1', signature: s2, timestamp: new Date(at).toISOString() }), true);
  assert.equal(guard.consume({ deviceId: 'd1', signature: s3, timestamp: new Date(at).toISOString() }), true);
  assert.equal(guard.size(), 2, 'oldest entry evicted at the cap');
  assert.equal(guard.consume({ deviceId: 'd1', signature: s1, timestamp: new Date(at).toISOString() }), true, 'evicted entry is accepted again');
  at += 2001;
  assert.equal(guard.consume({ deviceId: 'd1', signature: s1, timestamp: new Date(at).toISOString() }), true, 'expired entries are pruned');
  // Alternate base64 spellings of the same signature bytes are the same replay.
  const unpadded = s2.replace(/=+$/, '');
  assert.equal(guard.consume({ deviceId: 'd1', signature: s2, timestamp: new Date(at).toISOString() }), true);
  assert.equal(guard.consume({ deviceId: 'd1', signature: unpadded, timestamp: new Date(at).toISOString() }), false);
});
