import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_PROVENANCE_SCHEMA,
  RELEASE_PROVENANCE_VERSION,
  RELEASE_PROVENANCE_STATUSES,
  RELEASE_PROVENANCE_ROLES,
  RELEASE_PROVENANCE_CHECK_IDS,
  RELEASE_CHANNEL_PLAN,
  RELEASE_PROVENANCE_POLICY_DEFAULTS,
  ReleaseProvenanceError,
  evaluateReleaseProvenance,
  createReleaseProvenanceEvaluator,
} from '../src/releaseProvenance.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const ARTIFACT_A = '1'.repeat(64);
const ARTIFACT_B = '2'.repeat(64);
const MANIFEST_A = '3'.repeat(64);
const MANIFEST_B = '4'.repeat(64);

const STABLE = Object.freeze({
  channel: 'stable',
  bundleId: 'com.shall.controlcenter.personal',
  profileName: 'shall-control-center',
  port: 3995,
  executablePath: '/Applications/Shall Control Center.app/Contents/MacOS/Shall',
});
const DEVELOPMENT = Object.freeze({
  channel: 'development',
  bundleId: 'com.shall.controlcenter.dev',
  profileName: 'shall-control-center-dev',
  port: 3996,
  executablePath: '/Applications/Shall Control Center Dev.app/Contents/MacOS/Shall',
});
const SIGNED_NOTARIZED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: true, verified: true,
});
const AD_HOC = Object.freeze({
  kind: 'ad-hoc', developerId: false, notarized: false, verified: true,
});
const SIGNED_NOT_NOTARIZED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: false, verified: true,
});

const FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_EGRESS_ENFORCEMENT: false,
});

function candidate(overrides = {}) {
  return {
    version: '3.1.0',
    build: '301',
    commit: COMMIT_A,
    channel: STABLE.channel,
    artifactSha256: ARTIFACT_A,
    packageManifest: { sha256: MANIFEST_A },
    databaseMigrationVersion: '0071_v8_marketplace_favorites_collections.sql',
    effectiveFlags: { ...FLAGS },
    signing: { ...SIGNED_NOTARIZED },
    bundleId: STABLE.bundleId,
    profileName: STABLE.profileName,
    port: STABLE.port,
    executablePath: STABLE.executablePath,
    observedAt: iso(T0 - MINUTE),
    builtAt: iso(T0 - 2 * HOUR),
    source: { dirty: false, patched: false },
    ...overrides,
  };
}

function baseInput({ signing = SIGNED_NOTARIZED, placement = STABLE } = {}) {
  const make = () => candidate({
    channel: placement.channel,
    bundleId: placement.bundleId,
    profileName: placement.profileName,
    port: placement.port,
    executablePath: placement.executablePath,
    signing: { ...signing },
  });
  return {
    now: T0,
    installed: make(),
    running: make(),
    available: make(),
    tested: make(),
    testReceipt: {
      id: 'test-receipt-301',
      testedAt: iso(T0 - HOUR),
      outcome: 'passed',
      candidate: make(),
    },
    dockPin: {
      pinnedExecutablePath: placement.executablePath,
      pinnedBundleId: placement.bundleId,
    },
  };
}

const roles = (input) => [
  input.installed, input.running, input.available, input.tested, input.testReceipt.candidate,
];

function setAll(input, patch) {
  for (const record of roles(input)) Object.assign(record, patch);
  return input;
}

const reportOf = (input) => evaluateReleaseProvenance(input);
const check = (report, id) => report.checks.find((entry) => entry.id === id);
const codes = (theCheck) => theCheck.findings.map((finding) => finding.code);

test('exact installed/running/available/tested identity plus fresh passed receipt is Verified', () => {
  const report = reportOf(baseInput());

  assert.equal(report.schema, RELEASE_PROVENANCE_SCHEMA);
  assert.equal(report.version, RELEASE_PROVENANCE_VERSION);
  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.exactCandidateMatch, true);
  assert.equal(report.testReceiptVerified, true);
  assert.equal(report.evaluatedAt, iso(T0));
  assert.deepEqual(report.remedies, []);
  assert.deepEqual(report.checks.map((entry) => entry.id), [...RELEASE_PROVENANCE_CHECK_IDS]);
  for (const theCheck of report.checks) {
    assert.equal(theCheck.status, 'Verified', theCheck.id);
    assert.equal(theCheck.ok, true, theCheck.id);
    assert.equal(theCheck.remedy, null, theCheck.id);
  }
  assert.equal(report.update.kind, 'up_to_date');
  assert.equal(report.update.matchesInstalled, true);
  assert.equal(report.dockPin.state, 'match');
  assert.equal(report.dockPin.recommendedExecutablePath, STABLE.executablePath);
  assert.equal(report.dockPin.recommendedBundleId, STABLE.bundleId);
  assert.equal(report.candidate.signing.kind, 'developer-id');
  assert.equal(report.candidate.signing.notarized, true);
  assert.equal(report.roles.installed.identityComplete, true);
  assert.ok(RELEASE_PROVENANCE_STATUSES.includes(report.status));
  assert.deepEqual(RELEASE_PROVENANCE_ROLES, ['installed', 'running', 'available', 'tested']);
});

test('same input at the same injected time is deterministic; output is deeply frozen and input is not mutated', () => {
  const input = baseInput();
  const before = JSON.stringify(input);
  deepFreeze(input);
  const first = reportOf(input);
  const second = reportOf(input);

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(input), before);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.checks), true);
  assert.equal(Object.isFrozen(first.checks[0].findings), true);
  assert.equal(Object.isFrozen(first.roles.installed.signing), true);
  assert.equal(Object.isFrozen(first.remedies), true);
});

test('installed != running artifact digest is Mismatched and names artifactSha256', () => {
  const input = baseInput();
  input.running.artifactSha256 = ARTIFACT_B;
  const report = reportOf(input);
  const identity = check(report, 'identity');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(report.exactCandidateMatch, false);
  assert.equal(identity.status, 'Mismatched');
  const finding = identity.findings.find((entry) => entry.code === 'installed_running_mismatch');
  assert.ok(finding);
  assert.ok(finding.fields.includes('artifactSha256'));
  assert.match(identity.remedy.message, /exact same artifact is installed, running and tested/);
  assert.equal(report.remedies.some((entry) => entry.code === 'installed_running_mismatch'), true);
});

test('a tampered manifest digest is Mismatched while a malformed digest is Unknown', () => {
  const manifestInput = baseInput();
  manifestInput.running.packageManifest = { sha256: MANIFEST_B };
  const manifestReport = reportOf(manifestInput);
  assert.equal(manifestReport.status, 'Mismatched');
  const identity = check(manifestReport, 'identity');
  const finding = identity.findings.find((entry) => entry.code === 'installed_running_mismatch');
  assert.ok(finding.fields.includes('packageManifestSha256'));
  assert.equal(manifestReport.verified, false);

  const malformedInput = baseInput();
  malformedInput.running.artifactSha256 = 'f'.repeat(63);
  const malformedReport = reportOf(malformedInput);
  assert.equal(malformedReport.status, 'Unknown');
  assert.equal(malformedReport.verified, false);
  const incomplete = check(malformedReport, 'identity').findings.find((entry) => entry.code === 'candidate_incomplete');
  assert.ok(incomplete.fields.includes('artifactSha256'));
  assert.equal(incomplete.role, 'running');
});

test('a stale test receipt is Unknown even when the candidate identities exactly match', () => {
  const input = baseInput();
  input.testReceipt.testedAt = iso(T0 - 8 * DAY);
  setAll(input, { builtAt: iso(T0 - 9 * DAY) });
  const report = reportOf(input);
  const receipt = check(report, 'testReceipt');

  assert.equal(report.status, 'Unknown');
  assert.equal(report.verified, false);
  assert.equal(report.testReceiptVerified, false);
  assert.equal(report.exactCandidateMatch, true);
  assert.equal(receipt.status, 'Unknown');
  assert.equal(receipt.reasonCode, 'test_receipt_stale');
  assert.match(receipt.remedy.message, /Re-run the exact-candidate tests/);
  assert.equal(report.remedies.some((entry) => entry.code === 'test_receipt_stale'), true);
});

test('a fresh receipt that predates the candidate build is Mismatched', () => {
  const input = baseInput();
  input.installed.builtAt = iso(T0 - 30 * MINUTE);
  input.running.builtAt = iso(T0 - 30 * MINUTE);
  const report = reportOf(input);
  const receipt = check(report, 'testReceipt');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(receipt.findings.some((entry) => entry.code === 'test_receipt_predates_candidate'), true);
  assert.equal(receipt.findings.find((entry) => entry.code === 'test_receipt_predates_candidate').role, 'installed');
});

test('a test receipt for another candidate is Mismatched, not Verified', () => {
  const input = baseInput();
  input.testReceipt.candidate = candidate({ commit: COMMIT_B });
  const report = reportOf(input);
  const identity = check(report, 'identity');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(report.testReceiptVerified, false);
  assert.equal(codes(identity).includes('installed_receipt_candidate_mismatch'), true);
  assert.equal(codes(identity).includes('tested_receipt_candidate_mismatch'), true);
});

test('missing, skipped, failed and anonymous receipts never become Verified', () => {
  const missing = baseInput();
  delete missing.testReceipt;
  const missingReport = reportOf(missing);
  assert.equal(missingReport.status, 'Unknown');
  assert.equal(missingReport.testReceiptVerified, false);
  assert.equal(check(missingReport, 'testReceipt').reasonCode, 'test_receipt_missing');

  const skipped = baseInput();
  skipped.testReceipt.outcome = 'skipped';
  const skippedReport = reportOf(skipped);
  assert.equal(skippedReport.status, 'Unknown');
  assert.equal(skippedReport.testReceiptVerified, false);
  assert.equal(check(skippedReport, 'testReceipt').reasonCode, 'test_receipt_not_passed');

  const failed = baseInput();
  failed.testReceipt.outcome = 'failed';
  const failedReport = reportOf(failed);
  assert.equal(failedReport.status, 'Blocked');
  assert.equal(failedReport.verified, false);
  assert.equal(check(failedReport, 'testReceipt').reasonCode, 'test_receipt_failed');

  const anonymous = baseInput();
  delete anonymous.testReceipt.candidate;
  const anonymousReport = reportOf(anonymous);
  assert.equal(anonymousReport.status, 'Unknown');
  assert.equal(anonymousReport.verified, false);
  assert.equal(check(anonymousReport, 'testReceipt').reasonCode, 'test_receipt_candidate_missing');
});

test('wrong channel placement (Development channel with Stable bundle/profile/port) is Mismatched', () => {
  const input = baseInput();
  setAll(input, { channel: 'development' });
  input.dockPin.pinnedBundleId = STABLE.bundleId;
  const report = reportOf(input);
  const channel = check(report, 'channelIsolation');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(channel.status, 'Mismatched');
  assert.ok(codes(channel).includes('bundle_id_channel_mismatch'));
  assert.ok(codes(channel).includes('profile_channel_mismatch'));
  assert.ok(codes(channel).includes('port_channel_mismatch'));
  assert.equal(report.remedies.some((entry) => entry.code === 'bundle_id_channel_mismatch'), true);
});

test('the Development channel with its own bundle/profile/port and matching executable is Verified', () => {
  const input = baseInput({ placement: DEVELOPMENT });
  const report = reportOf(input);

  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.update.kind, 'up_to_date');
  assert.equal(report.dockPin.state, 'match');
  assert.equal(report.dockPin.recommendedExecutablePath, DEVELOPMENT.executablePath);
  assert.equal(report.candidate.channel, 'development');
  assert.equal(report.candidate.bundleId, RELEASE_CHANNEL_PLAN.development.bundleId);
  assert.equal(report.candidate.port, RELEASE_CHANNEL_PLAN.development.port);
});

test('an available candidate on the other channel is Mismatched and cannot be updated in place', () => {
  const input = baseInput();
  input.available = candidate({
    ...DEVELOPMENT,
    channel: DEVELOPMENT.channel,
    version: '3.2.0',
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
    observedAt: iso(T0 - MINUTE),
    builtAt: iso(T0 - 2 * HOUR),
    signing: { ...SIGNED_NOTARIZED },
  });
  const report = reportOf(input);
  const update = check(report, 'update');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(report.update.kind, 'channel_change');
  assert.equal(update.reasonCode, 'available_channel_mismatch');
  assert.match(update.remedy.message, /Install the other channel/);
});

test('ad-hoc signing without Developer ID or notarization is Limited, never Verified', () => {
  const input = baseInput({ signing: AD_HOC });
  const report = reportOf(input);
  const signing = check(report, 'signing');

  assert.equal(report.status, 'Limited');
  assert.equal(report.verified, false);
  assert.equal(report.exactCandidateMatch, true);
  assert.equal(report.testReceiptVerified, true);
  assert.equal(signing.status, 'Limited');
  assert.equal(signing.reasonCode, 'signing_ad_hoc');
  assert.equal(signing.evidence.kind, 'ad-hoc');
  assert.equal(signing.evidence.notarized, false);
  assert.match(signing.remedy.message, /Developer ID-signed, notarized/);
  assert.equal(report.remedies.some((entry) => entry.code === 'signing_ad_hoc'), true);
});

test('Developer ID signing without notarization is Limited', () => {
  const input = baseInput({ signing: SIGNED_NOT_NOTARIZED });
  const report = reportOf(input);
  const signing = check(report, 'signing');

  assert.equal(report.status, 'Limited');
  assert.equal(report.verified, false);
  assert.equal(signing.reasonCode, 'signing_notarization_missing');
  assert.match(signing.remedy.message, /notarization/);
});

test('invalid or unsigned signing is Blocked; unknown signing state is Unknown', () => {
  const invalid = baseInput({ signing: { ...SIGNED_NOTARIZED, verified: false } });
  const invalidReport = reportOf(invalid);
  assert.equal(invalidReport.status, 'Blocked');
  assert.equal(invalidReport.verified, false);
  assert.equal(check(invalidReport, 'signing').reasonCode, 'signing_signature_invalid');

  const unsigned = baseInput({
    signing: { kind: 'unsigned', developerId: false, notarized: false, verified: false },
  });
  const unsignedReport = reportOf(unsigned);
  assert.equal(unsignedReport.status, 'Blocked');
  assert.equal(unsignedReport.verified, false);
  assert.equal(check(unsignedReport, 'signing').reasonCode, 'signing_unsigned');

  const unknown = baseInput({
    signing: { kind: 'unknown', developerId: null, notarized: null, verified: null },
  });
  const unknownReport = reportOf(unknown);
  assert.equal(unknownReport.status, 'Unknown');
  assert.equal(unknownReport.verified, false);
  assert.equal(check(unknownReport, 'signing').reasonCode, 'signing_state_unknown');

  const contradictory = baseInput({
    signing: { kind: 'ad-hoc', developerId: true, notarized: true, verified: true },
  });
  const contradictoryReport = reportOf(contradictory);
  assert.equal(contradictoryReport.status, 'Mismatched');
  assert.equal(contradictoryReport.verified, false);
  assert.equal(check(contradictoryReport, 'signing').reasonCode, 'signing_claim_inconsistent');
});

test('an unknown effective feature flag is Unknown, never silently OFF; a missing required flag is Unknown', () => {
  const input = baseInput();
  input.installed.effectiveFlags = { ...FLAGS, SHALL_V7_EGRESS_ENFORCEMENT: null };
  const report = reportOf(input);

  assert.equal(report.status, 'Unknown');
  assert.equal(report.verified, false);
  const findings = check(report, 'identity').findings;
  const unknownFlag = findings.find((entry) => entry.code === 'effective_flag_unknown');
  assert.ok(unknownFlag);
  assert.deepEqual(unknownFlag.fields, ['SHALL_V7_EGRESS_ENFORCEMENT']);
  assert.match(unknownFlag.message, /not boolean/);

  const required = baseInput();
  required.policy = { requiredFlags: ['SHALL_V7_REQUIRED_FLAG'] };
  const requiredReport = reportOf(required);
  assert.equal(requiredReport.status, 'Unknown');
  assert.equal(requiredReport.verified, false);
  assert.ok(check(requiredReport, 'identity').findings.some((entry) => entry.code === 'required_effective_flag_unknown'));
});

test('a database migration mismatch is Mismatched; an artifact-vs-database expectation mismatch is caught too', () => {
  const input = baseInput();
  input.running.databaseMigrationVersion = '0066_v64_template_ownership.sql';
  const report = reportOf(input);
  const database = check(report, 'database');

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(database.reasonCode, 'database_migration_mismatch');
  assert.match(database.remedy.message, /never silently downgrade/);

  const expected = baseInput();
  expected.installed.expectedDatabaseMigrationVersion = '0068_future.sql';
  const expectedReport = reportOf(expected);
  assert.equal(expectedReport.status, 'Mismatched');
  assert.equal(expectedReport.verified, false);
  assert.equal(check(expectedReport, 'database').reasonCode, 'database_schema_mismatch');
  assert.ok(check(expectedReport, 'database').findings.some((entry) => entry.code === 'database_schema_mismatch'));
});

test('migration head and applied count are distinct: head 0071 with 70 applied rows stays Verified; a wrong head or stale count is Mismatched', () => {
  // Post-0071 schema: 70 migration files, head 0071 (0068 is unused), ordinal 71.
  const current = baseInput();
  setAll(current, { databaseMigrationCount: 70 });
  const currentReport = reportOf(current);
  assert.equal(currentReport.status, 'Verified');
  assert.equal(currentReport.verified, true);
  assert.equal(currentReport.candidate.databaseMigrationOrdinal, 71);
  assert.equal(currentReport.candidate.databaseMigrationCount, 70);

  // schema_migrations.version has no ".sql" suffix; manifest-style attestations
  // may carry it. Both spellings are the same head.
  const suffix = baseInput();
  setAll(suffix, { databaseMigrationCount: 70 });
  suffix.running.databaseMigrationVersion = '0071_v8_marketplace_favorites_collections';
  assert.equal(reportOf(suffix).status, 'Verified');

  // The same spelling of the head but a stale applied-row count is mismatch.
  const staleCount = baseInput();
  setAll(staleCount, { databaseMigrationCount: 70 });
  staleCount.running.databaseMigrationCount = 69;
  const staleReport = reportOf(staleCount);
  assert.equal(staleReport.status, 'Mismatched');
  assert.equal(staleReport.verified, false);
  assert.ok(check(staleReport, 'database').findings.some(
    (entry) => entry.code === 'database_migration_mismatch'
      && entry.fields.includes('databaseMigrationCount'),
  ));
  assert.ok(check(staleReport, 'identity').findings.some(
    (entry) => entry.code === 'installed_running_mismatch'
      && entry.fields.includes('databaseMigrationCount'),
  ));

  // A stale/other head is still a head mismatch even when the count matches.
  const otherHead = baseInput();
  setAll(otherHead, { databaseMigrationCount: 70 });
  otherHead.running.databaseMigrationVersion = '0068_other_head.sql';
  const otherHeadReport = reportOf(otherHead);
  assert.equal(otherHeadReport.status, 'Mismatched');
  assert.equal(otherHeadReport.verified, false);
  assert.ok(check(otherHeadReport, 'database').findings.some(
    (entry) => entry.code === 'database_migration_mismatch'
      && entry.fields.includes('databaseMigrationVersion'),
  ));

  // 72 applied rows with head ordinal 71 is impossible and never Verified.
  const impossible = baseInput();
  setAll(impossible, { databaseMigrationCount: 72 });
  const impossibleReport = reportOf(impossible);
  assert.equal(impossibleReport.status, 'Mismatched');
  assert.equal(impossibleReport.verified, false);
  assert.ok(check(impossibleReport, 'database').findings.some(
    (entry) => entry.code === 'database_migration_count_inconsistent',
  ));

  // Expected head comparison is canonical too (same migration with/without .sql).
  const expected = baseInput();
  setAll(expected, { databaseMigrationCount: 70 });
  expected.installed.expectedDatabaseMigrationVersion = '0071_v8_marketplace_favorites_collections';
  assert.equal(reportOf(expected).status, 'Verified');
});

test('an available downgrade is Blocked; a forward version with a lower database migration is Blocked', () => {
  const downgrade = baseInput();
  downgrade.available.version = '3.0.0';
  const downgradeReport = reportOf(downgrade);
  assert.equal(downgradeReport.status, 'Blocked');
  assert.equal(downgradeReport.verified, false);
  assert.equal(downgradeReport.update.kind, 'downgrade');
  assert.equal(check(downgradeReport, 'update').reasonCode, 'downgrade_not_safe');

  const rollback = baseInput();
  Object.assign(rollback.available, {
    version: '3.2.0',
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
    databaseMigrationVersion: '0065_v64_ownership_columns.sql',
  });
  const rollbackReport = reportOf(rollback);
  assert.equal(rollbackReport.status, 'Blocked');
  assert.equal(rollbackReport.verified, false);
  assert.equal(rollbackReport.update.kind, 'upgrade');
  assert.equal(rollbackReport.update.requiresForwardMigration, false);
  assert.equal(check(rollbackReport, 'update').reasonCode, 'database_downgrade_not_safe');
});

test('a compatible forward upgrade is Limited pending exact-candidate packaged UI smoke', () => {
  const input = baseInput();
  Object.assign(input.available, {
    version: '3.2.0',
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
    databaseMigrationVersion: '0072_v71_new.sql',
  });
  const report = reportOf(input);
  const update = check(report, 'update');

  assert.equal(report.status, 'Limited');
  assert.equal(report.verified, false);
  assert.equal(report.exactCandidateMatch, false);
  assert.equal(report.update.kind, 'upgrade');
  assert.equal(report.update.requiresForwardMigration, true);
  assert.equal(report.update.databaseCompatible, true);
  assert.equal(update.status, 'Limited');
  assert.equal(update.reasonCode, 'upgrade_requires_exact_candidate_test');
  assert.match(update.remedy.message, /Back up first/);
  assert.match(update.remedy.message, /exact available candidate/);
});

test('the same version with a different artifact or digest is Mismatched', () => {
  const input = baseInput();
  Object.assign(input.available, {
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
  });
  const report = reportOf(input);

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(report.update.kind, 'same_version_different_artifact');
  assert.equal(check(report, 'update').reasonCode, 'same_version_different_artifact');
});

test('dirty or patched source is Mismatched; unknown source cleanliness is Unknown', () => {
  const dirty = baseInput();
  dirty.running.source = { dirty: true, patched: false };
  const dirtyReport = reportOf(dirty);
  assert.equal(dirtyReport.status, 'Mismatched');
  assert.equal(check(dirtyReport, 'source').reasonCode, 'source_dirty');
  assert.equal(dirtyReport.verified, false);

  const patched = baseInput();
  patched.running.source = { dirty: false, patched: true };
  const patchedReport = reportOf(patched);
  assert.equal(patchedReport.status, 'Mismatched');
  assert.equal(check(patchedReport, 'source').reasonCode, 'source_patched');
  assert.equal(patchedReport.verified, false);

  const unknown = baseInput();
  delete unknown.running.source;
  const unknownReport = reportOf(unknown);
  assert.equal(unknownReport.status, 'Unknown');
  assert.equal(check(unknownReport, 'source').reasonCode, 'source_state_unknown');
  assert.equal(unknownReport.verified, false);
});

test('stale observations are Unknown and missing records are Unknown, not crashes', () => {
  const stale = baseInput();
  stale.running.observedAt = iso(T0 - 6 * MINUTE);
  const staleReport = reportOf(stale);
  assert.equal(staleReport.status, 'Unknown');
  assert.equal(staleReport.verified, false);
  assert.equal(check(staleReport, 'observations').reasonCode, 'observation_stale');

  const missing = baseInput();
  delete missing.available;
  const missingReport = reportOf(missing);
  assert.equal(missingReport.status, 'Unknown');
  assert.equal(missingReport.verified, false);
  assert.ok(check(missingReport, 'observations').findings.some((entry) => entry.code === 'observation_missing' && entry.role === 'available'));
  assert.equal(check(missingReport, 'update').reasonCode, 'available_missing');

  const noInstalled = baseInput();
  delete noInstalled.installed;
  const noInstalledReport = reportOf(noInstalled);
  assert.equal(noInstalledReport.status, 'Unknown');
  assert.equal(noInstalledReport.verified, false);
  assert.equal(noInstalledReport.candidate, null);
  assert.ok(check(noInstalledReport, 'observations').findings.some((entry) => entry.code === 'observation_missing' && entry.role === 'installed'));
});

test('the pinned Dock executable recommendation is exact; a mismatched pin is Mismatched', () => {
  const report = reportOf(baseInput());
  assert.equal(report.dockPin.state, 'match');
  assert.equal(report.dockPin.recommendedExecutablePath, STABLE.executablePath);
  assert.equal(report.dockPin.recommendedBundleId, STABLE.bundleId);
  assert.match(report.dockPin.recommendation, /do not pin another channel, a staging build or the bundled Node runtime/);

  const noAttestation = baseInput();
  delete noAttestation.dockPin;
  const noAttestationReport = reportOf(noAttestation);
  assert.equal(noAttestationReport.status, 'Verified');
  assert.equal(noAttestationReport.dockPin.state, 'not_attested');
  assert.equal(noAttestationReport.dockPin.recommendedExecutablePath, STABLE.executablePath);
  assert.equal(noAttestationReport.checks.some((entry) => entry.id === 'dockPin'), false);

  const wrongPin = baseInput();
  wrongPin.dockPin = {
    pinnedExecutablePath: DEVELOPMENT.executablePath,
    pinnedBundleId: DEVELOPMENT.bundleId,
  };
  const wrongPinReport = reportOf(wrongPin);
  assert.equal(wrongPinReport.status, 'Mismatched');
  assert.equal(wrongPinReport.verified, false);
  assert.equal(wrongPinReport.dockPin.state, 'mismatch');
  const pinCheck = check(wrongPinReport, 'dockPin');
  assert.equal(pinCheck.reasonCode, 'dock_pin_mismatch');
  assert.match(pinCheck.remedy.message, new RegExp(STABLE.executablePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const wrongExecutable = baseInput();
  wrongExecutable.running.executablePath = DEVELOPMENT.executablePath;
  const wrongExecutableReport = reportOf(wrongExecutable);
  assert.equal(wrongExecutableReport.status, 'Mismatched');
  assert.equal(check(wrongExecutableReport, 'channelIsolation').reasonCode, 'running_executable_path_mismatch');
});

test('incomplete candidate identity is Unknown and lists the missing fields', () => {
  const input = baseInput();
  delete input.running.commit;
  input.available.version = undefined;
  const report = reportOf(input);
  const identity = check(report, 'identity');
  const incomplete = identity.findings.filter((entry) => entry.code === 'candidate_incomplete');

  assert.equal(report.status, 'Unknown');
  assert.equal(report.verified, false);
  assert.equal(report.exactCandidateMatch, false);
  assert.ok(incomplete.some((entry) => entry.role === 'running' && entry.fields.includes('commit')));
  assert.ok(incomplete.some((entry) => entry.role === 'available' && entry.fields.includes('version')));
});

test('package-manifest evidence claims must agree with the candidate; accepted claims keep Verified', () => {
  const validManifest = {
    sha256: MANIFEST_A,
    schema: 1,
    channel: 'stable',
    version: '3.1.0',
    build: '301',
    port: 3995,
    profileName: 'shall-control-center',
    signing: { mode: 'developer-id', developerId: true, notarized: true },
    source: { commit: COMMIT_A, trackedDirty: false },
    app: {
      fileCount: 2,
      totalBytes: 3,
      files: [{ path: 'a', size: 1 }, { path: 'b', size: 2 }],
    },
  };
  const good = baseInput();
  good.installed.packageManifest = validManifest;
  const goodReport = reportOf(good);
  assert.equal(goodReport.status, 'Verified');
  assert.equal(goodReport.verified, true);

  const bad = baseInput();
  bad.installed.packageManifest = {
    ...validManifest,
    channel: 'development',
    version: '9.9.9',
    build: '999',
    port: 3996,
    profileName: 'shall-control-center-dev',
    signing: { mode: 'ad-hoc', developerId: false, notarized: false },
    source: { commit: COMMIT_B, trackedDirty: false },
    app: {
      fileCount: 3,
      totalBytes: 4,
      files: [{ path: 'a', size: 1 }, { path: 'b', size: 2 }],
    },
  };
  const badReport = reportOf(bad);
  assert.equal(badReport.status, 'Mismatched');
  assert.equal(badReport.verified, false);
  const findingCodes = codes(check(badReport, 'identity'));
  for (const code of [
    'manifest_channel_mismatch',
    'manifest_version_mismatch',
    'manifest_build_mismatch',
    'manifest_profile_mismatch',
    'manifest_port_mismatch',
    'manifest_commit_mismatch',
    'manifest_signing_mismatch',
    'manifest_file_count_mismatch',
    'manifest_total_bytes_mismatch',
  ]) {
    assert.ok(findingCodes.includes(code), code);
  }
});

test('evidence-shaped flat signing fields (package-info/codesign style) normalize to the canonical signing state', () => {
  const input = baseInput();
  setAll(input, {
    signing: 'developer-id',
    developerId: true,
    notarized: true,
    codesignVerified: true,
  });
  const report = reportOf(input);

  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.deepEqual(
    {
      kind: report.candidate.signing.kind,
      developerId: report.candidate.signing.developerId,
      notarized: report.candidate.signing.notarized,
      verified: report.candidate.signing.verified,
    },
    { kind: 'developer-id', developerId: true, notarized: true, verified: true },
  );

  const adHoc = baseInput();
  setAll(adHoc, {
    signing: 'ad-hoc',
    developerId: false,
    notarized: false,
    codesignVerified: true,
  });
  const adHocReport = reportOf(adHoc);
  assert.equal(adHocReport.status, 'Limited');
  assert.equal(adHocReport.verified, false);
  assert.equal(check(adHocReport, 'signing').reasonCode, 'signing_ad_hoc');
});

test('an explicit manifest dirty flag conflicts with clean candidate source and is Mismatched', () => {
  const input = baseInput();
  input.installed.packageManifest = {
    sha256: MANIFEST_A,
    schema: 1,
    source: { commit: COMMIT_A, trackedDirty: true },
  };
  const report = reportOf(input);

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.ok(check(report, 'identity').findings.some((entry) => entry.code === 'manifest_source_conflict'));
});

test('an available candidate with incomplete identity is Unknown, not an assumed compatible upgrade', () => {
  const input = baseInput();
  delete input.available.commit;
  const report = reportOf(input);

  assert.equal(report.status, 'Unknown');
  assert.equal(report.verified, false);
  assert.equal(report.exactCandidateMatch, false);
});

test('clock injection is explicit, called once, and invalid inputs fail closed with stable error codes', () => {
  const { now: _ignored, ...attestations } = baseInput();
  let calls = 0;
  const evaluator = createReleaseProvenanceEvaluator({
    clock: () => {
      calls += 1;
      return T0;
    },
  });
  const report = evaluator.evaluate(attestations);
  assert.equal(calls, 1);
  assert.equal(report.status, 'Verified');
  assert.equal(report.evaluatedAt, iso(T0));

  assert.throws(
    () => evaluator.evaluate({ ...attestations, now: T0 }),
    (error) => error instanceof ReleaseProvenanceError && error.code === 'release-provenance/clock-conflict',
  );
  assert.throws(
    () => createReleaseProvenanceEvaluator({}),
    (error) => error instanceof ReleaseProvenanceError && error.code === 'release-provenance/invalid-clock',
  );
  assert.throws(
    () => evaluateReleaseProvenance({ ...baseInput(), now: '2026-12-23T10:00:00' }),
    (error) => error instanceof ReleaseProvenanceError && error.code === 'release-provenance/invalid-now',
  );
  assert.throws(
    () => evaluateReleaseProvenance(null),
    (error) => error instanceof ReleaseProvenanceError && error.code === 'release-provenance/invalid-input',
  );
  assert.throws(
    () => evaluateReleaseProvenance({ ...baseInput(), policy: { madeUpOption: true } }),
    (error) => error instanceof ReleaseProvenanceError && error.code === 'release-provenance/invalid-policy',
  );
  assert.equal(calls, 1);
});

test('policy receives only explicit fields; channel plan defaults preserve the packaging plan and add a distinct beta model', () => {
  assert.deepEqual(RELEASE_PROVENANCE_POLICY_DEFAULTS.requiredFlags, []);
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.maxObservationAgeMs, 5 * MINUTE);
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.maxTestReceiptAgeMs, 7 * DAY);
  assert.equal(RELEASE_CHANNEL_PLAN.stable.appName, 'Vanthor');
  assert.equal(RELEASE_CHANNEL_PLAN.development.appName, 'Vanthor Dev');
  assert.equal(RELEASE_CHANNEL_PLAN.beta.appName, 'Vanthor Beta');
  assert.equal(RELEASE_CHANNEL_PLAN.stable.bundleId, 'com.shall.controlcenter.personal');
  assert.equal(RELEASE_CHANNEL_PLAN.stable.profileName, 'shall-control-center');
  assert.equal(RELEASE_CHANNEL_PLAN.stable.port, 3995);
  assert.equal(RELEASE_CHANNEL_PLAN.development.bundleId, 'com.shall.controlcenter.dev');
  assert.equal(RELEASE_CHANNEL_PLAN.development.profileName, 'shall-control-center-dev');
  assert.equal(RELEASE_CHANNEL_PLAN.development.port, 3996);
  assert.equal(RELEASE_CHANNEL_PLAN.beta.channel, 'beta');
  assert.equal(RELEASE_CHANNEL_PLAN.beta.bundleId, 'com.shall.controlcenter.beta');
  assert.equal(RELEASE_CHANNEL_PLAN.beta.profileName, 'shall-control-center-beta');
  assert.equal(RELEASE_CHANNEL_PLAN.beta.port, 3999);
  for (const field of ['bundleId', 'profileName', 'port']) {
    const values = ['stable', 'beta', 'development'].map((channel) => RELEASE_CHANNEL_PLAN[channel][field]);
    assert.equal(new Set(values).size, 3, `${field} must be distinct across channels`);
  }

  const input = baseInput();
  input.policy = { maxObservationAgeMs: 2 * MINUTE };
  const report = reportOf(input);
  assert.equal(report.status, 'Verified');
  assert.equal(report.policy.maxObservationAgeMs, 2 * MINUTE);

  const customPlan = baseInput({ placement: { ...STABLE, port: 4995 } });
  customPlan.policy = { channelPlan: { stable: { port: 4995 } } };
  const customReport = reportOf(customPlan);
  assert.equal(customReport.status, 'Verified');
  assert.equal(customReport.policy.channelPlan.stable.port, 4995);
});

test('a custom channel plan that collides ports across channels is rejected at policy validation', () => {
  const input = baseInput();
  input.policy = {
    channelPlan: { stable: { port: 3995 }, beta: { port: 3995 } },
  };
  assert.throws(
    () => reportOf(input),
    (error) => error instanceof ReleaseProvenanceError
      && error.code === 'release-provenance/invalid-policy'
      && /port/.test(error.message)
      && /stable/.test(error.message)
      && /beta/.test(error.message),
  );
});

test('a placement value shared by candidates on two channels is still a cross-channel collision', () => {
  const collided = baseInput();
  // Stable candidate carries the Development port; the available Development
  // candidate legitimately uses that port. The evaluator sees the same value
  // across two channels and refuses it in addition to the port mismatch.
  collided.installed = { ...collided.installed, port: DEVELOPMENT.port };
  collided.running = { ...collided.running, port: DEVELOPMENT.port };
  collided.tested = { ...collided.tested, port: DEVELOPMENT.port };
  collided.testReceipt = {
    ...collided.testReceipt,
    candidate: { ...collided.testReceipt.candidate, port: DEVELOPMENT.port },
  };
  collided.available = candidate({
    channel: 'development',
    bundleId: DEVELOPMENT.bundleId,
    profileName: DEVELOPMENT.profileName,
    port: DEVELOPMENT.port,
    executablePath: DEVELOPMENT.executablePath,
    version: '3.2.0',
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
  });
  const report = reportOf(collided);
  assert.equal(report.status, 'Mismatched');
  const channel = check(report, 'channelIsolation');
  assert.ok(channel.findings.some((entry) => entry.code === 'cross_channel_collision'));
});

test('every non-Verified report attaches a remedy with checkId/code/message and never overrides verification evidence', () => {
  const inputs = [
    baseInput({ signing: AD_HOC }),
    baseInput({ signing: SIGNED_NOT_NOTARIZED }),
    (() => { const i = baseInput(); i.running.artifactSha256 = ARTIFACT_B; return i; })(),
    (() => { const i = baseInput(); delete i.testReceipt; return i; })(),
  ];
  for (const input of inputs) {
    const report = reportOf(input);
    assert.notEqual(report.status, 'Verified');
    assert.equal(report.verified, false);
    assert.ok(report.remedies.length > 0);
    for (const remedy of report.remedies) {
      assert.equal(typeof remedy.checkId, 'string');
      assert.equal(typeof remedy.code, 'string');
      assert.equal(typeof remedy.message, 'string');
      assert.ok(remedy.message.length > 20);
    }
  }

  const noReceipt = baseInput();
  delete noReceipt.testReceipt;
  const report = reportOf(noReceipt);
  assert.equal(report.verified, false);
  assert.equal(report.testReceiptVerified, false);
});

test('module source is import-free and has no ambient clock, randomness, fs/network or process access', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../src/releaseProvenance.js', import.meta.url)),
    'utf8',
  );
  assert.equal(/^\s*import\s/m.test(source), false, 'module must have no imports');
  assert.equal(/\brequire\s*\(/.test(source), false, 'module must not require()');
  assert.equal(/\bDate\.now\s*\(/.test(source), false, 'module must not read the wall clock');
  assert.equal(/\bMath\.random\s*\(/.test(source), false, 'module must not use randomness');
  assert.equal(/\bprocess\./.test(source), false, 'module must not read process state');
  assert.equal(/\bfetch\s*\(/.test(source), false, 'module must not use network fetch');
  assert.equal(/['"](?:node:)?(?:fs|http|https|net|child_process)['"]/.test(source), false);
  assert.equal(/readFile|writeFile|existsSync|createHash/.test(source), false, 'module must not perform file hashing/io');
});

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}
