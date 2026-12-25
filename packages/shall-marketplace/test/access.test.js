// P0-MARKETPLACE-AUTHZ — pure access policy + registry visibility enforcement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  MarketplaceRegistry, MarketplacePolicyError, assetVisibleTo, authorizeVisibilityForCreate,
  authorizeStatusTransition, visibilityClause,
} from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  for (const [id, slug] of [['t1', 'tenant-one'], ['t2', 'tenant-two']]) {
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(id, slug, slug);
  }
  for (const [id, tenant] of [['u1', 't1'], ['u2', 't1'], ['u3', 't2']]) {
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(id, tenant, `${id}@example.invalid`, id, 'engineer', 'active');
  }
  return { db, reg: new MarketplaceRegistry(db) };
}

const viewer = (overrides = {}) => ({
  actorId: 'u1', tenantId: 't1', workspaceIds: ['w1'], projectIds: ['p1'], legacyLocal: false, ...overrides,
});

test('derived viewer: list/get/favorites/collection/stats all hide private, other-workspace, other-project and other-tenant shared rows', () => {
  const { reg } = setup();
  const add = (name, visibilityScope, scopeId, owner) => reg.register({ name, category: 'ui_component', visibilityScope, scopeId, owner });
  const ownPrivate = add('own private', 'private', 'u1', 'u1');
  const legacyOwnPrivate = add('legacy private scopeId owner', 'private', 'u1', null);
  const otherPrivate = add('other private', 'private', 'u2', 'u2');
  const ws1 = add('ws1', 'workspace', 'w1', 'u2');
  const ws2 = add('ws2', 'workspace', 'w2', 'u2');
  const p1 = add('p1', 'project', 'p1', 'u2');
  const p2 = add('p2', 'project', 'p2', 'u2');
  const sharedSame = add('shared same tenant', 'shared', '', 'u2');
  const sharedOther = add('shared other tenant', 'shared', '', 'u3');
  const global = add('global', 'global', '', 'u3');
  const v = viewer();
  const visibleIds = new Set([ownPrivate.id, legacyOwnPrivate.id, ws1.id, p1.id, sharedSame.id, global.id]);

  const listed = reg.list({ viewer: v, limit: 500 });
  assert.deepEqual(new Set(listed.map((a) => a.id)), visibleIds);
  assert.equal(listed.length, visibleIds.size);
  for (const a of [ownPrivate, legacyOwnPrivate, ws1, p1, sharedSame, global]) assert.ok(reg.get(a.id, v), `${a.name} must be visible`);
  for (const a of [otherPrivate, ws2, p2, sharedOther]) assert.equal(reg.get(a.id, v), null, `${a.name} must be hidden`);
  assert.ok(reg.get(otherPrivate.id), 'trusted viewer-less service read still works');

  // SQL clause and JS predicate agree on every row.
  for (const a of [ownPrivate, legacyOwnPrivate, otherPrivate, ws1, ws2, p1, p2, sharedSame, sharedOther, global]) {
    const row = reg.get(a.id);
    const ownerTenant = row.owner === 'u1' || row.owner === 'u2' ? 't1' : row.owner === 'u3' ? 't2' : null;
    assert.equal(assetVisibleTo(row, v, { ownerTenantId: ownerTenant }), visibleIds.has(a.id), row.name);
  }

  // A workspace is never implied by membership in another workspace.
  assert.deepEqual(new Set(reg.list({ viewer: viewer({ workspaceIds: ['w2'], projectIds: ['p2'] }), limit: 500 }).map((a) => a.id)),
    new Set([ownPrivate.id, legacyOwnPrivate.id, ws2.id, p2.id, sharedSame.id, global.id]));
  // Other tenant sees its shared row, not t1's shared row and not t1's workspace/private rows.
  assert.deepEqual(new Set(reg.list({ viewer: viewer({ actorId: 'u3', tenantId: 't2', workspaceIds: [], projectIds: [] }), limit: 500 }).map((a) => a.id)),
    new Set([sharedOther.id, global.id]));

  // Favorites and collection reads filter hidden rows even when a stale join row exists.
  reg.addFavorite('u1', ws1.id);
  reg.addFavorite('u1', otherPrivate.id);
  assert.deepEqual(reg.listFavorites('u1', v).map((a) => a.id), [ws1.id]);
  const coll = reg.createCollection('Kit', 'u1');
  reg.addToCollection(coll.id, ws1.id);
  reg.addToCollection(coll.id, ws2.id);
  assert.deepEqual(reg.listCollection(coll.id, v).map((a) => a.id), [ws1.id]);
  assert.equal(reg.getCollection(coll.id).owner, 'u1');

  // Stats count only what this viewer may see (totals never leak hidden rows).
  const stats = reg.stats(v);
  assert.equal(stats.total, visibleIds.size);
  assert.equal(stats.byScope.workspace, 1);
  assert.equal(stats.byScope.project, 1);
  assert.equal(stats.byScope.private, 2, 'only the actor own private rows count; other owners private rows do not leak');
  assert.equal(stats.byScope.shared, 1);
  assert.equal(stats.favorites, 1, 'favorites counts only visible favorited rows');
  assert.equal(stats.collections, 1);
});

test('legacy local viewer shape is unchanged; malformed derived viewers fail closed', () => {
  const { reg } = setup();
  const g = reg.register({ name: 'g', category: 'ui_component', visibilityScope: 'global' });
  const w1 = reg.register({ name: 'w1', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'ws1' });
  const w2 = reg.register({ name: 'w2', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'ws2' });
  const ids = reg.list({ viewer: { scope: 'workspace', scopeId: 'ws1' } }).map((a) => a.id);
  assert.ok(ids.includes(g.id)); assert.ok(ids.includes(w1.id)); assert.ok(!ids.includes(w2.id));
  assert.throws(() => reg.list({ viewer: {} }), (e) => e instanceof MarketplacePolicyError && e.code === 'marketplace/invalid-viewer');
  assert.throws(() => reg.get(g.id, {}), (e) => e.code === 'marketplace/invalid-viewer');
  assert.throws(() => visibilityClause(null), (e) => e.code === 'marketplace/invalid-viewer');
});

test('creation visibility requires the matching authority (no self-published global/shared scope)', () => {
  const member = { actorId: 'u1', tenantId: 't1', workspaceWriteIds: ['w1'], projectWriteIds: ['p1'] };
  assert.deepEqual(authorizeVisibilityForCreate({ actor: member, visibilityScope: 'private', scopeId: 'victim' }),
    { visibilityScope: 'private', scopeId: 'u1' });
  assert.deepEqual(authorizeVisibilityForCreate({ actor: member, visibilityScope: 'workspace', scopeId: 'w1' }),
    { visibilityScope: 'workspace', scopeId: 'w1' });
  assert.deepEqual(authorizeVisibilityForCreate({ actor: member, visibilityScope: 'project', scopeId: 'p1' }),
    { visibilityScope: 'project', scopeId: 'p1' });
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'workspace', scopeId: 'w2' }),
    (e) => e.code === 'marketplace/scope-forbidden' && e.status === 403);
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'project', scopeId: 'p2' }),
    (e) => e.code === 'marketplace/scope-forbidden');
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'project' }),
    (e) => e.code === 'marketplace/scope-required' && e.status === 400);
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'shared' }),
    (e) => e.code === 'marketplace/visibility-forbidden' && e.status === 403);
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'global' }),
    (e) => e.code === 'marketplace/visibility-forbidden' && e.status === 403);
  assert.throws(() => authorizeVisibilityForCreate({ actor: member, visibilityScope: 'public' }),
    (e) => e.code === 'marketplace/invalid-visibility' && e.status === 400);
  assert.equal(authorizeVisibilityForCreate({ actor: { ...member, isTenantAdmin: true }, visibilityScope: 'shared' }).visibilityScope, 'shared');
  assert.equal(authorizeVisibilityForCreate({ actor: { ...member, isInstanceOwner: true }, visibilityScope: 'global' }).visibilityScope, 'global');
});

test('status transitions: only reviewer/admin may validate, never the owner; no shortcut, no reverse, deprecated terminal', () => {
  const { reg } = setup();
  const owner = { actorId: 'u1', tenantId: 't1' };
  const reviewer = { actorId: 'rev', tenantId: 't1', isReviewer: true };
  const admin = { actorId: 'adm', tenantId: 't1', isTenantAdmin: true };
  const other = { actorId: 'u2', tenantId: 't1' };
  const foreignAdmin = { actorId: 'u3', tenantId: 't2', isTenantAdmin: true };
  const instanceOwner = { actorId: 'root', tenantId: 't1', isInstanceOwner: true };
  const newAsset = () => reg.register({ name: 'status thing', category: 'ui_component', visibilityScope: 'global', owner: 'u1' });

  let a = newAsset();
  assert.throws(() => reg.transitionStatus(a.id, 'validated', { actor: owner, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/self-approval-forbidden' && e.status === 403);
  assert.equal(reg.get(a.id).status, 'candidate', 'refused self-validation changed nothing');
  assert.throws(() => reg.transitionStatus(a.id, 'validated', { actor: other, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/reviewer-required');
  assert.throws(() => reg.transitionStatus(a.id, 'validated', { actor: foreignAdmin, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/reviewer-required');
  assert.throws(() => reg.transitionStatus(a.id, 'published', { actor: owner, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/invalid-transition' && e.status === 409);
  assert.throws(() => reg.transitionStatus(a.id, 'approved', { actor: reviewer, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/invalid-status' && e.status === 400);
  assert.throws(() => reg.transitionStatus(a.id, 'validated', { actor: owner, ownerTenantId: null }),
    (e) => e.code === 'marketplace/self-approval-forbidden');
  assert.equal(reg.get(a.id).status, 'candidate');

  const validated = reg.transitionStatus(a.id, 'validated', { actor: reviewer, ownerTenantId: 't1' });
  assert.equal(validated.status, 'validated');
  assert.equal(validated.validation_status, 'validated');
  assert.throws(() => reg.transitionStatus(a.id, 'candidate', { actor: owner, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/invalid-transition');
  assert.throws(() => reg.transitionStatus(a.id, 'published', { actor: other, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/owner-only' && e.status === 403);
  assert.throws(() => reg.transitionStatus(a.id, 'published', { actor: foreignAdmin, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/owner-only');
  const published = reg.transitionStatus(a.id, 'published', { actor: owner, ownerTenantId: 't1' });
  assert.equal(published.status, 'published');
  assert.equal(published.validation_status, 'validated', 'publication does not invent a new validation');
  assert.throws(() => reg.transitionStatus(a.id, 'deprecated', { actor: other, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/owner-only');
  const deprecated = reg.transitionStatus(a.id, 'deprecated', { actor: admin, ownerTenantId: 't1' });
  assert.equal(deprecated.status, 'deprecated');
  for (const to of ['candidate', 'validated', 'published']) {
    assert.throws(() => reg.transitionStatus(a.id, to, { actor: instanceOwner, ownerTenantId: 't1' }),
      (e) => e.code === 'marketplace/invalid-transition');
  }

  // Tenant admin can validate another owner's candidate; an owner who is also admin still cannot self-approve.
  a = newAsset();
  assert.equal(reg.transitionStatus(a.id, 'validated', { actor: admin, ownerTenantId: 't1' }).status, 'validated');
  const adminOwned = reg.register({ name: 'admin owned', category: 'ui_component', owner: 'adm' });
  assert.throws(() => reg.transitionStatus(adminOwned.id, 'validated', { actor: admin, ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/self-approval-forbidden');
  // Direct predicate: no reverse edges anywhere.
  assert.throws(() => authorizeStatusTransition({ actor: admin, asset: { status: 'validated', owner: 'u1' }, to: 'candidate', ownerTenantId: 't1' }),
    (e) => e.code === 'marketplace/invalid-transition');

  // The trusted in-process service helper enforces the same graph (no shortcut/reverse).
  const serviceAsset = reg.register({ name: 'service thing', category: 'ui_component' });
  assert.throws(() => reg.setStatus(serviceAsset.id, 'published'), /invalid status transition/);
  assert.equal(reg.setStatus(serviceAsset.id, 'validated').status, 'validated');
  assert.throws(() => reg.setStatus(serviceAsset.id, 'candidate'), /invalid status transition/);
});
