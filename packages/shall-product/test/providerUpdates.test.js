import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  PROVIDER_UPDATES_INVENTORY_SCHEMA,
  PROVIDER_UPDATES_CHECK_SCHEMA,
  PROVIDER_UPDATES_ELIGIBILITY_SCHEMA,
  PROVIDER_UPDATES_PLAN_SCHEMA,
  PROVIDER_UPDATES_PLAN_RESULT_SCHEMA,
  PROVIDER_UPDATES_STATE_SCHEMA,
  UPDATE_CHECK_STATUSES,
  UPDATE_PHASES,
  SMOKE_TEST_OUTCOMES,
  ELIGIBILITY_BLOCKER_CODES,
  PROVIDER_UPDATE_STAGES,
  SHA256_CHECKSUM_FORMAT,
  ProviderUpdatesError,
  compareVersions,
  parseSha256Checksum,
  buildUpdateInventory,
  normalizeUpdateOffer,
  describeUpdateOffer,
  buildPendingUpdateOffer,
  checkProviderUpdates,
  checkUpdateEligibility,
  planProviderUpdate,
  beginProviderUpdate,
  verifyUpdateChecksum,
  startUpdateSmokeTest,
  recordUpdateSmokeResult,
  switchProviderUpdate,
  commitProviderUpdate,
  rollbackProviderUpdate,
  prunePreviousVersion,
  resumeProviderUpdate,
} from '../src/providerUpdates.js';

const T0 = '2026-12-22T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();

const DIGEST_A = `sha256:${'a'.repeat(64)}`;
const DIGEST_B = `sha256:${'b'.repeat(64)}`;
const DIGEST_C = `sha256:${'c'.repeat(64)}`;
const ARTIFACT = Buffer.from('acme-runtime-1.3.0-artifact', 'utf8');
const CHECKSUM = `sha256:${createHash('sha256').update(ARTIFACT).digest('hex')}`;
const WRONG_CHECKSUM = `sha256:${'d'.repeat(64)}`;

const AUTH = Object.freeze({ authorized: true, actor: 'owner', authorizedAt: T0 });
const IDLE = Object.freeze({ activeRuns: 0, activeModels: [] });
const FREE = 100_000_000;

function installed(overrides = {}) {
  return {
    id: 'acme-runtime',
    provider: 'Acme',
    component: 'runtime',
    version: '1.2.0',
    digest: DIGEST_A,
    ...overrides,
  };
}

function inventory(entries = [installed()]) {
  return buildUpdateInventory(entries);
}

function rawOffer(overrides = {}) {
  return {
    id: 'acme-runtime-1.3.0',
    componentId: 'acme-runtime',
    provider: 'Acme',
    component: 'runtime',
    fromVersion: '1.2.0',
    toVersion: '1.3.0',
    fromDigest: DIGEST_A,
    toDigest: DIGEST_B,
    checksum: CHECKSUM,
    downloadBytes: 5_000_000,
    diskRequiredBytes: 12_000_000,
    releaseNotes: 'Faster provider startup and safer streaming.',
    license: { name: 'Acme Runtime EULA', version: '2026-12', acceptanceRequired: true },
    compatibility: { compatible: true, notes: 'Verified against this host.' },
    ...overrides,
  };
}

function offerFor(entry, overrides = {}) {
  return rawOffer({
    id: `${entry.id}@${overrides.toVersion ?? '1.3.0'}`,
    componentId: entry.id,
    provider: entry.provider,
    component: entry.component,
    fromVersion: entry.version,
    fromDigest: entry.digest,
    ...overrides,
  });
}

function ctx(overrides = {}) {
  return {
    offer: rawOffer(),
    inventory: inventory(),
    authorization: AUTH,
    activity: IDLE,
    diskFreeBytes: FREE,
    licenseAccepted: true,
    now: T0,
    ...overrides,
  };
}

function planned(overrides = {}) {
  const result = planProviderUpdate(ctx(overrides));
  assert.equal(result.eligible, true, JSON.stringify(result.blockers));
  return result;
}

function begun(overrides = {}) {
  const args = ctx(overrides);
  const result = planned(overrides);
  return beginProviderUpdate({
    plan: result,
    inventory: args.inventory,
    authorization: args.authorization,
    activity: args.activity,
    diskFreeBytes: args.diskFreeBytes,
    licenseAccepted: args.licenseAccepted,
    now: args.now,
  });
}

function verified(overrides = {}) {
  return verifyUpdateChecksum({
    state: begun(overrides),
    actualChecksum: CHECKSUM,
    now: at(1000),
  });
}

function smokeRunning(overrides = {}) {
  return startUpdateSmokeTest({ state: verified(overrides), now: at(2000) });
}

function smokePassed(overrides = {}) {
  return recordUpdateSmokeResult({
    state: smokeRunning(overrides),
    outcome: 'passed',
    detail: 'health and routing smoke tests passed',
    now: at(3000),
  });
}

function switched(overrides = {}) {
  return switchProviderUpdate({
    state: smokePassed(overrides),
    authorization: AUTH,
    activity: IDLE,
    now: at(4000),
  });
}

function succeeded(overrides = {}) {
  return commitProviderUpdate({ state: switched(overrides), now: at(5000) });
}

function blockerCodes(result) {
  return result.blockers.map((blocker) => blocker.code);
}

function expectError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ProviderUpdatesError);
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Inventory and versions
// ---------------------------------------------------------------------------

test('inventory normalizes, sorts and freezes installed provider/component versions and digests', () => {
  const built = buildUpdateInventory([
    installed({ id: 'zeta-runtime', provider: 'Zeta', component: 'runtime', version: '2.0.0' }),
    installed(),
    { provider: 'Beta', component: 'model-pack', version: '1.0.0-rc.1', digest: 'F'.repeat(64) },
  ]);
  assert.equal(built.schema, PROVIDER_UPDATES_INVENTORY_SCHEMA);
  assert.deepEqual(built.entries.map((entry) => entry.id), [
    'Beta/model-pack', 'acme-runtime', 'zeta-runtime',
  ]);
  assert.deepEqual(built.entries.find((entry) => entry.id === 'acme-runtime'), {
    id: 'acme-runtime', provider: 'Acme', component: 'runtime', version: '1.2.0', digest: DIGEST_A,
  });
  const beta = built.entries.find((entry) => entry.id === 'Beta/model-pack');
  assert.equal(beta.digest, `sha256:${'f'.repeat(64)}`);
  assert.equal(beta.version, '1.0.0-rc.1');
  assert.equal(built.entries.find((entry) => entry.id === 'zeta-runtime').version, '2.0.0');
  assert.ok(Object.isFrozen(built));
  assert.ok(Object.isFrozen(built.entries));
  assert.ok(Object.isFrozen(built.entries[0]));

  expectError(() => buildUpdateInventory([installed(), installed()]), 'provider_updates/invalid_inventory');
  expectError(() => buildUpdateInventory([installed({ digest: 'sha256:abc' })]), 'provider_updates/invalid_inventory');
  expectError(() => buildUpdateInventory([installed({ version: 'not-semver' })]), 'provider_updates/invalid_inventory');
  expectError(() => buildUpdateInventory([installed({ digest: null })]), 'provider_updates/invalid_inventory');
  expectError(() => buildUpdateInventory({}), 'provider_updates/invalid_inventory');
});

test('compareVersions follows semantic-version precedence', () => {
  assert.equal(compareVersions('1.2.0', '1.3.0'), -1);
  assert.equal(compareVersions('1.2.0', '1.2.0'), 0);
  assert.equal(compareVersions('1.2.0', '1.2.0+build.9'), 0);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
  assert.equal(compareVersions('1.0.0-beta', '1.0.0-alpha'), 1);
  expectError(() => compareVersions('1.2', '1.2.0'), 'provider_updates/invalid_input');
  expectError(() => compareVersions('v1.2.0', '1.2.0'), 'provider_updates/invalid_input');
});

// ---------------------------------------------------------------------------
// Update checks and offer metadata
// ---------------------------------------------------------------------------

test('checkProviderUpdates reports current, latest update, ahead and no-offer components with counts', () => {
  const currentEntry = installed({ id: 'current-comp', provider: 'C', component: 'runtime', version: '1.2.0' });
  const pendingEntry = installed({ id: 'pending-comp', provider: 'P', component: 'runtime', version: '1.2.0' });
  const aheadEntry = installed({ id: 'ahead-comp', provider: 'A', component: 'runtime', version: '2.0.0' });
  const noOfferEntry = installed({ id: 'none-comp', provider: 'N', component: 'runtime', version: '1.0.0' });
  const built = inventory([currentEntry, pendingEntry, aheadEntry, noOfferEntry]);
  const offers = [
    offerFor(currentEntry, {
      toVersion: '1.2.0', id: 'current-comp-1.2.0', toDigest: currentEntry.digest,
      fromVersion: '1.1.0', fromDigest: currentEntry.digest,
    }),
    offerFor(pendingEntry, { id: 'pending-comp-1.3.0' }),
    offerFor(aheadEntry, { toVersion: '1.5.0', id: 'ahead-comp-1.5.0' }),
  ];
  const checked = checkProviderUpdates({ inventory: built, offers, now: T0, diskFreeBytes: FREE });
  assert.equal(checked.schema, PROVIDER_UPDATES_CHECK_SCHEMA);
  assert.equal(checked.checkedAt, T0);
  assert.deepEqual(checked.entries.map((entry) => [entry.componentId, entry.status]), [
    ['ahead-comp', 'ahead'],
    ['current-comp', 'current'],
    ['none-comp', 'no_offer'],
    ['pending-comp', 'update_available'],
  ]);
  assert.deepEqual(checked.counts, {
    components: 4,
    current: 1,
    updateAvailable: 1,
    ahead: 1,
    noOffer: 1,
    updates: 1,
    unmatchedOffers: 0,
    totalDownloadBytes: 5_000_000,
    totalDiskRequiredBytes: 12_000_000,
    diskFreeBytes: FREE,
  });
  assert.equal(checked.updates.length, 1);
  assert.equal(checked.updates[0].id, 'pending-comp-1.3.0');
  assert.equal(checked.entries.find((entry) => entry.componentId === 'current-comp').update, null);
  assert.equal(checked.entries.find((entry) => entry.componentId === 'none-comp').latest, null);
  assert.ok(Object.isFrozen(checked));
  assert.ok(Object.isFrozen(checked.entries[0]));
  assert.ok(Object.isFrozen(checked.entries[0].installed));

  const unmatched = checkProviderUpdates({
    inventory: built,
    offers: [...offers, rawOffer({ id: 'orphan-offer', componentId: 'missing-comp' })],
    now: T0,
  });
  assert.equal(unmatched.counts.unmatchedOffers, 1);
  assert.equal(unmatched.unmatchedOffers[0].id, 'orphan-offer');
  assert.equal(unmatched.updates[0].diskImpact.freeBytes, null);
  assert.equal(unmatched.updates[0].diskImpact.sufficient, null);
  expectError(() => checkProviderUpdates({ inventory: built, offers, now: undefined }), 'provider_updates/missing_clock');
  expectError(() => checkProviderUpdates({ inventory: built, offers, now: 'never' }), 'provider_updates/invalid_clock');
  expectError(() => checkProviderUpdates({ inventory: built, offers: [...offers, offers[0]], now: T0 }), 'provider_updates/invalid_offer');
});

test('latest offer exposes release notes, download size, disk impact, license flag, sha256 checksum, compatibility and rollback option', () => {
  const older = rawOffer({ id: 'acme-runtime-1.3.0', toVersion: '1.3.0' });
  const newer = rawOffer({
    id: 'acme-runtime-1.4.0',
    toVersion: '1.4.0',
    releaseNotes: 'Newest 1.4 channel with streaming fixes.',
    downloadBytes: 6_000_000,
    diskRequiredBytes: 14_000_000,
  });
  const checked = checkProviderUpdates({
    inventory: inventory(),
    offers: [older, newer],
    now: T0,
    diskFreeBytes: 9_000_000,
  });
  const update = checked.updates[0];
  assert.equal(update.toVersion, '1.4.0');
  assert.equal(update.fromVersion, '1.2.0');
  assert.equal(update.releaseNotes, 'Newest 1.4 channel with streaming fixes.');
  assert.equal(update.downloadBytes, 6_000_000);
  assert.equal(update.diskRequiredBytes, 14_000_000);
  assert.equal(update.licenseAcceptanceRequired, true);
  assert.deepEqual(update.license, {
    name: 'Acme Runtime EULA', version: '2026-12', acceptanceRequired: true,
  });
  assert.equal(update.compatibility.compatible, true);
  assert.equal(update.checksum, CHECKSUM);
  assert.match(update.checksum, /^sha256:[0-9a-f]{64}$/);
  assert.equal(update.checksumSha256, CHECKSUM.slice(7));
  assert.equal(update.checksumStatus, 'valid');
  assert.deepEqual(update.diskImpact, {
    downloadBytes: 6_000_000,
    requiredBytes: 14_000_000,
    freeBytes: 9_000_000,
    sufficient: false,
    shortfallBytes: 5_000_000,
    projectedFreeBytes: -5_000_000,
  });
  assert.deepEqual(update.rollbackOption, {
    available: true,
    targetVersion: '1.2.0',
    targetDigest: DIGEST_A,
    retention: 'until_success',
    description: 'The previous version is retained and can be restored by an idle rollback.',
  });
  assert.equal(update.compatibility.notes, 'Verified against this host.');
  assert.equal(checked.counts.totalDownloadBytes, 6_000_000);
  assert.equal(checked.counts.totalDiskRequiredBytes, 14_000_000);
  assert.equal(checked.entries[0].baseline.versionMatches, true);
  assert.equal(checked.entries[0].baseline.digestMatches, true);
});

test('buildPendingUpdateOffer derives the baseline from installed state and supports injected id and disk observation', () => {
  const release = {
    id: 'release-42',
    version: '1.3.0',
    digest: DIGEST_B,
    checksum: { algorithm: 'SHA256', value: CHECKSUM.slice(7).toUpperCase() },
    downloadBytes: 5_000_000,
    diskRequiredBytes: 12_000_000,
    releaseNotes: 'Release notes from the feed.',
    license: { name: 'Acme Runtime EULA', acceptanceRequired: true, version: '2026-12' },
    compatibility: true,
  };
  const built = buildPendingUpdateOffer({
    installed: installed(),
    release,
    diskFreeBytes: 50_000_000,
  });
  assert.equal(built.id, 'release-42');
  assert.equal(built.componentId, 'acme-runtime');
  assert.equal(built.fromVersion, '1.2.0');
  assert.equal(built.fromDigest, DIGEST_A);
  assert.equal(built.toVersion, '1.3.0');
  assert.equal(built.toDigest, DIGEST_B);
  assert.equal(built.checksum, CHECKSUM);
  assert.equal(built.diskImpact.freeBytes, 50_000_000);
  assert.equal(built.diskImpact.sufficient, true);
  assert.equal(built.diskImpact.projectedFreeBytes, 38_000_000);
  assert.equal(built.license.acceptanceRequired, true);

  const renamed = buildPendingUpdateOffer({
    installed: installed(),
    release: { ...release, id: undefined },
    id: 'injected-offer-id',
  });
  assert.equal(renamed.id, 'injected-offer-id');
  const derived = buildPendingUpdateOffer({ installed: installed(), release: { ...release, id: undefined } });
  assert.equal(derived.id, 'acme-runtime@1.3.0');
  expectError(
    () => buildPendingUpdateOffer({ installed: installed(), release: { id: 'x' } }),
    'provider_updates/invalid_offer',
  );
});

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

test('eligibility accepts an authorized, compatible, idle offer with enough disk and accepted license', () => {
  const result = checkUpdateEligibility(ctx());
  assert.equal(result.schema, PROVIDER_UPDATES_ELIGIBILITY_SCHEMA);
  assert.equal(result.eligible, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.checkedAt, T0);
  assert.equal(result.checks.authorization.authorized, true);
  assert.equal(result.checks.authorization.actor, 'owner');
  assert.equal(result.checks.compatibility.compatible, true);
  assert.equal(result.checks.activity.known, true);
  assert.equal(result.checks.activity.idle, true);
  assert.equal(result.checks.disk.requiredBytes, 12_000_000);
  assert.equal(result.checks.disk.freeBytes, FREE);
  assert.equal(result.checks.disk.sufficient, true);
  assert.equal(result.checks.disk.shortfallBytes, 0);
  assert.equal(result.checks.license.acceptanceRequired, true);
  assert.equal(result.checks.license.accepted, true);
  assert.equal(result.checks.checksum.status, 'valid');
  assert.equal(result.checks.checksum.checksum, CHECKSUM);
  assert.equal(result.checks.checksum.format, SHA256_CHECKSUM_FORMAT);
  assert.equal(result.checks.baseline.versionMatches, true);
  assert.equal(result.checks.baseline.digestMatches, true);
  assert.equal(result.checks.baseline.newer, true);
  assert.equal(result.offer.diskImpact.freeBytes, FREE);
  assert.equal(result.offer.diskImpact.sufficient, true);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.checks));
  assert.ok(Object.isFrozen(result.blockers));
});

test('eligibility refuses unauthorized or missing authorization and ineligible plans carry blockers instead of a plan', () => {
  for (const authorization of [undefined, false, { authorized: false }, { authorized: 'yes' }]) {
    const result = checkUpdateEligibility(ctx({ authorization }));
    assert.equal(result.eligible, false);
    assert.ok(blockerCodes(result).includes('unauthorized'));
    assert.equal(result.checks.authorization.authorized, false);
    const plannedResult = planProviderUpdate(ctx({ authorization }));
    assert.equal(plannedResult.schema, PROVIDER_UPDATES_PLAN_RESULT_SCHEMA);
    assert.equal(plannedResult.eligible, false);
    assert.equal(plannedResult.plan, null);
    assert.ok(blockerCodes(plannedResult).includes('unauthorized'));
  }
  assert.equal(checkUpdateEligibility(ctx({ authorization: true })).eligible, true);

  const ineligible = planProviderUpdate(ctx({ authorization: false }));
  const args = ctx();
  expectError(() => beginProviderUpdate({
    plan: ineligible,
    inventory: args.inventory,
    authorization: args.authorization,
    activity: args.activity,
    diskFreeBytes: args.diskFreeBytes,
    licenseAccepted: args.licenseAccepted,
    now: args.now,
  }), 'provider_updates/not_eligible');
});

test('eligibility refuses incompatible and unknown compatibility', () => {
  const incompatible = checkUpdateEligibility(ctx({
    offer: rawOffer({ compatibility: { compatible: false, notes: 'Host ABI changed.' } }),
  }));
  assert.equal(incompatible.eligible, false);
  assert.deepEqual(blockerCodes(incompatible), ['incompatible']);
  assert.equal(incompatible.blockers[0].details.notes, 'Host ABI changed.');

  const unknown = checkUpdateEligibility(ctx({
    offer: rawOffer({ compatibility: undefined }),
  }));
  assert.equal(unknown.eligible, false);
  assert.deepEqual(blockerCodes(unknown), ['compatibility_unknown']);
  assert.equal(unknown.checks.compatibility.compatible, null);

  const yes = checkUpdateEligibility(ctx({ offer: rawOffer({ compatibility: true }) }));
  assert.equal(yes.eligible, true);
  expectError(() => normalizeUpdateOffer(rawOffer({ compatibility: { compatible: 'yes' } })), 'provider_updates/invalid_offer');
});

test('eligibility refuses active runs where active models are loaded or idle state is unknown', () => {
  const runs = checkUpdateEligibility(ctx({ activity: { activeRuns: 2, activeModels: [] } }));
  assert.equal(runs.eligible, false);
  assert.deepEqual(blockerCodes(runs), ['active_runs']);
  assert.equal(runs.checks.activity.idle, false);
  assert.equal(runs.blockers[0].details.activeRuns, 2);

  const models = checkUpdateEligibility(ctx({ activity: { activeRuns: 0, activeModels: ['deepseek-v4'] } }));
  assert.equal(models.eligible, false);
  assert.deepEqual(blockerCodes(models), ['active_models']);
  assert.deepEqual(models.checks.activity.activeModels, ['deepseek-v4']);

  const both = checkUpdateEligibility(ctx({
    activity: { activeRuns: 1, activeModels: ['deepseek-v4', 'local-runtime'] },
  }));
  assert.equal(both.eligible, false);
  assert.deepEqual(blockerCodes(both), ['active_runs', 'active_models']);
  assert.deepEqual(both.checks.activity.activeModels, ['deepseek-v4', 'local-runtime']);

  for (const activity of [undefined, {}, { activeRuns: 0 }, { activeModels: [] }]) {
    const unknown = checkUpdateEligibility(ctx({ activity }));
    assert.equal(unknown.eligible, false);
    assert.ok(blockerCodes(unknown).includes('activity_unknown'));
    assert.equal(unknown.checks.activity.known, false);
    assert.equal(unknown.checks.activity.idle, false);
  }
  expectError(
    () => checkUpdateEligibility(ctx({ activity: { activeRuns: 0, activeModels: 2 } })),
    'provider_updates/invalid_activity',
  );
  expectError(
    () => checkUpdateEligibility(ctx({ activity: { activeRuns: -1, activeModels: [] } })),
    'provider_updates/invalid_activity',
  );
});

test('eligibility enforces the disk requirement, exact boundary and observed free space', () => {
  const exact = checkUpdateEligibility(ctx({ diskFreeBytes: 12_000_000 }));
  assert.equal(exact.eligible, true);
  assert.equal(exact.checks.disk.sufficient, true);
  assert.equal(exact.checks.disk.shortfallBytes, 0);

  const short = checkUpdateEligibility(ctx({ diskFreeBytes: 11_999_999 }));
  assert.equal(short.eligible, false);
  assert.deepEqual(blockerCodes(short), ['disk_insufficient']);
  assert.deepEqual(short.blockers[0].details, {
    requiredBytes: 12_000_000, freeBytes: 11_999_999, shortfallBytes: 1,
  });
  assert.equal(short.checks.disk.sufficient, false);
  assert.equal(short.checks.disk.shortfallBytes, 1);
  assert.equal(short.offer.diskImpact.sufficient, false);

  const missingRequired = checkUpdateEligibility(ctx({
    offer: rawOffer({ diskRequiredBytes: undefined }),
  }));
  assert.equal(missingRequired.eligible, false);
  assert.deepEqual(blockerCodes(missingRequired), ['disk_requirement_missing']);

  const noFree = ctx();
  delete noFree.diskFreeBytes;
  const unknownFree = checkUpdateEligibility(noFree);
  assert.equal(unknownFree.eligible, false);
  assert.deepEqual(blockerCodes(unknownFree), ['disk_free_unknown']);
  assert.equal(unknownFree.checks.disk.freeBytes, null);
  assert.equal(checkUpdateEligibility({ ...noFree, diskFreeBytes: null }).eligible, false);

  const missingDownload = checkUpdateEligibility(ctx({ offer: rawOffer({ downloadBytes: undefined }) }));
  assert.equal(missingDownload.eligible, false);
  assert.deepEqual(blockerCodes(missingDownload), ['download_size_missing']);
  assert.equal(missingDownload.checks.disk.downloadBytes, null);

  expectError(() => checkUpdateEligibility(ctx({ diskFreeBytes: -1 })), 'provider_updates/invalid_input');
  expectError(
    () => checkUpdateEligibility(ctx({ offer: rawOffer({ diskRequiredBytes: '12MB' }) })),
    'provider_updates/invalid_offer',
  );
});

test('eligibility refuses a required but unaccepted license, missing license metadata, and allows non-required licenses', () => {
  const unaccepted = checkUpdateEligibility(ctx({ licenseAccepted: false }));
  assert.deepEqual(blockerCodes(unaccepted), ['license_not_accepted']);
  assert.equal(unaccepted.checks.license.accepted, false);
  assert.equal(unaccepted.eligible, false);

  const omitted = ctx();
  delete omitted.licenseAccepted;
  assert.deepEqual(blockerCodes(checkUpdateEligibility(omitted)), ['license_not_accepted']);

  const unknown = checkUpdateEligibility(ctx({
    offer: rawOffer({ license: { name: 'Acme Runtime EULA' }, licenseAcceptanceRequired: undefined }),
  }));
  assert.deepEqual(blockerCodes(unknown), ['license_metadata_missing']);
  assert.equal(unknown.checks.license.acceptanceRequired, null);

  const notRequired = checkUpdateEligibility(ctx({
    offer: rawOffer({ license: { name: 'Public notice', acceptanceRequired: false } }),
    licenseAccepted: false,
  }));
  assert.equal(notRequired.eligible, true);
  assert.equal(notRequired.checks.license.acceptanceRequired, false);
  assert.equal(notRequired.checks.license.accepted, false);

  const acceptedFlag = checkUpdateEligibility(ctx({
    offer: rawOffer({ license: undefined, licenseAcceptanceRequired: true }),
    licenseAccepted: true,
  }));
  assert.equal(acceptedFlag.eligible, true);
  assert.equal(acceptedFlag.checks.license.acceptanceRequired, true);
});

test('checksum must use the sha256:<64 hex> format and is canonicalized to lowercase', () => {
  const missing = checkUpdateEligibility(ctx({ offer: rawOffer({ checksum: undefined }) }));
  assert.deepEqual(blockerCodes(missing), ['checksum_missing']);
  assert.equal(missing.checks.checksum.status, 'missing');
  assert.equal(missing.checks.checksum.checksum, null);

  for (const checksum of [
    'md5:abc',
    `sha256:${'a'.repeat(63)}`,
    `sha256:${'a'.repeat(65)}`,
    'a'.repeat(64),
    `sha512:${'a'.repeat(128)}`,
    { algorithm: 'sha256', value: 'not-hex' },
    { algorithm: 'md5', value: 'a'.repeat(32) },
  ]) {
    const invalid = checkUpdateEligibility(ctx({ offer: rawOffer({ checksum }) }));
    assert.equal(invalid.eligible, false, `checksum ${JSON.stringify(checksum)}`);
    assert.deepEqual(blockerCodes(invalid), ['checksum_invalid']);
    assert.equal(invalid.checks.checksum.status, 'invalid');
  }

  assert.equal(parseSha256Checksum(undefined), null);
  assert.equal(parseSha256Checksum(CHECKSUM), CHECKSUM);
  assert.equal(parseSha256Checksum(CHECKSUM.toUpperCase()), CHECKSUM);
  assert.equal(
    parseSha256Checksum(`SHA256:${CHECKSUM.slice(7).toUpperCase()}`),
    CHECKSUM,
  );
  assert.equal(
    parseSha256Checksum({ algorithm: 'SHA256', value: CHECKSUM.slice(7).toUpperCase() }),
    CHECKSUM,
  );

  const uppercase = rawOffer({ checksum: `SHA256:${CHECKSUM.slice(7).toUpperCase()}` });
  const normalized = normalizeUpdateOffer(uppercase);
  assert.equal(normalized.checksum, CHECKSUM);
  assert.equal(normalized.checksumSha256, CHECKSUM.slice(7));
  assert.equal(checkUpdateEligibility(ctx({ offer: uppercase })).eligible, true);
});

test('eligibility refuses stale baseline versions, digest mismatches, missing digests, non-newer offers and missing components', () => {
  const staleVersion = checkUpdateEligibility(ctx({
    inventory: inventory([installed({ version: '1.1.0' })]),
  }));
  assert.equal(staleVersion.eligible, false);
  assert.deepEqual(blockerCodes(staleVersion), ['version_mismatch']);
  assert.equal(staleVersion.checks.baseline.versionMatches, false);
  assert.equal(staleVersion.checks.baseline.digestMatches, true);

  const mismatchedDigest = checkUpdateEligibility(ctx({
    inventory: inventory([installed({ digest: DIGEST_B })]),
  }));
  assert.equal(mismatchedDigest.eligible, false);
  assert.deepEqual(blockerCodes(mismatchedDigest), ['digest_mismatch']);
  assert.deepEqual(mismatchedDigest.blockers[0].details, {
    installedDigest: DIGEST_B, offerFromDigest: DIGEST_A,
  });

  const missingBaselineDigest = checkUpdateEligibility(ctx({
    offer: rawOffer({ fromDigest: undefined }),
  }));
  assert.equal(missingBaselineDigest.eligible, false);
  assert.deepEqual(blockerCodes(missingBaselineDigest), ['baseline_digest_missing']);

  const missingTargetDigest = checkUpdateEligibility(ctx({
    offer: rawOffer({ toDigest: undefined }),
  }));
  assert.equal(missingTargetDigest.eligible, false);
  assert.deepEqual(blockerCodes(missingTargetDigest), ['target_digest_missing']);

  const notNewer = checkUpdateEligibility(ctx({
    offer: rawOffer({ toVersion: '1.2.0', toDigest: DIGEST_A }),
  }));
  assert.equal(notNewer.eligible, false);
  assert.deepEqual(blockerCodes(notNewer), ['not_newer']);
  assert.equal(notNewer.checks.baseline.newer, false);

  const olderTarget = checkUpdateEligibility(ctx({
    offer: rawOffer({ toVersion: '1.1.0' }),
  }));
  assert.deepEqual(blockerCodes(olderTarget), ['not_newer']);

  const notInstalled = checkUpdateEligibility(ctx({
    inventory: inventory([installed({ id: 'other-component' })]),
  }));
  assert.equal(notInstalled.eligible, false);
  assert.deepEqual(blockerCodes(notInstalled), ['not_installed']);
  assert.equal(notInstalled.checks.baseline.installedVersion, null);
});

test('eligibility reports all blockers in deterministic priority order without duplicate codes', () => {
  const result = checkUpdateEligibility(ctx({
    authorization: false,
    activity: { activeRuns: 3, activeModels: ['deepseek-v4'] },
    diskFreeBytes: 1,
    licenseAccepted: false,
    offer: rawOffer({ checksum: undefined, compatibility: { compatible: false } }),
  }));
  assert.equal(result.eligible, false);
  assert.deepEqual(blockerCodes(result), [
    'unauthorized', 'incompatible', 'active_runs', 'active_models',
    'checksum_missing', 'license_not_accepted', 'disk_insufficient',
  ]);
  assert.deepEqual(
    blockerCodes(result),
    ELIGIBILITY_BLOCKER_CODES.filter((code) => blockerCodes(result).includes(code)),
  );
  for (const blocker of result.blockers) {
    assert.equal(typeof blocker.message, 'string');
    assert.ok(blocker.message.length > 0);
    assert.equal(typeof blocker.details, 'object');
  }
  assert.ok(Object.isFrozen(result.blockers[0]));
  assert.ok(Object.isFrozen(result.blockers[0].details));
  assert.equal(planProviderUpdate(ctx({
    authorization: false,
    activity: { activeRuns: 3, activeModels: ['deepseek-v4'] },
    diskFreeBytes: 1,
    licenseAccepted: false,
    offer: rawOffer({ checksum: undefined, compatibility: { compatible: false } }),
  })).plan, null);
});

// ---------------------------------------------------------------------------
// Plans and state transitions
// ---------------------------------------------------------------------------

test('planProviderUpdate produces a deterministic five-stage plan with content-hash or injected id', () => {
  const first = planned();
  const second = planned();
  assert.deepEqual(first, second);
  assert.equal(first.schema, PROVIDER_UPDATES_PLAN_RESULT_SCHEMA);
  assert.equal(first.eligible, true);
  assert.equal(first.plannedAt, T0);
  const plan = first.plan;
  assert.equal(plan.schema, PROVIDER_UPDATES_PLAN_SCHEMA);
  assert.match(plan.planId, /^pu_[0-9a-f]{24}$/);
  assert.equal(plan.planId, second.plan.planId);
  assert.equal(plan.offerId, 'acme-runtime-1.3.0');
  assert.equal(plan.componentId, 'acme-runtime');
  assert.equal(plan.provider, 'Acme');
  assert.equal(plan.component, 'runtime');
  assert.deepEqual(plan.from, { version: '1.2.0', digest: DIGEST_A });
  assert.deepEqual(plan.to, { version: '1.3.0', digest: DIGEST_B });
  assert.equal(plan.checksum, CHECKSUM);
  assert.equal(plan.checksumSha256, CHECKSUM.slice(7));
  assert.equal(plan.downloadBytes, 5_000_000);
  assert.equal(plan.releaseNotes, 'Faster provider startup and safer streaming.');
  assert.deepEqual(plan.disk, {
    requiredBytes: 12_000_000,
    freeBytes: FREE,
    projectedFreeBytes: FREE - 12_000_000,
    shortfallBytes: 0,
  });
  assert.equal(plan.license.accepted, true);
  assert.equal(plan.license.acceptanceRequired, true);
  assert.equal(plan.compatibility.compatible, true);
  assert.equal(plan.rollbackOption.available, true);
  assert.equal(plan.rollbackOption.targetVersion, '1.2.0');
  assert.equal(plan.rollbackOption.targetDigest, DIGEST_A);
  assert.equal(plan.rollbackOption.retention, 'until_success');
  assert.equal(plan.offer.checksum, CHECKSUM);
  assert.equal(plan.offer.diskImpact.sufficient, true);
  assert.equal(plan.createdAt, T0);
  assert.deepEqual(plan.stages.map((stage) => stage.id), [...PROVIDER_UPDATE_STAGES]);
  assert.deepEqual(plan.stages.map((stage) => stage.order), [1, 2, 3, 4, 5]);
  assert.deepEqual(plan.stages.map((stage) => stage.mutatesActive), [false, false, false, true, false]);
  assert.deepEqual(plan.stages.map((stage) => stage.requires), [
    [], ['stage'], ['verify_checksum'], ['smoke_test'], ['switch_active'],
  ]);
  assert.equal(plan.invariants.smokeTestBeforeSwitch, true);
  assert.equal(plan.invariants.checksumBeforeSmoke, true);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.stages));
  assert.ok(Object.isFrozen(plan.stages[0]));
  assert.ok(Object.isFrozen(plan.disk));
  assert.ok(Object.isFrozen(plan.rollbackOption));

  const injected = planned({ planId: 'plan-owner-42' });
  assert.equal(injected.plan.planId, 'plan-owner-42');
  assert.equal(planned({ offer: rawOffer({ checksum: WRONG_CHECKSUM }) }).plan.planId !== plan.planId, true);
});

test('planning never mutates caller inputs and identical inputs produce byte-identical frozen results', () => {
  const args = ctx();
  const offerSnapshot = JSON.stringify(args.offer);
  const inventorySnapshot = JSON.stringify(args.inventory);
  const contextSnapshot = JSON.stringify(args);
  const first = planProviderUpdate(args);
  const second = planProviderUpdate(args);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(args.offer), offerSnapshot);
  assert.equal(JSON.stringify(args.inventory), inventorySnapshot);
  assert.equal(JSON.stringify(args), contextSnapshot);
  assert.equal(Object.isFrozen(args.offer), false);
  assert.equal(Object.isFrozen(args.inventory), true); // inventory builder always returns frozen output
  assert.equal(Object.isFrozen(args.authorization), true); // module-level test fixture is frozen
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.eligibility));
  assert.ok(Object.isFrozen(first.plan));
});

test('beginProviderUpdate stages alongside the retained previous version and leaves the active pointer untouched', () => {
  const state = begun({ planId: 'plan-begin-1' });
  assert.equal(state.schema, PROVIDER_UPDATES_STATE_SCHEMA);
  assert.equal(state.revision, 1);
  assert.equal(state.planId, 'plan-begin-1');
  assert.equal(state.phase, 'staged');
  assert.equal(state.active.version, '1.2.0');
  assert.equal(state.active.digest, DIGEST_A);
  assert.deepEqual(state.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.deepEqual(state.from, { version: '1.2.0', digest: DIGEST_A });
  assert.deepEqual(state.to, { version: '1.3.0', digest: DIGEST_B });
  assert.equal(state.candidate.version, '1.3.0');
  assert.equal(state.candidate.digest, DIGEST_B);
  assert.equal(state.candidate.checksum, CHECKSUM);
  assert.equal(state.candidate.status, 'staged');
  assert.deepEqual(state.checksum, {
    expected: CHECKSUM,
    expectedSha256: CHECKSUM.slice(7),
    actual: null,
    verified: false,
    checkedAt: null,
  });
  assert.deepEqual(state.smoke, {
    status: 'not_run', outcome: null, detail: null, startedAt: null, finishedAt: null,
  });
  assert.deepEqual(state.rollback, {
    available: true,
    targetVersion: '1.2.0',
    targetDigest: DIGEST_A,
    performed: false,
    at: null,
    reason: null,
    prunedAt: null,
  });
  assert.equal(state.createdAt, T0);
  assert.equal(state.updatedAt, T0);
  assert.equal(state.downloadBytes, 5_000_000);
  assert.equal(state.releaseNotes, 'Faster provider startup and safer streaming.');
  assert.equal(state.history.length, 1);
  assert.deepEqual(state.history[0], {
    revision: 1,
    at: T0,
    event: 'staged',
    phase: 'staged',
    activeVersion: '1.2.0',
    mutatesActive: false,
  });
  assert.ok(Object.isFrozen(state));
  assert.ok(Object.isFrozen(state.previous));
  assert.ok(Object.isFrozen(state.candidate));
  assert.ok(Object.isFrozen(state.history));
  assert.ok(Object.isFrozen(state.history[0]));
});

test('begin accepts either the plan result wrapper or the inner plan and yields identical state', () => {
  const planResult = planned({ planId: 'same-plan' });
  const args = ctx();
  const fromResult = beginProviderUpdate({
    plan: planResult,
    inventory: args.inventory,
    authorization: args.authorization,
    activity: args.activity,
    diskFreeBytes: args.diskFreeBytes,
    licenseAccepted: args.licenseAccepted,
    now: args.now,
  });
  const fromInner = beginProviderUpdate({
    plan: planResult.plan,
    inventory: args.inventory,
    authorization: args.authorization,
    activity: args.activity,
    diskFreeBytes: args.diskFreeBytes,
    licenseAccepted: args.licenseAccepted,
    now: args.now,
  });
  assert.deepEqual(fromResult, fromInner);
  expectError(() => beginProviderUpdate({
    plan: { schema: PROVIDER_UPDATES_PLAN_SCHEMA },
    inventory: args.inventory,
    authorization: args.authorization,
    activity: args.activity,
    diskFreeBytes: args.diskFreeBytes,
    licenseAccepted: args.licenseAccepted,
    now: args.now,
  }), 'provider_updates/invalid_plan');
});

test('beginProviderUpdate revalidates authorization, idle state, disk, license and installed baseline at apply time', () => {
  const planResult = planned();
  const base = {
    plan: planResult,
    inventory: inventory(),
    authorization: AUTH,
    activity: IDLE,
    diskFreeBytes: FREE,
    licenseAccepted: true,
    now: T0,
  };
  for (const [change, expectedCode] of [
    [{ authorization: false }, 'unauthorized'],
    [{ activity: { activeRuns: 1, activeModels: [] } }, 'active_runs'],
    [{ activity: { activeRuns: 0, activeModels: ['deepseek-v4'] } }, 'active_models'],
    [{ diskFreeBytes: 12_000_000 - 1 }, 'disk_insufficient'],
    [{ licenseAccepted: false }, 'license_not_accepted'],
    [{ inventory: inventory([installed({ version: '1.1.0' })]) }, 'version_mismatch'],
    [{ inventory: inventory([installed({ digest: DIGEST_C })]) }, 'digest_mismatch'],
  ]) {
    let caught = null;
    try {
      beginProviderUpdate({ ...base, ...change });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof ProviderUpdatesError, expectedCode);
    assert.equal(caught.code, 'provider_updates/not_eligible');
    assert.equal(caught.details.phase, 'begin');
    assert.ok(caught.details.blockers.some((blocker) => blocker.code === expectedCode),
      `expected ${expectedCode}, got ${caught.details.blockers.map((b) => b.code).join(',')}`);
  }
  // A current inventory offering a different target version also invalidates the plan baseline.
  expectError(
    () => beginProviderUpdate({ ...base, inventory: inventory([installed({ version: '1.3.0' })]) }),
    'provider_updates/not_eligible',
  );
});

test('checksum verification accepts the expected digest, rejects a mismatch and keeps the previous version active', () => {
  const staged = begun();
  const wrong = verifyUpdateChecksum({
    state: staged,
    actualChecksum: WRONG_CHECKSUM,
    now: at(1000),
  });
  assert.equal(wrong.phase, 'rolled_back');
  assert.equal(wrong.checksum.verified, false);
  assert.equal(wrong.checksum.actual, WRONG_CHECKSUM);
  assert.equal(wrong.checksum.checkedAt, at(1000));
  assert.equal(wrong.candidate.status, 'rejected');
  assert.equal(wrong.active.version, '1.2.0');
  assert.equal(wrong.active.digest, DIGEST_A);
  assert.deepEqual(wrong.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(wrong.smoke.status, 'not_run');
  assert.equal(wrong.rollback.available, false);
  assert.equal(wrong.rollback.performed, true);
  assert.equal(wrong.rollback.reason, 'checksum_mismatch');
  assert.equal(wrong.rollback.at, at(1000));
  assert.equal(wrong.revision, 2);
  assert.equal(wrong.history.at(-1).event, 'rolled_back');
  assert.equal(wrong.history.at(-1).reason, 'checksum_mismatch');
  assert.equal(wrong.history.at(-1).mutatesActive, false);
  assert.equal(wrong.history.some((event) => event.mutatesActive === true), false);
  // The input staged state is unchanged.
  assert.equal(staged.phase, 'staged');
  assert.equal(staged.checksum.verified, false);
  // A rejected candidate can never advance to smoke or switch.
  expectError(
    () => startUpdateSmokeTest({ state: wrong, now: at(2000) }),
    'provider_updates/invalid_transition',
  );
  expectError(
    () => switchProviderUpdate({ state: wrong, authorization: AUTH, activity: IDLE, now: at(2000) }),
    'provider_updates/invalid_transition',
  );

  const accepted = verifyUpdateChecksum({ state: staged, actualChecksum: CHECKSUM, now: at(1000) });
  assert.equal(accepted.phase, 'checksum_verified');
  assert.equal(accepted.checksum.verified, true);
  assert.equal(accepted.checksum.actual, CHECKSUM);
  assert.equal(accepted.checksum.checkedAt, at(1000));
  assert.equal(accepted.candidate.status, 'checksum_verified');
  assert.equal(accepted.active.version, '1.2.0');
  assert.deepEqual(accepted.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(accepted.smoke.status, 'not_run');
  assert.equal(accepted.revision, 2);
  assert.equal(accepted.history.at(-1).event, 'checksum_verified');
  assert.equal(accepted.history.at(-1).mutatesActive, false);

  expectError(
    () => verifyUpdateChecksum({ state: accepted, actualChecksum: CHECKSUM, now: at(1500) }),
    'provider_updates/invalid_transition',
  );
  expectError(
    () => verifyUpdateChecksum({ state: staged, actualChecksum: undefined, now: at(1000) }),
    'provider_updates/invalid_checksum',
  );
  expectError(
    () => verifyUpdateChecksum({ state: staged, actualChecksum: 'sha256:xyz', now: at(1000) }),
    'provider_updates/invalid_checksum',
  );
  const uppercase = verifyUpdateChecksum({
    state: staged,
    actualChecksum: `SHA256:${CHECKSUM.slice(7).toUpperCase()}`,
    now: at(1000),
  });
  assert.equal(uppercase.checksum.actual, CHECKSUM);
  assert.equal(uppercase.phase, 'checksum_verified');
});

test('the smoke-test gate and idle+authorization guards block switch until every gate passes', () => {
  const verifiedState = verified();
  expectError(
    () => switchProviderUpdate({ state: verifiedState, authorization: AUTH, activity: IDLE, now: at(2000) }),
    'provider_updates/invalid_transition',
  );
  let state = smokeRunning();
  assert.equal(state.phase, 'smoke_testing');
  assert.equal(state.smoke.status, 'running');
  assert.equal(state.smoke.startedAt, at(2000));
  assert.equal(state.candidate.status, 'smoke_testing');
  assert.equal(state.active.version, '1.2.0');
  assert.equal(state.checksum.verified, true);
  expectError(
    () => switchProviderUpdate({ state, authorization: AUTH, activity: IDLE, now: at(2500) }),
    'provider_updates/invalid_transition',
  );
  expectError(
    () => startUpdateSmokeTest({ state, now: at(2500) }),
    'provider_updates/invalid_transition',
  );

  state = recordUpdateSmokeResult({
    state,
    outcome: 'passed',
    detail: 'provider handshake and completion smoke ok',
    now: at(3000),
  });
  assert.equal(state.phase, 'smoke_passed');
  assert.equal(state.smoke.status, 'passed');
  assert.equal(state.smoke.outcome, 'passed');
  assert.equal(state.smoke.detail, 'provider handshake and completion smoke ok');
  assert.equal(state.smoke.finishedAt, at(3000));
  assert.equal(state.candidate.status, 'smoke_passed');
  assert.equal(state.active.version, '1.2.0');
  assert.equal(state.previous.version, '1.2.0');
  assert.equal(state.rollback.available, true);
  assert.equal(state.rollback.performed, false);
  assert.equal(state.history.at(-1).event, 'smoke_passed');
  assert.equal(state.history.some((event) => event.mutatesActive === true), false);

  // Stale authorization or a busy system at switch time refuses without changing state.
  for (const [authorization, activity, expectedCode] of [
    [false, IDLE, 'unauthorized'],
    [AUTH, { activeRuns: 1, activeModels: [] }, 'active_runs'],
    [AUTH, { activeRuns: 0, activeModels: ['deepseek-v4'] }, 'active_models'],
    [AUTH, {}, 'activity_unknown'],
  ]) {
    let caught = null;
    try {
      switchProviderUpdate({ state, authorization, activity, now: at(3500) });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof ProviderUpdatesError);
    assert.equal(caught.code, 'provider_updates/not_eligible');
    assert.ok(caught.details.blockers.some((blocker) => blocker.code === expectedCode));
    assert.equal(state.phase, 'smoke_passed');
    assert.equal(state.active.version, '1.2.0');
  }

  const switchedState = switchProviderUpdate({
    state,
    authorization: AUTH,
    activity: IDLE,
    now: at(4000),
  });
  assert.equal(switchedState.phase, 'switched');
  assert.deepEqual(switchedState.active, { version: '1.3.0', digest: DIGEST_B });
  assert.deepEqual(switchedState.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(switchedState.candidate.status, 'active');
  assert.equal(switchedState.rollback.available, true);
  assert.equal(switchedState.rollback.performed, false);
  assert.equal(switchedState.history.at(-1).event, 'switched');
  assert.equal(switchedState.history.at(-1).mutatesActive, true);
  assert.equal(switchedState.history.at(-1).activeVersion, '1.3.0');
  assert.equal(switchedState.history.filter((event) => event.mutatesActive === true).length, 1);
  assert.equal(state.active.version, '1.2.0');
  expectError(
    () => recordUpdateSmokeResult({ state, outcome: 'failed', now: at(4000) }),
    'provider_updates/invalid_transition',
  );
});

test('failed and crashed smoke results roll back to the still-active previous version', () => {
  for (const [outcome, expectedReason, expectedStatus] of [
    ['failed', 'smoke_failed', 'failed'],
    ['crashed', 'smoke_crashed', 'crashed'],
  ]) {
    const running = smokeRunning();
    const result = recordUpdateSmokeResult({
      state: running,
      outcome,
      detail: `${outcome} during provider smoke`,
      now: at(3000),
    });
    assert.equal(result.phase, 'rolled_back');
    assert.equal(result.smoke.status, expectedStatus);
    assert.equal(result.smoke.outcome, outcome);
    assert.equal(result.smoke.finishedAt, at(3000));
    assert.equal(result.smoke.detail, `${outcome} during provider smoke`);
    assert.equal(result.candidate.status, 'rejected');
    assert.equal(result.active.version, '1.2.0');
    assert.equal(result.active.digest, DIGEST_A);
    assert.deepEqual(result.previous, { version: '1.2.0', digest: DIGEST_A });
    assert.equal(result.rollback.available, false);
    assert.equal(result.rollback.performed, true);
    assert.equal(result.rollback.reason, expectedReason);
    assert.equal(result.rollback.at, at(3000));
    assert.equal(result.history.at(-1).event, 'rolled_back');
    assert.equal(result.history.at(-1).reason, expectedReason);
    assert.equal(result.history.some((event) => event.mutatesActive === true), false);
    assert.equal(running.phase, 'smoke_testing');
    expectError(
      () => switchProviderUpdate({ state: result, authorization: AUTH, activity: IDLE, now: at(3500) }),
      'provider_updates/invalid_transition',
    );
  }

  expectError(
    () => recordUpdateSmokeResult({ state: smokeRunning(), outcome: 'maybe', now: at(3000) }),
    'provider_updates/invalid_input',
  );
  expectError(
    () => recordUpdateSmokeResult({ state: verified(), outcome: 'passed', now: at(3000) }),
    'provider_updates/invalid_transition',
  );
});

test('commit retains the previous version and prune is allowed only after success', () => {
  const passed = smokePassed();
  expectError(() => prunePreviousVersion({ state: passed, now: at(3500) }), 'provider_updates/invalid_transition');
  expectError(() => commitProviderUpdate({ state: passed, now: at(3500) }), 'provider_updates/invalid_transition');
  const switchedState = switched();
  expectError(() => prunePreviousVersion({ state: switchedState, now: at(4500) }), 'provider_updates/invalid_transition');
  const done = commitProviderUpdate({ state: switchedState, now: at(5000) });
  assert.equal(done.phase, 'succeeded');
  assert.equal(done.candidate.status, 'committed');
  assert.deepEqual(done.active, { version: '1.3.0', digest: DIGEST_B });
  assert.deepEqual(done.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(done.rollback.available, true);
  assert.equal(done.rollback.performed, false);
  assert.equal(done.rollback.prunedAt, null);
  assert.equal(done.history.at(-1).event, 'committed');
  assert.equal(done.history.at(-1).activeVersion, '1.3.0');
  assert.equal(done.history.at(-1).mutatesActive, false);
  expectError(() => commitProviderUpdate({ state: done, now: at(5500) }), 'provider_updates/invalid_transition');

  const pruned = prunePreviousVersion({ state: done, now: at(6000) });
  assert.equal(pruned.phase, 'succeeded');
  assert.equal(pruned.previous, null);
  assert.equal(pruned.rollback.available, false);
  assert.equal(pruned.rollback.prunedAt, at(6000));
  assert.equal(pruned.active.version, '1.3.0');
  assert.equal(pruned.history.at(-1).event, 'previous_pruned');
  assert.equal(pruned.history.at(-1).mutatesActive, false);
  assert.equal(pruned.history.length, done.history.length + 1);
  const prunedAgain = prunePreviousVersion({ state: pruned, now: at(6500) });
  assert.deepEqual(prunedAgain, pruned);
  expectError(
    () => rollbackProviderUpdate({ state: pruned, activity: IDLE, now: at(7000) }),
    'provider_updates/rollback_unavailable',
  );
});

test('explicit rollback restores the retained previous version when idle and is idempotent', () => {
  const live = switched();
  expectError(
    () => rollbackProviderUpdate({ state: live, now: at(6000) }),
    'provider_updates/not_idle',
  );
  expectError(
    () => rollbackProviderUpdate({
      state: live, activity: { activeRuns: 1, activeModels: [] }, now: at(6000),
    }),
    'provider_updates/not_idle',
  );
  expectError(
    () => rollbackProviderUpdate({
      state: live, activity: { activeRuns: 0, activeModels: ['deepseek-v4'] }, now: at(6000),
    }),
    'provider_updates/not_idle',
  );
  assert.equal(live.phase, 'switched');
  assert.equal(live.active.version, '1.3.0');

  const rolled = rollbackProviderUpdate({
    state: live,
    activity: IDLE,
    reason: 'smoke regression observed',
    now: at(6000),
  });
  assert.equal(rolled.phase, 'rolled_back');
  assert.deepEqual(rolled.active, { version: '1.2.0', digest: DIGEST_A });
  assert.deepEqual(rolled.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(rolled.candidate.status, 'rolled_back');
  assert.equal(rolled.rollback.available, false);
  assert.equal(rolled.rollback.performed, true);
  assert.equal(rolled.rollback.reason, 'smoke regression observed');
  assert.equal(rolled.rollback.at, at(6000));
  assert.equal(rolled.history.at(-1).event, 'rolled_back');
  assert.equal(rolled.history.at(-1).mutatesActive, true);
  assert.equal(rolled.history.at(-1).activeVersion, '1.2.0');
  assert.equal(live.active.version, '1.3.0');
  const repeated = rollbackProviderUpdate({ state: rolled, now: at(7000) });
  assert.deepEqual(repeated, rolled);

  const done = succeeded();
  const afterSuccess = rollbackProviderUpdate({
    state: done, activity: IDLE, now: at(6000), reason: undefined,
  });
  assert.equal(afterSuccess.phase, 'rolled_back');
  assert.equal(afterSuccess.active.version, '1.2.0');
  assert.equal(afterSuccess.rollback.reason, 'manual_rollback');
  expectError(() => prunePreviousVersion({ state: afterSuccess, now: at(6500) }), 'provider_updates/invalid_transition');
  expectError(
    () => rollbackProviderUpdate({ state: smokePassed(), activity: IDLE, now: at(6000) }),
    'provider_updates/invalid_transition',
  );
});

// ---------------------------------------------------------------------------
// Resume / crash recovery
// ---------------------------------------------------------------------------

test('resume turns interrupted pre-switch and smoke-testing states into safe rolled-back states', () => {
  const fixtures = [
    [begun(), 'interrupted_before_switch', 'not_run'],
    [verified(), 'interrupted_before_switch', 'not_run'],
    [smokeRunning(), 'smoke_crashed', 'crashed'],
    [smokePassed(), 'interrupted_before_switch', 'passed'],
  ];
  for (const [original, reason, expectedSmokeStatus] of fixtures) {
    const persisted = JSON.parse(JSON.stringify(original));
    const recovered = resumeProviderUpdate({ state: persisted, now: at(9000) });
    assert.equal(recovered.phase, 'rolled_back');
    assert.equal(recovered.active.version, '1.2.0');
    assert.equal(recovered.active.digest, DIGEST_A);
    assert.equal(recovered.candidate.status, 'rejected');
    assert.equal(recovered.rollback.available, false);
    assert.equal(recovered.rollback.performed, true);
    assert.equal(recovered.rollback.reason, reason);
    assert.equal(recovered.rollback.at, at(9000));
    assert.equal(recovered.smoke.status, expectedSmokeStatus);
    if (expectedSmokeStatus === 'crashed') {
      assert.equal(recovered.smoke.outcome, 'crashed');
      assert.equal(recovered.smoke.finishedAt, at(9000));
    }
    assert.equal(recovered.history.at(-1).event, 'rolled_back');
    assert.equal(recovered.history.at(-1).cause, 'resume');
    assert.equal(recovered.history.at(-1).reason, reason);
    assert.equal(recovered.history.at(-1).mutatesActive, false);
    assert.equal(recovered.revision, original.revision + 1);
    assert.equal(persisted.phase, original.phase);
    assert.equal(persisted.revision, original.revision);
    assert.ok(Object.isFrozen(recovered));
    const repeated = resumeProviderUpdate({ state: recovered, now: at(9500) });
    assert.deepEqual(repeated, recovered);
  }
});

test('resume restores the previous version after an interrupted switch only when idle, and terminal success is a safe no-op', () => {
  const live = switched();
  expectError(() => resumeProviderUpdate({ state: live, now: at(9000) }), 'provider_updates/not_idle');
  expectError(
    () => resumeProviderUpdate({
      state: live, activity: { activeRuns: 1, activeModels: [] }, now: at(9000),
    }),
    'provider_updates/not_idle',
  );
  assert.equal(live.phase, 'switched');
  assert.equal(live.active.version, '1.3.0');

  const recovered = resumeProviderUpdate({ state: live, activity: IDLE, now: at(9000) });
  assert.equal(recovered.phase, 'rolled_back');
  assert.deepEqual(recovered.active, { version: '1.2.0', digest: DIGEST_A });
  assert.deepEqual(recovered.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(recovered.candidate.status, 'rolled_back');
  assert.equal(recovered.rollback.available, false);
  assert.equal(recovered.rollback.performed, true);
  assert.equal(recovered.rollback.reason, 'interrupted_after_switch');
  assert.equal(recovered.rollback.at, at(9000));
  assert.equal(recovered.smoke.status, 'passed');
  assert.equal(recovered.history.at(-1).event, 'rolled_back');
  assert.equal(recovered.history.at(-1).cause, 'resume');
  assert.equal(recovered.history.at(-1).mutatesActive, true);
  assert.equal(recovered.history.at(-1).activeVersion, '1.2.0');
  assert.equal(live.active.version, '1.3.0');
  assert.deepEqual(resumeProviderUpdate({ state: recovered, now: at(9500) }), recovered);

  const done = succeeded();
  const unchanged = resumeProviderUpdate({ state: done, now: at(9000) });
  assert.deepEqual(unchanged, done);
  assert.equal(unchanged.phase, 'succeeded');
  assert.equal(unchanged.active.version, '1.3.0');
  assert.deepEqual(unchanged.previous, { version: '1.2.0', digest: DIGEST_A });
  assert.equal(unchanged.rollback.available, true);
  const alreadyRolledBack = rollbackProviderUpdate({ state: done, activity: IDLE, now: at(9000) });
  assert.deepEqual(resumeProviderUpdate({ state: alreadyRolledBack, now: at(9500) }), alreadyRolledBack);
});

// ---------------------------------------------------------------------------
// Clock injection, id injection, determinism and immutability
// ---------------------------------------------------------------------------

test('every check and transition requires an injected valid clock and never reads the wall clock', () => {
  const args = ctx();
  const { now: _ignoredNow, ...argsWithoutNow } = args;
  const planResult = planned();
  const staged = begun();
  const verifiedState = verified();
  const running = smokeRunning();
  const passed = smokePassed();
  const live = switched();
  const done = succeeded();

  const missingClockCalls = [
    () => checkProviderUpdates({ inventory: args.inventory, offers: [args.offer] }),
    () => checkUpdateEligibility(argsWithoutNow),
    () => planProviderUpdate(argsWithoutNow),
    () => beginProviderUpdate({
      plan: planResult, inventory: args.inventory, authorization: args.authorization,
      activity: args.activity, diskFreeBytes: args.diskFreeBytes, licenseAccepted: true,
    }),
    () => verifyUpdateChecksum({ state: staged, actualChecksum: CHECKSUM }),
    () => startUpdateSmokeTest({ state: verifiedState }),
    () => recordUpdateSmokeResult({ state: running, outcome: 'passed' }),
    () => switchProviderUpdate({ state: passed, authorization: AUTH, activity: IDLE }),
    () => commitProviderUpdate({ state: live }),
    () => rollbackProviderUpdate({ state: live, activity: IDLE }),
    () => prunePreviousVersion({ state: done }),
    () => resumeProviderUpdate({ state: live, activity: IDLE }),
    () => resumeProviderUpdate({ state: done }),
  ];
  for (const call of missingClockCalls) expectError(call, 'provider_updates/missing_clock');

  expectError(
    () => checkProviderUpdates({ inventory: args.inventory, offers: [args.offer], now: 'not-a-date' }),
    'provider_updates/invalid_clock',
  );
  expectError(
    () => planProviderUpdate({ ...args, now: new Date('invalid') }),
    'provider_updates/invalid_clock',
  );
  expectError(
    () => resumeProviderUpdate({ state: done, now: 'nope' }),
    'provider_updates/invalid_clock',
  );
  expectError(
    () => beginProviderUpdate({
      plan: planResult, inventory: args.inventory, authorization: args.authorization,
      activity: args.activity, diskFreeBytes: args.diskFreeBytes, licenseAccepted: true, now: 0 / 0,
    }),
    'provider_updates/invalid_clock',
  );
});

test('injected clocks and ids determine timestamps and identifiers; no wall clock leaks into outputs', () => {
  const planResult = planned({ planId: 'plan-injected-7' });
  assert.equal(planResult.plannedAt, T0);
  assert.equal(planResult.plan.createdAt, T0);
  assert.equal(planResult.plan.planId, 'plan-injected-7');
  const later = planProviderUpdate(ctx({ now: at(60_000) }));
  assert.equal(later.plannedAt, at(60_000));
  assert.equal(later.plan.createdAt, at(60_000));
  assert.equal(later.plan.planId, planned().plan.planId);
  assert.notEqual(later.plan.planId, planResult.plan.planId);

  let state = begun({ planId: 'plan-injected-7' });
  assert.equal(state.planId, 'plan-injected-7');
  assert.equal(state.createdAt, T0);
  assert.equal(state.updatedAt, T0);
  state = verifyUpdateChecksum({ state, actualChecksum: CHECKSUM, now: at(1000) });
  assert.equal(state.updatedAt, at(1000));
  assert.equal(state.checksum.checkedAt, at(1000));
  state = startUpdateSmokeTest({ state, now: at(2000) });
  assert.equal(state.updatedAt, at(2000));
  assert.equal(state.smoke.startedAt, at(2000));
  state = recordUpdateSmokeResult({ state, outcome: 'passed', now: at(3000) });
  assert.equal(state.updatedAt, at(3000));
  assert.equal(state.smoke.finishedAt, at(3000));
  state = switchProviderUpdate({ state, authorization: AUTH, activity: IDLE, now: at(4000) });
  assert.equal(state.updatedAt, at(4000));
  state = commitProviderUpdate({ state, now: at(5000) });
  assert.equal(state.updatedAt, at(5000));
  assert.deepEqual(state.history.map((event) => event.at), [
    T0, at(1000), at(2000), at(3000), at(4000), at(5000),
  ]);
  assert.equal(state.updatedAt, at(5000));
  assert.equal(state.history.at(-1).at, at(5000));

  const built = buildPendingUpdateOffer({
    installed: installed(),
    release: { id: 'feed-release', version: '1.3.0', digest: DIGEST_B, checksum: CHECKSUM },
  });
  assert.equal(built.id, 'feed-release');
  assert.equal(built.releaseNotes, null);
  assert.equal(built.diskImpact.freeBytes, null);
});
