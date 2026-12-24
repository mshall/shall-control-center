import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_IDS, listProviders, getProvider, ProviderRegistry, assertAdapter } from '../src/providers.js';

test('six providers are registered read-only', () => {
  assert.equal(PROVIDER_IDS.length, 6);
  assert.equal(Object.keys(listProviders()).length, 6);
  assert.equal(getProvider('21st').label, '21st.dev');
  assert.equal(getProvider('nope'), null);
});

test('adapter shape is enforced and registry is explicit', () => {
  const reg = new ProviderRegistry();
  assert.throws(() => reg.register('21st', { list() {} }), /missing get\(\)/);
  assert.throws(() => reg.register('bogus', {}), /unknown provider/);
  const a = { list: async () => [], get: async () => null, preview: async () => null, fetch: async () => null };
  assert.doesNotThrow(() => assertAdapter('21st', a));
  reg.register('21st', a);
  assert.deepEqual(reg.list(), ['21st']);
  reg.noteQuota('21st', { remaining: 0 });
  assert.equal(reg.quota('21st').remaining, 0);
  assert.equal(reg.get('ui8'), null);
});

test('fixture adapter satisfies the contract (no network)', async () => {
  const { createFixtureAdapter } = await import('../src/fixture-adapter.js');
  const reg = new ProviderRegistry();
  const a = createFixtureAdapter([{ id: 'x1', name: 'Glass pricing card' }, { id: 'x2', name: 'Hero' }]);
  reg.register('21st', a);
  const got = await reg.get('21st').list({ query: 'glass' });
  assert.equal(got.length, 1); assert.equal(got[0].id, 'x1');
  assert.equal((await a.get('x2')).name, 'Hero');
  assert.equal(await a.get('nope'), null);
  assert.equal((await a.preview('x1')).kind, 'fixture');
  assert.deepEqual(await a.fetch('x1'), { id: 'x1', cached: false });
});
