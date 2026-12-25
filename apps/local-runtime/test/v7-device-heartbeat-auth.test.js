// Local-runtime device heartbeat trust: the route must verify the enrolled
// device's Ed25519 signature over method\npath\ntimestamp\nsha256(raw body),
// reject missing/forged/stale/replayed/cross-device requests, and accept the
// exact contract the device agent signs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { signRequest } from '@shall/shall-remote';

function rawSign(privateKeyPem, { path, body, timestamp }) {
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const payload = `POST\n${path}\n${timestamp}\n${bodyHash}`;
  return { timestamp, signature: sign(null, Buffer.from(payload), privateKeyPem).toString('base64') };
}

function signHeartbeat(privateKeyPem, deviceId, path, body, timestamp = new Date().toISOString()) {
  return rawSign(privateKeyPem, { path: path ?? `/api/v1/devices/${deviceId}/heartbeat`, body, timestamp });
}

function signedHeaders(deviceId, signed) {
  return {
    'content-type': 'application/json',
    'x-device-id': deviceId,
    'x-device-timestamp': signed.timestamp,
    'x-device-signature': signed.signature,
  };
}

async function enroll(app, name) {
  const pairing = await app.request('/api/v1/devices/pairing', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.equal(pairing.status, 201, await pairing.clone().text());
  const { code } = await pairing.json();
  const enrolled = await app.request('/api/v1/devices/enroll', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name, os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' }),
  });
  assert.equal(enrolled.status, 201, await enrolled.clone().text());
  const body = await enrolled.json();
  assert.ok(body.deviceId); assert.match(body.privateKeyPem, /PRIVATE KEY/);
  return { deviceId: body.deviceId, privateKeyPem: body.privateKeyPem };
}

test('device heartbeat: unsigned, forged, tampered, stale, future and replayed requests are refused; a valid signed heartbeat is accepted', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db } = runtime;
  try {
    const a = await enroll(app, 'Signed Device A');
    const b = await enroll(app, 'Signed Device B');
    const pathA = `/api/v1/devices/${a.deviceId}/heartbeat`;
    const pathB = `/api/v1/devices/${b.deviceId}/heartbeat`;
    const post = (path, body, headers = {}) => app.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
    });
    const errorOf = async (res) => (await res.json()).error;

    // Missing, partial and malformed credentials fail before the device service runs.
    for (const headers of [
      {},
      { 'x-device-id': a.deviceId },
      { 'x-device-id': a.deviceId, 'x-device-timestamp': new Date().toISOString() },
      { 'x-device-id': a.deviceId, 'x-device-timestamp': new Date().toISOString(), 'x-device-signature': 'not-a-signature' },
    ]) assert.equal((await post(pathA, '{}', headers)).status, 401);

    // The signer contract: method + path + timestamp + sha256(raw body). This is
    // the same signRequest helper the device agent imports.
    const body = JSON.stringify({ state: 'busy' });
    const signed = signRequest(a.privateKeyPem, { method: 'POST', path: pathA, body });
    let res = await post(pathA, body, signedHeaders(a.deviceId, signed));
    assert.equal(res.status, 200, await res.clone().text());
    const ack = await res.json(); assert.equal(ack.acknowledged, true); assert.equal(ack.state, 'busy');

    // Exact replay inside the timestamp window is refused (guard consumes once).
    res = await post(pathA, body, signedHeaders(a.deviceId, signed));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /replayed/);

    // A fresh signature (new timestamp) for the same device is accepted.
    const freshBody = JSON.stringify({ state: 'online' });
    res = await post(pathA, freshBody, signedHeaders(a.deviceId, signHeartbeat(a.privateKeyPem, a.deviceId, pathA, freshBody)));
    assert.equal(res.status, 200, await res.clone().text());

    // Forged: device B's key signs while the body claims device A.
    const forgedBody = JSON.stringify({ state: 'busy' });
    res = await post(pathA, forgedBody, signedHeaders(a.deviceId, signHeartbeat(b.privateKeyPem, a.deviceId, pathA, forgedBody)));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /signature verification failed/);

    // Tampered body: signature was over a different payload.
    const tamperedBody = JSON.stringify({ state: 'busy' });
    res = await post(pathA, tamperedBody, signedHeaders(a.deviceId, signHeartbeat(a.privateKeyPem, a.deviceId, pathA, JSON.stringify({ state: 'online' }))));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /signature verification failed/);

    // Stale timestamp and far-future timestamp both fall outside the 5-minute window.
    const staleBody = JSON.stringify({ state: 'online' });
    const stale = signHeartbeat(a.privateKeyPem, a.deviceId, pathA, staleBody, new Date(Date.now() - 6 * 60 * 1000).toISOString());
    res = await post(pathA, staleBody, signedHeaders(a.deviceId, stale));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /replay window/);
    const future = signHeartbeat(a.privateKeyPem, a.deviceId, pathA, staleBody, new Date(Date.now() + 6 * 60 * 1000).toISOString());
    res = await post(pathA, staleBody, signedHeaders(a.deviceId, future));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /replay window/);

    // Cross-device: a valid signature by A over B's path with x-device-id A
    // verifies as A but cannot heartbeat the route's device B.
    const crossBody = JSON.stringify({ state: 'online' });
    const cross = signHeartbeat(a.privateKeyPem, null, pathB, crossBody);
    res = await post(pathB, crossBody, signedHeaders(a.deviceId, cross));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /does not match/);
    // And A's key claiming x-device-id B is a plain signature failure.
    const impersonate = signHeartbeat(a.privateKeyPem, b.deviceId, pathB, crossBody);
    res = await post(pathB, crossBody, signedHeaders(b.deviceId, impersonate));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /signature verification failed/);
    // B's own signature is accepted.
    res = await post(pathB, crossBody, signedHeaders(b.deviceId, signHeartbeat(b.privateKeyPem, b.deviceId, pathB, crossBody)));
    assert.equal(res.status, 200, await res.clone().text());

    // Revoked devices are refused even with a fresh valid signature.
    res = await app.request(`/api/v1/devices/${b.deviceId}/revoke`, { method: 'POST' });
    assert.equal(res.status, 200);
    const afterRevokeBody = JSON.stringify({ state: 'online' });
    res = await post(pathB, afterRevokeBody, signedHeaders(b.deviceId, signHeartbeat(b.privateKeyPem, b.deviceId, pathB, afterRevokeBody)));
    assert.equal(res.status, 401); assert.match(await errorOf(res), /revoked/);
  } finally { db.close(); }
});

test('the device agent signs the canonical request with x-device-id, x-device-timestamp and x-device-signature', () => {
  const source = readFileSync(new URL('../../../scripts/shall-device-agent.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ signRequest \} from '\.\.\/packages\/shall-remote\/src\/index\.js'/);
  assert.match(source, /signRequest\(state\.privateKeyPem, \{ method: 'POST', path, body: payload \}\)/);
  for (const header of ['x-device-id', 'x-device-timestamp', 'x-device-signature']) {
    assert.ok(source.includes(`'${header}'`), `agent sends ${header}`);
  }
  assert.ok(!source.includes('Buffer.from(payload), state.privateKeyPem'), 'agent no longer signs the bare payload');
});
