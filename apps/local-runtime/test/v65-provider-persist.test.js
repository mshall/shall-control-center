// V6.5 §6 — provider connection persistence / safe hydration.
//
// Covers: lifecycle export/hydrate round-trip, tamper + flow-revalidation
// fail-safe behaviour, the 0600 atomic metadata file, a real runtime restart
// with a temp data dir (records, defaults, audit and stable vault ids),
// hash-only pending attempts and their cleanup, missing-vault/orphaned
// credential reconciliation, corrupt-store fail-safe reads, and the auth-gated
// lock/logout/idle-expiry re-check of the originating session at binding-cookie
// admission. No vendor network; tokens are synthetic `fixture-*` markers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  createConnectionLifecycle, defineProviderFlow, CONNECTION_STATUS,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore, credentialStoreKey,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import {
  createConnectionMetadataStore, sanitizeConnectionStoreDocument, CONNECTION_STORE_FILENAME,
} from '../../../packages/shall-plugins/src/connection-store.js';

const PROVIDER = 'fixture-persist';
const METADATA_FILE = CONNECTION_STORE_FILENAME;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeFlow(overrides = {}) {
  return defineProviderFlow({
    providerId: PROVIDER,
    displayName: 'Fixture Persist Provider',
    authorizationEndpoint: `https://${PROVIDER}.fixture.invalid/oauth/authorize`,
    tokenEndpoint: `https://${PROVIDER}.fixture.invalid/oauth/token`,
    clientId: 'fixture-public-client-id',
    redirectUri: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback`,
    scopes: { requested: ['read:account', 'write:projects'] },
    capabilities: [
      { id: 'account.read', title: 'Read the account', requiresScopes: ['read:account'] },
      { id: 'projects.write', title: 'Write projects', requiresScopes: ['write:projects'] },
    ],
    ...overrides,
  });
}

function makeVerify({ counter = { calls: 0 }, grantedScopes = ['read:account', 'write:projects'] } = {}) {
  return async (input) => {
    counter.calls += 1;
    const second = input.code === 'fixture-code-2';
    const subject = second ? 'fixture-account-2' : 'fixture-account-1';
    return {
      identity: { subject, displayName: second ? 'Fixture Account Two' : 'Fixture Account One', username: subject },
      grantedScopes: [...grantedScopes],
      credentials: {
        accessToken: `fixture-access-token-${second ? 2 : 1}`,
        refreshToken: `fixture-refresh-token-${second ? 2 : 1}`,
      },
      expiresIn: 3600,
    };
  };
}

async function call(app, method, path, { body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(path.startsWith('http') ? path : `http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML / plain text */ }
  return { res, status: res.status, text, json };
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

async function begin(app, { provider = PROVIDER, body = {}, headers = {} } = {}) {
  const result = await call(app, 'POST', `/api/v1/plugins/connections/${provider}/begin`, {
    body: { returnTarget: { windowId: 'fixture-window', route: '/v3' }, ...body },
    headers,
  });
  if (result.status !== 200) return { ...result, state: null, binding: null };
  const url = new URL(result.json.authorizationUrl);
  return {
    ...result,
    state: url.searchParams.get('state'),
    nonce: url.searchParams.get('nonce'),
    url,
    binding: setCookieInfo(result.res, 'shall_plugin_connection_binding'),
  };
}

function callbackPath(state, { provider = PROVIDER, code = 'fixture-code-1' } = {}) {
  return `/api/v1/plugins/connections/${provider}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state ?? '')}`;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function metadataPathFor(root) {
  return join(root, METADATA_FILE);
}

function readMetadata(root) {
  return JSON.parse(readFileSync(metadataPathFor(root), 'utf8'));
}

function allFileBytes(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    let st;
    try { st = statSync(path); } catch { continue; }
    if (!st.isFile()) continue;
    out.push(readFileSync(path).toString('latin1'));
  }
  return out.join('\n');
}

function connectRuntimeOptions(root, vaultStore, verify, extra = {}) {
  return {
    dataDir: root,
    dbPath: join(root, 'runtime.sqlite'),
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [makeFlow()],
    pluginConnectionVerify: verify,
    pluginConnectionVaultFactory: () => createCredentialVault({ store: vaultStore }),
    ...extra,
  };
}

function tempRoot(t, prefix = 'shall-v65-persist-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// Lifecycle-level export / hydrate
// ---------------------------------------------------------------------------

test('V6.5 provider persist: lifecycle export/hydrate round-trips records, defaults, audit and attempts without secrets', async () => {
  const store = createMemoryCredentialStore();
  const vault = createCredentialVault({ store });
  const flow = makeFlow();
  const lifecycle = createConnectionLifecycle({
    flows: [flow], vault, verifyAuthorization: makeVerify(),
  });
  const userKey = 'fixture-user';
  const workspaceId = 'fixture-workspace';
  const started = await lifecycle.beginAuthorization({
    providerId: PROVIDER, userKey, workspaceId, returnTarget: { windowId: 'fixture-window', route: '/v3' },
  });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  const nonce = new URL(started.authorizationUrl).searchParams.get('nonce');
  const completed = await lifecycle.completeAuthorization({
    callback: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback?code=fixture-code-1&state=${encodeURIComponent(state)}`,
    windowId: 'fixture-window', activeUserKey: userKey, providerId: PROVIDER,
  });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  const connectionId = completed.connection.id;

  // A still-pending attempt: only its hash may be exported.
  const pending = await lifecycle.beginAuthorization({
    providerId: PROVIDER, userKey, workspaceId, returnTarget: { windowId: 'fixture-window-2', route: '/plugins?tab=connected' },
  });
  assert.equal(pending.ok, true);
  const pendingState = new URL(pending.authorizationUrl).searchParams.get('state');

  const exported = lifecycle.exportState();
  const text = JSON.stringify(exported);
  for (const secretValue of [
    'fixture-access-token-1', 'fixture-refresh-token-1', 'fixture-code-1', state, nonce, pendingState,
  ]) {
    assert.equal(text.includes(secretValue), false, `exportState must not contain a secret/state value (${secretValue.slice(0, 10)}…)`);
  }
  assert.equal(text.includes('codeVerifier'), false, 'no PKCE verifier field in the exported attempt index');
  assert.equal(text.includes('refreshToken'), false, 'no refresh-token field in the export');
  assert.equal(exported.version, 1);
  assert.equal(exported.connections.length, 1);
  assert.equal(exported.connections[0].id, connectionId);
  assert.equal(exported.connections[0].isDefault, undefined, 'isDefault is computed at read time, never persisted');
  assert.deepEqual(exported.defaults, [{ userKey, workspaceId, providerId: PROVIDER, connectionId }]);
  assert.ok(exported.audit.some((entry) => entry.type === 'connection_connected'));
  assert.equal(exported.attempts.length, 2, 'completed + pending attempts are indexed within retention');
  const pendingIndex = exported.attempts.find((entry) => entry.status === 'pending');
  assert.ok(pendingIndex);
  assert.equal(pendingIndex.stateHash, sha256Hex(pendingState));
  assert.deepEqual(
    Object.keys(pendingIndex).sort(),
    ['attemptId', 'completion', 'consumedAt', 'createdAt', 'expiresAt', 'providerId', 'requestedScopes',
      'returnTarget', 'stateHash', 'status', 'userKey', 'workspaceId'].sort(),
    'attempt export is an explicit allow-listed field set',
  );
  assert.equal(Object.prototype.hasOwnProperty.call(pendingIndex, 'state'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(pendingIndex, 'nonce'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(pendingIndex, 'codeVerifier'), false);

  // Hydrate into a brand-new lifecycle over the same vault/flow.
  const restoredLifecycle = createConnectionLifecycle({
    flows: [flow], vault: createCredentialVault({ store }), verifyAuthorization: makeVerify(),
  });
  const result = restoredLifecycle.hydrateState(exported);
  assert.equal(result.ok, true);
  assert.deepEqual(result.restored, { connections: 1, defaults: 1, audit: exported.audit.length, attempts: 2 });
  assert.equal(result.skipped.connections, 0);
  const list = restoredLifecycle.listConnections({ userKey, workspaceId, includeDisconnected: true });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, connectionId);
  assert.equal(list[0].isDefault, true);
  assert.deepEqual(list[0].grantedScopes, ['read:account', 'write:projects']);
  assert.equal(restoredLifecycle.getDefaultConnection({ userKey, workspaceId, providerId: PROVIDER })?.id, connectionId);
  assert.deepEqual(restoredLifecycle.getAuditLog({ userKey, workspaceId, limit: 5000 }), lifecycle.getAuditLog({ userKey, workspaceId, limit: 5000 }));

  // The stable connection id addresses the same vault credential after hydrate.
  const access = await restoredLifecycle.getAccessCredential({ connectionId, userKey, workspaceId });
  assert.equal(access.ok, true, JSON.stringify(access));
  assert.equal(access.credential.accessToken, 'fixture-access-token-1');

  // A consumed state stays rejected (single-use replay detection survives).
  const replay = await restoredLifecycle.completeAuthorization({
    callback: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback?code=fixture-code-1&state=${encodeURIComponent(state)}`,
    windowId: 'fixture-window', activeUserKey: userKey, providerId: PROVIDER,
  });
  assert.equal(replay.error.code, 'attempt_replayed');
  // A still-pending attempt cannot complete after a restart: its state /
  // nonce / PKCE verifier were never persisted. It is consumed as interrupted.
  const interrupted = await restoredLifecycle.completeAuthorization({
    callback: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback?code=fixture-code-1&state=${encodeURIComponent(pendingState)}`,
    windowId: 'fixture-window-2', activeUserKey: userKey, providerId: PROVIDER,
  });
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.error.code, 'attempt_expired');
  assert.match(interrupted.error.message, /interrupted/i);
});

test('V6.5 provider persist: hydrate revalidates against current flows, drops tampered fields and never throws', async () => {
  const store = createMemoryCredentialStore();
  const partialLifecycle = createConnectionLifecycle({
    flows: [makeFlow()],
    vault: createCredentialVault({ store }),
    verifyAuthorization: makeVerify({ grantedScopes: ['read:account'] }),
  });
  const started = await partialLifecycle.beginAuthorization({
    providerId: PROVIDER, userKey: 'fixture-user', workspaceId: 'fixture-workspace',
    returnTarget: { windowId: 'fixture-window', route: '/v3' },
  });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  const completed = await partialLifecycle.completeAuthorization({
    callback: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback?code=fixture-code-1&state=${encodeURIComponent(state)}`,
    windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: PROVIDER,
  });
  assert.equal(completed.ok, true);
  assert.equal(completed.status, 'Connected · Limited');
  const snapshot = partialLifecycle.exportState();

  // Tamper: inject a token, change scopes to claim a capability the current
  // flow no longer grants, add a record for an unregistered provider.
  const tampered = structuredClone(snapshot);
  tampered.connections[0].accessToken = 'fixture-injected-token';
  tampered.connections[0].refreshToken = 'fixture-injected-refresh';
  tampered.connections[0].capabilities = [{ id: 'fake.capability', title: 'Fake', requiresScopes: [] }];
  tampered.connections[0].usefulCapabilityCount = 99;
  tampered.connections.push({
    ...structuredClone(snapshot.connections[0]),
    id: 'conn_tampered_unknown_provider',
    providerId: 'not-registered',
  });
  tampered.connections.push({ id: 'conn_broken', providerId: PROVIDER, status: 'Connected' });
  tampered.audit.push({ seq: 9999, at: '2026-01-01T00:00:00.000Z', type: 'connection_connected', accessToken: 'fixture-audit-token', note: 'x' });

  // Current flow whose only capability needs write:projects. The restored
  // record only granted read:account → it must NOT come back as Connected.
  const changedFlow = makeFlow({
    capabilities: [{ id: 'projects.write', title: 'Write projects', requiresScopes: ['write:projects'] }],
  });
  const restored = createConnectionLifecycle({
    flows: [changedFlow],
    vault: createCredentialVault({ store: createMemoryCredentialStore() }),
    verifyAuthorization: makeVerify(),
  });
  const result = restored.hydrateState(tampered);
  assert.equal(result.ok, true);
  const list = restored.listConnections({ userKey: 'fixture-user', workspaceId: 'fixture-workspace', includeDisconnected: true });
  assert.equal(list.length, 1, 'unknown-provider and malformed records are dropped');
  const record = list[0];
  assert.equal(record.accessToken, undefined);
  assert.equal(record.refreshToken, undefined);
  assert.equal(record.status, CONNECTION_STATUS.RECONNECT_REQUIRED);
  assert.equal(record.needsReconnect, true);
  assert.deepEqual(record.capabilities, [], 'capabilities are recomputed from the current flow, never trusted from disk');
  assert.equal(record.usefulCapabilityCount, 0);
  assert.equal(record.isDefault, true, 'a reconnect-required record stays the remembered default (getDefaultConnection semantics)');

  const audit = restored.getAuditLog({ limit: 5000 });
  const injectedAudit = audit.find((entry) => entry.seq === 9999);
  assert.ok(injectedAudit, 'a structurally valid audit entry is restored');
  assert.equal(injectedAudit.accessToken, undefined, 'audit entries are allow-listed');
  assert.equal(injectedAudit.note, undefined);

  // Never throws for garbage: null, arrays, wrong versions and half-typed data.
  const fresh = createConnectionLifecycle({
    flows: [makeFlow()],
    vault: createCredentialVault({ store: createMemoryCredentialStore() }),
    verifyAuthorization: makeVerify(),
  });
  for (const garbage of [null, undefined, 'nope', 42, [], {}, { version: 99, connections: [] }]) {
    let outcome;
    assert.doesNotThrow(() => { outcome = fresh.hydrateState(garbage); });
    assert.equal(typeof outcome.ok, 'boolean');
  }
  assert.equal(fresh.hydrateState({ version: 99 }).error.code, 'unsupported_state_version');
  assert.equal(fresh.listConnections({ userKey: 'fixture-user', workspaceId: 'fixture-workspace' }).length, 0);

  const partial = fresh.hydrateState({
    version: 1,
    connections: [
      { id: 'conn_bad_scope', providerId: PROVIDER, scope: { userKey: '', workspaceId: 'w' } },
      { id: 'conn_bad_status', providerId: PROVIDER, scope: { userKey: 'u', workspaceId: 'w' }, status: 'Connected' },
    ],
    defaults: [{ userKey: 'u', workspaceId: 'w', providerId: PROVIDER, connectionId: 'conn_missing' }],
    attempts: [{ attemptId: 'att_bad', stateHash: 'not-a-hash' }],
    audit: [{ seq: -1 }],
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.restored.connections, 0);
  assert.equal(partial.skipped.connections, 2);
  assert.equal(partial.skipped.defaults, 1);
  assert.equal(partial.skipped.attempts, 1);
  assert.equal(partial.skipped.audit, 1);
  assert.ok(partial.issues.length > 0);
});

test('V6.5 provider persist: a hydrated credential whose vault item is missing is marked Reconnect required', async () => {
  const store = createMemoryCredentialStore();
  const lifecycle = createConnectionLifecycle({
    flows: [makeFlow()], vault: createCredentialVault({ store }), verifyAuthorization: makeVerify(),
  });
  const started = await lifecycle.beginAuthorization({
    providerId: PROVIDER, userKey: 'fixture-user', workspaceId: 'fixture-workspace',
    returnTarget: { windowId: 'fixture-window' },
  });
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  const completed = await lifecycle.completeAuthorization({
    callback: `http://localhost/api/v1/plugins/connections/${PROVIDER}/callback?code=fixture-code-1&state=${encodeURIComponent(state)}`,
    windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: PROVIDER,
  });
  assert.equal(completed.ok, true);
  const snapshot = lifecycle.exportState();

  // New empty vault: same metadata, credential bundle gone (orphan/missing).
  const restored = createConnectionLifecycle({
    flows: [makeFlow()],
    vault: createCredentialVault({ store: createMemoryCredentialStore() }),
    verifyAuthorization: makeVerify(),
  });
  assert.equal(restored.hydrateState(snapshot).ok, true);
  const before = restored.getConnection({ connectionId: completed.connection.id, userKey: 'fixture-user', workspaceId: 'fixture-workspace' });
  assert.equal(before.status, CONNECTION_STATUS.CONNECTED, 'metadata alone does not probe the vault');

  const summary = await restored.reconcileWithVault();
  assert.deepEqual(summary, { checked: 1, present: 0, missing: 1, errors: 0 });
  const after = restored.getConnection({ connectionId: completed.connection.id, userKey: 'fixture-user', workspaceId: 'fixture-workspace' });
  assert.equal(after.status, CONNECTION_STATUS.RECONNECT_REQUIRED);
  assert.equal(after.credentialPresent, false);
  assert.equal(after.needsReconnect, true);
  assert.equal(after.errorCode, 'credential_missing');
  assert.ok(restored.getAuditLog({ limit: 5000 }).some((entry) => entry.type === 'credential_missing'));

  const access = await restored.getAccessCredential({
    connectionId: completed.connection.id, userKey: 'fixture-user', workspaceId: 'fixture-workspace',
  });
  assert.equal(access.ok, false);
  assert.equal(access.error.code, 'reconnect_required');
});

// ---------------------------------------------------------------------------
// connection-store file module
// ---------------------------------------------------------------------------

test('V6.5 provider persist: metadata store writes 0600 atomically, reads fail-safe and allow-lists fields', async (t) => {
  const dir = tempRoot(t, 'shall-v65-store-');
  const file = join(dir, METADATA_FILE);
  const store = createConnectionMetadataStore({ filePath: file });

  const missing = store.load();
  assert.equal(missing.ok, true);
  assert.equal(missing.exists, false);
  assert.deepEqual(missing.state.scopes, []);
  assert.deepEqual(missing.state.attempts, []);

  const doc = {
    format: 'shall.plugin-connections.metadata',
    version: 1,
    updatedAt: '2026-12-22T00:00:00.000Z',
    scopes: [{
      userKey: 'u', workspaceId: 'w', providerId: PROVIDER,
      state: { version: 1, connections: [], defaults: [], audit: [], attempts: [], accessToken: 'fixture-doc-token' },
    }],
    attempts: [{
      attemptId: 'att_0123abcd-4567-89ab-cdef-0123456789ab',
      stateHash: 'a'.repeat(64),
      providerId: PROVIDER, userKey: 'u', workspaceId: 'w', windowId: 'win', route: '/v3',
      createdAt: '2026-12-22T00:00:00.000Z', expiresAt: '2026-12-22T00:10:00.000Z',
      bindingHash: 'b'.repeat(64), sessionId: null, accountId: null,
      state: 'fixture-raw-state', nonce: 'fixture-raw-nonce', codeVerifier: 'fixture-raw-verifier',
    }],
  };
  store.save(doc);
  assert.deepEqual(readdirSync(dir), [METADATA_FILE], 'atomic write leaves no temp files behind');
  assert.equal(statSync(file).mode & 0o777, 0o600, 'metadata file is restricted to the current user');

  const loaded = store.load();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.exists, true);
  assert.equal(loaded.state.attempts.length, 1);
  const persistedAttempt = loaded.state.attempts[0];
  assert.equal(persistedAttempt.state, undefined, 'raw state never survives the allow-list');
  assert.equal(persistedAttempt.nonce, undefined);
  assert.equal(persistedAttempt.codeVerifier, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.state.attempts[0], 'accessToken'), false);
  // Unknown top-level scope-state fields are stripped by the store envelope;
  // record/audit fields are allow-listed again by lifecycle hydrateState.
  assert.equal(JSON.stringify(loaded.state).includes('fixture-doc-token'), false, 'unknown scope-state fields never leave the store');

  // Corrupt / malformed / wrong version / symlink / oversized all fail safe.
  writeFileSync(file, '{not json', { mode: 0o600 });
  const corrupt = store.load();
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.code, 'store_corrupt');
  assert.deepEqual(corrupt.state.scopes, []);

  writeFileSync(file, JSON.stringify({ format: 'shall.plugin-connections.metadata', version: 2, scopes: [], attempts: [] }));
  assert.equal(store.load().code, 'store_invalid_format');

  writeFileSync(file, JSON.stringify([1, 2, 3]));
  assert.equal(store.load().code, 'store_invalid_format');

  const target = join(dir, 'target.json');
  writeFileSync(target, JSON.stringify({ version: 1, scopes: [], attempts: [] }));
  rmSync(file);
  symlinkSync(target, file);
  assert.equal(store.load().code, 'store_not_regular_file');
  rmSync(file);

  writeFileSync(file, 'x'.repeat(2048), { mode: 0o600 });
  const tiny = createConnectionMetadataStore({ filePath: file, maxBytes: 1024 });
  assert.equal(tiny.load().code, 'store_invalid_size');

  const sanitized = sanitizeConnectionStoreDocument({ version: 1, scopes: 'nope', attempts: [null, doc.attempts[0]] });
  assert.equal(sanitized.ok, true);
  assert.ok(sanitized.warnings.includes('scopes_not_array'));
  assert.equal(sanitized.state.attempts.length, 1);
  assert.equal(sanitizeConnectionStoreDocument(null).ok, false);
});

// ---------------------------------------------------------------------------
// Runtime restart
// ---------------------------------------------------------------------------

test('V6.5 provider persist: runtime restart hydrates connections, defaults and audit over the stable vault ids with no secret on disk', async (t) => {
  const root = tempRoot(t);
  const vaultStore = createMemoryCredentialStore();
  const counter = { calls: 0 };
  const verify = makeVerify({ counter });
  const factoryScopes = [];
  const options = connectRuntimeOptions(root, vaultStore, verify, {
    pluginConnectionVaultFactory: ({ userKey, workspaceId, providerId }) => {
      factoryScopes.push({ userKey, workspaceId, providerId });
      return createCredentialVault({ store: vaultStore });
    },
  });

  const runtime1 = createApp(options);
  const ownerId = runtime1.bootstrap.owner.id;
  const workspaceId = runtime1.bootstrap.workspaceId;
  let runtime2 = null;
  try {
    const status0 = await call(runtime1.app, 'GET', '/api/v1/plugins/connections/status');
    assert.equal(status0.status, 200, status0.text);
    assert.equal(status0.json.persistence.metadata, 'json-file');
    assert.equal(status0.json.persistence.pendingAttempts, 'json-file-hash-index');
    assert.equal(status0.json.persistence.credentials, 'injected-vault');
    assert.equal(status0.json.persistence.store.degraded, false);
    assert.equal(existsSync(metadataPathFor(root)), false, 'no file is written before a connection changes state');

    const first = await begin(runtime1.app);
    assert.equal(first.status, 200, first.text);
    const firstUrl = first.url;
    const firstDone = await call(runtime1.app, 'GET', callbackPath(first.state, { code: 'fixture-code-1' }));
    assert.equal(firstDone.status, 200, firstDone.text);
    assert.equal(firstDone.json.ok, true);
    const id1 = firstDone.json.connection.id;
    assert.equal(firstDone.json.connection.isDefault, true);

    const second = await begin(runtime1.app, {
      body: { returnTarget: { windowId: 'fixture-window-2', route: '/v3' } }, code: undefined,
    });
    assert.equal(second.status, 200, second.text);
    const secondDone = await call(runtime1.app, 'GET', callbackPath(second.state, { code: 'fixture-code-2' }));
    assert.equal(secondDone.status, 200, secondDone.text);
    const id2 = secondDone.json.connection.id;
    assert.notEqual(id2, id1);
    assert.equal(secondDone.json.connection.isDefault, false);
    const madeDefault = await call(runtime1.app, 'POST', `/api/v1/plugins/connections/${id2}/default`, { body: {} });
    assert.equal(madeDefault.status, 200, madeDefault.text);
    assert.equal(madeDefault.json.previousDefaultId, id1);

    // Persisted metadata: safe shapes + 0600, nothing secret in any data-dir file.
    const metaFile = metadataPathFor(root);
    assert.equal(statSync(metaFile).mode & 0o777, 0o600);
    const doc = readMetadata(root);
    assert.equal(doc.version, 1);
    assert.equal(doc.scopes.length, 1);
    assert.equal(doc.scopes[0].providerId, PROVIDER);
    assert.equal(doc.scopes[0].userKey, runtime1.bootstrap.owner.id);
    assert.equal(doc.scopes[0].workspaceId, runtime1.bootstrap.workspaceId);
    const savedConnections = doc.scopes[0].state.connections;
    assert.equal(savedConnections.length, 2);
    assert.deepEqual(savedConnections.map((row) => row.id).sort(), [id1, id2].sort());
    assert.deepEqual(doc.scopes[0].state.defaults, [{
      userKey: runtime1.bootstrap.owner.id, workspaceId: runtime1.bootstrap.workspaceId,
      providerId: PROVIDER, connectionId: id2,
    }]);
    assert.ok(Array.isArray(doc.scopes[0].state.audit) && doc.scopes[0].state.audit.length > 0);
    assert.ok(doc.scopes[0].state.audit.some((entry) => entry.type === 'connection_connected'));
    assert.ok(doc.attempts.length >= 2, 'consumed attempts stay indexed for replay detection');
    const metaText = readFileSync(metaFile, 'utf8');
    const state1 = new URL(firstUrl).searchParams.get('state');
    const nonce1 = new URL(firstUrl).searchParams.get('nonce');
    const binding1 = first.binding?.value ?? '';
    assert.ok(state1 && nonce1 && binding1);
    for (const forbidden of [
      'fixture-access-token-1', 'fixture-access-token-2', 'fixture-refresh-token-1', 'fixture-refresh-token-2',
      'fixture-code-1', 'fixture-code-2', state1, nonce1, binding1, 'refreshToken', 'accessToken',
    ]) {
      assert.equal(metaText.includes(forbidden), false, `metadata file must not contain ${forbidden.slice(0, 14)}…`);
    }
    const allDisk = allFileBytes(root);
    assert.equal(allDisk.includes('fixture-access-token-1'), false, 'no data-dir file (DB included) has the access token');
    assert.equal(allDisk.includes('fixture-refresh-token-2'), false, 'no data-dir file (DB included) has the refresh token');
    assert.ok(doc.attempts.every((entry) => /^[0-9a-f]{64}$/.test(entry.stateHash) && /^[0-9a-f]{64}$/.test(entry.bindingHash)));
    assert.equal(JSON.stringify(doc.attempts).includes(state1), false);

    runtime1.db.close();

    runtime2 = createApp(options);
    const list = await call(runtime2.app, 'GET', '/api/v1/plugins/connections?includeDisconnected=1');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.ok, true);
    assert.equal(list.json.connections.length, 2);
    assert.equal(list.json.persistence.store.loaded, true);
    assert.equal(list.json.persistence.store.degraded, false);
    const listed1 = list.json.connections.find((row) => row.id === id1);
    const listed2 = list.json.connections.find((row) => row.id === id2);
    assert.ok(listed1 && listed2, 'stable connection ids survive the restart');
    assert.equal(listed1.status, 'Connected');
    assert.equal(listed2.status, 'Connected');
    assert.equal(listed1.isDefault, false);
    assert.equal(listed2.isDefault, true);
    assert.equal(listed1.account.subject, 'fixture-account-1');
    assert.equal(listed2.account.subject, 'fixture-account-2');
    assert.equal(list.json.providers.find((row) => row.providerId === PROVIDER).defaultConnectionId, id2);
    assert.equal(list.json.providers.find((row) => row.providerId === PROVIDER).activeConnectionCount, 2);

    // The restarted runtime looked the vault up in the same (user, workspace,
    // provider) scope and addressed it by the stable connection id.
    assert.ok(factoryScopes.length >= 1);
    assert.ok(factoryScopes.some((s) => s.userKey === ownerId && s.workspaceId === workspaceId && s.providerId === PROVIDER), JSON.stringify(factoryScopes));
    assert.ok(vaultStore.keys().includes(credentialStoreKey(id1)));
    assert.ok(vaultStore.keys().includes(credentialStoreKey(id2)));

    // Audit sequence continues after the restored entries.
    const maxSeqBefore = Math.max(...readMetadata(root).scopes[0].state.audit.map((entry) => entry.seq));
    const switchDefault = await call(runtime2.app, 'POST', `/api/v1/plugins/connections/${id1}/default`, { body: {} });
    assert.equal(switchDefault.status, 200, switchDefault.text);
    const afterDefault = readMetadata(root);
    const auditAfter = afterDefault.scopes[0].state.audit;
    assert.ok(auditAfter.some((entry) => entry.type === 'default_connection_changed' && entry.seq > maxSeqBefore));

    // Disconnect after restart removes the credential by the stable id only.
    const disconnected = await call(runtime2.app, 'POST', `/api/v1/plugins/connections/${id1}/disconnect`, { body: {} });
    assert.equal(disconnected.status, 200, disconnected.text);
    assert.equal(disconnected.json.localCredentialRemoved, true);
    assert.equal(vaultStore.keys().includes(credentialStoreKey(id1)), false);
    assert.ok(vaultStore.keys().includes(credentialStoreKey(id2)), 'the other account credential is untouched');
    const afterDisconnect = readMetadata(root);
    assert.equal(afterDisconnect.scopes[0].state.connections.find((row) => row.id === id1).status, 'Disconnected');
    assert.deepEqual(afterDisconnect.scopes[0].state.defaults, [], 'disconnecting the default clears it (no silent switch)');
    assert.equal(afterDisconnect.scopes[0].state.connections.find((row) => row.id === id2).status, 'Connected');
  } finally {
    try { runtime1.db.close(); } catch { /* already closed */ }
    try { runtime2?.db.close(); } catch { /* ignore */ }
  }
});

test('V6.5 provider persist: a restarted runtime with a missing vault bundle marks Reconnect required and reconnect reuses the id', async (t) => {
  const root = tempRoot(t);
  const store1 = createMemoryCredentialStore();
  const counter = { calls: 0 };
  const verify = makeVerify({ counter });
  const runtime1 = createApp(connectRuntimeOptions(root, store1, verify));
  let runtime2 = null;
  try {
    const started = await begin(runtime1.app);
    const done = await call(runtime1.app, 'GET', callbackPath(started.state));
    assert.equal(done.status, 200, done.text);
    const connectionId = done.json.connection.id;
    assert.ok(store1.keys().includes(credentialStoreKey(connectionId)));
    runtime1.db.close();

    // Same metadata, empty vault (user deleted the Keychain item / moved profile).
    const store2 = createMemoryCredentialStore();
    runtime2 = createApp(connectRuntimeOptions(root, store2, verify));
    const orphan = await call(runtime2.app, 'GET', '/api/v1/plugins/connections?includeDisconnected=1');
    assert.equal(orphan.status, 200, orphan.text);
    assert.equal(orphan.json.connections.length, 1);
    const record = orphan.json.connections[0];
    assert.equal(record.id, connectionId);
    assert.equal(record.status, 'Reconnect required');
    assert.equal(record.needsReconnect, true);
    assert.equal(record.credentialPresent, false);
    assert.equal(record.errorCode, 'credential_missing');
    assert.equal(orphan.json.providers.find((row) => row.providerId === PROVIDER).status, 'Reconnect required');
    // The reconciliation result was persisted, so the next restart agrees.
    assert.equal(readMetadata(root).scopes[0].state.connections[0].status, 'Reconnect required');
    assert.ok(readMetadata(root).scopes[0].state.audit.some((entry) => entry.type === 'credential_missing'));

    // Reconnect the same subject: the stable connection id is reused and the
    // new credential is stored under it in the right vault.
    const restarted = await begin(runtime2.app);
    assert.equal(restarted.status, 200, restarted.text);
    const reconnected = await call(runtime2.app, 'GET', callbackPath(restarted.state, { code: 'fixture-code-1' }));
    assert.equal(reconnected.status, 200, reconnected.text);
    assert.equal(reconnected.json.ok, true);
    assert.equal(reconnected.json.connection.id, connectionId, 're-auth updates the same stable connection id in place');
    assert.equal(reconnected.json.connection.status, 'Connected');
    assert.ok(store2.keys().includes(credentialStoreKey(connectionId)));
  } finally {
    try { runtime1.db.close(); } catch { /* already closed */ }
    try { runtime2?.db.close(); } catch { /* ignore */ }
  }
});

test('V6.5 provider persist: pending attempt index is hash-only, an interrupted callback expires cleanly, and old attempts are pruned', async (t) => {
  const root = tempRoot(t);
  const vaultStore = createMemoryCredentialStore();
  const counter = { calls: 0 };
  const verify = makeVerify({ counter });
  let now = Date.UTC(2026, 11, 22, 0, 0, 0);
  const options = connectRuntimeOptions(root, vaultStore, verify, { pluginConnectionNow: () => now });

  const runtime1 = createApp(options);
  let runtime2 = null;
  try {
    const started = await begin(runtime1.app, {
      body: { returnTarget: { windowId: 'attempt-window', route: '/plugins?tab=connected' } },
    });
    assert.equal(started.status, 200, started.text);
    const doc = readMetadata(root);
    assert.equal(doc.attempts.length, 1);
    const indexed = doc.attempts[0];
    assert.equal(indexed.stateHash, sha256Hex(started.state));
    assert.equal(indexed.bindingHash, sha256Hex(started.binding.value));
    assert.equal(indexed.windowId, 'attempt-window');
    assert.equal(indexed.route, '/plugins?tab=connected');
    assert.equal(indexed.attemptId, started.json.attemptId);
    assert.equal(indexed.sessionId, null);
    assert.equal(indexed.accountId, null);
    const metaText = readFileSync(metadataPathFor(root), 'utf8');
    assert.equal(metaText.includes(started.state), false, 'raw state is not persisted');
    assert.equal(metaText.includes(started.nonce), false, 'nonce is not persisted');
    assert.equal(metaText.includes(started.binding.value), false, 'raw binding cookie is not persisted');
    assert.equal(metaText.includes('codeVerifier'), false);
    const lifecycleAttempt = doc.scopes[0].state.attempts[0];
    assert.equal(lifecycleAttempt.stateHash, sha256Hex(started.state));
    assert.equal(lifecycleAttempt.status, 'pending');
    assert.equal(Object.prototype.hasOwnProperty.call(lifecycleAttempt, 'state'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(lifecycleAttempt, 'nonce'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(lifecycleAttempt, 'codeVerifier'), false);
    runtime1.db.close();

    // Restart 11 minutes later: the 10-minute attempt is expired. A callback
    // carrying the old state + binding cookie is admitted by the gate (hash
    // index) but the lifecycle reports attempt_expired, never runs the verifier.
    now += 11 * 60 * 1000;
    runtime2 = createApp(options);
    const late = await call(runtime2.app, 'GET', callbackPath(started.state), {
      headers: { cookie: `shall_plugin_connection_binding=${started.binding.value}` },
    });
    assert.equal(late.status, 410, late.text);
    assert.equal(late.json.ok, false);
    assert.equal(late.json.code, 'attempt_expired');
    assert.match(late.json.error.message, /interrupted/i);
    assert.equal(counter.calls, 0, 'the verifier is never called for an interrupted attempt');
    assert.equal(readMetadata(root).scopes[0].state.connections.length, 0);

    // Advance past the 1 h retention: the next begin prunes the old app index
    // and lifecycle attempt, and the metadata file no longer carries it.
    now += 61 * 60 * 1000;
    const fresh = await begin(runtime2.app);
    assert.equal(fresh.status, 200, fresh.text);
    const afterPrune = readMetadata(root);
    assert.equal(afterPrune.attempts.length, 1, 'only the fresh attempt index remains');
    assert.notEqual(afterPrune.attempts[0].stateHash, sha256Hex(started.state));
    assert.equal(afterPrune.attempts[0].stateHash, sha256Hex(fresh.state));
    assert.equal(afterPrune.scopes[0].state.attempts.length, 1);
    assert.equal(afterPrune.scopes[0].state.attempts[0].stateHash, sha256Hex(fresh.state));

    const ancient = await call(runtime2.app, 'GET', callbackPath(started.state));
    assert.equal(ancient.status, 400, ancient.text);
    assert.equal(ancient.json.code, 'state_mismatch');
    assert.equal(counter.calls, 0);
  } finally {
    try { runtime1.db.close(); } catch { /* already closed */ }
    try { runtime2?.db.close(); } catch { /* ignore */ }
  }
});

test('V6.5 provider persist: a corrupt metadata file is ignored fail-safe and repaired by the next write', async (t) => {
  const root = tempRoot(t);
  const metadataFile = metadataPathFor(root);
  writeFileSync(metadataFile, '{this is not json', { mode: 0o600 });

  const vaultStore = createMemoryCredentialStore();
  const counter = { calls: 0 };
  const verify = makeVerify({ counter });
  const runtime = createApp(connectRuntimeOptions(root, vaultStore, verify));
  let other = null;
  try {
    const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
    assert.equal(status.status, 200, status.text);
    assert.equal(status.json.ok, true);
    assert.equal(status.json.persistence.metadata, 'json-file');
    assert.equal(status.json.persistence.store.loaded, false);
    assert.equal(status.json.persistence.store.degraded, true);
    const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.connections.length, 0);
    assert.equal(counter.calls, 0);

    // A normal connect still works and rewrites a valid, restricted file.
    const started = await begin(runtime.app);
    assert.equal(started.status, 200, started.text);
    const done = await call(runtime.app, 'GET', callbackPath(started.state));
    assert.equal(done.status, 200, done.text);
    const repaired = readMetadata(root);
    assert.equal(repaired.version, 1);
    assert.equal(repaired.scopes[0].state.connections.length, 1);
    assert.equal(statSync(metadataFile).mode & 0o777, 0o600);
    const after = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
    assert.equal(after.status, 200, after.text);
    assert.equal(after.json.connections.length, 1);
    assert.equal(after.json.persistence.store.degraded, false);

    // A valid-JSON document with an unsupported version is refused too.
    const root2 = tempRoot(t, 'shall-v65-persist-v2-');
    writeFileSync(metadataPathFor(root2), JSON.stringify({
      format: 'shall.plugin-connections.metadata', version: 999, scopes: [], attempts: [],
    }), { mode: 0o600 });
    other = createApp(connectRuntimeOptions(root2, createMemoryCredentialStore(), verify));
    const refused = await call(other.app, 'GET', '/api/v1/plugins/connections/status');
    assert.equal(refused.status, 200, refused.text);
    assert.equal(refused.json.persistence.store.degraded, true);
  } finally {
    try { runtime.db.close(); } catch { /* ignore */ }
    try { other?.db.close(); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// Originating-session binding for the Lax binding-cookie admission
// ---------------------------------------------------------------------------

const AUTH_CLIENT_ID = '1234567890-w78test.apps.googleusercontent.com';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43178/api/v1/auth/google/callback';
const AUTH_COOKIE = 'shall_web_session';
const BINDING_COOKIE = 'shall_plugin_connection_binding';

function authEnv() {
  return {
    SHALL_GOOGLE_CLIENT_ID: AUTH_CLIENT_ID,
    SHALL_GOOGLE_CLIENT_SECRET: 'w78-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1',
    SHALL_AUTH_TEST_DATA: '1',
    SHALL_AUTH_COOKIE_SECURE: undefined,
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: undefined,
    SHALL_PLUGIN_CONNECTION_TEST_DATA: undefined,
    NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  };
}

async function withEnv(overrides, run) {
  const saved = {};
  for (const [key, value] of Object.entries(overrides)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return await run(); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('V6.5 provider persist: lock, logout and idle expiry revoke binding-cookie callback admission via the originating session', async (t) => {
  const root = tempRoot(t);
  const vaultStore = createMemoryCredentialStore();
  const counter = { calls: 0 };
  const verify = makeVerify({ counter });
  let now = Date.UTC(2026, 11, 22, 1, 0, 0);
  await withEnv(authEnv(), async () => {
  const runtime = createApp({
    dataDir: root,
    dbPath: join(root, 'auth.sqlite'),
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [makeFlow()],
    pluginConnectionVerify: verify,
    pluginConnectionVaultFactory: () => createCredentialVault({ store: vaultStore }),
    pluginConnectionNow: () => now,
    authNow: () => now,
    authTestIdp: {
      clientId: AUTH_CLIENT_ID,
      redirectUri: AUTH_REDIRECT_URI,
      authorizationEndpoint: 'http://127.0.0.1:9/authorize',
      tokenEndpoint: 'http://127.0.0.1:9/token',
      jwksUri: 'http://127.0.0.1:9/jwks',
    },
  });
  t.after(() => { try { runtime.db.close(); } catch { /* ignore */ } });
  const ownerId = runtime.bootstrap.owner.id;
  runtime.accountMigration.ensureAccountForUser(ownerId);
  const newSession = (options = {}) => {
    const session = runtime.accountMigration.createSessionForUser({ userId: ownerId, ...options });
    return { cookie: `${AUTH_COOKIE}=${session.token}`, session };
  };
  const cookieHeaders = (session, extraCookie = '') => ({
    headers: { cookie: `${session.cookie}${extraCookie ? `; ${extraCookie}` : ''}` },
  });

    const s1 = newSession();
    const gate = await call(runtime.app, 'GET', '/api/v1/plugins/connections', cookieHeaders(s1));
    assert.equal(gate.status, 200, gate.text);

    // Control: a valid originating session + binding cookie admits the
    // signed-out top-level callback and completes the connection.
    const first = await begin(runtime.app, { headers: { cookie: s1.cookie } });
    assert.equal(first.status, 200, first.text);
    assert.ok(first.binding?.value);
    const done = await call(runtime.app, 'GET', callbackPath(first.state), {
      headers: { cookie: `${BINDING_COOKIE}=${first.binding.value}` },
    });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json.ok, true);
    assert.equal(counter.calls, 1);
    const connectionsAfterFirst = await call(runtime.app, 'GET', '/api/v1/plugins/connections', cookieHeaders(s1));
    assert.equal(connectionsAfterFirst.json.connections.length, 1);

    // Logout revokes the originating session → the binding-only callback is
    // refused at the gate (401), the lifecycle/verifier is never reached.
    const logoutAttempt = await begin(runtime.app, { headers: { cookie: s1.cookie } });
    assert.equal(logoutAttempt.status, 200, logoutAttempt.text);
    const logout = await call(runtime.app, 'POST', '/api/v1/auth/logout', cookieHeaders(s1));
    assert.equal(logout.status, 200, logout.text);
    const afterLogout = await call(runtime.app, 'GET', callbackPath(logoutAttempt.state), {
      headers: { cookie: `${BINDING_COOKIE}=${logoutAttempt.binding.value}` },
    });
    assert.equal(afterLogout.status, 401, afterLogout.text);
    assert.equal(afterLogout.json.code, 'auth/not-signed-in');
    assert.equal(counter.calls, 1, 'logout blocks the callback before token exchange');

    // Lock: a fresh session + attempt, then lock. Binding-only is refused
    // (401); presenting the locked cookie still gets its explicit 423.
    const s2 = newSession();
    const lockAttempt = await begin(runtime.app, { headers: { cookie: s2.cookie } });
    assert.equal(lockAttempt.status, 200, lockAttempt.text);
    const lock = await call(runtime.app, 'POST', '/api/v1/auth/lock', {
      headers: { cookie: s2.cookie }, body: { reason: 'test-w78' },
    });
    assert.equal(lock.status, 200, lock.text);
    assert.equal(lock.json.locked, true);
    const lockedBindingOnly = await call(runtime.app, 'GET', callbackPath(lockAttempt.state), {
      headers: { cookie: `${BINDING_COOKIE}=${lockAttempt.binding.value}` },
    });
    assert.equal(lockedBindingOnly.status, 401, lockedBindingOnly.text);
    const lockedWithCookie = await call(runtime.app, 'GET', callbackPath(lockAttempt.state), {
      headers: { cookie: `${s2.cookie}; ${BINDING_COOKIE}=${lockAttempt.binding.value}` },
    });
    assert.equal(lockedWithCookie.status, 423, lockedWithCookie.text);
    assert.equal(lockedWithCookie.json.code, 'session/locked');
    assert.equal(counter.calls, 1, 'lock blocks the callback before token exchange');

    // Idle expiry of the originating session: the binding cookie stops being
    // admissible once the session would fail resolveSession, without waiting
    // for the 10-minute attempt TTL.
    const s3 = newSession({ idleTtlMs: 60_000 });
    const expiryAttempt = await begin(runtime.app, { headers: { cookie: s3.cookie } });
    assert.equal(expiryAttempt.status, 200, expiryAttempt.text);
    now += 61_000;
    const expired = await call(runtime.app, 'GET', callbackPath(expiryAttempt.state), {
      headers: { cookie: `${BINDING_COOKIE}=${expiryAttempt.binding.value}` },
    });
    assert.equal(expired.status, 401, expired.text);
    assert.equal(expired.json.code, 'auth/not-signed-in');
    assert.equal(counter.calls, 1, 'idle-expired originating session blocks the callback');

    // A brand-new live session can still complete an attempt it starts.
    const s4 = newSession();
    const revived = await begin(runtime.app, { headers: { cookie: s4.cookie } });
    assert.equal(revived.status, 200, revived.text);
    const revivedDone = await call(runtime.app, 'GET', callbackPath(revived.state), {
      headers: { cookie: `${BINDING_COOKIE}=${revived.binding.value}` },
    });
    assert.equal(revivedDone.status, 200, revivedDone.text);
    assert.equal(counter.calls, 2);
  });
});
