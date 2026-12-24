// SW-519 / P0-10 / W378-G3 / R05 — INDEPENDENT validation of the W378-G3
// release-provenance signer/team identity fix (w517 / b3ec010f, merged 60bbdf46).
//
// No product source is edited by this file. It adds:
//   - alias coverage for normalizeSigning through the REAL public evaluator
//     (teamIdentifier/teamID/teamId/signingTeamIdentifier, signerId variants,
//     nested signing.signer, top-level signer and flat package-info shapes);
//   - malformed/conflicting identity claims and cross-team/cross-signer role
//     and available-candidate comparisons;
//   - optional trustedTeamIdentifiers/trustedSignerIds match/missing/wrong,
//     invalid-policy shapes and createReleaseProvenanceEvaluator injection;
//   - the real read-only adapter's collect/map/evaluate pass-through, cross-
//     source contradiction handling and an end-to-end canonical Verified case;
//   - negative controls and a git-based pre-fix sensitivity check against the
//     unfixed 139107d5 source (the W378-G3 fix's parent);
//   - W519-F1/F2/F3 residual probes, UPDATED by SW-526 after those Low findings
//     were fixed: manifest signing conflicts, conflicting non-installed
//     identities and adapter intra-source conflicts now evaluate Mismatched
//     (never Verified, never Unknown-only).
//
// The synthetic identities are only caller-attested strings. Nothing here runs
// codesign/notarytool/Gatekeeper or claims a certificate chain is verified.
//
// Run: node --test --test-reporter=spec \
//   apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  RELEASE_PROVENANCE_LIMITS,
  RELEASE_PROVENANCE_POLICY_DEFAULTS,
  createReleaseProvenanceEvaluator,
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
const EVALUATOR_FILE = resolve(REPO_ROOT, 'packages/shall-product/src/releaseProvenance.js');
const ADAPTER_FILE = resolve(REPO_ROOT, 'apps/local-runtime/src/releaseProvenanceAdapter.js');

const BASE_COMMIT = '60bbdf46bf3e0a442a86ac60ddfb08d4fb95b66c';
const FIX_COMMIT = 'b3ec010fa049e80b898b726c6e8be0c87efb677d';
const PRE_FIX_COMMIT = '139107d5c5914a062ddc7c894fad35c39a73b165';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const OBSERVED_AT = new Date(NOW - 60_000).toISOString();
const BUILT_AT = new Date(NOW - 2 * 3_600_000).toISOString();
const TESTED_AT = new Date(NOW - 3_600_000).toISOString();
const COMMIT = 'a'.repeat(40);
const ARTIFACT = '1'.repeat(64);
const MANIFEST = '3'.repeat(64);
const NEXT_COMMIT = 'b'.repeat(40);
const NEXT_ARTIFACT = '2'.repeat(64);
const NEXT_MANIFEST = '4'.repeat(64);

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

// All identities are deliberately synthetic strings, not real Apple team IDs.
const TEAM_A = 'W519-TEAM-ALPHA';
const TEAM_B = 'W519-TEAM-BETA';
const SIGNER_A = 'W519-SIGNER-ALPHA';
const SIGNER_B = 'W519-SIGNER-BETA';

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
      id: 'w519-synthetic-receipt-301',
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

function upgradeCandidate(team = TEAM_A, signer = SIGNER_A) {
  return candidate({
    version: '3.2.0',
    build: '302',
    commit: NEXT_COMMIT,
    artifactSha256: NEXT_ARTIFACT,
    packageManifest: { sha256: NEXT_MANIFEST },
    signing: teamSigned(team, signer),
  });
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const codes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
const allCodes = (report) => report.checks.flatMap((check) => check.findings.map((finding) => finding.code));

// ---------------------------------------------------------------------------
// Synthetic packaged observations accepted by the adapter's pure map/evaluate.
// The fixture is independent of the w517 test and is constructed from the
// canonical observation shape; collect() alias normalisation is tested
// separately through real temp files.
// ---------------------------------------------------------------------------

function canonicalObservations(team = TEAM_A, signer = SIGNER_A) {
  const make = () => candidate({ signing: { ...SIGNED, teamIdentifier: team, signerId: signer } });
  return {
    schema: 'shall.releaseProvenanceAdapter.observations.v1',
    version: 1,
    capturedAt: new Date(NOW).toISOString(),
    runtimeKind: 'packaged',
    runtime: {
      root: '/synthetic/w519-runtime',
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
      generator: 'w519-independent-synthetic',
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
      dmg: { file: 'w519-synthetic.dmg', size: 1, sha256: ARTIFACT },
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
        id: 'w519-canonical-receipt-301',
        testedAt: TESTED_AT,
        outcome: 'passed',
        candidate: make(),
      },
    },
  };
}

function makeRuntimeFixture(t, { packageInfo = null, packageManifest = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'w519-team-identity-'));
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
    generator: 'w519-independent-synthetic',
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
    dmg: { file: 'w519-synthetic.dmg', size: 1, sha256: ARTIFACT },
    app: { fileCount: 0, totalBytes: 0 },
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. Positive controls: a consistent single Developer ID team stays Verified.
// ---------------------------------------------------------------------------
test('W378-G3 positive: a consistent single developer-id + notarized identity stays Verified; missing identity is optional and never fabricated', () => {
  const report = evaluateReleaseProvenance(provenanceInput());
  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.exactCandidateMatch, true);
  assert.equal(report.testReceiptVerified, true);
  assert.equal(report.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(report.candidate.signing.signerId, SIGNER_A);
  assert.equal(report.roles.running.signing.teamIdentifier, TEAM_A);
  assert.equal(report.testReceipt.candidate.signing.signerId, SIGNER_A);
  assert.equal(checkFor(report, 'signing').evidence.teamIdentifier, TEAM_A);
  assert.equal(checkFor(report, 'signing').evidence.signerId, SIGNER_A);
  assert.equal(report.policy.trustedTeamIdentifiers, null);
  assert.equal(report.policy.trustedSignerIds, null);
  assert.deepEqual(report.limitations, [...RELEASE_PROVENANCE_LIMITS]);

  // The allowlist is optional: a different but internally consistent team is
  // still Verified when no expected identity is injected. The allowlist is
  // what turns that into Mismatched (tested below).
  const otherTeam = provenanceInput();
  overrideAll(otherTeam, (record) => { record.signing = teamSigned(TEAM_B, SIGNER_B); });
  const otherReport = evaluateReleaseProvenance(otherTeam);
  assert.equal(otherReport.status, 'Verified');
  assert.equal(otherReport.candidate.signing.teamIdentifier, TEAM_B);

  // No team/signer supplied: baseline stays Verified and the identity keys are
  // absent from the report summary (never invented).
  const noIdentity = provenanceInput();
  overrideAll(noIdentity, (record) => { record.signing = { ...SIGNED }; });
  const noIdentityReport = evaluateReleaseProvenance(noIdentity);
  assert.equal(noIdentityReport.status, 'Verified');
  assert.equal(noIdentityReport.verified, true);
  assert.equal(Object.hasOwn(noIdentityReport.candidate.signing, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(noIdentityReport.candidate.signing, 'signerId'), false);

  // Trimming is part of normalization; equal trimmed aliases are one identity.
  const trimmed = provenanceInput();
  overrideAll(trimmed, (record) => {
    record.signing = {
      ...SIGNED,
      teamIdentifier: `  ${TEAM_A}  `,
      teamId: TEAM_A,
      signerId: `\t${SIGNER_A}\n`,
      signerID: SIGNER_A,
    };
  });
  const trimmedReport = evaluateReleaseProvenance(trimmed);
  assert.equal(trimmedReport.status, 'Verified');
  assert.equal(trimmedReport.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(trimmedReport.candidate.signing.signerId, SIGNER_A);
});

// ---------------------------------------------------------------------------
// 2. normalizeSigning alias coverage through the real evaluator.
// ---------------------------------------------------------------------------
test('normalizeSigning accepts every documented teamId/teamID/nested/flat alias spelling and produces one canonical identity', () => {
  const aliasCases = [
    ['signing.teamIdentifier + signing.signerId', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A };
    }],
    ['signing.teamID + signing.signerID', (record) => {
      record.signing = { ...SIGNED, teamID: TEAM_A, signerID: SIGNER_A };
    }],
    ['signing.teamId + signing.signerIdentifier', (record) => {
      record.signing = { ...SIGNED, teamId: TEAM_A, signerIdentifier: SIGNER_A };
    }],
    ['signing.signingTeamIdentifier + signing.signerId', (record) => {
      record.signing = { ...SIGNED, signingTeamIdentifier: TEAM_A, signerId: SIGNER_A };
    }],
    ['signing.signer.teamIdentifier + signing.signer.id', (record) => {
      record.signing = { ...SIGNED, signer: { teamIdentifier: TEAM_A, id: SIGNER_A } };
    }],
    ['signing.signer.teamID + signing.signer.signerId', (record) => {
      record.signing = { ...SIGNED, signer: { teamID: TEAM_A, signerId: SIGNER_A } };
    }],
    ['signing.signer.teamId + signing.signer.id', (record) => {
      record.signing = { ...SIGNED, signer: { teamId: TEAM_A, id: SIGNER_A } };
    }],
    ['flat teamIdentifier + signerId', (record) => {
      record.signing = 'developer-id';
      record.developerId = true;
      record.notarized = true;
      record.codesignVerified = true;
      record.teamIdentifier = TEAM_A;
      record.signerId = SIGNER_A;
    }],
    ['flat teamID + signerID', (record) => {
      record.signing = 'developer-id';
      record.developerId = true;
      record.notarized = true;
      record.codesignVerified = true;
      record.teamID = TEAM_A;
      record.signerID = SIGNER_A;
    }],
    ['flat teamId + signerIdentifier', (record) => {
      record.signing = 'developer-id';
      record.developerId = true;
      record.notarized = true;
      record.codesignVerified = true;
      record.teamId = TEAM_A;
      record.signerIdentifier = SIGNER_A;
    }],
    ['flat signingTeamIdentifier + signerIdentifier', (record) => {
      record.signing = 'developer-id';
      record.developerId = true;
      record.notarized = true;
      record.codesignVerified = true;
      record.signingTeamIdentifier = TEAM_A;
      record.signerIdentifier = SIGNER_A;
    }],
    ['top-level signer.teamIdentifier + signer.id', (record) => {
      record.signing = { ...SIGNED };
      record.signer = { teamIdentifier: TEAM_A, id: SIGNER_A };
    }],
    ['top-level signer.teamID + signer.signerId', (record) => {
      record.signing = { ...SIGNED };
      record.signer = { teamID: TEAM_A, signerId: SIGNER_A };
    }],
    ['top-level signer.teamId + signer.id', (record) => {
      record.signing = { ...SIGNED };
      record.signer = { teamId: TEAM_A, id: SIGNER_A };
    }],
    ['mixed nested signing identity and equal flat aliases', (record) => {
      record.signing = { ...SIGNED, teamId: TEAM_A, signerId: SIGNER_A };
      record.teamID = TEAM_A;
      record.signerID = SIGNER_A;
    }],
  ];

  for (const [label, apply] of aliasCases) {
    const input = provenanceInput();
    overrideAll(input, apply);
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Verified', label);
    assert.equal(report.verified, true, label);
    assert.equal(report.candidate.signing.teamIdentifier, TEAM_A, label);
    assert.equal(report.candidate.signing.signerId, SIGNER_A, label);
    assert.equal(report.roles.available.signing.teamIdentifier, TEAM_A, label);
    assert.equal(report.testReceipt.candidate.signing.signerId, SIGNER_A, label);
  }
});

// ---------------------------------------------------------------------------
// 3. Malformed/conflicting installed identity -> Mismatched, not guessed.
// ---------------------------------------------------------------------------
test('malformed or conflicting installed identity claims are Mismatched (signing_claim_inconsistent) and never guessed', () => {
  const malformedCases = [
    ['empty teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: '', signerId: SIGNER_A };
    }],
    ['whitespace teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: '   ', signerId: SIGNER_A };
    }],
    ['129-char teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: 'T'.repeat(129), signerId: SIGNER_A };
    }],
    ['numeric teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: 123, signerId: SIGNER_A };
    }],
    ['boolean signerId', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: true };
    }],
    ['array teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: [TEAM_A], signerId: SIGNER_A };
    }],
    ['object teamIdentifier', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: { id: TEAM_A }, signerId: SIGNER_A };
    }],
    ['conflicting teamIdentifier/teamId', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A };
    }],
    ['conflicting signerId/signerID', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B };
    }],
    ['conflicting nested signer.teamId', (record) => {
      record.signing = {
        ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { teamId: TEAM_B },
      };
    }],
    ['conflicting nested signer.id', (record) => {
      record.signing = {
        ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signer: { id: SIGNER_B },
      };
    }],
    ['conflicting flat teamId', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A };
      record.teamId = TEAM_B;
    }],
    ['conflicting flat signerID', (record) => {
      record.signing = { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A };
      record.signerID = SIGNER_B;
    }],
  ];

  for (const [label, patch] of malformedCases) {
    const input = provenanceInput();
    patch(input.installed);
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Mismatched', label);
    assert.equal(report.verified, false, label);
    assert.equal(report.exactCandidateMatch, false, label);
    assert.ok(codes(report, 'signing').includes('signing_claim_inconsistent'), label);
    assert.notEqual(report.candidate.signing.teamIdentifier, TEAM_B, label);
    assert.notEqual(report.candidate.signing.signerId, SIGNER_B, label);
  }

  // A 128-char identity is within the documented max and is not by itself
  // malformed.
  const maxLength = 'T'.repeat(128);
  const boundary = provenanceInput();
  overrideAll(boundary, (record) => {
    record.signing = { ...SIGNED, teamIdentifier: maxLength, signerId: SIGNER_A };
  });
  const boundaryReport = evaluateReleaseProvenance(boundary);
  assert.equal(boundaryReport.status, 'Verified');
  assert.equal(boundaryReport.candidate.signing.teamIdentifier, maxLength);
});

// ---------------------------------------------------------------------------
// 4. Different team/signer in running/tested/receipt -> Mismatched.
// ---------------------------------------------------------------------------
test('different team or signer in running, tested or testReceipt candidate is Mismatched with a signing identity difference', () => {
  const roleCases = [
    ['running', (input) => input.running, 'installed_running_mismatch'],
    ['tested', (input) => input.tested, 'installed_tested_mismatch'],
  ];
  const variants = [
    ['team', (record) => { record.signing = teamSigned(TEAM_B, SIGNER_A); }],
    ['signer', (record) => { record.signing = teamSigned(TEAM_A, SIGNER_B); }],
  ];

  for (const [variant, patch] of variants) {
    for (const [role, target, expectedCode] of roleCases) {
      const input = provenanceInput();
      patch(target(input));
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${variant}`);
      assert.equal(report.verified, false, `${role} ${variant}`);
      assert.equal(report.exactCandidateMatch, false, `${role} ${variant}`);
      const identity = checkFor(report, 'identity');
      assert.ok(identity.findings.some(
        (finding) => finding.code === expectedCode && finding.fields.includes('signing'),
      ), `${role} ${variant}`);
    }

    const receipt = provenanceInput();
    patch(receipt.testReceipt.candidate);
    const receiptReport = evaluateReleaseProvenance(receipt);
    assert.equal(receiptReport.status, 'Mismatched', `receipt ${variant}`);
    assert.equal(receiptReport.verified, false, `receipt ${variant}`);
    assert.equal(receiptReport.testReceiptVerified, false, `receipt ${variant}`);
    assert.ok(checkFor(receiptReport, 'identity').findings.some(
      (finding) => finding.code === 'installed_receipt_candidate_mismatch'
        && finding.fields.includes('signing'),
    ), `receipt ${variant}`);
  }
});

// ---------------------------------------------------------------------------
// 5. available candidate differences: same-version and upgrade.
// ---------------------------------------------------------------------------
test('different team or signer on available is Mismatched for same-version and upgrade candidates; missing identity is Unknown', () => {
  for (const [variant, team, signer, field] of [
    ['team', TEAM_B, SIGNER_A, 'signing.teamIdentifier'],
    ['signer', TEAM_A, SIGNER_B, 'signing.signerId'],
  ]) {
    const same = provenanceInput();
    same.available.signing = teamSigned(team, signer);
    const sameReport = evaluateReleaseProvenance(same);
    assert.equal(sameReport.status, 'Mismatched', `same-version ${variant}`);
    assert.equal(sameReport.verified, false, `same-version ${variant}`);
    assert.equal(sameReport.update.kind, 'same_version_different_artifact', `same-version ${variant}`);
    assert.ok(checkFor(sameReport, 'update').findings.some(
      (finding) => finding.code === 'available_signing_identity_mismatch'
        && finding.fields.includes(field),
    ), `same-version ${variant}`);
    assert.ok(codes(sameReport, 'update').includes('same_version_different_artifact'), `same-version ${variant}`);

    const upgrade = provenanceInput();
    upgrade.available = upgradeCandidate(team, signer);
    const upgradeReport = evaluateReleaseProvenance(upgrade);
    assert.equal(upgradeReport.status, 'Mismatched', `upgrade ${variant}`);
    assert.equal(upgradeReport.verified, false, `upgrade ${variant}`);
    assert.equal(upgradeReport.update.kind, 'upgrade', `upgrade ${variant}`);
    assert.ok(checkFor(upgradeReport, 'update').findings.some(
      (finding) => finding.code === 'available_signing_identity_mismatch'
        && finding.fields.includes(field),
    ), `upgrade ${variant}`);
    assert.ok(upgradeReport.remedies.some((remedy) => remedy.code === 'available_signing_identity_mismatch'), `upgrade ${variant}`);
  }

  for (const [variant, signing] of [
    ['team', { ...SIGNED, signerId: SIGNER_A }],
    ['signer', { ...SIGNED, teamIdentifier: TEAM_A }],
  ]) {
    const upgrade = provenanceInput();
    upgrade.available = upgradeCandidate();
    upgrade.available.signing = signing;
    const report = evaluateReleaseProvenance(upgrade);
    assert.equal(report.status, 'Unknown', `upgrade missing ${variant}`);
    assert.equal(report.verified, false, `upgrade missing ${variant}`);
    assert.ok(codes(report, 'update').includes('available_signing_identity_unknown'), `upgrade missing ${variant}`);
  }
});

// ---------------------------------------------------------------------------
// 6. Optional trusted identity allowlists.
// ---------------------------------------------------------------------------
test('trustedTeamIdentifiers/trustedSignerIds: match Verified, wrong Mismatched, missing Unknown (installed and available)', () => {
  const trustedTeam = provenanceInput();
  trustedTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  assert.equal(evaluateReleaseProvenance(trustedTeam).status, 'Verified');

  const untrustedTeam = provenanceInput();
  overrideAll(untrustedTeam, (record) => { record.signing = teamSigned(TEAM_B, SIGNER_A); });
  untrustedTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const untrustedTeamReport = evaluateReleaseProvenance(untrustedTeam);
  assert.equal(untrustedTeamReport.status, 'Mismatched');
  assert.equal(untrustedTeamReport.verified, false);
  assert.ok(codes(untrustedTeamReport, 'signing').includes('signing_team_untrusted'));
  assert.ok(untrustedTeamReport.remedies.some((remedy) => remedy.code === 'signing_team_untrusted'));
  assert.deepEqual(untrustedTeamReport.policy.trustedTeamIdentifiers, [TEAM_A]);

  const missingTeam = provenanceInput();
  overrideAll(missingTeam, (record) => { record.signing = { ...SIGNED, signerId: SIGNER_A }; });
  missingTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const missingTeamReport = evaluateReleaseProvenance(missingTeam);
  assert.equal(missingTeamReport.status, 'Unknown');
  assert.equal(missingTeamReport.verified, false);
  assert.ok(codes(missingTeamReport, 'signing').includes('signing_team_identity_unknown'));
  assert.ok(missingTeamReport.remedies.some((remedy) => remedy.code === 'signing_team_identity_unknown'));

  const trustedSigner = provenanceInput();
  trustedSigner.policy = { trustedSignerIds: [SIGNER_A] };
  assert.equal(evaluateReleaseProvenance(trustedSigner).status, 'Verified');

  const untrustedSigner = provenanceInput();
  overrideAll(untrustedSigner, (record) => { record.signing = teamSigned(TEAM_A, SIGNER_B); });
  untrustedSigner.policy = { trustedSignerIds: [SIGNER_A] };
  const untrustedSignerReport = evaluateReleaseProvenance(untrustedSigner);
  assert.equal(untrustedSignerReport.status, 'Mismatched');
  assert.equal(untrustedSignerReport.verified, false);
  assert.ok(codes(untrustedSignerReport, 'signing').includes('signing_signer_untrusted'));

  const missingSigner = provenanceInput();
  overrideAll(missingSigner, (record) => { record.signing = { ...SIGNED, teamIdentifier: TEAM_A }; });
  missingSigner.policy = { trustedSignerIds: [SIGNER_A] };
  const missingSignerReport = evaluateReleaseProvenance(missingSigner);
  assert.equal(missingSignerReport.status, 'Unknown');
  assert.equal(missingSignerReport.verified, false);
  assert.ok(codes(missingSignerReport, 'signing').includes('signing_signer_identity_unknown'));

  // Both lists supplied: every expected identity must be present and allowed.
  const both = provenanceInput();
  both.policy = { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] };
  assert.equal(evaluateReleaseProvenance(both).status, 'Verified');

  const emptyTeamList = provenanceInput();
  emptyTeamList.policy = { trustedTeamIdentifiers: [] };
  const emptyReport = evaluateReleaseProvenance(emptyTeamList);
  assert.equal(emptyReport.status, 'Mismatched');
  assert.ok(codes(emptyReport, 'signing').includes('signing_team_untrusted'));

  const emptyMissing = provenanceInput();
  overrideAll(emptyMissing, (record) => { record.signing = { ...SIGNED }; });
  emptyMissing.policy = { trustedTeamIdentifiers: [] };
  const emptyMissingReport = evaluateReleaseProvenance(emptyMissing);
  assert.equal(emptyMissingReport.status, 'Unknown');
  assert.ok(codes(emptyMissingReport, 'signing').includes('signing_team_identity_unknown'));

  // The allowlist comparison is exact/case-sensitive; policy entries are trimmed.
  const caseMismatch = provenanceInput();
  caseMismatch.policy = { trustedTeamIdentifiers: [` ${TEAM_A.toLowerCase()} `] };
  const caseMismatchReport = evaluateReleaseProvenance(caseMismatch);
  assert.equal(caseMismatchReport.status, 'Mismatched');
  assert.deepEqual(caseMismatchReport.policy.trustedTeamIdentifiers, [TEAM_A.toLowerCase()]);

  // The installed allowlist is also applied to the available upgrade signing.
  const availableUntrustedTeam = provenanceInput();
  availableUntrustedTeam.available = upgradeCandidate(TEAM_B, SIGNER_A);
  availableUntrustedTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const availableUntrustedTeamReport = evaluateReleaseProvenance(availableUntrustedTeam);
  assert.equal(availableUntrustedTeamReport.status, 'Mismatched');
  assert.equal(availableUntrustedTeamReport.verified, false);
  assert.ok(codes(availableUntrustedTeamReport, 'update').includes('available_signing_team_untrusted'));
  assert.ok(codes(availableUntrustedTeamReport, 'update').includes('available_signing_identity_mismatch'));

  const availableUntrustedSigner = provenanceInput();
  availableUntrustedSigner.available = upgradeCandidate(TEAM_A, SIGNER_B);
  availableUntrustedSigner.policy = { trustedSignerIds: [SIGNER_A] };
  const availableUntrustedSignerReport = evaluateReleaseProvenance(availableUntrustedSigner);
  assert.equal(availableUntrustedSignerReport.status, 'Mismatched');
  assert.ok(codes(availableUntrustedSignerReport, 'update').includes('available_signing_signer_untrusted'));
  assert.ok(codes(availableUntrustedSignerReport, 'update').includes('available_signing_identity_mismatch'));

  const availableMissingTeam = provenanceInput();
  availableMissingTeam.available = upgradeCandidate();
  availableMissingTeam.available.signing = { ...SIGNED, signerId: SIGNER_A };
  availableMissingTeam.policy = { trustedTeamIdentifiers: [TEAM_A] };
  const availableMissingTeamReport = evaluateReleaseProvenance(availableMissingTeam);
  assert.equal(availableMissingTeamReport.status, 'Unknown');
  assert.ok(codes(availableMissingTeamReport, 'update').includes('available_signing_team_identity_unknown'));
  assert.ok(codes(availableMissingTeamReport, 'update').includes('available_signing_identity_unknown'));

  const availableMissingSigner = provenanceInput();
  availableMissingSigner.available = upgradeCandidate();
  availableMissingSigner.available.signing = { ...SIGNED, teamIdentifier: TEAM_A };
  availableMissingSigner.policy = { trustedSignerIds: [SIGNER_A] };
  const availableMissingSignerReport = evaluateReleaseProvenance(availableMissingSigner);
  assert.equal(availableMissingSignerReport.status, 'Unknown');
  assert.ok(codes(availableMissingSignerReport, 'update').includes('available_signing_signer_identity_unknown'));
  assert.ok(codes(availableMissingSignerReport, 'update').includes('available_signing_identity_unknown'));
});

// ---------------------------------------------------------------------------
// 7. Allowlist policy validation, normalization and injected evaluator.
// ---------------------------------------------------------------------------
test('trusted identity lists fail closed on invalid shapes, normalize, and are owned by createReleaseProvenanceEvaluator', () => {
  for (const bad of ['TEAM-A', [''], ['   '], [42], [null], [true], ['X'.repeat(129)], {}, 5, true]) {
    for (const field of ['trustedTeamIdentifiers', 'trustedSignerIds']) {
      const input = provenanceInput();
      input.policy = { [field]: bad };
      assert.throws(
        () => evaluateReleaseProvenance(input),
        (error) => error?.code === 'release-provenance/invalid-policy',
        `${field} should reject ${JSON.stringify(bad)}`,
      );
    }
  }
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.trustedTeamIdentifiers, null);
  assert.equal(RELEASE_PROVENANCE_POLICY_DEFAULTS.trustedSignerIds, null);

  const normalized = provenanceInput();
  normalized.policy = {
    trustedTeamIdentifiers: [` ${TEAM_A} `, TEAM_A, 'AAA-TEAM'],
    trustedSignerIds: [SIGNER_A, ` ${SIGNER_A} `, 'AAA-SIGNER'],
  };
  const normalizedReport = evaluateReleaseProvenance(normalized);
  assert.equal(normalizedReport.status, 'Verified');
  assert.deepEqual(normalizedReport.policy.trustedTeamIdentifiers, ['AAA-TEAM', TEAM_A]);
  assert.deepEqual(normalizedReport.policy.trustedSignerIds, ['AAA-SIGNER', SIGNER_A]);

  const maxPolicyEntry = 'T'.repeat(128);
  const maxInput = provenanceInput();
  overrideAll(maxInput, (record) => {
    record.signing = { ...SIGNED, teamIdentifier: maxPolicyEntry, signerId: SIGNER_A };
  });
  maxInput.policy = { trustedTeamIdentifiers: [maxPolicyEntry] };
  assert.equal(evaluateReleaseProvenance(maxInput).status, 'Verified');

  let clockCalls = 0;
  const evaluator = createReleaseProvenanceEvaluator({
    clock: () => { clockCalls += 1; return NOW; },
    policy: { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] },
  });
  const accepted = provenanceInput();
  delete accepted.now;
  assert.equal(evaluator.evaluate(accepted).status, 'Verified');
  assert.equal(clockCalls, 1);

  const rejected = provenanceInput();
  delete rejected.now;
  overrideAll(rejected, (record) => { record.signing = teamSigned(TEAM_B, SIGNER_A); });
  assert.equal(evaluator.evaluate(rejected).status, 'Mismatched');
  assert.equal(clockCalls, 2);

  const conflictingPolicy = provenanceInput();
  delete conflictingPolicy.now;
  conflictingPolicy.policy = { trustedTeamIdentifiers: [TEAM_A] };
  assert.throws(
    () => evaluator.evaluate(conflictingPolicy),
    (error) => error?.code === 'release-provenance/policy-conflict',
  );
  const conflictingNow = provenanceInput();
  assert.throws(
    () => evaluator.evaluate(conflictingNow),
    (error) => error?.code === 'release-provenance/clock-conflict',
  );
});

// ---------------------------------------------------------------------------
// 8. Adapter collect(): canonical team/signer identity from aliases.
// ---------------------------------------------------------------------------
test('adapter collect copies teamIdentifier/signerId from packageInfo/manifest/attestation aliases and maps the policy through', (t) => {
  const fixture = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamId: TEAM_A, signerIdentifier: SIGNER_A }),
    packageManifest: packageManifestRaw({
      mode: 'developer-id',
      developerId: true,
      notarized: true,
      signer: { teamID: TEAM_A, signerId: SIGNER_A },
    }),
  });

  const observed = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fixture.dir,
    packageInfoPath: fixture.packageInfoPath,
    packageManifestPath: fixture.packageManifestPath,
    attestations: {
      available: {
        signing: 'developer-id',
        developerId: true,
        notarized: true,
        codesignVerified: true,
        teamID: TEAM_A,
        signerId: SIGNER_A,
      },
      tested: {
        signing: {
          ...SIGNED,
          signer: { teamIdentifier: TEAM_A, signerId: SIGNER_A },
        },
      },
      testReceipt: {
        candidate: {
          signing: { ...SIGNED, teamId: TEAM_A, signerIdentifier: SIGNER_A },
        },
      },
    },
  });

  assert.equal(observed.packageInfo.teamIdentifier, TEAM_A);
  assert.equal(observed.packageInfo.signerId, SIGNER_A);
  assert.equal(observed.packageManifest.signing.teamIdentifier, TEAM_A);
  assert.equal(observed.packageManifest.signing.signerId, SIGNER_A);
  assert.equal(observed.attestations.available.signing.teamIdentifier, TEAM_A);
  assert.equal(observed.attestations.available.signing.signerId, SIGNER_A);
  assert.equal(observed.attestations.tested.signing.teamIdentifier, TEAM_A);
  assert.equal(observed.attestations.tested.signing.signerId, SIGNER_A);
  assert.equal(observed.attestations.testReceipt.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(observed.attestations.testReceipt.candidate.signing.signerId, SIGNER_A);

  const mapped = mapReleaseProvenanceInput(observed, {
    now: NOW,
    policy: { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] },
  });
  assert.equal(mapped.input.installed.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.installed.signing.signerId, SIGNER_A);
  assert.equal(mapped.input.available.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.available.signing.signerId, SIGNER_A);
  assert.equal(mapped.input.tested.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.testReceipt.candidate.signing.signerId, SIGNER_A);
  assert.deepEqual(mapped.input.policy.trustedTeamIdentifiers, [TEAM_A]);
  assert.deepEqual(mapped.input.policy.trustedSignerIds, [SIGNER_A]);
  assert.equal(mapped.contradictions.some((entry) => entry.code === 'signing_claim_conflict'), false);
});

// ---------------------------------------------------------------------------
// 9. Adapter map/evaluate(): complete canonical observations are Verified and
// the optional trusted allowlist reaches the evaluator.
// ---------------------------------------------------------------------------
test('adapter map/evaluate reaches Verified on canonical packaged observations and applies its trusted allowlist policy', () => {
  const observations = canonicalObservations();
  const mapped = mapReleaseProvenanceInput(observations, { now: NOW });
  assert.deepEqual(mapped.contradictions, []);
  assert.equal(mapped.input.installed.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.running.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.available.signing.signerId, SIGNER_A);
  assert.equal(mapped.input.tested.signing.teamIdentifier, TEAM_A);
  assert.equal(mapped.input.testReceipt.candidate.signing.signerId, SIGNER_A);

  const evaluation = evaluateReleaseProvenanceFromObservations(observations, { now: NOW });
  assert.equal(evaluation.status, 'Verified');
  assert.equal(evaluation.verified, true);
  assert.equal(evaluation.report.status, 'Verified');
  assert.equal(evaluation.report.verified, true);
  assert.equal(evaluation.contradictions.length, 0);
  assert.equal(evaluation.missing.records.length, 0);

  const trusted = evaluateReleaseProvenanceFromObservations(observations, {
    now: NOW,
    policy: { trustedTeamIdentifiers: [TEAM_A], trustedSignerIds: [SIGNER_A] },
  });
  assert.equal(trusted.status, 'Verified');
  assert.equal(trusted.verified, true);
  assert.deepEqual(trusted.report.policy.trustedTeamIdentifiers, [TEAM_A]);
  assert.deepEqual(trusted.report.policy.trustedSignerIds, [SIGNER_A]);

  const untrusted = evaluateReleaseProvenanceFromObservations(observations, {
    now: NOW,
    policy: { trustedTeamIdentifiers: [TEAM_B], trustedSignerIds: [SIGNER_B] },
  });
  assert.equal(untrusted.status, 'Mismatched');
  assert.equal(untrusted.verified, false);
  assert.ok(codes(untrusted.report, 'signing').includes('signing_team_untrusted'));
  assert.ok(codes(untrusted.report, 'signing').includes('signing_signer_untrusted'));
});

// ---------------------------------------------------------------------------
// 10. Adapter cross-source contradiction handling.
// ---------------------------------------------------------------------------
test('adapter records packageInfo/packageManifest identity conflicts and attestation conflicts, never picking a side, and caps the verdict at Mismatched', () => {
  for (const [field, conflictingValue] of [
    ['teamIdentifier', TEAM_B],
    ['signerId', SIGNER_B],
  ]) {
    const observations = canonicalObservations();
    observations.packageManifest.signing[field] = conflictingValue;
    const mapped = mapReleaseProvenanceInput(observations, { now: NOW });
    const conflict = mapped.contradictions.find(
      (entry) => entry.code === 'signing_claim_conflict' && entry.field === field,
    );
    assert.ok(conflict, `${field} conflict is recorded`);
    assert.equal(conflict.packageInfo, field === 'teamIdentifier' ? TEAM_A : SIGNER_A);
    assert.equal(conflict.packageManifest, conflictingValue);
    assert.equal(Object.hasOwn(mapped.input.installed.signing, field), false, `${field} is not chosen from either side`);
    assert.equal(Object.hasOwn(mapped.input.running.signing, field), false, `${field} is not chosen for running either`);

    const evaluation = evaluateReleaseProvenanceFromObservations(observations, { now: NOW });
    assert.equal(evaluation.status, 'Mismatched', `${field} top-level contradiction cap`);
    assert.equal(evaluation.verified, false, `${field} never verified`);
  }

  const attestationConflict = canonicalObservations();
  attestationConflict.attestations.installed = {
    signing: { ...SIGNED, teamIdentifier: TEAM_B, signerId: SIGNER_A },
  };
  const mapped = mapReleaseProvenanceInput(attestationConflict, { now: NOW });
  assert.ok(mapped.contradictions.some(
    (entry) => entry.code === 'attestation_conflict' && entry.role === 'installed' && entry.field === 'signing',
  ));
  assert.equal(mapped.input.installed.signing, undefined);
  const evaluation = evaluateReleaseProvenanceFromObservations(attestationConflict, { now: NOW });
  assert.equal(evaluation.status, 'Mismatched');
  assert.equal(evaluation.verified, false);
});

// ---------------------------------------------------------------------------
// 11a. W519-F1 (FIXED by SW-526) — manifest identity conflict is Mismatched.
// ---------------------------------------------------------------------------
test('W519-F1 fixed: a conflicting/malformed packageManifest.signing identity is Mismatched (manifest_signing_mismatch), never Verified', (t) => {
  const manifestSigningCases = [
    ['conflicting team aliases', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }],
    ['conflicting signer aliases', { ...SIGNED, teamIdentifier: TEAM_A, signerId: SIGNER_A, signerID: SIGNER_B }],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 123, signerId: SIGNER_A }],
  ];
  let mismatched = 0;
  for (const [label, manifestSigning] of manifestSigningCases) {
    const input = provenanceInput();
    input.installed.packageManifest = { sha256: MANIFEST, signing: manifestSigning };
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Mismatched', label);
    assert.equal(report.verified, false, label);
    assert.ok(checkFor(report, 'identity').findings.some(
      (finding) => finding.code === 'manifest_signing_mismatch' && finding.status === 'Mismatched',
    ), label);
    mismatched += 1;
  }
  t.diagnostic(`W519-F1 fixed: ${mismatched}/${manifestSigningCases.length} conflicting/malformed manifest identities are Mismatched, never Verified`);
});

// ---------------------------------------------------------------------------
// 11b. W519-F2 (FIXED by SW-526) — non-installed conflict -> Mismatched.
// ---------------------------------------------------------------------------
test('W519-F2 fixed: conflicting/malformed identity on running/tested/available/testReceipt candidate is Mismatched (signing_claim_inconsistent), not Unknown', (t) => {
  const targets = [
    ['running', (input) => input.running],
    ['tested', (input) => input.tested],
    ['available', (input) => input.available],
    ['testReceipt.candidate', (input) => input.testReceipt.candidate],
  ];
  const badSignings = [
    ['conflicting team aliases', { ...SIGNED, teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }],
    ['non-string teamIdentifier', { ...SIGNED, teamIdentifier: 123, signerId: SIGNER_A }],
  ];
  for (const [role, target] of targets) {
    for (const [kind, signing] of badSignings) {
      const input = provenanceInput();
      target(input).signing = signing;
      const report = evaluateReleaseProvenance(input);
      assert.equal(report.status, 'Mismatched', `${role} ${kind}`);
      assert.equal(report.verified, false, `${role} ${kind}`);
      assert.ok(allCodes(report).includes('signing_claim_inconsistent'), `${role} ${kind}`);
      assert.ok(checkFor(report, 'identity').findings.some(
        (finding) => finding.code === 'signing_claim_inconsistent'
          && finding.status === 'Mismatched' && finding.role === role,
      ), `${role} ${kind}`);
      assert.ok(allCodes(report).includes('candidate_incomplete')
        || allCodes(report).includes('available_identity_incomplete'), `${role} ${kind}`);
    }
  }
  t.diagnostic('W519-F2 fixed: 8/8 malformed/conflicting non-installed identity claims classified Mismatched (never Verified, never Unknown-only)');
});

// ---------------------------------------------------------------------------
// 11c. W519-F3 (FIXED by SW-526) — adapter preserves intra-source conflicts.
// ---------------------------------------------------------------------------
test('W519-F3 fixed: adapter readSigningIdentity preserves intra-source conflicts and malformed aliases; the result stays Mismatched', (t) => {
  const packageConflict = makeRuntimeFixture(t, {
    packageInfo: packageInfoRaw({ teamIdentifier: TEAM_A, teamId: TEAM_B, signerId: SIGNER_A }),
  });
  const packageObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: packageConflict.dir,
    packageInfoPath: packageConflict.packageInfoPath,
  });
  assert.equal(Object.hasOwn(packageObserved.packageInfo, 'teamIdentifier'), false);
  assert.equal(packageObserved.packageInfo.identityInconsistent, true);
  assert.ok(packageObserved.packageInfo.identityInconsistentFields.includes('teamIdentifier'));
  assert.equal(Object.hasOwn(packageObserved.packageInfo, 'teamId'), false);
  const packageMapped = mapReleaseProvenanceInput(packageObserved, { now: NOW });
  assert.ok(packageMapped.contradictions.some(
    (entry) => entry.code === 'signing_claim_conflict'
      && entry.field === 'teamIdentifier' && entry.source === 'packageInfo',
  ));
  assert.equal(packageMapped.input.installed.signing.inconsistent, true);
  assert.equal(Object.hasOwn(packageMapped.input.installed.signing, 'teamIdentifier'), false);
  const packageEvaluated = evaluateReleaseProvenanceFromObservations(packageObserved, { now: NOW });
  assert.equal(packageEvaluated.status, 'Mismatched');
  assert.equal(packageEvaluated.verified, false);

  const manifestConflict = makeRuntimeFixture(t, {
    packageManifest: packageManifestRaw({
      mode: 'developer-id',
      developerId: true,
      notarized: true,
      teamIdentifier: TEAM_A,
      teamId: TEAM_B,
      signerId: SIGNER_A,
    }),
  });
  const manifestObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: manifestConflict.dir,
    packageManifestPath: manifestConflict.packageManifestPath,
  });
  assert.equal(manifestObserved.packageManifest.signing.inconsistent, true);
  assert.equal(Object.hasOwn(manifestObserved.packageManifest.signing, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(manifestObserved.packageManifest.signing, 'teamId'), false);
  assert.equal(evaluateReleaseProvenanceFromObservations(manifestObserved, { now: NOW }).status, 'Mismatched');

  const attestationFixture = makeRuntimeFixture(t);
  const attestationObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: attestationFixture.dir,
    packageInfoPath: attestationFixture.packageInfoPath,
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
  const sanitizedSigning = attestationObserved.attestations.available.signing;
  assert.equal(sanitizedSigning.inconsistent, true);
  assert.equal(Object.hasOwn(sanitizedSigning, 'teamIdentifier'), false);
  assert.equal(Object.hasOwn(sanitizedSigning, 'teamId'), false);
  assert.equal(sanitizedSigning.signerId, SIGNER_A);

  // The conflict-bearing raw claim no longer becomes a clean TEAM_A signing:
  // using the sanitized signing in the otherwise complete canonical fixture
  // stays Mismatched and is never Verified.
  const canonical = canonicalObservations();
  canonical.attestations.available.signing = sanitizedSigning;
  const evaluated = evaluateReleaseProvenanceFromObservations(canonical, { now: NOW });
  assert.equal(evaluated.status, 'Mismatched');
  assert.equal(evaluated.verified, false);

  const malformedObserved = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: attestationFixture.dir,
    packageInfoPath: attestationFixture.packageInfoPath,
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
  assert.equal(malformedObserved.attestations.available.signing.inconsistent, true);
  assert.equal(Object.hasOwn(malformedObserved.attestations.available.signing, 'teamIdentifier'), false);
  assert.equal(malformedObserved.attestations.available.signing.signerId, SIGNER_A);

  t.diagnostic('W519-F3 fixed: intra-source conflicting/malformed aliases carry the conflict flag through the adapter and evaluate Mismatched');
});

// ---------------------------------------------------------------------------
// 12. No certificate-chain/codesign/notarization claim; static purity checks.
// ---------------------------------------------------------------------------
test('no certificate-chain, codesign, notarization or Authenticode verification is claimed; the evaluator stays pure and caller-attested', () => {
  const evaluatorSource = readFileSync(EVALUATOR_FILE, 'utf8');
  const adapterSource = readFileSync(ADAPTER_FILE, 'utf8');
  assert.equal(/^\s*import\s/m.test(evaluatorSource), false, 'pure evaluator has no imports');
  assert.equal(/readFileSync|child_process|execFileSync|spawnSync|fetch\s*\(/.test(evaluatorSource), false);
  assert.equal(adapterSource.includes('child_process'), false);
  assert.equal(/\bfetch\s*\(/.test(adapterSource), false);

  const evaluatorText = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.match(evaluatorText, /caller-attested/i);
  assert.match(evaluatorText, /no certificate chain/i);
  assert.match(evaluatorText, /codesign, notarytool or Gatekeeper verification is performed/i);
  assert.match(evaluatorText, /not a certificate authority/i);
  assert.match(evaluatorText, /Windows Authenticode is not evaluated/i);

  const adapterText = RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' ');
  assert.match(adapterText, /teamIdentifier\/signerId are copied verbatim from those caller-supplied facts/i);
  assert.match(adapterText, /does not run codesign, notarytool or Gatekeeper/i);
  assert.match(adapterText, /performs no certificate identity check/i);
  assert.match(adapterText, /no certificate chain/i);

  const report = evaluateReleaseProvenance(provenanceInput());
  assert.deepEqual(report.limitations, [...RELEASE_PROVENANCE_LIMITS]);
  for (const key of [
    'certificateChainVerified', 'codesignVerified', 'notaryVerified',
    'notarytoolVerified', 'gatekeeperVerified', 'authenticodeVerified',
  ]) {
    assert.equal(Object.hasOwn(report, key), false, `report has no ${key} claim`);
  }
  assert.equal(report.candidate.signing.teamIdentifier, TEAM_A);
  assert.equal(report.verified, true, 'caller-attested synthetic identity is enough for this fixture; no external verification exists');
});

// ---------------------------------------------------------------------------
// 13. Negative controls: identity never overrides a real signature failure.
// ---------------------------------------------------------------------------
test('negative controls: invalid signature stays Blocked, missing notarization stays Limited, ad-hoc stays Limited even with trusted identity', () => {
  const invalid = provenanceInput();
  overrideAll(invalid, (record) => {
    record.signing = { ...teamSigned(TEAM_A, SIGNER_A), verified: false };
  });
  const invalidReport = evaluateReleaseProvenance(invalid);
  assert.equal(invalidReport.status, 'Blocked');
  assert.equal(invalidReport.verified, false);
  assert.ok(codes(invalidReport, 'signing').includes('signing_signature_invalid'));

  const invalidAndUntrusted = provenanceInput();
  overrideAll(invalidAndUntrusted, (record) => {
    record.signing = { ...teamSigned(TEAM_A, SIGNER_A), verified: false };
  });
  invalidAndUntrusted.policy = { trustedTeamIdentifiers: [TEAM_B] };
  const invalidAndUntrustedReport = evaluateReleaseProvenance(invalidAndUntrusted);
  assert.equal(invalidAndUntrustedReport.status, 'Blocked');
  assert.equal(invalidAndUntrustedReport.verified, false);

  const notarizationMissing = provenanceInput();
  overrideAll(notarizationMissing, (record) => {
    record.signing = { ...teamSigned(TEAM_A, SIGNER_A), notarized: false };
  });
  const missingNotarizationReport = evaluateReleaseProvenance(notarizationMissing);
  assert.equal(missingNotarizationReport.status, 'Limited');
  assert.equal(missingNotarizationReport.verified, false);
  assert.ok(codes(missingNotarizationReport, 'signing').includes('signing_notarization_missing'));

  const adHoc = provenanceInput();
  overrideAll(adHoc, (record) => {
    record.signing = {
      kind: 'ad-hoc', developerId: false, notarized: false, verified: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A,
    };
  });
  adHoc.policy = { trustedTeamIdentifiers: [TEAM_B], trustedSignerIds: [SIGNER_B] };
  const adHocReport = evaluateReleaseProvenance(adHoc);
  assert.equal(adHocReport.status, 'Limited');
  assert.equal(adHocReport.verified, false);
  assert.ok(codes(adHocReport, 'signing').includes('signing_ad_hoc'));
  assert.equal(codes(adHocReport, 'signing').includes('signing_team_untrusted'), false);

  const unsigned = provenanceInput();
  overrideAll(unsigned, (record) => {
    record.signing = {
      kind: 'unsigned', developerId: false, notarized: false, verified: true,
      teamIdentifier: TEAM_A, signerId: SIGNER_A,
    };
  });
  const unsignedReport = evaluateReleaseProvenance(unsigned);
  assert.equal(unsignedReport.status, 'Blocked');
  assert.equal(unsignedReport.verified, false);
  assert.ok(codes(unsignedReport, 'signing').includes('signing_unsigned'));
});

// ---------------------------------------------------------------------------
// 14. Pre-fix sensitivity against the unfixed W378-G3 parent 139107d5.
// ---------------------------------------------------------------------------
test('pre-fix sensitivity: unfixed 139107d5 ignores team/signer identity (6 cross-identity cases Verified, no allowlist) while the fix is Mismatched', async (t) => {
  const git = (args) => execFileSync('git', args, {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(git(['cat-file', '-t', FIX_COMMIT]).trim(), 'commit');
  assert.equal(git(['rev-parse', `${FIX_COMMIT}^`]).trim(), PRE_FIX_COMMIT);
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', BASE_COMMIT, 'HEAD']));

  const oldSource = git(['show', `${PRE_FIX_COMMIT}:packages/shall-product/src/releaseProvenance.js`]);
  const currentSource = readFileSync(EVALUATOR_FILE, 'utf8');
  assert.equal(oldSource.includes('teamIdentifier'), false, 'pre-fix evaluator does not read team identity');
  assert.equal(currentSource.includes('teamIdentifier'), true);

  const oldAdapter = git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/releaseProvenanceAdapter.js`]);
  const currentAdapter = readFileSync(ADAPTER_FILE, 'utf8');
  assert.equal(oldAdapter.includes('teamIdentifier'), false, 'pre-fix adapter does not copy team identity');
  assert.equal(oldAdapter.includes('certificate chain'), false);
  assert.match(currentAdapter, /certificate chain/);

  const dir = mkdtempSync(join(tmpdir(), 'w519-prefix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const oldModulePath = join(dir, 'releaseProvenance-pre-fix.mjs');
  writeFileSync(oldModulePath, oldSource);
  const old = await import(pathToFileURL(oldModulePath).href);

  const oldBaseline = old.evaluateReleaseProvenance(provenanceInput());
  assert.equal(oldBaseline.status, 'Verified');
  assert.equal(oldBaseline.candidate.signing.teamIdentifier, undefined);
  const newBaseline = evaluateReleaseProvenance(provenanceInput());
  assert.equal(newBaseline.status, 'Verified');
  assert.equal(newBaseline.candidate.signing.teamIdentifier, TEAM_A);

  const matrix = [
    ['running team B', (input) => { input.running.signing = teamSigned(TEAM_B, SIGNER_A); }, 'Verified'],
    ['tested team B', (input) => { input.tested.signing = teamSigned(TEAM_B, SIGNER_A); }, 'Verified'],
    ['testReceipt candidate team B', (input) => { input.testReceipt.candidate.signing = teamSigned(TEAM_B, SIGNER_A); }, 'Verified'],
    ['same-version available team B', (input) => { input.available.signing = teamSigned(TEAM_B, SIGNER_A); }, 'Verified'],
    ['upgrade available team B', (input) => { input.available = upgradeCandidate(TEAM_B, SIGNER_A); }, 'Limited'],
    ['running signer B', (input) => { input.running.signing = teamSigned(TEAM_A, SIGNER_B); }, 'Verified'],
    ['same-version available signer B', (input) => { input.available.signing = teamSigned(TEAM_A, SIGNER_B); }, 'Verified'],
    ['upgrade available signer B', (input) => { input.available = upgradeCandidate(TEAM_A, SIGNER_B); }, 'Limited'],
  ];
  let oldVerifiedLeaks = 0;
  for (const [label, apply, oldStatus] of matrix) {
    const oldInput = provenanceInput();
    apply(oldInput);
    const oldReport = old.evaluateReleaseProvenance(oldInput);
    assert.equal(oldReport.status, oldStatus, `pre-fix ${label}`);
    if (oldReport.verified) oldVerifiedLeaks += 1;

    const newInput = provenanceInput();
    apply(newInput);
    const newReport = evaluateReleaseProvenance(newInput);
    assert.equal(newReport.status, 'Mismatched', `fixed ${label}`);
    assert.equal(newReport.verified, false, `fixed ${label}`);
  }
  assert.equal(oldVerifiedLeaks, 6, 'pre-fix leaks these six cross-identity cases as Verified');

  const oldPolicy = provenanceInput();
  oldPolicy.policy = { trustedTeamIdentifiers: [TEAM_A] };
  assert.throws(
    () => old.evaluateReleaseProvenance(oldPolicy),
    (error) => error?.code === 'release-provenance/invalid-policy',
    'pre-fix has no trusted identity policy',
  );
  const newPolicy = provenanceInput();
  newPolicy.policy = { trustedTeamIdentifiers: [TEAM_A] };
  assert.equal(evaluateReleaseProvenance(newPolicy).status, 'Verified');

  t.diagnostic(`pre-fix verified leaks ${oldVerifiedLeaks}/8 identity-difference cases; fixed accepted 0/8 (all Mismatched)`);
});
