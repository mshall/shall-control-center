import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { signRequest } from '@shall/shall-remote';

function heartbeat(app, deviceId, privateKeyPem, body = { state: 'online' }) {
  const path = `/api/v1/devices/${deviceId}/heartbeat`;
  const raw = JSON.stringify(body);
  const signed = signRequest(privateKeyPem, { method: 'POST', path, body: raw });
  return app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-device-id': deviceId,
      'x-device-timestamp': signed.timestamp,
      'x-device-signature': signed.signature,
    },
    body: raw,
  });
}

test('device lifecycle over HTTP: pairing → enroll → list → heartbeat → revoke (spec §21–23)', async () => {
  const { app } = createApp({ dbPath: ':memory:' });

  // Empty inventory first — never fabricated devices.
  let res = await app.request('/api/v1/devices');
  assert.deepEqual((await res.json()).devices, []);

  // Pairing code
  res = await app.request('/api/v1/devices/pairing', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(res.status, 201);
  const { code } = await res.json();
  assert.ok(code.length >= 6);

  // Enroll
  res = await app.request('/api/v1/devices/enroll', {
    method: 'POST',
    body: JSON.stringify({ code, name: 'MacBook M5', os: 'macOS 27.0.1', arch: 'arm64', agentVersion: '0.1.0' }),
  });
  assert.equal(res.status, 201);
  const { deviceId, privateKeyPem } = await res.json();
  assert.match(privateKeyPem, /PRIVATE KEY/);

  // Replay rejected
  res = await app.request('/api/v1/devices/enroll', {
    method: 'POST',
    body: JSON.stringify({ code, name: 'Dupe', os: 'x', arch: 'x', agentVersion: 'x' }),
  });
  assert.equal(res.status, 400);

  // List — public key never exposed
  res = await app.request('/api/v1/devices');
  const list = (await res.json()).devices;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'MacBook M5');
  assert.equal(list[0].state, 'online');
  assert.equal(list[0].public_key, undefined);

  // Heartbeat without a device signature is refused; the enrolled key signs
  // method\npath\ntimestamp\nsha256(body) and is accepted.
  res = await app.request(`/api/v1/devices/${deviceId}/heartbeat`, {
    method: 'POST',
    body: JSON.stringify({ state: 'busy' }),
  });
  assert.equal(res.status, 401);
  res = await heartbeat(app, deviceId, privateKeyPem, { state: 'busy', telemetry: { cpu: 22, memUsed: 30e9 } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).acknowledged, true);

  // Revoke → heartbeat rejected
  res = await app.request(`/api/v1/devices/${deviceId}/revoke`, { method: 'POST' });
  assert.equal((await res.json()).revoked, true);
  res = await heartbeat(app, deviceId, privateKeyPem, {});
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /revoked/);
});
