// SW-526 / P0-10 / W378-G3 / W519-F1-F3 — release-provenance signer/team
// identity conflict lows.
//
// Fixes and locks the three residuals recorded by the independent w519
// validation:
//   W519-F1  packageManifest.signing inconsistent -> manifest_signing_mismatch,
//            Mismatched, never Verified.
//   W519-F2  malformed/conflicting signing identity on running/tested/available/
//            testReceipt.candidate -> signing_claim_inconsistent, Mismatched
//            (not Unknown candidate_incomplete, never Verified).
//   W519-F3  adapter readSigningIdentity reports intra-source alias conflicts
//            and malformed values instead of collapsing to the first alias;
//            packageInfo/manifest conflicts are normalised honestly and an
//            inconsistent attestation stays Mismatched.
//
// identities are synthetic caller-attested strings only. Nothing here runs
// codesign, notarytool or Gatekeeper or claims a certificate chain. All inputs
// are fixtures; no browser, network or credentials are used.
//
// Run: node --test --test-reporter=spec \
//   apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  RELEASE_PROVENANCE_LIMITS,
  evaluateReleaseProvenance,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import {
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
  mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const OBSERVED_AT = new Date(NOW - 60_000).toISOString();
const BUILT_AT = new Date(NOW - 2 * 3_600_000).toISOString();
const TESTED_AT = new Date(NOW - 3_600_000).toISOString();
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

// Deliberately synthetic identity strings, not real Apple team IDs.
const TEAM_A = 'W526-TEAM-ALPHA';
const TEAM_B = 'W526-TEAM-BETA';
const SIGNER_A = 'W526-SIGNER-ALPHA';
const SIGNER_B = 'W526-SIGNER-BETA';

function teamSigned(team = TEAM_A, signer = SIGNER_A) {
  return { ...SIGNED, teamIdentifier: team, signerId: signer };
}

function candidate(overrides = {}) {
  return {
    version: '3.1.0',
    build: '301',
    commit: COMMIT,
    ...PLACEMENT,
    artifactSha256: ARTIFACT,
    packageManifest: { sha256: MANIFEST },
    databaseMigrationVersion: '0071_v8_marketplace_favorites_collections.sql',
    effectiveFlags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    signing: teamSigned(),
    observedAt: OBSERVED_AT,
    builtAt: BUILT_AT,
    source: { dirty: false, patched: false },
    ...overrides,
  };
}

function provenanceInput() {
  const make = () => candidate();
  return {
    now: NOW,
    installed: make(),
    running: make(),
    available: make(),
    tested: make(),
    testReceipt: {
      id: 'w526-synthetic-receipt-301',
      testedAt: TESTED_AT,
      outcome: 'passed',
      candidate: make(),
    },
  };
}

function overrideAll(input, patch) {
  for (const record of [
    input.installed,
    input.running,
    input.available,
    input.tested,
    input.testReceipt.candidate,
  ]) patch(record);
  return input;
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const codes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
const allCodes = (report) => report.checks.flatMap((check) => check.findings.map((finding) => finding.code));

const ROLE_TARGETS = [
  ['installed', (input) => input.installed],
  ['running', (input) => input.running],
  ['available', (input) => input.available],
  ['tested', (input) => input.tested],
  ['testReceipt.candidate', (input) => input.testReceipt.candidate],
];

// ---------------------------------------------------------------------------
// Adapter observation fixture accepted by the pure map/evaluate path.
// ---------------------------------------------------------------------------

function canonicalObservations(team = TEAM_A, signer = SIGNER_A) {
  const make = () => candidate({ signing: { ...SIGNED, teamIdentifier: team, signerId: signer } });
  return {
    schema: 'shall.releaseProvenanceAdapter.observations.v1',
    version: 1,
    capturedAt: new Date(NOW).toISOString(),
    runtimeKind: 'packaged',
    runtime: {
      root: '/synthetic/w526-runtime',
      packageJsonPresent: true,
      packageJsonVersion: '3.1.0',
      cliPresent: true,
      cliVersion: '3.1.0',
    },
    help: { packaged: true },
    packageInfo: {
      schema: 1,
      product: 'Shall Control Center',
      channel: 'stable',
      appName: 'Shall Control Center',
      bundleId: PLACEMENT.bundleId,
      version: '3.1.0',
      build: '301',
      profileName: PLACEMENT.profileName,
      port: PLACEMENT.port,
      sourceCommit: COMMIT,
      sourceBranch: 'main',
      sourceTrackedDirty: false,
      staging: false,
      signing: 'developer-id',
      developerId: true,
      notarized: true,
      codesignVerified: true,
      teamIdentifier: team,
      signerId: signer,
    },
    packageManifest: {
      schema: 1,
      generator: 'w526-synthetic',
      generatedAt: BUILT_AT,
      channel: 'stable',
      appName: 'Shall Control Center',
      bundleId: PLACEMENT.bundleId,
      version: '3.1.0',
      build: '301',
      port: PLACEMENT.port,
      profileName: PLACEMENT.profileName,
      signing: {
        kind: 'developer-id',
        developerId: true,
        notarized: true,
        teamIdentifier: team,
        signerId: signer,
      },
      stagingOnly: false,
      source: { commit: COMMIT, branch: 'main', trackedDirty: false },
      verification: { codesignVerified: true },
      dmg: { file: 'w526-synthetic.dmg', size: 1, sha256: ARTIFACT },
      app: { fileCount: 0, totalBytes: 0 },
    },
    packageManifestSha256: MANIFEST,
    artifact: { sha256: ARTIFACT, manifestDmgSha256: ARTIFACT },
    health: { status: 'ok', app: 'Shall Control Center', version: '3.1.0', time: OBSERVED_AT },
    diagnostics: {
      capturedAt: OBSERVED_AT,
      runtimeVersion: { status: 'ok', observedRuntime: '3.1.0', observedPackage: '3.1.0' },
      database: { status: 'ok', migrations: 70, migrationHead: '0071_v8_marketplace_favorites_collections', ready: true },
    },
    readiness: {
      evaluatedAt: OBSERVED_AT,
      flags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    },
    channelSettings: null,
    executablePath: PLACEMENT.executablePath,
    attestations: {
      available: make(),
      tested: make(),
      testReceipt: {
        id: 'w526-canonical-receipt-301',
        testedAt: TESTED_AT,
        outcome: 'passed',
        candidate: make(),
      },
    },
  };
}

function makeRuntimeFixture(t, { packageInfo = null, packageManifest = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'w526-identity-conflict-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shall-control-center', version: '3.1.0' }));
  writeFileSync(join(dir, 'scripts', 'shall.mjs'), "export const VERSION = '3.1.0';\n");
  const packageInfoPath = join(dir, 'package-info.json');
  const packageManifestPath = join(dir, 'package-manifest.json');
  if (packageInfo !== null) writeFileSync(packageInfoPath, JSON.stringify(packageInfo));
  if (packageManifest !== null) writeFileSync(packageManifestPath, JSON.stringify(packageManifest));
  return { dir, packageInfoPath, packageManifestPath };
}

function packageInfoRaw(extra = {}) {
  return {
    schema: 1,
    product: 'Shall Control Center',
    channel: 'stable',
    appName: 'Shall Control Center',
    bundleId: PLACEMENT.bundleId,
    version: '3.1.0',
    build: '301',
    profileName: PLACEMENT.profileName,
    port: PLACEMENT.port,
    sourceCommit: COMMIT,
    sourceBranch: 'main',
    sourceTrackedDirty: false,
    staging: false,
    signing: 'developer-id',
    notarized: true,
    developerId: true,
    codesignVerified: true,
    ...extra,
  };
}

function packageManifestRaw(signing, extra = {}) {
  return {
    schema: 1,
    generator: 'w526-synthetic',
    generatedAt: BUILT_AT,
    channel: 'stable',
    appName: 'Shall Control Center',
    bundleId: PLACEMENT.bundleId,
    version: '3.1.0',
    build: '301',
    port: PLACEMENT.port,
    profileName: PLACEMENT.profileName,
    signing,
    stagingOnly: false,
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    verification: { codesignVerified: true },
    dmg: { file: 'w526-synthetic.dmg', size: 1, sha256: ARTIFACT },
    app: { fileCount: 0, totalBytes: 0 },
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// W519-F1 — manifest signing inconsistency.
// ---------------------------------------------------------------------------

test('W519-F1: conflicting or malformed packageManifest.signing is Mismatched (manifest_signing_mismatch), never Verified or guessed', (t) => {
  const manifestSigningCases = [
    ['conflicting team aliases', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }],
    ['conflicting signer aliases', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 123, signerId: SIGNER_A }],
    ['whitespace-only teamIdentifier', { ...SIGNED, teamIdentifier: '   ', signerId: SIGNER_A }],
    ['129-char signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: 'S'.repeat(129) }],
    ['conflicting nested signer team', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B } }],
  ];

  let covered = 0;
  for (const [role, target] of ROLE_TARGETS) {
    for (const [label, manifestSigning] of manifestSigningCases) {
      const input = provenanceInput();
      target(input).packageManifest = { sha256: MANIFEST, signing: manifestSigning };
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${label}`);
      assert.equal(report.verified, false, `${role} ${label}`);
      const identity = checkFor(report, 'identity');
      assert.equal(identity.status, 'Mismatched', `${role} ${label}`);
      assert.ok(
        identity.findings.some((finding) => finding.code === 'manifest_signing_mismatch'
          && finding.status === 'Mismatched' && finding.role === role),
        `${role} ${label}: manifest_signing_mismatch is Mismatched for the role`,
      );
      if (role === 'installed') {
        // The candidate's own consistent identity is never overwritten by a
        // conflicting manifest claim.
        assert.equal(report.candidate.signing.teamIdentifier, TEAM_A, `${label}: candidate identity is not guessed`);
        assert.equal(report.candidate.signing.signerId, SIGNER_A, `${label}: candidate signer is not guessed`);
      }
      covered += 1;
    }
  }

  // A consistent manifest signing identity still evaluates Verified.
  const positive = provenanceInput();
  positive.installed.packageManifest = {
    sha256: MANIFEST,
    signing: { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A },
  };
  const positiveReport = evaluateReleaseProvenance(positive);
  assert.equal(positiveReport.status, 'Verified');
  assert.equal(positiveReport.verified, true);
  assert.equal(codes(positiveReport, 'identity').includes('manifest_signing_mismatch'), false);

  t.diagnostic(`W519-F1: ${covered}/${covered} conflicting/malformed manifest signings are Mismatched for all five candidate roles; consistent manifest stays Verified`);
});

// ---------------------------------------------------------------------------
// W519-F2 — non-installed role signing inconsistency.
// ---------------------------------------------------------------------------

test('W519-F2: conflicting/malformed signing identity on running/tested/available/testReceipt is Mismatched with signing_claim_inconsistent, never Unknown or Verified', (t) => {
  const badSignings = [
    ['conflicting team aliases', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier'],
    ['conflicting signer aliases', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }, 'signerId'],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 123, signerId: SIGNER_A }, 'teamIdentifier'],
    ['empty teamIdentifier', { ...SIGNED, teamIdentifier: '', signerId: SIGNER_A }, 'teamIdentifier'],
    ['overlong signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: 'S'.repeat(129) }, 'signerId'],
  ];
  let covered = 0;
  for (const [role, target] of ROLE_TARGETS) {
    for (const [label, signing, conflictedField] of badSignings) {
      const input = provenanceInput();
      target(input).signing = signing;
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${label}`);
      assert.equal(report.verified, false, `${role} ${label}`);
      assert.equal(report.exactCandidateMatch, false, `${role} ${label}`);
      const identity = checkFor(report, 'identity');
      assert.equal(identity.status, 'Mismatched', `${role} ${label}`);
      assert.ok(
        identity.findings.some((finding) => finding.code === 'signing_claim_inconsistent'
          && finding.status === 'Mismatched' && finding.role === role
          && finding.fields.includes('signing')),
        `${role} ${label}: identity check carries the role's signing_claim_inconsistent Mismatched finding`,
      );
      assert.ok(allCodes(report).includes('signing_claim_inconsistent'), `${role} ${label}`);
      const summary = role === 'testReceipt.candidate' ? report.testReceipt.candidate : report.roles[role];
      assert.equal(Object.hasOwn(summary.signing, conflictedField), false, `${role} ${label}: conflicting ${conflictedField} is not guessed`);
      assert.notEqual(summary.signing.teamIdentifier, TEAM_B, `${role} ${label}: conflicting team value never wins`);
      assert.notEqual(summary.signing.signerId, SIGNER_B, `${role} ${label}: conflicting signer value never wins`);
      assert.equal(summary.identityComplete, false, `${role} ${label}: still incomplete, but Mismatched wins`);
      covered += 1;
    }
  }
  t.diagnostic(`W519-F2: ${covered}/${covered} malformed/conflicting non-installed signing identities are Mismatched (never Unknown-only, never Verified)`);
});

test('W519-F2: an explicit inconsistency marker is fail-closed for every role, including installed, and never verified', () => {
  for (const [role, target] of ROLE_TARGETS) {
    const input = provenanceInput();
    target(input).signing = {
      ...SIGNED, inconsistent: true, inconsistentFields: ['teamIdentifier'],
    };
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Mismatched', role);
    assert.equal(report.verified, false, role);
    const identity = checkFor(report, 'identity');
    assert.ok(
      identity.findings.some((finding) => finding.code === 'signing_claim_inconsistent'
        && finding.status === 'Mismatched' && finding.role === role),
      `${role}: explicit inconsistency marker is a Mismatched identity finding`,
    );
    assert.ok(allCodes(report).includes('signing_claim_inconsistent'), role);
  }
});

test('regression controls: valid single-team stays Verified; missing identity is optional; allowlist match/wrong/missing and cross-team behave unchanged', () => {
  const valid = evaluateReleaseProvenance(provenanceInput());
  assert.equal(valid.status, 'Verified');
  assert.equal(valid.verified, true);
  assert.equal(valid.candidate.signing.teamIdentifier, TEAM_A);

  const missing = provenanceInput();
  overrideAll(missing, (record) => { record.signing = { ...SIGNED }; });
  const missingReport = evaluateReleaseProvenance(missing);
  assert.equal(missingReport.status, 'Verified');
  assert.equal(Object.hasOwn(missingReport.candidate.signing, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(missingReport.candidate.signing, 'signerId'), false);

  const trusted = provenanceInput();
  trusted.policy = { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] };
  assert.equal(evaluateReleaseProvenance(trusted).status, 'Verified');

  const wrongTeam = provenanceInput();
  wrongTeam.policy = { trustedTeamIdentifiers: [TEAM_B] };
  const wrongTeamReport = evaluateReleaseProvenance(wrongTeam);
  assert.equal(wrongTeamReport.status, 'Mismatched');
  assert.ok(codes(wrongTeamReport, 'signing').includes('signing_team_untrusted'));

  const missingTeam = provenanceInput();
  overrideAll(missingTeam, (record) => { record.signing = { ...SIGNED }; });
  missingTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const missingTeamReport = evaluateReleaseProvenance(missingTeam);
  assert.equal(missingTeamReport.status, 'Unknown');
  assert.ok(codes(missingTeamReport, 'signing').includes('signing_team_identity_unknown'));

  const crossTeam = provenanceInput();
  crossTeam.running.signing = teamSigned(TEAM_B, SIGNER_A);
  const crossTeamReport = evaluateReleaseProvenance(crossTeam);
  assert.equal(crossTeamReport.status, 'Mismatched');
  assert.ok(crossTeamReport.checks.find((check) => check.id === 'identity').findings.some(
    (finding) => finding.code === 'installed_running_mismatch' && finding.fields.includes('signing'),
  ));

  // A malformed claim under an allowlist is Mismatched, never softened to
  // signing_team_identity_unknown (Unknown).
  const malformedTrusted = provenanceInput();
  malformedTrusted.installed.signing = { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A };
  malformedTrusted.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const malformedTrustedReport = evaluateReleaseProvenance(malformedTrusted);
  assert.equal(malformedTrustedReport.status, 'Mismatched');
  assert.ok(codes(malformedTrustedReport, 'signing').includes('signing_claim_inconsistent'));
  assert.equal(codes(malformedTrustedReport, 'signing').includes('signing_team_identity_unknown'), false);
});

// ---------------------------------------------------------------------------
// W519-F3 — adapter readSigningIdentity conflict handling.
// ---------------------------------------------------------------------------

test('W519-F3: packageInfo intra-source alias conflicts and non-string identities are preserved, never collapsed to the first alias', (t) => {
  const cases = [
    ['conflicting team aliases', { teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['conflicting signer aliases', { teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['non-string teamIdentifier', { teamIdentifier: 123, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['empty signerId', { teamIdentifier: TEAM_A, signerId: '   ' }, 'signerId', 'teamIdentifier', TEAM_A],
    ['overlong teamIdentifier', { teamIdentifier: 'T'.repeat(129), signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
  ];

  for (const [label, rawExtra, field, survivorField, survivorValue] of cases) {
    const fixture = makeRuntimeFixture(t, { packageInfo: packageInfoRaw(rawExtra) });
    const observed = collectReleaseProvenanceObservations({
      now: NOW, runtimeRoot: fixture.dir, packageInfoPath: fixture.packageInfoPath,
    });
    assert.equal(observed.packageInfo.identityInconsistent, true, `${label}: packageInfo carries the conflict flag`);
    assert.ok(observed.packageInfo.identityInconsistentFields.includes(field), `${label}: conflicting field recorded`);
    assert.equal(Object.hasOwn(observed.packageInfo, field), false, `${label}: no first alias chosen`);
    assert.equal(Object.hasOwn(observed.packageInfo, 'teamId'), false, `${label}: raw alias not copied`);
    assert.equal(observed.packageInfo[survivorField], survivorValue, `${label}: unaffected ${survivorField} survives`);

    const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
    assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
      && entry.field === field && entry.source === 'packageInfo'), `${label}: conflict reported`);
    assert.equal(Object.hasOwn(mapped.input.installed.signing, field), false, `${label}: combined signing does not pick a side`);
    assert.equal(mapped.input.installed.signing.inconsistent, true, `${label}: combined signing is inconsistent`);
    assert.ok(mapped.input.installed.signing.inconsistentFields.includes(field), `${label}: field kept for reporting`);

    const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
    assert.equal(evaluation.status, 'Mismatched', `${label}: adapter verdict Mismatched`);
    assert.equal(evaluation.verified, false, `${label}: never Verified`);
    assert.equal(evaluation.report.status, 'Mismatched', `${label}: core report Mismatched`);
    assert.ok(allCodes(evaluation.report).includes('signing_claim_inconsistent'), `${label}: core sees the conflict`);
  }
});

test('W519-F3: packageManifest intra-source conflicts are preserved and not masked by a consistent packageInfo', (t) => {
  // packageInfo is clean TEAM_A; the manifest contradicts itself on the team.
  const fixture = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, signerId: SIGNER_A }),
    packageManifest: packageManifestRaw({
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A,
    }),
  });
  const observed = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fixture.dir,
    packageInfoPath: fixture.packageInfoPath,
    packageManifestPath: fixture.packageManifestPath,
  });
  const manifestSigning = observed.packageManifest.signing;
  assert.equal(manifestSigning.inconsistent, true);
  assert.ok(manifestSigning.inconsistentFields.includes('teamIdentifier'));
  assert.equal(Object.hasOwn(manifestSigning, 'teamIdentifier'), false);
  assert.equal(manifestSigning.signerId, SIGNER_A);

  const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
    && entry.field === 'teamIdentifier' && entry.source === 'packageManifest'));
  assert.equal(mapped.input.installed.signing.inconsistent, true, 'consistent packageInfo does not mask the manifest conflict');
  assert.equal(Object.hasOwn(mapped.input.installed.signing, 'teamIdentifier'), false, 'no fallback to packageInfo TEAM_A');
  assert.equal(mapped.input.installed.signing.signerId, SIGNER_A, 'unaffected signer survives');
  assert.equal(mapped.input.installed.packageManifest.signing.inconsistent, true, 'manifest claim stays inconsistent in the candidate');
  assert.equal(Object.hasOwn(mapped.input.installed.packageManifest.signing, 'teamIdentifier'), false);

  const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
  assert.equal(evaluation.status, 'Mismatched');
  assert.equal(evaluation.verified, false);
  assert.equal(evaluation.report.status, 'Mismatched');
  assert.ok(allCodes(evaluation.report).includes('signing_claim_inconsistent'));
  assert.ok(allCodes(evaluation.report).includes('manifest_signing_mismatch'));

  // A malformed non-string manifest team is treated the same way.
  const malformedFixture = makeRuntimeFixture(t, {
    packageManifest: packageManifestRaw({
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: 99, signerId: SIGNER_A,
    }),
  });
  const malformedObserved = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: malformedFixture.dir, packageManifestPath: malformedFixture.packageManifestPath,
  });
  assert.equal(malformedObserved.packageManifest.signing.inconsistent, true);
  assert.equal(Object.hasOwn(malformedObserved.packageManifest.signing, 'teamIdentifier'), false);
  const malformedEvaluation = evaluateReleaseProvenanceFromObservations(malformedObserved, { now: NOW });
  assert.equal(malformedEvaluation.status, 'Mismatched');
  assert.equal(malformedEvaluation.verified, false);
});

test('W519-F3: packageManifest conflict is not masked by a consistent packageInfo (reverse source)', (t) => {
  const fixture = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }),
    packageManifest: packageManifestRaw({
      mode: 'developer-id', developerId: true, notarized: true, teamIdentifier: TEAM_A, signerId: SIGNER_A,
    }),
  });
  const observed = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: fixture.dir,
    packageInfoPath: fixture.packageInfoPath, packageManifestPath: fixture.packageManifestPath,
  });
  assert.equal(observed.packageInfo.identityInconsistent, true);
  assert.equal(observed.packageManifest.signing.inconsistent, undefined, 'consistent manifest is untouched');

  const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
    && entry.field === 'teamIdentifier' && entry.source === 'packageInfo'));
  assert.equal(mapped.input.installed.signing.inconsistent, true);
  assert.equal(Object.hasOwn(mapped.input.installed.signing, 'teamIdentifier'), false, 'consistent manifest TEAM_A does not mask packageInfo conflict');

  const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
  assert.equal(evaluation.status, 'Mismatched');
  assert.equal(evaluation.verified, false);
  assert.equal(evaluation.report.status, 'Mismatched');
  assert.ok(allCodes(evaluation.report).includes('signing_claim_inconsistent'));
});

test('W519-F3: attestation alias conflicts/non-string values stay inconsistent and evaluate Mismatched, never Verified', (t) => {
  // Baseline: the untouched canonical observation fixture is Verified.
  const baseline = evaluateReleaseProvenanceFromObservations(canonicalObservations(), { now: NOW });
  assert.equal(baseline.status, 'Verified');
  assert.equal(baseline.verified, true);

  const conflictFixture = makeRuntimeFixture(t);
  const conflictObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: conflictFixture.dir,
    packageInfoPath: conflictFixture.packageInfoPath,
    attestations: {
      available: {
        signing: 'developer-id',
        developerId: true,
        notarized: true,
        codesignVerified: true,
        teamIdentifier: TEAM_A,
        teamId: TEAM_B,
        signerId: SIGNER_A,
      },
    },
  });
  const conflictSigning = conflictObserved.attestations.available.signing;
  assert.equal(conflictSigning.inconsistent, true, 'attestation conflict is flagged, not collapsed to TEAM_A');
  assert.ok(conflictSigning.inconsistentFields.includes('teamIdentifier'));
  assert.equal(Object.hasOwn(conflictSigning, 'teamIdentifier'), false, 'no first alias survives');
  assert.equal(Object.hasOwn(conflictSigning, 'teamId'), false);
  assert.equal(conflictSigning.signerId, SIGNER_A);

  // Put the sanitized conflict-bearing attestation into the otherwise
  // Verified canonical fixture. Before the fix it became a clean TEAM_A
  // signing and evaluated Verified; it must now stay Mismatched.
  const canonical = canonicalObservations();
  canonical.attestations.available.signing = conflictSigning;
  const evaluated = evaluateReleaseProvenanceFromObservations(canonical, { now: NOW });
  assert.equal(evaluated.status, 'Mismatched');
  assert.equal(evaluated.verified, false);
  assert.equal(evaluated.report.status, 'Mismatched');
  assert.ok(evaluated.report.checks.find((check) => check.id === 'identity').findings.some(
    (finding) => finding.code === 'signing_claim_inconsistent'
      && finding.status === 'Mismatched' && finding.role === 'available',
  ));
  assert.ok(allCodes(evaluated.report).includes('signing_claim_inconsistent'));

  // Non-string attestation identity values are no longer dropped silently.
  const malformedObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: conflictFixture.dir,
    packageInfoPath: conflictFixture.packageInfoPath,
    attestations: {
      available: {
        signing: 'developer-id',
        developerId: true,
        notarized: true,
        codesignVerified: true,
        teamIdentifier: 123,
        signerId: SIGNER_A,
      },
    },
  });
  const malformedSigning = malformedObserved.attestations.available.signing;
  assert.equal(malformedSigning.inconsistent, true);
  assert.equal(Object.hasOwn(malformedSigning, 'teamIdentifier'), false);
  assert.equal(malformedSigning.signerId, SIGNER_A);
  const malformedCanonical = canonicalObservations();
  malformedCanonical.attestations.available.signing = malformedSigning;
  const malformedEvaluated = evaluateReleaseProvenanceFromObservations(malformedCanonical, { now: NOW });
  assert.equal(malformedEvaluated.status, 'Mismatched');
  assert.equal(malformedEvaluated.verified, false);
});

test('W519-F3: alternate/nested alias conflicts are detected; equal aliases still normalize to one canonical identity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w526-alias-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shall-control-center', version: '3.1.0' }));
  writeFileSync(join(dir, 'scripts', 'shall.mjs'), "export const VERSION = '3.1.0';\n");
  const manifestPath = join(dir, 'package-manifest.json');
  const writeManifest = (signing) => writeFileSync(manifestPath, JSON.stringify(packageManifestRaw(signing)));

  // Equal aliases are one identity and remain clean.
  writeManifest({
    mode: 'developer-id', developerId: true, notarized: true,
    teamIdentifier: TEAM_A, teamID: TEAM_A,
    signerId: SIGNER_A, signer: { id: SIGNER_A },
  });
  const equalObserved = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: dir, packageManifestPath: manifestPath,
  });
  assert.equal(equalObserved.packageManifest.signing.teamIdentifier, TEAM_A);
  assert.equal(equalObserved.packageManifest.signing.signerId, SIGNER_A);
  assert.equal(equalObserved.packageManifest.signing.inconsistent, undefined);

  // Nested signer team alias conflicts with the flat team alias.
  writeManifest({
    mode: 'developer-id', developerId: true, notarized: true,
    teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B },
  });
  const nestedConflict = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: dir, packageManifestPath: manifestPath,
  });
  assert.equal(nestedConflict.packageManifest.signing.inconsistent, true);
  assert.ok(nestedConflict.packageManifest.signing.inconsistentFields.includes('teamIdentifier'));
  assert.equal(Object.hasOwn(nestedConflict.packageManifest.signing, 'teamIdentifier'), false);
  assert.equal(nestedConflict.packageManifest.signing.signerId, SIGNER_A);

  // Nested signer id conflicts with the flat signer alias.
  writeManifest({
    mode: 'developer-id', developerId: true, notarized: true,
    teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { id: SIGNER_B },
  });
  const signerConflict = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: dir, packageManifestPath: manifestPath,
  });
  assert.equal(signerConflict.packageManifest.signing.inconsistent, true);
  assert.ok(signerConflict.packageManifest.signing.inconsistentFields.includes('signerId'));
  assert.equal(Object.hasOwn(signerConflict.packageManifest.signing, 'signerId'), false);
  assert.equal(signerConflict.packageManifest.signing.teamIdentifier, TEAM_A);
});

test('W519-F3: existing cross-source signing conflicts and contradicted attestations still evaluate Mismatched', () => {
  const crossSource = canonicalObservations();
  crossSource.packageManifest.signing.teamIdentifier = TEAM_B;
  const mapped = mapReleaseProvenanceInput(crossSource, { now: NOW });
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
    && entry.field === 'teamIdentifier' && entry.packageInfo === TEAM_A && entry.packageManifest === TEAM_B));
  assert.equal(Object.hasOwn(mapped.input.installed.signing, 'teamIdentifier'), false);
  assert.equal(mapped.input.installed.signing.inconsistent, true);
  const evaluation = evaluateReleaseProvenanceFromObservations(crossSource, { now: NOW });
  assert.equal(evaluation.status, 'Mismatched');
  assert.equal(evaluation.verified, false);

  const contradictedAttestation = canonicalObservations();
  contradictedAttestation.attestations.installed = {
    signing: { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A },
  };
  const mappedAttestation = mapReleaseProvenanceInput(contradictedAttestation, { now: NOW });
  assert.ok(mappedAttestation.contradictions.some(
    (entry) => entry.code === 'attestation_conflict' && entry.role === 'installed' && entry.field === 'signing',
  ));
  assert.equal(mappedAttestation.input.installed.signing, undefined);
  const attestationEvaluation = evaluateReleaseProvenanceFromObservations(contradictedAttestation, { now: NOW });
  assert.equal(attestationEvaluation.status, 'Mismatched');
  assert.equal(attestationEvaluation.verified, false);
});

test('limits stay honest: caller-attested identity only, no certificate-chain/codesign/notarization/Authenticode claim', () => {
  const evaluatorText = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.match(evaluatorText, /caller-attested/i);
  assert.match(evaluatorText, /no certificate chain/i);
  assert.match(evaluatorText, /codesign, notarytool or Gatekeeper verification is performed/i);
  assert.match(evaluatorText, /Windows Authenticode is not evaluated/i);

  const adapterText = RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' ');
  assert.match(adapterText, /no certificate chain/i);
  assert.match(adapterText, /does not run codesign, notarytool or Gatekeeper/i);

  const report = evaluateReleaseProvenance(provenanceInput());
  assert.equal(report.status, 'Verified');
  assert.deepEqual(report.limitations, [...RELEASE_PROVENANCE_LIMITS]);
  for (const key of [
    'certificateChainVerified', 'codesignVerified', 'notaryVerified',
    'notarytoolVerified', 'gatekeeperVerified', 'authenticodeVerified',
  ]) {
    assert.equal(Object.hasOwn(report, key), false, `report has no ${key} claim`);
  }
});
