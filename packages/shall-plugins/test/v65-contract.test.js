import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { PluginService, validatePluginManifest } from '../src/index.js';
import {
  ADAPTER_API_VERSION, ADAPTER_CONTRACT_VERSION, ERROR_CODES, AdapterError, ok, fail,
  actionInput, checkActionInput, prepareParams, validateAdapterContract, defineAdapter,
  invokeAdapter, redactSecrets, redactUrl, createAdapterRegistry, pluginServiceGate, toFailure,
} from '../src/adapter-contract.js';
import { createCatalogAdapters } from '../src/adapters.js';
import { toPluginManifest } from '../src/catalog.js';

function stubAdapter(overrides = {}) {
  return defineAdapter({
    id: 'stub-adapter', apiVersion: ADAPTER_API_VERSION, version: '1.0.0', name: 'Stub Adapter', category: 'test',
    description: 'Synthetic contract-test adapter.', aliases: ['stub'], icon: { reference: 'test:stub', license: 'test-only' },
    prerequisites: [], environments: ['test'], authMethods: [{ id: 'none', label: 'No sign-in' }], scopes: [],
    actions: [{ id: 'echo', title: 'Echo', description: 'Echo text', access: 'read', risk: 'low', input: actionInput({ text: { type: 'string', minLength: 1, maxLength: 20 }, loud: { type: 'boolean', default: false } }, ['text']) }],
    risk: 'low', timeouts: { defaultMs: 300, maxMs: 1000 },
    healthCheck: async () => ok({ available: true }),
    discoverAccounts: async () => ok([]),
    disconnect: async () => ok({ disconnected: true }),
    execute: async (actionId, params) => ok({ echo: params.text, loud: params.loud }),
    ...overrides,
  });
}

test('contract: all 40 catalog adapters satisfy the versioned adapter contract', () => {
  const adapters = createCatalogAdapters();
  assert.equal(adapters.length, 40);
  assert.equal(new Set(adapters.map((a) => a.id)).size, 40);
  for (const a of adapters) {
    assert.equal(validateAdapterContract(a), a);
    assert.equal(a.apiVersion, ADAPTER_API_VERSION);
    for (const action of a.actions) {
      assert.equal(action.access, 'read', `${a.id}.${action.id} access`);
      assert.equal(action.risk, 'low', `${a.id}.${action.id} risk`);
      assert.ok(action.input && action.input.type === 'object', `${a.id}.${action.id} typed input`);
    }
    for (const hook of ['healthCheck', 'discoverAccounts', 'disconnect', 'execute']) assert.equal(typeof a[hook], 'function');
  }
  assert.equal(ADAPTER_CONTRACT_VERSION, '1.0.0');
});

test('contract validation rejects malformed adapters with clear messages', () => {
  const base = stubAdapter();
  assert.throws(() => validateAdapterContract({ ...base, id: 'Bad ID' }), /id must be a lowercase slug/);
  assert.throws(() => validateAdapterContract({ ...base, apiVersion: '9' }), /apiVersion/);
  assert.throws(() => validateAdapterContract({ ...base, version: '1.0' }), /semantic/);
  assert.throws(() => validateAdapterContract({ ...base, execute: undefined }), /execute\(\) hook/);
  assert.throws(() => validateAdapterContract({ ...base, actions: [...base.actions, base.actions[0]] }), /duplicate action id/);
  assert.throws(() => validateAdapterContract({ ...base, actions: [{ ...base.actions[0], access: 'admin' }] }), /access must be read\|write/);
  assert.throws(() => validateAdapterContract({ ...base, actions: [{ ...base.actions[0], risk: 'extreme' }] }), /risk must be one of/);
  assert.throws(() => validateAdapterContract({ ...base, timeouts: { defaultMs: 300, maxMs: 999999 } }), /maxMs/);
  assert.throws(() => validateAdapterContract({ ...base, authMethods: [] }), /authMethods/);
  assert.throws(() => validateAdapterContract({ ...base, icon: {} }), /icon/);
});

test('typed input validation: required fields, types, patterns, unknown keys and defaults', () => {
  const action = stubAdapter().actions[0];
  assert.deepEqual(checkActionInput(action.input, { text: 'hello' }), []);
  assert.deepEqual(prepareParams(action, { text: 'hello' }), { text: 'hello', loud: false });
  assert.match(checkActionInput(action.input, {}).join(' '), /text is required/);
  assert.match(checkActionInput(action.input, { text: 5 }).join(' '), /text must be a string/);
  assert.match(checkActionInput(action.input, { text: 'hello', extra: 1 }).join(' '), /unknown parameter: extra/);
  assert.match(checkActionInput(action.input, { text: '' }).join(' '), /text is required/);
  assert.match(checkActionInput(action.input, { text: 'x'.repeat(30) }).join(' '), /at most 20/);
  assert.match(checkActionInput(action.input, { text: 'ok', loud: 'yes' }).join(' '), /loud must be a boolean/);
  assert.throws(() => prepareParams(action, {}), (e) => e instanceof AdapterError && e.code === 'invalid_request');
  assert.throws(() => prepareParams(action, null), /Invalid parameters/);
});

test('invokeAdapter: typed envelope, budget enforcement, error mapping and no raw error leakage', async () => {
  const good = stubAdapter();
  const r = await invokeAdapter(good, 'echo', { text: 'hi' }, {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, { echo: 'hi', loud: false });
  assert.equal(r.meta.adapterId, 'stub-adapter');
  assert.equal(r.meta.actionId, 'echo');
  assert.equal(r.meta.contractVersion, ADAPTER_CONTRACT_VERSION);
  assert.equal(r.meta.access, 'read');
  assert.ok(Number.isFinite(r.meta.durationMs));

  const unsupported = await invokeAdapter(good, 'nope', {}, {});
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error.code, ERROR_CODES.UNSUPPORTED);

  const invalid = await invokeAdapter(good, 'echo', {}, {});
  assert.equal(invalid.error.code, ERROR_CODES.INVALID_REQUEST);
  assert.match(invalid.error.message, /text is required/);

  // Adapter that ignores ctx.signal still cannot outlive the budget.
  const hangs = stubAdapter({ execute: () => new Promise(() => {}) });
  const t0 = Date.now();
  const timedOut = await invokeAdapter(hangs, 'echo', { text: 'hi' }, { timeoutMs: 40 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, ERROR_CODES.TIMEOUT);
  assert.ok(timedOut.error.retryable === true);
  assert.ok(Date.now() - t0 < 1500, 'budget enforced promptly');

  const forbidden = stubAdapter({ execute: async () => { throw new AdapterError('forbidden', 'Denied by policy stub.', { remedy: 'Ask an admin.' }); } });
  const fr = await invokeAdapter(forbidden, 'echo', { text: 'hi' }, {});
  assert.equal(fr.error.code, 'forbidden');
  assert.equal(fr.error.remedy, 'Ask an admin.');

  const leaky = stubAdapter({ execute: async () => { throw new Error('token super-secret-value-123 rejected'); } });
  const lr = await invokeAdapter(leaky, 'echo', { text: 'hi' }, {});
  assert.equal(lr.error.code, ERROR_CODES.ADAPTER_ERROR);
  assert.equal(lr.error.message.includes('super-secret-value-123'), false, 'raw error text must not leak');
  assert.equal(JSON.stringify(lr).includes('super-secret-value-123'), false);

  const badEnvelope = stubAdapter({ execute: async () => ({ nope: true }) });
  const br = await invokeAdapter(badEnvelope, 'echo', { text: 'hi' }, {});
  assert.equal(br.error.code, ERROR_CODES.INVALID_RESPONSE);

  // Pre-aborted caller signal → cancelled without invoking.
  const ac = new AbortController(); ac.abort();
  const cr = await invokeAdapter(good, 'echo', { text: 'hi' }, { signal: ac.signal });
  assert.equal(cr.error.code, ERROR_CODES.CANCELLED);
});

test('helpers: fail defaults, toFailure and secret redaction utilities', () => {
  const f = fail('configuration_required', 'Not configured');
  assert.deepEqual(Object.keys(f), ['ok', 'error']);
  assert.equal(f.error.retryable, false);
  assert.equal(fail('rate_limited', 'slow down').error.retryable, true);
  assert.equal(toFailure(new AdapterError('blocked', 'Blocked', { remedy: 'Unblock' })).error.remedy, 'Unblock');

  const secret = 'ghp_supersecrettoken123456';
  const input = { message: `failed for ${secret}`, nested: [secret, { token: secret }], ok: 'safe' };
  const out = redactSecrets(input, [secret]);
  assert.equal(JSON.stringify(out).includes(secret), false);
  assert.equal(out.message, 'failed for [redacted]');
  assert.equal(out.ok, 'safe');
  assert.equal(input.message, `failed for ${secret}`, 'input not mutated');
  const u = redactUrl('https://api.trello.com/1/members/me?key=mykey&token=mytoken&fields=id', ['mytoken']);
  assert.equal(u.includes('mytoken'), false);
  assert.equal(u.includes('mykey'), false);
  assert.match(u, /fields=id/);
});

test('registry: enablement gates tool discovery and invocation; permission check is shared', async () => {
  const registry = createAdapterRegistry({ adapters: [stubAdapter()], permissionCheck: ({ ctx }) => ctx.allow !== false });
  assert.throws(() => registry.register(stubAdapter()), /already registered/);
  assert.equal(registry.discoverTools().length, 0, 'disabled adapters expose no tools');
  assert.equal(registry.list().length, 1);
  assert.equal((await registry.invoke('stub-adapter', 'echo', { text: 'hi' }, {})).error.code, ERROR_CODES.DISABLED);

  registry.enable('stub-adapter');
  const tools = registry.discoverTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'stub-adapter.echo');
  assert.equal(tools[0].input.type, 'object');

  const okr = await registry.invoke('stub-adapter', 'echo', { text: 'hi' }, {});
  assert.equal(okr.ok, true);
  const denied = await registry.invoke('stub-adapter', 'echo', { text: 'hi' }, { allow: false });
  assert.equal(denied.error.code, ERROR_CODES.POLICY_DENIED);
  assert.equal((await registry.invoke('missing', 'echo', {}, {})).error.code, ERROR_CODES.NOT_FOUND);

  registry.disable('stub-adapter');
  assert.equal(registry.discoverTools().length, 0);
  assert.equal((await registry.invoke('stub-adapter', 'echo', { text: 'hi' }, {})).error.code, ERROR_CODES.DISABLED);
});

test('registry + PluginService gate: built-in catalog manifest and a user plugin share permission checks', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'shall-v65-gate-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', tmp]);
    execFileSync('git', ['-C', tmp, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', tmp, 'config', 'user.name', 'Test']);
    writeFileSync(path.join(tmp, 'a.txt'), 'one\n');
    execFileSync('git', ['-C', tmp, 'add', 'a.txt']);
    execFileSync('git', ['-C', tmp, 'commit', '-q', '-m', 'init']);
    writeFileSync(path.join(tmp, 'a.txt'), 'two\n');

    const db = openStore(':memory:');
    migrate(db);
    const svc = new PluginService(db);
    const gitAdapter = createCatalogAdapters().find((a) => a.id === 'git');

    // Install the catalog manifest through the existing registry (disabled by default).
    assert.equal(validatePluginManifest(toPluginManifest('git')).id, 'git');
    svc.install(toPluginManifest('git'));

    const userManifest = validatePluginManifest({
      id: 'user-reader', name: 'User Reader', version: '1.0.0', apiVersion: '1', type: 'tool',
      description: 'User-created test adapter.', publisher: 'Test', permissions: ['project:read'],
      tools: [{ name: 'user_reader_read', description: 'Read a value' }],
    });
    svc.install(userManifest);
    const userAdapter = defineAdapter({
      id: 'user-reader', apiVersion: '1', version: '1.0.0', name: 'User Reader', category: 'custom',
      description: 'User-created test adapter.', aliases: [], icon: { reference: 'test:user', license: 'test-only' },
      prerequisites: [], environments: ['test'], authMethods: [{ id: 'none', label: 'No sign-in' }], scopes: [],
      actions: [{ id: 'read', title: 'Read value', description: 'Read a value', access: 'read', risk: 'low', input: actionInput({}) }],
      risk: 'low', timeouts: { defaultMs: 500, maxMs: 1000 },
      healthCheck: async () => ok({ available: true }), discoverAccounts: async () => ok([]),
      disconnect: async () => ok({ disconnected: true }), execute: async () => ok({ value: 42 }),
    });

    const registry = createAdapterRegistry({ adapters: [gitAdapter, userAdapter], permissionCheck: pluginServiceGate(svc) });
    registry.enable('git');
    registry.enable('user-reader');

    // Installed but not enabled in PluginService → the shared gate denies both.
    for (const [id, action, params] of [['git', 'status', {}], ['user-reader', 'read', {}]]) {
      const denied = await registry.invoke(id, action, params, { approvedRoots: [tmp] });
      assert.equal(denied.ok, false);
      assert.equal(denied.error.code, ERROR_CODES.POLICY_DENIED, `${id} denied while plugin disabled`);
    }

    svc.enable('git', { acknowledgePermissions: true });
    svc.enable('user-reader', { acknowledgePermissions: true });

    const gitResult = await registry.invoke('git', 'status', {}, { approvedRoots: [tmp] });
    assert.equal(gitResult.ok, true, JSON.stringify(gitResult));
    assert.equal(gitResult.data.clean, false);
    assert.equal(gitResult.data.changes[0].path, 'a.txt');

    const userResult = await registry.invoke('user-reader', 'read', {}, {});
    assert.equal(userResult.ok, true);
    assert.deepEqual(userResult.data, { value: 42 });

    // Disabling the plugin blocks future execution immediately, for both.
    svc.disable('git');
    svc.disable('user-reader');
    const afterDisable = await registry.invoke('git', 'status', {}, { approvedRoots: [tmp] });
    assert.equal(afterDisable.error.code, ERROR_CODES.POLICY_DENIED);
    assert.equal((await registry.invoke('user-reader', 'read', {}, {})).error.code, ERROR_CODES.POLICY_DENIED);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
