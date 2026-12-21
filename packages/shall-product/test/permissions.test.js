import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PermissionService, PermissionError, V6_PERMISSION_MODES, V6_PERMISSION_META } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u2','t1','other@synthetic.invalid','Other','engineer');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u2','org_member');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}

test('V6 permission modes map to explicit backend profiles and default safely', () => {
  const db = setup(); const svc = new PermissionService(db);
  assert.deepEqual(V6_PERMISSION_MODES, ['auto','manual','full_admin']);
  assert.deepEqual(V6_PERMISSION_META.auto.label, 'Auto');
  assert.deepEqual(V6_PERMISSION_META.manual.label, 'Manual');
  assert.deepEqual(V6_PERMISSION_META.full_admin.label, 'Full Admin Access');
  const auto = svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1' }); assert.equal(auto.permissionProfile, null); assert.equal(auto.grant, null); assert.equal(auto.stateChanging, true);
  const manual = svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'manual' }); assert.equal(manual.permissionProfile, 'read-only'); assert.equal(manual.stateChanging, false); assert.equal(manual.autonomyLevel, 'L1_PLAN_READ_PROPOSE');
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'full_admin' }), (e) => e instanceof PermissionError && e.code === 'permission/grant-required');
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'root' }), /permissionMode must be/);
});

test('Full Admin Access requires a scoped, unexpired, unrevoked owner grant and records audit', () => {
  const db = setup(); let now = new Date('2026-12-21T00:00:00.000Z'); const svc = new PermissionService(db, { now: () => now });
  const grant = svc.createGrant({ userId: 'u1', projectId: 'p1', scopeType: 'session', scopeId: 'sess-1', ttlSeconds: 3600, metadata: { source: 'test' } });
  assert.match(grant.id, /^pg_/); assert.equal(grant.status, 'active'); assert.equal(grant.active, true); assert.equal(grant.expiresAt, '2026-12-21T01:00:00.000Z'); assert.equal(grant.scopeType, 'session');
  const resolved = svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'full_admin', permissionGrantId: grant.id });
  assert.equal(resolved.permissionProfile, 'owner-authorized'); assert.equal(resolved.grant.id, grant.id); assert.equal(resolved.autonomyLevel, 'L4_EXPLICIT_OWNER_GRANT');
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p2', userId: 'u1', permissionMode: 'full_admin', permissionGrantId: grant.id }), /does not belong to this user and project/);
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p1', userId: 'u2', permissionMode: 'full_admin', permissionGrantId: grant.id }), /does not belong to this user and project/);
  assert.equal(svc.activeGrant({ projectId: 'p2', userId: 'u1' }), null);
  // Expiry is checked at read/run time, not trusted from client state.
  now = new Date('2026-12-21T01:00:01.000Z'); assert.equal(svc.getGrant(grant.id).status, 'expired'); assert.equal(svc.getGrant(grant.id).active, false);
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'full_admin', permissionGrantId: grant.id }), /grant is expired/);
  assert.equal(svc.listGrants({ projectId: 'p1', userId: 'u1' }).length, 0);
  const fresh = svc.createGrant({ userId: 'u1', projectId: 'p1', scopeType: 'task', ttlSeconds: 900 }); const revoked = svc.revokeGrant(fresh.id, { reason: 'test revoke', userId: 'u1' });
  assert.equal(revoked.status, 'revoked'); assert.equal(revoked.revokedReason, 'test revoke');
  assert.throws(() => svc.resolvePromptPermission({ projectId: 'p1', userId: 'u1', permissionMode: 'full_admin', permissionGrantId: fresh.id }), /grant is revoked/);
  const events = svc.events({ projectId: 'p1', userId: 'u1' }); assert.ok(events.some((e) => e.eventType === 'grant_created')); assert.ok(events.some((e) => e.eventType === 'grant_revoked' && e.grantId === fresh.id)); assert.equal(svc.events({ projectId: 'p2' }).filter((e) => e.grantId === fresh.id).length, 0);
  const second = svc.createGrant({ userId: 'u1', projectId: 'p1', scopeType: 'window', ttlSeconds: 600 }); assert.ok(svc.activeGrant({ projectId: 'p1', userId: 'u1' })); assert.equal(svc.revokeAll({ projectId: 'p1', userId: 'u1' }).revoked, 1); assert.equal(svc.revokeGrant(second.id).status, 'revoked');
});

test('permission grant inputs fail closed on invalid scope, duration, mode and owner', () => {
  const db = setup(); const svc = new PermissionService(db);
  assert.throws(() => svc.createGrant({ userId: 'u1', projectId: 'p1', mode: 'manual' }), /only Full Admin Access/);
  assert.throws(() => svc.createGrant({ userId: 'u1', projectId: 'p1', scopeType: 'forever' }), /scopeType must be/);
  assert.throws(() => svc.createGrant({ userId: 'u1', projectId: 'p1', ttlSeconds: 59 }), /ttlSeconds must be an integer/);
  assert.throws(() => svc.createGrant({ userId: 'u1', projectId: 'p1', ttlSeconds: 2592001 }), /ttlSeconds must be an integer/);
  assert.throws(() => svc.createGrant({ userId: 'missing', projectId: 'p1' }), /user not found/);
  assert.throws(() => svc.createGrant({ userId: 'u1', projectId: 'missing' }), /project not found/);
  const g = svc.createGrant({ userId: 'u1', projectId: 'p1', scopeType: 'project_policy', ttlSeconds: 604800 }); assert.equal(g.status, 'active'); assert.equal(g.ttlSeconds, 604800);
  assert.equal(svc.effective({ projectId: 'p1', userId: 'u1' }).activeGrants.length, 1);
});
