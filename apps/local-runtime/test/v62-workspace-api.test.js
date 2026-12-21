// V6.2 workspace lifecycle HTTP wiring: owner-scoped routes over the existing
// merged WorkspaceLifecycleService, bootstrap default registration, error
// status/code mapping, and additive project API workspaceId view/filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

function setup() {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false });
}

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

async function createWorkspace(app, organizationId, name) {
  const res = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId, name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.workspace;
}

async function createProject(app, workspaceId, name) {
  // V6.2: project creation always names its workspace explicitly.
  assert.ok(workspaceId, 'createProject fixture requires an explicit workspaceId');
  const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project;
}

function seedForeignTenant(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t_v62_foreign', 'v62-foreign', 'Foreign');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o_v62_foreign', 't_v62_foreign', 'Foreign Org');
    INSERT INTO workspaces (id, org_id, name) VALUES ('w_v62_foreign', 'o_v62_foreign', 'Foreign Workspace');
  `);
}

function seedSecondOwnerOrg(db, bootstrap) {
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, (SELECT tenant_id FROM organizations WHERE id = ?), ?)')
    .run('o_v62_second', bootstrap.orgId, 'Second Org');
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, 'org_owner')")
    .run('o_v62_second', bootstrap.owner.id);
}

test('V6.2 workspace API: bootstrap workspace is explicitly default; list/get/create/patch round-trip', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    const listed = await req(app, '/api/v1/workspaces');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.workspaces.length, 1);
    const boot = listed.body.workspaces[0];
    assert.equal(boot.id, bootstrap.workspaceId);
    assert.equal(boot.organizationId, bootstrap.orgId);
    assert.equal(boot.name, 'Default');
    assert.equal(boot.isDefault, true);
    assert.equal(boot.status, 'active');
    assert.equal(boot.projectCount, 0);
    assert.equal(boot.archivedAt, null);
    assert.equal(boot.archivedBy, null);
    assert.equal(typeof boot.createdAt, 'string');

    // The default is recorded in the service's namespaced settings document
    // through setDefault at bootstrap, not inferred from name or row order.
    const stateRow = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_lifecycle_v1'").get();
    assert.ok(stateRow, 'boot must persist an explicit default');
    assert.equal(JSON.parse(stateRow.value_json).defaultsByOrg[bootstrap.orgId], bootstrap.workspaceId);

    const got = await req(app, `/api/v1/workspaces/${boot.id}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.workspace, boot);

    // ownerId in the request is ignored: the server-bound bootstrap owner is used.
    const created = await req(app, '/api/v1/workspaces', {
      method: 'POST', body: { organizationId: bootstrap.orgId, name: '  Product   Studio  ', ownerId: 'u_forged' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const ws = created.body.workspace;
    assert.equal(ws.name, 'Product Studio');
    assert.equal(ws.isDefault, false);
    assert.equal(ws.status, 'active');
    assert.equal(ws.organizationId, bootstrap.orgId);
    assert.equal(ws.projectCount, 0);
    assert.match(ws.id, /^w_[0-9a-f]{16}$/);

    const patched = await req(app, `/api/v1/workspaces/${ws.id}`, { method: 'PATCH', body: { name: 'Product Studio Two' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.workspace.name, 'Product Studio Two');
    assert.equal(patched.body.workspace.id, ws.id);

    const after = await req(app, '/api/v1/workspaces');
    assert.equal(after.body.workspaces.length, 2);
    const byId = Object.fromEntries(after.body.workspaces.map((w) => [w.id, w]));
    assert.ok(byId[boot.id] && byId[ws.id]);
    assert.equal(byId[boot.id].isDefault, true, 'creating a workspace never moves the default');
    assert.equal(byId[ws.id].isDefault, false);
  } finally { db.close(); }
});

test('V6.2 workspace API: list filters by organizationId and includeArchived with owner-only scope', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    seedSecondOwnerOrg(db, bootstrap);
    seedForeignTenant(db);
    const alpha = await createWorkspace(app, bootstrap.orgId, 'Alpha');
    const beta = await createWorkspace(app, 'o_v62_second', 'Beta');

    const archived = await req(app, `/api/v1/workspaces/${alpha.id}/archive`, { method: 'POST' });
    assert.equal(archived.status, 200);

    const activeOnly = await req(app, '/api/v1/workspaces');
    assert.equal(activeOnly.status, 200);
    assert.deepEqual(new Set(activeOnly.body.workspaces.map((w) => w.id)), new Set([bootstrap.workspaceId, beta.id]));

    for (const truthy of ['true', '1']) {
      const all = await req(app, `/api/v1/workspaces?includeArchived=${truthy}`);
      assert.equal(all.status, 200, truthy);
      assert.equal(all.body.workspaces.length, 3);
      assert.equal(all.body.workspaces.find((w) => w.id === alpha.id).status, 'archived');
    }
    for (const falsy of ['false', '0']) {
      const list = await req(app, `/api/v1/workspaces?includeArchived=${falsy}`);
      assert.equal(list.status, 200, falsy);
      assert.ok(!list.body.workspaces.some((w) => w.id === alpha.id));
      assert.equal(list.body.workspaces.length, 2);
    }

    const ownOrg = await req(app, `/api/v1/workspaces?organizationId=${bootstrap.orgId}&includeArchived=1`);
    assert.equal(ownOrg.status, 200);
    assert.deepEqual(new Set(ownOrg.body.workspaces.map((w) => w.id)), new Set([bootstrap.workspaceId, alpha.id]));

    const secondOrg = await req(app, '/api/v1/workspaces?organizationId=o_v62_second');
    assert.equal(secondOrg.status, 200);
    assert.deepEqual(secondOrg.body.workspaces.map((w) => w.id), [beta.id]);

    const invalidBoolean = await req(app, '/api/v1/workspaces?includeArchived=maybe');
    assert.equal(invalidBoolean.status, 400);
    assert.equal(invalidBoolean.body.code, 'workspace/invalid-input');

    const unknownOrg = await req(app, '/api/v1/workspaces?organizationId=o_v62_missing');
    assert.equal(unknownOrg.status, 404);
    assert.equal(unknownOrg.body.code, 'workspace/organization-not-found');

    const foreignOrg = await req(app, '/api/v1/workspaces?organizationId=o_v62_foreign');
    assert.equal(foreignOrg.status, 404, 'another tenant organization must never be listed');
    assert.equal(foreignOrg.body.code, 'workspace/organization-not-found');
  } finally { db.close(); }
});

test('V6.2 workspace API: explicit default switch, archive/restore, and default protections', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];

    // The default cannot be archived or deleted, even with confirmation/target.
    const blockedArchive = await req(app, `/api/v1/workspaces/${boot.id}/archive`, { method: 'POST' });
    assert.equal(blockedArchive.status, 409);
    assert.equal(blockedArchive.body.code, 'workspace/default-protected');
    const blockedDelete = await req(app, `/api/v1/workspaces/${boot.id}`, {
      method: 'DELETE', body: { confirmName: boot.name, moveProjectsTo: boot.id },
    });
    assert.equal(blockedDelete.status, 409);
    assert.equal(blockedDelete.body.code, 'workspace/default-protected');

    const second = await createWorkspace(app, bootstrap.orgId, 'Second');
    const blockedWithTarget = await req(app, `/api/v1/workspaces/${boot.id}`, {
      method: 'DELETE', body: { confirmName: boot.name, moveProjectsTo: second.id },
    });
    assert.equal(blockedWithTarget.status, 409);
    assert.equal(blockedWithTarget.body.code, 'workspace/default-protected');

    // Only an explicit /default call switches the default.
    const madeDefault = await req(app, `/api/v1/workspaces/${second.id}/default`, { method: 'POST' });
    assert.equal(madeDefault.status, 200);
    assert.equal(madeDefault.body.workspace.isDefault, true);
    assert.equal(madeDefault.body.workspace.id, second.id);
    const oldDefault = await req(app, `/api/v1/workspaces/${boot.id}`);
    assert.equal(oldDefault.body.workspace.isDefault, false);

    // The previous default is now a normal non-default workspace: archive it.
    const archived = await req(app, `/api/v1/workspaces/${boot.id}/archive`, { method: 'POST' });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.workspace.status, 'archived');
    assert.equal(archived.body.workspace.isDefault, false);
    assert.equal(typeof archived.body.workspace.archivedAt, 'string');
    assert.equal(archived.body.workspace.archivedBy, bootstrap.owner.id);
    const archivedAgain = await req(app, `/api/v1/workspaces/${boot.id}/archive`, { method: 'POST' });
    assert.equal(archivedAgain.status, 200, 'archive is idempotent');
    assert.equal(archivedAgain.body.workspace.archivedAt, archived.body.workspace.archivedAt);

    const readable = await req(app, `/api/v1/workspaces/${boot.id}`);
    assert.equal(readable.status, 200, 'archived workspaces remain readable');
    assert.equal(readable.body.workspace.status, 'archived');
    const hidden = await req(app, '/api/v1/workspaces');
    assert.ok(!hidden.body.workspaces.some((w) => w.id === boot.id));
    const shown = await req(app, '/api/v1/workspaces?includeArchived=true');
    assert.equal(shown.body.workspaces.find((w) => w.id === boot.id).status, 'archived');

    const renameArchived = await req(app, `/api/v1/workspaces/${boot.id}`, { method: 'PATCH', body: { name: 'Revived' } });
    assert.equal(renameArchived.status, 409);
    assert.equal(renameArchived.body.code, 'workspace/archived');
    const defaultArchived = await req(app, `/api/v1/workspaces/${boot.id}/default`, { method: 'POST' });
    assert.equal(defaultArchived.status, 409);
    assert.equal(defaultArchived.body.code, 'workspace/archived');

    // The current default stays protected.
    const blockedCurrent = await req(app, `/api/v1/workspaces/${second.id}/archive`, { method: 'POST' });
    assert.equal(blockedCurrent.status, 409);
    assert.equal(blockedCurrent.body.code, 'workspace/default-protected');

    // Restore is idempotent, clears the archive marker, and allows updates again.
    const restored = await req(app, `/api/v1/workspaces/${boot.id}/restore`, { method: 'POST' });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.workspace.status, 'active');
    assert.equal(restored.body.workspace.archivedAt, null);
    assert.equal(restored.body.workspace.archivedBy, null);
    const restoredAgain = await req(app, `/api/v1/workspaces/${boot.id}/restore`, { method: 'POST' });
    assert.equal(restoredAgain.status, 200, 'restore is idempotent');
    assert.equal(restoredAgain.body.workspace.status, 'active');
    const renamed = await req(app, `/api/v1/workspaces/${boot.id}`, { method: 'PATCH', body: { name: 'Bootstrap Renamed' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.workspace.name, 'Bootstrap Renamed');
  } finally { db.close(); }
});

test('V6.2 workspace API: delete requires exact confirmation plus explicit move target; failures change nothing', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];
    const alpha = await createWorkspace(app, bootstrap.orgId, 'Alpha');
    const beta = await createWorkspace(app, bootstrap.orgId, 'Beta');
    const frozen = await createWorkspace(app, bootstrap.orgId, 'Frozen');
    const empty = await createWorkspace(app, bootstrap.orgId, 'Empty');

    const p1 = await createProject(app, alpha.id, 'Alpha One');
    const p2 = await createProject(app, alpha.id, 'Alpha Two');
    const p3 = await createProject(app, beta.id, 'Beta One');
    assert.equal(p1.workspaceId, alpha.id, 'POST /projects view carries additive workspaceId');
    assert.equal(p1.workspace_id, alpha.id);
    assert.equal(p3.workspaceId, beta.id);

    const archivedFrozen = await req(app, `/api/v1/workspaces/${frozen.id}/archive`, { method: 'POST' });
    assert.equal(archivedFrozen.status, 200);

    // Default is protected before confirmation is even considered.
    const defaultDelete = await req(app, `/api/v1/workspaces/${boot.id}`, {
      method: 'DELETE', body: { confirmName: boot.name, moveProjectsTo: beta.id },
    });
    assert.equal(defaultDelete.status, 409);
    assert.equal(defaultDelete.body.code, 'workspace/default-protected');

    // Confirmation is required and must match the exact (case-sensitive) name.
    for (const body of [undefined, {}, { confirmName: '' }, { confirmName: 'alpha' }, { confirmName: 'Alph' }]) {
      const res = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', ...(body === undefined ? {} : { body }) });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.code, 'workspace/confirmation-required');
      assert.deepEqual(res.body.details, { workspaceId: alpha.id, expectedName: 'Alpha' });
    }

    // A non-empty workspace without an explicit move target is refused.
    const notEmpty = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', body: { confirmName: 'Alpha' } });
    assert.equal(notEmpty.status, 409);
    assert.equal(notEmpty.body.code, 'workspace/not-empty');
    assert.deepEqual(notEmpty.body.details, { workspaceId: alpha.id, projectCount: 2 });

    const selfMove = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', body: { confirmName: 'Alpha', moveProjectsTo: alpha.id } });
    assert.equal(selfMove.status, 400);
    assert.equal(selfMove.body.code, 'workspace/invalid-move-target');

    const missingTarget = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', body: { confirmName: 'Alpha', moveProjectsTo: 'w_v62_missing' } });
    assert.equal(missingTarget.status, 404);
    assert.equal(missingTarget.body.code, 'workspace/move-target-not-found');

    const archivedTarget = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', body: { confirmName: 'Alpha', moveProjectsTo: frozen.id } });
    assert.equal(archivedTarget.status, 409);
    assert.equal(archivedTarget.body.code, 'workspace/move-target-archived');

    // A workspace in another (owned) organization is not a valid move target.
    seedSecondOwnerOrg(db, bootstrap);
    const otherOrgWorkspace = await createWorkspace(app, 'o_v62_second', 'Other Org Workspace');
    const crossOrgTarget = await req(app, `/api/v1/workspaces/${alpha.id}`, { method: 'DELETE', body: { confirmName: 'Alpha', moveProjectsTo: otherOrgWorkspace.id } });
    assert.equal(crossOrgTarget.status, 404);
    assert.equal(crossOrgTarget.body.code, 'workspace/move-target-not-found');

    // Every failed guard left workspace/project rows untouched.
    assert.equal(db.prepare('SELECT COUNT(*) c FROM workspaces WHERE id = ?').get(alpha.id).c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects WHERE workspace_id = ?').get(alpha.id).c, 2);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 3);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    // Path/body workspace id disagreement is refused before the service runs.
    const mismatch = await req(app, `/api/v1/workspaces/${alpha.id}`, {
      method: 'DELETE', body: { workspaceId: beta.id, confirmName: 'Alpha', moveProjectsTo: beta.id },
    });
    assert.equal(mismatch.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects WHERE workspace_id = ?').get(alpha.id).c, 2);

    // Successful guarded delete: projects are moved, never deleted.
    const deleted = await req(app, `/api/v1/workspaces/${alpha.id}`, {
      method: 'DELETE', body: { confirmName: 'Alpha', moveProjectsTo: beta.id },
    });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual(deleted.body, {
      deleted: true, workspaceId: alpha.id, organizationId: bootstrap.orgId,
      name: 'Alpha', movedProjectCount: 2, movedProjectsTo: beta.id,
    });
    assert.equal((await req(app, `/api/v1/workspaces/${alpha.id}`)).status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects WHERE workspace_id = ?').get(alpha.id).c, 0);
    assert.deepEqual(
      db.prepare('SELECT id FROM projects WHERE workspace_id = ? ORDER BY id').all(beta.id).map((r) => r.id).sort(),
      [p1.id, p2.id, p3.id].sort(),
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const betaProjects = await req(app, `/api/v1/projects?workspaceId=${beta.id}`);
    assert.equal(betaProjects.status, 200);
    assert.equal(betaProjects.body.projects.length, 3);
    assert.ok(betaProjects.body.projects.every((p) => p.workspaceId === beta.id));

    // confirmed empty workspace delete needs no target
    const emptyDelete = await req(app, `/api/v1/workspaces/${empty.id}`, { method: 'DELETE', body: { confirmName: 'Empty' } });
    assert.equal(emptyDelete.status, 200);
    assert.equal(emptyDelete.body.deleted, true);
    assert.equal(emptyDelete.body.movedProjectCount, 0);
    assert.equal(emptyDelete.body.movedProjectsTo, null);

    // Unknown workspace / already deleted workspace is a plain 404.
    const missing = await req(app, '/api/v1/workspaces/w_v62_missing', { method: 'DELETE', body: { confirmName: 'x' } });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'workspace/not-found');

    // An archived non-default workspace can be deleted when projects are moved.
    const archiveBeta = await req(app, `/api/v1/workspaces/${beta.id}/archive`, { method: 'POST' });
    assert.equal(archiveBeta.status, 200);
    const deletedArchived = await req(app, `/api/v1/workspaces/${beta.id}`, {
      method: 'DELETE', body: { confirmName: 'Beta', moveProjectsTo: boot.id },
    });
    assert.equal(deletedArchived.status, 200);
    assert.equal(deletedArchived.body.movedProjectCount, 3);
    assert.equal(deletedArchived.body.movedProjectsTo, boot.id);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects WHERE workspace_id = ?').get(boot.id).c, 3);
  } finally { db.close(); }
});

test('V6.2 workspace API: service errors keep status/code/details; owner is bound and state corrupt fails closed', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    seedForeignTenant(db);
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];

    // 400 invalid input / name
    const missingOrg = await req(app, '/api/v1/workspaces', { method: 'POST', body: { name: 'No Org' } });
    assert.equal(missingOrg.status, 400);
    assert.equal(missingOrg.body.code, 'workspace/invalid-input');
    assert.equal(missingOrg.body.details.field, 'organizationId');

    const badName = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId: bootstrap.orgId, name: 'Bad\u0000Name' } });
    assert.equal(badName.status, 400);
    assert.equal(badName.body.code, 'workspace/invalid-name');

    const duplicate = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId: bootstrap.orgId, name: 'default' } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'workspace/name-conflict');
    assert.equal(duplicate.body.details.organizationId, bootstrap.orgId);

    // Malformed JSON is handled like an empty body, not an unhandled 500.
    const malformed = await app.request('/api/v1/workspaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'workspace/invalid-input');

    // 404 not-found and no cross-tenant access through any route
    for (const [method, path, body] of [
      ['GET', '/api/v1/workspaces/w_v62_missing'],
      ['PATCH', '/api/v1/workspaces/w_v62_missing', { name: 'Nope' }],
      ['POST', '/api/v1/workspaces/w_v62_missing/default'],
      ['POST', '/api/v1/workspaces/w_v62_missing/archive'],
      ['POST', '/api/v1/workspaces/w_v62_missing/restore'],
      ['DELETE', '/api/v1/workspaces/w_v62_missing', { confirmName: 'Nope' }],
    ]) {
      const res = await req(app, path, { method, ...(body ? { body } : {}) });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.body.code, 'workspace/not-found', `${method} ${path}`);
    }
    for (const [method, path, body] of [
      ['GET', '/api/v1/workspaces/w_v62_foreign'],
      ['PATCH', '/api/v1/workspaces/w_v62_foreign', { name: 'Stolen' }],
      ['POST', '/api/v1/workspaces/w_v62_foreign/default'],
      ['POST', '/api/v1/workspaces/w_v62_foreign/archive'],
      ['POST', '/api/v1/workspaces/w_v62_foreign/restore'],
      ['DELETE', '/api/v1/workspaces/w_v62_foreign', { confirmName: 'Foreign Workspace' }],
    ]) {
      const res = await req(app, path, { method, ...(body ? { body } : {}) });
      assert.equal(res.status, 404, `${method} ${path} must not reveal another tenant`);
      assert.equal(res.body.code, 'workspace/not-found');
    }
    const foreignCreate = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId: 'o_v62_foreign', name: 'Intrude' } });
    assert.equal(foreignCreate.status, 404);
    assert.equal(foreignCreate.body.code, 'workspace/organization-not-found');

    // Path/body/query id agreement guards on mutating routes.
    const second = await createWorkspace(app, bootstrap.orgId, 'Second');
    const patchMismatch = await req(app, `/api/v1/workspaces/${second.id}`, { method: 'PATCH', body: { workspaceId: boot.id, name: 'X' } });
    assert.equal(patchMismatch.status, 400);
    assert.equal(patchMismatch.body.code, undefined);
    assert.equal((await req(app, `/api/v1/workspaces/${second.id}`)).body.workspace.name, 'Second');
    const actionMismatch = await req(app, `/api/v1/workspaces/${second.id}/archive?workspaceId=${boot.id}`, { method: 'POST' });
    assert.equal(actionMismatch.status, 400);
    assert.equal((await req(app, `/api/v1/workspaces/${second.id}`)).body.workspace.status, 'active');
    const matchingIds = await req(app, `/api/v1/workspaces/${second.id}/default`, { method: 'POST', body: { workspaceId: second.id } });
    assert.equal(matchingIds.status, 200);
    assert.equal(matchingIds.body.workspace.isDefault, true);

    // 403 owner-required: the server-bound owner must still be an active org_owner.
    db.prepare("UPDATE users SET role = 'org_admin' WHERE id = ?").run(bootstrap.owner.id);
    const notOwner = await req(app, '/api/v1/workspaces');
    assert.equal(notOwner.status, 403);
    assert.equal(notOwner.body.code, 'workspace/owner-required');
    db.prepare("UPDATE users SET role = 'org_owner' WHERE id = ?").run(bootstrap.owner.id);
    assert.equal((await req(app, '/api/v1/workspaces')).status, 200);

    // 500 state-corrupt fails closed with the service code.
    db.prepare("UPDATE workforce_settings SET value_json = ? WHERE key = 'workspace_lifecycle_v1'").run('{not json');
    const corrupt = await req(app, '/api/v1/workspaces');
    assert.equal(corrupt.status, 500);
    assert.equal(corrupt.body.code, 'workspace/state-corrupt');
    assert.match(corrupt.body.error, /workspace lifecycle state is invalid/);
  } finally { db.close(); }
});

test('V6.2 project API: additive workspaceId view, authorized filter, no implicit creation workspace', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    seedForeignTenant(db);
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];
    const alpha = await createWorkspace(app, bootstrap.orgId, 'Alpha');
    const beta = await createWorkspace(app, bootstrap.orgId, 'Beta');
    const pa = await createProject(app, alpha.id, 'Alpha Project');
    const pb = await createProject(app, beta.id, 'Beta Project');

    const all = await req(app, '/api/v1/projects');
    assert.equal(all.status, 200);
    assert.equal(all.body.projects.length, 2);
    for (const p of all.body.projects) {
      assert.equal(typeof p.workspaceId, 'string');
      for (const legacy of ['id', 'name', 'kind', 'description', 'created_at', 'work_items', 'open_items', 'active']) {
        assert.ok(Object.hasOwn(p, legacy), `legacy project view field ${legacy} must remain`);
      }
    }
    const byId = Object.fromEntries(all.body.projects.map((p) => [p.id, p]));
    assert.equal(byId[pa.id].workspaceId, alpha.id);
    assert.equal(byId[pb.id].workspaceId, beta.id);

    const filteredAlpha = await req(app, `/api/v1/projects?workspaceId=${alpha.id}`);
    assert.equal(filteredAlpha.status, 200);
    assert.deepEqual(filteredAlpha.body.projects.map((p) => p.id), [pa.id]);
    assert.equal(filteredAlpha.body.projects[0].workspaceId, alpha.id);

    // Empty workspaceId keeps the legacy unfiltered list.
    const unfiltered = await req(app, '/api/v1/projects?workspaceId=');
    assert.equal(unfiltered.status, 200);
    assert.equal(unfiltered.body.projects.length, 2);

    // Unknown or cross-tenant workspace ids are a plain 404 and never list projects.
    const unknownFilter = await req(app, '/api/v1/projects?workspaceId=w_v62_missing');
    assert.equal(unknownFilter.status, 404);
    assert.match(unknownFilter.body.error, /workspace not found/);
    assert.equal(unknownFilter.body.projects, undefined);
    const foreignFilter = await req(app, '/api/v1/projects?workspaceId=w_v62_foreign');
    assert.equal(foreignFilter.status, 404);
    assert.match(foreignFilter.body.error, /workspace not found/);
    assert.equal(foreignFilter.body.projects, undefined);

    // Project context view also carries workspaceId.
    const context = await req(app, `/api/v1/projects/${pa.id}/context`);
    assert.equal(context.status, 200);
    assert.equal(context.body.project.workspaceId, alpha.id);

    // V6.2 removes the old oldest-workspace fallback: even when an older
    // workspace exists, an omitted/empty workspaceId is refused and creates no
    // project anywhere (never the oldest workspace, never the active one).
    db.prepare("INSERT INTO workspaces (id, org_id, name, created_at) VALUES ('w_v62_older', ?, 'Older', '2000-01-01T00:00:00.000Z')").run(bootstrap.orgId);
    for (const body of [
      { name: 'Missing Workspace Project' },
      { name: 'Empty Workspace Project', workspaceId: '' },
      { name: 'Blank Workspace Project', workspaceId: '   ' },
    ]) {
      const refused = await req(app, '/api/v1/projects', { method: 'POST', body });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, 'workspace/required');
    }
    assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name LIKE '%Workspace Project'").get().c, 0);
    // ...and the explicit lifecycle default is still the bootstrap workspace.
    const bootAfter = await req(app, `/api/v1/workspaces/${boot.id}`);
    assert.equal(bootAfter.body.workspace.isDefault, true);

    // A query-string workspaceId is also explicit and works for creation.
    const viaQuery = await req(app, `/api/v1/projects?workspaceId=${alpha.id}`, { method: 'POST', body: { name: 'Query Workspace Project' } });
    assert.equal(viaQuery.status, 201, JSON.stringify(viaQuery.body));
    assert.equal(viaQuery.body.project.workspaceId, alpha.id);

    // Explicit creation in another tenant's workspace is still refused by the
    // existing guard (no silent fallback); additive view did not loosen it.
    const foreignCreate = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Foreign', workspaceId: 'w_v62_foreign' } });
    assert.equal(foreignCreate.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name = 'Foreign'").get().c, 0);
  } finally { db.close(); }
});

test('V6.2 workspace API: reopening an existing database never resets an operator-chosen default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v62-workspace-api-'));
  const dbPath = join(dir, 'store.db');
  let first = null;
  let second = null;
  try {
    first = createApp({ dbPath, dataDir: dir, autoStartScheduler: false });
    assert.equal(first.bootstrap.created, true);
    const bootId = first.bootstrap.workspaceId;
    const chosen = await createWorkspace(first.app, first.bootstrap.orgId, 'Operator Choice');
    const switched = await req(first.app, `/api/v1/workspaces/${chosen.id}/default`, { method: 'POST' });
    assert.equal(switched.status, 200);
    first.db.close();
    first = null;

    second = createApp({ dbPath, dataDir: dir, autoStartScheduler: false });
    assert.equal(second.bootstrap.created, false, 'the second open reuses the existing bootstrap owner');
    assert.equal(second.bootstrap.workspaceId, undefined, 'no bootstrap workspace id is exposed on reuse');
    const listed = await req(second.app, '/api/v1/workspaces');
    assert.equal(listed.status, 200);
    const defaults = listed.body.workspaces.filter((w) => w.isDefault);
    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].name, 'Operator Choice', 'boot must not overwrite the operator-chosen default');
    const oldBoot = listed.body.workspaces.find((w) => w.id === bootId);
    assert.ok(oldBoot);
    assert.equal(oldBoot.isDefault, false);
    // The old bootstrap workspace is now a normal workspace and can be archived.
    const archived = await req(second.app, `/api/v1/workspaces/${bootId}/archive`, { method: 'POST' });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.workspace.status, 'archived');
  } finally {
    if (first?.db) first.db.close();
    if (second?.db) second.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
