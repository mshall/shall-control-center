// V6.4 D06 — Stable/Development macOS Keychain channel namespacing.
//
// The Keychain vault already scopes an item's service by user + provider. A
// Stable and a Development app share the same macOS user and login keychain,
// so the runtime profile id now also qualifies the service name. These tests
// prove the namespacing unit-by-unit, prove app.js resolves/passes the channel,
// and (optionally) run a real disposable temp keychain on macOS. They never
// touch the login/default keychain or print a fixture secret.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, resolveKeychainChannel } from '../src/app.js';
import {
  KEYCHAIN_SERVICE_PREFIX,
  KeychainVaultError,
  createMacosKeychainStore,
  createMacosKeychainVault,
  keychainItemNames,
  validateKeychainNames,
} from '../../../scripts/macos-keychain-vault.mjs';
import {
  createCredentialVault,
  createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { defineProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';

const STABLE_PROFILE = 'shall-control-center';
const DEV_PROFILE = 'shall-control-center-dev';

function jsonStdout(value) {
  return { status: 0, stdout: JSON.stringify(value), stderr: '' };
}

/** In-memory stand-in for the compiled helper, addressable per (service, account, keychain). */
function createMemoryRunner() {
  const items = new Map();
  const calls = [];
  const runner = async (request) => {
    calls.push({
      operation: request.operation,
      service: request.service,
      account: request.account,
      keychainPath: request.keychainPath,
      stdin: request.stdin === null ? null : Buffer.from(request.stdin),
    });
    const id = `${request.service}\u0000${request.account}\u0000${request.keychainPath ?? ''}`;
    switch (request.operation) {
      case 'set':
        items.set(id, Buffer.from(request.stdin).toString('base64'));
        return jsonStdout({ ok: true });
      case 'get': {
        const value = items.get(id);
        return value === undefined
          ? jsonStdout({ ok: true, found: false })
          : jsonStdout({ ok: true, found: true, valueBase64: value });
      }
      case 'delete':
        return jsonStdout({ ok: true, deleted: items.delete(id) });
      default:
        throw new Error(`unexpected operation ${request.operation}`);
    }
  };
  return { runner, calls, items };
}

function tempRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-keychain-channel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function packagedRuntimeRoot(root) {
  return join(root, 'Contents', 'Resources', 'runtime');
}

function writePackagedInfoPlist(root, { profileName, channel }) {
  const contents = join(root, 'Contents');
  mkdirSync(contents, { recursive: true });
  const entries = [];
  if (profileName !== undefined) entries.push(`<key>ShallProfileName</key><string>${profileName}</string>`);
  if (channel !== undefined) entries.push(`<key>ShallChannel</key><string>${channel}</string>`);
  writeFileSync(join(contents, 'Info.plist'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    ...entries,
    '</dict></plist>',
    '',
  ].join('\n'));
}

// ---------------------------------------------------------------------------
// Unit tests (no Keychain access)
// ---------------------------------------------------------------------------

test('channel names are validated and add a distinct service component while preserving the legacy default', () => {
  const base = { userKey: 'user-a', providerId: 'github', connectionId: 'conn_abc' };
  const legacy = keychainItemNames(base);
  const stable = keychainItemNames({ ...base, channel: STABLE_PROFILE });
  const dev = keychainItemNames({ ...base, channel: DEV_PROFILE });

  assert.deepEqual(legacy, {
    service: `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`,
    account: 'shall.plugins.connections.v1.conn_abc',
  });
  assert.equal(stable.service, `${KEYCHAIN_SERVICE_PREFIX}.${STABLE_PROFILE}.user-a.github`);
  assert.equal(dev.service, `${KEYCHAIN_SERVICE_PREFIX}.${DEV_PROFILE}.user-a.github`);
  assert.notEqual(stable.service, dev.service);
  assert.equal(stable.account, dev.account);
  assert.notEqual(stable.service, legacy.service);
  assert.deepEqual(keychainItemNames({ ...base, channel: null }), legacy);

  // A dot in a channel is escaped like any other service component.
  assert.match(
    keychainItemNames({ ...base, channel: 'a.b' }).service,
    /\.a%2Eb\.user-a\.github$/,
  );

  assert.deepEqual(validateKeychainNames({ ...base, channel: STABLE_PROFILE }), { ok: true, errors: [] });
  const invalidChannels = ['', 'has space', 'a/b', '..', 'x'.repeat(65), 42];
  for (const channel of invalidChannels) {
    assert.equal(validateKeychainNames({ ...base, channel }).ok, false, JSON.stringify(channel));
    assert.throws(
      () => keychainItemNames({ ...base, channel }),
      (error) => error instanceof KeychainVaultError && error.code === 'invalid_request',
    );
  }

  let runnerCalls = 0;
  assert.throws(
    () => createMacosKeychainStore({
      userKey: 'user-a',
      providerId: 'github',
      channel: 'has space',
      runHelper: async () => { runnerCalls += 1; return jsonStdout({ ok: true }); },
    }),
    (error) => error instanceof KeychainVaultError && error.code === 'invalid_request',
  );
  assert.equal(runnerCalls, 0);
});

test('channel-scoped vaults isolate the same user/provider in the injectable helper runner', async () => {
  const { runner, calls } = createMemoryRunner();
  const keychainPath = '/tmp/shall-v64-channel-test.keychain-db';
  const common = { userKey: 'user-a', providerId: 'github', keychainPath, runHelper: runner };
  const stable = createMacosKeychainVault({ ...common, channel: STABLE_PROFILE });
  const dev = createMacosKeychainVault({ ...common, channel: DEV_PROFILE });
  const legacy = createMacosKeychainVault(common);

  assert.equal(stable.service, `${KEYCHAIN_SERVICE_PREFIX}.${STABLE_PROFILE}.user-a.github`);
  assert.equal(dev.service, `${KEYCHAIN_SERVICE_PREFIX}.${DEV_PROFILE}.user-a.github`);
  assert.equal(legacy.service, `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`);
  assert.equal(new Set([stable.service, dev.service, legacy.service]).size, 3);
  assert.equal(stable.describe().channel, STABLE_PROFILE);
  assert.equal(dev.describe().channel, DEV_PROFILE);
  assert.equal(legacy.describe().channel, null);
  assert.equal(stable.channel, STABLE_PROFILE);
  assert.deepEqual(stable.describe().methods, ['putSecret', 'getSecret', 'removeSecret', 'hasSecret']);

  const stableBundle = { accessToken: 'fixture-stable-channel-token' };
  const devBundle = { accessToken: 'fixture-dev-channel-token' };
  await stable.putSecret('conn_shared', stableBundle);

  // Same user, provider, connectionId and keychain: only the channel differs.
  assert.equal(await dev.getSecret('conn_shared'), null);
  assert.equal(await legacy.getSecret('conn_shared'), null);
  await dev.putSecret('conn_shared', devBundle);
  assert.deepEqual(await stable.getSecret('conn_shared'), stableBundle);
  assert.deepEqual(await dev.getSecret('conn_shared'), devBundle);
  assert.equal(await legacy.getSecret('conn_shared'), null);

  // The helper-visible fields (and therefore argv) never contain secret material.
  const argvish = JSON.stringify(calls.map((call) => ({
    operation: call.operation,
    service: call.service,
    account: call.account,
    keychainPath: call.keychainPath,
  })));
  assert.equal(argvish.includes('fixture-stable-channel-token'), false);
  assert.equal(argvish.includes('fixture-dev-channel-token'), false);
  assert.ok(calls.every((call) => !call.service.includes('fixture-')));

  // Removing one channel's item must not remove the other's.
  await stable.removeSecret('conn_shared');
  assert.equal(await stable.getSecret('conn_shared'), null);
  assert.deepEqual(await dev.getSecret('conn_shared'), devBundle);
  await dev.putSecret('conn_shared', { accessToken: 'fixture-dev-channel-token-two' });
  assert.equal(await stable.getSecret('conn_shared'), null);
  assert.deepEqual(await dev.getSecret('conn_shared'), { accessToken: 'fixture-dev-channel-token-two' });
  await legacy.putSecret('conn_shared', { accessToken: 'fixture-legacy-channel-token' });
  assert.equal(await stable.getSecret('conn_shared'), null);
  assert.deepEqual(await legacy.getSecret('conn_shared'), { accessToken: 'fixture-legacy-channel-token' });
  assert.equal((await dev.getSecret('conn_shared')).accessToken, 'fixture-dev-channel-token-two');
});

test('resolveKeychainChannel: option > packaged Info.plist > env > profile path > stable fallback', (t) => {
  const root = tempRoot(t);
  const sourceRoot = packagedRuntimeRoot(root);

  // No packaged plist and no signal: source/test runs default to the Stable profile.
  assert.equal(resolveKeychainChannel({ sourceRoot, env: {} }), STABLE_PROFILE);

  // Explicit createApp option wins over environment and accepts channel names or profile ids.
  assert.equal(resolveKeychainChannel({ option: 'development', sourceRoot, env: { SHALL_CHANNEL: 'stable' } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ option: 'stable', sourceRoot, env: { SHALL_CHANNEL: 'development' } }), STABLE_PROFILE);
  assert.equal(resolveKeychainChannel({ option: DEV_PROFILE, sourceRoot, env: {} }), DEV_PROFILE);
  assert.throws(() => resolveKeychainChannel({ option: 'has space' }), TypeError);

  // Explicit env selection for a source checkout/dev run.
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_CHANNEL: 'development' } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_CHANNEL: 'stable' } }), STABLE_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_KEYCHAIN_CHANNEL: DEV_PROFILE } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_PROFILE_NAME: DEV_PROFILE } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_CHANNEL: 'not valid channel' } }), STABLE_PROFILE);

  // Runtime-profile path basenames (what the packaged launcher puts in SHALL_STATE_DIR).
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_STATE_DIR: '/tmp/somewhere/shall-control-center-dev' } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_DATA_DIR: '/tmp/somewhere/shall-control-center-dev/data' } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: {}, dataDir: '/tmp/somewhere/shall-control-center-dev/data' }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, env: {}, dataDir: '/tmp/somewhere/unrelated-profile/data' }), STABLE_PROFILE);

  // Packaged bundle: Info.plist ShallProfileName is authoritative and beats ambient env.
  writePackagedInfoPlist(root, { profileName: DEV_PROFILE, channel: 'development' });
  assert.equal(resolveKeychainChannel({
    sourceRoot,
    env: {
      SHALL_CHANNEL: 'stable',
      SHALL_KEYCHAIN_CHANNEL: STABLE_PROFILE,
      SHALL_PROFILE_NAME: STABLE_PROFILE,
      SHALL_STATE_DIR: '/tmp/somewhere/shall-control-center',
    },
  }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot, option: 'stable', env: { SHALL_CHANNEL: 'development' } }), STABLE_PROFILE);

  // Stable bundle wins over a decoy dev SHALL_CHANNEL in the inherited env.
  writePackagedInfoPlist(root, { profileName: STABLE_PROFILE, channel: 'stable' });
  assert.equal(resolveKeychainChannel({ sourceRoot, env: { SHALL_CHANNEL: 'development' } }), STABLE_PROFILE);

  // If only ShallChannel is present it maps through the stable|development names.
  writePackagedInfoPlist(root, { channel: 'development' });
  assert.equal(resolveKeychainChannel({ sourceRoot, env: {} }), DEV_PROFILE);

  // An unrelated Info.plist outside Contents/Resources/runtime is never read.
  const notRuntime = join(root, 'Contents', 'Resources', 'other');
  assert.equal(resolveKeychainChannel({ sourceRoot: notRuntime, env: { SHALL_CHANNEL: 'development' } }), DEV_PROFILE);
  assert.equal(resolveKeychainChannel({ sourceRoot: notRuntime, env: {} }), STABLE_PROFILE);
});

// ---------------------------------------------------------------------------
// app.js wiring (injected memory vault; no Keychain access)
// ---------------------------------------------------------------------------

const CHANNEL_FIXTURE = 'channel-fixture';
const CHANNEL_ENV_KEYS = ['SHALL_CHANNEL', 'SHALL_PROFILE_NAME', 'SHALL_KEYCHAIN_CHANNEL', 'SHALL_STATE_DIR', 'SHALL_DATA_DIR'];

async function withChannelEnv(t, overrides, run) {
  const saved = {};
  for (const key of new Set([...CHANNEL_ENV_KEYS, ...Object.keys(overrides)])) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function channelFlow() {
  return defineProviderFlow({
    providerId: CHANNEL_FIXTURE,
    displayName: 'Channel fixture provider',
    authorizationEndpoint: `https://${CHANNEL_FIXTURE}.fixture.invalid/oauth/authorize`,
    tokenEndpoint: `https://${CHANNEL_FIXTURE}.fixture.invalid/oauth/token`,
    clientId: 'fixture-public-client-id',
    redirectUri: `http://localhost/api/v1/plugins/connections/${CHANNEL_FIXTURE}/callback`,
    scopes: { requested: ['read:account'] },
    capabilities: [{ id: 'account.read', title: 'Read the account', requiresScopes: ['read:account'] }],
  });
}

function makeChannelRuntime(t, options = {}) {
  const seen = [];
  const runtime = createApp({
    dbPath: ':memory:',
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [channelFlow()],
    pluginConnectionVaultFactory: ({ userKey, workspaceId, providerId, channel }) => {
      seen.push({ userKey, workspaceId, providerId, channel });
      return createCredentialVault({ store: createMemoryCredentialStore() });
    },
    ...options,
  });
  t.after(() => { try { runtime.db.close(); } catch { /* already closed */ } });
  return { runtime, seen };
}

async function beginChannelConnection(app) {
  const response = await app.request(`http://localhost/api/v1/plugins/connections/${CHANNEL_FIXTURE}/begin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTarget: { windowId: 'fixture-window', route: '/plugins?tab=connected' } }),
  });
  const text = await response.text();
  return { status: response.status, text };
}

test('createApp resolves the Keychain channel and passes it to the connection vault factory', async (t) => {
  await withChannelEnv(t, {}, async () => {
    // No signal → Stable profile id (app.js always supplies a channel).
    const { runtime, seen } = makeChannelRuntime(t);
    const started = await beginChannelConnection(runtime.app);
    assert.equal(started.status, 200, started.text);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].channel, STABLE_PROFILE);
  });

  // Explicit app option, overriding an env that would select Development.
  await withChannelEnv(t, { SHALL_CHANNEL: 'development' }, async () => {
    const { runtime, seen } = makeChannelRuntime(t, { keychainChannel: STABLE_PROFILE });
    const started = await beginChannelConnection(runtime.app);
    assert.equal(started.status, 200, started.text);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].channel, STABLE_PROFILE);
  });

  await withChannelEnv(t, { SHALL_CHANNEL: 'development' }, async () => {
    const { runtime, seen } = makeChannelRuntime(t);
    const started = await beginChannelConnection(runtime.app);
    assert.equal(started.status, 200, started.text);
    assert.equal(seen[0].channel, DEV_PROFILE);
  });

  // Development package state-dir basename (what the runtime profile supplies).
  await withChannelEnv(t, { SHALL_STATE_DIR: '/tmp/shall-channel-test/shall-control-center-dev' }, async () => {
    const { runtime, seen } = makeChannelRuntime(t);
    const started = await beginChannelConnection(runtime.app);
    assert.equal(started.status, 200, started.text);
    assert.equal(seen[0].channel, DEV_PROFILE);
  });
});

// ---------------------------------------------------------------------------
// Optional real macOS Keychain integration (disposable temp keychain only)
// ---------------------------------------------------------------------------

const SECURITY_BIN = '/usr/bin/security';

function integrationSkipReason() {
  if (process.env.SHALL_KEYCHAIN_VAULT_TEST === '0') return 'disabled by SHALL_KEYCHAIN_VAULT_TEST=0';
  if (process.platform !== 'darwin') return 'macOS-only: Security framework and /usr/bin/security are unavailable';
  if (!existsSync(SECURITY_BIN)) return '/usr/bin/security is unavailable';
  if (existsSync('/usr/bin/swiftc')) {
    const probe = spawnSync('/usr/bin/swiftc', ['--version'], { encoding: 'utf8', timeout: 20_000 });
    return probe.status === 0 ? false : 'swiftc is not runnable';
  }
  const found = spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 20_000 });
  if (found.status === 0 && found.stdout.trim()) return false;
  return 'swiftc was not found (needed to build the Keychain helper)';
}

const INTEGRATION_SKIP = integrationSkipReason();

function userKeychainSearchList() {
  const result = spawnSync(SECURITY_BIN, ['list-keychains', '-d', 'user'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, 'could not read the user keychain search list');
  return result.stdout;
}

/** Create a disposable keychain in a temp dir; never touches the login/default keychain. */
function createDisposableKeychain(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-keychain-channel-kc-'));
  const keychainPath = join(dir, 'disposable.keychain-db');
  const password = randomBytes(24).toString('base64url');
  const security = (args) => spawnSync(SECURITY_BIN, args, { encoding: 'utf8', timeout: 30_000 });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      const deleted = security(['delete-keychain', keychainPath]);
      if (deleted.status !== 0) throw new Error('security delete-keychain failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  t.after(cleanup);
  const created = security(['create-keychain', '-p', password, keychainPath]);
  assert.equal(created.status, 0, 'security create-keychain failed');
  const unlocked = security(['unlock-keychain', '-p', password, keychainPath]);
  assert.equal(unlocked.status, 0, 'security unlock-keychain failed');
  return { dir, keychainPath, security, cleanup };
}

test('macOS integration: Stable and Development vaults get distinct Keychain services/items and cannot read each other', { skip: INTEGRATION_SKIP }, async (t) => {
  const before = userKeychainSearchList();
  const { keychainPath, security, cleanup } = createDisposableKeychain(t);
  try {
    const userKey = 'user-channel';
    const providerId = 'github';
    const stable = createMacosKeychainVault({ userKey, providerId, channel: STABLE_PROFILE, keychainPath });
    const dev = createMacosKeychainVault({ userKey, providerId, channel: DEV_PROFILE, keychainPath });
    const legacy = createMacosKeychainVault({ userKey, providerId, keychainPath });

    assert.equal(stable.describe().channel, STABLE_PROFILE);
    assert.equal(dev.describe().channel, DEV_PROFILE);
    assert.equal(legacy.describe().channel, null);
    assert.equal(stable.service, `${KEYCHAIN_SERVICE_PREFIX}.${STABLE_PROFILE}.${userKey}.${providerId}`);
    assert.equal(dev.service, `${KEYCHAIN_SERVICE_PREFIX}.${DEV_PROFILE}.${userKey}.${providerId}`);
    assert.equal(legacy.service, `${KEYCHAIN_SERVICE_PREFIX}.${userKey}.${providerId}`);
    assert.notEqual(stable.service, dev.service);

    const stableBundle = { accessToken: 'fixture-stable-channel-token', refreshToken: 'fixture-stable-refresh-token' };
    const devBundle = { accessToken: 'fixture-dev-channel-token', refreshToken: 'fixture-dev-refresh-token' };
    const account = `shall.plugins.connections.v1.conn_shared`;

    // Same user, provider, connectionId and keychain: Stable's item exists only
    // under Stable's service; Development and the legacy direct vault read null.
    await stable.putSecret('conn_shared', stableBundle);
    assert.deepEqual(await stable.getSecret('conn_shared'), stableBundle);
    assert.equal(await dev.getSecret('conn_shared'), null);
    assert.equal(await legacy.getSecret('conn_shared'), null);

    await dev.putSecret('conn_shared', devBundle);
    assert.deepEqual(await stable.getSecret('conn_shared'), stableBundle);
    assert.deepEqual(await dev.getSecret('conn_shared'), devBundle);
    assert.equal(await legacy.getSecret('conn_shared'), null);

    // Both generic-password items carry their channel-specific service and the
    // same account in the disposable keychain (attribute lookup only, never -w).
    for (const [channel, vault] of [[STABLE_PROFILE, stable], [DEV_PROFILE, dev]]) {
      const names = keychainItemNames({ userKey, providerId, connectionId: 'conn_shared', channel });
      assert.equal(names.account, account);
      assert.equal(names.service, vault.service);
      const found = security(['find-generic-password', '-s', names.service, '-a', names.account, keychainPath]);
      assert.equal(found.status, 0, `expected a keychain item for ${channel}`);
      assert.ok(found.stdout.includes(names.service));
      assert.ok(found.stdout.includes(names.account));
    }

    // Legacy (no channel) service is a separate item and never a silent fallback.
    const legacyFound = security(['find-generic-password', '-s', legacy.service, '-a', account, keychainPath]);
    assert.equal(legacyFound.status, 44, 'legacy service must not contain a channel item');

    // Stable remove/update cannot touch Development's item.
    await stable.removeSecret('conn_shared');
    assert.equal(await stable.getSecret('conn_shared'), null);
    assert.deepEqual(await dev.getSecret('conn_shared'), devBundle);
    await stable.putSecret('conn_shared', { accessToken: 'fixture-stable-channel-token-two' });
    assert.deepEqual(await stable.getSecret('conn_shared'), { accessToken: 'fixture-stable-channel-token-two' });
    assert.deepEqual(await dev.getSecret('conn_shared'), devBundle);
    await dev.putSecret('conn_shared', { accessToken: 'fixture-dev-channel-token-two' });
    assert.deepEqual(await stable.getSecret('conn_shared'), { accessToken: 'fixture-stable-channel-token-two' });
    assert.deepEqual(await dev.getSecret('conn_shared'), { accessToken: 'fixture-dev-channel-token-two' });

    // A legacy direct vault can hold its own old-style item without colliding
    // with either channel item (proves the default/legacy service is intact).
    await legacy.putSecret('conn_shared', { accessToken: 'fixture-legacy-channel-token' });
    assert.deepEqual(await legacy.getSecret('conn_shared'), { accessToken: 'fixture-legacy-channel-token' });
    assert.equal((await stable.getSecret('conn_shared')).accessToken, 'fixture-stable-channel-token-two');
    assert.equal((await dev.getSecret('conn_shared')).accessToken, 'fixture-dev-channel-token-two');

    // describe() reports channel names only, never credential material.
    const describes = JSON.stringify([stable.describe(), dev.describe(), legacy.describe()]);
    assert.equal(describes.includes('fixture-stable-channel-token'), false);
    assert.equal(describes.includes('fixture-dev-channel-token'), false);
    assert.equal(describes.includes('fixture-legacy-channel-token'), false);

    await stable.removeSecret('conn_shared');
    await dev.removeSecret('conn_shared');
    await legacy.removeSecret('conn_shared');
    cleanup();
    assert.equal(userKeychainSearchList(), before, 'keychain search list must be unchanged');
  } finally {
    cleanup();
  }
});
