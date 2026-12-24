// W378-G3 (SW-517/P0-10/W378-G3) — Developer ID signer/team identity.
//
// Pure releaseProvenance evaluator cases plus a small adapter pass-through
// probe. All identities are synthetic caller-supplied strings: no real
// codesign, notarytool, Gatekeeper, certificate chain or Windows Authenticode
// verification is implied or exercised.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RELEASE_PROVENANCE_LIMITS,
  RELEASE_PROVENANCE_POLICY_DEFAULTS,
  createReleaseProvenanceEvaluator,
  evaluateReleaseProvenance,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import {
  collectReleaseProvenanceObservations,
  mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const COMMIT = 'a'.repeat(40);
const ARTIFACT = '1'.repeat(64);
const MANIFEST = '3'.repeat(64);
const PLACEMENT = Object.freeze({
  channel: 'stable',
  bundleId: 'com.shall.controlcenter.personal',
  profileName: 'shall-control-center',
  port: 3995,
  executablePath: '/Applications/Shall Control Center.app/Contents/MacOS/Shall',
});
const SIGNED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: true, verified: true,
});
const TEAM_A = 'TEAM-A';
const TEAM_B = 'TEAM-B';
const SIGNER_A = 'SIGNER-A';
const SIGNER_B = 'SIGNER-B';

function candidate(overrides = {}) {
  return {
    version: '3.1.0', build: '301', commit: COMMIT, ...PLACEMENT,
    artifactSha256: ARTIFACT, packageManifest: { sha256: MANIFEST },
    databaseMigrationVersion: '0071_v8_marketplace_favorites_collections.sql',
    effectiveFlags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    signing: { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A },
    observedAt: new Date(NOW - 60_000).toISOString(),
    builtAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    source: { dirty: false, patched: false },
    ...overrides,
  };
}

function provenanceInput() {
  const make = () => candidate();
  return {
    now: NOW,
    installed: make(), running: make(), available: make(), tested: make(),
    testReceipt: {
      id: 'w517-synthetic-receipt-301',
      testedAt: new Date(NOW - 3_600_000).toISOString(),
      outcome: 'passed',
      candidate: make(),
    },
  };
}

function overrideAll(input, patch) {
  for (const record of [input.installed, input.running, input.available, input.tested, input.testReceipt.candidate]) {
    patch(record);
  }
  return input;
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const findingCodes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
test('W378-G3 normalized signing carries teamIdentifier/signerId; one consistent team stays Verified; absent identity is not invented', () => {
  const report = evaluateReleaseProvenance(provenanceInput());
  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(report.candidate.signing.signerId, SIGNER_A);
  assert.equal(report.roles.running.signing.teamIdentifier, TEAM_A);
  assert.equal(report.testReceipt.candidate.signing.signerId, SIGNER_A);

  // Flat package-info/codesign-shaped evidence is normalized too.
  const flat = provenanceInput();
  overrideAll(flat, (record) => {
    record.signing = 'developer-id';
    record.developerId = true;
    record.notarized = true;
    record.codesignVerified = true;
    record.teamIdentifier = TEAM_A;
    record.signerId = SIGNER_A;
  });
  const flatReport = evaluateReleaseProvenance(flat);
  assert.equal(flatReport.status, 'Verified');
  assert.equal(flatReport.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(flatReport.candidate.signing.signerId, SIGNER_A);

  // Nested signer { id, teamId } is accepted as one identity, never combined
  // with a conflicting alias.
  const nested = provenanceInput();
  overrideAll(nested, (record) => {
    record.signing = { ...SIGNED, signer: { id: SIGNER_A, teamId: TEAM_A } };
  });
  assert.equal(evaluateReleaseProvenance(nested).status, 'Verified');

  // No team identity supplied: stays honest (not fabricated), baseline remains
  // Verified because team identity is optional without a trusted allowlist.
  const noIdentity = provenanceInput();
  overrideAll(noIdentity, (record) => { record.signing = { ...SIGNED }; });
  const noIdentityReport = evaluateReleaseProvenance(noIdentity);
  assert.equal(noIdentityReport.status, 'Verified');
  assert.equal(Object.hasOwn(noIdentityReport.candidate.signing, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(noIdentityReport.candidate.signing, 'signerId'), false);
  assert.equal(noIdentityReport.policy.trustedTeamIdentifiers, null);
  assert.equal(noIdentityReport.policy.trustedSignerIds, null);
});

test('W378-G3 cross-team roles are Mismatched and never exact-match Verified', () => {
  for (const role of ['running', 'tested']) {
    const input = provenanceInput();
    input[role].signing = { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A };
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Mismatched', role);
    assert.equal(report.verified, false, role);
    assert.equal(report.exactCandidateMatch, false, role);
    const identity = checkFor(report, 'identity');
    assert.ok(identity.findings.some((finding) => /mismatch$/.test(finding.code)
      && Array.isArray(finding.fields) && finding.fields.includes('signing')), role);
  }

  // The available record is compared by the update check (same version):
  // the team change is a same-version different artifact, Mismatched.
  const availableCross = provenanceInput();
  availableCross.available.signing = { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A };
  const availableReport = evaluateReleaseProvenance(availableCross);
  assert.equal(availableReport.status, 'Mismatched');
  assert.equal(availableReport.verified, false);
  assert.ok(findingCodes(availableReport, 'update').includes('same_version_different_artifact'));

  const receiptCross = provenanceInput();
  receiptCross.testReceipt.candidate.signing = { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A };
  const receiptReport = evaluateReleaseProvenance(receiptCross);
  assert.equal(receiptReport.status, 'Mismatched');
  assert.equal(receiptReport.verified, false);
  assert.equal(receiptReport.testReceiptVerified, false);
  assert.ok(checkFor(receiptReport, 'identity').findings.some(
    (finding) => finding.code === 'installed_receipt_candidate_mismatch'
      && finding.fields.includes('signing'),
  ));

  // A different signerId is also an identity mismatch, even in the same team.
  const signerCross = provenanceInput();
  signerCross.running.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_B };
  const signerReport = evaluateReleaseProvenance(signerCross);
  assert.equal(signerReport.status, 'Mismatched');
  assert.equal(signerReport.verified, false);
});

test('W378-G3 trustedTeamIdentifiers / trustedSignerIds require expected identity, including via createReleaseProvenanceEvaluator', () => {
  const trustedTeam = provenanceInput();
  trustedTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  assert.equal(evaluateReleaseProvenance(trustedTeam).status, 'Verified');

  const untrustedTeam = provenanceInput();
  overrideAll(untrustedTeam, (record) => { record.signing = { ...SIGNED, teamIdentifier: TEAM_B }; });
  untrustedTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const untrustedReport = evaluateReleaseProvenance(untrustedTeam);
  assert.equal(untrustedReport.status, 'Mismatched');
  assert.equal(untrustedReport.verified, false);
  assert.ok(findingCodes(untrustedReport, 'signing').includes('signing_team_untrusted'));
  assert.ok(untrustedReport.remedies.some((remedy) => remedy.code === 'signing_team_untrusted'));
  assert.deepEqual(untrustedReport.policy.trustedTeamIdentifiers, [TEAM_A]);

  const missingTeam = provenanceInput();
  overrideAll(missingTeam, (record) => { record.signing = { ...SIGNED }; });
  missingTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const missingReport = evaluateReleaseProvenance(missingTeam);
  assert.equal(missingReport.status, 'Unknown');
  assert.equal(missingReport.verified, false);
  assert.ok(findingCodes(missingReport, 'signing').includes('signing_team_identity_unknown'));

  const trustedSigner = provenanceInput();
  trustedSigner.policy = { trustedSignerIds: [SIGNER_A] };
  assert.equal(evaluateReleaseProvenance(trustedSigner).status, 'Verified');

  const untrustedSigner = provenanceInput();
  untrustedSigner.policy = { trustedSignerIds: [SIGNER_B] };
  const untrustedSignerReport = evaluateReleaseProvenance(untrustedSigner);
  assert.equal(untrustedSignerReport.status, 'Mismatched');
  assert.equal(untrustedSignerReport.verified, false);
  assert.ok(findingCodes(untrustedSignerReport, 'signing').includes('signing_signer_untrusted'));

  const missingSigner = provenanceInput();
  overrideAll(missingSigner, (record) => { record.signing = { ...SIGNED, teamIdentifier: TEAM_A }; });
  missingSigner.policy = { trustedSignerIds: [SIGNER_A] };
  const missingSignerReport = evaluateReleaseProvenance(missingSigner);
  assert.equal(missingSignerReport.status, 'Unknown');
  assert.equal(missingSignerReport.verified, false);
  assert.ok(findingCodes(missingSignerReport, 'signing').includes('signing_signer_identity_unknown'));

  // Injectable evaluator policy: same clock, identical attestation, only the
  // injected trusted team set differs.
  const evaluator = createReleaseProvenanceEvaluator({
    clock: () => NOW,
    policy: { trustedTeamIdentifiers: [TEAM_A] },
  });
  const accepted = provenanceInput();
  delete accepted.now;
  delete accepted.policy;
  assert.equal(evaluator.evaluate(accepted).status, 'Verified');
  const rejected = provenanceInput();
  delete rejected.now;
  delete rejected.policy;
  overrideAll(rejected, (record) => { record.signing = { ...SIGNED, teamIdentifier: TEAM_B }; });
  assert.equal(evaluator.evaluate(rejected).status, 'Mismatched');

  // Malformed/conflicting identity claims are Mismatched, never silently one
  // of the two values.
  const conflicting = provenanceInput();
  conflicting.installed.signing = { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B };
  const conflictingReport = evaluateReleaseProvenance(conflicting);
  assert.equal(conflictingReport.status, 'Mismatched');
  assert.equal(conflictingReport.verified, false);
  assert.ok(findingCodes(conflictingReport, 'signing').includes('signing_claim_inconsistent'));

  // Invalid trusted-list shapes fail closed at the policy boundary.
  assert.throws(
    () => evaluateReleaseProvenance({ ...provenanceInput(), policy: { trustedTeamIdentifiers: TEAM_A } }),
    (error) => error?.code === 'release-provenance/invalid-policy',
  );
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.trustedTeamIdentifiers, null);
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.trustedSignerIds, null);
});

test('W378-G3 same-version or upgrade candidate signed by another team is Mismatched/Unknown and cannot be Verified', () => {
  // Same version, only the signing team differs from the installed identity.
  const sameVersion = provenanceInput();
  sameVersion.available.signing = { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A };
  const sameReport = evaluateReleaseProvenance(sameVersion);
  assert.equal(sameReport.status, 'Mismatched');
  assert.equal(sameReport.verified, false);
  const sameUpdate = checkFor(sameReport, 'update');
  assert.ok(sameUpdate.findings.some((finding) => finding.code === 'available_signing_identity_mismatch'
    && finding.fields.includes('signing.teamIdentifier')));
  assert.ok(findingCodes(sameReport, 'update').includes('same_version_different_artifact'));

  // A newer candidate with a different team is refused as cross-team signing,
  // not merely marked "Limited pending smoke".
  const upgrade = provenanceInput();
  upgrade.available = candidate({
    version: '3.2.0', build: '302', commit: 'b'.repeat(40), artifactSha256: '2'.repeat(64),
    packageManifest: { sha256: '4'.repeat(64) },
    signing: { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A },
  });
  const upgradeReport = evaluateReleaseProvenance(upgrade);
  assert.equal(upgradeReport.status, 'Mismatched');
  assert.equal(upgradeReport.verified, false);
  assert.ok(findingCodes(upgradeReport, 'update').includes('available_signing_identity_mismatch'));
  assert.equal(upgradeReport.update.kind, 'upgrade');

  // With a trusted allowlist, the available team is also untrusted.
  upgrade.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const upgradeTrusted = evaluateReleaseProvenance(upgrade);
  assert.equal(upgradeTrusted.status, 'Mismatched');
  assert.equal(upgradeTrusted.verified, false);
  assert.ok(findingCodes(upgradeTrusted, 'update').includes('available_signing_team_untrusted'));

  // An upgrade missing the team identity cannot be confirmed as the same team.
  const missing = provenanceInput();
  missing.available = candidate({
    version: '3.2.0', build: '302', commit: 'b'.repeat(40), artifactSha256: '2'.repeat(64),
    packageManifest: { sha256: '4'.repeat(64) },
    signing: { ...SIGNED, signerId: SIGNER_A },
  });
  const missingReport = evaluateReleaseProvenance(missing);
  assert.equal(missingReport.status, 'Unknown');
  assert.equal(missingReport.verified, false);
  assert.ok(findingCodes(missingReport, 'update').includes('available_signing_identity_unknown'));

  // Different signerId on an upgrade is the analogous contradiction.
  const signer = provenanceInput();
  signer.available = candidate({
    version: '3.2.0', build: '302', commit: 'b'.repeat(40), artifactSha256: '2'.repeat(64),
    packageManifest: { sha256: '4'.repeat(64) },
    signing: { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_B },
  });
  const signerReport = evaluateReleaseProvenance(signer);
  assert.equal(signerReport.status, 'Mismatched');
  assert.ok(signerReport.checks.find((entry) => entry.id === 'update').findings.some(
    (finding) => finding.code === 'available_signing_identity_mismatch'
      && finding.fields.includes('signing.signerId'),
  ));
});

test('W378-G3 manifest signing identity must agree with the candidate; invalid signature stays Blocked', () => {
  const manifestCross = provenanceInput();
  manifestCross.installed.packageManifest = {
    sha256: MANIFEST,
    signing: { kind: 'developer-id', developerId: true, notarized: true, teamIdentifier: TEAM_B },
  };
  const manifestReport = evaluateReleaseProvenance(manifestCross);
  assert.equal(manifestReport.status, 'Mismatched');
  assert.equal(manifestReport.verified, false);
  assert.ok(checkFor(manifestReport, 'identity').findings.some(
    (finding) => finding.code === 'manifest_signing_mismatch'
      && finding.role === 'installed'
      && finding.message.includes('signing.teamIdentifier'),
  ));

  const invalid = provenanceInput();
  overrideAll(invalid, (record) => { record.signing = { ...SIGNED, teamIdentifier: TEAM_A, verified: false }; });
  const invalidReport = evaluateReleaseProvenance(invalid);
  assert.equal(invalidReport.status, 'Blocked');
  assert.equal(invalidReport.verified, false);
  assert.ok(findingCodes(invalidReport, 'signing').includes('signing_signature_invalid'));

  // The model never upgrades an identity to a certificate/Authenticode claim.
  const text = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.match(text, /certificate chain/);
  assert.match(text, /Authenticode/);
  assert.match(text, /not a certificate authority/i);
  assert.match(text, /caller-attested/);
});

test('W378-G3 adapter copies teamIdentifier/signerId verbatim from package metadata and drops a contradicted identity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w517-team-identity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shall-control-center', version: '3.1.0' }));
  writeFileSync(join(dir, 'scripts', 'shall.mjs'), "export const VERSION = '3.1.0';\n");

  const packageInfoPath = join(dir, 'package-info.json');
  writeFileSync(packageInfoPath, JSON.stringify({
    schema: 1, product: 'Shall Control Center', channel: 'stable', appName: 'Shall Control Center',
    bundleId: PLACEMENT.bundleId, version: '3.1.0', build: '301', profileName: PLACEMENT.profileName,
    port: PLACEMENT.port, sourceCommit: COMMIT, sourceBranch: 'main', sourceTrackedDirty: false,
    staging: false, signing: 'developer-id', notarized: true, developerId: true,
    codesignVerified: true, teamIdentifier: TEAM_A, signerId: SIGNER_A,
  }));
  const manifestPath = join(dir, 'package-manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    schema: 1, generator: 'w517-synthetic', generatedAt: '2026-12-23T08:00:00.000Z',
    channel: 'stable', appName: 'Shall Control Center', bundleId: PLACEMENT.bundleId,
    version: '3.1.0', build: '301', port: PLACEMENT.port, profileName: PLACEMENT.profileName,
    signing: {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A,
    },
    stagingOnly: false,
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    verification: { codesignVerified: true },
    dmg: { file: 'synthetic.dmg', size: 1, sha256: ARTIFACT },
    app: { fileCount: 0, totalBytes: 0 },
  }));

  const obs = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: dir, packageInfoPath, packageManifestPath: manifestPath,
    health: { status: 'ok', app: 'Shall Control Center', version: '3.1.0', time: new Date(NOW - 60_000).toISOString() },
  });
  assert.equal(obs.packageInfo.teamIdentifier, TEAM_A);
  assert.equal(obs.packageInfo.signerId, SIGNER_A);
  assert.equal(obs.packageManifest.signing.teamIdentifier, TEAM_A);
  assert.equal(obs.packageManifest.signing.signerId, SIGNER_A);

  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  assert.equal(mapped.input.installed.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.installed.signing.signerId, SIGNER_A);
  assert.equal(mapped.input.running.signing.teamIdentifier, TEAM_A);

  // The optional trusted allowlist reaches the evaluator's input policy.
  const policyMapped = mapReleaseProvenanceInput(obs, {
    now: NOW, policy: { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] },
  });
  assert.deepEqual(policyMapped.input.policy.trustedTeamIdentifiers, [TEAM_A]);
  assert.deepEqual(policyMapped.input.policy.trustedSignerIds, [SIGNER_A]);

  // package-info and package-manifest disagree on the team: record the
  // contradiction and leave the identity unknown (never pick a side).
  const conflicting = JSON.parse(JSON.stringify(obs));
  conflicting.packageManifest.signing.teamIdentifier = TEAM_B;
  const conflictMapped = mapReleaseProvenanceInput(conflicting, { now: NOW });
  assert.ok(conflictMapped.contradictions.some(
    (entry) => entry.code === 'signing_claim_conflict' && entry.field === 'teamIdentifier',
  ));
  assert.equal(Object.hasOwn(conflictMapped.input.installed.signing, 'teamIdentifier'), false);
});
