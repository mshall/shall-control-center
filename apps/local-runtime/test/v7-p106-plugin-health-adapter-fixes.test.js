// V7.1 / V10 P1-06 / SW-427 — fixes for the six low findings F1-F6 from SW-419
// in apps/local-runtime/src/pluginHealthAdapter.js.
//
// Synthetic fixtures only (temp dirs, synthetic records); no app server,
// vendor credential, owner data, network call or child process.
//
// F1 persisted record.scope must match its outer scope entry (runtime hydration parity)
// F2 chooseConnection parity for Limited Access / reauth aliases / errorCode alias
// F3 available chosen record: only identity_not_verified -> Connected; provider_configured_no_account -> Available
// F4 canonical-unknown row keeps its precise canonical reason/detail/sourceIssue
// F5 receipt kind/outcome redacted in mapPluginHealthInput
// F6 provider configuration facts accepted only for OAuth-flow ids

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME,
  CONNECTION_STORE_FORMAT,
  CONNECTION_STORE_VERSION,
  writeConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  evaluatePluginHealth,
  redactSecrets,
} from '../../../packages/shall-product/src/pluginHealth.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import {
  buildPluginHealthBundle,
  flattenPersistedConnectionStore,
  loadPluginHealthSources,
  mapPluginHealthInput,
} from '../src/pluginHealthAdapter.js';

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const FUTURE = new Date(NOW + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(NOW - 60 * 60 * 1000).toISOString();
const OWNER = 'synthetic-owner-w427';
const WORKSPACE = 'synthetic-workspace-w427';
const PROVIDER_IDS = Object.keys(PROVIDER_FLOW_CONFIGS);
const GITHUB_ACTION = CATALOG_ENTRIES.find((entry) => entry.id === 'github').actions[0].id;

function mkConnection(providerId, overrides = {}) {
  return {
    id: `conn_${providerId}_synthetic_w427`,
    providerId,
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

function scopeEntry(providerId, connections, { userKey = OWNER, workspaceId = WORKSPACE } = {}) {
  return {
    userKey,
    workspaceId,
    providerId,
    state: { version: 1, connections, defaults: [], audit: [], attempts: [] },
  };
}

function makeProviders(overrides = {}) {
  return PROVIDER_IDS.map((providerId) => ({
    providerId,
    configured: providerId !== 'onedrive',
    ...(overrides[providerId] ?? {}),
  }));
}

function storeDocument(scopes) {
  return {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: NOW_ISO,
    scopes,
    attempts: [],
  };
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w427-adapter-fixes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStore(dir, scopes) {
  const storePath = join(dir, CONNECTION_STORE_FILENAME);
  writeConnectionStoreFile(storePath, storeDocument(scopes));
  return storePath;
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

function liveReceipt(overrides = {}) {
  return {
    id: 'receipt-w427-live-1',
    integrationId: 'github',
    actionId: GITHUB_ACTION,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW - 1000).toISOString(),
    evidence: 'Synthetic explicit live receipt supplied by the SW-427 fixture.',
    source: 'w427-validation',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// F1 — persisted record.scope must match its outer scope entry
// ---------------------------------------------------------------------------

test('SW-427 F1: flatten drops persisted records whose record.scope does not match the outer scope entry (warned, never Verified)', (t) => {
  const dir = tempDir(t);
  const matching = mkConnection('github', { id: 'conn_match_w427' });
  const wrongUser = mkConnection('github', { id: 'conn_wrong_user_w427', scope: { userKey: 'victim-owner-w427', workspaceId: WORKSPACE } });
  const wrongWorkspace = mkConnection('github', { id: 'conn_wrong_ws_w427', scope: { userKey: OWNER, workspaceId: 'victim-workspace-w427' } });
  const noScope = mkConnection('github', { id: 'conn_no_scope_w427' });
  delete noScope.scope;
  const providerMismatch = mkConnection('gitlab', { id: 'conn_provider_mismatch_w427' });

  const flat = flattenPersistedConnectionStore(storeDocument([
    scopeEntry('github', [matching, wrongUser, wrongWorkspace, noScope, providerMismatch]),
  ]), { scope: { userKey: OWNER, workspaceId: WORKSPACE } });
  assert.equal(flat.ok, true);
  assert.deepEqual(flat.records.map((record) => record.id), ['conn_match_w427']);
  assert.equal(flat.warnings.filter((warning) => warning === 'connection_scope_mismatch').length, 3);
  assert.ok(flat.warnings.includes('connection_provider_mismatch'));

  // Through the real read-only loader: mismatched records alone -> no connection,
  // no victim account label, and never Verified.
  writeStore(dir, [scopeEntry('github', [wrongUser])]);
  const loaded = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    providers: makeProviders(),
  });
  assert.equal(loaded.observed.connectionStoreRead, true);
  assert.equal(loaded.connections.length, 0);
  assert.ok(loaded.observed.connectionStoreWarnings.includes('connection_scope_mismatch'));
  const bundle = buildPluginHealthBundle(loaded, { now: NOW });
  assert.notEqual(rowOf(bundle, 'github').state, 'verified');
  assert.notEqual(rowOf(bundle, 'github').account?.label, 'github synthetic account');
  assert.equal(bundle.report.summary.stateCounts.verified, 0);

  // Without an explicit scope filter the record's own scope is still checked
  // against the outer scope entry that contains it.
  writeStore(dir, [scopeEntry('github', [noScope])]);
  const unscoped = loadPluginHealthSources({ dataDir: dir });
  assert.equal(unscoped.connections.length, 0);
  assert.ok(unscoped.observed.connectionStoreWarnings.includes('connection_scope_mismatch'));
  assert.equal(buildPluginHealthBundle(unscoped, { now: NOW }).report.summary.stateCounts.verified, 0);

  // Positive control: a record.scope matching its outer scope entry is kept.
  writeStore(dir, [scopeEntry('github', [matching])]);
  const matched = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    providers: makeProviders(),
  });
  assert.equal(matched.connections.length, 1);
  assert.equal(matched.connections[0].id, 'conn_match_w427');
  assert.equal(rowOf(buildPluginHealthBundle(matched, { now: NOW }), 'github').state, 'verified');

  // Ambiguity detection on two outer scope entries is unchanged (fail closed).
  writeStore(dir, [
    scopeEntry('github', [mkConnection('github', { id: 'conn_scope_a_w427' })]),
    scopeEntry('github', [mkConnection('github', {
      id: 'conn_scope_b_w427',
      scope: { userKey: 'other-owner-w427', workspaceId: 'other-workspace-w427' },
    })], { userKey: 'other-owner-w427', workspaceId: 'other-workspace-w427' }),
  ]);
  const ambiguous = loadPluginHealthSources({ dataDir: dir });
  assert.equal(ambiguous.connections.ok, false);
  assert.equal(ambiguous.connections.error.code, 'connection_scope_ambiguous');
});

// ---------------------------------------------------------------------------
// F2 — selection parity for Limited Access and reauth aliases
// ---------------------------------------------------------------------------

test('SW-427 F2: chooseConnection matches the evaluator for Limited Access, connected-limited, reauth aliases and errorCode reconnect_required', () => {
  const statePairs = [
    ['Limited Access', 'limited'],
    ['Connected · Limited', 'limited'],
    ['Connected Limited', 'limited'],
    ['Limited', 'limited'],
    ['Reauthentication Required', 'reauth_required'],
    ['Reauthorization Required', 'reauth_required'],
    ['Reauth Required', 'reauth_required'],
    ['Reconnect-Required', 'reauth_required'],
  ];
  for (const [alias, expectedCanonical] of statePairs) {
    const first = mkConnection('github', { id: 'conn_first_w427', isDefault: false, status: 'Pending Review' });
    const candidate = mkConnection('github', {
      id: 'conn_candidate_w427',
      isDefault: false,
      status: alias,
      requestedScopes: ['read', 'write'],
      grantedScopes: ['read'],
      missingScopes: ['write'],
    });
    const connections = {
      connections: [first, candidate],
      providers: [{ providerId: 'github', configured: true }],
    };
    const bundle = buildPluginHealthBundle({ connections }, { now: NOW });
    assert.equal(canonicalOf(bundle, 'github').connectionId, 'conn_candidate_w427', `${alias}: adapter selects the Limited/reauth record`);
    assert.equal(canonicalOf(bundle, 'github').state, expectedCanonical, alias);
    const direct = evaluatePluginHealth({ catalog: CATALOG_ENTRIES, now: NOW, connections });
    assert.equal(rowOf(bundle, 'github').state, direct.rows.find((row) => row.id === 'github').state, `${alias}: evaluator row parity`);
    assert.notEqual(rowOf(bundle, 'github').state, 'verified', alias);
    assert.equal(
      derivePluginConnectionState(candidate, { now: NOW, providerConfigured: true }).state,
      expectedCanonical,
      `${alias}: independent canonical parity`,
    );
  }

  // errorCode reconnect_required is a selection alias in the evaluator too.
  const unknownFirst = mkConnection('github', { id: 'conn_unknown_first_w427', isDefault: false, status: 'Pending Review' });
  const errorAlias = mkConnection('github', { id: 'conn_error_alias_w427', isDefault: false, errorCode: 'reconnect_required' });
  const byError = buildPluginHealthBundle({
    connections: { connections: [unknownFirst, errorAlias], providers: [{ providerId: 'github', configured: true }] },
  }, { now: NOW });
  assert.equal(canonicalOf(byError, 'github').connectionId, 'conn_error_alias_w427');
  assert.equal(canonicalOf(byError, 'github').state, 'reauth_required');
  assert.equal(rowOf(byError, 'github').state, 'expired');

  // Explicit default still wins over a connected/limited active candidate.
  const isDefault = mkConnection('github', { id: 'conn_default_w427', isDefault: true });
  const connected = mkConnection('github', { id: 'conn_connected_w427', isDefault: false });
  const withDefault = buildPluginHealthBundle({
    connections: { connections: [connected, isDefault], providers: [{ providerId: 'github', configured: true }] },
  }, { now: NOW });
  assert.equal(canonicalOf(withDefault, 'github').connectionId, 'conn_default_w427');
});

// ---------------------------------------------------------------------------
// F3 — chosen available record: only identity_not_verified maps to Connected
// ---------------------------------------------------------------------------

test('SW-427 F3: a chosen status-less record with providerConfigured:true is Available/provider_configured_no_account, not Connected', () => {
  const noStatus = mkConnection('github', { credentialExpiresAt: FUTURE });
  delete noStatus.status;
  const sources = {
    connections: {
      connections: [noStatus],
      providers: [{ providerId: 'github', configured: true }],
    },
  };
  const mapped = mapPluginHealthInput(sources, { now: NOW });
  const projected = mapped.input.connections.connections[0];
  assert.equal(projected.providerConfigured, true, 'only the provider configuration fact is projected');
  assert.equal('status' in projected, false, 'no invented active status');
  assert.equal('account' in projected, false, 'no account from a status-less record');
  assert.equal('identityVerified' in projected, false);

  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(canonicalOf(bundle, 'github').state, 'available');
  assert.equal(canonicalOf(bundle, 'github').reason, 'provider_configured_no_account');
  const row = rowOf(bundle, 'github');
  assert.equal(row.state, 'available');
  assert.equal(row.reason, 'provider_configured_no_account');
  assert.equal(row.connectionState.state, 'available');
  assert.equal(row.connectionState.reason, 'provider_configured_no_account');
  assert.equal(row.connectionState.detail, canonicalOf(bundle, 'github').detail);
  assert.notEqual(row.account?.label, 'github synthetic account');
  assert.equal(row.liveVerification.verified, false);
  assert.equal(bundle.report.summary.stateCounts.verified, 0);

  // Positive control: available/identity_not_verified still maps to Connected.
  const unverified = mkConnection('github', { identityVerified: false, identityVerifiedAt: null });
  const unverifiedBundle = buildPluginHealthBundle({
    connections: { connections: [unverified], providers: [{ providerId: 'github', configured: true }] },
  }, { now: NOW });
  assert.equal(canonicalOf(unverifiedBundle, 'github').reason, 'identity_not_verified');
  assert.equal(rowOf(unverifiedBundle, 'github').state, 'connected');
  assert.equal(rowOf(unverifiedBundle, 'github').reason, 'identity_not_verified');

  // Status-less record with provider configured false is configuration-required, not connected.
  const configuredFalse = buildPluginHealthBundle({
    connections: { connections: [noStatus], providers: [{ providerId: 'github', configured: false }] },
  }, { now: NOW });
  assert.equal(canonicalOf(configuredFalse, 'github').state, 'config_required');
  assert.equal(rowOf(configuredFalse, 'github').state, 'configuration-required');
  assert.equal(rowOf(configuredFalse, 'github').reason, 'provider_not_configured');
});

// ---------------------------------------------------------------------------
// F4 — canonical-unknown reasons survive in mapped input and the report row
// ---------------------------------------------------------------------------

test('SW-427 F4: expiry-unknown rows carry the precise canonical reason, detail and sourceIssue; projection re-derives the same state', () => {
  const cases = [
    ['missing expiry', { credentialExpiresAt: null }, 'credential_expiry_missing',
      'The active connection did not report a credential expiry.'],
    ['invalid expiry', { credentialExpiresAt: 'not-a-timestamp' }, 'credential_expiry_invalid',
      'The credential expiry timestamp was invalid.'],
    ['unanchored expiresIn', { credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: null }, 'credential_expiry_unanchored',
      'The credential reported a duration without an issuance timestamp to anchor it.'],
  ];
  for (const [name, overrides, canonicalReason, issueMessage] of cases) {
    const record = mkConnection('github', overrides);
    const sources = {
      connections: { connections: [record], providers: [{ providerId: 'github', configured: true }] },
    };
    const mapped = mapPluginHealthInput(sources, { now: NOW });
    const projected = mapped.input.connections.connections[0];
    const bundle = buildPluginHealthBundle(sources, { now: NOW });
    const canonical = canonicalOf(bundle, 'github');
    const row = rowOf(bundle, 'github');

    assert.equal(canonical.state, 'unknown', name);
    assert.equal(canonical.reason, canonicalReason, name);
    assert.equal(row.state, 'unknown', name);
    assert.equal(row.reason, canonicalReason, `${name}: row reason`);
    assert.equal(row.connectionState.state, 'unknown', name);
    assert.equal(row.connectionState.reason, canonicalReason, `${name}: row.connectionState reason`);
    assert.equal(row.connectionState.detail, canonical.detail, `${name}: detail parity`);
    assert.equal(row.summary, canonical.detail, `${name}: summary is canonical detail`);
    assert.equal(row.sourceIssue.source, 'connections', name);
    assert.equal(row.sourceIssue.message, issueMessage, `${name}: precise sourceIssue message`);
    assert.equal(row.liveVerification.verified, false, name);
    assert.equal(bundle.report.summary.stateCounts.verified, 0, name);

    // The mapped input, not only bundle.canonical, carries enough truthful facts
    // for the evaluator's own derivation to repeat the same precise reason.
    assert.deepEqual(row.connectionState, derivePluginConnectionState(projected, { now: NOW }), `${name}: projection derivation parity`);
    assert.equal(derivePluginConnectionState(projected, { now: NOW }).reason, canonicalReason, `${name}: projected input reason`);
    assert.equal(mapped.input.connections.connections.length, 1, name);
  }

  // Invalid expiry text is not copied verbatim into mapped input (redaction boundary).
  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz427'].join('');
  const secretExpiry = mkConnection('github', { credentialExpiresAt: token });
  const secretMapped = mapPluginHealthInput({ connections: { connections: [secretExpiry] } }, { now: NOW });
  assert.equal(JSON.stringify(secretMapped).includes(token), false, 'raw invalid expiry text must not be copied');
  assert.equal(secretMapped.canonical.providers[0].reason, 'credential_expiry_invalid');
  assert.equal(secretMapped.canonical.providers[0].state, 'unknown');

  // Missing status (provider configured:null) and unrecognized status survive too.
  const missingStatus = mkConnection('github', { id: 'conn_missing_status_w427' });
  delete missingStatus.status;
  const missingBundle = buildPluginHealthBundle({ connections: { connections: [missingStatus] } }, { now: NOW });
  assert.equal(canonicalOf(missingBundle, 'github').reason, 'connection_status_missing');
  assert.equal(rowOf(missingBundle, 'github').reason, 'connection_status_missing');
  assert.equal(rowOf(missingBundle, 'github').connectionState.reason, 'connection_status_missing');
  assert.equal(rowOf(missingBundle, 'github').sourceIssue.message, 'The connection status was missing.');

  const unrecognizedBundle = buildPluginHealthBundle({
    connections: { connections: [mkConnection('github', { status: 'Mystery Status' })] },
  }, { now: NOW });
  assert.equal(canonicalOf(unrecognizedBundle, 'github').reason, 'connection_status_unrecognized');
  assert.equal(rowOf(unrecognizedBundle, 'github').reason, 'connection_status_unrecognized');
  assert.equal(rowOf(unrecognizedBundle, 'github').connectionState.reason, 'connection_status_unrecognized');
  assert.equal(rowOf(unrecognizedBundle, 'github').sourceIssue.message, 'The connection status was not recognized.');
});

// ---------------------------------------------------------------------------
// F5 — receipt kind/outcome redacted in mapped input
// ---------------------------------------------------------------------------

test('SW-427 F5: receipt kind/outcome are passed through redactSecrets in mapped input; valid receipts still accepted', () => {
  const token = ['ghp', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz555'].join('');
  const sources = {
    receipts: [liveReceipt({ id: 'r-w427-kind-secret', kind: token, outcome: token })],
  };
  const mapped = mapPluginHealthInput(sources, { now: NOW });
  assert.equal(JSON.stringify(mapped.input.liveEvidence).includes(token), false, 'token cannot survive in mapped input kind/outcome');
  const receipt = mapped.input.liveEvidence.receipts[0];
  assert.equal(receipt.kind, redactSecrets(token, 40));
  assert.equal(receipt.outcome, redactSecrets(token, 40));
  assert.equal(receipt.kind, '[redacted]');
  assert.equal(receipt.outcome, '[redacted]');

  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(JSON.stringify(bundle).includes(token), false, 'bundle/report stay clean');
  assert.equal(bundle.report.summary.acceptedLiveReceipts, 0);
  assert.equal(bundle.report.summary.liveVerifiedCount, 0);
  for (const rejected of bundle.report.summary.rejectedLiveReceipts) {
    assert.equal(JSON.stringify(rejected).includes(token), false);
  }

  // Explicit valid live receipt path is unchanged.
  const accepted = buildPluginHealthBundle({
    connections: { connections: [], providers: makeProviders() },
    receipts: [liveReceipt()],
  }, { now: NOW });
  assert.equal(accepted.report.summary.acceptedLiveReceipts, 1);
  assert.equal(accepted.report.summary.liveVerifiedCount, 1);
  assert.equal(rowOf(accepted, 'github').liveVerification.verified, true);
});

// ---------------------------------------------------------------------------
// F6 — provider configuration facts only for OAuth-flow provider ids
// ---------------------------------------------------------------------------

test('SW-427 F6: non-OAuth provider snapshot entries are ignored; only flow ids can supply provider configuration', () => {
  const connections = {
    connections: [],
    providers: [
      { providerId: 'github', configured: true },
      { providerId: 'aws', configured: true },
      { providerId: 'git', configured: true },
    ],
  };
  const mapped = mapPluginHealthInput({ connections }, { now: NOW });
  const providerIds = mapped.input.connections.providers.map((entry) => entry.providerId);
  assert.equal(providerIds.includes('aws'), false, 'credential-gated aws provider fact is not mapped');
  assert.equal(providerIds.includes('git'), false, 'local adapter provider fact is not mapped');
  assert.equal(providerIds.includes('github'), true);
  assert.equal(mapped.input.connections.providers.every((entry) => PROVIDER_IDS.includes(entry.providerId)), true);
  assert.equal(mapped.canonical.providers.every((entry) => PROVIDER_IDS.includes(entry.providerId)), true);
  assert.equal(mapped.canonical.providers.some((entry) => entry.providerId === 'aws'), false);

  const bundle = buildPluginHealthBundle({ connections }, { now: NOW });
  assert.equal(rowOf(bundle, 'aws').implementation.kind, 'credential-gated');
  assert.equal(rowOf(bundle, 'aws').state, 'configuration-required');
  assert.equal(rowOf(bundle, 'aws').reason, 'catalog_configuration_required');
  assert.notEqual(rowOf(bundle, 'aws').reason, 'oauth_flow_configured');
  assert.equal(rowOf(bundle, 'github').state, 'available');
  assert.equal(rowOf(bundle, 'github').reason, 'oauth_flow_configured');
  assert.equal(bundle.report.summary.stateCounts.verified, 0);

  // Object-shaped provider snapshots are filtered the same way.
  const shaped = mapPluginHealthInput({
    connections: {
      connections: [],
      providers: { providers: { github: { configured: true }, aws: { configured: true } } },
    },
  }, { now: NOW });
  assert.equal(shaped.input.connections.providers.some((entry) => entry.providerId === 'aws'), false);
  assert.equal(shaped.input.connections.providers.some((entry) => entry.providerId === 'github'), true);
  assert.equal(shaped.canonical.providers.some((entry) => entry.providerId === 'aws'), false);
});

// ---------------------------------------------------------------------------
// Regression boundaries: canonical honesty, explicit receipts, read-only flags
// ---------------------------------------------------------------------------

test('SW-427 regression: invalid, revoked, expired and reauth states are never Verified; canonical states still equal an independent derivation', () => {
  const cases = [
    ['expired TTL', { credentialExpiresAt: PAST }, 'expired', 'expired', 'credential_expired'],
    ['revoked', { revoked: true }, 'revoked', 'expired', 'credential_revoked'],
    ['reauth', { needsReconnect: true }, 'reauth_required', 'expired', 'reconnect_required'],
    ['credential state expired', { credentialState: 'expired' }, 'expired', 'expired', 'credential_state_expired'],
    ['invalid expiry', { credentialExpiresAt: 'not-a-timestamp' }, 'unknown', 'unknown', 'credential_expiry_invalid'],
    ['missing expiry', { credentialExpiresAt: null }, 'unknown', 'unknown', 'credential_expiry_missing'],
  ];
  for (const [name, overrides, canonicalState, rowState, canonicalReason] of cases) {
    const record = mkConnection('github', overrides);
    const bundle = buildPluginHealthBundle({
      connections: { connections: [record], providers: [{ providerId: 'github', configured: true }] },
    }, { now: NOW });
    const canonical = canonicalOf(bundle, 'github');
    const row = rowOf(bundle, 'github');
    assert.equal(canonical.state, canonicalState, name);
    assert.equal(canonical.reason, canonicalReason, name);
    assert.equal(row.state, rowState, name);
    assert.equal(row.reason, canonicalReason, name);
    assert.notEqual(row.state, 'verified', name);
    assert.equal(row.liveVerification.verified, false, name);
    assert.equal(bundle.report.summary.stateCounts.verified, 0, name);
    const independent = derivePluginConnectionState(record, { now: NOW, providerConfigured: true });
    assert.deepEqual(
      {
        state: canonical.state, label: canonical.label, reason: canonical.reason, detail: canonical.detail,
        canReconnect: canonical.canReconnect, remedy: canonical.remedy, provisional: canonical.provisional,
        revoked: canonical.revoked, expiresAt: canonical.expiresAt, expiryStatus: canonical.expiryStatus,
        evaluatedAt: canonical.evaluatedAt, verifiedAt: canonical.verifiedAt, lastCheckedAt: canonical.lastCheckedAt,
      },
      independent,
      `${name}: canonical entry is the independent derivation`,
    );
  }

  // Positive control: the only Verified case is the valid verified record.
  const verified = buildPluginHealthBundle({
    connections: { connections: [mkConnection('github')], providers: [{ providerId: 'github', configured: true }] },
  }, { now: NOW });
  assert.equal(canonicalOf(verified, 'github').state, 'verified');
  assert.equal(rowOf(verified, 'github').state, 'verified');
  assert.equal(verified.report.summary.stateCounts.verified, 1);
});

test('SW-427 regression: receipts stay explicit-only and read-only flags hold across load/map/build', (t) => {
  const dir = tempDir(t);
  writeStore(dir, [scopeEntry('github', [mkConnection('github')])]);
  const sources = loadPluginHealthSources({
    dataDir: dir,
    scope: { userKey: OWNER, workspaceId: WORKSPACE },
    providers: makeProviders(),
  });
  assert.equal(sources.readOnly, true);
  assert.equal(sources.observed.readOnly, true);
  const mapped = mapPluginHealthInput(sources, { now: NOW });
  assert.equal(mapped.readOnly, true);
  assert.equal(mapped.provenance.readOnly, true);
  assert.equal(mapped.provenance.sources.liveEvidence.status, 'missing');
  const bundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.provenance.readOnly, true);
  assert.equal(bundle.report.summary.liveVerifiedCount, 0);
  assert.equal(rowOf(bundle, 'github').liveVerification.status, 'unknown');
  assert.equal(rowOf(bundle, 'github').state, 'verified');
  assert.equal(rowOf(bundle, 'github').liveVerification.verified, false);

  // A fixture receipt is explicitly rejected and never counted.
  const fixtureReceipt = buildPluginHealthBundle({
    connections: { connections: [], providers: makeProviders() },
    receipts: [liveReceipt({ fixture: true, source: 'fixture' })],
  }, { now: NOW });
  assert.equal(fixtureReceipt.report.summary.acceptedLiveReceipts, 0);
  assert.equal(fixtureReceipt.report.summary.liveVerifiedCount, 0);
  assert.ok(fixtureReceipt.report.summary.rejectedLiveReceipts.some((entry) => entry.reason === 'fixture_never_counts'));

  // One explicit valid live receipt is accepted (caller-supplied, never inferred).
  const explicit = buildPluginHealthBundle({
    connections: { connections: [], providers: makeProviders() },
    receipts: [liveReceipt()],
  }, { now: NOW });
  assert.equal(explicit.report.summary.acceptedLiveReceipts, 1);
  assert.equal(explicit.report.summary.liveVerifiedCount, 1);
  assert.equal(rowOf(explicit, 'github').liveVerification.verified, true);

  // Provider-only snapshot without a connections source stays fail-closed (G2 unchanged).
  const providerOnly = buildPluginHealthBundle({
    providers: [{ providerId: 'github', configured: true }],
  }, { now: NOW });
  assert.equal(rowOf(providerOnly, 'github').state, 'unknown');
  assert.equal(rowOf(providerOnly, 'github').reason, 'connections_source_missing');
});
