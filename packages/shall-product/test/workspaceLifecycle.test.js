import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  WorkspaceLifecycleService, WorkspaceLifecycleError, normalizeWorkspaceName,
  WORKSPACE_LIFECYCLE_STATE_KEY, WORKSPACE_NAME_MAX,
} from '../src/workspaceLifecycle.js';

const FIXED_NOW = '2026-12-21T12:00:00.000Z';

// Mirrors IdentityService.bootstrapOwner's bootstrap data — one tenant, one
// org, one owner, one workspace named "Default" — plus a second owner/tenant,
// a non-owner member, a suspended owner and a user with no org membership.
// No lifecycle metadata exists after bootstrap: there is no default marker.
function setup({ now = () => new Date(FIXED_NOW) } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t1', 'personal', 'Personal'),
      ('t2', 'other', 'Other');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u1', 't1', 'owner@one.invalid', 'Owner One', 'org_owner', 'active'),
      ('u2', 't2', 'owner@two.invalid', 'Owner Two', 'org_owner', 'active'),
      ('u3', 't1', 'admin@one.invalid', 'Admin One', 'org_admin', 'active'),
      ('u4', 't1', 'suspended@one.invalid', 'Suspended Owner', 'org_owner', 'suspended'),
      ('u5', 't1', 'unjoined@one.invalid', 'Unjoined Owner', 'org_owner', 'active'),
      ('u6', 't1', 'engineer@one.invalid', 'Engineer With Owner Membership', 'engineer', 'active');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o1', 't1', 'Org One'),
      ('o2', 't2', 'Org Two'),
      ('o3', 't1', 'Org One Second');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o1', 'u1', 'org_owner'),
      ('o1', 'u3', 'org_admin'),
      ('o1', 'u4', 'org_owner'),
      ('o1', 'u6', 'org_owner'),
      ('o2', 'u2', 'org_owner'),
      ('o3', 'u1', 'org_owner');
    INSERT INTO workspaces (id, org_id, name, created_at) VALUES
      ('w1', 'o1', 'Default', '2026-12-21T09:00:00.000Z'),
      ('w2', 'o1', 'Second', '2026-12-21T09:01:00.000Z'),
      ('w3', 'o2', 'Other Owner', '2026-12-21T09:02:00.000Z'),
      ('w4', 'o3', 'Second Org', '2026-12-21T09:03:00.000Z');
    INSERT INTO projects (id, workspace_id, name, kind, created_at) VALUES
      ('p1', 'w1', 'Project One', 'greenfield', '2026-12-21T09:10:00.000Z'),
      ('p2', 'w1', 'Project Two', 'existing', '2026-12-21T09:11:00.000Z'),
      ('p3', 'w2', 'Project Three', 'greenfield', '2026-12-21T09:12:00.000Z'),
      ('p4', 'w3', 'Project Other', 'greenfield', '2026-12-21T09:13:00.000Z');
  `);
  return { db, svc: new WorkspaceLifecycleService(db, { now }) };
}

function expectError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'WorkspaceLifecycleError');
    assert.ok(error instanceof WorkspaceLifecycleError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  });
}

test('owner-scoped access requires an active organization owner and explicit workspace/organization ids', () => {
  const { db, svc } = setup();

  expectError(() => svc.list(), 'workspace/invalid-input', 400);
  expectError(() => svc.list(null), 'workspace/invalid-input', 400);
  expectError(() => svc.list({ ownerId: 'u3' }), 'workspace/owner-required', 403); // org_admin member
  expectError(() => svc.list({ ownerId: 'u6' }), 'workspace/owner-required', 403); // org_owner membership, engineer role
  expectError(() => svc.list({ ownerId: 'u4' }), 'workspace/owner-required', 403); // suspended org_owner
  expectError(() => svc.list({ ownerId: 'u5' }), 'workspace/owner-required', 403); // no org membership
  expectError(() => svc.list({ ownerId: 'missing' }), 'workspace/owner-required', 403);

  const owned = svc.list({ ownerId: 'u1' });
  assert.deepEqual(owned.map((workspace) => workspace.id), ['w1', 'w2', 'w4']);
  assert.deepEqual(owned.map((workspace) => workspace.isDefault), [false, false, false]);
  assert.deepEqual(owned.map((workspace) => workspace.status), ['active', 'active', 'active']);
  assert.equal(owned.find((workspace) => workspace.id === 'w1').projectCount, 2);
  assert.equal(owned.find((workspace) => workspace.id === 'w2').projectCount, 1);
  assert.equal(owned.find((workspace) => workspace.id === 'w4').projectCount, 0);

  assert.deepEqual(svc.list({ ownerId: 'u1', organizationId: 'o1' }).map((workspace) => workspace.id), ['w1', 'w2']);
  assert.deepEqual(svc.list({ ownerId: 'u2' }).map((workspace) => workspace.id), ['w3']);
  expectError(() => svc.list({ ownerId: 'u1', organizationId: 'o2' }), 'workspace/organization-not-found', 404);
  expectError(() => svc.list({ ownerId: 'u1', organizationId: 'nope' }), 'workspace/organization-not-found', 404);

  // Another owner's workspace is indistinguishable from a missing workspace.
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'w3' }), 'workspace/not-found', 404);
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w3', name: 'Hijacked' }), 'workspace/not-found', 404);
  expectError(() => svc.setDefault({ ownerId: 'u1', workspaceId: 'w3' }), 'workspace/not-found', 404);
  expectError(() => svc.archive({ ownerId: 'u1', workspaceId: 'w3' }), 'workspace/not-found', 404);
  expectError(() => svc.restore({ ownerId: 'u1', workspaceId: 'w3' }), 'workspace/not-found', 404);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w3', confirmName: 'Other Owner' }), 'workspace/not-found', 404);
  expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o2', name: 'Sneaky' }), 'workspace/organization-not-found', 404);

  // Missing ids never fall back to the first workspace/organization.
  expectError(() => svc.get({ ownerId: 'u1' }), 'workspace/invalid-input', 400);
  expectError(() => svc.create({ ownerId: 'u1', name: 'No Organization' }), 'workspace/invalid-input', 400);
  expectError(() => svc.archive({ ownerId: 'u1' }), 'workspace/invalid-input', 400);
  expectError(() => svc.delete({ ownerId: 'u1', confirmName: 'Default' }), 'workspace/invalid-input', 400);

  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c, 0);
});

test('create/get/list validate names, enforce organization-scoped uniqueness and never choose a default', () => {
  const { db, svc } = setup();

  expectError(() => svc.create({ ownerId: 'u1', name: 'No Org' }), 'workspace/invalid-input', 400);
  expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o1' }), 'workspace/invalid-name', 400);

  const created = svc.create({ ownerId: 'u1', organizationId: 'o1', name: '  Alpha   Team  ' });
  assert.match(created.id, /^w_[0-9a-f]{16}$/);
  assert.deepEqual(created, {
    id: created.id, organizationId: 'o1', name: 'Alpha Team', status: 'active', isDefault: false,
    createdAt: FIXED_NOW, archivedAt: null, archivedBy: null, projectCount: 0,
  });
  assert.equal(db.prepare('SELECT org_id, name FROM workspaces WHERE id = ?').get(created.id).name, 'Alpha Team');
  assert.equal(db.prepare('SELECT org_id, name FROM workspaces WHERE id = ?').get(created.id).org_id, 'o1');
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: created.id }).name, 'Alpha Team');

  expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o1', name: ' alpha   TEAM ' }), 'workspace/name-conflict', 409);
  const otherOrgSameName = svc.create({ ownerId: 'u1', organizationId: 'o3', name: 'Alpha Team' });
  const otherOwnerSameName = svc.create({ ownerId: 'u2', organizationId: 'o2', name: 'Alpha Team' });
  assert.equal(otherOrgSameName.name, 'Alpha Team');
  assert.equal(otherOwnerSameName.name, 'Alpha Team');

  for (const bad of ['', '   ', 'a\nb', 'a\tb', 'a\u0000b', 42, null, undefined, {}, ['x'],
    'x'.repeat(WORKSPACE_NAME_MAX + 1), ` ${'x'.repeat(WORKSPACE_NAME_MAX + 1)} `, 'x'.repeat(1025)]) {
    expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o1', name: bad }), 'workspace/invalid-name', 400);
  }
  const maxName = 'M'.repeat(WORKSPACE_NAME_MAX);
  const maxCreated = svc.create({ ownerId: 'u1', organizationId: 'o1', name: maxName });
  assert.equal(maxCreated.name, maxName);

  const listed = svc.list({ ownerId: 'u1' });
  assert.equal(listed.length, 6);
  assert.deepEqual(listed.slice(0, 3).map((workspace) => workspace.id), ['w1', 'w2', 'w4']);
  assert.deepEqual(new Set(listed.slice(3).map((workspace) => workspace.id)),
    new Set([created.id, otherOrgSameName.id, maxCreated.id]));
  assert.deepEqual(svc.list({ ownerId: 'u1', organizationId: 'o1' }).map((workspace) => workspace.id).slice(0, 2), ['w1', 'w2']);
  assert.equal(svc.list({ ownerId: 'u1', organizationId: 'o1' }).length, 4);
  assert.ok(svc.list({ ownerId: 'u1', organizationId: 'o1' }).every((workspace) => workspace.isDefault === false));
  expectError(() => svc.list({ ownerId: 'u1', includeArchived: 'yes' }), 'workspace/invalid-input', 400);
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'missing' }), 'workspace/not-found', 404);

  assert.equal(normalizeWorkspaceName('  A   B '), 'A B');
  expectError(() => normalizeWorkspaceName('A\nB'), 'workspace/invalid-name', 400);
  expectError(() => normalizeWorkspaceName(7), 'workspace/invalid-name', 400);
});

test('update renames active workspaces, keeps names unique and refuses archived workspaces', () => {
  const { db, svc } = setup();

  const renamed = svc.update({ ownerId: 'u1', workspaceId: 'w2', name: '  Renamed   Workspace ' });
  assert.equal(renamed.name, 'Renamed Workspace');
  assert.equal(renamed.status, 'active');
  assert.equal(renamed.projectCount, 1);
  assert.equal(renamed.createdAt, '2026-12-21T09:01:00.000Z');
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w2').name, 'Renamed Workspace');

  // Changing only case is not a conflict with itself.
  assert.equal(svc.update({ ownerId: 'u1', workspaceId: 'w2', name: 'renamed workspace' }).name, 'renamed workspace');
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w2', name: ' default ' }), 'workspace/name-conflict', 409);
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w2', name: '  ' }), 'workspace/invalid-name', 400);
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'missing', name: 'X' }), 'workspace/not-found', 404);
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w3', name: 'X' }), 'workspace/not-found', 404);
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w2').name, 'renamed workspace');
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w1').name, 'Default');

  const archived = svc.archive({ ownerId: 'u1', workspaceId: 'w2' });
  assert.equal(archived.status, 'archived');
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w2', name: 'Nope' }), 'workspace/archived', 409);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w2' }).name, 'renamed workspace');
});

test('archive/restore and explicit default are durable, block the default and preserve projects', () => {
  const { db, svc } = setup();
  const now = () => new Date(FIXED_NOW);

  // "Default" is only a name; no default is inferred from it or from insertion order.
  const initial = svc.get({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(initial.name, 'Default');
  assert.equal(initial.isDefault, false);
  assert.equal(initial.status, 'active');
  assert.equal(svc.archive({ ownerId: 'u1', workspaceId: 'w1' }).status, 'archived');
  assert.equal(svc.restore({ ownerId: 'u1', workspaceId: 'w1' }).status, 'active');

  const defaulted = svc.setDefault({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(defaulted.isDefault, true);
  assert.deepEqual(svc.get({ ownerId: 'u1', workspaceId: 'w1' }), defaulted);
  expectError(() => svc.archive({ ownerId: 'u1', workspaceId: 'w1' }), 'workspace/default-protected', 409);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w1', confirmName: 'Default', moveProjectsTo: 'w2' }), 'workspace/default-protected', 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE workspace_id = ?').get('w1').c, 2);

  const secondDefault = svc.setDefault({ ownerId: 'u1', workspaceId: 'w2' });
  assert.equal(secondDefault.isDefault, true);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w1' }).isDefault, false);
  // Defaults are per organization, so org-o3's default is independent.
  const orgDefault = svc.setDefault({ ownerId: 'u1', workspaceId: 'w4' });
  assert.equal(orgDefault.isDefault, true);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w2' }).isDefault, true);

  const archived = svc.archive({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(archived.status, 'archived');
  assert.equal(archived.archivedAt, FIXED_NOW);
  assert.equal(archived.archivedBy, 'u1');
  assert.equal(archived.projectCount, 2);
  assert.deepEqual(svc.list({ ownerId: 'u1' }).map((workspace) => workspace.id), ['w2', 'w4']);
  assert.deepEqual(svc.list({ ownerId: 'u1', includeArchived: true }).map((workspace) => workspace.id), ['w1', 'w2', 'w4']);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w1' }).status, 'archived');
  expectError(() => svc.update({ ownerId: 'u1', workspaceId: 'w1', name: 'Other' }), 'workspace/archived', 409);
  expectError(() => svc.setDefault({ ownerId: 'u1', workspaceId: 'w1' }), 'workspace/archived', 409);
  // Archived names stay reserved so restore cannot create ambiguity.
  expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o1', name: 'Default' }), 'workspace/name-conflict', 409);
  const archivedAgain = svc.archive({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(archivedAgain.archivedAt, FIXED_NOW);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE workspace_id = ?').get('w1').c, 2);
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w1').name, 'Default');

  // Lifecycle state survives a new service instance and does not disturb other settings.
  db.prepare("INSERT INTO workforce_settings (key, value_json) VALUES ('active_project', ?)").run(JSON.stringify({ id: 'p1' }));
  const svc2 = new WorkspaceLifecycleService(db, { now });
  assert.equal(svc2.get({ ownerId: 'u1', workspaceId: 'w1' }).status, 'archived');
  assert.equal(svc2.get({ ownerId: 'u1', workspaceId: 'w2' }).isDefault, true);
  assert.equal(svc2.get({ ownerId: 'u1', workspaceId: 'w4' }).isDefault, true);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get().value_json), { id: 'p1' });
  expectError(() => svc2.archive({ ownerId: 'u1', workspaceId: 'w2' }), 'workspace/default-protected', 409);

  const restored = svc2.restore({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(restored.status, 'active');
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.archivedBy, null);
  assert.equal(restored.projectCount, 2);
  const restoredAgain = svc2.restore({ ownerId: 'u1', workspaceId: 'w1' });
  assert.equal(restoredAgain.status, 'active');
  assert.deepEqual(svc2.list({ ownerId: 'u1' }).map((workspace) => workspace.id), ['w1', 'w2', 'w4']);
  assert.equal(svc2.update({ ownerId: 'u1', workspaceId: 'w1', name: 'Default Restored' }).name, 'Default Restored');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE workspace_id = ?').get('w1').c, 2);
  expectError(() => svc2.setDefault({ ownerId: 'u1', workspaceId: 'w3' }), 'workspace/not-found', 404);
});

test('delete requires the exact name, protects the default and only removes non-empty workspaces after an explicit project move', () => {
  const { db, svc } = setup();
  svc.setDefault({ ownerId: 'u1', workspaceId: 'w1' });

  // The default is protected even when every other confirmation is supplied.
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w1', confirmName: 'Default', moveProjectsTo: 'w2' }), 'workspace/default-protected', 409);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w1', confirmName: 'wrong' }), 'workspace/default-protected', 409);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w1' }).projectCount, 2);

  const scratch = svc.create({ ownerId: 'u1', organizationId: 'o1', name: 'Scratch' });
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: scratch.id }), 'workspace/confirmation-required', 400);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: scratch.id, confirmName: 'scratch' }), 'workspace/confirmation-required', 400);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: scratch.id, confirmName: 'Other' }), 'workspace/confirmation-required', 400);
  const deletedEmpty = svc.deleteSafeguard({ ownerId: 'u1', workspaceId: scratch.id, confirmName: '  Scratch  ' });
  assert.deepEqual(deletedEmpty, {
    deleted: true, workspaceId: scratch.id, organizationId: 'o1', name: 'Scratch',
    movedProjectCount: 0, movedProjectsTo: null,
  });
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: scratch.id }), 'workspace/not-found', 404);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: scratch.id, confirmName: 'Scratch' }), 'workspace/not-found', 404);

  // A non-empty workspace is never deleted and its projects are never orphaned without a move target.
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second' }), 'workspace/not-empty', 409);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w2' }).projectCount, 1);
  assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get('p3').workspace_id, 'w2');

  const target = svc.create({ ownerId: 'u1', organizationId: 'o1', name: 'Frozen Target' });
  svc.archive({ ownerId: 'u1', workspaceId: target.id });
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: 'w2' }), 'workspace/invalid-move-target', 400);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: target.id }), 'workspace/move-target-archived', 409);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: 'w3' }), 'workspace/move-target-not-found', 404);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: 'missing' }), 'workspace/move-target-not-found', 404);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: 'w4' }), 'workspace/move-target-not-found', 404);
  // Failed guards must leave the source workspace and its project untouched.
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w2' }).projectCount, 1);
  assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get('p3').workspace_id, 'w2');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c, 5);

  const moved = svc.delete({ ownerId: 'u1', workspaceId: 'w2', confirmName: 'Second', moveProjectsTo: 'w1' });
  assert.deepEqual(moved, {
    deleted: true, workspaceId: 'w2', organizationId: 'o1', name: 'Second',
    movedProjectCount: 1, movedProjectsTo: 'w1',
  });
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'w2' }), 'workspace/not-found', 404);
  assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get('p3').workspace_id, 'w1');
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w1' }).projectCount, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 4); // other owner's project stays
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects WHERE workspace_id = ?').get('w3').c, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  // Deleting an archived (non-default, empty) workspace also clears its archive marker.
  const purged = svc.delete({ ownerId: 'u1', workspaceId: target.id, confirmName: 'Frozen Target' });
  assert.equal(purged.deleted, true);
  assert.equal(svc.list({ ownerId: 'u1', includeArchived: true }).some((workspace) => workspace.id === target.id), false);
  assert.equal(svc.get({ ownerId: 'u1', workspaceId: 'w1' }).isDefault, true);
});

test('malformed lifecycle state and storage failures are deterministic without corrupting unrelated settings', () => {
  const { db, svc } = setup();

  db.prepare("INSERT INTO workforce_settings (key, value_json) VALUES ('active_project', ?)").run(JSON.stringify({ id: 'p1' }));
  const archived = svc.archive({ ownerId: 'u1', workspaceId: 'w2' });
  assert.equal(archived.status, 'archived');
  const stored = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
  const state = JSON.parse(stored.value_json);
  assert.equal(state.version, 1);
  assert.ok(state.archived.w2);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get().value_json), { id: 'p1' });

  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', WORKSPACE_LIFECYCLE_STATE_KEY);
  expectError(() => svc.list({ ownerId: 'u1' }), 'workspace/state-corrupt', 500);
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'w2' }), 'workspace/state-corrupt', 500);
  expectError(() => svc.create({ ownerId: 'u1', organizationId: 'o1', name: 'After Corrupt' }), 'workspace/state-corrupt', 500);
  expectError(() => svc.archive({ ownerId: 'u1', workspaceId: 'w1' }), 'workspace/state-corrupt', 500);
  expectError(() => svc.delete({ ownerId: 'u1', workspaceId: 'w1', confirmName: 'Default' }), 'workspace/state-corrupt', 500);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM workspaces WHERE name = 'After Corrupt'").get().c, 0);
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = ?').get('w1').name, 'Default');

  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
    .run(JSON.stringify({ version: 99, defaultsByOrg: {}, archived: {} }), WORKSPACE_LIFECYCLE_STATE_KEY);
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'w1' }), 'workspace/state-corrupt', 500);
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
    .run(JSON.stringify({ version: 1, defaultsByOrg: { o1: 42 }, archived: {} }), WORKSPACE_LIFECYCLE_STATE_KEY);
  expectError(() => svc.list({ ownerId: 'u1' }), 'workspace/state-corrupt', 500);
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
    .run(JSON.stringify({ version: 1, defaultsByOrg: {}, archived: { w2: { archivedAt: 42 } } }), WORKSPACE_LIFECYCLE_STATE_KEY);
  expectError(() => svc.restore({ ownerId: 'u1', workspaceId: 'w2' }), 'workspace/state-corrupt', 500);
  // Existence is checked before lifecycle state: a missing id is still a clean 404.
  expectError(() => svc.get({ ownerId: 'u1', workspaceId: 'missing' }), 'workspace/not-found', 404);
});
