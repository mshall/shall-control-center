import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { MarketplaceRegistry, ASSET_CATEGORIES, VISIBILITY_SCOPES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  return new MarketplaceRegistry(db);
}

test('categories and scopes are complete and enforced', () => {
  assert.equal(ASSET_CATEGORIES.length, 13);
  assert.equal(VISIBILITY_SCOPES.length, 5);
  const reg = setup();
  assert.throws(() => reg.register({ name: 'x', category: 'vibes' }), /unknown asset category/);
  assert.throws(() => reg.register({ name: 'x', category: 'ui_component', visibilityScope: 'public' }), /invalid visibility scope/);
  assert.throws(() => reg.register({ name: '', category: 'ui_component' }), /name is required/);
  assert.throws(() => reg.register({ name: 'x', category: 'ui_component', visibilityScope: 'project' }), /scopeId is required/);
});

test('register is idempotent by source ref and dedupes the same provider+ref', () => {
  const reg = setup();
  const a = reg.register({ name: 'Pricing table', category: 'ui_component', sourceProvider: '21st', sourceRef: 'abc/123' });
  assert.equal(a.created, true);
  const b = reg.register({ name: 'Pricing table copy', category: 'ui_component', sourceProvider: '21st', sourceRef: 'abc/123' });
  assert.equal(b.created, false);
  assert.equal(b.duplicateOf, a.id);
});

test('visibility: a viewer sees global, shared and own-scope rows only', () => {
  const reg = setup();
  const g = reg.register({ name: 'Global thing', category: 'ui_component', visibilityScope: 'global' });
  const w1 = reg.register({ name: 'WS1 thing', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'ws1' });
  const w2 = reg.register({ name: 'WS2 thing', category: 'ui_component', visibilityScope: 'workspace', scopeId: 'ws2' });
  const priv = reg.register({ name: 'Private thing', category: 'ui_component', visibilityScope: 'private', scopeId: 'u1' });
  const seen = reg.list({ viewer: { scope: 'workspace', scopeId: 'ws1' } });
  const ids = seen.map((r) => r.id);
  assert.ok(ids.includes(g.id));
  assert.ok(ids.includes(w1.id));
  assert.ok(!ids.includes(w2.id));
  assert.ok(!ids.includes(priv.id));
});

test('search filter and category filter work', () => {
  const reg = setup();
  reg.register({ name: 'Glass pricing card', category: 'ui_component', tags: ['glass', 'Pricing'] });
  reg.register({ name: 'Hero section', category: 'website_template', tags: ['hero'] });
  assert.equal(reg.list({ category: 'website_template' }).length, 1);
  assert.equal(reg.list({ query: 'pricing' }).length, 1);
  assert.equal(reg.list({ tag: 'glass' }).length, 1);
});

test('status transitions are validated and persisted', () => {
  const reg = setup();
  const a = reg.register({ name: 'x', category: 'ui_component' });
  assert.equal(reg.get(a.id).status, 'candidate');
  reg.setStatus(a.id, 'validated');
  assert.equal(reg.get(a.id).status, 'validated');
  assert.throws(() => reg.setStatus(a.id, 'bogus'), /invalid status/);
  assert.throws(() => reg.setStatus('nope', 'validated'), /asset not found/);
});

test('favorites are idempotent per owner', () => {
  const reg = setup();
  const a = reg.register({ name: 'fav thing', category: 'ui_component', visibilityScope: 'global' });
  reg.addFavorite('u1', a.id); reg.addFavorite('u1', a.id);
  assert.equal(reg.listFavorites('u1').length, 1);
  assert.equal(reg.listFavorites('u2').length, 0);
  reg.removeFavorite('u1', a.id);
  assert.equal(reg.listFavorites('u1').length, 0);
});

test('collections hold assets and reject unknown ones', () => {
  const reg = setup();
  const a = reg.register({ name: 'c thing', category: 'ui_component', visibilityScope: 'global' });
  const c = reg.createCollection('My kit', 'u1');
  reg.addToCollection(c.id, a.id);
  assert.equal(reg.listCollection(c.id).length, 1);
  assert.equal(reg.listCollections('u1').length, 1);
  assert.throws(() => reg.addToCollection('nope', a.id), /collection not found/);
  assert.throws(() => reg.addToCollection(c.id, 'nope'), /asset not found/);
});

test('stats returns real counts only', () => {
  const reg = setup();
  reg.register({ name: 'a', category: 'ui_component', sourceProvider: '21st', visibilityScope: 'global' });
  reg.register({ name: 'b', category: 'ui_component', sourceProvider: 'internal' });
  const s = reg.stats();
  assert.equal(s.total, 2);
  assert.equal(s.byCategory.ui_component, 2);
  assert.equal(s.byProvider['21st'], 1);
  assert.equal(s.byStatus.candidate, 2);
  assert.equal(s.favorites, 0); assert.equal(s.collections, 0);
});
