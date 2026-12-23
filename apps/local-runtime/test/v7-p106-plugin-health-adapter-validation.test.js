// V7.1 / V10 P1-06 — SW-419/P1-06/R05 INDEPENDENT validation of the read-only plugin health adapter.
//
// VALIDATION ONLY: no source edits. This file exercises the real adapter at
// base d12e41fa with temp SQLite / temp dataDir / a temp plugin-connections.json
// and synthetic fixtures only. No app server, vendor credential, owner data,
// network call or child process is involved.
//
// Findings F1-F6 and gaps G1-G4 are recorded in
// docs/implementation/workstreams/v7-p106-plugin-health-adapter-validation.md
// and reports/evidence/v7-p106-plugin-health-adapter-validation-2026-12-23.json.
// SW-427 fixed F1-F6; the "finding Fn" tests below now assert the FIXED
// behaviour of apps/local-runtime/src/pluginHealthAdapter.js (SW-427 notes in
// docs/implementation/workstreams/v7-p106-plugin-health-adapter-fixes.md).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, constants as SQLITE } from 'node:sqlite';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME,
  CONNECTION_STORE_FORMAT,
  CONNECTION_STORE_VERSION,
  writeConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  evaluatePluginHealth,
  liveReceiptsFromCatalogSnapshot,
} from '../../../packages/shall-product/src/pluginHealth.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import {
  PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_LIMITATIONS,
  PLUGIN_HEALTH_ADAPTER_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_VERSION,
  PluginHealthAdapterError,
  assessPluginHealthReadOnly,
  buildPluginHealthBundle,
  loadPluginHealthSources,
  mapPluginHealthInput,
  pluginImplementationRecords,
} from '../src/pluginHealthAdapter.js';

const ADAPTER_PATH = fileURLToPath(new URL('../src/pluginHealthAdapter.js', import.meta.url));
const APP_PATH = fileURLToPath(new URL('../src/app.js', import.meta.url));
const CLIENT_PATH = fileURLToPath(new URL('../src/v3-client.js', import.meta.url));

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const FUTURE = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(NOW - 60 * 60 * 1000).toISOString();
const OWNER = 'synthetic-owner-w419';
const WORKSPACE = 'synthetic-workspace-w419';
const PROVIDER_IDS = Object.keys(PROVIDER_FLOW_CONFIGS);
const LOCAL_ID_LIST = [...LOCAL_IDS];
const CATALOG_IDS = CATALOG_ENTRIES.map((entry) => entry.id);
const CATALOG_BY_ID = new Map(CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
const GITHUB_ENTRY = CATALOG_BY_ID.get('github');
const GITHUB_ACTION = GITHUB_ENTRY.actions[0].id;

// ---------------------------------------------------------------------------
// Synthetic fixture builders (temp SQLite, temp dataDir, synthetic records)
// ---------------------------------------------------------------------------

function mkConnection(providerId, overrides = {}) {
  return {
    id: `conn_${providerId}_synthetic_w419`,
    providerId,
    providerName: `${providerId} synthetic provider`,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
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
    account: { displayName: `${providerId} synthetic account`, username: `${providerId}_synthetic` },
    ...overrides,
  };
}

function makeProviders(overrides = {}) {
  return PROVIDER_IDS.map((providerId) => ({
    providerId,
    configured: providerId !== 'onedrive',
    ...(overrides[providerId] ?? {}),
  }));
}

/** Local adapter health records: git/docker only; enabled comes from the SQLite registry. */
function localHealthSource() {
  return {
    records: {
      git: { installed: true, health: { ok: true }, checkedAt: NOW_ISO },
      docker: { installed: true, health: { ok: true }, checkedAt: NOW_ISO },
    },
  };
}

function scopeEntry(providerId, connections, { userKey = OWNER, workspaceId = WORKSPACE } = {}) {
  return {
    userKey,
    workspaceId,
    providerId,
    state: { version: 1, connections, defaults: [], audit: [], attempts: [] },
  };
}

function writeStore(dir, scopes) {
  const storePath = join(dir, CONNECTION_STORE_FILENAME);
  writeConnectionStoreFile(storePath, {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: NOW_ISO,
    scopes,
    attempts: [],
  });
  return storePath;
}

function createPluginDb(dbPath, rows) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE plugins (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0)');
    const insert = db.prepare('INSERT INTO plugins (id, enabled) VALUES (?, ?)');
    for (const [id, enabled] of rows) insert.run(id, enabled);
  } finally {
    db.close();
  }
}

function tempRuntime(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w419-adapter-validation-'));
  t.after(() => {
    try { chmodSync(dir, 0o755); } catch { /* no-op */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath: join(dir, 'runtime.sqlite'), storePath: join(dir, CONNECTION_STORE_FILENAME) };
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function directorySnapshot(dir) {
  const names = readdirSync(dir).sort();
  return {
    names,
    hashes: Object.fromEntries(names.map((name) => [name, sha256File(join(dir, name))])),
    modes: Object.fromEntries(names.map((name) => [name, statSync(join(dir, name)).mode])),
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

function typedError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PluginHealthAdapterError, `expected PluginHealthAdapterError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function liveReceipt(overrides = {}) {
  return {
    id: 'receipt-w419-live-1',
    integrationId: 'github',
    actionId: GITHUB_ACTION,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW - 1000).toISOString(),
    evidence: 'Synthetic explicit live receipt supplied by the validation fixture.',
    source: 'w419-validation',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The main temp runtime fixture: 7 persisted providers + provider snapshot
// ---------------------------------------------------------------------------

const MAIN_CONNECTION_CASES = [
  ['github', {}],
  ['gitlab', { credentialExpiresAt: 'not-a-timestamp' }],
  ['gmail', { credentialExpiresAt: PAST }],
  ['slack', { revoked: true }],
  ['dropbox', { needsReconnect: true }],
  ['google-drive', { credentialExpiresAt: null }],
  ['linear', { identityVerified: false, identityVerifiedAt: null }],
];

// canonical state/reason from derivePluginConnectionState(record, {now, providerConfigured:true})
// and the health row state/reason the adapter produces after the SW-427 fixes
// (unknown rows now carry the precise canonical reason).
const MAIN_EXPECTED = {
  github: { canonical: 'verified', canonicalReason: 'identity_verified', row: 'verified', rowReason: 'identity_verified' },
  gitlab: { canonical: 'unknown', canonicalReason: 'credential_expiry_invalid', row: 'unknown', rowReason: 'credential_expiry_invalid' },
  gmail: { canonical: 'expired', canonicalReason: 'credential_expired', row: 'expired', rowReason: 'credential_expired' },
  slack: { canonical: 'revoked', canonicalReason: 'credential_revoked', row: 'expired', rowReason: 'credential_revoked' },
  dropbox: { canonical: 'reauth_required', canonicalReason: 'reconnect_required', row: 'expired', rowReason: 'reconnect_required' },
  'google-drive': { canonical: 'unknown', canonicalReason: 'credential_expiry_missing', row: 'unknown', rowReason: 'credential_expiry_missing' },
  linear: { canonical: 'available', canonicalReason: 'identity_not_verified', row: 'connected', rowReason: 'identity_not_verified' },
  onedrive: { canonical: 'config_required', canonicalReason: 'provider_not_configured', row: 'configuration-required', rowReason: 'provider_not_configured' },
};

function writeMainRuntime(dir, dbPath, { records = null } = {}) {
  const scopes = MAIN_CONNECTION_CASES.map(([providerId, overrides]) => {
    const record = records?.[providerId] ?? mkConnection(providerId, overrides);
    return scopeEntry(providerId, [record]);
  });
  writeStore(dir, scopes);
  // git enabled=1, docker enabled=0, sqlite enabled=1, plus one non-catalog id.
  createPluginDb(dbPath, [['git', 1], ['docker', 0], ['sqlite', 1], ['synthetic-not-in-catalog', 1]]);
}

function mainOptions(dir, dbPath, extra = {}) {
  return {
    dbPath,
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    health: localHealthSource(),
    providers: makeProviders(),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. Real catalog / implementation mapping / read-only contract surface
// ---------------------------------------------------------------------------

test('SW-419 validation: real catalog 40 rows, implementation 7/8/25, frozen read-only bundle and provenance', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  writeMainRuntime(dir, dbPath);

  const bundle = assessPluginHealthReadOnly(mainOptions(dir, dbPath, { now: NOW }));

  assert.equal(bundle.schema, PLUGIN_HEALTH_ADAPTER_SCHEMA);
  assert.equal(bundle.version, PLUGIN_HEALTH_ADAPTER_VERSION);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.canonical.schema, PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.report), true);
  assert.equal(Object.isFrozen(bundle.report.rows[0]), true);
  assert.equal(Object.isFrozen(PLUGIN_HEALTH_ADAPTER_LIMITATIONS), true);
  assert.ok(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.some((line) => /no wall clock|No wall clock/.test(line)));
  assert.ok(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.some((line) => /authorization|authz/i.test(line)));

  assert.equal(CATALOG_ENTRIES.length, 40);
  const byImplementation = pluginImplementationRecords(CATALOG_ENTRIES);
  const kindCounts = { 'local-adapter': 0, 'oauth-flow': 0, 'credential-gated': 0 };
  for (const value of Object.values(byImplementation)) kindCounts[value.kind] += 1;
  assert.deepEqual(kindCounts, { 'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25 });
  assert.equal(Object.keys(byImplementation).length, 40);

  assert.equal(bundle.report.kind, 'shall.plugin-health');
  assert.equal(bundle.report.catalogCount, 40);
  assert.equal(bundle.report.rows.length, 40);
  assert.deepEqual(bundle.report.rows.map((row) => row.id), CATALOG_IDS, 'row order must be the real catalog order');
  assert.equal(bundle.report.summary.total, 40);
  assert.equal(bundle.report.summary.invalidCatalogEntries, 0);
  assert.deepEqual(bundle.report.summary.implementationCounts, {
    'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
    declared: 0, 'not-implemented': 0, unknown: 0,
  });
  assert.deepEqual(bundle.report.summary.waveCounts, [8, 9, 4, 19]);
  for (const row of bundle.report.rows) {
    assert.equal(row.implementation.kind, byImplementation[row.id].kind, `${row.id}: implementation parity`);
  }

  assert.equal(bundle.provenance.schema, 'shall.pluginHealthAdapter.provenance.v1');
  assert.equal(bundle.provenance.asOf, NOW_ISO);
  assert.equal(bundle.provenance.catalogCount, 40);
  assert.equal(bundle.provenance.sources.catalog, undefined);
  assert.equal(bundle.provenance.sources.health.status, 'ok');
  assert.equal(bundle.provenance.sources.installed.status, 'ok');
  assert.equal(bundle.provenance.sources.connections.status, 'ok');
  assert.equal(bundle.provenance.sources.implementation.status, 'ok');
  assert.equal(bundle.provenance.sources.operations.status, 'missing');
  assert.equal(bundle.provenance.observed.catalogEntries, 40);
  assert.equal(bundle.provenance.observed.installedPlugins, 4, 'SQLite SELECT returned 4 registry rows (one not in catalog)');
  assert.equal(bundle.provenance.observed.connectionRecordsRaw, 7);
  assert.equal(bundle.provenance.observed.selectedConnections, 7);
  assert.equal(bundle.provenance.observed.providers, 8);
});

// ---------------------------------------------------------------------------
// 2. Temp SQLite + temp dataDir + temp plugin-connections.json: canonical truth
// ---------------------------------------------------------------------------

test('SW-419 validation: connections with invalid/expired/revoked/reauth/no-expiry never become Verified; valid verified only for the positive control', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  writeMainRuntime(dir, dbPath);

  const sources = loadPluginHealthSources(mainOptions(dir, dbPath));
  const bundle = buildPluginHealthBundle(sources, { now: NOW });

  assert.equal(sources.observed.sqliteRead, true);
  assert.equal(sources.observed.installedSource, 'sqlite');
  assert.equal(sources.observed.connectionStoreRead, true);
  assert.equal(sources.observed.connectionStoreExists, true);
  assert.deepEqual(sources.observed.connectionStoreScope, { userKey: OWNER, workspaceId: WORKSPACE });
  assert.equal(sources.observed.connectionsSource, 'store');

  const installed = sources.installed.plugins;
  assert.deepEqual(installed, [
    { id: 'docker', enabled: false, installed: true },
    { id: 'git', enabled: true, installed: true },
    { id: 'sqlite', enabled: true, installed: true },
    { id: 'synthetic-not-in-catalog', enabled: true, installed: true },
  ]);
  assert.equal(sources.connections.length, 7);
  assert.equal(bundle.canonical.providers.length, 8);

  for (const [providerId, expected] of Object.entries(MAIN_EXPECTED)) {
    const canonical = canonicalOf(bundle, providerId);
    const row = rowOf(bundle, providerId);
    assert.equal(canonical.state, expected.canonical, `${providerId}: canonical state`);
    assert.equal(canonical.reason, expected.canonicalReason, `${providerId}: canonical reason`);
    assert.equal(row.state, expected.row, `${providerId}: row state`);
    assert.equal(row.reason, expected.rowReason, `${providerId}: row reason`);
    assert.equal(row.connectionCount, providerId === 'onedrive' ? 0 : 1, `${providerId}: mapped record count`);

    const caseEntry = MAIN_CONNECTION_CASES.find(([id]) => id === providerId);
    const chosen = caseEntry ? mkConnection(providerId, caseEntry[1]) : null;
    const independent = derivePluginConnectionState(chosen, {
      now: NOW,
      providerConfigured: providerId !== 'onedrive',
    });
    assert.deepEqual(
      {
        state: canonical.state, label: canonical.label, reason: canonical.reason, detail: canonical.detail,
        canReconnect: canonical.canReconnect, remedy: canonical.remedy, provisional: canonical.provisional,
        revoked: canonical.revoked, expiresAt: canonical.expiresAt, expiryStatus: canonical.expiryStatus,
        evaluatedAt: canonical.evaluatedAt, verifiedAt: canonical.verifiedAt, lastCheckedAt: canonical.lastCheckedAt,
      },
      independent,
      `${providerId}: adapter canonical entry must equal an independent derivePluginConnectionState call`,
    );
  }

  // The core honesty invariant: no row is Verified unless its canonical state is Verified.
  const canonicalStates = new Map(bundle.canonical.providers.map((entry) => [entry.providerId, entry.state]));
  for (const row of bundle.report.rows) {
    if (row.state === 'verified') {
      assert.equal(canonicalStates.get(row.id), 'verified', `${row.id}: Verified row requires canonical verified`);
    }
    if (canonicalStates.has(row.id) && canonicalStates.get(row.id) !== 'verified') {
      assert.notEqual(row.state, 'verified', `${row.id}: non-verified canonical state must never render Verified`);
    }
  }
  for (const negative of ['gitlab', 'gmail', 'slack', 'dropbox', 'google-drive', 'linear']) {
    assert.notEqual(canonicalOf(bundle, negative).state, 'verified', `${negative}: negative case must not be canonical verified`);
    assert.notEqual(rowOf(bundle, negative).state, 'verified', `${negative}: negative case must not be row Verified`);
    assert.equal(rowOf(bundle, negative).liveVerification.verified, false, `${negative}: no receipt => never live verified`);
  }
  assert.equal(canonicalOf(bundle, 'slack').revoked, true);
  assert.equal(rowOf(bundle, 'slack').credential.revoked, true);
  assert.equal(canonicalOf(bundle, 'google-drive').provisional, true);
  assert.equal(canonicalOf(bundle, 'github').state, 'verified');

  // Local rows: installed registry (SQLite) supplies enabled where the health record has none.
  assert.equal(rowOf(bundle, 'git').state, 'enabled');
  assert.deepEqual(rowOf(bundle, 'git').installed, { installed: true, enabled: true });
  assert.equal(rowOf(bundle, 'docker').state, 'available');
  assert.deepEqual(rowOf(bundle, 'docker').installed, { installed: true, enabled: false });
  assert.equal(rowOf(bundle, 'sqlite').state, 'unknown');
  assert.equal(rowOf(bundle, 'sqlite').reason, 'health_record_missing');
  assert.deepEqual(rowOf(bundle, 'sqlite').installed, { installed: true, enabled: true });
  for (const id of ['playwright', 'kubernetes', 'blender', 'ollama']) {
    assert.equal(rowOf(bundle, id).state, 'unknown', `${id}: no health record => Unknown`);
  }

  assert.deepEqual(bundle.report.summary.stateCounts, {
    available: 1, enabled: 1, connected: 1, verified: 1, limited: 0,
    expired: 3, 'configuration-required': 26, unavailable: 0, unknown: 7,
  });
  assert.equal(Object.values(bundle.report.summary.stateCounts).reduce((a, b) => a + b, 0), 40);
  assert.deepEqual(bundle.provenance.observed.canonicalStates, {
    verified: 1, unknown: 2, expired: 1, revoked: 1, reauth_required: 1, available: 1, config_required: 1,
  });
  assert.equal(bundle.provenance.sources.connections.connections, 7);
  assert.equal(bundle.provenance.sources.connections.providers, 8);
  assert.equal(bundle.provenance.sources.connections.rawRecords, 7);
});

// ---------------------------------------------------------------------------
// 3. Read-only proof: SQLite authorizer + spy, immutable bytes, no sidecars,
//    os-level read-only directory/file.
// ---------------------------------------------------------------------------

test('SW-419 validation: read-only SQLite query and files — authorizer allows only SELECT/READ, bytes/listings/modes unchanged, no sidecars', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  writeMainRuntime(dir, dbPath);

  const before = directorySnapshot(dir);
  assert.deepEqual(before.names, [CONNECTION_STORE_FILENAME, 'runtime.sqlite']);

  const handle = new DatabaseSync(dbPath, { readOnly: true });
  const actions = [];
  const statements = [];
  let sources;
  try {
    handle.setAuthorizer((actionCode, table, column) => {
      actions.push([actionCode, table, column]);
      if (actionCode === SQLITE.SQLITE_SELECT || actionCode === SQLITE.SQLITE_READ || actionCode === SQLITE.SQLITE_FUNCTION) {
        return SQLITE.SQLITE_OK;
      }
      return SQLITE.SQLITE_DENY;
    });
    const spy = {
      prepare(sql) {
        statements.push(sql);
        assert.match(sql, /^\s*SELECT\b/i, `adapter may only prepare SELECT statements, got: ${sql}`);
        return handle.prepare(sql);
      },
    };
    sources = loadPluginHealthSources(mainOptions(dir, dbPath, { db: spy }));
    assert.equal(statements.length, 1);
    assert.equal(
      statements[0].replace(/\s+/g, ' ').trim(),
      'SELECT id, enabled FROM plugins ORDER BY id',
    );
    assert.ok(actions.length >= 2);
    for (const [code] of actions) {
      assert.ok([SQLITE.SQLITE_SELECT, SQLITE.SQLITE_READ, SQLITE.SQLITE_FUNCTION].includes(code), `unexpected sqlite action ${code}`);
    }
    // The authorizer really denies writes on this handle.
    assert.throws(() => handle.exec('UPDATE plugins SET enabled = 0'), /not authorized/);
  } finally {
    handle.close();
  }
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(rowOf(bundle, 'git').state, 'enabled');
  assert.equal(rowOf(bundle, 'git').installed.enabled, true);
  assert.equal(rowOf(bundle, 'github').state, 'verified');
  assert.equal(bundle.report.rows.length, 40);

  // Now prove the default dbPath path (new DatabaseSync(dbPath, {readOnly:true}))
  // works with the file and its directory made OS-level read-only.
  chmodSync(dbPath, 0o444);
  chmodSync(join(dir, CONNECTION_STORE_FILENAME), 0o444);
  chmodSync(dir, 0o555);
  let direct;
  try {
    direct = assessPluginHealthReadOnly(mainOptions(dir, dbPath, { now: NOW }));
  } finally {
    chmodSync(dir, 0o755);
    for (const [name, mode] of Object.entries(before.modes)) chmodSync(join(dir, name), mode & 0o777);
  }
  assert.equal(direct.report.rows.length, 40);
  assert.equal(rowOf(direct, 'github').state, 'verified');
  assert.equal(rowOf(direct, 'git').state, 'enabled');

  const after = directorySnapshot(dir);
  assert.deepEqual(after.names, before.names, 'no sqlite journal/wal/shm/additional file may be created');
  assert.deepEqual(after.hashes, before.hashes, 'SQLite and plugin-connections.json bytes must be unchanged');
  assert.deepEqual(after.modes, before.modes, 'file modes must be unchanged');
  assert.equal(existsSync(join(dir, `${CONNECTION_STORE_FILENAME}.tmp`)), false);
});

// ---------------------------------------------------------------------------
// 4. Receipts: missing => 0/40 Unknown; fixture never counts; explicit valid accepted.
// ---------------------------------------------------------------------------

test('SW-419 validation: no receipts => live 0/40 source missing; fixture/non-live receipts never count; explicit valid receipt accepted', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  writeMainRuntime(dir, dbPath);
  const base = mainOptions(dir, dbPath);

  const sourcesNoReceipts = loadPluginHealthSources(base);
  assert.equal(sourcesNoReceipts.receipts, undefined, 'receipts are never defaulted');
  const mappedNo = mapPluginHealthInput(sourcesNoReceipts, { now: NOW });
  assert.equal(mappedNo.input.liveEvidence, undefined);
  assert.equal(mappedNo.provenance.sources.liveEvidence.status, 'missing');
  assert.equal(mappedNo.provenance.observed.receipts, null);
  assert.ok(mappedNo.provenance.notes.some((note) => /No live-evidence receipts/.test(note)));

  const noReceipts = assessPluginHealthReadOnly({ ...base, now: NOW });
  assert.equal(noReceipts.report.summary.liveVerifiedCount, 0);
  assert.equal(noReceipts.report.summary.liveVerifiedTotal, 40);
  assert.equal(noReceipts.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(noReceipts.report.summary.acceptedLiveReceipts, 0);
  assert.equal(noReceipts.provenance.sources.liveEvidence.status, 'missing');
  for (const row of noReceipts.report.rows) {
    assert.equal(row.liveVerification.status, 'unknown');
    assert.equal(row.liveVerification.verified, false);
    assert.equal(row.liveVerification.receiptCount, 0);
  }
  // The positive control connection is Verified by identity, yet live is still 0/40.
  assert.equal(rowOf(noReceipts, 'github').state, 'verified');
  assert.equal(rowOf(noReceipts, 'github').liveVerification.verified, false);

  // Explicit fixture / simulated / mock / non-live receipts never count.
  const gitReceipt = (overrides = {}) => liveReceipt({ integrationId: 'git', actionId: 'status', ...overrides });
  const fixtureReceipts = [
    gitReceipt({ id: 'r-w419-fixture-flag', fixture: true }),
    gitReceipt({ id: 'r-w419-simulated-flag', simulated: true }),
    gitReceipt({ id: 'r-w419-mock-flag', mock: true }),
    gitReceipt({ id: 'r-w419-fixture-source', source: 'fixture-runner' }),
    gitReceipt({ id: 'r-w419-simulated-source', source: 'simulated-live-check' }),
    gitReceipt({ id: 'r-w419-kind-not-live', kind: 'snapshot' }),
    gitReceipt({ id: 'r-w419-not-explicitly-live', live: false }),
    gitReceipt({ id: 'r-w419-outcome-failed', outcome: 'failed' }),
    gitReceipt({ id: 'r-w419-undeclared-action', actionId: 'not-a-declared-action' }),
    gitReceipt({ id: 'r-w419-empty-evidence', evidence: '   ' }),
    gitReceipt({ id: 'r-w419-invalid-date', verifiedAt: 'not-a-date' }),
  ];
  const fixtureOnly = buildPluginHealthBundle({
    catalog: CATALOG_ENTRIES,
    connections: { connections: [], providers: makeProviders() },
    receipts: fixtureReceipts,
  }, { now: NOW });
  assert.equal(fixtureOnly.report.summary.liveVerifiedCount, 0);
  assert.equal(fixtureOnly.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(fixtureOnly.report.summary.acceptedLiveReceipts, 0);
  assert.equal(fixtureOnly.report.summary.rejectedLiveReceipts.length, fixtureReceipts.length);
  for (const row of fixtureOnly.report.rows) assert.equal(row.liveVerification.verified, false);
  assert.equal(rowOf(fixtureOnly, 'git').liveVerification.status, 'not-verified');

  // Mixed fixture + one explicit valid receipt: only the valid one is accepted.
  const withValid = assessPluginHealthReadOnly({
    ...base,
    receipts: [...fixtureReceipts, liveReceipt()],
    now: NOW,
  });
  assert.equal(withValid.report.summary.liveVerifiedCount, 1);
  assert.equal(withValid.report.summary.liveVerifiedLabel, '1/40 live verified');
  assert.equal(withValid.report.summary.acceptedLiveReceipts, 1);
  assert.equal(withValid.report.summary.rejectedLiveReceipts.length, fixtureReceipts.length);
  const rejectedReasons = new Map(withValid.report.summary.rejectedLiveReceipts.map((item) => [item.receiptId, item.reason]));
  assert.equal(rejectedReasons.get('r-w419-fixture-flag'), 'fixture_never_counts');
  assert.equal(rejectedReasons.get('r-w419-simulated-flag'), 'fixture_never_counts');
  assert.equal(rejectedReasons.get('r-w419-mock-flag'), 'fixture_never_counts');
  assert.equal(rejectedReasons.get('r-w419-fixture-source'), 'fixture_never_counts');
  assert.equal(rejectedReasons.get('r-w419-kind-not-live'), 'kind_not_live');
  assert.equal(rejectedReasons.get('r-w419-not-explicitly-live'), 'not_explicitly_live');
  assert.equal(rejectedReasons.get('r-w419-outcome-failed'), 'outcome_not_passed');
  assert.equal(rejectedReasons.get('r-w419-undeclared-action'), 'action_not_declared');
  assert.equal(rejectedReasons.get('r-w419-empty-evidence'), 'missing_evidence');
  assert.equal(rejectedReasons.get('r-w419-invalid-date'), 'invalid_verified_at');
  assert.equal(rowOf(withValid, 'github').liveVerification.verified, true);
  assert.equal(rowOf(withValid, 'github').liveVerification.receiptId, 'receipt-w419-live-1');
  assert.equal(rowOf(withValid, 'github').liveVerification.actionId, GITHUB_ACTION);
  assert.equal(rowOf(withValid, 'github').liveVerification.status, 'verified');
  assert.equal(rowOf(withValid, 'github').state, 'verified');
  assert.equal(withValid.report.summary.liveVerifiedCount, 1, 'connection Verified must not be added to live count');
});

test('SW-419 validation: empty receipt list is an ok source with 0/40; dated catalog snapshot baseline is exactly 5/40', (t) => {
  const empty = buildPluginHealthBundle({ receipts: [] }, { now: NOW });
  assert.equal(empty.report.summary.liveVerifiedCount, 0);
  assert.equal(empty.report.summary.acceptedLiveReceipts, 0);
  assert.equal(empty.provenance.sources.liveEvidence.status, 'ok');
  for (const row of empty.report.rows) assert.equal(row.liveVerification.status, 'not-verified');

  const snapshot = liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES);
  assert.equal(snapshot.length, 5);
  const baseline = buildPluginHealthBundle({ receipts: snapshot }, { now: NOW });
  assert.equal(baseline.report.summary.liveVerifiedCount, 5);
  assert.equal(baseline.report.summary.liveVerifiedLabel, '5/40 live verified');
  assert.deepEqual([...baseline.report.summary.liveVerifiedIds].sort(), ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  assert.deepEqual(baseline.report.summary.rejectedLiveReceipts, []);
  // Catalog snapshot does not imply a connected account.
  assert.equal(rowOf(baseline, 'github').state, 'unknown');
  assert.equal(rowOf(baseline, 'github').liveVerification.status, 'not-verified');
});

// ---------------------------------------------------------------------------
// 5. Redaction: runtime-assembled secret markers never reach the bundle.
// ---------------------------------------------------------------------------

test('SW-419 validation: secret-shaped markers in account/connection/scopes/health/receipts are absent from mapped input, canonical, provenance and report', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz419'].join('');
  const refreshMarker = 'W419-REFRESH-TOKEN-MARKER-9f3a2c';
  const ownerMarker = 'w419-owner-marker-6b7d';
  const workspaceMarker = 'w419-workspace-marker-8e1f';
  const record = mkConnection('github', {
    id: `conn_${token}`,
    scope: { userKey: ownerMarker, workspaceId: workspaceMarker },
    credentialExpiresAt: FUTURE,
    account: { displayName: `Synthetic Account ${token}`, username: refreshMarker, email: refreshMarker, subject: token },
    requestedScopes: [token, 'read'],
    grantedScopes: [token, 'read'],
    missingScopes: [],
    accessToken: token,
    refreshToken: refreshMarker,
    clientSecret: refreshMarker,
    config: { token, refreshMarker },
  });
  writeStore(dir, [scopeEntry('github', [record], { userKey: ownerMarker, workspaceId: workspaceMarker })]);
  createPluginDb(dbPath, [['git', 1]]);
  const options = {
    dbPath,
    dataDir: dir,
    scope: { userKey: ownerMarker, workspaceId: workspaceMarker },
    health: {
      records: {
        git: {
          installed: true,
          enabled: true,
          health: {
            ok: false,
            error: {
              code: 'adapter_error',
              message: `local probe failed with Bearer ${token}`,
              remedy: `Retry after removing ${refreshMarker}`,
            },
          },
          checkedAt: NOW_ISO,
        },
      },
    },
    receipts: [liveReceipt({
      id: `receipt-${token}`,
      evidence: `explicit live receipt evidence ${token}`,
      source: `manual-${refreshMarker}`,
    })],
    now: NOW,
  };

  const sources = loadPluginHealthSources(options);
  const mapped = mapPluginHealthInput(sources, { now: NOW });
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  const serializedMapped = JSON.stringify(mapped);
  const serializedInput = JSON.stringify(mapped.input);
  const serializedBundle = JSON.stringify(bundle);
  const serializedProvenance = JSON.stringify(bundle.provenance);

  for (const [name, surface] of [['mapped', serializedMapped], ['input', serializedInput], ['bundle', serializedBundle], ['provenance', serializedProvenance]]) {
    for (const marker of [token, refreshMarker, ownerMarker, workspaceMarker]) {
      assert.equal(surface.includes(marker), false, `${name} must not contain marker ${marker}`);
    }
  }
  assert.equal(serializedInput.includes('accessToken'), false, 'raw accessToken field name must not be copied');
  assert.equal(serializedInput.includes('refreshToken'), false, 'raw refreshToken field name must not be copied');
  assert.equal(serializedInput.includes('clientSecret'), false, 'raw clientSecret field name must not be copied');
  assert.equal(serializedBundle.includes('[redacted]'), true, 'redaction marker must be visible');
  assert.equal(rowOf(bundle, 'git').health.message.includes('[redacted]'), true);
  assert.equal(rowOf(bundle, 'github').state, 'verified');
  assert.equal(rowOf(bundle, 'github').liveVerification.verified, true);
  assert.equal(rowOf(bundle, 'github').liveVerification.receiptId.includes('[redacted]'), true);
  assert.equal(rowOf(bundle, 'github').account.label.includes('[redacted]'), true);
  assert.equal(JSON.stringify(bundle.canonical).includes(token), false);
  assert.equal(JSON.stringify(bundle.canonical).includes(ownerMarker), false);
});

// ---------------------------------------------------------------------------
// 6. Injected now: required, deterministic, inclusive boundary, no ambient clock.
// ---------------------------------------------------------------------------

test('SW-419 validation: now is mandatory/validated, ISO-ms-Date are equal, output deterministic, boundary inclusive; adapter has no ambient clock', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  writeMainRuntime(dir, dbPath);
  const base = mainOptions(dir, dbPath);

  typedError(() => assessPluginHealthReadOnly({ ...base }), 'plugin_health/missing_now');
  typedError(() => assessPluginHealthReadOnly({ ...base, now: null }), 'plugin_health/missing_now');
  typedError(() => assessPluginHealthReadOnly({ ...base, now: 'not-a-date' }), 'plugin_health/invalid_now');
  typedError(() => assessPluginHealthReadOnly({ ...base, now: Number.NaN }), 'plugin_health/invalid_now');
  const sources = loadPluginHealthSources(base);
  typedError(() => mapPluginHealthInput(sources, {}), 'plugin_health/missing_now');
  typedError(() => buildPluginHealthBundle(sources, undefined), 'plugin_health/missing_now');
  typedError(() => buildPluginHealthBundle(sources, { now: 'garbage' }), 'plugin_health/invalid_now');
  typedError(() => mapPluginHealthInput(sources, null), 'plugin_health/invalid_options');

  const viaMs = assessPluginHealthReadOnly({ ...base, now: NOW });
  const viaIso = assessPluginHealthReadOnly({ ...base, now: NOW_ISO });
  const viaDate = assessPluginHealthReadOnly({ ...base, now: new Date(NOW) });
  assert.equal(JSON.stringify(viaMs), JSON.stringify(viaIso));
  assert.equal(JSON.stringify(viaMs), JSON.stringify(viaDate));
  assert.equal(viaMs.provenance.asOf, NOW_ISO);
  assert.equal(viaMs.report.asOf, NOW_ISO);

  const mappedBefore = mapPluginHealthInput(sources, { now: NOW });
  const mappedAfter = mapPluginHealthInput(sources, { now: NOW });
  assert.equal(JSON.stringify(mappedBefore), JSON.stringify(mappedAfter), 'same sources+now must be byte-identical');

  // Expiry boundary is inclusive at explicit now: github expires exactly at FUTURE.
  const boundarySources = {
    connections: { connections: [mkConnection('github', { credentialExpiresAt: FUTURE })], providers: [{ providerId: 'github', configured: true }] },
  };
  const atBoundary = buildPluginHealthBundle(boundarySources, { now: Date.parse(FUTURE) });
  assert.equal(canonicalOf(atBoundary, 'github').state, 'expired');
  assert.equal(canonicalOf(atBoundary, 'github').reason, 'credential_expired');
  assert.equal(rowOf(atBoundary, 'github').state, 'expired');
  const oneMsBefore = buildPluginHealthBundle(boundarySources, { now: Date.parse(FUTURE) - 1 });
  assert.equal(canonicalOf(oneMsBefore, 'github').state, 'verified');
  assert.equal(rowOf(oneMsBefore, 'github').state, 'verified');

  // A later injected now flips exactly the expiry-dependent rows.
  const later = assessPluginHealthReadOnly({ ...base, now: Date.parse(FUTURE) + 60 * 60 * 1000 });
  assert.equal(later.report.summary.stateCounts.expired, 5, 'github + linear join gmail/slack/dropbox after expiry');
  assert.equal(canonicalOf(later, 'github').state, 'expired');
  assert.equal(canonicalOf(later, 'linear').state, 'expired');
  assert.equal(canonicalOf(later, 'gitlab').state, 'unknown');
  assert.equal(canonicalOf(later, 'google-drive').state, 'unknown');

  // Epoch zero is a valid explicit instant (not treated as "missing").
  const epochZero = buildPluginHealthBundle({ connections: boundarySources.connections }, { now: 0 });
  assert.equal(epochZero.provenance.asOf, '1970-01-01T00:00:00.000Z');
  assert.equal(canonicalOf(epochZero, 'github').state, 'verified', 'epoch 0 is a valid explicit now, before the 2026 expiry');
  assert.equal(canonicalOf(epochZero, 'github').expiryStatus, 'valid');

  const adapter = readFileSync(ADAPTER_PATH, 'utf8');
  assert.equal(/Date\.now/.test(adapter), false, 'adapter must not read Date.now');
  assert.equal(/new\s+Date\s*\(\s*\)/.test(adapter), false, 'adapter must not call new Date()');
  assert.equal(/performance\.now/.test(adapter), false);
  assert.equal(/Math\.random/.test(adapter), false);
  assert.equal(/setTimeout|setInterval/.test(adapter), false);
  assert.equal(/\bprocess\.env\b/.test(adapter), false);
});

// ---------------------------------------------------------------------------
// 7. No network / spawn / filesystem write; the route is wired through the helper (SW-521).
// ---------------------------------------------------------------------------

test('SW-419 validation: adapter imports no network/child-process module, makes no fetch/spawn call, has no write API or mutating SQL, and stays a pure seam after SW-521 wiring', (t) => {
  const adapter = readFileSync(ADAPTER_PATH, 'utf8');
  const specifiers = [...adapter.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(specifiers)].sort(), [
    '../../../packages/shall-plugins/src/adapters.js',
    '../../../packages/shall-plugins/src/catalog.js',
    '../../../packages/shall-plugins/src/connection-lifecycle.js',
    '../../../packages/shall-plugins/src/connection-store.js',
    '../../../packages/shall-product/src/pluginConnectionState.js',
    '../../../packages/shall-product/src/pluginHealth.js',
    'node:path',
    'node:sqlite',
  ]);
  for (const forbidden of ['http', 'https', 'net', 'tls', 'dgram', 'dns', 'child_process', 'worker_threads', 'cluster']) {
    assert.equal(specifiers.some((spec) => spec === `node:${forbidden}` || spec === forbidden), false, `no ${forbidden} import`);
  }
  assert.equal(/\bfetch\s*\(/.test(adapter), false, 'no fetch call');
  assert.equal(/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/.test(adapter), false, 'no child-process call');
  assert.equal(/writeFileSync|appendFileSync|openSync|mkdirSync|renameSync|unlinkSync|rmSync|fsyncSync|copyFileSync/.test(adapter), false, 'no filesystem write API');
  assert.equal(/DatabaseSync\(dbPath, \{ readOnly: true \}\)/.test(adapter), true, 'SQLite is opened with readOnly:true');
  assert.equal(/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO|CREATE\s+TABLE)\b/i.test(adapter), false, 'no mutating SQL');
  assert.equal(/\.run\s*\(|\.exec\s*\(/.test(adapter), false, 'no statement execution via run/exec');
  assert.equal(/node:sqlite/.test(adapter), true);

  // Runtime guard: any global fetch call during the real adapter pipeline would be recorded.
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('w419 validation: adapter must not fetch');
  };
  try {
    const { dir, dbPath } = tempRuntime(t);
    writeMainRuntime(dir, dbPath);
    const bundle = assessPluginHealthReadOnly(mainOptions(dir, dbPath, { now: NOW }));
    assert.equal(bundle.report.rows.length, 40);
    assert.equal(fetchCalls, 0, 'no global fetch happened during assessPluginHealthReadOnly');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // SW-521 wired the owner route through v7PluginHealthWiring.js; app.js still
  // does not import the adapter directly and v3-client is unchanged.
  const app = readFileSync(APP_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');
  assert.equal(app.includes('pluginHealthAdapter'), false);
  assert.equal(client.includes('pluginHealthAdapter'), false);
  assert.equal(app.includes('/api/v1/plugins/health'), false);
  assert.equal(app.includes("from './v7PluginHealthWiring.js'"), true, 'app.js wires the route through the helper');
});

// ---------------------------------------------------------------------------
// 8. Tamper / missing files — connection metadata
// ---------------------------------------------------------------------------

test('SW-419 validation: tampered/missing plugin-connections.json fails closed (missing, corrupt, bad version, empty, symlink, ambiguous scope, provider mismatch)', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  createPluginDb(dbPath, [['git', 1]]);
  const storePath = writeStore(dir, [scopeEntry('github', [mkConnection('github')])]);
  const readStore = (extra = {}) => loadPluginHealthSources({ dataDir: dir, dbPath, ...extra });
  const buildStore = (sources) => buildPluginHealthBundle(sources, { now: NOW });

  // (a) missing file: not an error, zero connections, OAuth rows Unknown — never Verified.
  unlinkSync(storePath);
  const missing = readStore();
  assert.equal(missing.observed.connectionStoreExists, false);
  assert.equal(missing.observed.connectionStoreRead, true);
  assert.deepEqual(missing.connections, []);
  const missingBundle = buildStore(missing);
  assert.equal(missingBundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) {
    assert.equal(rowOf(missingBundle, id).state, 'unknown', `${id}: missing store must be Unknown`);
  }
  assert.equal(missingBundle.report.summary.stateCounts.verified, 0);
  const missingDir = readStore({ dataDir: join(dir, 'does-not-exist') });
  assert.equal(missingDir.observed.connectionStoreExists, false);
  assert.deepEqual(missingDir.connections, []);

  writeStore(dir, [scopeEntry('github', [mkConnection('github')])]);

  // (b) corrupt JSON — store_corrupt, connections source error, OAuth Unknown, 40 rows.
  writeFileSync(storePath, '{not valid json');
  const corrupt = readStore();
  assert.equal(corrupt.observed.connectionStoreExists, true);
  assert.equal(corrupt.connections.ok, false);
  assert.equal(corrupt.connections.error.code, 'store_corrupt');
  const corruptBundle = buildStore(corrupt);
  assert.equal(corruptBundle.provenance.sources.connections.status, 'error');
  assert.ok(corruptBundle.provenance.notes.some((note) => /connections source could not be read/.test(note)));
  assert.equal(corruptBundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) assert.equal(rowOf(corruptBundle, id).state, 'unknown', `${id}: corrupt store must be Unknown`);
  assert.equal(rowOf(corruptBundle, 'git').installed.enabled, true, 'SQLite/local sources must still work');
  assert.equal(corruptBundle.report.summary.stateCounts.verified, 0);

  // (c) unsupported version — store_invalid_format.
  writeFileSync(storePath, JSON.stringify({
    format: CONNECTION_STORE_FORMAT, version: 999, updatedAt: NOW_ISO, scopes: [], attempts: [],
  }));
  const badVersion = readStore();
  assert.equal(badVersion.connections.ok, false);
  assert.equal(badVersion.connections.error.code, 'store_invalid_format');
  assert.equal(buildStore(badVersion).report.summary.stateCounts.verified, 0);

  // (d) zero-byte file — store_invalid_size.
  writeFileSync(storePath, '');
  const emptyFile = readStore();
  assert.equal(emptyFile.connections.ok, false);
  assert.equal(emptyFile.connections.error.code, 'store_invalid_size');

  // (e) symlinked store is refused (store_not_regular_file), never followed.
  unlinkSync(storePath);
  const target = join(dir, 'store-target.json');
  writeStore(dir, [scopeEntry('github', [mkConnection('github')])]);
  writeFileSync(target, readFileSync(storePath));
  unlinkSync(storePath);
  symlinkSync(target, storePath);
  const symlinked = readStore();
  assert.equal(symlinked.observed.connectionStoreExists, true);
  assert.equal(symlinked.connections.ok, false);
  assert.equal(symlinked.connections.error.code, 'store_not_regular_file');
  assert.equal(buildStore(symlinked).report.rows.length, 40);
  unlinkSync(storePath);
  unlinkSync(target);

  // (f) two user/workspace pairs without scope => connection_scope_ambiguous (fail closed).
  writeStore(dir, [
    scopeEntry('github', [mkConnection('github')]),
    scopeEntry('github', [mkConnection('github', {
      id: 'conn_github_other_scope', scope: { userKey: 'other-owner-w419', workspaceId: 'other-workspace-w419' },
    })], { userKey: 'other-owner-w419', workspaceId: 'other-workspace-w419' }),
  ]);
  const ambiguous = readStore();
  assert.equal(ambiguous.connections.ok, false);
  assert.equal(ambiguous.connections.error.code, 'connection_scope_ambiguous');
  const ambiguousBundle = buildStore(ambiguous);
  assert.equal(ambiguousBundle.report.rows.length, 40);
  assert.equal(ambiguousBundle.report.summary.stateCounts.verified, 0);
  for (const id of PROVIDER_IDS) assert.notEqual(rowOf(ambiguousBundle, id).state, 'verified');

  // A caller-selected scope still resolves exactly one pair.
  const selected = readStore({ scope: { userKey: OWNER, workspaceId: WORKSPACE }, providers: makeProviders() });
  assert.equal(selected.connections.ok, undefined);
  assert.equal(selected.connections.length, 1);
  assert.equal(selected.connections[0].id, 'conn_github_synthetic_w419');
  assert.equal(selected.observed.connectionStoreScope.userKey, OWNER);

  // (g) connection record whose providerId disagrees with its outer scope entry is dropped with a warning.
  writeStore(dir, [scopeEntry('github', [mkConnection('gitlab')])]);
  const mismatch = readStore();
  assert.equal(mismatch.connections.length, 0);
  assert.ok(mismatch.observed.connectionStoreWarnings.includes('connection_provider_mismatch'));
  const mismatchBundle = buildStore(mismatch);
  assert.equal(mismatchBundle.report.rows.length, 40);
  for (const id of PROVIDER_IDS) assert.equal(rowOf(mismatchBundle, id).state, 'unknown');
  assert.equal(mismatchBundle.report.summary.stateCounts.verified, 0);
});

// ---------------------------------------------------------------------------
// 9. Tamper / missing SQLite — typed open error, missing table/column => error source.
// ---------------------------------------------------------------------------

test('SW-419 validation: missing SQLite path is a typed error; missing plugins table/column is an error source with 40 rows', (t) => {
  const { dir, dbPath } = tempRuntime(t);

  typedError(
    () => assessPluginHealthReadOnly({ dbPath: join(dir, 'missing.sqlite'), now: NOW }),
    'plugin_health/sqlite_open_failed',
  );
  typedError(
    () => loadPluginHealthSources({ dbPath: join(dir, 'missing.sqlite') }),
    'plugin_health/sqlite_open_failed',
  );

  // Empty database: no plugins table.
  const empty = new DatabaseSync(dbPath);
  try { empty.exec('CREATE TABLE unrelated (id TEXT PRIMARY KEY)'); } finally { empty.close(); }
  const noTable = loadPluginHealthSources({ dbPath });
  assert.equal(noTable.observed.sqliteRead, true);
  assert.equal(noTable.installed.ok, false);
  assert.equal(noTable.installed.error.code, 'plugin_registry_unavailable');
  const noTableBundle = buildPluginHealthBundle(noTable, { now: NOW });
  assert.equal(noTableBundle.provenance.sources.installed.status, 'error');
  assert.equal(noTableBundle.report.rows.length, 40);
  assert.equal(noTableBundle.report.summary.stateCounts.verified, 0);
  assert.equal(noTableBundle.report.summary.stateCounts.available, 0);
  for (const id of LOCAL_ID_LIST) assert.equal(rowOf(noTableBundle, id).state, 'unknown');

  // A plugins table missing the enabled column: SELECT fails -> same error source, no throw.
  const badColumnPath = join(dir, 'bad-column.sqlite');
  const badColumn = new DatabaseSync(badColumnPath);
  try {
    badColumn.exec('CREATE TABLE plugins (id TEXT PRIMARY KEY)');
    badColumn.prepare('INSERT INTO plugins (id) VALUES (?)').run('git');
  } finally { badColumn.close(); }
  const badColumnLoaded = loadPluginHealthSources({ dbPath: badColumnPath });
  assert.equal(badColumnLoaded.installed.ok, false);
  assert.equal(badColumnLoaded.installed.error.code, 'plugin_registry_unavailable');
  const badColumnBundle = buildPluginHealthBundle(badColumnLoaded, { now: NOW });
  assert.equal(badColumnBundle.report.rows.length, 40);
  assert.equal(badColumnBundle.report.summary.stateCounts.verified, 0);
});

// ---------------------------------------------------------------------------
// 10. FINDINGS — F1-F6 fixed by SW-427; these probes assert the fixed behaviour.
// ---------------------------------------------------------------------------

test('finding F1 (fixed): persisted record.scope must match its outer scope entry; mismatched and scope-less records are dropped with connection_scope_mismatch', (t) => {
  const { dir, dbPath } = tempRuntime(t);
  createPluginDb(dbPath, [['git', 1]]);
  // Outer scope matches OWNER/WORKSPACE, but the record carries another principal's scope.
  const foreignRecord = mkConnection('github', {
    id: 'conn_github_foreign_w419',
    scope: { userKey: 'victim-owner-w419', workspaceId: 'victim-workspace-w419' },
    account: { displayName: 'victim synthetic account' },
  });
  writeStore(dir, [scopeEntry('github', [foreignRecord])]);

  const sources = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    providers: makeProviders(),
  });
  assert.equal(Array.isArray(sources.connections), true);
  assert.equal(sources.connections.length, 0, 'FIXED: record with mismatching record.scope is dropped');
  assert.ok(sources.observed.connectionStoreWarnings.includes('connection_scope_mismatch'));
  // The runtime hydration filter (app.js pluginConnectionFilterStateToScope)
  // also requires record.scope.userKey/workspaceId === the selected scope.
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.notEqual(rowOf(bundle, 'github').state, 'verified', 'FIXED: foreign-scoped record can never yield Verified');
  assert.notEqual(rowOf(bundle, 'github').account?.label, 'victim synthetic account');
  assert.equal(bundle.report.summary.stateCounts.verified, 0);

  // A record with no record.scope is likewise dropped (FIXED).
  const noScopeRecord = mkConnection('github', { id: 'conn_github_no_scope_w419' });
  delete noScopeRecord.scope;
  writeStore(dir, [scopeEntry('github', [noScopeRecord])]);
  const noScopeSources = loadPluginHealthSources({
    dataDir: dir, scope: { userKey: OWNER, workspaceId: WORKSPACE },
  });
  assert.equal(noScopeSources.connections.length, 0, 'FIXED: record without scope is dropped');
  assert.ok(noScopeSources.observed.connectionStoreWarnings.includes('connection_scope_mismatch'));
  assert.equal(buildPluginHealthBundle(noScopeSources, { now: NOW }).report.summary.stateCounts.verified, 0);

  // Positive control: record.scope matching its outer scope entry is retained.
  writeStore(dir, [scopeEntry('github', [mkConnection('github')])]);
  const matching = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    providers: makeProviders(),
  });
  assert.equal(matching.connections.length, 1);
  assert.equal(rowOf(buildPluginHealthBundle(matching, { now: NOW }), 'github').state, 'verified');
});

test('finding F2 (fixed): Limited Access and reauth aliases select the same record as the evaluator', () => {
  const limited = mkConnection('github', {
    id: 'conn_github_limited_w419',
    isDefault: false,
    status: 'Limited Access',
    requestedScopes: ['read', 'write'],
    grantedScopes: ['read'],
    missingScopes: ['write'],
  });
  const connected = mkConnection('github', { id: 'conn_github_connected_w419', isDefault: false });
  const connections = { connections: [limited, connected], providers: [{ providerId: 'github', configured: true }] };

  const bundle = buildPluginHealthBundle({ connections }, { now: NOW });
  assert.equal(canonicalOf(bundle, 'github').connectionId, 'conn_github_limited_w419', 'FIXED: adapter selects the Limited Access record');
  assert.equal(canonicalOf(bundle, 'github').state, 'limited');
  assert.equal(rowOf(bundle, 'github').state, 'limited', 'FIXED: adapter row is Limited, not Verified');
  assert.equal(rowOf(bundle, 'github').reason, 'missing_scopes');

  const direct = evaluatePluginHealth({ catalog: CATALOG_ENTRIES, now: NOW, connections });
  assert.equal(direct.rows.find((row) => row.id === 'github').state, 'limited', 'the evaluator itself selects the Limited Access record first');
  assert.equal(limited.status, 'Limited Access');
  assert.equal(derivePluginConnectionState(limited, { now: NOW, providerConfigured: true }).state, 'limited');

  // Reauth aliases: the evaluator treats unusable first records as lower
  // priority than needsReconnect aliases; the adapter now agrees (before the
  // fix it fell through to active[0], the unrecognized record).
  for (const alias of ['Reauthentication Required', 'Reauthorization Required', 'Reauth Required', 'Reconnect-Required']) {
    const unknown = mkConnection('github', { id: 'conn_github_unknown_first_w419', isDefault: false, status: 'Pending Review' });
    const reauth = mkConnection('github', { id: 'conn_github_reauth_w419', isDefault: false, status: alias });
    const rawConnections = { connections: [unknown, reauth], providers: [{ providerId: 'github', configured: true }] };
    const fixed = buildPluginHealthBundle({ connections: rawConnections }, { now: NOW });
    assert.equal(canonicalOf(fixed, 'github').connectionId, 'conn_github_reauth_w419', `${alias}: adapter selects the reauth record`);
    assert.equal(canonicalOf(fixed, 'github').state, 'reauth_required', alias);
    assert.equal(rowOf(fixed, 'github').state, 'expired', alias);
    assert.equal(rowOf(fixed, 'github').reason, 'reconnect_required', alias);
    const evaluated = evaluatePluginHealth({ catalog: CATALOG_ENTRIES, now: NOW, connections: rawConnections });
    assert.equal(evaluated.rows.find((row) => row.id === 'github').state, 'expired', `${alias}: evaluator parity`);
  }

  // errorCode reconnect_required is a selection alias in the evaluator too.
  const unknownFirst = mkConnection('github', { id: 'conn_github_unknown_w419', isDefault: false, status: 'Pending Review' });
  const errorAlias = mkConnection('github', { id: 'conn_github_error_alias_w419', isDefault: false, errorCode: 'reconnect_required' });
  const byError = buildPluginHealthBundle({
    connections: { connections: [unknownFirst, errorAlias], providers: [{ providerId: 'github', configured: true }] },
  }, { now: NOW });
  assert.equal(canonicalOf(byError, 'github').connectionId, 'conn_github_error_alias_w419');
  assert.equal(canonicalOf(byError, 'github').state, 'reauth_required');
});

test('finding F3 (fixed): a chosen status-less record with providerConfigured:true stays canonical Available/provider_configured_no_account', () => {
  const noStatus = mkConnection('github', { credentialExpiresAt: FUTURE });
  delete noStatus.status;
  const bundle = buildPluginHealthBundle({
    connections: {
      connections: [noStatus],
      providers: [{ providerId: 'github', configured: true }],
    },
  }, { now: NOW });

  assert.equal(canonicalOf(bundle, 'github').state, 'available');
  assert.equal(canonicalOf(bundle, 'github').reason, 'provider_configured_no_account');
  const row = rowOf(bundle, 'github');
  assert.equal(row.state, 'available', 'FIXED: projected as Available, not Connected');
  assert.equal(row.reason, 'provider_configured_no_account', 'FIXED: canonical reason preserved in the row');
  assert.equal(row.connectionState.state, 'available');
  assert.equal(row.connectionState.reason, 'provider_configured_no_account');
  assert.notEqual(row.state, 'verified');
  assert.equal(row.liveVerification.verified, false);
  assert.notEqual(row.account?.label, 'github synthetic account', 'no active account is shown for provider_configured_no_account');
});

test('finding F4 (fixed): canonical-Unknown rows keep the precise canonical reason, detail and source issue', () => {
  for (const [name, overrides, canonicalReason] of [
    ['missing expiry', { credentialExpiresAt: null }, 'credential_expiry_missing'],
    ['invalid expiry', { credentialExpiresAt: 'not-a-timestamp' }, 'credential_expiry_invalid'],
    ['unanchored expiresIn', { credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: null }, 'credential_expiry_unanchored'],
  ]) {
    const bundle = buildPluginHealthBundle({
      connections: { connections: [mkConnection('github', overrides)], providers: [{ providerId: 'github', configured: true }] },
    }, { now: NOW });
    const canonical = canonicalOf(bundle, 'github');
    const row = rowOf(bundle, 'github');
    assert.equal(canonical.state, 'unknown', name);
    assert.equal(canonical.reason, canonicalReason, name);
    assert.equal(row.state, 'unknown', name);
    assert.equal(row.reason, canonicalReason, `${name}: FIXED row reason`);
    assert.equal(row.connectionState.state, 'unknown', name);
    assert.equal(row.connectionState.reason, canonicalReason, `${name}: FIXED row.connectionState reason`);
    assert.equal(row.connectionState.detail, canonical.detail, `${name}: detail parity`);
    assert.equal(row.summary, canonical.detail, `${name}: summary is the canonical detail`);
    assert.equal(row.sourceIssue.source, 'connections', name);
    assert.notEqual(row.sourceIssue.message, 'The connection status was not recognized.', `${name}: FIXED sourceIssue`);
    assert.equal(row.liveVerification.verified, false, name);
    assert.equal(bundle.report.summary.stateCounts.verified, 0, name);
  }

  // Status-less (configured:null) and unrecognized status reasons are preserved too.
  const missingStatus = mkConnection('github');
  delete missingStatus.status;
  const statusMissingBundle = buildPluginHealthBundle({
    connections: { connections: [missingStatus] },
  }, { now: NOW });
  assert.equal(canonicalOf(statusMissingBundle, 'github').reason, 'connection_status_missing');
  assert.equal(rowOf(statusMissingBundle, 'github').reason, 'connection_status_missing');
  assert.equal(rowOf(statusMissingBundle, 'github').connectionState.reason, 'connection_status_missing');
  assert.equal(rowOf(statusMissingBundle, 'github').sourceIssue.message, 'The connection status was missing.');

  const unrecognizedBundle = buildPluginHealthBundle({
    connections: { connections: [mkConnection('github', { status: 'Mystery Status' })] },
  }, { now: NOW });
  assert.equal(canonicalOf(unrecognizedBundle, 'github').reason, 'connection_status_unrecognized');
  assert.equal(rowOf(unrecognizedBundle, 'github').reason, 'connection_status_unrecognized');
  assert.equal(rowOf(unrecognizedBundle, 'github').connectionState.reason, 'connection_status_unrecognized');
});

test('finding F5 (fixed): receipt kind/outcome are redacted in mapPluginHealthInput output', () => {
  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz555'].join('');
  const sources = {
    receipts: [liveReceipt({ id: 'r-w419-kind-secret', kind: token, outcome: token })],
  };
  const mapped = mapPluginHealthInput(sources, { now: NOW });
  assert.equal(JSON.stringify(mapped.input.liveEvidence).includes(token), false, 'FIXED: token cannot survive in mapped input kind/outcome');
  const mappedReceipt = mapped.input.liveEvidence.receipts[0];
  assert.equal(mappedReceipt.kind, '[redacted]');
  assert.equal(mappedReceipt.outcome, '[redacted]');
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(JSON.stringify(bundle).includes(token), false, 'bundle/report do not carry kind/outcome');
  assert.equal(bundle.report.summary.acceptedLiveReceipts, 0);
  for (const rejected of bundle.report.summary.rejectedLiveReceipts) {
    assert.equal(JSON.stringify(rejected).includes(token), false);
  }
  // An explicit valid receipt is still accepted (redaction does not break the explicit path).
  const accepted = buildPluginHealthBundle({ receipts: [liveReceipt()] }, { now: NOW });
  assert.equal(accepted.report.summary.acceptedLiveReceipts, 1);
});

test('finding F6 (fixed): provider snapshot entries for non-OAuth catalog ids are ignored; only flow ids carry configuration', () => {
  const mapped = mapPluginHealthInput({
    connections: {
      connections: [],
      providers: [{ providerId: 'github', configured: true }, { providerId: 'aws', configured: true }],
    },
  }, { now: NOW });
  assert.equal(mapped.input.connections.providers.some((entry) => entry.providerId === 'aws'), false, 'FIXED: aws provider fact is not mapped');
  assert.equal(mapped.canonical.providers.some((entry) => entry.providerId === 'aws'), false, 'FIXED: no canonical entry for aws');
  assert.equal(mapped.input.connections.providers.some((entry) => entry.providerId === 'github'), true);

  const bundle = buildPluginHealthBundle({
    connections: {
      connections: [],
      providers: [{ providerId: 'github', configured: true }, { providerId: 'aws', configured: true }],
    },
  }, { now: NOW });
  assert.equal(rowOf(bundle, 'aws').implementation.kind, 'credential-gated');
  assert.equal(rowOf(bundle, 'aws').state, 'configuration-required', 'FIXED: credential-gated aws falls back to its catalog state');
  assert.notEqual(rowOf(bundle, 'aws').reason, 'oauth_flow_configured');
  assert.equal(rowOf(bundle, 'github').state, 'available');
  assert.equal(rowOf(bundle, 'github').reason, 'oauth_flow_configured');
  assert.equal(rowOf(bundle, 'aws').liveVerification.verified, false);
});

test('gap G2/G3 probes: provider-only snapshot is ignored without a connections source; bundle drops store flatten warnings', (t) => {
  // G2: providers alone (no connections source) -> connections_source_missing (fail closed Unknown).
  const providerOnly = buildPluginHealthBundle({
    providers: [{ providerId: 'github', configured: true }, { providerId: 'gitlab', configured: false }],
  }, { now: NOW });
  assert.equal(rowOf(providerOnly, 'github').state, 'unknown');
  assert.equal(rowOf(providerOnly, 'github').reason, 'connections_source_missing');
  assert.equal(providerOnly.provenance.sources.connections.status, 'missing');
  assert.equal(providerOnly.canonical.providers.length, 0);
  const loaded = loadPluginHealthSources({ providers: [{ providerId: 'github', configured: true }] });
  assert.equal(Array.isArray(loaded.providers), true, 'the loader keeps providers, but mapPluginHealthInput needs a connections source');
  assert.equal(loaded.connections, undefined);

  // G3: flatten warnings live only on sources.observed, not on the built bundle provenance.
  const { dir, dbPath } = tempRuntime(t);
  createPluginDb(dbPath, [['git', 1]]);
  writeStore(dir, [scopeEntry('github', [mkConnection('gitlab')])]);
  const sources = loadPluginHealthSources({ dataDir: dir, dbPath });
  assert.ok(sources.observed.connectionStoreWarnings.includes('connection_provider_mismatch'));
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal('connectionStoreWarnings' in bundle.provenance.observed, false);
  assert.equal('connectionStoreWarnings' in bundle.provenance, false);
  assert.equal(bundle.provenance.observed.connectionRecordsRaw, 0, 'the dropped record is not counted in the bundle provenance');
});
