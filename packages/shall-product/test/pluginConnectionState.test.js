import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_ENTRIES } from '../../shall-plugins/src/catalog.js';
import { evaluatePluginHealth } from '../src/pluginHealth.js';
import {
  PLUGIN_CONNECTION_STATE_SCHEMA_VERSION,
  PLUGIN_CONNECTION_STATE_KIND,
  PLUGIN_CONNECTION_STATE_IDS,
  PLUGIN_CONNECTION_STATE_LABELS,
  PLUGIN_CONNECTION_STATE_REMEDIES,
  derivePluginConnectionState,
} from '../src/pluginConnectionState.js';

const NOW = '2026-12-23T00:00:00.000Z';
const FUTURE = '2027-01-01T00:00:00.000Z';
const PAST = '2026-12-22T00:00:00.000Z';

const OUTPUT_KEYS = [
  'canReconnect', 'detail', 'evaluatedAt', 'expiresAt', 'expiryStatus', 'label',
  'lastCheckedAt', 'provisional', 'reason', 'remedy', 'revoked', 'state', 'verifiedAt',
];

function record(overrides = {}) {
  return {
    status: 'Connected',
    credentialState: 'valid',
    credentialPresent: true,
    credentialExpiresAt: FUTURE,
    identityVerified: true,
    verifiedAt: '2026-12-22T09:00:00.000Z',
    lastCheckedAt: '2026-12-22T23:00:00.000Z',
    ...overrides,
  };
}

function derive(overrides = {}, now) {
  const options = now === undefined ? { now: NOW } : (now === null ? {} : { now });
  return derivePluginConnectionState(record(overrides), options);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function assertNeverVerified(result) {
  assert.notEqual(result.state, 'verified');
  assert.notEqual(result.label, 'Verified');
}

// Same real shape as the health evaluator's connection fixtures, so one record
// can be fed to both derivations verbatim.
function healthConnection(overrides = {}) {
  return {
    id: 'conn_github',
    providerId: 'github',
    status: 'Connected',
    credentialState: 'valid',
    credentialPresent: true,
    credentialExpiresAt: FUTURE,
    identityVerified: true,
    identityVerifiedAt: '2026-12-22T09:00:00.000Z',
    requestedScopes: ['repo:status', 'read:user'],
    grantedScopes: ['repo:status', 'read:user'],
    missingScopes: [],
    needsReconnect: false,
    errorCode: null,
    account: { displayName: 'Synthetic Owner' },
    ...overrides,
  };
}

function evaluateWithNow(connection, now, provider = { providerId: 'github', configured: true }) {
  const input = {
    catalog: CATALOG_ENTRIES,
    connections: { connections: connection ? [connection] : [], providers: [provider] },
    implementation: { records: { github: { kind: 'oauth-flow' } } },
    liveEvidence: { receipts: [] },
  };
  if (now !== undefined) input.now = now;
  const report = evaluatePluginHealth(input);
  return report.rows.find((row) => row.id === 'github');
}

// ---------------------------------------------------------------------------
// Contract, labels, remedies, reachability
// ---------------------------------------------------------------------------

test('exports the canonical nine-state contract with exact labels, remedies and all states reachable', () => {
  assert.equal(PLUGIN_CONNECTION_STATE_SCHEMA_VERSION, 1);
  assert.equal(PLUGIN_CONNECTION_STATE_KIND, 'shall.plugin-connection-state');
  assert.deepEqual([...PLUGIN_CONNECTION_STATE_IDS], [
    'verified', 'expired', 'revoked', 'reauth_required', 'limited',
    'available', 'config_required', 'unavailable', 'unknown',
  ]);
  assert.equal(new Set(PLUGIN_CONNECTION_STATE_IDS).size, 9);
  assert.deepEqual(Object.keys(PLUGIN_CONNECTION_STATE_LABELS).sort(), [...PLUGIN_CONNECTION_STATE_IDS].sort());
  assert.deepEqual(Object.keys(PLUGIN_CONNECTION_STATE_REMEDIES).sort(), [...PLUGIN_CONNECTION_STATE_IDS].sort());
  assert.ok(Object.isFrozen(PLUGIN_CONNECTION_STATE_IDS));
  assert.ok(Object.isFrozen(PLUGIN_CONNECTION_STATE_LABELS));
  assert.ok(Object.isFrozen(PLUGIN_CONNECTION_STATE_REMEDIES));
  for (const id of PLUGIN_CONNECTION_STATE_IDS) {
    assert.ok(PLUGIN_CONNECTION_STATE_LABELS[id].length > 0, `empty label for ${id}`);
    assert.ok(PLUGIN_CONNECTION_STATE_REMEDIES[id].length > 0, `empty remedy for ${id}`);
  }
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.verified, 'Verified');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.expired, 'Authentication Expired');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.revoked, 'Access Revoked');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.reauth_required, 'Reauthentication Required');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.limited, 'Limited Access');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.available, 'Available');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.config_required, 'Configuration Required');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.unavailable, 'Unavailable');
  assert.equal(PLUGIN_CONNECTION_STATE_LABELS.unknown, 'Unknown');
  assert.equal(PLUGIN_CONNECTION_STATE_REMEDIES.expired, 'reconnect');
  assert.equal(PLUGIN_CONNECTION_STATE_REMEDIES.revoked, 'reconnect');
  assert.equal(PLUGIN_CONNECTION_STATE_REMEDIES.reauth_required, 'reconnect');
  assert.equal(PLUGIN_CONNECTION_STATE_REMEDIES.limited, 'permission');
  assert.equal(PLUGIN_CONNECTION_STATE_REMEDIES.unknown, 'recheck');

  const results = [
    derive(),
    derive({ credentialExpiresAt: PAST }),
    derive({ revoked: true }),
    derive({ needsReconnect: true }),
    derive({ missingScopes: ['read:org'] }),
    derivePluginConnectionState(null, { now: NOW, providerConfigured: true }),
    derivePluginConnectionState(null, { now: NOW, providerConfigured: false }),
    derive({ status: 'Unavailable' }),
    derive({ status: 'Mystery' }),
  ];
  const seen = [...new Set(results.map((r) => r.state))].sort();
  assert.deepEqual(seen, [...PLUGIN_CONNECTION_STATE_IDS].sort());
  for (const result of results) {
    assert.equal(result.label, PLUGIN_CONNECTION_STATE_LABELS[result.state]);
    assert.equal(result.remedy, PLUGIN_CONNECTION_STATE_REMEDIES[result.state]);
  }
});

test('verified requires connected + identity proof + future expiry at explicit now; the result is strictly allow-listed', () => {
  const result = derive();
  assert.equal(result.state, 'verified');
  assert.equal(result.label, 'Verified');
  assert.equal(result.reason, 'identity_verified');
  assert.equal(result.canReconnect, false);
  assert.equal(result.remedy, 'none');
  assert.equal(result.provisional, false);
  assert.equal(result.revoked, false);
  assert.equal(result.expiresAt, FUTURE);
  assert.equal(result.expiryStatus, 'valid');
  assert.equal(result.evaluatedAt, NOW);
  assert.equal(result.verifiedAt, '2026-12-22T09:00:00.000Z');
  assert.equal(result.lastCheckedAt, '2026-12-22T23:00:00.000Z');
  assert.deepEqual(Object.keys(result).sort(), OUTPUT_KEYS);
  assert.match(result.detail, /identity is verified/i);
  assert.match(result.detail, /not live capability verification/i);

  // A valid verifiedAt alone is the verification evidence (SW-408 record shape).
  const byTimestamp = derive({ identityVerified: undefined });
  assert.equal(byTimestamp.state, 'verified');
  assert.equal(byTimestamp.reason, 'identity_verified');

  // identityVerified:true alone is also accepted (pluginHealth rule).
  const byFlag = derive({ verifiedAt: undefined, identityVerifiedAt: undefined });
  assert.equal(byFlag.state, 'verified');
  assert.equal(byFlag.verifiedAt, null);

  // A connected account without identity proof is Available, never Verified.
  const unverified = derive({ identityVerified: undefined, verifiedAt: undefined });
  assert.equal(unverified.state, 'available');
  assert.equal(unverified.reason, 'identity_not_verified');
  assert.equal(unverified.label, 'Available');
  assert.equal(unverified.canReconnect, true);
  assert.equal(unverified.remedy, 'connect');
  assertNeverVerified(unverified);
});

test('expiry boundary is inclusive (now >= expiry is expired; 1ms before is not)', () => {
  const expiry = '2026-12-23T00:00:00.000Z';
  const atBoundary = derivePluginConnectionState(record({ credentialExpiresAt: expiry }), { now: expiry });
  assert.equal(atBoundary.state, 'expired');
  assert.equal(atBoundary.reason, 'credential_expired');
  assert.equal(atBoundary.label, 'Authentication Expired');
  assert.equal(atBoundary.expiryStatus, 'expired');
  assert.equal(atBoundary.canReconnect, true);
  assert.equal(atBoundary.remedy, 'reconnect');
  assertNeverVerified(atBoundary);

  const before = new Date(Date.parse(expiry) - 1).toISOString();
  const justBefore = derivePluginConnectionState(record({ credentialExpiresAt: expiry }), { now: before });
  assert.equal(justBefore.state, 'verified');
  assert.equal(justBefore.expiryStatus, 'valid');

  const after = new Date(Date.parse(expiry) + 1).toISOString();
  const justAfter = derivePluginConnectionState(record({ credentialExpiresAt: expiry }), { now: after });
  assert.equal(justAfter.state, 'expired');
  assert.equal(justAfter.reason, 'credential_expired');

  // ISO string, epoch ms and Date now are equivalent and deterministic.
  const iso = derive();
  const epoch = derivePluginConnectionState(record(), { now: Date.parse(NOW) });
  const date = derivePluginConnectionState(record(), { now: new Date(NOW) });
  assert.deepEqual(iso, epoch);
  assert.deepEqual(iso, date);
});

test('absolute expiry source precedence mirrors pluginHealth (credentialExpiresAt, expiresAt, credentials.expiresAt, credential.expiresAt)', () => {
  assert.equal(derive({ credentialExpiresAt: PAST, expiresAt: FUTURE }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: null, expiresAt: FUTURE }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: undefined, expiresAt: FUTURE }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: undefined, expiresAt: PAST }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: undefined, credentials: { expiresAt: PAST } }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: undefined, credential: { expiresAt: PAST } }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: undefined, credential: { expiresAt: FUTURE } }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: Date.parse(FUTURE) }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: new Date(FUTURE) }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: Date.parse(PAST) }).state, 'expired');

  // The first raw expiry wins even when unreadable (never fall through to a
  // different field and claim Verified).
  const invalidFirst = derive({ credentialExpiresAt: 'not-a-date', expiresAt: FUTURE });
  assert.equal(invalidFirst.state, 'unknown');
  assert.equal(invalidFirst.reason, 'credential_expiry_invalid');
  assert.equal(invalidFirst.expiryStatus, 'invalid');
  assert.equal(invalidFirst.expiresAt, null);
});

test('expiresIn is a duration anchored to issuance, never to now; expiresIn:0 is already expired', () => {
  const zeroAnchored = derive({ credentialExpiresAt: undefined, expiresIn: 0 });
  assert.equal(zeroAnchored.state, 'expired');
  assert.equal(zeroAnchored.reason, 'credential_expired');
  assert.equal(zeroAnchored.expiryStatus, 'expired');
  assert.equal(zeroAnchored.expiresAt, '2026-12-22T09:00:00.000Z');

  const zeroUnanchored = derive({ credentialExpiresAt: undefined, expiresIn: 0, verifiedAt: undefined });
  assert.equal(zeroUnanchored.state, 'expired');
  assert.equal(zeroUnanchored.reason, 'credential_expired');
  assert.equal(zeroUnanchored.expiresAt, null);
  assertNeverVerified(zeroUnanchored);

  const zeroNoClock = derivePluginConnectionState(
    record({ credentialExpiresAt: undefined, expiresIn: 0 }),
    {},
  );
  assert.equal(zeroNoClock.state, 'unknown');
  assert.equal(zeroNoClock.reason, 'clock_required_for_expiry');

  const anchoredFuture = derive({
    credentialExpiresAt: undefined,
    expiresIn: 3600,
    verifiedAt: '2026-12-22T23:30:00.000Z',
  });
  assert.equal(anchoredFuture.state, 'verified');
  assert.equal(anchoredFuture.expiresAt, '2026-12-23T00:30:00.000Z');
  assert.equal(anchoredFuture.expiryStatus, 'valid');

  const stringSeconds = derive({
    credentialExpiresAt: undefined,
    expiresIn: '3600',
    verifiedAt: '2026-12-22T23:30:00.000Z',
  });
  assert.equal(stringSeconds.expiresAt, '2026-12-23T00:30:00.000Z');

  const anchoredPast = derive({
    credentialExpiresAt: undefined,
    expiresIn: 3600,
    verifiedAt: '2026-12-22T21:00:00.000Z',
  });
  assert.equal(anchoredPast.state, 'expired');
  assert.equal(anchoredPast.expiresAt, '2026-12-22T22:00:00.000Z');

  const issuedAtAnchor = derive({
    credentialExpiresAt: undefined,
    expiresIn: 600,
    verifiedAt: undefined,
    issuedAt: '2026-12-22T23:55:00.000Z',
  });
  assert.equal(issuedAtAnchor.state, 'verified');
  assert.equal(issuedAtAnchor.expiresAt, '2026-12-23T00:05:00.000Z');

  // A positive duration without an anchor can never slide forward with `now`.
  const unanchored = derive({ credentialExpiresAt: undefined, expiresIn: 3600, verifiedAt: undefined });
  assert.equal(unanchored.state, 'unknown');
  assert.equal(unanchored.reason, 'credential_expiry_unanchored');
  assert.equal(unanchored.expiryStatus, 'unanchored');
  assert.equal(unanchored.expiresAt, null);
  assert.equal(unanchored.provisional, true);
  assertNeverVerified(unanchored);

  for (const bad of [-1, 'soon', Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = derive({ credentialExpiresAt: undefined, expiresIn: bad });
    assert.equal(result.state, 'unknown');
    assert.equal(result.reason, 'credential_expiry_invalid');
    assertNeverVerified(result);
  }

  // An absolute expiry always wins over expiresIn.
  assert.equal(derive({ expiresIn: 0 }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: undefined, expiresAt: FUTURE, expiresIn: 0 }).state, 'verified');
  assert.equal(derive({ credentialExpiresAt: null, expiresIn: 0 }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: null, expiresIn: 0 }).expiryStatus, 'expired');
});

// ---------------------------------------------------------------------------
// Expired / revoked markers never yield Verified
// ---------------------------------------------------------------------------

test('every expired marker overrides identityVerified:true and a future expiry timestamp', () => {
  const cases = [
    ['credentialState expired', { credentialState: 'expired' }, 'expired', 'credential_state_expired'],
    ['credentialState EXPIRED', { credentialState: 'EXPIRED' }, 'expired', 'credential_state_expired'],
    ['errorCode credential_expired', { errorCode: 'credential_expired' }, 'expired', 'credential_error_credential_expired'],
    ['errorCode token_expired', { errorCode: 'token_expired' }, 'expired', 'credential_error_token_expired'],
    ['status Expired', { status: 'Expired' }, 'expired', 'connection_status_expired'],
    ['status Authentication Expired', { status: 'Authentication Expired' }, 'expired', 'connection_status_expired'],
    ['expiry in the past', { credentialExpiresAt: PAST }, 'expired', 'credential_expired'],
    ['expiry equals now', { credentialExpiresAt: NOW }, 'expired', 'credential_expired'],
    ['needsReconnect beats credentialState expired', { needsReconnect: true, credentialState: 'expired' }, 'reauth_required', 'reconnect_required'],
    ['status Reconnect required beats expired state', { status: 'Reconnect required', credentialState: 'expired', errorCode: 'credential_expired' }, 'reauth_required', 'reconnect_required'],
  ];
  for (const [name, overrides, expectedState, expectedReason] of cases) {
    const result = derive(overrides);
    assert.equal(result.state, expectedState, name);
    assert.equal(result.reason, expectedReason, name);
    assertNeverVerified(result);
    assert.equal(result.provisional, false, name);
    assert.equal(result.canReconnect, true, name);
    assert.equal(result.remedy, 'reconnect', name);
  }
});

test('every revoked marker variant yields revoked, never Verified', () => {
  const variants = [
    ['revoked:true', { revoked: true }],
    ['revokedAt ISO', { revokedAt: '2026-12-22T00:00:00.000Z' }],
    ['revokedAt unreadable but present', { revokedAt: 'not a timestamp but still a revocation marker' }],
    ['revokedAt epoch 0', { revokedAt: 0 }],
    ['status Revoked', { status: 'Revoked' }],
    ['status access_revoked', { status: 'access_revoked' }],
    ['credentialState revoked', { credentialState: 'revoked' }],
    ['errorCode credential_revoked', { errorCode: 'credential_revoked' }],
  ];
  for (const [name, overrides] of variants) {
    const result = derive(overrides);
    assert.equal(result.state, 'revoked', name);
    assert.equal(result.label, 'Access Revoked', name);
    assert.equal(result.reason, 'credential_revoked', name);
    assert.equal(result.revoked, true, name);
    assert.equal(result.canReconnect, true, name);
    assert.equal(result.remedy, 'reconnect', name);
    assert.equal(result.provisional, false, name);
    assertNeverVerified(result);
  }
  // revoked:false alone is not a revocation marker.
  assert.equal(derive({ revoked: false }).state, 'verified');
});

test('revoked precedence wins over expiry, reauth, limited, missing expiry, disconnected, config and unavailable markers', () => {
  const combos = [
    { revoked: true, credentialExpiresAt: PAST },
    { revoked: true, credentialExpiresAt: NOW },
    { revoked: true, credentialExpiresAt: 'not-a-date' },
    { revoked: true, credentialExpiresAt: undefined },
    { revoked: true, credentialState: 'expired' },
    { revoked: true, credentialState: 'missing' },
    { revoked: true, credentialState: 'removed' },
    { revoked: true, needsReconnect: true },
    { revoked: true, errorCode: 'credential_expired' },
    { revoked: true, errorCode: 'refresh_failed' },
    { revoked: true, credentialPresent: false },
    { revoked: true, missingScopes: ['read:org'] },
    { revoked: true, status: 'Connected · Limited' },
    { revoked: true, status: 'Unavailable' },
    { revoked: true, status: 'Configuration required' },
    { revoked: true, status: 'Disconnected' },
    { revoked: true, status: 'Reconnect required' },
    { revoked: true, status: 'Expired' },
    { revoked: true, status: 'Revoked' },
    { revokedAt: '2026-12-22T00:00:00.000Z', needsReconnect: true, credentialExpiresAt: PAST },
    // Every conflicting marker at once.
    {
      revoked: true, revokedAt: NOW, status: 'Revoked', credentialState: 'expired',
      credentialPresent: false, needsReconnect: true, errorCode: 'refresh_failed',
      missingScopes: ['read:org'], credentialExpiresAt: PAST,
    },
  ];
  for (const overrides of combos) {
    const result = derivePluginConnectionState(
      healthConnection({ ...overrides, verifiedAt: '2026-12-22T09:00:00.000Z' }),
      { now: NOW },
    );
    assert.equal(result.state, 'revoked', JSON.stringify(overrides));
    assert.equal(result.revoked, true);
    assertNeverVerified(result);
  }
  // Revocation markers on a null/missing record are irrelevant: no record is Unknown.
  assert.equal(derivePluginConnectionState(null, { now: NOW }).state, 'unknown');
});

test('reauthentication markers yield reauth_required (with reconnect=yes), never Verified', () => {
  const cases = [
    ['needsReconnect:true', { needsReconnect: true }, 'reconnect_required'],
    ['status Reconnect required', { status: 'Reconnect required' }, 'reconnect_required'],
    ['status reconnect_required', { status: 'reconnect_required' }, 'reconnect_required'],
    ['status Reauthentication Required', { status: 'Reauthentication Required' }, 'reconnect_required'],
    ['status Reauth required', { status: 'Reauth required' }, 'reconnect_required'],
    ['status Reauthorization required', { status: 'Reauthorization required' }, 'reconnect_required'],
    ['credentialState missing', { credentialState: 'missing' }, 'credential_state_missing'],
    ['credentialState removed', { credentialState: 'removed' }, 'credential_state_removed'],
    ['credentialPresent false', { credentialPresent: false }, 'credential_missing'],
    ['errorCode credential_missing', { errorCode: 'credential_missing' }, 'credential_error_credential_missing'],
    ['errorCode reconnect_required', { errorCode: 'reconnect_required' }, 'reconnect_required'],
    ['errorCode refresh_failed', { errorCode: 'refresh_failed' }, 'credential_error_refresh_failed'],
    ['errorCode invalid_grant', { errorCode: 'invalid_grant' }, 'credential_error_invalid_grant'],
    ['errorCode unauthorized', { errorCode: 'unauthorized' }, 'credential_error_unauthorized'],
  ];
  for (const [name, overrides, expectedReason] of cases) {
    const result = derive(overrides);
    assert.equal(result.state, 'reauth_required', name);
    assert.equal(result.label, 'Reauthentication Required', name);
    assert.equal(result.reason, expectedReason, name);
    assert.equal(result.canReconnect, true, name);
    assert.equal(result.remedy, 'reconnect', name);
    assert.equal(result.provisional, false, name);
    assertNeverVerified(result);
  }
});

// ---------------------------------------------------------------------------
// Limited / available / config_required / unavailable
// ---------------------------------------------------------------------------

test('limited covers limited statuses and partial grants; it beats Verified but not expiry', () => {
  const byStatus = derive({ status: 'Connected · Limited', missingScopes: [] });
  assert.equal(byStatus.state, 'limited');
  assert.equal(byStatus.reason, 'limited_grant');
  assert.equal(byStatus.label, 'Limited Access');
  assert.equal(byStatus.canReconnect, true);
  assert.equal(byStatus.remedy, 'permission');
  assertNeverVerified(byStatus);

  assert.equal(derive({ status: 'Connected Limited', missingScopes: [] }).state, 'limited');
  assert.equal(derive({ status: 'Limited', missingScopes: [] }).state, 'limited');

  const oneMissing = derive({ missingScopes: ['read:org'] });
  assert.equal(oneMissing.state, 'limited');
  assert.equal(oneMissing.reason, 'missing_scopes');
  assert.match(oneMissing.detail, /1 requested scope was not granted/);

  const derivedMissing = derive({ requestedScopes: ['a', 'b', 'c'], grantedScopes: ['a'], missingScopes: undefined });
  assert.equal(derivedMissing.state, 'limited');
  assert.equal(derivedMissing.reason, 'missing_scopes');
  assert.match(derivedMissing.detail, /2 requested scopes were not granted/);

  const union = derive({
    requestedScopes: ['a', 'b'], grantedScopes: ['a'], missingScopes: ['z', 'z'],
  });
  assert.equal(union.state, 'limited');
  assert.match(union.detail, /2 requested scopes were not granted/);

  // Empty explicit missingScopes with a full grant is Verified again.
  assert.equal(derive({ missingScopes: [], requestedScopes: ['a'], grantedScopes: ['a'] }).state, 'verified');

  // Bad-credential markers and expiry beat Limited.
  const expiredLimited = derive({ missingScopes: ['read:org'], credentialExpiresAt: PAST });
  assert.equal(expiredLimited.state, 'expired');
  assert.equal(derive({ needsReconnect: true, missingScopes: ['read:org'] }).state, 'reauth_required');
  assert.equal(derive({ revoked: true, missingScopes: ['read:org'] }).state, 'revoked');
});

test('available covers a connected-but-unverified account and a configured provider with no account', () => {
  const connectedUnverified = derive({ identityVerified: undefined, verifiedAt: undefined });
  assert.equal(connectedUnverified.state, 'available');
  assert.equal(connectedUnverified.reason, 'identity_not_verified');
  assert.equal(connectedUnverified.canReconnect, true);
  assert.equal(connectedUnverified.remedy, 'connect');
  assertNeverVerified(connectedUnverified);

  // Explicit identityVerified:false contradicts verifiedAt (fail closed).
  assert.equal(derive({ identityVerified: false }).state, 'available');
  // An unreadable verifiedAt is not verification evidence.
  assert.equal(derive({ identityVerified: undefined, verifiedAt: 'not-a-date' }).state, 'available');

  for (const options of [
    { now: NOW, providerConfigured: true },
    { now: NOW, configured: true },
  ]) {
    const result = derivePluginConnectionState(null, options);
    assert.equal(result.state, 'available');
    assert.equal(result.reason, 'provider_configured_no_account');
    assert.equal(result.canReconnect, false);
    assert.equal(result.remedy, 'connect');
    assert.equal(result.provisional, false);
    assert.equal(result.expiresAt, null);
    assert.equal(result.expiryStatus, 'missing');
  }
  assert.equal(derivePluginConnectionState(null, { now: NOW, providerConfigured: true }).label, 'Available');

  // Provider configuration may live on the record (including a disconnected one).
  assert.equal(derivePluginConnectionState({ providerConfigured: true }, { now: NOW }).state, 'available');
  assert.equal(derive({ status: 'Disconnected', providerConfigured: true }).state, 'available');
  assert.equal(derive({ status: 'Disconnected', configured: true }).state, 'available');
  // A provider marker never overrides an active connection: Connected + identity
  // proof + future expiry is still Verified even when configured:true is present.
  assert.equal(derive({ configured: true }).state, 'verified');
  // Non-boolean configuration is not a fact.
  assert.equal(derivePluginConnectionState(null, { now: NOW, providerConfigured: 'yes' }).state, 'unknown');

  // A missing expiry still blocks a verified/available connection claim.
  const noExpiry = derive({ identityVerified: undefined, verifiedAt: undefined, credentialExpiresAt: undefined });
  assert.equal(noExpiry.state, 'unknown');
  assert.equal(noExpiry.reason, 'credential_expiry_missing');
});

test('config_required and unavailable are honest non-reconnect states', () => {
  for (const status of ['Configuration required', 'configuration-required', 'config_required', 'Not configured', 'Unconfigured']) {
    const result = derive({ status });
    assert.equal(result.state, 'config_required', status);
    assert.equal(result.label, 'Configuration Required', status);
    assert.equal(result.canReconnect, false, status);
    assert.equal(result.remedy, 'configure', status);
    assert.equal(result.provisional, false, status);
    assertNeverVerified(result);
  }
  const fromProvider = derivePluginConnectionState(null, { now: NOW, providerConfigured: false });
  assert.equal(fromProvider.state, 'config_required');
  assert.equal(fromProvider.reason, 'provider_not_configured');
  assert.equal(fromProvider.canReconnect, false);

  assert.equal(derivePluginConnectionState(null, { now: NOW, configured: false }).state, 'config_required');
  assert.equal(derive({ status: 'Disconnected', configured: false }).state, 'config_required');
  assert.equal(derive({ status: 'Disconnected', providerConfigured: false }).state, 'config_required');
  assert.equal(derive({ status: 'Disconnected', configured: false }).reason, 'provider_not_configured');

  for (const status of ['Unavailable', 'not available', 'blocked', 'not implemented', 'not-supported', 'service_unavailable', 'provider unavailable']) {
    const result = derive({ status });
    assert.equal(result.state, 'unavailable', status);
    assert.equal(result.label, 'Unavailable', status);
    assert.equal(result.canReconnect, false, status);
    assert.equal(result.remedy, 'configure', status);
    assert.equal(result.provisional, false, status);
    assertNeverVerified(result);
  }
  // Status-decided terminal states do not need a credential expiry.
  assert.equal(derive({ status: 'Unavailable', credentialExpiresAt: undefined }).state, 'unavailable');
  assert.equal(derive({ status: 'Configuration required', credentialExpiresAt: undefined }).state, 'config_required');
  // Expired credential markers still take precedence over an unavailable status.
  assert.equal(derive({ status: 'Unavailable', credentialState: 'expired' }).state, 'expired');
});

// ---------------------------------------------------------------------------
// Missing / unknown / clock / expiry problems
// ---------------------------------------------------------------------------

test('missing, malformed and unrecognised records are Unknown with stable reasons (never Available/Verified)', () => {
  for (const [name, value, expectedReason] of [
    ['null', null, 'connection_record_missing'],
    ['undefined', undefined, 'connection_record_missing'],
    ['array', [], 'connection_record_invalid'],
    ['string', 'Connected', 'connection_record_invalid'],
    ['number', 42, 'connection_record_invalid'],
    ['empty object', {}, 'connection_status_missing'],
    ['no status', { foo: 'bar' }, 'connection_status_missing'],
  ]) {
    const result = derivePluginConnectionState(value, { now: NOW });
    assert.equal(result.state, 'unknown', name);
    assert.equal(result.label, 'Unknown', name);
    assert.equal(result.reason, expectedReason, name);
    assert.equal(result.canReconnect, false, name);
    assert.equal(result.remedy, 'recheck', name);
    assert.equal(result.provisional, true, name);
    assertNeverVerified(result);
  }
  const unrecognized = derive({ status: 'Mystery state' });
  assert.equal(unrecognized.state, 'unknown');
  assert.equal(unrecognized.reason, 'connection_status_unrecognized');
  assert.equal(unrecognized.provisional, true);

  const disconnected = derive({ status: 'Disconnected' });
  assert.equal(disconnected.state, 'unknown');
  assert.equal(disconnected.reason, 'no_active_connection');
  assert.equal(disconnected.provisional, true);
  assert.equal(derive({ status: 'Disconnected', credentialExpiresAt: undefined }).state, 'unknown');
});

test('a missing expiry is Unknown (provisional), never Verified and never treated as permanent', () => {
  const withoutExpiry = record();
  delete withoutExpiry.credentialExpiresAt;

  const missing = derivePluginConnectionState(withoutExpiry, { now: NOW });
  assert.equal(missing.state, 'unknown');
  assert.equal(missing.reason, 'credential_expiry_missing');
  assert.equal(missing.label, 'Unknown');
  assert.equal(missing.provisional, true);
  assert.equal(missing.expiresAt, null);
  assert.equal(missing.expiryStatus, 'missing');
  assert.equal(missing.canReconnect, false);
  assert.equal(missing.remedy, 'recheck');
  assertNeverVerified(missing);
  assert.match(missing.detail, /not a permanent state/i);

  // Missing expiry blocks Verified even when identity is explicitly verified —
  // and an expired credentialState still wins over missing expiry.
  assert.equal(derive({ credentialExpiresAt: undefined, identityVerified: true }).state, 'unknown');
  assert.equal(derive({ credentialExpiresAt: undefined, credentialState: 'expired' }).state, 'expired');
  assert.equal(derive({ credentialExpiresAt: undefined, revoked: true }).state, 'revoked');
  assert.equal(derive({ credentialExpiresAt: undefined, needsReconnect: true }).state, 'reauth_required');
  assert.equal(derive({ credentialExpiresAt: undefined, status: 'Unavailable' }).state, 'unavailable');

  // Unknown is provisional: once the expiry fact arrives, the same identity
  // facts derive Verified. It was never a permanent "never expires" verdict.
  const later = derivePluginConnectionState({ ...withoutExpiry, credentialExpiresAt: FUTURE }, { now: NOW });
  assert.equal(missing.provisional, true);
  assert.equal(later.state, 'verified');
  assert.equal(later.provisional, false);

  const invalid = derive({ credentialExpiresAt: 'not-a-date' });
  assert.equal(invalid.state, 'unknown');
  assert.equal(invalid.reason, 'credential_expiry_invalid');
  assert.equal(invalid.expiryStatus, 'invalid');
  assert.equal(invalid.provisional, true);
  assertNeverVerified(invalid);
});

test('expiry needs an explicit valid now: missing clock -> Unknown, invalid clock -> TypeError', () => {
  const noClock = derivePluginConnectionState(record(), {});
  assert.equal(noClock.state, 'unknown');
  assert.equal(noClock.reason, 'clock_required_for_expiry');
  assert.equal(noClock.expiryStatus, 'unchecked');
  assert.equal(noClock.evaluatedAt, null);
  assert.equal(noClock.provisional, true);
  assertNeverVerified(noClock);

  assert.equal(derivePluginConnectionState(record(), null).reason, 'clock_required_for_expiry');
  assert.equal(derivePluginConnectionState(record(), { now: null }).reason, 'clock_required_for_expiry');
  assert.equal(derivePluginConnectionState(record(), { now: undefined }).reason, 'clock_required_for_expiry');

  // A record with no expiry does not need a clock; the clock is only required
  // when a comparison is made (status-decided states still decide without now).
  assert.equal(derivePluginConnectionState(null, { now: NOW }).state, 'unknown');
  assert.equal(derivePluginConnectionState({ status: 'Unavailable' }, {}).state, 'unavailable');
  assert.equal(derivePluginConnectionState(record({ credentialExpiresAt: undefined }), {}).state, 'unknown');

  for (const badNow of ['not-a-date', '', {}, [], true, new Date('not-a-date'), Number.NaN]) {
    assert.throws(
      () => derivePluginConnectionState(record(), { now: badNow }),
      TypeError,
      `expected TypeError for now=${String(badNow)}`,
    );
  }
  // Validate the clock even if the record would otherwise decide on its own.
  assert.throws(() => derivePluginConnectionState({ status: 'Unavailable' }, { now: 'bad' }), TypeError);
  assert.throws(() => derivePluginConnectionState(record(), 'now'), TypeError);
  assert.throws(() => derivePluginConnectionState(record(), []), TypeError);
});

// ---------------------------------------------------------------------------
// Secret-free output, purity, determinism
// ---------------------------------------------------------------------------

test('output is secret-free: no raw record text is copied for any allow-listed input field', () => {
  const secret = ['ghp_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join('');
  const jwt = ['eyJ', 'aaaa', 'bbbb', 'cccc'].join('.');
  const bearer = ['Bearer ', secret].join(' ');

  const polluted = record({
    errorCode: secret,
    errorMessage: bearer,
    providerError: secret,
    accessToken: secret,
    refreshToken: jwt,
    authorization: bearer,
    credentials: { accessToken: secret, expiresAt: FUTURE },
    credential: { accessToken: jwt, expiresAt: FUTURE },
    config: { clientSecret: secret },
    account: { displayName: secret, email: jwt },
    raw: { token: secret },
  });
  const result = derivePluginConnectionState(polluted, { now: NOW });
  assert.equal(result.state, 'verified');
  const serialized = JSON.stringify(result);
  for (const value of [secret, jwt, bearer, 'ghp_', 'Bearer ']) {
    assert.equal(serialized.includes(value), false, `secret leaked: ${value}`);
  }
  assert.deepEqual(Object.keys(result).sort(), OUTPUT_KEYS);

  // Secret-shaped values in status/credentialState/revokedAt are only compared
  // (never echoed); outcomes stay honest and the output stays clean.
  for (const [overrides, expectedState] of [
    [{ status: secret }, 'unknown'],
    [{ credentialState: secret }, 'verified'],
    [{ errorCode: bearer }, 'verified'],
    [{ revokedAt: secret }, 'revoked'],
  ]) {
    const out = derive(overrides);
    assert.equal(out.state, expectedState);
    const text = JSON.stringify(out);
    for (const value of [secret, jwt, bearer, 'ghp_']) {
      assert.equal(text.includes(value), false, `secret leaked for ${JSON.stringify(overrides)}`);
    }
  }

  // Every string field is either a static label/detail/reason or an ISO time.
  const shape = derive();
  for (const [key, value] of Object.entries(shape)) {
    if (typeof value === 'boolean' || value === null) continue;
    assert.equal(typeof value, 'string', key);
  }
  for (const key of ['expiresAt', 'evaluatedAt', 'verifiedAt', 'lastCheckedAt']) {
    const value = shape[key];
    if (value !== null) assert.equal(new Date(value).toISOString(), value, key);
  }
  // Timestamp fields accept the pluginHealth aliases and normalise them.
  const aliased = derive({ verifiedAt: undefined, identityVerifiedAt: '2026-12-22T09:00:00.000Z', lastCheckedAt: undefined, checkedAt: NOW });
  assert.equal(aliased.verifiedAt, '2026-12-22T09:00:00.000Z');
  assert.equal(aliased.lastCheckedAt, NOW);
  const unreadableTimes = derive({ identityVerified: undefined, verifiedAt: 'nope', identityVerifiedAt: 'nope', lastCheckedAt: 'nope', checkedAt: 'nope' });
  assert.equal(unreadableTimes.verifiedAt, null);
  assert.equal(unreadableTimes.lastCheckedAt, null);
  assert.equal(unreadableTimes.state, 'available');
});

test('derivation is pure, deterministic and does not mutate frozen inputs', () => {
  const frozenRecord = deepFreeze(record());
  const frozenOptions = deepFreeze({ now: NOW, providerConfigured: true });
  const snapshot = JSON.stringify(frozenRecord);

  const first = derivePluginConnectionState(frozenRecord, frozenOptions);
  const second = derivePluginConnectionState(frozenRecord, frozenOptions);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(frozenRecord), snapshot);

  // Same record with different clocks is judged independently; nothing cached.
  const expired = derivePluginConnectionState(frozenRecord, { now: FUTURE });
  assert.equal(expired.state, 'expired');
  assert.equal(first.state, 'verified');

  // Options that are not an object are rejected; null options behave as empty.
  assert.throws(() => derivePluginConnectionState(record(), 'NOW'), TypeError);
  assert.throws(() => derivePluginConnectionState(record(), []), TypeError);
  assert.equal(derivePluginConnectionState(record(), null).state, 'unknown');
});

// ---------------------------------------------------------------------------
// Consistency with the canonical pluginHealth evaluator
// ---------------------------------------------------------------------------

test('shared markers derive the same health facts as evaluatePluginHealth (real 40-entry catalog)', () => {
  const parity = [
    ['verified', {}, 'verified', 'verified'],
    ['limited', { missingScopes: ['read:org'] }, 'limited', 'limited'],
    ['expired past expiry', { credentialExpiresAt: PAST }, 'expired', 'expired'],
    ['expired credential state', { credentialState: 'expired' }, 'expired', 'expired'],
    ['expired error code', { errorCode: 'credential_expired' }, 'expired', 'expired'],
    ['reconnect required', { needsReconnect: true }, 'reauth_required', 'expired'],
    ['revoked flag', { revoked: true }, 'revoked', 'expired'],
    ['revoked status', { status: 'Revoked' }, 'revoked', 'expired'],
    ['revoked error code', { errorCode: 'credential_revoked' }, 'revoked', 'expired'],
    ['missing credential state', { credentialState: 'missing' }, 'reauth_required', 'expired'],
    ['credentialPresent false', { credentialPresent: false }, 'reauth_required', 'expired'],
    ['connected unverified', { identityVerified: false, identityVerifiedAt: null }, 'available', 'connected'],
    ['invalid expiry', { credentialExpiresAt: 'not-a-date' }, 'unknown', 'unknown'],
  ];
  for (const [name, overrides, expectedOwnState, expectedHealthState] of parity) {
    const connection = healthConnection(overrides);
    const own = derivePluginConnectionState(connection, { now: NOW });
    const row = evaluateWithNow(connection, NOW);
    assert.equal(own.state, expectedOwnState, `${name}: own state`);
    assert.equal(row.state, expectedHealthState, `${name}: health state`);
    if (['expired', 'revoked', 'reauth_required'].includes(expectedOwnState)) {
      assertNeverVerified(own);
      assert.equal(row.state, 'expired', `${name}: health expired class`);
    }
  }

  // Reason parity for the shared expiry/revocation facts.
  assert.equal(evaluateWithNow(healthConnection({ credentialExpiresAt: PAST }), NOW).reason, 'credential_expired');
  assert.equal(evaluateWithNow(healthConnection({ needsReconnect: true }), NOW).reason, 'reconnect_required');
  assert.equal(evaluateWithNow(healthConnection({ revoked: true }), NOW).reason, 'credential_revoked');
  assert.equal(derive({ needsReconnect: true }).reason, 'reconnect_required');
  assert.equal(derive({ revoked: true }).reason, 'credential_revoked');

  // Provider flow with no account: configured -> Available, not configured ->
  // Configuration Required (both sides agree).
  const configuredRow = evaluateWithNow(null, NOW, { providerId: 'github', configured: true });
  assert.equal(configuredRow.state, 'available');
  assert.equal(configuredRow.reason, 'oauth_flow_configured');
  const configuredOwn = derivePluginConnectionState(null, { now: NOW, providerConfigured: true });
  assert.equal(configuredOwn.state, 'available');
  assert.equal(configuredOwn.reason, 'provider_configured_no_account');

  const unconfiguredRow = evaluateWithNow(null, NOW, { providerId: 'github', configured: false });
  assert.equal(unconfiguredRow.state, 'configuration-required');
  assert.equal(unconfiguredRow.reason, 'provider_not_configured');
  const unconfiguredOwn = derivePluginConnectionState(null, { now: NOW, providerConfigured: false });
  assert.equal(unconfiguredOwn.state, 'config_required');
  assert.equal(unconfiguredOwn.reason, 'provider_not_configured');

  // Expiry with no explicit clock is Unknown on both sides for the same reason.
  const noClockRow = evaluateWithNow(healthConnection(), undefined);
  assert.equal(noClockRow.state, 'unknown');
  assert.equal(noClockRow.reason, 'clock_required_for_expiry');
  const noClockOwn = derivePluginConnectionState(healthConnection(), {});
  assert.equal(noClockOwn.state, 'unknown');
  assert.equal(noClockOwn.reason, 'clock_required_for_expiry');

  // SW-412 alignment: the evaluator now adopts the canonical missing-expiry
  // strictness. A Connected, identity-verified record with NO expiry is
  // Unknown (credential_expiry_missing) on both sides — expiry absence is not
  // proof of permanent validity, so it must never be Verified.
  const noExpiryConnection = healthConnection({ credentialExpiresAt: null });
  const aligned = evaluateWithNow(noExpiryConnection, NOW);
  assert.equal(aligned.state, 'unknown');
  assert.equal(aligned.reason, 'credential_expiry_missing');
  const tightened = derivePluginConnectionState(noExpiryConnection, { now: NOW });
  assert.equal(tightened.state, 'unknown');
  assert.equal(tightened.reason, 'credential_expiry_missing');
  assert.equal(tightened.provisional, true);
});
