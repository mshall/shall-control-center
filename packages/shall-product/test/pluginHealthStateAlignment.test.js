import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_ENTRIES } from '../../shall-plugins/src/catalog.js';
import {
  evaluatePluginHealth,
  liveReceiptsFromCatalogSnapshot,
} from '../src/pluginHealth.js';
import { derivePluginConnectionState } from '../src/pluginConnectionState.js';

const NOW = '2026-12-23T00:00:00.000Z';
const FUTURE = '2027-01-01T00:00:00.000Z';
const PAST = '2026-12-22T00:00:00.000Z';

function connection(overrides = {}) {
  return {
    id: 'conn_github',
    providerId: 'github',
    account: { displayName: 'Synthetic Owner' },
    identityVerified: true,
    identityVerifiedAt: '2026-12-22T09:00:00.000Z',
    status: 'Connected',
    credentialPresent: true,
    credentialState: 'valid',
    credentialExpiresAt: FUTURE,
    requestedScopes: ['repo:status', 'read:user'],
    grantedScopes: ['repo:status', 'read:user'],
    missingScopes: [],
    needsReconnect: false,
    errorCode: null,
    isDefault: true,
    ...overrides,
  };
}

function inputFor(record, overrides = {}) {
  const connections = record === null
    ? { connections: [], providers: [{ providerId: 'github', configured: true }] }
    : { connections: [record], providers: [{ providerId: 'github', configured: true }] };
  return {
    catalog: CATALOG_ENTRIES,
    now: NOW,
    connections,
    implementation: { records: { github: { kind: 'oauth-flow' } } },
    liveEvidence: { receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES) },
    ...overrides,
  };
}

function reportAt(record, now = NOW, overrides = {}) {
  return evaluatePluginHealth(inputFor(record, { now, ...overrides }));
}

function githubOf(report) {
  const row = report.rows.find((candidate) => candidate.id === 'github');
  assert.ok(row, 'missing github row');
  return row;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test('canonical connection states map onto the pluginHealth vocabulary and expose the derivation', () => {
  const cases = [
    ['verified', {}, 'verified', 'verified'],
    ['expired', { credentialExpiresAt: PAST }, 'expired', 'expired'],
    ['revoked', { revoked: true }, 'revoked', 'expired'],
    ['reauth_required', { needsReconnect: true }, 'reauth_required', 'expired'],
    ['limited', { missingScopes: ['read:org'] }, 'limited', 'limited'],
    ['available identity unverified', { identityVerified: false, identityVerifiedAt: null }, 'available', 'connected'],
    ['config_required', { status: 'Configuration required' }, 'config_required', 'configuration-required'],
    ['unavailable', { status: 'Blocked' }, 'unavailable', 'unavailable'],
    ['unknown', { status: 'Something else' }, 'unknown', 'unknown'],
  ];
  for (const [name, overrides, canonicalState, healthState] of cases) {
    const record = connection(overrides);
    const row = githubOf(reportAt(record));
    const canonical = derivePluginConnectionState(record, { now: NOW });
    assert.equal(canonical.state, canonicalState, `${name}: canonical state`);
    assert.equal(row.state, healthState, `${name}: pluginHealth state`);
    assert.equal(row.reason, canonical.reason, `${name}: reason`);
    assert.deepEqual(row.connectionState, canonical, `${name}: exposed derivation`);
  }

  // A chosen record with no status but an explicit configured fact follows the
  // canonical available(provider_configured_no_account) path.
  const configured = connection({ status: undefined, providerConfigured: true });
  const configuredRow = githubOf(reportAt(configured));
  const configuredCanonical = derivePluginConnectionState(configured, { now: NOW });
  assert.equal(configuredCanonical.state, 'available');
  assert.equal(configuredCanonical.reason, 'provider_configured_no_account');
  assert.equal(configuredRow.state, 'available');
  assert.equal(configuredRow.reason, 'provider_configured_no_account');
  assert.deepEqual(configuredRow.connectionState, configuredCanonical);

  // Non-connection states still carry no connection derivation.
  const catalogOnly = evaluatePluginHealth({ catalog: CATALOG_ENTRIES });
  assert.equal(catalogOnly.rows.every((row) => row.connectionState === null), true);
});

test('missing expiry is Unknown (provisional), never Verified — the canonical strictness applies to pluginHealth', () => {
  const noExpiry = connection({ credentialExpiresAt: null });
  let row = githubOf(reportAt(noExpiry));
  assert.equal(row.state, 'unknown');
  assert.equal(row.reason, 'credential_expiry_missing');
  assert.equal(row.stateLabel, 'Unknown');
  assert.equal(row.remedy.kind, 'recheck');
  assert.equal(row.connectionState.state, 'unknown');
  assert.equal(row.connectionState.provisional, true);
  assert.equal(row.connectionState.expiryStatus, 'missing');
  assert.equal(row.credential.expiresAt, null);
  assert.equal(row.credential.expired, false);
  assert.match(row.summary, /not a permanent state/i);
  assert.equal(row.liveVerification.verified, false);

  // Without an explicit clock a missing expiry is still the missing-expiry
  // reason (not a clock error): there is nothing to compare.
  row = githubOf(evaluatePluginHealth(inputFor(noExpiry, { now: undefined })));
  assert.equal(row.state, 'unknown');
  assert.equal(row.reason, 'credential_expiry_missing');

  // Identity evidence alone is not proof of a current credential.
  const proofWithoutExpiry = connection({
    identityVerified: undefined,
    credentialExpiresAt: undefined,
    verifiedAt: '2026-12-22T09:00:00.000Z',
  });
  assert.equal(derivePluginConnectionState(proofWithoutExpiry, { now: NOW }).state, 'unknown');
  assert.equal(githubOf(reportAt(proofWithoutExpiry)).state, 'unknown');

  // Adding the expiry fact re-derives Verified (Unknown is not cached).
  row = githubOf(reportAt(connection()));
  assert.equal(row.state, 'verified');
  assert.equal(row.reason, 'identity_verified');

  // Invalid expiry stays Unknown with the canonical reason and is provisional.
  row = githubOf(reportAt(connection({ credentialExpiresAt: 'not-a-date' })));
  assert.equal(row.state, 'unknown');
  assert.equal(row.reason, 'credential_expiry_invalid');
  assert.equal(row.connectionState.provisional, true);
});

test('revoked, reauth-required and expired canonical markers never reach Verified', () => {
  const cases = [
    ['revokedAt present (even unreadable)', { revokedAt: 'not a timestamp' }, 'revoked', 'credential_revoked'],
    ['status Access revoked', { status: 'Access revoked' }, 'revoked', 'credential_revoked'],
    ['status Credential revoked', { status: 'Credential revoked' }, 'revoked', 'credential_revoked'],
    ['status Reauthentication required', { status: 'Reauthentication required' }, 'reauth_required', 'reconnect_required'],
    ['status Reauth required', { status: 'Reauth required' }, 'reauth_required', 'reconnect_required'],
    ['reauth beats expired credentialState', { needsReconnect: true, credentialState: 'expired' }, 'reauth_required', 'reconnect_required'],
    ['credentialState removed', { credentialState: 'removed' }, 'reauth_required', 'credential_state_removed'],
    ['credentialState missing', { credentialState: 'missing' }, 'reauth_required', 'credential_state_missing'],
    ['credentialPresent false', { credentialPresent: false }, 'reauth_required', 'credential_missing'],
    ['error invalid_grant', { errorCode: 'invalid_grant' }, 'reauth_required', 'credential_error_invalid_grant'],
    ['error token_expired', { errorCode: 'token_expired' }, 'expired', 'credential_error_token_expired'],
    ['status Expired', { status: 'Expired' }, 'expired', 'connection_status_expired'],
    ['expiry boundary reached', { credentialExpiresAt: NOW }, 'expired', 'credential_expired'],
    ['expiry in the past', { credentialExpiresAt: PAST }, 'expired', 'credential_expired'],
  ];
  for (const [name, overrides, canonicalState, reason] of cases) {
    const record = connection(overrides);
    const canonical = derivePluginConnectionState(record, { now: NOW });
    assert.equal(canonical.state, canonicalState, `${name}: canonical state`);
    const row = githubOf(reportAt(record));
    assert.equal(row.state, 'expired', `${name}: pluginHealth state`);
    assert.notEqual(row.state, 'verified', name);
    assert.equal(row.stateLabel, 'Authentication Expired', name);
    assert.equal(row.reason, reason, `${name}: reason`);
    assert.equal(row.remedy.kind, 'reconnect', name);
    assert.equal(row.connectionState.state, canonicalState, `${name}: exposed state`);
    assert.equal(row.liveVerification.verified, false, name);
  }

  // Credential metadata mirrors the canonical result rather than a second
  // marker table.
  const revoked = githubOf(reportAt(connection({ revoked: true })));
  assert.equal(revoked.credential.revoked, true);
  assert.equal(revoked.credential.expired, true);
  assert.equal(revoked.credential.needsReconnect, false);
  const reauth = githubOf(reportAt(connection({ credentialPresent: false })));
  assert.equal(reauth.credential.revoked, false);
  assert.equal(reauth.credential.expired, true);
  assert.equal(reauth.credential.needsReconnect, true);
});

test('expiry boundary and expiresIn follow canonical rules (explicit now, inclusive boundary, anchored duration)', () => {
  assert.equal(githubOf(reportAt(connection({ credentialExpiresAt: NOW }))).state, 'expired');
  assert.equal(githubOf(reportAt(connection({ credentialExpiresAt: NOW }), '2026-12-22T23:59:59.999Z')).state, 'verified');
  assert.equal(githubOf(reportAt(connection({ credentialExpiresAt: NOW }), '2026-12-23T00:00:00.001Z')).state, 'expired');

  const anchored = connection({
    credentialExpiresAt: undefined,
    expiresIn: 60,
    credentialIssuedAt: NOW,
  });
  let row = githubOf(reportAt(anchored, '2026-12-23T00:00:59.999Z'));
  assert.equal(row.state, 'verified');
  assert.equal(row.credential.expiresAt, '2026-12-23T00:01:00.000Z');
  row = githubOf(reportAt(anchored, '2026-12-23T00:01:00.000Z'));
  assert.equal(row.state, 'expired');
  assert.equal(row.reason, 'credential_expired');
  assert.equal(row.connectionState.expiryStatus, 'expired');

  // A zero lifetime is already expired even without an anchor.
  row = githubOf(reportAt(connection({
    credentialExpiresAt: undefined,
    identityVerifiedAt: null,
    expiresIn: 0,
  })));
  assert.equal(row.state, 'expired');
  assert.equal(row.reason, 'credential_expired');
  assert.equal(row.credential.expiresAt, null);
  assert.equal(row.connectionState.expiryStatus, 'expired');

  // A positive duration without an anchor cannot be treated as permanent.
  row = githubOf(reportAt(connection({
    credentialExpiresAt: undefined,
    identityVerifiedAt: null,
    expiresIn: 3600,
  })));
  assert.equal(row.state, 'unknown');
  assert.equal(row.reason, 'credential_expiry_unanchored');
  assert.equal(row.connectionState.provisional, true);

  // An absolute expiry wins over expiresIn, as in the canonical expiry facts.
  row = githubOf(reportAt(connection({ credentialExpiresAt: FUTURE, expiresIn: 0 })));
  assert.equal(row.state, 'verified');

  // An expiry without an explicit now is Unknown, never Verified.
  row = githubOf(evaluatePluginHealth(inputFor(connection(), { now: undefined })));
  assert.equal(row.state, 'unknown');
  assert.equal(row.reason, 'clock_required_for_expiry');
  assert.equal(row.connectionState.expiryStatus, 'unchecked');
});

test('receipt-backed live verification and catalog/local states stay independent of connection alignment', () => {
  const verifiedReport = reportAt(connection());
  const revokedReport = reportAt(connection({ revoked: true }));
  const verified = githubOf(verifiedReport);
  const revoked = githubOf(revokedReport);
  assert.equal(verified.state, 'verified');
  assert.equal(revoked.state, 'expired');

  assert.equal(verified.liveVerification.verified, false);
  assert.equal(revoked.liveVerification.verified, false);
  assert.equal(verifiedReport.summary.liveVerifiedCount, 5);
  assert.equal(revokedReport.summary.liveVerifiedCount, 5);
  assert.deepEqual(verifiedReport.summary.liveVerifiedIds, revokedReport.summary.liveVerifiedIds);
  assert.deepEqual([...verifiedReport.summary.liveVerifiedIds].sort(), ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  assert.equal(verifiedReport.rows.find((row) => row.id === 'git').liveVerification.verified, true);

  // Only the connection-backed row changes; catalog/local rows and their
  // unresolved-source handling are untouched by the alignment.
  assert.deepEqual(
    verifiedReport.rows.filter((row) => row.id !== 'github'),
    revokedReport.rows.filter((row) => row.id !== 'github'),
  );
  assert.equal(verifiedReport.rows.find((row) => row.id === 'aws').state, 'configuration-required');
  assert.equal(verifiedReport.rows.find((row) => row.id === 'aws').connectionState, null);
  assert.equal(verifiedReport.rows.find((row) => row.id === 'git').connectionState, null);
});

test('provider-only and no-connection outcomes keep their existing pluginHealth mapping', () => {
  let report = evaluatePluginHealth(inputFor(null));
  let github = githubOf(report);
  assert.equal(github.state, 'available');
  assert.equal(github.reason, 'oauth_flow_configured');
  assert.equal(github.connectionState, null);
  assert.equal(github.remedy.kind, 'connect');

  const base = inputFor(null);
  report = evaluatePluginHealth({
    ...base,
    connections: { connections: [], providers: [{ providerId: 'github', configured: false }] },
  });
  github = githubOf(report);
  assert.equal(github.state, 'configuration-required');
  assert.equal(github.reason, 'provider_not_configured');

  report = evaluatePluginHealth({
    ...base,
    connections: { connections: [], providers: [{ providerId: 'github' }] },
  });
  github = githubOf(report);
  assert.equal(github.state, 'unknown');
  assert.equal(github.reason, 'provider_configuration_unknown');

  // Catalog-only evaluation still invents no connection derivation and still
  // never reports a catalog snapshot as receipt-backed live verification.
  const catalogOnly = evaluatePluginHealth({ catalog: CATALOG_ENTRIES });
  assert.equal(catalogOnly.rows.every((row) => row.connectionState === null), true);
  assert.equal(catalogOnly.summary.liveVerifiedCount, 0);
  assert.ok(['unknown', 'configuration-required', 'unavailable'].includes(githubOf(catalogOnly).state));
});

test('aligned evaluation remains pure, deterministic and hides raw record text from canonical output', () => {
  const input = inputFor(connection());
  const snapshot = JSON.stringify(input);
  deepFreeze(input);
  const first = evaluatePluginHealth(input);
  const second = evaluatePluginHealth(input);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(input), snapshot);

  const tainted = connection({
    status: 'Something unexpected with raw text',
    errorCode: 'raw_error_text',
  });
  const row = githubOf(reportAt(tainted));
  assert.equal(row.state, 'unknown');
  const derivedText = JSON.stringify(row.connectionState);
  assert.equal(derivedText.includes('raw_error_text'), false);
  assert.equal(derivedText.includes('Something unexpected'), false);
  assert.equal(row.connectionState.label, 'Unknown');
  assert.equal(row.summary, row.connectionState.detail);
});
