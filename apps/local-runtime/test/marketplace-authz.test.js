// P0-MARKETPLACE-AUTHZ — server-derived actor, visibility and status authority
// for the marketplace HTTP routes (synthetic in-memory store, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { MarketplaceRegistry } from '@shall/shall-marketplace';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { PrincipalAuthorizationService } from '../../../packages/shall-product/src/principalAuthorization.js';
import { registerMarketplaceRoutes } from '../src/marketplaceRoutes.js';

const USERS = [
  ['u_root', 't1', 'o1', 'org_owner'],
  ['u_admin', 't1', 'o1', 'org_admin'],
  ['u_member', 't1', 'o1', 'engineer'],
  ['u_observer', 't1', 'o1', 'observer'],
  ['u_reviewer', 't1', 'o1', 'reviewer'],
  ['u_other', 't1', 'o2', 'engineer'],
  ['u_foreign_admin', 't2', 'o3', 'org_admin'],
  ['u_foreign', 't2', 'o3', 'engineer'],
];

function createHarness({ authGateEnabled = true } = {}) {
  const db = openStore(':memory:');
  migrate(db);
  for (const [id, slug] of [['t1', 'tenant-one'], ['t2', 'tenant-two']]) {
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(id, slug, slug);
  }
  for (const [id, tenant] of [['o1', 't1'], ['o2', 't1'], ['o3', 't2']]) {
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(id, tenant, id);
  }
  for (const [id, org] of [['w1', 'o1'], ['w2', 'o2'], ['w3', 'o3']]) {
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(id, org, id);
  }
  for (const [id, workspace] of [['p1', 'w1'], ['p2', 'w2'], ['p3', 'w3']]) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)').run(id, workspace, id, 'greenfield', 'active');
  }
  for (const [id, tenant, org, role] of USERS) {
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(id, tenant, `${id}@example.invalid`, id, role, 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(org, id, role);
  }

  const accountMigration = new AccountMigrationService(db);
  const authz = new PrincipalAuthorizationService(db);
  const contexts = new Map();
  const authFor = (userId) => {
    if (!contexts.has(userId)) {
      accountMigration.ensureAccountForUser(userId);
      const session = accountMigration.createSessionForUser({ userId });
      contexts.set(userId, authz.resolveSession(session.token));
    }
    return contexts.get(userId);
  };

  const routes = {};
  const app = { get: (p, h) => { routes['GET ' + p] = h; }, post: (p, h) => { routes['POST ' + p] = h; } };
  registerMarketplaceRoutes(app, {
    db, actorFor: () => 'u_root', authGateEnabled: () => authGateEnabled, instanceOwnerUserId: 'u_root',
  });

  const call = async (methodPath, { actor = null, context, params = {}, query = {}, body } = {}) => {
    const handler = routes[methodPath];
    assert.ok(handler, `route ${methodPath} must be registered`);
    const authContext = context !== undefined ? context : (actor ? authFor(actor) : null);
    const ctx = {
      req: { param: (key) => params[key], query: () => query, json: async () => body },
      json: (data, status = 200) => ({ status, data }),
      get: (name) => (name === 'authContext' ? authContext : undefined),
    };
    return await handler(ctx);
  };

  const registry = new MarketplaceRegistry(db);
  const seed = (name, owner, visibilityScope, scopeId = '', hidden = false) => registry.register({
    name, category: 'ui_component', visibilityScope, scopeId, owner,
    description: hidden ? `HIDDEN_SENTINEL_${name}` : `Description of ${name}`,
  }).id;

  const assets = {
    memberPrivate: seed('member private asset', 'u_member', 'private', 'u_member'),
    adminPrivate: seed('admin private asset', 'u_admin', 'private', 'u_admin', true),
    ws1Asset: seed('ws1 asset', 'u_member', 'workspace', 'w1'),
    ws2Asset: seed('ws2 asset', 'u_other', 'workspace', 'w2', true),
    p1Asset: seed('p1 asset', 'u_admin', 'project', 'p1'),
    p2Asset: seed('p2 asset', 'u_other', 'project', 'p2', true),
    sharedAsset: seed('shared asset', 'u_admin', 'shared', ''),
    sharedForeign: seed('shared foreign asset', 'u_foreign_admin', 'shared', '', true),
    globalAsset: seed('global asset', 'u_root', 'global', ''),
  };
  const memberVisible = new Set([assets.memberPrivate, assets.ws1Asset, assets.p1Asset, assets.sharedAsset, assets.globalAsset]);
  const memberHidden = [assets.adminPrivate, assets.ws2Asset, assets.p2Asset, assets.sharedForeign];

  return { db, call, authFor, registry, assets, memberVisible, memberHidden };
}

const jsonText = (res) => JSON.stringify(res.data);

test('marketplace: anonymous and forged auth contexts are refused before any data is read or changed', async () => {
  const h = createHarness({ authGateEnabled: true });
  const attempts = [
    ['GET /api/v1/marketplace/assets', {}],
    ['GET /api/v1/marketplace/assets', { query: { scope: 'global' } }],
    ['GET /api/v1/marketplace/stats', {}],
    ['GET /api/v1/marketplace/providers', {}],
    ['GET /api/v1/marketplace/assets/:id', { params: { id: h.assets.globalAsset } }],
    ['POST /api/v1/marketplace/assets', { body: { name: 'anon', category: 'ui_component' } }],
    ['GET /api/v1/marketplace/favorites', {}],
    ['GET /api/v1/marketplace/collections', {}],
    ['POST /api/v1/marketplace/assets/:id/status', { params: { id: h.assets.sharedAsset }, body: { status: 'validated' } }],
  ];
  for (const [path, args] of attempts) {
    const res = await h.call(path, args);
    assert.equal(res.status, 401, `${path} must require a verified principal`);
    assert.equal(res.data.code, 'marketplace/unauthenticated');
    assert.ok(!jsonText(res).includes('HIDDEN_SENTINEL'));
  }
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM marketplace_assets').get().n, 9, 'no anonymous registration happened');

  // A fabricated context whose accountId/userId pair does not match the DB is refused.
  const accountId = h.authFor('u_member').principal.accountId;
  const forged = { principal: { accountId, userId: 'u_admin' } };
  const forgedRes = await h.call('GET /api/v1/marketplace/assets', { context: forged });
  assert.equal(forgedRes.status, 401);
  assert.ok(!jsonText(forgedRes).includes('HIDDEN_SENTINEL'));
});

test('marketplace: list/get enforce derived visibility; spoofed scope/owner query values never widen it and hidden details do not leak', async () => {
  const h = createHarness();
  const res = await h.call('GET /api/v1/marketplace/assets', { actor: 'u_member', query: { limit: '500' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.total, h.memberVisible.size);
  assert.deepEqual(new Set(res.data.items.map((a) => a.id)), h.memberVisible);
  assert.ok(!jsonText(res).includes('HIDDEN_SENTINEL'));

  // Legacy client used ?scope=global. It is no longer a viewer selector: the full derived set is returned.
  const legacyQuery = await h.call('GET /api/v1/marketplace/assets', { actor: 'u_member', query: { scope: 'global', limit: '500' } });
  assert.deepEqual(new Set(legacyQuery.data.items.map((a) => a.id)), h.memberVisible);
  // Asking for another workspace's scope must not switch the viewer.
  const spoofed = await h.call('GET /api/v1/marketplace/assets', { actor: 'u_member', query: { scope: 'workspace', scopeId: 'w2', limit: '500' } });
  assert.deepEqual(new Set(spoofed.data.items.map((a) => a.id)), h.memberVisible);
  assert.ok(!jsonText(spoofed).includes(h.assets.ws2Asset));
  assert.ok(!jsonText(spoofed).includes('HIDDEN_SENTINEL'));

  // A member of org2 (same tenant) sees w2/p2 and shared/global, never w1/p1/member-private.
  const other = await h.call('GET /api/v1/marketplace/assets', { actor: 'u_other', query: { limit: '500' } });
  assert.deepEqual(new Set(other.data.items.map((a) => a.id)),
    new Set([h.assets.ws2Asset, h.assets.p2Asset, h.assets.sharedAsset, h.assets.globalAsset]));

  // Foreign-tenant member sees only shared (own tenant) + global.
  const foreign = await h.call('GET /api/v1/marketplace/assets', { actor: 'u_foreign', query: { limit: '500' } });
  assert.deepEqual(new Set(foreign.data.items.map((a) => a.id)), new Set([h.assets.sharedForeign, h.assets.globalAsset]));

  const visibleGet = await h.call('GET /api/v1/marketplace/assets/:id', { actor: 'u_member', params: { id: h.assets.ws1Asset } });
  assert.equal(visibleGet.status, 200);
  assert.equal(visibleGet.data.id, h.assets.ws1Asset);

  const missing = await h.call('GET /api/v1/marketplace/assets/:id', { actor: 'u_member', params: { id: 'does-not-exist' } });
  assert.equal(missing.status, 404);
  for (const hiddenId of h.memberHidden) {
    const hidden = await h.call('GET /api/v1/marketplace/assets/:id', { actor: 'u_member', params: { id: hiddenId } });
    assert.equal(hidden.status, 404, 'hidden asset must be an indistinct 404');
    assert.deepEqual(hidden.data, missing.data, 'hidden and missing responses must be identical');
    assert.ok(!jsonText(hidden).includes('HIDDEN_SENTINEL'));
  }
  // Cross-tenant get of a shared t2 asset is hidden from t1.
  const foreignShared = await h.call('GET /api/v1/marketplace/assets/:id', { actor: 'u_member', params: { id: h.assets.sharedForeign } });
  assert.equal(foreignShared.status, 404);

  // Stats are scoped, not global totals.
  const stats = await h.call('GET /api/v1/marketplace/stats', { actor: 'u_member' });
  assert.equal(stats.status, 200);
  assert.equal(stats.data.total, h.memberVisible.size);
  assert.equal(stats.data.byScope.private, 1);
  assert.equal(stats.data.byScope.workspace, 1);
  assert.equal(stats.data.byScope.project, 1);
  assert.ok(!jsonText(stats).includes('HIDDEN_SENTINEL'));
});

test('marketplace: register derives owner/status/validation/hash server-side and enforces creation scope authority', async () => {
  const h = createHarness();
  const reg = (body, actor = 'u_member') => h.call('POST /api/v1/marketplace/assets', { actor, body });

  const spoof = await reg({
    name: 'Spoof attempt', category: 'ui_component', description: 'mine',
    owner: 'u_admin', status: 'published', validationStatus: 'validated',
    accessibilityStatus: 'wcag_aa', performanceStatus: 'verified', contentHash: 'deadbeef',
    visibilityScope: 'private', scopeId: 'u_admin',
  });
  assert.equal(spoof.status, 201);
  const row = h.db.prepare('SELECT * FROM marketplace_assets WHERE id = ?').get(spoof.data.id);
  assert.equal(row.owner, 'u_member');
  assert.equal(row.scope_id, 'u_member', 'private scope id is canonicalized to the actor');
  assert.equal(row.status, 'candidate');
  assert.equal(row.validation_status, 'unvalidated');
  assert.equal(row.accessibility_status, null);
  assert.equal(row.performance_status, null);
  assert.notEqual(row.content_hash, 'deadbeef');

  for (const body of [
    { name: 'spoof ws2', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'w2' },
    { name: 'spoof p2', category: 'ui_component', visibilityScope: 'project', scopeId: 'p2' },
    { name: 'spoof shared', category: 'ui_component', visibilityScope: 'shared' },
    { name: 'spoof global', category: 'ui_component', visibilityScope: 'global' },
  ]) {
    const denied = await reg(body);
    assert.equal(denied.status, 403, JSON.stringify(denied.data));
    assert.ok(['marketplace/scope-forbidden', 'marketplace/visibility-forbidden'].includes(denied.data.code));
  }
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM marketplace_assets').get().n, 10, 'refused register attempts wrote nothing');

  const ws1 = await reg({ name: 'member ws1', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'w1' });
  assert.equal(ws1.status, 201);
  assert.equal(h.db.prepare('SELECT owner FROM marketplace_assets WHERE id = ?').get(ws1.data.id).owner, 'u_member');
  assert.equal((await reg({ name: 'p1', category: 'ui_component', visibilityScope: 'project', scopeId: 'p1' })).status, 201);

  // Tenant admin may publish shared; only the instance owner may publish global.
  const adminShared = await reg({ name: 'tenant shared', category: 'ui_component', visibilityScope: 'shared' }, 'u_admin');
  assert.equal(adminShared.status, 201);
  assert.equal(h.db.prepare('SELECT scope_id FROM marketplace_assets WHERE id = ?').get(adminShared.data.id).scope_id, '');
  assert.equal((await reg({ name: 'admin global', category: 'ui_component', visibilityScope: 'global' }, 'u_admin')).status, 403);
  const rootGlobal = await reg({ name: 'root global', category: 'ui_component', visibilityScope: 'global' }, 'u_root');
  assert.equal(rootGlobal.status, 201);

  // A duplicate source reference must not leak the id/detail of an asset the caller cannot see.
  const secretSource = await reg({
    name: 'SECRET_SOURCE_NAME', description: 'SECRET_SOURCE_DESC', category: 'ui_component',
    visibilityScope: 'private', sourceProvider: '21st', sourceRef: 'same/ref',
  }, 'u_admin');
  assert.equal(secretSource.status, 201);
  const duplicate = await reg({
    name: 'my duplicate', category: 'ui_component', visibilityScope: 'private', sourceProvider: '21st', sourceRef: 'same/ref',
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.code, 'marketplace/duplicate-source');
  assert.ok(!jsonText(duplicate).includes(secretSource.data.id));
  assert.ok(!jsonText(duplicate).includes('SECRET_SOURCE'));
  assert.equal(h.db.prepare('SELECT name FROM marketplace_assets WHERE id = ?').get(secretSource.data.id).name, 'SECRET_SOURCE_NAME');
  const duplicateVisible = await reg({
    name: 'my duplicate', category: 'ui_component', visibilityScope: 'private', sourceProvider: '21st', sourceRef: 'same/ref',
  }, 'u_admin');
  assert.equal(duplicateVisible.status, 200);
  assert.equal(duplicateVisible.data.created, false);
  assert.equal(duplicateVisible.data.id, secretSource.data.id);
});

test('marketplace: status escalation is refused for owner self-approval and non-reviewers; only authorized transitions work', async () => {
  const h = createHarness();
  const status = (actor, id, to) => h.call('POST /api/v1/marketplace/assets/:id/status', { actor, params: { id }, body: { status: to } });
  const created = await h.call('POST /api/v1/marketplace/assets', {
    actor: 'u_member', body: { name: 'Submission', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'w1' },
  });
  assert.equal(created.status, 201);
  const id = created.data.id;
  const statusOf = () => ({ ...h.db.prepare('SELECT status, validation_status FROM marketplace_assets WHERE id = ?').get(id) });

  const selfValidate = await status('u_member', id, 'validated');
  assert.equal(selfValidate.status, 403);
  assert.equal(selfValidate.data.code, 'marketplace/self-approval-forbidden');
  assert.deepEqual(statusOf(), { status: 'candidate', validation_status: 'unvalidated' });

  const observer = await status('u_observer', id, 'validated');
  assert.equal(observer.status, 403);
  assert.equal(observer.data.code, 'marketplace/reviewer-required');
  const shortcut = await status('u_member', id, 'published');
  assert.equal(shortcut.status, 409, 'candidate -> published is not an allowed edge');
  assert.equal(shortcut.data.code, 'marketplace/invalid-transition');
  const invented = await status('u_reviewer', id, 'approved');
  assert.equal(invented.status, 400);
  assert.equal(invented.data.code, 'marketplace/invalid-status');
  assert.deepEqual(statusOf(), { status: 'candidate', validation_status: 'unvalidated' });

  // Reviewer validates (non-owner); owner cannot turn it back or skip.
  const validated = await status('u_reviewer', id, 'validated');
  assert.equal(validated.status, 200, JSON.stringify(validated.data));
  assert.equal(validated.data.status, 'validated');
  assert.equal(validated.data.validation_status, 'validated');
  const reverse = await status('u_member', id, 'candidate');
  assert.equal(reverse.status, 409);
  assert.deepEqual(statusOf(), { status: 'validated', validation_status: 'validated' });

  // Owner may publish an already validated asset and deprecate; admin may also manage.
  const published = await status('u_member', id, 'published');
  assert.equal(published.status, 200);
  assert.equal(published.data.status, 'published');
  const deprecated = await status('u_admin', id, 'deprecated');
  assert.equal(deprecated.status, 200);
  assert.equal(deprecated.data.status, 'deprecated');
  assert.equal((await status('u_member', id, 'published')).status, 409, 'deprecated is terminal');

  // Tenant admin may validate another owner's asset, but an owner who is an admin cannot self-approve.
  const adminValidated = await status('u_admin', h.assets.ws1Asset, 'validated');
  assert.equal(adminValidated.status, 200);
  assert.equal(adminValidated.data.status, 'validated');
  const adminsOwn = await h.call('POST /api/v1/marketplace/assets', {
    actor: 'u_admin', body: { name: 'admin own', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'w1' },
  });
  const adminSelf = await status('u_admin', adminsOwn.data.id, 'validated');
  assert.equal(adminSelf.status, 403);
  assert.equal(adminSelf.data.code, 'marketplace/self-approval-forbidden');

  // A foreign-tenant admin can see a global asset but cannot validate it (owner tenant differs).
  const foreignValidate = await status('u_foreign_admin', h.assets.globalAsset, 'validated');
  assert.equal(foreignValidate.status, 403);
  assert.equal(foreignValidate.data.code, 'marketplace/reviewer-required');

  // Hidden asset status changes are an indistinct 404 and change nothing.
  const hiddenBefore = h.db.prepare('SELECT status FROM marketplace_assets WHERE id = ?').get(h.assets.ws2Asset).status;
  const hidden = await status('u_member', h.assets.ws2Asset, 'deprecated');
  assert.equal(hidden.status, 404);
  assert.equal(h.db.prepare('SELECT status FROM marketplace_assets WHERE id = ?').get(h.assets.ws2Asset).status, hiddenBefore);

  // Authorized transitions appended audit evidence with actor/tenant only.
  const audits = h.db.prepare("SELECT * FROM audit_events WHERE action = 'marketplace.asset.status_changed' ORDER BY ts, rowid").all();
  assert.ok(audits.length >= 4);
  const firstForSubmission = audits.find((e) => JSON.parse(e.payload_json).assetId === id);
  assert.equal(firstForSubmission.tenant_id, 't1');
  assert.equal(firstForSubmission.user_id, 'u_reviewer');
  assert.deepEqual(Object.keys(JSON.parse(firstForSubmission.payload_json)).sort(), ['actorKind', 'assetId', 'from', 'to']);
  const refusedAudits = h.db.prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'marketplace.asset.status_changed' AND payload_json LIKE ?").get(`%${id}%`).n;
  assert.equal(refusedAudits, 3, 'only the three successful transitions were audited');
});

test('marketplace: favorites and collections are owner-scoped and never expose hidden assets', async () => {
  const h = createHarness();
  const fav = (actor, assetId) => h.call('POST /api/v1/marketplace/favorites', { actor, body: { assetId } });
  const hiddenFav = await fav('u_member', h.assets.ws2Asset);
  assert.equal(hiddenFav.status, 404);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM marketplace_favorites WHERE owner = 'u_member'").get().n, 0);

  const ownFav = await fav('u_member', h.assets.ws1Asset);
  assert.equal(ownFav.status, 200);
  assert.equal(ownFav.data.owner, 'u_member');
  let favs = await h.call('GET /api/v1/marketplace/favorites', { actor: 'u_member' });
  assert.deepEqual(favs.data.items.map((a) => a.id), [h.assets.ws1Asset]);

  // Make the favorited asset private to someone else: the stale favorite join must no longer expose it.
  h.db.prepare("UPDATE marketplace_assets SET visibility_scope = 'private', scope_id = 'u_admin', owner = 'u_admin' WHERE id = ?").run(h.assets.ws1Asset);
  favs = await h.call('GET /api/v1/marketplace/favorites', { actor: 'u_member' });
  assert.equal(favs.status, 200);
  assert.deepEqual(favs.data.items, []);
  assert.ok(!jsonText(favs).includes('ws1 asset'));

  // Collections: owner is server-derived, ownership is enforced, hidden items are filtered.
  const created = await h.call('POST /api/v1/marketplace/collections', { actor: 'u_member', body: { name: 'My kit', owner: 'u_admin' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.owner, 'u_member');
  const collectionId = created.data.id;
  assert.equal(h.db.prepare('SELECT owner FROM marketplace_collections WHERE id = ?').get(collectionId).owner, 'u_member');

  const adminCollections = await h.call('GET /api/v1/marketplace/collections', { actor: 'u_admin' });
  assert.ok(!adminCollections.data.items.some((c) => c.id === collectionId));

  const add = (actor, assetId) => h.call('POST /api/v1/marketplace/collections/:id/items', { actor, params: { id: collectionId }, body: { assetId } });
  assert.equal((await add('u_admin', h.assets.sharedAsset)).status, 404, 'non-owner cannot add to a collection and cannot probe it');
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM marketplace_collection_items WHERE collection_id = ?').get(collectionId).n, 0);
  assert.equal((await add('u_member', h.assets.ws2Asset)).status, 404, 'cannot add a hidden asset');
  assert.equal((await add('u_member', h.assets.p1Asset)).status, 200);
  assert.equal((await add('u_member', h.assets.globalAsset)).status, 200);

  const adminRead = await h.call('GET /api/v1/marketplace/collections/:id', { actor: 'u_admin', params: { id: collectionId } });
  assert.equal(adminRead.status, 404);
  assert.ok(!jsonText(adminRead).includes('p1 asset'));
  const missing = await h.call('GET /api/v1/marketplace/collections/:id', { actor: 'u_member', params: { id: 'nope' } });
  assert.deepEqual(adminRead.data, missing.data, 'non-owner and missing collections are indistinct');

  let items = await h.call('GET /api/v1/marketplace/collections/:id', { actor: 'u_member', params: { id: collectionId } });
  assert.equal(items.status, 200);
  assert.deepEqual(new Set(items.data.items.map((a) => a.id)), new Set([h.assets.p1Asset, h.assets.globalAsset]));
  // Existing collection join survives, but after the asset becomes invisible it is filtered from the read.
  h.db.prepare("UPDATE marketplace_assets SET visibility_scope = 'private', scope_id = 'u_admin', owner = 'u_admin' WHERE id = ?").run(h.assets.p1Asset);
  items = await h.call('GET /api/v1/marketplace/collections/:id', { actor: 'u_member', params: { id: collectionId } });
  assert.deepEqual(items.data.items.map((a) => a.id), [h.assets.globalAsset]);
  assert.ok(!jsonText(items).includes('p1 asset'));
});
