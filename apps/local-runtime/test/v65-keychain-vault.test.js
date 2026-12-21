// V6.5 §6.4 — tests for scripts/macos-keychain-vault.mjs.
//
// Unit tests inject a runner and never touch Keychain. The two integration
// tests create a disposable keychain with a random throwaway password in an OS
// temp dir, ALWAYS pass its explicit path, and never call `default-keychain` or
// `list-keychains -s`. (security create/unlock-keychain only accept the
// disposable password via -p, so that random temp-fixture password is in the
// test's argv; no vault secret ever is. The fixture is deleted afterwards.)
// The integration tests are skipped when macOS, /usr/bin/security or swiftc is
// unavailable, or when SHALL_KEYCHAIN_VAULT_TEST=0.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KEYCHAIN_BACKEND,
  KEYCHAIN_ERROR_CODES,
  KEYCHAIN_SERVICE_PREFIX,
  KeychainVaultError,
  createMacosKeychainStore,
  createMacosKeychainVault,
  keychainItemNames,
  mapKeychainStatus,
  validateKeychainNames,
} from '../../../scripts/macos-keychain-vault.mjs';
import {
  SECURE_STORE_NAMESPACE,
  SecureStoreError,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';

const SECURITY_BIN = '/usr/bin/security';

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

// ---------------------------------------------------------------------------
// Unit tests (no Keychain access)
// ---------------------------------------------------------------------------

test('names are validated and namespaced by user, provider and connection', () => {
  assert.deepEqual(
    validateKeychainNames({ userKey: 'user-a', providerId: 'github', connectionId: 'conn_abc' }),
    { ok: true, errors: [] },
  );

  const names = keychainItemNames({ userKey: 'user-a', providerId: 'github', connectionId: 'conn_abc' });
  assert.deepEqual(names, {
    service: `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`,
    account: `${SECURE_STORE_NAMESPACE}.v1.conn_abc`,
  });

  assert.notEqual(
    keychainItemNames({ userKey: 'user-b', providerId: 'github', connectionId: 'conn_abc' }).service,
    names.service,
  );
  assert.notEqual(
    keychainItemNames({ userKey: 'user-a', providerId: 'slack', connectionId: 'conn_abc' }).service,
    names.service,
  );
  assert.notEqual(
    keychainItemNames({ userKey: 'user-a', providerId: 'github', connectionId: 'conn_other' }).account,
    names.account,
  );

  // Dots inside a component are escaped so the service string is unambiguous.
  const dottedUser = keychainItemNames({ userKey: 'a.b', providerId: 'c', connectionId: 'conn_abc' }).service;
  const dottedProvider = keychainItemNames({ userKey: 'a', providerId: 'b.c', connectionId: 'conn_abc' }).service;
  assert.notEqual(dottedUser, dottedProvider);
  assert.match(dottedUser, /\.a%2Eb\.c$/);
  assert.match(dottedProvider, /\.a\.b%2Ec$/);

  assert.equal(
    keychainItemNames({
      userKey: 'user-a',
      providerId: 'github',
      connectionId: 'conn_abc',
      namespace: 'my.ns',
      servicePrefix: 'com.example.creds',
    }).account,
    'my.ns.v1.conn_abc',
  );

  const invalid = [
    { userKey: 'has space', providerId: 'github' },
    { userKey: 'user-a', providerId: '../evil' },
    { userKey: 'user-a', providerId: 'github', connectionId: 'a/b' },
    { userKey: '', providerId: 'github' },
    { userKey: 'u'.repeat(65), providerId: 'github' },
    { userKey: 'user-a', providerId: 'github', servicePrefix: 'has space' },
    { userKey: 'user-a', providerId: 'github', namespace: 'bad ns' },
    { userKey: 'line\nbreak', providerId: 'github' },
  ];
  for (const bad of invalid) {
    assert.equal(validateKeychainNames(bad).ok, false, JSON.stringify(bad));
    assert.throws(
      () => keychainItemNames({ connectionId: 'conn_abc', ...bad }),
      (error) => error instanceof KeychainVaultError && error.code === 'invalid_request',
    );
  }
});

test('store rejects invalid names, paths, keys and values before calling the runner', async () => {
  const { runner, calls } = createMemoryRunner();

  assert.throws(
    () => createMacosKeychainStore({ userKey: 'bad user', providerId: 'github', runHelper: runner }),
    (error) => error instanceof KeychainVaultError && error.code === 'invalid_request',
  );
  assert.throws(
    () => createMacosKeychainStore({ userKey: 'user-a', providerId: 'github', keychainPath: 'relative.keychain-db', runHelper: runner }),
    (error) => error.code === 'invalid_request',
  );
  assert.throws(
    () => createMacosKeychainStore({ userKey: 'user-a', providerId: 'github', runHelper: runner, timeoutMs: 0 }),
    (error) => error.code === 'invalid_request',
  );

  const store = createMacosKeychainStore({
    userKey: 'user-a',
    providerId: 'github',
    keychainPath: '/tmp/shall-disposable-test.keychain-db',
    runHelper: runner,
  });
  await assert.rejects(() => store.get('bad key'), (error) => error.code === 'invalid_request');
  await assert.rejects(() => store.set('bad/key', 'x'), (error) => error.code === 'invalid_request');
  await assert.rejects(() => store.delete(''), (error) => error.code === 'invalid_request');
  await assert.rejects(
    () => store.set(`${SECURE_STORE_NAMESPACE}.v1.conn_abc`, { not: 'a string or bytes' }),
    (error) => error.code === 'invalid_request',
  );
  assert.equal(calls.length, 0, 'no helper call may happen for invalid input');

  assert.throws(
    () => createMacosKeychainVault({ userKey: 'bad user', providerId: 'github' }),
    (error) => error.code === 'invalid_request',
  );
});

test('store round-trips through the injectable runner and keeps secrets out of argv-like fields', async () => {
  const { runner, calls } = createMemoryRunner();
  const keychainPath = '/tmp/shall-disposable-test.keychain-db';
  const store = createMacosKeychainStore({ userKey: 'user-a', providerId: 'github', keychainPath, runHelper: runner });
  const key = `${SECURE_STORE_NAMESPACE}.v1.conn_abc`;
  const secret = 'fixture-credential-value-✓ with space';

  await store.set(key, secret);
  assert.equal(await store.get(key), secret);
  assert.equal(await store.get(`${SECURE_STORE_NAMESPACE}.v1.conn_missing`), null);

  await store.set(key, new Uint8Array(Buffer.from('bytes-value', 'utf8')));
  assert.equal(await store.get(key), 'bytes-value');
  await store.set(key, new TextEncoder().encode('arraybuffer-value').buffer);
  assert.equal(await store.get(key), 'arraybuffer-value');

  assert.ok(calls.some((call) => call.operation === 'set' && call.stdin && call.stdin.toString('utf8') === secret));
  assert.equal(calls[0].operation, 'set');
  assert.equal(calls[0].service, `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`);
  assert.equal(calls[0].account, key);
  assert.equal(calls[0].keychainPath, keychainPath);

  // Every non-stdin field (the values that become helper argv/env) is secret-free.
  const argvish = JSON.stringify(calls.map((call) => ({
    operation: call.operation,
    service: call.service,
    account: call.account,
    keychainPath: call.keychainPath,
  })));
  assert.ok(!argvish.includes(secret), 'secret must not appear in operation/service/account/keychainPath');
  assert.ok(!argvish.includes('fixture-credential-value'), 'secret must not appear in argv-like fields');

  assert.equal(await store.delete(key), undefined);
  assert.equal(await store.get(key), null);
  await store.delete(key); // idempotent
  assert.equal(calls.at(-1).operation, 'delete');

  assert.equal(store.backend, KEYCHAIN_BACKEND);
  assert.equal(store.persistent, true);
  assert.equal(store.service, `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`);
  const description = store.describe();
  assert.equal(description.backend, KEYCHAIN_BACKEND);
  assert.equal(description.persistent, true);
  assert.equal(description.keychain, 'explicit');
  assert.equal(description.keychainPath, keychainPath);
  assert.equal(description.helper, 'injected');
  assert.deepEqual(description.methods, ['get', 'set', 'delete']);
});

test('Security status mapping: not-found is null/idempotent, denied is keychain_denied, failures are redacted', async () => {
  assert.equal(mapKeychainStatus(0), 'ok');
  assert.equal(mapKeychainStatus(-25300), 'not_found');
  assert.equal(mapKeychainStatus(-25293), 'denied');
  assert.equal(mapKeychainStatus(-25308), 'denied');
  assert.equal(mapKeychainStatus(-128), 'denied');
  assert.equal(mapKeychainStatus(-25291), 'unavailable');
  assert.equal(mapKeychainStatus(-25294), 'unavailable');
  assert.equal(mapKeychainStatus(-25295), 'unavailable');
  assert.equal(mapKeychainStatus(-4), 'unavailable');
  assert.equal(mapKeychainStatus(-50), 'invalid_request');
  assert.equal(mapKeychainStatus(-1), 'failed');

  const key = `${SECURE_STORE_NAMESPACE}.v1.conn_abc`;
  let response = jsonStdout({ ok: false, status: -25308 });
  let store = createMacosKeychainStore({ userKey: 'user-a', providerId: 'github', runHelper: async () => response });

  await assert.rejects(
    () => store.get(key),
    (error) => error instanceof KeychainVaultError && error.code === 'keychain_denied' && error.status === -25308,
  );
  await assert.rejects(() => store.set(key, 'value'), (error) => error.code === 'keychain_denied');
  await assert.rejects(() => store.delete(key), (error) => error.code === 'keychain_denied');

  response = jsonStdout({ ok: false, status: -25300 });
  assert.equal(await store.get(key), null);
  await store.delete(key); // deleting a missing item is idempotent
  await assert.rejects(() => store.set(key, 'value'), (error) => error.code === 'keychain_not_found');

  response = jsonStdout({ ok: false, status: -25294 });
  await assert.rejects(() => store.get(key), (error) => error.code === 'keychain_unavailable');

  response = jsonStdout({ ok: false, status: -1 });
  await assert.rejects(() => store.get(key), (error) => error.code === 'keychain_failed');

  response = { status: 2, stdout: 'not json fixture-credential-secret', stderr: 'fixture-credential-secret' };
  await assert.rejects(
    () => store.set(key, 'new-fixture-secret'),
    (error) => {
      assert.equal(error.code, 'keychain_failed');
      assert.ok(!error.message.includes('fixture-credential-secret'));
      assert.ok(!JSON.stringify(error).includes('fixture-credential-secret'));
      return true;
    },
  );

  response = { status: null, stdout: '', stderr: '', timedOut: true };
  await assert.rejects(() => store.get(key), (error) => error.code === 'keychain_timeout');

  const nonMac = createMacosKeychainStore({ userKey: 'user-a', providerId: 'github', platform: 'linux' });
  await assert.rejects(
    () => nonMac.get(key),
    (error) => error.code === 'keychain_unavailable' && error.message.includes('only available on macOS'),
  );
});

test('connection-lifecycle vault contract works over an injected runner', async () => {
  const { runner, calls } = createMemoryRunner();
  const vault = createMacosKeychainVault({
    userKey: 'user-a',
    providerId: 'github',
    keychainPath: '/tmp/shall-disposable-test.keychain-db',
    runHelper: runner,
  });

  assert.equal(vault.backend, KEYCHAIN_BACKEND);
  assert.equal(vault.namespace, SECURE_STORE_NAMESPACE);
  const description = vault.describe();
  assert.equal(description.backend, KEYCHAIN_BACKEND);
  assert.equal(description.persistent, true);
  assert.equal(description.service, `${KEYCHAIN_SERVICE_PREFIX}.user-a.github`);
  assert.equal(description.keychain, 'explicit');
  assert.deepEqual(description.methods, ['putSecret', 'getSecret', 'removeSecret', 'hasSecret']);

  const bundle = { accessToken: 'fixture-access-token', refreshToken: 'fixture-refresh-token', meta: { n: 1, text: '✓' } };
  assert.deepEqual(await vault.putSecret('conn_abc', bundle), {
    stored: true,
    key: `${SECURE_STORE_NAMESPACE}.v1.conn_abc`,
  });
  assert.deepEqual(await vault.getSecret('conn_abc'), bundle);
  assert.equal(await vault.hasSecret('conn_abc'), true);

  const updated = { ...bundle, accessToken: 'fixture-access-token-2' };
  await vault.putSecret('conn_abc', updated);
  assert.deepEqual(await vault.getSecret('conn_abc'), updated);

  assert.equal(await vault.removeSecret('conn_abc'), true);
  assert.equal(await vault.getSecret('conn_abc'), null);
  assert.equal(await vault.hasSecret('conn_abc'), false);
  assert.equal(await vault.removeSecret('conn_abc'), true);

  // Envelope validation/size limits from the secure-store contract still apply.
  await assert.rejects(() => vault.putSecret('conn_abc', {}), (error) => error.code === 'invalid_request');
  await assert.rejects(
    () => vault.putSecret('conn_abc', { big: 'x'.repeat(40_000) }),
    (error) => error.code === 'secret_too_large',
  );
  await assert.rejects(() => vault.putSecret('bad id', { a: 1 }), (error) => error.code === 'invalid_request');

  // Store failures are wrapped by the contract and its message never echoes backend text.
  const deniedVault = createMacosKeychainVault({
    userKey: 'user-a',
    providerId: 'github',
    runHelper: async () => jsonStdout({ ok: false, status: -25308 }),
  });
  await assert.rejects(
    () => deniedVault.getSecret('conn_abc'),
    (error) => error instanceof SecureStoreError && error.code === 'store_failed',
  );
  assert.ok(calls.length > 0);
  assert.ok(!JSON.stringify(vault.describe()).includes('fixture-access-token'));
});

// ---------------------------------------------------------------------------
// Real Keychain integration (disposable temp keychain only)
// ---------------------------------------------------------------------------

function integrationSkipReason() {
  if (process.env.SHALL_KEYCHAIN_VAULT_TEST === '0') return 'disabled by SHALL_KEYCHAIN_VAULT_TEST=0';
  if (process.platform !== 'darwin') return 'macOS-only: Security framework and /usr/bin/security are unavailable';
  if (!existsSync(SECURITY_BIN)) return '/usr/bin/security is unavailable';
  const explicitCompiler = process.env.SHALL_KEYCHAIN_SWIFTC;
  if (explicitCompiler) {
    const probe = spawnSync(explicitCompiler, ['--version'], { encoding: 'utf8', timeout: 20_000 });
    return probe.status === 0 ? false : 'swiftc (SHALL_KEYCHAIN_SWIFTC) is not runnable';
  }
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-keychain-test-'));
  const keychainPath = join(dir, 'disposable.keychain-db');
  const password = randomBytes(24).toString('base64url');
  const security = (args) => spawnSync(SECURITY_BIN, args, { encoding: 'utf8', timeout: 30_000 });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      // -p is required by the CLI; this random value only protects the temp file.
      const deleted = security(['delete-keychain', keychainPath]);
      if (deleted.status !== 0) throw new Error(`security delete-keychain failed: ${deleted.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  t.after(cleanup);
  const created = security(['create-keychain', '-p', password, keychainPath]);
  assert.equal(created.status, 0, `security create-keychain failed: ${created.stderr}`);
  const unlocked = security(['unlock-keychain', '-p', password, keychainPath]);
  assert.equal(unlocked.status, 0, `security unlock-keychain failed: ${unlocked.stderr}`);
  return { dir, keychainPath, security, cleanup };
}

test('macOS integration: disposable keychain supports the full vault contract and isolates users/providers', { skip: INTEGRATION_SKIP }, async (t) => {
  const before = userKeychainSearchList();
  const { keychainPath, security, cleanup } = createDisposableKeychain(t);
  try {
    const userA = createMacosKeychainVault({ userKey: 'user-a', providerId: 'github', keychainPath });
    const userB = createMacosKeychainVault({ userKey: 'user-b', providerId: 'github', keychainPath });
    const providerB = createMacosKeychainVault({ userKey: 'user-a', providerId: 'slack', keychainPath });

    assert.equal(userA.describe().backend, KEYCHAIN_BACKEND);
    assert.equal(userA.describe().persistent, true);
    assert.equal(userA.describe().keychain, 'explicit');
    assert.equal(userA.describe().keychainPath, keychainPath);

    const names = keychainItemNames({ userKey: 'user-a', providerId: 'github', connectionId: 'conn_alpha' });
    const bundle = {
      accessToken: 'fixture-vault-token-one',
      refreshToken: 'fixture-vault-refresh-one',
      meta: { region: 'test', note: '✓' },
    };

    const stored = await userA.putSecret('conn_alpha', bundle);
    assert.equal(stored.key, names.account);
    assert.deepEqual(await userA.getSecret('conn_alpha'), bundle);
    assert.equal(await userA.hasSecret('conn_alpha'), true);

    // The item really carries the namespaced service/account attributes in this keychain.
    const found = security(['find-generic-password', '-s', names.service, '-a', names.account, keychainPath]);
    assert.equal(found.status, 0);
    assert.ok(found.stdout.includes(names.service));
    assert.ok(found.stdout.includes(names.account));

    // Same connectionId for another user/provider is a different item.
    assert.equal(await userB.getSecret('conn_alpha'), null);
    assert.equal(await providerB.getSecret('conn_alpha'), null);
    await userB.putSecret('conn_alpha', { accessToken: 'fixture-user-b-token' });
    assert.deepEqual(await userB.getSecret('conn_alpha'), { accessToken: 'fixture-user-b-token' });
    assert.deepEqual(await userA.getSecret('conn_alpha'), bundle);

    // Update in place.
    const updated = { accessToken: 'fixture-vault-token-two' };
    await userA.putSecret('conn_alpha', updated);
    assert.deepEqual(await userA.getSecret('conn_alpha'), updated);

    // Delete is idempotent and does not touch another user's item.
    assert.equal(await userA.removeSecret('conn_alpha'), true);
    assert.equal(await userA.getSecret('conn_alpha'), null);
    assert.equal(await userA.hasSecret('conn_alpha'), false);
    assert.equal(await userA.removeSecret('conn_alpha'), true);
    assert.deepEqual(await userB.getSecret('conn_alpha'), { accessToken: 'fixture-user-b-token' });

    const gone = security(['find-generic-password', '-s', names.service, '-a', names.account, keychainPath]);
    assert.equal(gone.status, 44, 'item should be gone from the disposable keychain');

    await userB.removeSecret('conn_alpha');
    cleanup();
    assert.equal(userKeychainSearchList(), before, 'keychain search list must be unchanged');
  } finally {
    cleanup();
  }
});

test('macOS integration: store backend round-trip, not-found mapping and fail-closed explicit paths', { skip: INTEGRATION_SKIP }, async (t) => {
  const before = userKeychainSearchList();
  const { dir, keychainPath, security, cleanup } = createDisposableKeychain(t);
  try {
    const store = createMacosKeychainStore({ userKey: 'user-store', providerId: 'github', keychainPath });
    const key = `${SECURE_STORE_NAMESPACE}.v1.conn_store1`;

    assert.equal(await store.get(key), null);
    await store.delete(key); // missing item is idempotent
    await store.set(key, 'fixture-store-value-✓');
    assert.equal(await store.get(key), 'fixture-store-value-✓');
    await store.set(key, 'fixture-store-value-2');
    assert.equal(await store.get(key), 'fixture-store-value-2');
    await store.delete(key);
    assert.equal(await store.get(key), null);
    await store.delete(key);

    // A path that exists but is not a keychain must fail closed: SecKeychainOpen
    // alone reports success for this, so the helper also calls SecKeychainGetStatus.
    // (Without that guard the write would silently land in the login keychain.)
    const notAKeychain = join(dir, 'not-a-keychain.txt');
    writeFileSync(notAKeychain, 'this is not a keychain\n');
    const badStore = createMacosKeychainStore({ userKey: 'user-store', providerId: 'github', keychainPath: notAKeychain });
    await assert.rejects(
      () => badStore.set(key, 'fixture-must-not-land'),
      (error) => error instanceof KeychainVaultError && error.code === 'keychain_unavailable' && error.status === -25295,
    );
    const badLookup = security(['find-generic-password', '-s', badStore.service, '-a', key, keychainPath]);
    assert.equal(badLookup.status, 44, 'the rejected write must not exist in the disposable keychain');

    // A missing path fails before spawning.
    const absentStore = createMacosKeychainStore({
      userKey: 'user-store',
      providerId: 'github',
      keychainPath: join(dir, 'absent.keychain-db'),
    });
    await assert.rejects(
      () => absentStore.get(key),
      (error) => error.code === 'keychain_unavailable' && error.message.includes('does not exist'),
    );

    cleanup();
    assert.equal(userKeychainSearchList(), before, 'keychain search list must be unchanged');
  } finally {
    cleanup();
  }
});
