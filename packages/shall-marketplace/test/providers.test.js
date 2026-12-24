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
