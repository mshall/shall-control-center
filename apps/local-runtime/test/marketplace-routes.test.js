import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { registerMarketplaceRoutes } from '../src/marketplaceRoutes.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  const routes = {};
  const app = { get: (p, h) => { routes['GET ' + p] = h; }, post: (p, h) => { routes['POST ' + p] = h; } };
  registerMarketplaceRoutes(app, { db, actorFor: () => 'user-1' });
  const ctx = (params = {}, query = {}, body = undefined) => ({
    req: { param: (k) => params[k], query: () => query, json: async () => body },
    json: (data, status = 200) => ({ status, data }),
  });
  return { routes, ctx };
}

test('register + list + get via the marketplace routes', async () => {
  const { routes, ctx } = setup();
  const created = await routes['POST /api/v1/marketplace/assets'](ctx({}, {}, {
    name: 'Glass card', category: 'ui_component', tags: ['glass'], visibilityScope: 'global', sourceProvider: '21st', sourceRef: 'x/1',
  }));
  assert.equal(created.status, 201);
  const dup = await routes['POST /api/v1/marketplace/assets'](ctx({}, {}, {
    name: 'Glass card 2', category: 'ui_component', visibilityScope: 'global', sourceProvider: '21st', sourceRef: 'x/1',
  }));
  assert.equal(dup.status, 200);
  assert.equal(dup.data.created, false);
  const list = await routes['GET /api/v1/marketplace/assets'](ctx({}, { category: 'ui_component' }));
  assert.equal(list.data.items.length, 1);
  const one = routes['GET /api/v1/marketplace/assets/:id'](ctx({ id: created.data.id }));
  assert.equal(one.data.name, 'Glass card');
  const missing = routes['GET /api/v1/marketplace/assets/:id'](ctx({ id: 'nope' }));
  assert.equal(missing.status, 404);
  const bad = await routes['POST /api/v1/marketplace/assets'](ctx({}, {}, { name: 'x', category: 'vibes' }));
  assert.equal(bad.status, 400);
});

test('favorites and collections routes', async () => {
  const { routes, ctx } = setup();
  const created = await routes['POST /api/v1/marketplace/assets'](ctx({}, {}, { name: 'fav', category: 'ui_component', visibilityScope: 'global' }));
  const id = created.data.id;
  await routes['POST /api/v1/marketplace/favorites'](ctx({}, {}, { assetId: id }));
  const favs = await routes['GET /api/v1/marketplace/favorites'](ctx({}));
  assert.equal(favs.data.items.length, 1);
  const coll = await routes['POST /api/v1/marketplace/collections'](ctx({}, {}, { name: 'Kit' }));
  assert.equal(coll.status, 201);
  await routes['POST /api/v1/marketplace/collections/:id/items'](ctx({ id: coll.data.id }, {}, { assetId: id }));
  const items = await routes['GET /api/v1/marketplace/collections/:id'](ctx({ id: coll.data.id }));
  assert.equal(items.data.items.length, 1);
  const missing = await routes['POST /api/v1/marketplace/collections/:id/items'](ctx({ id: 'nope' }, {}, { assetId: id }));
  assert.equal(missing.status, 404, 'missing and not-owned collections are an indistinct 404');
});

test('providers route lists the six providers read-only', async () => {
  const { routes, ctx } = setup();
  const res = await routes['GET /api/v1/marketplace/providers'](ctx({}));
  assert.equal(res.status, 200);
  assert.equal(res.data.items.length, 6);
  assert.ok(res.data.items.some((p) => p.id === '21st'));
});

test('stats route returns counts', async () => {
  const { routes, ctx } = setup();
  await routes['POST /api/v1/marketplace/assets'](ctx({}, {}, { name: 's', category: 'ui_component', visibilityScope: 'global' }));
  const res = routes['GET /api/v1/marketplace/stats'](ctx({}));
  assert.equal(res.status, 200); assert.equal(res.data.total, 1);
});
