// SW-540 / P0-10 / W378-G3 / W519-F1-F3 / R05 — INDEPENDENT validation of the
// SW-526 release-provenance identity-conflict fixes (cd4fb886, base 5ff0e8ee).
//
// This file is validation-only: NO product source is edited. It builds its own
// fixtures from the documented W519 findings and the current evaluator /
// adapter contract (the w526 tests/docs were read for scope, not reused as
// fixtures) and checks:
//   W519-F1  conflicting / malformed packageManifest.signing is Mismatched with
//            manifest_signing_mismatch on all five candidate roles, never
//            Verified, and never overwrites the candidate identity;
//   W519-F2  malformed / conflicting signing identity on installed, running,
//            tested, available and testReceipt.candidate is Mismatched with
//            signing_claim_inconsistent, not Unknown-only or Verified; reports
//            omit the conflicted field rather than guessing an alias;
//   W519-F3  the adapter detects intra-source alias, non-string, empty,
//            over-long and nested conflicts for packageInfo / packageManifest /
//            attestations, keeps the conflict flags and never first-alias
//            collapses; contradictions map to Mismatched;
//   the positive controls stay: consistent single team Verified, matching
//            allowlist Verified, wrong allowlist Mismatched, missing identity
//            Unknown under an allowlist and Verified without one;
//   pre-fix sensitivity through `git show` temp modules: the unfixed
//            cd4fb886^ evaluator returns Verified for F1 manifest conflicts
//            and Unknown for F2 non-installed conflicts; the unfixed adapter
//            collapses a conflicting packageInfo to its first alias; the fixed
//            code returns Mismatched for the same inputs.
//
// All identities are synthetic caller-attested strings. Nothing here runs
// codesign, notarytool, Gatekeeper or claims a certificate chain. No browser,
// network, credentials or ambient clock are used.
//
// Run: node --test --test-reporter=spec \
//   apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

// cd4fb886 is the SW-526 fix commit; c0e051b6 is its (unfixed) parent.
const FIX_COMMIT = 'cd4fb886291b14d7c775a53e63ad178d39897d05';
const PRE_FIX_COMMIT = 'c0e051b6d1d0b43a2542ffd8d7c4b3e7e37df3ec';

const NOW = Date.parse('2026-12-23T14:00:00.000Z');
const OBSERVED_AT = new Date(NOW - 60_000).toISOString();
const BUILT_AT = new Date(NOW - 2 * 3_600_000).toISOString();
const TESTED_AT = new Date(NOW - 3_600_000).toISOString();
const COMMIT = 'd'.repeat(40);
const ARTIFACT = '5'.repeat(64);
const MANIFEST = '7'.repeat(64);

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
const TEAM_A = 'W540-TEAM-ALPHA';
const TEAM_B = 'W540-TEAM-BETA';
const SIGNER_A = 'W540-SIGNER-ALPHA';
const SIGNER_B = 'W540-SIGNER-BETA';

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
      id: 'w540-synthetic-receipt-301',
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

const ROLE_TARGETS = [
  ['installed', (input) => input.installed],
  ['running', (input) => input.running],
  ['available', (input) => input.available],
  ['tested', (input) => input.tested],
  ['testReceipt.candidate', (input) => input.testReceipt.candidate],
];

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const codes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
const allCodes = (report) => report.checks.flatMap((check) => check.findings.map((finding) => finding.code));

function roleSummary(report, role) {
  return role === 'testReceipt.candidate' ? report.testReceipt.candidate : report.roles[role];
}

// ---------------------------------------------------------------------------
// Synthetic packaged observations (complete, canonical) accepted by the
// adapter's pure map/evaluate path. This fixture is built independently from
// the required candidate/observation fields and gives the positive Verified
// control. collect() normalisation is exercised separately with real temp
// files.
// ---------------------------------------------------------------------------

function canonicalObservations(team = TEAM_A, signer = SIGNER_A) {
  const make = () => candidate({ signing: { ...SIGNED, teamIdentifier: team, signerId: signer } });
  return {
    schema: 'shall.releaseProvenanceAdapter.observations.v1',
    version: 1,
    capturedAt: new Date(NOW).toISOString(),
    runtimeKind: 'packaged',
    runtime: {
      root: '/synthetic/w540-runtime',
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
      generator: 'w540-synthetic',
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
      dmg: { file: 'w540-synthetic.dmg', size: 1, sha256: ARTIFACT },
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
        id: 'w540-canonical-receipt-301',
        testedAt: TESTED_AT,
        outcome: 'passed',
        candidate: make(),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Temp runtime files used by the REAL adapter collector.
// ---------------------------------------------------------------------------

function makeRuntimeFixture(t, { packageInfo = null, packageManifest = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'w540-identity-conflict-validation-'));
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
    generator: 'w540-synthetic',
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
    dmg: { file: 'w540-synthetic.dmg', size: 1, sha256: ARTIFACT },
    app: { fileCount: 0, totalBytes: 0 },
    ...extra,
  };
}

function attestationSlot(observed, role) {
  return role === 'testReceipt.candidate'
    ? observed.attestations.testReceipt.candidate
    : observed.attestations[role];
}

function mappedRoleCandidate(mapped, role) {
  return role === 'testReceipt.candidate'
    ? mapped.input.testReceipt.candidate
    : mapped.input[role];
}

// ---------------------------------------------------------------------------
// Positive / allowlist / missing-identity regression controls.
// ---------------------------------------------------------------------------

test('positive controls: a consistent single team is Verified; manifest equal-alias identity is clean; missing identity, allowlist match/wrong and cross-team behavior are preserved', () => {
  const base = evaluateReleaseProvenance(provenanceInput());
  assert.equal(base.status, 'Verified');
  assert.equal(base.verified, true);
  assert.equal(base.exactCandidateMatch, true);
  assert.equal(base.testReceiptVerified, true);
  assert.equal(base.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(base.candidate.signing.signerId, SIGNER_A);

  // A fully consistent manifest carrying equal alias spellings is not a
  // conflict and stays Verified.
  const equalAliases = provenanceInput();
  equalAliases.installed.packageManifest = {
    sha256: MANIFEST,
    signing: {
      ...SIGNED,
      teamIdentifier: TEAM_A,
      teamId: TEAM_A,
      signerId: SIGNER_A,
      signer: { teamId: TEAM_A, id: SIGNER_A },
    },
  };
  const equalAliasesReport = evaluateReleaseProvenance(equalAliases);
  assert.equal(equalAliasesReport.status, 'Verified');
  assert.equal(equalAliasesReport.verified, true);
  assert.equal(codes(equalAliasesReport, 'identity').includes('manifest_signing_mismatch'), false);
  assert.equal(Object.hasOwn(equalAliasesReport.candidate.signing, 'teamId'), false);

  // Missing identity is optional without an allowlist: Verified, and no
  // identity value is fabricated in the report.
  const missing = provenanceInput();
  overrideAll(missing, (record) => { record.signing = { ...SIGNED }; });
  const missingReport = evaluateReleaseProvenance(missing);
  assert.equal(missingReport.status, 'Verified');
  assert.equal(missingReport.verified, true);
  assert.equal(Object.hasOwn(missingReport.candidate.signing, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(missingReport.candidate.signing, 'signerId'), false);

  // Matching allowlists keep a consistent single team Verified.
  const trusted = provenanceInput();
  trusted.policy = { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] };
  const trustedReport = evaluateReleaseProvenance(trusted);
  assert.equal(trustedReport.status, 'Verified');
  assert.equal(trustedReport.verified, true);

  // Wrong allowlist value is Mismatched, never Verified.
  const wrongTeam = provenanceInput();
  wrongTeam.policy = { trustedTeamIdentifiers: [TEAM_B] };
  const wrongTeamReport = evaluateReleaseProvenance(wrongTeam);
  assert.equal(wrongTeamReport.status, 'Mismatched');
  assert.equal(wrongTeamReport.verified, false);
  assert.ok(codes(wrongTeamReport, 'signing').includes('signing_team_untrusted'));

  // Missing identity under an allowlist is Unknown (identity unknown), not
  // Verified and not Mismatched.
  const missingTeam = provenanceInput();
  overrideAll(missingTeam, (record) => { record.signing = { ...SIGNED }; });
  missingTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const missingTeamReport = evaluateReleaseProvenance(missingTeam);
  assert.equal(missingTeamReport.status, 'Unknown');
  assert.equal(missingTeamReport.verified, false);
  assert.ok(codes(missingTeamReport, 'signing').includes('signing_team_identity_unknown'));

  // Cross-team identity difference on a role still behaves unchanged.
  const crossTeam = provenanceInput();
  crossTeam.running.signing = teamSigned(TEAM_B, SIGNER_A);
  const crossTeamReport = evaluateReleaseProvenance(crossTeam);
  assert.equal(crossTeamReport.status, 'Mismatched');
  assert.ok(checkFor(crossTeamReport, 'identity').findings.some(
    (finding) => finding.code === 'installed_running_mismatch' && finding.fields.includes('signing'),
  ));

  // The canonical adapter observation fixture is Verified end-to-end.
  const adapter = evaluateReleaseProvenanceFromObservations(canonicalObservations(), { now: NOW });
  assert.equal(adapter.status, 'Verified');
  assert.equal(adapter.verified, true);
  assert.equal(adapter.report.status, 'Verified');
  assert.deepEqual(adapter.contradictions, []);
});

// ---------------------------------------------------------------------------
// W519-F1: manifest signing inconsistency.
// ---------------------------------------------------------------------------

test('W519-F1 independent: conflicting or malformed packageManifest.signing is Mismatched with manifest_signing_mismatch on all five roles, never Verified', (t) => {
  const shapes = [
    ['teamIdentifier/teamId conflict', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }],
    ['signerId/signerID conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 540, signerId: SIGNER_A }],
    ['whitespace teamIdentifier', { ...SIGNED, teamIdentifier: '   ', signerId: SIGNER_A }],
    ['over-long signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: 'S'.repeat(129) }],
    ['nested signer team conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B, id: SIGNER_A } }],
    ['nested signer id conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_A, id: SIGNER_B } }],
    ['explicit inconsistent marker', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, inconsistent: true }],
  ];

  let covered = 0;
  for (const [role, target] of ROLE_TARGETS) {
    for (const [label, manifestSigning] of shapes) {
      const input = provenanceInput();
      target(input).packageManifest = { sha256: MANIFEST, signing: manifestSigning };
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${label}: top-level status`);
      assert.equal(report.verified, false, `${role} ${label}: verified`);
      const identity = checkFor(report, 'identity');
      assert.equal(identity.status, 'Mismatched', `${role} ${label}: identity check status`);
      assert.ok(
        identity.findings.some((finding) => finding.code === 'manifest_signing_mismatch'
          && finding.status === 'Mismatched'
          && finding.role === role
          && finding.fields.includes('signing')),
        `${role} ${label}: manifest_signing_mismatch is Mismatched, role- and signing-attributed`,
      );
      assert.equal(identity.reasonCode, 'manifest_signing_mismatch', `${role} ${label}: identity reason code`);
      // The candidate's own consistent identity is never overwritten or
      // guessed from the conflicted manifest values.
      const summary = roleSummary(report, role);
      assert.equal(summary.signing.teamIdentifier, TEAM_A, `${role} ${label}: candidate team stays its own`);
      assert.equal(summary.signing.signerId, SIGNER_A, `${role} ${label}: candidate signer stays its own`);
      covered += 1;
    }
  }

  // Additional realistic manifest shapes: a string signing state carrying
  // conflicting flat aliases, and a top-level manifest signer object that
  // contradicts the signing block.
  const extraManifests = [
    ['string signing + flat team conflict', {
      sha256: MANIFEST,
      signing: 'developer-id',
      developerId: true,
      notarized: true,
      teamIdentifier: TEAM_A,
      teamId: TEAM_B,
      signerId: SIGNER_A,
    }],
    ['top-level signer team conflict', {
      sha256: MANIFEST,
      signing: { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A },
      signer: { teamId: TEAM_B },
    }],
    ['top-level signer id conflict', {
      sha256: MANIFEST,
      signing: { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A },
      signer: { id: SIGNER_B },
    }],
  ];
  for (const [role, target] of ROLE_TARGETS) {
    for (const [label, packageManifest] of extraManifests) {
      const input = provenanceInput();
      target(input).packageManifest = packageManifest;
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${label}: top-level status`);
      assert.equal(report.verified, false, `${role} ${label}: verified`);
      assert.ok(
        checkFor(report, 'identity').findings.some((finding) => finding.code === 'manifest_signing_mismatch'
          && finding.status === 'Mismatched' && finding.role === role),
        `${role} ${label}: manifest_signing_mismatch is Mismatched and role-attributed`,
      );
      covered += 1;
    }
  }

  t.diagnostic(`W519-F1: ${covered}/${covered} malformed/conflicting manifest signings are Mismatched on all five roles; consistent equal-alias manifest stays Verified`);
});

// ---------------------------------------------------------------------------
// W519-F2: malformed / conflicting signing identity on every candidate role.
// ---------------------------------------------------------------------------

test('W519-F2 independent: malformed or conflicting signing identity on installed/running/tested/available/testReceipt.candidate is Mismatched with signing_claim_inconsistent, not Unknown-only or Verified', (t) => {
  const shapes = [
    ['teamIdentifier/teamId conflict', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['teamIdentifier/teamID conflict', { ...SIGNED, teamIdentifier: TEAM_A, teamID: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['signerId/signerID conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['signerIdentifier conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerIdentifier: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 540, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['array signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: ['W540'] }, 'signerId', 'teamIdentifier', TEAM_A],
    ['empty teamIdentifier', { ...SIGNED, teamIdentifier: '', signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['whitespace signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: '   ' }, 'signerId', 'teamIdentifier', TEAM_A],
    ['over-long teamIdentifier', { ...SIGNED, teamIdentifier: 'T'.repeat(129), signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer team conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B } }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer id conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { id: SIGNER_B } }, 'signerId', 'teamIdentifier', TEAM_A],
    ['explicit inconsistency marker', { ...SIGNED, inconsistent: true, inconsistentFields: ['teamIdentifier'] }, null, 'teamIdentifier', null],
  ];

  let covered = 0;
  for (const [role, target] of ROLE_TARGETS) {
    for (const [label, signing, absentField, survivorField, survivorValue] of shapes) {
      const input = provenanceInput();
      target(input).signing = signing;
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${label}: top-level status`);
      assert.equal(report.verified, false, `${role} ${label}: verified`);
      assert.equal(report.exactCandidateMatch, false, `${role} ${label}: exactCandidateMatch`);
      const identity = checkFor(report, 'identity');
      assert.equal(identity.status, 'Mismatched', `${role} ${label}: identity check status`);
      assert.equal(identity.reasonCode, 'signing_claim_inconsistent', `${role} ${label}: identity reason code`);
      assert.ok(
        identity.findings.some((finding) => finding.code === 'signing_claim_inconsistent'
          && finding.status === 'Mismatched'
          && finding.role === role
          && finding.fields.includes('signing')),
        `${role} ${label}: role-attributed Mismatched signing_claim_inconsistent identity finding`,
      );
      assert.ok(
        identity.findings.some((finding) => finding.code === 'candidate_incomplete' && finding.status === 'Unknown'),
        `${role} ${label}: candidate_incomplete still present as Unknown but not dominant`,
      );
      assert.ok(allCodes(report).includes('signing_claim_inconsistent'), `${role} ${label}: report carries the code`);

      const summary = roleSummary(report, role);
      assert.equal(summary.identityComplete, false, `${role} ${label}: identity never complete`);
      if (absentField !== null) {
        assert.equal(Object.hasOwn(summary.signing, absentField), false, `${role} ${label}: conflicted ${absentField} omitted`);
        assert.equal(summary.signing[survivorField], survivorValue, `${role} ${label}: unaffected ${survivorField} survives`);
      }
      assert.notEqual(summary.signing.teamIdentifier, TEAM_B, `${role} ${label}: no conflicting team guessed`);
      assert.notEqual(summary.signing.signerId, SIGNER_B, `${role} ${label}: no conflicting signer guessed`);
      covered += 1;
    }
  }

  // A malformed claim under an allowlist stays Mismatched, not softened into
  // signing_team_identity_unknown (Unknown).
  const trustedMalformed = provenanceInput();
  trustedMalformed.installed.signing = { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A };
  trustedMalformed.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const trustedMalformedReport = evaluateReleaseProvenance(trustedMalformed);
  assert.equal(trustedMalformedReport.status, 'Mismatched');
  assert.ok(codes(trustedMalformedReport, 'signing').includes('signing_claim_inconsistent'));
  assert.equal(codes(trustedMalformedReport, 'signing').includes('signing_team_identity_unknown'), false);

  t.diagnostic(`W519-F2: ${covered}/${covered} malformed/conflicting signing identities across all five roles are Mismatched (never Unknown-only, never Verified)`);
});

// ---------------------------------------------------------------------------
// W519-F3: adapter intra-source conflicts (packageInfo).
// ---------------------------------------------------------------------------

test('W519-F3 independent: packageInfo intra-source alias/non-string/empty/over-long/nested conflicts are flagged, never first-alias collapsed, and evaluate Mismatched', (t) => {
  const cases = [
    ['teamIdentifier/teamId conflict', { teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['teamIdentifier/teamID conflict', { teamIdentifier: TEAM_A, teamID: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['signerId/signerID conflict', { teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['signerId/signerIdentifier conflict', { teamIdentifier: TEAM_A, signerId: SIGNER_A, signerIdentifier: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['non-string teamIdentifier', { teamIdentifier: 540, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['empty signerId', { teamIdentifier: TEAM_A, signerId: '   ' }, 'signerId', 'teamIdentifier', TEAM_A],
    ['over-long teamIdentifier', { teamIdentifier: 'T'.repeat(129), signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer.teamId conflict', {
      signing: { kind: 'developer-id', signer: { teamId: TEAM_B } },
      teamIdentifier: TEAM_A, signerId: SIGNER_A,
    }, 'teamIdentifier', 'signerId', SIGNER_A],
  ];

  let covered = 0;
  for (const [label, extra, field, survivorField, survivorValue] of cases) {
    const fixture = makeRuntimeFixture(t, { packageInfo: packageInfoRaw(extra) });
    const observed = collectReleaseProvenanceObservations({
      now: NOW, runtimeRoot: fixture.dir, packageInfoPath: fixture.packageInfoPath,
    });
    assert.equal(observed.packageInfo.identityInconsistent, true, `${label}: packageInfo conflict flag`);
    assert.ok(observed.packageInfo.identityInconsistentFields.includes(field), `${label}: conflicting field recorded`);
    assert.equal(Object.hasOwn(observed.packageInfo, field), false, `${label}: conflicted field not first-alias chosen`);
    assert.equal(observed.packageInfo[survivorField], survivorValue, `${label}: unaffected ${survivorField} survives`);
    assert.equal(Object.hasOwn(observed.packageInfo, 'teamId'), false, `${label}: raw alias not copied`);
    assert.equal(Object.hasOwn(observed.packageInfo, 'teamID'), false, `${label}: raw alias not copied`);
    assert.equal(Object.hasOwn(observed.packageInfo, 'signerID'), false, `${label}: raw alias not copied`);

    const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
    assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
      && entry.field === field && entry.source === 'packageInfo'), `${label}: contradiction records the source`);
    assert.equal(mapped.input.installed.signing.inconsistent, true, `${label}: combined signing inconsistent`);
    assert.equal(Object.hasOwn(mapped.input.installed.signing, field), false, `${label}: combined signing does not pick a side`);
    assert.equal(mapped.input.installed.signing[survivorField], survivorValue, `${label}: unaffected field survives mapping`);

    const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
    assert.equal(evaluation.status, 'Mismatched', `${label}: adapter verdict Mismatched`);
    assert.equal(evaluation.verified, false, `${label}: never Verified`);
    assert.equal(evaluation.report.status, 'Mismatched', `${label}: core report Mismatched`);
    assert.ok(allCodes(evaluation.report).includes('signing_claim_inconsistent'), `${label}: core sees the conflict`);
    covered += 1;
  }
  t.diagnostic(`W519-F3 packageInfo: ${covered}/${covered} intra-source conflicts flagged and Mismatched with no first-alias collapse`);
});

// ---------------------------------------------------------------------------
// W519-F3: adapter intra-source conflicts (packageManifest, both directions).
// ---------------------------------------------------------------------------

test('W519-F3 independent: packageManifest intra-source conflicts (alias/non-string/nested) are not masked by a clean packageInfo; both sources fail closed', (t) => {
  const cases = [
    ['teamIdentifier/teamId conflict', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A,
    }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['signerId/signerID conflict', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B,
    }, 'signerId', 'teamIdentifier', TEAM_A],
    ['non-string teamIdentifier', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: 540, signerId: SIGNER_A,
    }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['whitespace signerId', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: '  ',
    }, 'signerId', 'teamIdentifier', TEAM_A],
    ['over-long signerId', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: 'S'.repeat(129),
    }, 'signerId', 'teamIdentifier', TEAM_A],
    ['nested signer.teamID conflict', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B },
    }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer.id conflict', {
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { id: SIGNER_B },
    }, 'signerId', 'teamIdentifier', TEAM_A],
  ];

  let covered = 0;
  for (const [label, signing, field, survivorField, survivorValue] of cases) {
    const fixture = makeRuntimeFixture(t, {
      packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, signerId: SIGNER_A }),
      packageManifest: packageManifestRaw(signing),
    });
    const observed = collectReleaseProvenanceObservations({
      now: NOW,
      runtimeRoot: fixture.dir,
      packageInfoPath: fixture.packageInfoPath,
      packageManifestPath: fixture.packageManifestPath,
    });
    const manifestSigning = observed.packageManifest.signing;
    assert.equal(observed.packageInfo.identityInconsistent, undefined, `${label}: clean packageInfo untouched`);
    assert.equal(manifestSigning.inconsistent, true, `${label}: manifest conflict flag`);
    assert.ok(manifestSigning.inconsistentFields.includes(field), `${label}: conflicting field recorded`);
    assert.equal(Object.hasOwn(manifestSigning, field), false, `${label}: conflicted field not first-alias chosen`);
    assert.equal(manifestSigning[survivorField], survivorValue, `${label}: unaffected manifest field survives`);

    const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
    assert.ok(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
      && entry.field === field && entry.source === 'packageManifest'), `${label}: contradiction records the source`);
    assert.equal(mapped.input.installed.signing.inconsistent, true, `${label}: clean packageInfo does not mask manifest conflict`);
    assert.equal(Object.hasOwn(mapped.input.installed.signing, field), false, `${label}: no fallback to packageInfo identity`);
    assert.equal(mapped.input.installed.signing[survivorField], survivorValue, `${label}: unaffected field survives mapping`);
    assert.equal(mapped.input.installed.packageManifest.signing.inconsistent, true, `${label}: manifest claim stays inconsistent`);

    const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
    assert.equal(evaluation.status, 'Mismatched', `${label}: adapter verdict Mismatched`);
    assert.equal(evaluation.verified, false, `${label}: never Verified`);
    assert.equal(evaluation.report.status, 'Mismatched', `${label}: core report Mismatched`);
    assert.ok(allCodes(evaluation.report).includes('signing_claim_inconsistent'), `${label}: core sees the conflict`);
    assert.ok(allCodes(evaluation.report).includes('manifest_signing_mismatch'), `${label}: manifest mismatch also reported`);
    covered += 1;
  }

  // Reverse direction: a conflicting packageInfo is not masked by a clean
  // packageManifest.
  const reverseFixture = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }),
    packageManifest: packageManifestRaw({
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A,
    }),
  });
  const reverseObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: reverseFixture.dir,
    packageInfoPath: reverseFixture.packageInfoPath,
    packageManifestPath: reverseFixture.packageManifestPath,
  });
  assert.equal(reverseObserved.packageInfo.identityInconsistent, true);
  assert.equal(reverseObserved.packageManifest.signing.inconsistent, undefined);
  const reverseMapped = mapReleaseProvenanceInput(reverseObserved, { now: NOW });
  assert.ok(reverseMapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
    && entry.field === 'teamIdentifier' && entry.source === 'packageInfo'));
  assert.equal(reverseMapped.input.installed.signing.inconsistent, true);
  assert.equal(Object.hasOwn(reverseMapped.input.installed.signing, 'teamIdentifier'), false,
    'clean manifest TEAM_A does not mask the packageInfo conflict');
  const reverseEvaluation = evaluateReleaseProvenanceFromObservations(reverseObserved, { now: NOW });
  assert.equal(reverseEvaluation.status, 'Mismatched');
  assert.equal(reverseEvaluation.verified, false);
  assert.ok(allCodes(reverseEvaluation.report).includes('signing_claim_inconsistent'));

  // Equal aliases remain one canonical identity (no false conflict).
  const equalFixture = makeRuntimeFixture(t, {
    packageManifest: packageManifestRaw({
      mode: 'developer-id', developerId: true, notarized: true,
      teamIdentifier: TEAM_A, teamId: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_A, id: SIGNER_A },
    }),
  });
  const equalObserved = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: equalFixture.dir, packageManifestPath: equalFixture.packageManifestPath,
  });
  assert.equal(equalObserved.packageManifest.signing.inconsistent, undefined);
  assert.equal(equalObserved.packageManifest.signing.teamIdentifier, TEAM_A);
  assert.equal(equalObserved.packageManifest.signing.signerId, SIGNER_A);
  const equalMapped = mapReleaseProvenanceInput(equalObserved, { now: NOW });
  assert.equal(equalMapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'), false);

  t.diagnostic(`W519-F3 packageManifest: ${covered}/${covered} manifest conflicts flagged and Mismatched, clean source cannot mask them; equal aliases stay clean`);
});

// ---------------------------------------------------------------------------
// W519-F3: adapter intra-source conflicts (attestations on every role).
// ---------------------------------------------------------------------------

test('W519-F3 independent: attestation alias/non-string/nested conflicts are flagged on every role, not first-alias collapsed, and evaluate Mismatched', (t) => {
  const shapes = [
    ['teamIdentifier/teamId conflict', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['signerId/signerID conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }, 'signerId', 'teamIdentifier', TEAM_A],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 540, signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['empty signerId', { ...SIGNED, teamIdentifier: TEAM_A, signerId: '   ' }, 'signerId', 'teamIdentifier', TEAM_A],
    ['over-long teamIdentifier', { ...SIGNED, teamIdentifier: 'T'.repeat(129), signerId: SIGNER_A }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer.teamId conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B } }, 'teamIdentifier', 'signerId', SIGNER_A],
    ['nested signer.id conflict', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { id: SIGNER_B } }, 'signerId', 'teamIdentifier', TEAM_A],
  ];

  let covered = 0;
  for (const [role, _target] of ROLE_TARGETS) {
    for (const [label, conflictSigning, field, survivorField, survivorValue] of shapes) {
      const fixture = makeRuntimeFixture(t);
      const attestations = role === 'testReceipt.candidate'
        ? {
          testReceipt: {
            id: 'w540-conflict-receipt',
            testedAt: TESTED_AT,
            outcome: 'passed',
            candidate: candidate({ signing: conflictSigning }),
          },
        }
        : { [role]: candidate({ signing: conflictSigning }) };
      const observed = collectReleaseProvenanceObservations({ now: NOW, runtimeRoot: fixture.dir, attestations });
      const slot = attestationSlot(observed, role);
      assert.equal(slot.signing.inconsistent, true, `${role} ${label}: attestation conflict flag`);
      assert.ok(slot.signing.inconsistentFields.includes(field), `${role} ${label}: conflicting field recorded`);
      assert.equal(Object.hasOwn(slot.signing, field), false, `${role} ${label}: conflicted field not first-alias chosen`);
      assert.equal(slot.signing[survivorField], survivorValue, `${role} ${label}: unaffected ${survivorField} survives`);
      assert.equal(Object.hasOwn(slot.signing, 'teamId'), false, `${role} ${label}: raw alias not copied`);

      const mapped = mapReleaseProvenanceInput(observed, { now: NOW });
      const mappedCandidate = mappedRoleCandidate(mapped, role);
      assert.equal(mappedCandidate.signing.inconsistent, true, `${role} ${label}: mapped signing inconsistent`);
      assert.equal(Object.hasOwn(mappedCandidate.signing, field), false, `${role} ${label}: mapped signing does not pick a side`);
      assert.equal(mappedCandidate.signing[survivorField], survivorValue, `${role} ${label}: unaffected field survives mapping`);

      const evaluation = evaluateReleaseProvenanceFromObservations(observed, { now: NOW });
      assert.equal(evaluation.status, 'Mismatched', `${role} ${label}: adapter verdict Mismatched`);
      assert.equal(evaluation.verified, false, `${role} ${label}: never Verified`);
      assert.equal(evaluation.report.status, 'Mismatched', `${role} ${label}: core report Mismatched`);
      assert.ok(
        checkFor(evaluation.report, 'identity').findings.some((finding) => finding.code === 'signing_claim_inconsistent'
          && finding.status === 'Mismatched'
          && finding.role === role
          && finding.fields.includes('signing')),
        `${role} ${label}: role-attributed signing_claim_inconsistent finding`,
      );
      covered += 1;
    }
  }

  // A clean canonical observation fixture stays Verified; an intra-source
  // conflict in the available attestation, once collected, makes it Mismatched
  // and is not sanitised into a clean first-alias signing.
  const baseline = evaluateReleaseProvenanceFromObservations(canonicalObservations(), { now: NOW });
  assert.equal(baseline.status, 'Verified');
  assert.equal(baseline.verified, true);

  const collectFixture = makeRuntimeFixture(t);
  const collected = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: collectFixture.dir,
    attestations: {
      available: candidate({
        signing: { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A },
      }),
    },
  });
  const conflictedSigning = collected.attestations.available.signing;
  assert.equal(conflictedSigning.inconsistent, true);
  assert.equal(Object.hasOwn(conflictedSigning, 'teamIdentifier'), false);

  const overlaid = canonicalObservations();
  overlaid.attestations.available.signing = conflictedSigning;
  const overlaidEvaluation = evaluateReleaseProvenanceFromObservations(overlaid, { now: NOW });
  assert.equal(overlaidEvaluation.status, 'Mismatched');
  assert.equal(overlaidEvaluation.verified, false);
  assert.equal(overlaidEvaluation.report.status, 'Mismatched');
  assert.ok(checkFor(overlaidEvaluation.report, 'identity').findings.some(
    (finding) => finding.code === 'signing_claim_inconsistent'
      && finding.status === 'Mismatched' && finding.role === 'available',
  ));

  t.diagnostic(`W519-F3 attestations: ${covered}/${covered} conflict shapes across all five roles flagged and Mismatched; canonical clean fixture still Verified, conflict overlay Mismatched`);
});

// ---------------------------------------------------------------------------
// Limits stay honest.
// ---------------------------------------------------------------------------

test('limits stay honest: caller-attested identity only, no certificate-chain/codesign/notarization/Authenticode claim', () => {
  const report = evaluateReleaseProvenance(provenanceInput());
  assert.deepEqual(report.limitations, [...RELEASE_PROVENANCE_LIMITS]);

  const adapter = evaluateReleaseProvenanceFromObservations(canonicalObservations(), { now: NOW });
  assert.deepEqual(adapter.limitations, [...RELEASE_PROVENANCE_ADAPTER_LIMITATIONS]);

  for (const key of [
    'certificateChainVerified', 'codesignVerified', 'notaryVerified', 'notarytoolVerified',
    'gatekeeperVerified', 'authenticodeVerified',
  ]) {
    assert.equal(Object.hasOwn(report, key), false, `report does not claim ${key}`);
  }

  const evaluatorSource = readFileSync(
    resolve(REPO_ROOT, 'packages/shall-product/src/releaseProvenance.js'), 'utf8',
  );
  assert.equal(/^\s*import\s/m.test(evaluatorSource), false, 'pure evaluator has no imports');
  assert.equal(/readFileSync|child_process|execFileSync|spawnSync|fetch\s*\(/.test(evaluatorSource), false);
  const adapterSource = readFileSync(
    resolve(REPO_ROOT, 'apps/local-runtime/src/releaseProvenanceAdapter.js'), 'utf8',
  );
  assert.equal(/\bfetch\s*\(/.test(adapterSource), false);
  assert.equal(/child_process/.test(adapterSource), false);
});

// ---------------------------------------------------------------------------
// Pre-fix sensitivity against the unfixed SW-526 parent via git show.
// ---------------------------------------------------------------------------

function git(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
}

test('pre-fix sensitivity via git show temp: unfixed evaluator leaks W519-F1 as Verified and W519-F2 as Unknown; unfixed adapter first-alias collapses; fixed code is Mismatched', async (t) => {
  assert.equal(git(['cat-file', '-t', FIX_COMMIT]).trim(), 'commit');
  assert.equal(git(['rev-parse', `${FIX_COMMIT}^`]).trim(), PRE_FIX_COMMIT);
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', FIX_COMMIT, 'HEAD']));

  const oldEvaluatorSource = git([
    'show', `${PRE_FIX_COMMIT}:packages/shall-product/src/releaseProvenance.js`,
  ]);
  const currentEvaluatorSource = readFileSync(
    resolve(REPO_ROOT, 'packages/shall-product/src/releaseProvenance.js'), 'utf8',
  );
  assert.equal(oldEvaluatorSource.includes('declaredInconsistent'), false, 'pre-fix evaluator does not honour the inconsistency marker');
  assert.equal(currentEvaluatorSource.includes('declaredInconsistent'), true, 'fixed evaluator honours the inconsistency marker');

  const workDir = mkdtempSync(join(tmpdir(), 'w540-prefix-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const oldEvaluatorPath = join(workDir, 'releaseProvenance-pre-fix.mjs');
  writeFileSync(oldEvaluatorPath, oldEvaluatorSource);
  const oldEvaluator = await import(pathToFileURL(oldEvaluatorPath).href);

  // W519-F1 before the fix: all five roles stay Verified on a conflicting
  // manifest signing, because manifestSigning.inconsistent was ignored.
  let oldF1Verified = 0;
  for (const [role, target] of ROLE_TARGETS) {
    const oldInput = provenanceInput();
    target(oldInput).packageManifest = {
      sha256: MANIFEST,
      signing: { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A },
    };
    const oldReport = oldEvaluator.evaluateReleaseProvenance(oldInput);
    assert.equal(oldReport.status, 'Verified', `pre-fix F1 ${role}`);
    assert.equal(oldReport.verified, true, `pre-fix F1 ${role}`);
    assert.equal(codes(oldReport, 'identity').includes('manifest_signing_mismatch'), false, `pre-fix F1 ${role} has no manifest finding`);
    oldF1Verified += 1;

    const newInput = provenanceInput();
    target(newInput).packageManifest = {
      sha256: MANIFEST,
      signing: { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A },
    };
    const newReport = evaluateReleaseProvenance(newInput);
    assert.equal(newReport.status, 'Mismatched', `fixed F1 ${role}`);
    assert.equal(newReport.verified, false, `fixed F1 ${role}`);
    assert.ok(checkFor(newReport, 'identity').findings.some(
      (finding) => finding.code === 'manifest_signing_mismatch' && finding.role === role,
    ), `fixed F1 ${role} has manifest_signing_mismatch`);
  }

  // W519-F2 before the fix: non-installed conflicting/malformed signing was
  // Unknown (candidate_incomplete), never Mismatched.
  let oldF2Unknown = 0;
  const f2Roles = ROLE_TARGETS.filter(([role]) => role !== 'installed');
  const f2Shapes = [
    ['team conflict', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 540, signerId: SIGNER_A }],
  ];
  for (const [role, target] of f2Roles) {
    for (const [label, signing] of f2Shapes) {
      const oldInput = provenanceInput();
      target(oldInput).signing = signing;
      const oldReport = oldEvaluator.evaluateReleaseProvenance(oldInput);
      assert.equal(oldReport.status, 'Unknown', `pre-fix F2 ${role} ${label}`);
      assert.equal(oldReport.verified, false, `pre-fix F2 ${role} ${label}`);
      assert.equal(codes(oldReport, 'identity').includes('signing_claim_inconsistent'), false,
        `pre-fix F2 ${role} ${label} has no signing_claim_inconsistent`);
      oldF2Unknown += 1;

      const newInput = provenanceInput();
      target(newInput).signing = signing;
      const newReport = evaluateReleaseProvenance(newInput);
      assert.equal(newReport.status, 'Mismatched', `fixed F2 ${role} ${label}`);
      assert.equal(newReport.verified, false, `fixed F2 ${role} ${label}`);
      assert.ok(checkFor(newReport, 'identity').findings.some(
        (finding) => finding.code === 'signing_claim_inconsistent'
          && finding.status === 'Mismatched' && finding.role === role,
      ), `fixed F2 ${role} ${label}`);
    }
  }

  // Load the unfixed adapter from a temp copy of the pre-fix sources (git
  // show), with its relative imports resolved inside that temp tree.
  const oldTree = join(workDir, 'old-tree');
  const writeOld = (relative, content) => {
    const target = join(oldTree, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  writeOld('package.json', JSON.stringify({ type: 'module' }));
  writeOld('apps/local-runtime/src/releaseProvenanceAdapter.js',
    git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/releaseProvenanceAdapter.js`]));
  writeOld('apps/local-runtime/src/helpPackagedProvenance.js',
    git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/helpPackagedProvenance.js`]));
  writeOld('packages/shall-product/src/releaseProvenance.js', oldEvaluatorSource);
  writeOld('packages/shall-product/src/helpBundle.js',
    git(['show', `${PRE_FIX_COMMIT}:packages/shall-product/src/helpBundle.js`]));
  writeOld('packages/shall-product/src/helpCenter.js', readFileSync(
    resolve(REPO_ROOT, 'packages/shall-product/src/helpCenter.js'), 'utf8',
  ));
  const oldAdapter = await import(pathToFileURL(join(oldTree, 'apps/local-runtime/src/releaseProvenanceAdapter.js')).href);

  const oldAdapterSource = git([
    'show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/releaseProvenanceAdapter.js`,
  ]);
  assert.equal(oldAdapterSource.includes('identityInconsistent'), false, 'pre-fix adapter has no inconsistency flags');
  assert.equal(oldAdapterSource.includes('signing_claim_conflict'), true, 'pre-fix adapter only had cross-source conflicts');
  assert.match(oldAdapterSource, /signing\?\.teamIdentifier \?\? signing\?\.teamID/, 'pre-fix reader used a nullish first-alias chain');

  const runtimeFixture = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }),
  });
  const oldObserved = oldAdapter.collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: runtimeFixture.dir, packageInfoPath: runtimeFixture.packageInfoPath,
  });
  const newObserved = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: runtimeFixture.dir, packageInfoPath: runtimeFixture.packageInfoPath,
  });
  assert.equal(oldObserved.packageInfo.teamIdentifier, TEAM_A, 'pre-fix adapter collapses the conflict to the first alias');
  assert.equal(oldObserved.packageInfo.identityInconsistent, undefined, 'pre-fix adapter drops the conflict flag');
  assert.equal(oldObserved.packageInfo.identityInconsistentFields, undefined);
  assert.equal(newObserved.packageInfo.identityInconsistent, true, 'fixed adapter flags the packageInfo conflict');
  assert.equal(Object.hasOwn(newObserved.packageInfo, 'teamIdentifier'), false, 'fixed adapter does not pick an alias');
  assert.equal(newObserved.packageInfo.signerId, SIGNER_A, 'fixed adapter keeps the unaffected signer');

  // Feed the collected packageInfo into the otherwise complete canonical
  // observation fixture. Pre-fix the conflict is gone and the whole pipeline
  // is Verified; fixed, the same underlying packageInfo bytes are Mismatched.
  const oldCanonical = canonicalObservations();
  oldCanonical.packageInfo = oldObserved.packageInfo;
  // PRE_FIX_COMMIT conflates the diagnostics applied-row count (68) with
  // databaseMigrationVersion. Spell the attestations the way that old adapter
  // expected so this sensitivity control isolates the signing-conflict leak
  // from the later head/count model fix.
  oldCanonical.attestations.available.databaseMigrationVersion = '70';
  oldCanonical.attestations.tested.databaseMigrationVersion = '70';
  oldCanonical.attestations.testReceipt.candidate.databaseMigrationVersion = '70';
  const oldMapped = oldAdapter.mapReleaseProvenanceInput(oldCanonical, { now: NOW });
  assert.equal(oldMapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'), false,
    'pre-fix adapter records no signing_claim_conflict for the intra-source conflict');
  assert.equal(oldMapped.input.installed.signing.teamIdentifier, TEAM_A, 'pre-fix collapse reaches the evaluator input');
  const oldEvaluation = oldAdapter.evaluateReleaseProvenanceFromObservations(oldCanonical, { now: NOW });
  assert.equal(oldEvaluation.status, 'Verified', 'pre-fix adapter + evaluator leaks the conflict as Verified');
  assert.equal(oldEvaluation.verified, true, 'pre-fix adapter + evaluator verified:true');

  const newCanonical = canonicalObservations();
  newCanonical.packageInfo = newObserved.packageInfo;
  const newMapped = mapReleaseProvenanceInput(newCanonical, { now: NOW });
  assert.ok(newMapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'
    && entry.field === 'teamIdentifier' && entry.source === 'packageInfo'));
  assert.equal(newMapped.input.installed.signing.inconsistent, true);
  assert.equal(Object.hasOwn(newMapped.input.installed.signing, 'teamIdentifier'), false);
  const newEvaluation = evaluateReleaseProvenanceFromObservations(newCanonical, { now: NOW });
  assert.equal(newEvaluation.status, 'Mismatched', 'fixed adapter + evaluator Mismatched');
  assert.equal(newEvaluation.verified, false);
  assert.equal(newEvaluation.report.status, 'Mismatched');
  assert.ok(allCodes(newEvaluation.report).includes('signing_claim_inconsistent'));

  t.diagnostic(`pre-fix leaks: W519-F1 Verified ${oldF1Verified}/5, W519-F2 Unknown ${oldF2Unknown}/8, adapter first-alias collapse Verified 1/1; fixed evaluator/adapter Mismatched for the same inputs`);
});
