import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverInstalledAgents, KNOWN_AGENT_ADAPTERS } from '../src/discovery.js';
import {
  loadCustomAdapters, mergeCustomAdapters, describeCustomAdapterConfig, CustomAdapterConfigError,
  CUSTOM_ADAPTERS_ENV, MAX_CUSTOM_ADAPTERS_FILE_BYTES, MAX_CUSTOM_ADAPTERS, MAX_CUSTOM_ADAPTER_REGEX_LENGTH,
} from '../src/customAdapters.js';

let seq = 0;

function mkTemp(t, prefix = 'shall-custom-adapters-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeConfig(t, value, { name, raw = false } = {}) {
  const dir = mkTemp(t);
  const path = join(dir, name ?? `adapters-${++seq}.json`);
  writeFileSync(path, raw ? value : JSON.stringify(value, null, 2));
  return path;
}

function baseAdapter(overrides = {}) {
  return {
    key: 'acme-agent',
    name: 'Acme Agent',
    vendor: 'Acme',
    icon: 'AC',
    category: 'cli',
    costCategory: 'subscription',
    localOrRemote: 'remote-provider',
    capabilities: ['coding', 'tools'],
    executionModes: ['interactive', 'handoff'],
    binaries: [{ name: 'acme-agent', versionArgs: ['--version'] }],
    authProbe: { cmd: 'acme-agent', args: ['auth', 'status'], match: 'logged in', negate: 'not logged in', flags: 'i' },
    requiredConfig: 'Sign in through the Acme CLI; credentials stay with the CLI.',
    ...overrides,
  };
}

function config(...adapters) {
  return { version: 1, adapters };
}

function configError(fn, { code, match } = {}) {
  let caught;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught, 'expected the call to throw');
  assert.equal(caught.name, 'CustomAdapterConfigError', `unexpected error type: ${caught?.stack}`);
  assert.ok(caught instanceof CustomAdapterConfigError);
  if (code) assert.equal(caught.code, code, `message: ${caught.message}`);
  if (match) assert.match(caught.message, match);
  return caught;
}

/** Load a file that mutates one adapter; expects a thrown CustomAdapterConfigError. */
function badAdapter(t, mutate, expectation) {
  const adapter = baseAdapter();
  mutate(adapter);
  const path = writeConfig(t, config(adapter));
  return configError(() => loadCustomAdapters({ filePath: path }), expectation);
}

function fakeHome(t, binary = 'acme-agent') {
  const home = mkdtempSync(join(tmpdir(), 'shall-custom-adapters-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const bin = join(home, '.local', 'bin', binary);
  writeFileSync(bin, '#!/bin/sh\nexit 0\n');
  chmodSync(bin, 0o755);
  return { home, bin };
}

// ---------------------------------------------------------------------------
// Explicit configuration only
// ---------------------------------------------------------------------------

test('unset, empty or blank configuration returns [] without scanning anything', (t) => {
  const saved = process.env[CUSTOM_ADAPTERS_ENV];
  delete process.env[CUSTOM_ADAPTERS_ENV];
  try {
    assert.deepEqual(loadCustomAdapters(), []);
    assert.deepEqual(loadCustomAdapters({}), []);
  } finally {
    if (saved !== undefined) process.env[CUSTOM_ADAPTERS_ENV] = saved;
  }
  assert.deepEqual(loadCustomAdapters({ env: {} }), []);
  assert.deepEqual(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: '' } }), []);
  assert.deepEqual(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: '   ' } }), []);
  assert.deepEqual(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: undefined } }), []);
  assert.deepEqual(loadCustomAdapters({ env: null }), []);
  // Nothing in the working directory or home is auto-discovered: placing a
  // valid file next to the process without configuring it changes nothing.
  writeConfig(t, config(baseAdapter()), { name: 'adapters.json' });
  assert.deepEqual(loadCustomAdapters({ env: {} }), []);
});

test('environment variable path is used; explicit filePath takes precedence; leading ~/ is expanded', (t) => {
  const path = writeConfig(t, config(baseAdapter()));
  assert.equal(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: path } }).length, 1);
  assert.equal(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: `  ${path}  ` } }).length, 1);
  // explicit filePath wins even when the env points at a missing file
  assert.equal(loadCustomAdapters({
    filePath: path, env: { [CUSTOM_ADAPTERS_ENV]: join(tmpdir(), 'does-not-exist-custom-adapters.json') },
  }).length, 1);

  const home = mkTemp(t, 'shall-custom-adapters-tilde-');
  writeFileSync(join(home, 'adapters.json'), JSON.stringify(config(baseAdapter())));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: '~/adapters.json' } }).length, 1);
  } finally {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
  }
});

test('both schema forms are accepted: {version:1, adapters:[...]} and a bare array; UTF-8 BOM is tolerated', (t) => {
  const adapter = baseAdapter();
  const objectPath = writeConfig(t, config(adapter));
  const arrayPath = writeConfig(t, [adapter]);
  const bomPath = writeConfig(t, `\uFEFF${JSON.stringify(config(adapter))}`, { raw: true });

  for (const path of [objectPath, arrayPath, bomPath]) {
    const [loaded] = loadCustomAdapters({ filePath: path });
    assert.equal(loaded.key, 'acme-agent');
    assert.equal(loaded.name, 'Acme Agent');
    assert.equal(loaded.vendor, 'Acme');
    assert.equal(loaded.icon, 'AC');
    assert.equal(loaded.category, 'cli');
    assert.equal(loaded.costCategory, 'subscription');
    assert.equal(loaded.localOrRemote, 'remote-provider');
    assert.deepEqual(loaded.capabilities, ['coding', 'tools']);
    assert.deepEqual(loaded.executionModes, ['interactive', 'handoff']);
    assert.deepEqual(loaded.binaries, [{ name: 'acme-agent', versionArgs: ['--version'] }]);
    assert.equal(loaded.authProbe.cmd, 'acme-agent');
    assert.deepEqual(loaded.authProbe.args, ['auth', 'status']);
    assert.ok(loaded.authProbe.match instanceof RegExp);
    assert.equal(loaded.authProbe.match.source, 'logged in');
    assert.equal(loaded.authProbe.match.flags, 'i');
    assert.ok(loaded.authProbe.negate instanceof RegExp);
    assert.equal(loaded.authProbe.negate.source, 'not logged in');
    assert.equal(loaded.requiredConfig, adapter.requiredConfig);
  }
  assert.deepEqual(loadCustomAdapters({ filePath: writeConfig(t, { version: 1, adapters: [] }) }), []);
  assert.deepEqual(loadCustomAdapters({ filePath: writeConfig(t, []) }), []);
});

test('all optional adapter fields load with documented defaults and normalized regex fields', (t) => {
  const path = writeConfig(t, config({
    key: 'full-example', name: 'Full Example', vendor: 'Example Co', icon: 'FE',
    category: 'cli', costCategory: 'unknown', localOrRemote: 'unknown',
    capabilities: ['coding', 'chat'], executionModes: ['interactive', 'handoff'],
    binaries: [
      { name: 'full-example', versionArgs: ['--version'], extraDirs: ['~/.full-example/bin'] },
      { name: 'full-example-alt' },
    ],
    appNames: ['Full Example.app', 'Full Example Helper.app'],
    moduleCheck: { cmd: 'python3', args: ['-c', 'print("full")'], match: '^full$' },
    authProbe: { cmd: 'full-example', args: ['status'], match: 'ready', negate: 'not ready', flags: 'i' },
    localEndpoint: 'http://127.0.0.1:43123',
    healthWhenInstalled: 'handoff_ready', authWhenInstalled: 'owner_managed',
    requiredConfig: 'Owner starts the CLI first.',
  }));
  const [adapter] = loadCustomAdapters({ filePath: path });
  assert.equal(adapter.key, 'full-example');
  assert.deepEqual(adapter.binaries, [
    { name: 'full-example', versionArgs: ['--version'], extraDirs: ['~/.full-example/bin'] },
    { name: 'full-example-alt', versionArgs: [] },
  ]);
  assert.deepEqual(adapter.appNames, ['Full Example.app', 'Full Example Helper.app']);
  assert.equal(adapter.moduleCheck.cmd, 'python3');
  assert.deepEqual(adapter.moduleCheck.args, ['-c', 'print("full")']);
  assert.ok(adapter.moduleCheck.match instanceof RegExp);
  assert.equal(adapter.moduleCheck.match.source, '^full$');
  assert.equal(adapter.moduleCheck.match.flags, '');
  assert.equal(adapter.authProbe.negate.flags, 'i');
  assert.equal(adapter.localEndpoint, 'http://127.0.0.1:43123');
  assert.equal(adapter.healthWhenInstalled, 'handoff_ready');
  assert.equal(adapter.authWhenInstalled, 'owner_managed');
  assert.equal(adapter.requiredConfig, 'Owner starts the CLI first.');
});

// ---------------------------------------------------------------------------
// Usable with existing discovery
// ---------------------------------------------------------------------------

test('a loaded adapter is usable with discoverInstalledAgents (injected run, temp home and binary)', async (t) => {
  const path = writeConfig(t, config(baseAdapter()));
  const adapters = loadCustomAdapters({ filePath: path });
  const { home, bin } = fakeHome(t);
  const calls = [];
  const run = async (cmd, args) => {
    calls.push({ cmd, args });
    if (args.join(' ') === '--version') return { ok: true, stdout: 'acme-agent 1.4.2 (build 7)', stderr: '', exitCode: 0 };
    if (args[0] === 'auth') return { ok: true, stdout: 'Logged in as owner@example.test', stderr: '', exitCode: 0 };
    return { ok: false, stdout: '', stderr: 'unexpected command', exitCode: 127 };
  };
  const [item] = await discoverInstalledAgents({ adapters, home, env: { PATH: '' }, run });
  assert.equal(item.key, 'acme-agent');
  assert.equal(item.installed, true);
  assert.equal(item.installPath, bin);
  assert.equal(item.version, 'acme-agent 1.4.2 (build 7)');
  assert.equal(item.authStatus, 'authenticated');
  assert.equal(item.healthStatus, 'available');
  assert.equal(item.compatibility, 'compatible');
  assert.equal(item.runInference ?? null, null, 'discovery never runs inference');
  assert.equal(item.selected, false);
  assert.equal(item.enabled, false);
  assert.deepEqual(item.capabilities, ['coding', 'tools']);
  assert.deepEqual(item.executionModes, ['interactive', 'handoff']);
  assert.ok(calls.some((c) => c.cmd === bin && c.args.join(' ') === '--version'));
  assert.ok(calls.some((c) => c.cmd === bin && c.args.join(' ') === 'auth status'));

  // same adapter, probe reports "not logged in": negate wins and the item needs auth
  const deniedRun = async (cmd, args) => {
    if (args.join(' ') === '--version') return { ok: true, stdout: 'acme-agent 1.4.2', stderr: '', exitCode: 0 };
    return { ok: true, stdout: 'Not logged in. Run acme-agent auth login.', stderr: '', exitCode: 0 };
  };
  const [denied] = await discoverInstalledAgents({ adapters, home, env: { PATH: '' }, run: deniedRun });
  assert.equal(denied.authStatus, 'action_required');
  assert.equal(denied.healthStatus, 'needs_auth');
});

test('loopback localEndpoint and moduleCheck adapters are usable with discovery (mock fetch/run)', async (t) => {
  const localPath = writeConfig(t, config(baseAdapter({
    key: 'acme-local', name: 'Acme Local', vendor: 'Acme', icon: 'AL',
    category: 'local-runtime', costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference'], executionModes: ['local-api'],
    binaries: [{ name: 'acme-local', versionArgs: ['--version'] }],
    authProbe: undefined,
    localEndpoint: 'http://127.0.0.1:43123',
    requiredConfig: 'Start the local Acme server on loopback.',
  })));
  const local = loadCustomAdapters({ filePath: localPath });
  const { home } = fakeHome(t, 'acme-local');
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return { ok: true, json: async () => ({ models: [{ name: 'acme-coder:7b' }] }) };
  };
  const run = async (cmd, args) => (args.join(' ') === '--version'
    ? { ok: true, stdout: 'acme-local 3.1.0', stderr: '', exitCode: 0 }
    : { ok: false, stdout: '', stderr: 'unexpected', exitCode: 127 });
  const [item] = await discoverInstalledAgents({ adapters: local, home, env: { PATH: '' }, run, fetchImpl });
  assert.equal(item.installed, true);
  assert.equal(item.version, 'acme-local 3.1.0');
  assert.equal(item.runtimeStatus, 'running');
  assert.equal(item.authStatus, 'not_required');
  assert.equal(item.healthStatus, 'running');
  assert.deepEqual(item.availableModels, ['acme-coder:7b']);
  assert.deepEqual(fetched, ['http://127.0.0.1:43123/api/tags']);

  const modulePath = writeConfig(t, config({
    key: 'acme-module', name: 'Acme Python Module', vendor: 'Acme', icon: 'AM',
    category: 'local-runtime', costCategory: 'local-inference', localOrRemote: 'local-runtime',
    capabilities: ['local-inference'], executionModes: ['local-api'],
    moduleCheck: { cmd: 'python3', args: ['-c', 'import acme; print("acme_runtime")'], match: '\\bacme_runtime\\b' },
  }));
  const moduleAdapters = loadCustomAdapters({ filePath: modulePath });
  const moduleRun = async (cmd, args) => (cmd === 'python3' && args[0] === '-c'
    ? { ok: true, stdout: 'acme_runtime\n', stderr: '', exitCode: 0 }
    : { ok: false, stdout: '', stderr: 'unexpected', exitCode: 127 });
  const emptyHome = mkTemp(t);
  const [moduleItem] = await discoverInstalledAgents({ adapters: moduleAdapters, home: emptyHome, env: { PATH: '' }, run: moduleRun });
  assert.equal(moduleItem.installed, true);
  assert.equal(moduleItem.version, 'python module');
  assert.equal(moduleItem.authStatus, 'not_required');
  assert.equal(moduleItem.healthStatus, 'available');
  assert.equal(moduleItem.compatibility, 'compatible');
});

test('absolute binary paths are normalized to a basename + extraDirs and work with discovery', async (t) => {
  const toolDir = mkTemp(t, 'shall-custom-adapters-tools-');
  const binDir = join(toolDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, 'acme-path-cli');
  writeFileSync(binPath, '#!/bin/sh\nexit 0\n');
  chmodSync(binPath, 0o755);

  const path = writeConfig(t, config(baseAdapter({
    key: 'acme-path-cli', name: 'Acme Path CLI', binaries: [{ name: binPath, versionArgs: ['--version'] }],
    authProbe: undefined,
  })));
  const [adapter] = loadCustomAdapters({ filePath: path });
  assert.equal(adapter.binaries[0].name, 'acme-path-cli');
  assert.deepEqual(adapter.binaries[0].extraDirs, [binDir]);
  assert.equal(adapter.authProbe, undefined);

  // extraDirs already naming the same directory are not duplicated
  const dedupPath = writeConfig(t, config(baseAdapter({
    key: 'acme-path-cli', name: 'Acme Path CLI',
    binaries: [{ name: binPath, versionArgs: ['--version'], extraDirs: [binDir, '~/acme/bin'] }],
    authProbe: undefined,
  })));
  const [deduped] = loadCustomAdapters({ filePath: dedupPath });
  assert.deepEqual(deduped.binaries[0].extraDirs, [binDir, '~/acme/bin']);

  const home = mkTemp(t);
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(cmd);
    return { ok: true, stdout: 'acme-path-cli 5.0.1', stderr: '', exitCode: 0 };
  };
  const [item] = await discoverInstalledAgents({ adapters: [adapter], home, env: { PATH: '' }, run });
  assert.equal(item.installed, true);
  assert.equal(item.installPath, binPath);
  assert.equal(item.version, 'acme-path-cli 5.0.1');
  assert.ok(calls.includes(binPath));
});

test('absolute moduleCheck commands are accepted (discovery runs them directly); relative ones are rejected', (t) => {
  const adapter = baseAdapter({ authProbe: undefined, binaries: undefined });
  adapter.moduleCheck = { cmd: '/usr/bin/python3', args: ['-c', 'print(1)'], match: '1' };
  const path = writeConfig(t, config(adapter));
  const [loaded] = loadCustomAdapters({ filePath: path });
  assert.equal(loaded.moduleCheck.cmd, '/usr/bin/python3');
  assert.equal(loaded.binaries, undefined);

  adapter.moduleCheck = { cmd: './python3', args: [], match: '1' };
  configError(() => loadCustomAdapters({ filePath: writeConfig(t, config(adapter)) }),
    { code: 'custom-adapters/invalid-command', match: /bare command name or an absolute path/ });
});

// ---------------------------------------------------------------------------
// File handling failures
// ---------------------------------------------------------------------------

test('missing files, directories, symlinks and invalid paths throw clear errors', (t) => {
  const missing = join(tmpdir(), `shall-custom-adapters-missing-${process.pid}-${Date.now()}.json`);
  configError(() => loadCustomAdapters({ filePath: missing }), { code: 'custom-adapters/not-found', match: /was not found/ });

  const dir = mkTemp(t);
  configError(() => loadCustomAdapters({ filePath: dir }), { code: 'custom-adapters/not-regular-file', match: /regular file/ });

  const target = writeConfig(t, config(baseAdapter()));
  const linkDir = mkTemp(t);
  const link = join(linkDir, 'linked-adapters.json');
  symlinkSync(target, link);
  configError(() => loadCustomAdapters({ filePath: link }), { code: 'custom-adapters/symlink', match: /symbolic link/ });
  // the real file works; only the symlink is refused
  assert.equal(loadCustomAdapters({ filePath: target }).length, 1);

  configError(() => loadCustomAdapters({ filePath: '' }), { code: 'custom-adapters/invalid-path' });
  configError(() => loadCustomAdapters({ filePath: '   ' }), { code: 'custom-adapters/invalid-path' });
  configError(() => loadCustomAdapters({ filePath: 42 }), { code: 'custom-adapters/invalid-path' });
  configError(() => loadCustomAdapters({ filePath: `${target}\0ignored` }), { code: 'custom-adapters/invalid-path', match: /NUL/ });
  configError(() => loadCustomAdapters({ env: { [CUSTOM_ADAPTERS_ENV]: 42 } }), { code: 'custom-adapters/invalid-path' });
});

test('invalid JSON, invalid UTF-8 and non-object schemas throw clear errors with no partial result', (t) => {
  const path = writeConfig(t, '{ "version": 1, "adapters": [ { "key": ', { raw: true });
  configError(() => loadCustomAdapters({ filePath: path }), { code: 'custom-adapters/invalid-json', match: /not valid JSON/ });

  const empty = writeConfig(t, '', { raw: true });
  configError(() => loadCustomAdapters({ filePath: empty }), { code: 'custom-adapters/invalid-json' });

  const badUtf8 = writeConfig(t, Buffer.from([0xff, 0xfe, 0xfd]), { raw: true });
  configError(() => loadCustomAdapters({ filePath: badUtf8 }), { code: 'custom-adapters/invalid-json', match: /UTF-8/ });

  const valid = baseAdapter();
  for (const value of [
    'just a string', 42, null, true, {},
    { version: 2, adapters: [valid] },
    { version: '1', adapters: [valid] },
    { adapters: [valid] },
    { version: 1, adapters: {} },
    { version: 1, adapters: 'nope' },
  ]) {
    const p = writeConfig(t, value);
    configError(() => loadCustomAdapters({ filePath: p }), { code: 'custom-adapters/invalid-schema' });
  }
  configError(() => loadCustomAdapters({ filePath: writeConfig(t, { version: 1, adapters: [valid], extra: true }) }),
    { code: 'custom-adapters/unknown-field', match: /unknown field 'extra'/ });
  configError(() => loadCustomAdapters({ filePath: writeConfig(t, { version: 1, adapters: [valid], token: 'secret' }) }),
    { code: 'custom-adapters/credential-field', match: /credential field 'token'/ });
  const unknownTop = writeConfig(t, { version: 1, adapters: [valid], description: 'x' });
  configError(() => loadCustomAdapters({ filePath: unknownTop }), { code: 'custom-adapters/unknown-field', match: /unknown field 'description'/ });
});

test('files over 256KB are refused before parsing, including padded but otherwise valid JSON', (t) => {
  const huge = writeConfig(t, 'x'.repeat(MAX_CUSTOM_ADAPTERS_FILE_BYTES + 1), { raw: true });
  configError(() => loadCustomAdapters({ filePath: huge }), { code: 'custom-adapters/too-large', match: /exceeds the 262144-byte limit/ });

  const validJson = JSON.stringify(config(baseAdapter()));
  const padding = MAX_CUSTOM_ADAPTERS_FILE_BYTES - Buffer.byteLength(validJson) + 1;
  const padded = writeConfig(t, validJson + ' '.repeat(padding), { raw: true });
  configError(() => loadCustomAdapters({ filePath: padded }), { code: 'custom-adapters/too-large' });
});

test('validation is all-or-nothing: one bad adapter rejects the whole file with path and entry context', (t) => {
  const path = writeConfig(t, config(baseAdapter(), baseAdapter({ key: 'Bad_Key' })));
  const error = configError(() => loadCustomAdapters({ filePath: path }), { code: 'custom-adapters/invalid-key' });
  assert.ok(error.message.includes(path), 'error should include the resolved config path');
  assert.match(error.message, /adapter #2/);
  assert.match(error.message, /key/);
});

// ---------------------------------------------------------------------------
// Key rules: format, duplicates and known-key collisions
// ---------------------------------------------------------------------------

test('adapter keys must match the existing key format', (t) => {
  for (const key of ['Bad', 'UPPER', 'x', '-leading', 'has_underscore', 'has space', 'a'.repeat(41), '', 'ümlaut']) {
    badAdapter(t, (a) => { a.key = key; }, { code: 'custom-adapters/invalid-key' });
  }
  badAdapter(t, (a) => { delete a.key; }, { code: 'custom-adapters/invalid-key', match: /missing required field 'key'/ });
  // 2 and 40 chars are the accepted boundaries
  for (const key of ['ab', 'a'.repeat(40)]) {
    const path = writeConfig(t, config(baseAdapter({ key })));
    assert.equal(loadCustomAdapters({ filePath: path })[0].key, key);
  }
});

test('duplicate custom keys and collisions with known adapter keys are rejected', (t) => {
  const dup = writeConfig(t, config(baseAdapter(), baseAdapter({ name: 'Acme Agent Again' })));
  configError(() => loadCustomAdapters({ filePath: dup }), { code: 'custom-adapters/duplicate-key', match: /duplicate adapter key 'acme-agent'/ });

  const builtInCollision = writeConfig(t, config(baseAdapter({ key: 'claude' })));
  configError(() => loadCustomAdapters({ filePath: builtInCollision }),
    { code: 'custom-adapters/duplicate-key', match: /collides with a known adapter key/ });

  // knownKeys may be overridden as strings or adapter objects; [] disables the check
  const path = writeConfig(t, config(baseAdapter()));
  configError(() => loadCustomAdapters({ filePath: path, knownKeys: ['acme-agent'] }), { code: 'custom-adapters/duplicate-key' });
  configError(() => loadCustomAdapters({ filePath: path, knownKeys: [{ key: 'acme-agent' }] }), { code: 'custom-adapters/duplicate-key' });
  configError(() => loadCustomAdapters({ filePath: path, knownKeys: [...KNOWN_AGENT_ADAPTERS, { key: 'acme-agent' }] }), { code: 'custom-adapters/duplicate-key' });
  assert.equal(loadCustomAdapters({ filePath: path, knownKeys: [] }).length, 1);
  // with an empty known set a built-in key is only data, not a duplicate
  assert.equal(loadCustomAdapters({ filePath: builtInCollision, knownKeys: [] })[0].key, 'claude');
  // default known keys reject built-ins too
  configError(() => loadCustomAdapters({ filePath: builtInCollision }), { code: 'custom-adapters/duplicate-key' });

  configError(() => loadCustomAdapters({ filePath: path, knownKeys: 'acme-agent' }), { code: 'custom-adapters/invalid-argument' });
  configError(() => loadCustomAdapters({ filePath: path, knownKeys: 42 }), { code: 'custom-adapters/invalid-argument' });
  configError(() => loadCustomAdapters({ filePath: path, knownKeys: [''] }), { code: 'custom-adapters/invalid-argument' });
});

// ---------------------------------------------------------------------------
// Bounded fields and safe command definitions
// ---------------------------------------------------------------------------

test('required adapter fields and their bounds are enforced', (t) => {
  for (const field of ['name', 'vendor', 'category', 'costCategory', 'localOrRemote', 'capabilities', 'executionModes']) {
    badAdapter(t, (a) => { delete a[field]; }, { code: 'custom-adapters/invalid-value', match: new RegExp(`missing required field '${field}'`) });
  }
  badAdapter(t, (a) => { a.name = 'n'.repeat(121); }, { code: 'custom-adapters/invalid-value', match: /field 'name'/ });
  badAdapter(t, (a) => { a.name = '   '; }, { code: 'custom-adapters/invalid-value', match: /field 'name'/ });
  badAdapter(t, (a) => { a.name = 42; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.vendor = 'v'.repeat(121); }, { code: 'custom-adapters/invalid-value', match: /field 'vendor'/ });
  badAdapter(t, (a) => { a.icon = 'ICONTOOLS'; }, { code: 'custom-adapters/invalid-value', match: /field 'icon'/ });
  badAdapter(t, (a) => { a.requiredConfig = 'r'.repeat(501); }, { code: 'custom-adapters/invalid-value', match: /requiredConfig/ });
  badAdapter(t, (a) => { a.name = 'Acme\nAgent'; }, { code: 'custom-adapters/invalid-value', match: /NUL or control/ });

  for (const field of ['category', 'costCategory', 'localOrRemote']) {
    badAdapter(t, (a) => { a[field] = 'Not A Token'; }, { code: 'custom-adapters/invalid-value' });
    badAdapter(t, (a) => { a[field] = 't'.repeat(41); }, { code: 'custom-adapters/invalid-value' });
  }
  badAdapter(t, (a) => { a.healthWhenInstalled = 'Bad Value'; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authWhenInstalled = 'x'.repeat(41); }, { code: 'custom-adapters/invalid-value' });
  // underscore tokens used by the built-ins remain valid
  const path = writeConfig(t, config(baseAdapter({ healthWhenInstalled: 'handoff_ready', authWhenInstalled: 'owner_managed' })));
  assert.equal(loadCustomAdapters({ filePath: path })[0].healthWhenInstalled, 'handoff_ready');
});

test('capability and execution-mode arrays are bounded, non-empty token arrays without duplicates', (t) => {
  badAdapter(t, (a) => { a.capabilities = []; }, { code: 'custom-adapters/invalid-value', match: /between 1 and 16/ });
  badAdapter(t, (a) => { a.capabilities = Array.from({ length: 17 }, (_, i) => `cap-${i}`); }, { code: 'custom-adapters/invalid-value', match: /between 1 and 16/ });
  badAdapter(t, (a) => { a.capabilities = 'coding'; }, { code: 'custom-adapters/invalid-value', match: /array of strings/ });
  badAdapter(t, (a) => { a.capabilities = ['coding', 'coding']; }, { code: 'custom-adapters/invalid-value', match: /duplicate entry/ });
  badAdapter(t, (a) => { a.capabilities = ['Coding']; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.capabilities = ['coding', 7]; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.capabilities = ['c'.repeat(41)]; }, { code: 'custom-adapters/invalid-value' });

  badAdapter(t, (a) => { a.executionModes = []; }, { code: 'custom-adapters/invalid-value', match: /between 1 and 8/ });
  badAdapter(t, (a) => { a.executionModes = Array.from({ length: 9 }, (_, i) => `mode-${i}`); }, { code: 'custom-adapters/invalid-value', match: /between 1 and 8/ });
  badAdapter(t, (a) => { a.executionModes = ['handoff', 'handoff']; }, { code: 'custom-adapters/invalid-value', match: /duplicate entry/ });
  badAdapter(t, (a) => { a.executionModes = ['Handoff']; }, { code: 'custom-adapters/invalid-value' });
});

test('binaries are bounded; commands are bare names or absolute paths; args are string arrays only', (t) => {
  badAdapter(t, (a) => { a.binaries = []; }, { code: 'custom-adapters/invalid-value', match: /between 1 and 8/ });
  badAdapter(t, (a) => { a.binaries = Array.from({ length: 9 }, (_, i) => ({ name: `bin-${i}` })); }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.binaries = 'acme-agent'; }, { code: 'custom-adapters/invalid-value', match: /array/ });
  badAdapter(t, (a) => { a.binaries = ['acme-agent']; }, { code: 'custom-adapters/invalid-value', match: /must be an object/ });
  badAdapter(t, (a) => { a.binaries = [{ versionArgs: ['--version'] }]; }, { code: 'custom-adapters/invalid-value', match: /field 'binaries\[0\]\.name' is required/ });

  // command shapes
  for (const name of ['./bin/acme-agent', 'bin/acme-agent', '../acme-agent', '~/bin/acme-agent', 'my cli', '-acme-agent', 'acme-agent; rm -rf /']) {
    badAdapter(t, (a) => { a.binaries[0].name = name; }, { code: 'custom-adapters/invalid-command', match: /binaries\[0\]\.name/ });
  }
  // absolute binary path is accepted for binaries, but never for authProbe
  badAdapter(t, (a) => { a.authProbe.cmd = '/usr/local/bin/acme-agent'; },
    { code: 'custom-adapters/invalid-command', match: /authProbe\.cmd.*bare command name/ });
  badAdapter(t, (a) => { a.authProbe.cmd = './acme-agent'; }, { code: 'custom-adapters/invalid-command' });

  // versionArgs bounds, types and NUL/control rejection
  badAdapter(t, (a) => { a.binaries[0].versionArgs = '--version'; }, { code: 'custom-adapters/invalid-value', match: /array of strings/ });
  badAdapter(t, (a) => { a.binaries[0].versionArgs = Array.from({ length: 17 }, () => '--x'); }, { code: 'custom-adapters/invalid-value', match: /between 0 and 16/ });
  badAdapter(t, (a) => { a.binaries[0].versionArgs = ['v'.repeat(301)]; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.binaries[0].versionArgs = [7]; }, { code: 'custom-adapters/invalid-value', match: /must be a string/ });
  badAdapter(t, (a) => { a.binaries[0].versionArgs = ['--version\0; rm -rf /']; }, { code: 'custom-adapters/invalid-value', match: /NUL/ });
  badAdapter(t, (a) => { a.binaries[0].versionArgs = ['--version\n']; }, { code: 'custom-adapters/invalid-value', match: /NUL or control/ });

  // unknown fields are rejected, so args cannot be smuggled into a binary definition
  badAdapter(t, (a) => { a.binaries[0].args = ['--version']; }, { code: 'custom-adapters/unknown-field', match: /unknown field 'args'/ });
  badAdapter(t, (a) => { a.binaries[0].env = { API_KEY: 'x' }; }, { code: 'custom-adapters/credential-field', match: /credential field 'env'/ });
  badAdapter(t, (a) => { a.binaries[0].shell = true; }, { code: 'custom-adapters/unknown-field' });
  badAdapter(t, (a) => { a.authProbe.shell = true; }, { code: 'custom-adapters/unknown-field', match: /authProbe/ });
  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: 'x', shell: true }; }, { code: 'custom-adapters/unknown-field' });
  badAdapter(t, (a) => { a.shell = true; }, { code: 'custom-adapters/unknown-field' });

  // extraDirs: bounded, absolute or ~/, no traversal
  badAdapter(t, (a) => { a.binaries[0].extraDirs = 'relative/dir'; }, { code: 'custom-adapters/invalid-value', match: /must be an array/ });
  badAdapter(t, (a) => { a.binaries[0].extraDirs = ['relative/dir']; }, { code: 'custom-adapters/invalid-command', match: /absolute directory or start with/ });
  badAdapter(t, (a) => { a.binaries[0].extraDirs = ['/opt/../etc']; }, { code: 'custom-adapters/invalid-command', match: /\.\./ });
  badAdapter(t, (a) => { a.binaries[0].extraDirs = ['~/x/../../etc']; }, { code: 'custom-adapters/invalid-command', match: /\.\./ });
  badAdapter(t, (a) => { a.binaries[0].extraDirs = Array.from({ length: 9 }, (_, i) => `/opt/dir-${i}`); }, { code: 'custom-adapters/invalid-value', match: /at most 8/ });
  badAdapter(t, (a) => { a.binaries[0].extraDirs = ['/opt/dir\0']; }, { code: 'custom-adapters/invalid-value', match: /NUL/ });

  // appNames: bounded and path-separator free
  badAdapter(t, (a) => { a.appNames = []; }, { code: 'custom-adapters/invalid-value', match: /between 1 and 8/ });
  badAdapter(t, (a) => { a.appNames = ['Not An App']; }, { code: 'custom-adapters/invalid-value', match: /\.app/ });
  badAdapter(t, (a) => { a.appNames = ['../Evil.app']; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.appNames = ['Evil/Thing.app']; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.appNames = Array.from({ length: 9 }, (_, i) => `App ${i}.app`); }, { code: 'custom-adapters/invalid-value', match: /between 1 and 8/ });

  // valid boundary examples still load
  const valid = writeConfig(t, config(baseAdapter({
    binaries: [{ name: 'acme-agent', versionArgs: Array.from({ length: 16 }, (_, i) => `--arg-${i}`) }],
    appNames: ['Acme Agent.app'],
  })));
  assert.equal(loadCustomAdapters({ filePath: valid })[0].binaries[0].versionArgs.length, 16);
});

test('authProbe and moduleCheck regexes are length-limited, flag-checked and compile errors are clear', (t) => {
  badAdapter(t, (a) => { a.authProbe.match = '('; }, { code: 'custom-adapters/invalid-regex', match: /authProbe\.match' is not a valid regular expression/ });
  badAdapter(t, (a) => { a.authProbe.negate = '['; }, { code: 'custom-adapters/invalid-regex', match: /authProbe\.negate' is not a valid regular expression/ });
  badAdapter(t, (a) => { a.authProbe.match = 'm'.repeat(MAX_CUSTOM_ADAPTER_REGEX_LENGTH + 1); }, { code: 'custom-adapters/invalid-value', match: /between 1 and 200/ });
  badAdapter(t, (a) => { a.authProbe.negate = 'n'.repeat(MAX_CUSTOM_ADAPTER_REGEX_LENGTH + 1); }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authProbe.match = ''; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authProbe.match = 7; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authProbe.match = 'x\0y'; }, { code: 'custom-adapters/invalid-value', match: /NUL/ });
  for (const flags of ['g', 'y', 'u', 'd', 'ii', 'imx', 'I', 7]) {
    badAdapter(t, (a) => { a.authProbe.flags = flags; }, { code: 'custom-adapters/invalid-regex', match: /flags/ });
  }
  badAdapter(t, (a) => { a.authProbe.match = 'x'; delete a.authProbe.flags; a.authProbe.negate = '('; }, { code: 'custom-adapters/invalid-regex' });
  badAdapter(t, (a) => { delete a.authProbe.cmd; }, { code: 'custom-adapters/invalid-value', match: /authProbe\.cmd' is required/ });
  badAdapter(t, (a) => { delete a.authProbe.match; }, { code: 'custom-adapters/invalid-value', match: /authProbe\.match' is required/ });
  badAdapter(t, (a) => { a.authProbe = 'acme-agent auth status'; }, { code: 'custom-adapters/invalid-value', match: /must be an object/ });
  badAdapter(t, (a) => { a.authProbe.args = 'auth'; }, { code: 'custom-adapters/invalid-value', match: /array of strings/ });
  badAdapter(t, (a) => { a.authProbe.args = Array.from({ length: 17 }, () => 'x'); }, { code: 'custom-adapters/invalid-value', match: /between 0 and 16/ });
  badAdapter(t, (a) => { a.authProbe.args = ['x'.repeat(301)]; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authProbe.args = ['ok', null]; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.authProbe.args = ['ok\0']; }, { code: 'custom-adapters/invalid-value', match: /NUL/ });

  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: '(' }; }, { code: 'custom-adapters/invalid-regex', match: /moduleCheck\.match/ });
  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: 'm'.repeat(201) }; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: 'x', flags: 'g' }; }, { code: 'custom-adapters/invalid-regex' });
  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: 'x' }; delete a.authProbe; a.moduleCheck.args = ['x\0']; }, { code: 'custom-adapters/invalid-value', match: /NUL/ });

  // optional args default to [] and valid flags apply to both auth patterns
  const valid = writeConfig(t, config(baseAdapter({
    authProbe: { cmd: 'acme-agent', match: 'ready', negate: 'maintenance', flags: 'im' },
    moduleCheck: { cmd: 'python3', match: 'acme' },
  })));
  const [loaded] = loadCustomAdapters({ filePath: valid });
  assert.deepEqual(loaded.authProbe.args, []);
  assert.equal(loaded.authProbe.match.flags, 'im');
  assert.equal(loaded.authProbe.negate.flags, 'im');
  assert.deepEqual(loaded.moduleCheck.args, []);
  assert.equal(loaded.moduleCheck.match.source, 'acme');
});

test('localEndpoint must be an http(s) loopback URL with a literal loopback host and no embedded credentials', (t) => {
  const accepted = [
    'http://127.0.0.1:11434',
    'https://localhost:8443/v1/models',
    'http://[::1]:9999',
  ];
  for (const endpoint of accepted) {
    const path = writeConfig(t, config(baseAdapter({ localEndpoint: endpoint })));
    assert.equal(loadCustomAdapters({ filePath: path })[0].localEndpoint, endpoint);
  }
  const rejected = [
    'http://example.com:11434', 'https://127.0.0.2:8080', 'http://localhost.evil.example',
    'http://evil-localhost:11434', 'http://0.0.0.0:11434', 'http://[::ffff:127.0.0.1]:11434',
    'ftp://127.0.0.1:21', 'file:///tmp/adapters.json', 'ws://127.0.0.1:11434',
    'http://user:pass@localhost:11434', 'http://user@localhost:11434',
    'http://localhost:11434/?token=secret', 'http://localhost:11434/#frag',
    'not a url', 'http://127.0.0.1:99999',
  ];
  for (const endpoint of rejected) {
    badAdapter(t, (a) => { a.localEndpoint = endpoint; }, { code: 'custom-adapters/invalid-endpoint' });
  }
  badAdapter(t, (a) => { a.localEndpoint = ''; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.localEndpoint = `http://127.0.0.1/${'a'.repeat(400)}`; }, { code: 'custom-adapters/invalid-value' });
  badAdapter(t, (a) => { a.localEndpoint = 1234; }, { code: 'custom-adapters/invalid-value' });
});

test('credential-bearing and unknown fields are rejected everywhere (no secrets in adapter files)', (t) => {
  for (const field of ['apiKey', 'api_key', 'token', 'cookie', 'secret', 'password', 'credentials', 'authorization', 'env']) {
    badAdapter(t, (a) => { a[field] = 'do-not-store-me'; }, { code: 'custom-adapters/credential-field', match: new RegExp(`credential field '${field}'`) });
  }
  badAdapter(t, (a) => { a.authProbe.token = 'x'; }, { code: 'custom-adapters/credential-field', match: /authProbe.*credential field 'token'/ });
  badAdapter(t, (a) => { a.authProbe.cookie = 'x'; }, { code: 'custom-adapters/credential-field' });
  badAdapter(t, (a) => { a.authProbe.headers = { Authorization: 'Bearer x' }; }, { code: 'custom-adapters/unknown-field', match: /authProbe.*unknown field 'headers'/ });
  badAdapter(t, (a) => { a.binaries[0].apiKey = 'x'; }, { code: 'custom-adapters/credential-field' });
  badAdapter(t, (a) => { a.moduleCheck = { cmd: 'python3', args: [], match: 'x', token: 'x' }; }, { code: 'custom-adapters/credential-field' });
  badAdapter(t, (a) => { a.description = 'not a documented field'; }, { code: 'custom-adapters/unknown-field', match: /unknown field 'description'/ });
  badAdapter(t, (a) => { a.unattended = true; }, { code: 'custom-adapters/unknown-field', match: /unknown field 'unattended'/ });
});

test('at most 32 adapters per file; the 33rd is rejected with no partial result', (t) => {
  const minimal = (index) => ({
    key: `custom-${index}`, name: `Custom ${index}`, vendor: 'Vendor', category: 'cli',
    costCategory: 'unknown', localOrRemote: 'unknown', capabilities: ['coding'], executionModes: ['handoff'],
  });
  const ok = writeConfig(t, config(...Array.from({ length: MAX_CUSTOM_ADAPTERS }, (_, i) => minimal(i))));
  assert.equal(loadCustomAdapters({ filePath: ok }).length, MAX_CUSTOM_ADAPTERS);
  const tooMany = writeConfig(t, config(...Array.from({ length: MAX_CUSTOM_ADAPTERS + 1 }, (_, i) => minimal(i))));
  configError(() => loadCustomAdapters({ filePath: tooMany }), { code: 'custom-adapters/invalid-schema', match: /at most 32 adapters/ });
});

// ---------------------------------------------------------------------------
// mergeCustomAdapters / describeCustomAdapterConfig
// ---------------------------------------------------------------------------

test('mergeCustomAdapters preserves order, does not mutate inputs, and rejects any duplicate key', () => {
  const known = [{ key: 'deepseek' }, { key: 'claude' }];
  const custom = [{ key: 'acme-agent' }, { key: 'acme-local' }];
  const merged = mergeCustomAdapters(known, custom);
  assert.deepEqual(merged.map((a) => a.key), ['deepseek', 'claude', 'acme-agent', 'acme-local']);
  assert.equal(merged.length, 4);
  assert.equal(known.length, 2);
  assert.equal(custom.length, 2);
  assert.notEqual(merged, known);
  assert.notEqual(merged, custom);
  assert.deepEqual(mergeCustomAdapters([], custom).map((a) => a.key), ['acme-agent', 'acme-local']);

  configError(() => mergeCustomAdapters([{ key: 'claude' }], [{ key: 'claude' }]),
    { code: 'custom-adapters/duplicate-key', match: /duplicate adapter key 'claude'.*known\[0\].*custom\[0\]/ });
  configError(() => mergeCustomAdapters([{ key: 'a' }, { key: 'a' }], []), { code: 'custom-adapters/duplicate-key', match: /duplicate adapter key 'a'/ });
  configError(() => mergeCustomAdapters([], [{ key: 'b' }, { key: 'b' }]), { code: 'custom-adapters/duplicate-key', match: /duplicate adapter key 'b'/ });

  configError(() => mergeCustomAdapters(null, []), { code: 'custom-adapters/invalid-argument' });
  configError(() => mergeCustomAdapters([], undefined), { code: 'custom-adapters/invalid-argument' });
  configError(() => mergeCustomAdapters([{}], []), { code: 'custom-adapters/invalid-argument', match: /non-empty string key/ });
  configError(() => mergeCustomAdapters([], [null]), { code: 'custom-adapters/invalid-argument' });
});

test('mergeCustomAdapters accepts the loaded adapter list and the built-in catalogue together', (t) => {
  const path = writeConfig(t, config(baseAdapter()));
  const custom = loadCustomAdapters({ filePath: path });
  const merged = mergeCustomAdapters(KNOWN_AGENT_ADAPTERS, custom);
  assert.equal(merged.length, KNOWN_AGENT_ADAPTERS.length + 1);
  assert.equal(merged.at(-1).key, 'acme-agent');
  assert.equal(new Set(merged.map((a) => a.key)).size, merged.length);
});

test('describeCustomAdapterConfig returns a JSON-safe summary without RegExp objects', (t) => {
  const path = writeConfig(t, config(baseAdapter(), baseAdapter({
    key: 'local-example', name: 'Local Example', authProbe: undefined,
    localEndpoint: 'http://localhost:4567',
    moduleCheck: { cmd: 'python3', args: ['-c', 'print(1)'], match: '^1$' },
  })));
  const loaded = loadCustomAdapters({ filePath: path });
  const described = describeCustomAdapterConfig(loaded);
  assert.equal(described.count, 2);
  assert.equal(described.adapters[0].key, 'acme-agent');
  assert.equal(described.adapters[0].authProbe.match, 'logged in');
  assert.equal(described.adapters[0].authProbe.negate, 'not logged in');
  assert.equal(described.adapters[0].authProbe.flags, 'i');
  assert.equal(described.adapters[0].moduleCheck, null);
  assert.equal(described.adapters[1].localEndpoint, 'http://localhost:4567');
  assert.equal(described.adapters[1].moduleCheck.match, '^1$');
  assert.equal(described.adapters[1].authProbe, null);
  assert.deepEqual(described.adapters[0].capabilities, ['coding', 'tools']);
  assert.deepEqual(described.adapters[0].binaries, [{ name: 'acme-agent', versionArgs: ['--version'], extraDirs: [] }]);
  const serialized = JSON.stringify(described);
  assert.equal(typeof serialized, 'string');
  assert.ok(!serialized.includes('lastIndex'));
  assert.deepEqual(describeCustomAdapterConfig(), { count: 0, adapters: [] });
  configError(() => describeCustomAdapterConfig('nope'), { code: 'custom-adapters/invalid-argument' });
});

test('loading is pure data validation: nothing is executed or enabled by loadCustomAdapters', (t) => {
  // A file referencing commands that do not exist still loads — loader must not execute them.
  const path = writeConfig(t, config(baseAdapter({
    binaries: [{ name: 'definitely-not-installed-acme', versionArgs: ['--version'] }],
    authProbe: { cmd: 'definitely-not-installed-acme', args: ['status'], match: 'ok' },
  })));
  const loaded = loadCustomAdapters({ filePath: path });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].selected, undefined);
  assert.equal(loaded[0].enabled, undefined);
  assert.equal(loaded[0].installed, undefined);
});
