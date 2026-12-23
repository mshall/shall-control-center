// V7.1 P1-06 / SW-413 — read-only plugin health adapter tests.
//
// All data here is synthetic (temp SQLite / temp dataDir / in-memory snapshot
// objects). No app server, vendor credential, owner data or network call is
// involved. The real 40-entry catalog is used so row counts and implementation
// classification are the actual production contract.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME,
  CONNECTION_STORE_FORMAT,
  CONNECTION_STORE_VERSION,
  readConnectionStoreFile,
  writeConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  liveReceiptsFromCatalogSnapshot,
  redactSecrets,
} from '../../../packages/shall-product/src/pluginHealth.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import {
  PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_INPUT_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_LIMITATIONS,
  PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION,
  PLUGIN_HEALTH_ADAPTER_VERSION,
  PluginHealthAdapterError,
  assessPluginHealthReadOnly,
  buildPluginHealthBundle,
  flattenPersistedConnectionStore,
  loadPluginHealthSources,
  mapPluginHealthInput,
  pluginImplementationRecords,
} from '../src/pluginHealthAdapter.js';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const FUTURE = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(NOW - 60 * 60 * 1000).toISOString();
const PROVIDER_IDS = Object.keys(PROVIDER_FLOW_CONFIGS);
const CATALOG_IDS = CATALOG_ENTRIES.map((entry) => entry.id);
const GITHUB_ENTRY = CATALOG_ENTRIES.find((entry) => entry.id === 'github');
const GITHUB_ACTION = GITHUB_ENTRY.actions[0].id;

// ---------------------------------------------------------------------------
// Synthetic fixture builders (no real account, token or vendor data)
// ---------------------------------------------------------------------------

function mkConnection(providerId, overrides = {}) {
  return {
    id: `conn_${providerId}_synthetic`,
    providerId,
    isDefault: true,
    status: 'Connected',
    credentialState: 'valid',
    credentialPresent: true,
    identityVerified: true,
    identityVerifiedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
    requestedScopes: ['read'],
    grantedScopes: ['read'],
    missingScopes: [],
    credentialExpiresAt: FUTURE,
    account: {
      displayName: `${providerId} synthetic account`,
      username: `${providerId}_synthetic`,
      subject: `${providerId}-synthetic-subject`,
    },
    scope: { userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace' },
    ...overrides,
  };
}

function makeHealthRecords(overrides = {}) {
  const records = {};
  for (const id of LOCAL_IDS) {
    records[id] = {
      enabled: id === 'git',
      installed: true,
      health: { ok: true },
      checkedAt: FUTURE,
    };
  }
  records.kubernetes = {
    enabled: false,
    installed: true,
    health: {
      ok: false,
      error: {
        code: 'configuration_required',
        message: 'no current kube context is configured',
        remedy: 'Configure a kubeconfig context.',
      },
    },
    checkedAt: FUTURE,
  };
  records.blender = {
    enabled: false,
    installed: true,
    health: {
      ok: false,
      error: { code: 'missing_tool', message: 'Blender executable was not found.', remedy: 'Install Blender.' },
    },
    checkedAt: FUTURE,
  };
  return { ...records, ...overrides };
}

function makeProviders(overrides = {}) {
  return PROVIDER_IDS.map((providerId) => ({
    providerId,
    configured: providerId !== 'onedrive',
    ...(overrides[providerId] ?? {}),
  }));
}

function fullConnections() {
  return [
    mkConnection('github', { credentialExpiresAt: FUTURE }),
    mkConnection('gitlab', {
      credentialExpiresAt: FUTURE,
      grantedScopes: ['read'],
      missingScopes: ['read_api'],
    }),
    mkConnection('gmail', { credentialExpiresAt: PAST }),
    mkConnection('google-drive', { credentialExpiresAt: null }),
    mkConnection('slack', { credentialExpiresAt: FUTURE, revoked: true }),
    mkConnection('dropbox', { credentialExpiresAt: FUTURE, needsReconnect: true }),
    mkConnection('linear', { credentialExpiresAt: FUTURE, identityVerified: false }),
  ];
}

function fullSources(overrides = {}) {
  return {
    catalog: CATALOG_ENTRIES,
    health: { records: makeHealthRecords() },
    installed: { plugins: [{ id: 'git', enabled: true, installed: true }] },
    connections: { connections: fullConnections(), providers: makeProviders() },
    receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
    ...overrides,
  };
}

function rowOf(bundle, id) {
  const row = bundle.report.rows.find((item) => item.id === id);
  assert.ok(row, `row ${id} must exist`);
  return row;
}

function canonicalOf(bundle, providerId) {
  const entry = bundle.canonical.providers.find((item) => item.providerId === providerId);
  assert.ok(entry, `canonical entry ${providerId} must exist`);
  return entry;
}

function githubOnly(overrides = {}, now = NOW) {
  const sources = {
    catalog: CATALOG_ENTRIES,
    connections: {
      connections: [mkConnection('github', overrides)],
      providers: [{ providerId: 'github', configured: true }],
    },
  };
  return buildPluginHealthBundle(sources, { now });
}

function typedError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PluginHealthAdapterError, `expected PluginHealthAdapterError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w413-plugin-health-adapter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// 1. Exports, real catalog, 40 rows, implementation classification
// ---------------------------------------------------------------------------

test('SW-413 exports / constants: schema ids, frozen limitations and the real 40-entry catalog map to 40 rows', () => {
  assert.equal(PLUGIN_HEALTH_ADAPTER_SCHEMA, 'shall.pluginHealthAdapter.v1');
  assert.equal(PLUGIN_HEALTH_ADAPTER_VERSION, 1);
  assert.equal(PLUGIN_HEALTH_ADAPTER_INPUT_SCHEMA, 'shall.pluginHealthAdapter.input.v1');
  assert.equal(PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA, 'shall.pluginHealthAdapter.provenance.v1');
  assert.equal(PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA, 'shall.pluginHealthAdapter.sources.v1');
  assert.equal(PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION, 1);
  assert.equal(PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA, 'shall.pluginHealthAdapter.canonical.v1');
  assert.equal(Object.isFrozen(PLUGIN_HEALTH_ADAPTER_LIMITATIONS), true);
  assert.ok(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.length >= 10);
  assert.ok(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.some((line) => /No wall clock/.test(line)));
  assert.ok(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.some((line) => /authorization/i.test(line)));

  assert.equal(CATALOG_ENTRIES.length, 40);
  assert.equal(LOCAL_IDS.size, 7);
  assert.equal(PROVIDER_IDS.length, 8);

  const records = pluginImplementationRecords(CATALOG_ENTRIES);
  const kinds = { 'local-adapter': 0, 'oauth-flow': 0, 'credential-gated': 0 };
  for (const value of Object.values(records)) kinds[value.kind] += 1;
  assert.deepEqual(kinds, { 'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25 });
  assert.equal(records.git.kind, 'local-adapter');
  assert.equal(records.github.kind, 'oauth-flow');
  assert.equal(records.aws.kind, 'credential-gated');

  const bundle = buildPluginHealthBundle(fullSources(), { now: NOW });
  assert.equal(bundle.schema, PLUGIN_HEALTH_ADAPTER_SCHEMA);
  assert.equal(bundle.version, 1);
  assert.equal(bundle.readOnly, true);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.report), true);
  assert.equal(Object.isFrozen(bundle.report.rows[0]), true);
  assert.equal(bundle.report.rows.length, 40);
  assert.deepEqual(bundle.report.rows.map((row) => row.id), CATALOG_IDS);
  assert.equal(bundle.report.catalogCount, 40);
  assert.equal(bundle.report.summary.total, 40);
  assert.equal(bundle.report.summary.invalidCatalogEntries, 0);
  assert.deepEqual(bundle.report.summary.implementationCounts, {
    'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
    declared: 0, 'not-implemented': 0, unknown: 0,
  });
  assert.deepEqual(bundle.report.summary.waveCounts, [8, 9, 4, 19]);
  assert.equal(bundle.provenance.schema, PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(bundle.provenance.readOnly, true);
  assert.equal(bundle.provenance.asOf, new Date(NOW).toISOString());
  assert.equal(bundle.provenance.catalogCount, 40);
  assert.equal(bundle.provenance.sources.health.status, 'ok');
  assert.equal(bundle.provenance.sources.installed.status, 'ok');
  assert.equal(bundle.provenance.sources.connections.status, 'ok');
  assert.equal(bundle.provenance.sources.liveEvidence.status, 'ok');
  assert.equal(bundle.provenance.sources.implementation.status, 'ok');
  assert.equal(bundle.provenance.sources.operations.status, 'missing');
  assert.equal(bundle.canonical.schema, PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA);
  assert.equal(bundle.canonical.asOf, new Date(NOW).toISOString());
  assert.equal(bundle.limitations, PLUGIN_HEALTH_ADAPTER_LIMITATIONS);
});

// ---------------------------------------------------------------------------
// 2. Full synthetic runtime snapshot -> canonical state and row state
// ---------------------------------------------------------------------------

test('SW-413 full synthetic snapshot: 7 canonical connection states map honestly into the 40-row report', () => {
  const bundle = buildPluginHealthBundle(fullSources(), { now: NOW });

  const states = Object.fromEntries(bundle.report.rows.map((row) => [row.id, row.state]));
  // local adapters (health probe is caller-supplied)
  assert.equal(states.git, 'enabled');
  for (const id of ['playwright', 'sqlite', 'docker', 'ollama']) assert.equal(states[id], 'available');
  assert.equal(states.kubernetes, 'configuration-required');
  assert.equal(states.blender, 'unavailable');
  // OAuth-flow rows (canonical mapping)
  assert.equal(states.github, 'verified');
  assert.equal(states.gitlab, 'limited');
  assert.equal(states.gmail, 'expired');
  assert.equal(states['google-drive'], 'unknown');
  assert.equal(states.slack, 'expired');
  assert.equal(states.dropbox, 'expired');
  assert.equal(states.linear, 'connected');
  assert.equal(states.onedrive, 'configuration-required');

  assert.equal(rowOf(bundle, 'slack').reason, 'credential_revoked');
  assert.equal(rowOf(bundle, 'dropbox').reason, 'reconnect_required');
  assert.equal(rowOf(bundle, 'gmail').reason, 'credential_expired');
  assert.equal(rowOf(bundle, 'gitlab').reason, 'missing_scopes');
  assert.equal(rowOf(bundle, 'linear').reason, 'identity_not_verified');

  assert.deepEqual(bundle.report.summary.stateCounts, {
    available: 4,
    enabled: 1,
    connected: 1,
    verified: 1,
    limited: 1,
    expired: 3,
    'configuration-required': 27,
    unavailable: 1,
    unknown: 1,
  });

  // Canonical derivation was applied per provider with the injected now.
  const canonicalStates = Object.fromEntries(bundle.canonical.providers.map((entry) => [entry.providerId, entry.state]));
  assert.deepEqual(canonicalStates, {
    github: 'verified',
    gitlab: 'limited',
    slack: 'revoked',
    dropbox: 'reauth_required',
    linear: 'available',
    gmail: 'expired',
    'google-drive': 'unknown',
    onedrive: 'config_required',
  });
  assert.equal(canonicalOf(bundle, 'google-drive').reason, 'credential_expiry_missing');
  assert.equal(canonicalOf(bundle, 'google-drive').provisional, true);
  assert.equal(canonicalOf(bundle, 'gitlab').reason, 'missing_scopes');
  assert.equal(canonicalOf(bundle, 'slack').revoked, true);
  assert.equal(canonicalOf(bundle, 'gmail').evaluatedAt, new Date(NOW).toISOString());
  assert.equal(canonicalOf(bundle, 'gmail').expiresAt, PAST);
  assert.equal(bundle.provenance.observed.connectionRecordsRaw, 7);
  assert.equal(bundle.provenance.observed.selectedConnections, 7);
  assert.equal(bundle.provenance.observed.providers, 8);
  assert.deepEqual(bundle.provenance.observed.canonicalStates, {
    verified: 1, limited: 1, expired: 1, unknown: 1, revoked: 1, reauth_required: 1, available: 1, config_required: 1,
  });

  // Invariant: a row may be Verified only when the canonical connection state
  // for that provider is Verified (identity verification), never from a
  // missing / expired / revoked record. Live verified stays separate.
  const canonicalById = new Map(bundle.canonical.providers.map((entry) => [entry.providerId, entry.state]));
  for (const row of bundle.report.rows) {
    if (row.state === 'verified') {
      assert.equal(canonicalById.get(row.id), 'verified', `${row.id}: verified row needs canonical verified`);
    }
    if (canonicalById.has(row.id) && canonicalById.get(row.id) !== 'verified') {
      assert.notEqual(row.state, 'verified', `${row.id}: non-verified canonical state must never render verified`);
    }
  }
  assert.equal(bundle.report.summary.stateCounts.verified, 1);
  assert.equal(bundle.report.summary.liveVerifiedCount, 5);
  assert.notEqual(bundle.report.summary.stateCounts.verified, bundle.report.summary.liveVerifiedCount);
});

// ---------------------------------------------------------------------------
// 3. Canonical strictness — missing, invalid, expired, revoked never verified
// ---------------------------------------------------------------------------

test('SW-413 canonical strictness: missing / invalid / unanchored expiry is Unknown and never Verified', () => {
  const cases = [
    ['missing expiry', { credentialExpiresAt: null }, 'unknown', 'credential_expiry_missing', 'unknown'],
    ['invalid expiry', { credentialExpiresAt: 'not-a-date' }, 'unknown', 'credential_expiry_invalid', 'unknown'],
    ['unanchored expiresIn', { credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: null }, 'unknown', 'credential_expiry_unanchored', 'unknown'],
    ['expired credential state', { credentialExpiresAt: null, credentialState: 'expired' }, 'expired', 'credential_state_expired', 'expired'],
    ['expired status', { credentialExpiresAt: null, status: 'Expired' }, 'expired', 'connection_status_expired', 'expired'],
    ['expiresIn zero', { credentialExpiresAt: null, expiresIn: 0, identityVerifiedAt: null }, 'expired', 'credential_expired', 'expired'],
    ['revoked flag', { revoked: true }, 'revoked', 'credential_revoked', 'expired'],
    ['revokedAt only', { revokedAt: '2026-12-20T00:00:00.000Z' }, 'revoked', 'credential_revoked', 'expired'],
    ['credentialState revoked', { credentialState: 'revoked' }, 'revoked', 'credential_revoked', 'expired'],
    ['needsReconnect', { needsReconnect: true }, 'reauth_required', 'reconnect_required', 'expired'],
    ['reauth status', { status: 'Reauthorization required' }, 'reauth_required', 'reconnect_required', 'expired'],
    ['credentialState missing', { credentialState: 'missing' }, 'reauth_required', 'credential_state_missing', 'expired'],
    ['credentialPresent false', { credentialPresent: false }, 'reauth_required', 'credential_missing', 'expired'],
    ['limited status', { status: 'Connected · Limited' }, 'limited', 'limited_grant', 'limited'],
    ['connected unverified', { identityVerified: false, identityVerifiedAt: null }, 'available', 'identity_not_verified', 'connected'],
    ['config status', { status: 'Configuration required' }, 'config_required', 'connection_status_configuration_required', 'configuration-required'],
    ['unavailable status', { status: 'Unavailable' }, 'unavailable', 'connection_status_unavailable', 'unknown'],
  ];
  for (const [name, overrides, expectedCanonical, expectedCanonicalReason, expectedRowState] of cases) {
    const bundle = githubOnly(overrides);
    // Independent recomputation of the canonical state from the same record.
    const record = mkConnection('github', overrides);
    const own = derivePluginConnectionState(record, { now: NOW, providerConfigured: true });
    assert.equal(own.state, expectedCanonical, `${name}: independent canonical state`);
    const canonical = canonicalOf(bundle, 'github');
    assert.equal(canonical.state, expectedCanonical, `${name}: mapped canonical state`);
    assert.equal(canonical.reason, expectedCanonicalReason, `${name}: mapped canonical reason`);
    assert.equal(canonicalOf(bundle, 'github').evaluatedAt, new Date(NOW).toISOString());
    const row = rowOf(bundle, 'github');
    assert.equal(row.state, expectedRowState, `${name}: health row state`);
    if (expectedCanonical !== 'verified') {
      assert.notEqual(row.state, 'verified', `${name}: must never be Verified`);
    }
    if (expectedCanonical === 'revoked') {
      assert.equal(row.credential && row.credential.revoked, true, `${name}: revoked flag parity`);
    } else if (row.credential) {
      assert.notEqual(row.credential.revoked, true, `${name}: only canonical revoked reports revoked`);
    }
  }
});

test('SW-413 boundary: expiry is inclusive at injected now; one ms earlier is Verified', () => {
  const expiry = new Date(NOW + 5 * 60 * 1000).toISOString();
  const atBoundary = githubOnly({ credentialExpiresAt: expiry }, Date.parse(expiry));
  assert.equal(canonicalOf(atBoundary, 'github').state, 'expired');
  assert.equal(canonicalOf(atBoundary, 'github').reason, 'credential_expired');
  assert.equal(rowOf(atBoundary, 'github').state, 'expired');
  assert.equal(rowOf(atBoundary, 'github').reason, 'credential_expired');

  const before = githubOnly({ credentialExpiresAt: expiry }, Date.parse(expiry) - 1);
  assert.equal(canonicalOf(before, 'github').state, 'verified');
  assert.equal(rowOf(before, 'github').state, 'verified');

  const after = githubOnly({ credentialExpiresAt: expiry }, Date.parse(expiry) + 1);
  assert.equal(canonicalOf(after, 'github').state, 'expired');
  assert.equal(rowOf(after, 'github').state, 'expired');
});

// ---------------------------------------------------------------------------
// 4. Injected now: mandatory, validated, deterministic, non-mutating
// ---------------------------------------------------------------------------

test('SW-413 injected now is mandatory and validated; same sources+now give byte-identical frozen output', () => {
  const sources = fullSources();
  const before = JSON.stringify(sources);
  typedError(() => mapPluginHealthInput(sources, {}), 'plugin_health/missing_now');
  typedError(() => mapPluginHealthInput(sources, { now: 'not-a-date' }), 'plugin_health/invalid_now');
  typedError(() => mapPluginHealthInput(sources, null), 'plugin_health/invalid_options');
  typedError(() => mapPluginHealthInput(null, { now: NOW }), 'plugin_health/invalid_sources');
  typedError(() => mapPluginHealthInput({ catalog: { entries: 'nope' } }, { now: NOW }), 'plugin_health/invalid_catalog');

  const first = buildPluginHealthBundle(sources, { now: NOW });
  const second = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(sources), before, 'sources must not be mutated');

  // ISO string, epoch milliseconds and Date for the same instant are equal.
  const viaIso = mapPluginHealthInput(sources, { now: new Date(NOW).toISOString() });
  const viaMs = mapPluginHealthInput(sources, { now: NOW });
  const viaDate = mapPluginHealthInput(sources, { now: new Date(NOW) });
  assert.deepEqual(JSON.parse(JSON.stringify(viaIso)), JSON.parse(JSON.stringify(viaMs)));
  assert.deepEqual(JSON.parse(JSON.stringify(viaDate)), JSON.parse(JSON.stringify(viaMs)));
  assert.equal(viaMs.input.now, new Date(NOW).toISOString());
  assert.equal(viaMs.provenance.asOf, new Date(NOW).toISOString());

  // A different clock changes only expiry-dependent results (same sources).
  const later = buildPluginHealthBundle(sources, { now: NOW + 25 * 60 * 60 * 1000 });
  assert.notEqual(later.report.summary.stateCounts.expired, first.report.summary.stateCounts.expired);
  assert.equal(JSON.stringify(sources), before, 'a later now must not mutate sources either');

  // Adapter source has no wall clock.
  const adapterSource = readFileSync(fileURLToPath(new URL('../src/pluginHealthAdapter.js', import.meta.url)), 'utf8');
  assert.equal(/Date\.now/.test(adapterSource), false, 'no Date.now');
  assert.equal(/new\s+Date\s*\(\s*\)/.test(adapterSource), false, 'no implicit new Date()');
  assert.equal(/Math\.random/.test(adapterSource), false, 'no randomness');
  assert.equal(/setTimeout|setInterval/.test(adapterSource), false, 'no timers');
});

// ---------------------------------------------------------------------------
// 5. Persisted connection metadata (plugin-connections.json) path
// ---------------------------------------------------------------------------

function storeDocument(connections, { userKey = 'synthetic-owner', workspaceId = 'synthetic-workspace' } = {}) {
  return {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: new Date(NOW).toISOString(),
    scopes: [{
      userKey,
      workspaceId,
      providerId: 'github',
      state: {
        version: 1,
        connections,
        defaults: [],
        audit: [],
        attempts: [],
      },
    }],
    attempts: [],
  };
}

test('SW-413 persisted connection metadata: real writer/reader shape, scope filtering and corruption fail closed', (t) => {
  const dir = tempDir(t);
  const storePath = join(dir, CONNECTION_STORE_FILENAME);
  const validRecord = mkConnection('github', { credentialExpiresAt: FUTURE });
  writeConnectionStoreFile(storePath, storeDocument([validRecord]));

  const read = readConnectionStoreFile(storePath);
  assert.equal(read.ok, true);
  assert.equal(read.exists, true);

  const sources = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace' },
    providers: makeProviders(),
    receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
  });
  assert.equal(sources.schema, PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA);
  assert.equal(sources.version, PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION);
  assert.equal(sources.readOnly, true);
  assert.equal(sources.observed.connectionStoreRead, true);
  assert.equal(sources.observed.connectionStoreExists, true);
  assert.deepEqual(sources.observed.connectionStoreScope, {
    userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace',
  });
  assert.equal(Array.isArray(sources.connections), true);
  assert.equal(sources.connections.length, 1);
  assert.equal(sources.connections[0].providerId, 'github');

  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.rows.length, 40);
  assert.equal(rowOf(bundle, 'github').state, 'verified');
  assert.equal(rowOf(bundle, 'github').account.connectionId, 'conn_github_synthetic');
  assert.equal(bundle.provenance.sources.connections.status, 'ok');

  // Without a scope, a single-scope connection document resolves itself.
  const autodetect = loadPluginHealthSources({ dataDir: dir, providers: makeProviders() });
  assert.deepEqual(autodetect.observed.connectionStoreScope, {
    userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace',
  });

  // Two scopes with connection records -> ambiguous -> fail closed.
  writeConnectionStoreFile(storePath, {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: new Date(NOW).toISOString(),
    scopes: [
      storeDocument([validRecord]).scopes[0],
      storeDocument([mkConnection('github', {
        credentialExpiresAt: FUTURE,
        scope: { userKey: 'synthetic-other-owner', workspaceId: 'synthetic-other-workspace' },
      })], {
        userKey: 'synthetic-other-owner', workspaceId: 'synthetic-other-workspace',
      }).scopes[0],
    ],
    attempts: [],
  });
  const ambiguous = loadPluginHealthSources({ dataDir: dir, providers: makeProviders() });
  const ambiguousBundle = buildPluginHealthBundle(ambiguous, { now: NOW });
  assert.equal(ambiguousBundle.provenance.sources.connections.status, 'error');
  assert.equal(ambiguousBundle.report.rows.length, 40);
  assert.equal(rowOf(ambiguousBundle, 'github').state, 'unknown');
  assert.notEqual(rowOf(ambiguousBundle, 'github').state, 'verified');
  const flatAmbiguous = flattenPersistedConnectionStore(readConnectionStoreFile(storePath));
  assert.equal(flatAmbiguous.ok, false);
  assert.equal(flatAmbiguous.error.code, 'connection_scope_ambiguous');

  // A caller-selected scope still works (never merged across principals).
  const scoped = loadPluginHealthSources({
    dataDir: dir,
    scope: { workspaceId: 'synthetic-other-workspace' },
    providers: makeProviders(),
  });
  assert.equal(scoped.observed.connectionStoreScope.workspaceId, 'synthetic-other-workspace');
  assert.equal(scoped.connections.length, 1);
  assert.equal(buildPluginHealthBundle(scoped, { now: NOW }).report.rows.length, 40);

  // Corrupt metadata file -> error source -> OAuth rows Unknown, 40 rows kept.
  writeFileSync(storePath, '{not valid json');
  const corrupt = loadPluginHealthSources({ dataDir: dir, providers: makeProviders() });
  assert.equal(corrupt.observed.connectionStoreExists, true);
  assert.equal(corrupt.connections.ok, false);
  assert.equal(corrupt.connections.error.code, 'store_corrupt');
  const corruptBundle = buildPluginHealthBundle(corrupt, { now: NOW });
  assert.equal(corruptBundle.provenance.sources.connections.status, 'error');
  assert.equal(corruptBundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) assert.equal(rowOf(corruptBundle, id).state, 'unknown', `${id} must be Unknown on corrupt store`);
  assert.equal(rowOf(corruptBundle, 'aws').state, 'configuration-required', 'credential-gated catalog fallback stays');
});

// ---------------------------------------------------------------------------
// 6. Read-only SQLite / dataDir: SELECT only, bytes unchanged
// ---------------------------------------------------------------------------

test('SW-413 read-only SQLite/dataDir: SELECT only, no sidecars, bytes and listings unchanged', (t) => {
  const dir = tempDir(t);
  const dbPath = join(dir, 'runtime.sqlite');
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec('CREATE TABLE plugins (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0)');
    writer.prepare('INSERT INTO plugins (id, enabled) VALUES (?, ?)').run('git', 1);
    writer.prepare('INSERT INTO plugins (id, enabled) VALUES (?, ?)').run('docker', 0);
  } finally { writer.close(); }
  writeConnectionStoreFile(
    join(dir, CONNECTION_STORE_FILENAME),
    storeDocument([mkConnection('github', { credentialExpiresAt: FUTURE })]),
  );

  const listing = () => readdirSync(dir).sort();
  const hashFile = (file) => createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
  const beforeListing = listing();
  const beforeHashes = Object.fromEntries(beforeListing.map((file) => [file, hashFile(file)]));

  const handle = new DatabaseSync(dbPath, { readOnly: true });
  const statements = [];
  const spy = {
    prepare(sql) {
      statements.push(sql);
      assert.match(sql, /^\s*SELECT\b/i, `only SELECT statements may be prepared: ${sql}`);
      return handle.prepare(sql);
    },
  };
  let sources;
  try {
    sources = loadPluginHealthSources({
      db: spy,
      dataDir: dir,
      scope: { userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace' },
      health: { records: makeHealthRecords() },
      receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
    });
  } finally { handle.close(); }

  assert.equal(statements.length, 1);
  assert.equal(/^\s*SELECT id, enabled FROM plugins ORDER BY id\s*$/i.test(statements[0]), true);
  assert.equal(sources.observed.sqliteRead, true);
  assert.equal(sources.observed.installedSource, 'sqlite');
  assert.deepEqual(sources.installed, {
    plugins: [
      { id: 'docker', enabled: false, installed: true },
      { id: 'git', enabled: true, installed: true },
    ],
  });
  assert.equal(sources.connections.length, 1);

  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.rows.length, 40);
  assert.equal(rowOf(bundle, 'git').state, 'enabled');
  assert.equal(rowOf(bundle, 'docker').state, 'available');
  assert.equal(rowOf(bundle, 'github').state, 'verified');

  // Convenience entry opens the same file read-only itself.
  const direct = assessPluginHealthReadOnly({
    dbPath,
    dataDir: dir,
    scope: { userKey: 'synthetic-owner', workspaceId: 'synthetic-workspace' },
    health: makeHealthRecords() && { records: makeHealthRecords() },
    receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES),
    now: NOW,
  });
  assert.equal(direct.report.rows.length, 40);
  assert.equal(direct.readOnly, true);
  assert.equal(rowOf(direct, 'github').state, 'verified');
  assert.equal(JSON.stringify(direct.report.rows.map((row) => row.id)), JSON.stringify(CATALOG_IDS));

  assert.deepEqual(listing(), beforeListing, 'no sqlite sidecar/journal or extra file may be created');
  for (const file of beforeListing) {
    assert.equal(hashFile(file), beforeHashes[file], `${file} bytes must be unchanged`);
  }
});

test('SW-413 read-only SQLite failure modes: missing file is typed, missing plugins table is an error source', (t) => {
  const dir = tempDir(t);
  typedError(
    () => assessPluginHealthReadOnly({ dbPath: join(dir, 'missing.sqlite'), now: NOW }),
    'plugin_health/sqlite_open_failed',
  );

  const emptyPath = join(dir, 'empty.sqlite');
  const db = new DatabaseSync(emptyPath);
  try { db.exec('CREATE TABLE unrelated (id TEXT PRIMARY KEY)'); } finally { db.close(); }
  const loaded = loadPluginHealthSources({ dbPath: emptyPath });
  assert.equal(loaded.observed.sqliteRead, true);
  assert.equal(loaded.installed.ok, false);
  assert.equal(loaded.installed.error.code, 'plugin_registry_unavailable');
  const bundle = buildPluginHealthBundle(loaded, { now: NOW });
  assert.equal(bundle.provenance.sources.installed.status, 'error');
  assert.equal(bundle.report.rows.length, 40);
  assert.equal(bundle.report.summary.stateCounts.verified, 0);
  assert.equal(bundle.report.summary.stateCounts.available, 0);
});

// ---------------------------------------------------------------------------
// 7. Partial / error sources — isolation, never verified, 40 rows
// ---------------------------------------------------------------------------

test('SW-413 no sources supplied: fail closed (15 Unknown + 25 Configuration Required, 0 live)', () => {
  const sources = loadPluginHealthSources({});
  assert.equal(sources.schema, PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA);
  assert.equal(sources.health, undefined);
  assert.equal(sources.installed, undefined);
  assert.equal(sources.connections, undefined);
  assert.equal(sources.catalog, CATALOG_ENTRIES);

  const mapped = mapPluginHealthInput(sources, { now: NOW });
  assert.equal(mapped.input.connections, undefined);
  assert.equal(mapped.input.health, undefined);
  assert.equal(mapped.input.liveEvidence, undefined);
  assert.equal(mapped.provenance.sources.health.status, 'missing');
  assert.equal(mapped.provenance.sources.connections.status, 'missing');
  assert.equal(mapped.provenance.sources.liveEvidence.status, 'missing');

  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.rows.length, 40);
  assert.equal(bundle.report.summary.stateCounts.unknown, 15);
  assert.equal(bundle.report.summary.stateCounts['configuration-required'], 25);
  assert.equal(bundle.report.summary.stateCounts.available, 0);
  assert.equal(bundle.report.summary.stateCounts.verified, 0);
  assert.equal(bundle.report.summary.stateCounts.connected, 0);
  assert.equal(bundle.report.summary.stateCounts.enabled, 0);
  assert.equal(bundle.report.summary.stateCounts.limited, 0);
  assert.equal(bundle.report.summary.stateCounts.expired, 0);
  assert.equal(bundle.report.summary.liveVerifiedCount, 0);
  for (const row of bundle.report.rows) {
    assert.notEqual(row.state, 'verified');
    assert.notEqual(row.liveVerification.status, 'verified');
  }
  assert.ok(bundle.provenance.notes.some((note) => /No live-evidence receipts/.test(note)));
});

test('SW-413 health source missing/error isolates only the 7 local rows; other rows stay evaluated', () => {
  const withoutHealth = fullSources();
  delete withoutHealth.health;
  const missingBundle = buildPluginHealthBundle(withoutHealth, { now: NOW });
  assert.equal(missingBundle.report.rows.length, 40);
  for (const id of LOCAL_IDS) assert.equal(rowOf(missingBundle, id).state, 'unknown', `${id} local row unknown`);
  assert.equal(rowOf(missingBundle, 'github').state, 'verified');
  assert.equal(rowOf(missingBundle, 'gitlab').state, 'limited');
  assert.equal(rowOf(missingBundle, 'gmail').state, 'expired');
  assert.equal(rowOf(missingBundle, 'aws').state, 'configuration-required');
  assert.equal(missingBundle.provenance.sources.health.status, 'missing');

  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz413'].join('');
  const errorSources = fullSources({ health: { ok: false, error: `probe source failed: Bearer ${token}` } });
  const errorBundle = buildPluginHealthBundle(errorSources, { now: NOW });
  assert.equal(errorBundle.report.rows.length, 40);
  for (const id of LOCAL_IDS) {
    assert.equal(rowOf(errorBundle, id).state, 'unknown');
    assert.equal(rowOf(errorBundle, id).sourceIssue.source, 'health');
  }
  assert.equal(rowOf(errorBundle, 'github').state, 'verified');
  assert.equal(errorBundle.provenance.sources.health.status, 'error');
  assert.equal(JSON.stringify(errorBundle).includes(token), false, 'health source error must be redacted');
  assert.equal(JSON.stringify(errorBundle).includes('[redacted]'), true);
});

test('SW-413 connections source error isolates the 8 OAuth-flow rows; credential fallback and locals survive', () => {
  const token = ['ghp', '_', 'ZzYyXxWwVvUuTtSsRrQqPpOoNn413'].join('');
  const sources = fullSources({
    connections: { ok: false, error: { code: 'connection_list_failed', message: `plugin connections could not be listed: ${token}` } },
  });
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) assert.equal(rowOf(bundle, id).state, 'unknown', `${id} unknown`);
  assert.equal(rowOf(bundle, 'git').state, 'enabled');
  assert.equal(rowOf(bundle, 'aws').state, 'configuration-required');
  assert.equal(bundle.provenance.sources.connections.status, 'error');
  assert.equal(bundle.provenance.sources.connections.connections, null);
  assert.equal(JSON.stringify(bundle).includes(token), false, 'connections source error must be redacted');
  assert.equal(JSON.stringify(bundle).includes('connection_list_failed'), true);
  const connSource = bundle.report.sources.find((source) => source.source === 'connections');
  assert.equal(connSource.status, 'error');
  assert.equal(connSource.error.includes(token), false);
  assert.ok(bundle.provenance.notes.some((note) => /connections source could not be read/.test(note)));
});

test('SW-413 installed error only affects local rows whose health record lacks enabled; malformed records stay isolated', () => {
  const records = makeHealthRecords();
  records.git = { installed: true, health: { ok: true }, checkedAt: FUTURE }; // no `enabled` flag
  const sources = fullSources({
    health: { records },
    installed: { ok: false, error: 'installed registry could not be read' },
  });
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.rows.length, 40);
  const git = rowOf(bundle, 'git');
  assert.equal(git.state, 'unknown');
  assert.equal(git.reason, 'enabled_state_missing');
  assert.equal(git.sourceIssue.source, 'installed');
  assert.equal(rowOf(bundle, 'docker').state, 'available');
  assert.equal(rowOf(bundle, 'kubernetes').state, 'configuration-required');
  assert.equal(rowOf(bundle, 'github').state, 'verified');

  const malformedRecords = makeHealthRecords({ sqlite: { health: { ok: null } } });
  const malformed = buildPluginHealthBundle(fullSources({ health: { records: malformedRecords } }), { now: NOW });
  assert.equal(malformed.report.rows.length, 40);
  assert.equal(rowOf(malformed, 'sqlite').state, 'unknown');
  assert.equal(rowOf(malformed, 'git').state, 'enabled');
  assert.equal(rowOf(malformed, 'docker').state, 'available');

  // A malformed connection record is skipped, counted, and other rows survive.
  const badRecords = fullConnections();
  badRecords.push('not-an-object', null, { providerId: 'unknown-provider', status: 'Connected' });
  const badConn = buildPluginHealthBundle(fullSources({
    connections: { connections: badRecords, providers: makeProviders() },
  }), { now: NOW });
  assert.equal(badConn.report.rows.length, 40);
  assert.equal(badConn.provenance.observed.connectionRecordsRaw, 10);
  assert.equal(badConn.provenance.observed.connectionRecordsInvalid, 2);
  assert.equal(badConn.provenance.observed.connectionRecordsIgnored, 1);
  assert.equal(rowOf(badConn, 'github').state, 'verified');
  assert.equal(rowOf(badConn, 'git').state, 'enabled');
});

// ---------------------------------------------------------------------------
// 8. Live receipts — explicit only; fixtures never count
// ---------------------------------------------------------------------------

function liveReceipt(overrides = {}) {
  return {
    id: 'receipt-synthetic-live-1',
    integrationId: 'github',
    actionId: GITHUB_ACTION,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW - 1000).toISOString(),
    evidence: 'Synthetic live action check passed in a temp fixture.',
    source: 'synthetic-live-check',
    ...overrides,
  };
}

test('SW-413 live receipts: only explicit valid live receipts count; missing receipts = Unknown/0; snapshot = 5/40', () => {
  const noReceipts = fullSources();
  delete noReceipts.receipts;
  const missing = buildPluginHealthBundle(noReceipts, { now: NOW });
  assert.equal(missing.report.summary.liveVerifiedCount, 0);
  assert.equal(missing.report.summary.acceptedLiveReceipts, 0);
  assert.equal(missing.provenance.sources.liveEvidence.status, 'missing');
  for (const row of missing.report.rows) {
    assert.equal(row.liveVerification.status, 'unknown');
    assert.equal(row.liveVerification.verified, false);
  }
  // Account/identity Verified does not imply live verification.
  assert.equal(rowOf(missing, 'github').state, 'verified');
  assert.equal(rowOf(missing, 'github').liveVerification.verified, false);

  const empty = buildPluginHealthBundle(fullSources({ receipts: [] }), { now: NOW });
  assert.equal(empty.report.summary.liveVerifiedCount, 0);
  assert.equal(empty.report.summary.acceptedLiveReceipts, 0);
  assert.equal(empty.provenance.sources.liveEvidence.status, 'ok');
  for (const row of empty.report.rows) assert.equal(row.liveVerification.status, 'not-verified');

  const snapshotReceipts = liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES);
  assert.equal(snapshotReceipts.length, 5);
  const baseline = buildPluginHealthBundle(fullSources({ receipts: snapshotReceipts }), { now: NOW });
  assert.equal(baseline.report.summary.liveVerifiedCount, 5);
  assert.equal(baseline.report.summary.liveVerifiedLabel, '5/40 live verified');
  assert.equal(baseline.report.summary.acceptedLiveReceipts, 5);
  assert.deepEqual(baseline.report.summary.rejectedLiveReceipts, []);
  assert.deepEqual([...baseline.report.summary.liveVerifiedIds].sort(), ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  // The live count is completely independent of the 1 verified OAuth account.
  assert.equal(baseline.report.summary.stateCounts.verified, 1);

  // Fixture / non-live / failed / undeclared-action receipts never count.
  const rejectedInputs = [
    [liveReceipt({ id: 'r-fixture', fixture: true }), 'fixture_never_counts'],
    [liveReceipt({ id: 'r-source-fixture', source: 'fixture-runner' }), 'fixture_never_counts'],
    [liveReceipt({ id: 'r-kind', kind: 'snapshot' }), 'kind_not_live'],
    [liveReceipt({ id: 'r-live', live: false }), 'not_explicitly_live'],
    [liveReceipt({ id: 'r-failed', outcome: 'failed' }), 'outcome_not_passed'],
    [liveReceipt({ id: 'r-action', actionId: 'not-a-declared-action' }), 'action_not_declared'],
    [liveReceipt({ id: 'r-evidence', evidence: '   ' }), 'missing_evidence'],
    [liveReceipt({ id: 'r-date', verifiedAt: 'not-a-date' }), 'invalid_verified_at'],
  ];
  const rejectedBundle = buildPluginHealthBundle(fullSources({
    receipts: [...snapshotReceipts, ...rejectedInputs.map(([receipt]) => receipt)],
  }), { now: NOW });
  assert.equal(rejectedBundle.report.summary.liveVerifiedCount, 5);
  assert.equal(rejectedBundle.report.summary.acceptedLiveReceipts, 5);
  assert.equal(rejectedBundle.report.summary.rejectedLiveReceipts.length, rejectedInputs.length);
  const reasons = new Map(rejectedBundle.report.summary.rejectedLiveReceipts.map((entry) => [entry.receiptId, entry.reason]));
  for (const [receipt, reason] of rejectedInputs) assert.equal(reasons.get(receipt.id), reason, `${receipt.id} reason`);
  assert.equal(rowOf(rejectedBundle, 'github').liveVerification.verified, false);

  // A valid explicit live receipt is accepted and verified for its integration.
  const accepted = buildPluginHealthBundle(fullSources({
    receipts: [...snapshotReceipts, liveReceipt()],
  }), { now: NOW });
  assert.equal(accepted.report.summary.acceptedLiveReceipts, 6);
  assert.equal(accepted.report.summary.liveVerifiedCount, 6);
  assert.equal(rowOf(accepted, 'github').liveVerification.verified, true);
  assert.equal(rowOf(accepted, 'github').liveVerification.receiptId, 'receipt-synthetic-live-1');
  assert.equal(rowOf(accepted, 'github').liveVerification.actionId, GITHUB_ACTION);
});

// ---------------------------------------------------------------------------
// 9. No secrets in input, canonical, provenance or report
// ---------------------------------------------------------------------------

test('SW-413 no secrets: tokens in account/scopes/health/receipt/connection fields never reach the output', () => {
  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234'].join('');
  const scopeUserSentinel = 'scope-user-sentinel-w413';
  const sources = fullSources();

  sources.connections.connections[0] = mkConnection('github', {
    id: `conn_${token}`,
    credentialExpiresAt: FUTURE,
    account: { displayName: `Account ${token}`, username: token, subject: token },
    requestedScopes: [token, 'read'],
    grantedScopes: [token, 'read'],
    accessToken: token,
    refreshToken: token,
    scope: { userKey: scopeUserSentinel, workspaceId: 'scope-ws-sentinel-w413' },
  });
  sources.health = {
    records: makeHealthRecords({
      git: {
        enabled: true,
        installed: true,
        health: {
          ok: false,
          error: { code: 'adapter_error', message: `local probe failed with Bearer ${token}`, remedy: `Retry without ${token}` },
        },
        checkedAt: FUTURE,
      },
    }),
  };
  sources.receipts = [liveReceipt({
    id: `receipt-${token}`,
    evidence: `synthetic live check with ${token}`,
    source: `manual-${token}`,
  })];

  const mapped = mapPluginHealthInput(sources, { now: NOW });
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  const serialized = JSON.stringify(bundle);
  const inputSerialized = JSON.stringify(mapped.input);

  for (const surface of [inputSerialized, JSON.stringify(mapped), serialized]) {
    assert.equal(surface.includes(token), false, 'credential-shaped sentinel must not be present');
    assert.equal(surface.includes(scopeUserSentinel), false, 'raw record scope must not be copied');
  }
  assert.equal(inputSerialized.includes('accessToken'), false, 'raw credential field names must not be mirrored');
  assert.equal(inputSerialized.includes('refreshToken'), false, 'raw credential field names must not be mirrored');
  assert.equal(serialized.includes('[redacted]'), true, 'redaction marker present in the output');
  assert.equal(rowOf(bundle, 'git').health.message.includes('[redacted]'), true);
  assert.equal(rowOf(bundle, 'git').account, null);
  assert.equal(rowOf(bundle, 'github').state, 'verified');
  assert.equal(rowOf(bundle, 'github').liveVerification.verified, true);
  assert.equal(redactSecrets(token), '[redacted]');

  const malformedSources = fullSources({
    connections: { ok: false, error: `Bearer ${token} at https://provider.invalid/callback?code=${token}` },
  });
  const malformed = JSON.stringify(buildPluginHealthBundle(malformedSources, { now: NOW }));
  assert.equal(malformed.includes(token), false);
  assert.equal(malformed.includes('[redacted]'), true);
  assert.equal(malformed.includes('link details omitted'), true);
});

// ---------------------------------------------------------------------------
// 10. Read-only source hygiene / wired-through-helper state
// ---------------------------------------------------------------------------

test('SW-413/SW-521 adapter stays a pure seam: wired through v7PluginHealthWiring, no direct app/v3-client import, no network or write calls', () => {
  const adapterPath = fileURLToPath(new URL('../src/pluginHealthAdapter.js', import.meta.url));
  const appPath = fileURLToPath(new URL('../src/app.js', import.meta.url));
  const clientPath = fileURLToPath(new URL('../src/v3-client.js', import.meta.url));
  const adapter = readFileSync(adapterPath, 'utf8');
  const app = readFileSync(appPath, 'utf8');
  const client = readFileSync(clientPath, 'utf8');

  assert.equal(app.includes('pluginHealthAdapter'), false, 'app.js must not import the adapter directly');
  assert.equal(app.includes("from './v7PluginHealthWiring.js'"), true, 'app.js wires the owner plugin health route through the helper');
  assert.equal(app.includes('/api/v1/plugins/health'), false, 'the path literal stays in the route/helper modules, not app.js');
  assert.equal(client.includes('pluginHealthAdapter'), false, 'v3-client must not import the adapter yet');

  assert.equal(/from ['"](node:)?(http|https|net|tls|dgram|child_process|worker_threads)['"]/.test(adapter), false);
  assert.equal(/\bfetch\s*\(/.test(adapter), false, 'no fetch call');
  assert.equal(/writeFileSync|appendFileSync|renameSync|unlinkSync|rmSync|mkdirSync/.test(adapter), false, 'no filesystem write');
  assert.equal(/DatabaseSync\(dbPath, \{ readOnly: true \}\)/.test(adapter), true, 'SQLite is opened read-only');
  assert.equal(/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO|CREATE\s+TABLE)\b/i.test(adapter), false, 'no mutating SQL');
  assert.equal(/\.run\s*\(/.test(adapter), false, 'no prepared statement execution');
  assert.equal(/authorization|authz/i.test(adapter), true, 'header/limitations document that the route owns authz');
  assert.equal(/scope:\s*options\.scope|scope \/ authorization/i.test(adapter), true);

  // The server-side adapter makes no authorization claim of its own.
  const bundle = buildPluginHealthBundle(fullSources(), { now: NOW });
  assert.equal('authorized' in bundle, false);
  assert.equal('authorized' in bundle.report, false);
  assert.equal('principal' in bundle.provenance, false);
  assert.equal(Object.keys(bundle).includes('authz'), false);
});

test('SW-413 loader validation: typed errors for bad paths/options and flatten bad input', () => {
  typedError(() => loadPluginHealthSources(null), 'plugin_health/invalid_options');
  typedError(() => loadPluginHealthSources({ dataDir: '' }), 'plugin_health/invalid_data_dir');
  typedError(() => loadPluginHealthSources({ connectionStorePath: 5 }), 'plugin_health/invalid_connection_store_path');
  typedError(() => loadPluginHealthSources({ dbPath: '' }), 'plugin_health/invalid_db_path');
  typedError(() => flattenPersistedConnectionStore({ scopes: 'nope' }, { scope: 'bad' }), 'plugin_health/invalid_scope');

  const bad = flattenPersistedConnectionStore('not-an-object');
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'store_invalid');
  const failedRead = flattenPersistedConnectionStore({ ok: false, code: 'store_corrupt' });
  assert.equal(failedRead.ok, false);
  assert.equal(failedRead.error.code, 'store_corrupt');
  const noScopes = flattenPersistedConnectionStore({ version: 1 });
  assert.equal(noScopes.ok, false);
  assert.equal(noScopes.error.code, 'store_invalid_format');

  typedError(() => assessPluginHealthReadOnly({}), 'plugin_health/missing_now');
  typedError(() => assessPluginHealthReadOnly({ now: 'not-a-date' }), 'plugin_health/invalid_now');
});

// ---------------------------------------------------------------------------
// 11. Sources envelope: providers missing -> OAuth rows Unknown, never Available
// ---------------------------------------------------------------------------

test('SW-413 providers snapshot absence is Unknown (not configuration-required) for OAuth flows; provider configured:true remains Available', () => {
  const noProviders = fullSources();
  noProviders.connections = { connections: [] };
  const unknownBundle = buildPluginHealthBundle(noProviders, { now: NOW });
  assert.equal(unknownBundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) {
    assert.equal(rowOf(unknownBundle, id).state, 'unknown', `${id}: missing provider config fact is Unknown`);
    assert.equal(rowOf(unknownBundle, id).reason, 'provider_configuration_unknown');
  }
  assert.equal(unknownBundle.provenance.sources.connections.status, 'ok');

  const configured = fullSources();
  configured.connections = { connections: [], providers: makeProviders() };
  const availableBundle = buildPluginHealthBundle(configured, { now: NOW });
  assert.equal(rowOf(availableBundle, 'github').state, 'available');
  assert.equal(rowOf(availableBundle, 'github').reason, 'oauth_flow_configured');
  assert.equal(rowOf(availableBundle, 'onedrive').state, 'configuration-required');
  assert.equal(rowOf(availableBundle, 'onedrive').reason, 'provider_not_configured');
  for (const id of PROVIDER_IDS) assert.notEqual(rowOf(availableBundle, id).state, 'verified');

  // Disconnected persisted record + configured provider -> Available (no active account).
  const disconnected = buildPluginHealthBundle({
    catalog: CATALOG_ENTRIES,
    connections: {
      connections: [mkConnection('github', { status: 'Disconnected' })],
      providers: [{ providerId: 'github', configured: true }],
    },
  }, { now: NOW });
  assert.equal(rowOf(disconnected, 'github').state, 'available');
  assert.equal(canonicalOf(disconnected, 'github').state, 'available');
  assert.equal(canonicalOf(disconnected, 'github').reason, 'provider_configured_no_account');
});
