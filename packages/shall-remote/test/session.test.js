import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  createRemoteSession, verifyRemoteSession, revokeRemoteSession, revokeAllRemoteSessionsForDevice,
  requiredRemotePermission, authorizeRemoteRequest, parseCookieHeader, REMOTE_SESSION_COOKIE,
} from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','o@synthetic.invalid','Owner','org_owner');
    INSERT INTO devices (id,user_id,name,state,public_key) VALUES ('d1','u1','Phone','online','fake-pub');
    INSERT INTO devices (id,user_id,name,state,public_key) VALUES ('d2','u1','Old Phone','revoked','fake-pub');`);
  return db;
}

test('remote sessions are device-bound, hashed at rest, expiring and revocable', () => {
  const db = setup();
  const s = createRemoteSession(db, { deviceId: 'd1', permissionProfile: 'operator', ttlMs: 3600_000 });
  assert.equal(verifyRemoteSession(db, s.token).ok, true);
  assert.equal(verifyRemoteSession(db, 'wrong-token').ok, false);
  assert.equal(db.prepare('SELECT token_hash FROM remote_sessions WHERE id = ?').get(s.sessionId).token_hash === s.token, false, 'plaintext token must not be stored');
  assert.equal(revokeRemoteSession(db, s.sessionId), true);
  assert.match(verifyRemoteSession(db, s.token).reason, /revoked/);
  const s2 = createRemoteSession(db, { deviceId: 'd1', permissionProfile: 'viewer' });
  assert.equal(revokeAllRemoteSessionsForDevice(db, 'd1'), 1);
  assert.equal(verifyRemoteSession(db, s2.token).ok, false);
  assert.throws(() => createRemoteSession(db, { deviceId: 'd2' }), /revoked/);
  assert.throws(() => createRemoteSession(db, { deviceId: 'd1', permissionProfile: 'superuser' }), /invalid/);
  assert.throws(() => createRemoteSession(db, { deviceId: 'd1', ttlMs: 1 }), /invalid session ttl/);
});

test('permission profiles enforce least privilege at the transport boundary', () => {
  assert.equal(requiredRemotePermission('GET', '/api/v1/projects'), 'viewer');
  assert.equal(requiredRemotePermission('POST', '/api/v1/prompts'), 'operator');
  assert.equal(requiredRemotePermission('POST', '/api/v1/action-items/a1/resolve'), 'reviewer');
  assert.equal(requiredRemotePermission('POST', '/api/v1/devices/d1/revoke'), 'owner');
  assert.equal(requiredRemotePermission('POST', '/api/v1/plugins/install'), 'owner');
  assert.equal(authorizeRemoteRequest('viewer', 'GET', '/api/v1/progress').ok, true);
  assert.equal(authorizeRemoteRequest('viewer', 'POST', '/api/v1/prompts').ok, false);
  assert.equal(authorizeRemoteRequest('operator', 'POST', '/api/v1/prompts').ok, true);
  assert.equal(authorizeRemoteRequest('operator', 'POST', '/api/v1/action-items/a1/resolve').ok, false);
  assert.equal(authorizeRemoteRequest('reviewer', 'POST', '/api/v1/action-items/a1/resolve').ok, true);
  assert.equal(authorizeRemoteRequest('reviewer', 'POST', '/api/v1/devices/d1/revoke').ok, false);
  assert.equal(authorizeRemoteRequest('owner', 'POST', '/api/v1/devices/d1/revoke').ok, true);
  assert.deepEqual(parseCookieHeader('a=1; shall_remote_session=abc%2Fdef'), { a: '1', [REMOTE_SESSION_COOKIE]: 'abc/def' });
});
