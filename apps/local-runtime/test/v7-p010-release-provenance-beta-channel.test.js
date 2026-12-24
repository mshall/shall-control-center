// V7.1 P0-10 / W378-G4 — releaseProvenance beta channel support.
//
// The update center already accepts stable|beta|development. These pure
// evaluator tests prove that releaseProvenance now models beta as its own
// channel (distinct bundle/profile/port, validated against collisions), that a
// complete beta attestation is a valid provenance path, and that cross-channel
// placement/availability mismatches stay Mismatched. They do NOT prove runtime
// observation of build/commit/channel/artifact: every field here is a caller
// attestation and W378-G4 remains open.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASE_CHANNELS,
  RELEASE_CHANNEL_PLAN,
  RELEASE_PROVENANCE_LIMITS,
  ReleaseProvenanceError,
  evaluateReleaseProvenance,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import { RELEASE_PROVENANCE_ADAPTER_LIMITATIONS } from '../src/releaseProvenanceAdapter.js';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const COMMIT = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const ARTIFACT = '1'.repeat(64);
const ARTIFACT_B = '2'.repeat(64);
const MANIFEST = '3'.repeat(64);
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
const BETA = Object.freeze({
  channel: 'beta',
  bundleId: 'com.shall.controlcenter.beta',
  profileName: 'shall-control-center-beta',
  port: 3999,
  executablePath: '/Applications/Shall Control Center Beta.app/Contents/MacOS/Shall',
});
const SIGNED_NOTARIZED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: true, verified: true,
});

function candidate(placement, overrides = {}) {
  return {
    version: '3.1.0',
    build: '301',
    commit: COMMIT,
    channel: placement.channel,
    artifactSha256: ARTIFACT,
    packageManifest: { sha256: MANIFEST },
    databaseMigrationVersion: '0071_v8_marketplace_favorites_collections.sql',
    effectiveFlags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    signing: { ...SIGNED_NOTARIZED },
    bundleId: placement.bundleId,
    profileName: placement.profileName,
    port: placement.port,
    executablePath: placement.executablePath,
    observedAt: new Date(NOW - 60_000).toISOString(),
    builtAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    source: { dirty: false, patched: false },
    ...overrides,
  };
}

function inputFor(placement) {
  const make = () => candidate(placement);
  return {
    now: NOW,
    installed: make(), running: make(), available: make(), tested: make(),
    testReceipt: {
      id: `synthetic-receipt-${placement.channel}-301`,
      testedAt: new Date(NOW - 3_600_000).toISOString(),
      outcome: 'passed',
      candidate: make(),
    },
    dockPin: { pinnedExecutablePath: placement.executablePath, pinnedBundleId: placement.bundleId },
  };
}

const roles = (input) => [
  input.installed, input.running, input.available, input.tested, input.testReceipt.candidate,
];

function overrideAll(input, patch) {
  for (const record of roles(input)) patch(record);
  return input;
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const findingCodes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
const allFindingCodes = (report) => report.checks.flatMap((entry) => entry.findings.map((finding) => finding.code));

// ---------------------------------------------------------------------------
// 1. Channel identity and defaults
// ---------------------------------------------------------------------------

test('beta is a first-class channel with distinct bundle/profile/port and stable/development identities are unchanged', () => {
  assert.deepEqual([...RELEASE_CHANNELS], ['stable', 'beta', 'development']);
  assert.ok(Object.isFrozen(RELEASE_CHANNELS));
  assert.ok(Object.isFrozen(RELEASE_CHANNEL_PLAN));
  assert.ok(Object.isFrozen(RELEASE_CHANNEL_PLAN.beta));

  assert.deepEqual({ ...RELEASE_CHANNEL_PLAN.stable }, {
    channel: 'stable',
    appName: 'Shall Control Center',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    port: 3995,
  });
  assert.deepEqual({ ...RELEASE_CHANNEL_PLAN.development }, {
    channel: 'development',
    appName: 'Shall Control Center Dev',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  });
  assert.deepEqual({ ...RELEASE_CHANNEL_PLAN.beta }, {
    channel: 'beta',
    appName: 'Shall Control Center Beta',
    bundleId: 'com.shall.controlcenter.beta',
    profileName: 'shall-control-center-beta',
    port: 3999,
  });

  for (const field of ['bundleId', 'profileName', 'port']) {
    const values = RELEASE_CHANNELS.map((channel) => RELEASE_CHANNEL_PLAN[channel][field]);
    assert.equal(new Set(values).size, RELEASE_CHANNELS.length, `${field} must be distinct across channels`);
  }
  for (const channel of RELEASE_CHANNELS) {
    const port = RELEASE_CHANNEL_PLAN[channel].port;
    assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535, `${channel} port must be valid`);
  }
});

// ---------------------------------------------------------------------------
// 2. Complete beta attestation path
// ---------------------------------------------------------------------------

test('a complete beta attestation with beta placement is Verified and echoes the full channel plan', () => {
  const report = evaluateReleaseProvenance(inputFor(BETA));

  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.candidate.channel, 'beta');
  assert.equal(report.candidate.bundleId, BETA.bundleId);
  assert.equal(report.candidate.profileName, BETA.profileName);
  assert.equal(report.candidate.port, BETA.port);
  for (const role of ['installed', 'running', 'available', 'tested']) {
    assert.equal(report.roles[role].channel, 'beta');
    assert.equal(report.roles[role].identityComplete, true);
  }
  assert.equal(report.update.kind, 'up_to_date');
  assert.deepEqual(report.policy.channelPlan, {
    stable: { ...RELEASE_CHANNEL_PLAN.stable },
    beta: { ...RELEASE_CHANNEL_PLAN.beta },
    development: { ...RELEASE_CHANNEL_PLAN.development },
  });

  const channelCheck = checkFor(report, 'channelIsolation');
  assert.equal(channelCheck.status, 'Verified');
  assert.deepEqual(channelCheck.evidence.channelPlan, report.policy.channelPlan);
  assert.equal(channelCheck.evidence.placements.installed.channel, 'beta');
  assert.equal(findingCodes(report, 'channelIsolation').includes('channel_unsupported'), false);
  assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
});

test('an available beta candidate is compared with the installed beta candidate, not rejected as channel_unsupported', () => {
  const upgrade = inputFor(BETA);
  upgrade.available = candidate(BETA, {
    version: '3.2.0',
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
  });
  const upgradeReport = evaluateReleaseProvenance(upgrade);
  assert.equal(upgradeReport.update.kind, 'upgrade');
  assert.equal(upgradeReport.status, 'Limited');
  assert.equal(upgradeReport.verified, false);
  assert.ok(findingCodes(upgradeReport, 'update').includes('upgrade_requires_exact_candidate_test'));
  assert.equal(findingCodes(upgradeReport, 'update').includes('available_channel_mismatch'), false);
  assert.equal(allFindingCodes(upgradeReport).includes('channel_unsupported'), false);
  assert.equal(upgradeReport.roles.available.channel, 'beta');

  const sameVersion = inputFor(BETA);
  sameVersion.available = candidate(BETA, {
    build: '302',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
  });
  const sameVersionReport = evaluateReleaseProvenance(sameVersion);
  assert.equal(sameVersionReport.status, 'Mismatched');
  assert.ok(findingCodes(sameVersionReport, 'update').includes('same_version_different_artifact'));
  assert.equal(allFindingCodes(sameVersionReport).includes('channel_unsupported'), false);
});

// ---------------------------------------------------------------------------
// 3. Cross-channel mismatch remains Mismatched
// ---------------------------------------------------------------------------

test('a beta channel claim with another channel placement is Mismatched with placement findings, not channel_unsupported', () => {
  const report = evaluateReleaseProvenance(overrideAll(inputFor(BETA), (record) => {
    record.bundleId = STABLE.bundleId;
    record.profileName = STABLE.profileName;
    record.port = STABLE.port;
    record.executablePath = STABLE.executablePath;
  }));

  assert.equal(report.status, 'Mismatched');
  assert.equal(report.verified, false);
  assert.equal(report.roles.installed.channel, 'beta');
  const codes = findingCodes(report, 'channelIsolation');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(codes.includes(code), `beta with stable placement must include ${code}`);
  }
  assert.equal(codes.includes('channel_unsupported'), false);
});

test('an available candidate on another channel stays a Mismatched channel_change in both directions', () => {
  for (const other of ['stable', 'development']) {
    const placement = other === 'stable' ? STABLE : DEVELOPMENT;
    const betaInstalled = inputFor(BETA);
    betaInstalled.available = candidate(placement);
    const report = evaluateReleaseProvenance(betaInstalled);
    assert.equal(report.update.kind, 'channel_change');
    assert.equal(report.status, 'Mismatched');
    assert.equal(report.verified, false);
    assert.ok(findingCodes(report, 'update').includes('available_channel_mismatch'));
    assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
  }

  const stableInstalled = inputFor(STABLE);
  stableInstalled.available = candidate(BETA);
  const reverse = evaluateReleaseProvenance(stableInstalled);
  assert.equal(reverse.update.kind, 'channel_change');
  assert.equal(reverse.status, 'Mismatched');
  assert.ok(findingCodes(reverse, 'update').includes('available_channel_mismatch'));
});

// ---------------------------------------------------------------------------
// 4. Unknown channel and beta alias normalization
// ---------------------------------------------------------------------------

test('unknown channels stay channel_unsupported while beta is normalized like stable/development', () => {
  const unknown = evaluateReleaseProvenance(overrideAll(inputFor(BETA), (record) => {
    record.channel = 'nightly';
  }));
  assert.equal(unknown.status, 'Mismatched');
  assert.ok(findingCodes(unknown, 'channelIsolation').includes('channel_unsupported'));
  assert.equal(unknown.roles.installed.channel, null);

  for (const alias of ['beta', 'BETA', ' Beta ']) {
    const report = evaluateReleaseProvenance(overrideAll(inputFor(BETA), (record) => {
      record.channel = alias;
    }));
    assert.equal(report.status, 'Verified', `alias ${JSON.stringify(alias)} must normalize to beta`);
    assert.equal(report.roles.installed.channel, 'beta');
  }
});

// ---------------------------------------------------------------------------
// 5. Channel plan collision validation and overrides
// ---------------------------------------------------------------------------

test('a channel plan that shares a bundleId, profileName or port across channels is rejected at policy validation', () => {
  const cases = [
    { channelPlan: { beta: { port: STABLE.port } }, field: 'port', channels: ['stable', 'beta'] },
    { channelPlan: { beta: { bundleId: STABLE.bundleId } }, field: 'bundleId', channels: ['stable', 'beta'] },
    { channelPlan: { beta: { profileName: DEVELOPMENT.profileName } }, field: 'profileName', channels: ['development', 'beta'] },
    { channelPlan: { stable: { bundleId: 'COM.SHALL.CONTROLCENTER.BETA' } }, field: 'bundleId', channels: ['stable', 'beta'] },
  ];
  for (const { channelPlan, field, channels } of cases) {
    assert.throws(
      () => evaluateReleaseProvenance({ ...inputFor(BETA), policy: { channelPlan } }),
      (error) => error instanceof ReleaseProvenanceError
        && error.code === 'release-provenance/invalid-policy'
        && error.message.includes(field)
        && channels.every((channel) => error.message.includes(channel)),
      `expected invalid-policy collision for ${JSON.stringify(channelPlan)}`,
    );
  }
});

test('distinct channel plan overrides still evaluate and are echoed in the report', () => {
  const customBeta = {
    bundleId: 'com.example.shall.beta',
    profileName: 'shall-beta-custom',
    port: 4998,
  };
  const input = inputFor(BETA);
  overrideAll(input, (record) => {
    record.bundleId = customBeta.bundleId;
    record.profileName = customBeta.profileName;
    record.port = customBeta.port;
  });
  input.dockPin = { pinnedExecutablePath: BETA.executablePath, pinnedBundleId: customBeta.bundleId };
  input.policy = { channelPlan: { beta: customBeta, stable: { port: 4997 } } };
  const report = evaluateReleaseProvenance(input);
  assert.equal(report.status, 'Verified');
  assert.equal(report.policy.channelPlan.beta.bundleId, customBeta.bundleId);
  assert.equal(report.policy.channelPlan.beta.profileName, customBeta.profileName);
  assert.equal(report.policy.channelPlan.beta.port, customBeta.port);
  assert.equal(report.policy.channelPlan.stable.port, 4997);
  assert.equal(report.policy.channelPlan.development.port, DEVELOPMENT.port);
});

// ---------------------------------------------------------------------------
// 6. Honesty limit — a missing observation stays Unknown; build-info observation is unsigned
// ---------------------------------------------------------------------------

test('beta support is a declared placement model: missing observation stays Unknown, runtime-build-info observation is unsigned and W378-G4 stays open', () => {
  const missingChannel = inputFor(BETA);
  overrideAll(missingChannel, (record) => { delete record.channel; });
  const report = evaluateReleaseProvenance(missingChannel);
  assert.equal(report.status, 'Unknown');
  assert.equal(report.verified, false);
  assert.equal(report.roles.installed.channel, null);
  assert.equal(report.roles.installed.identityComplete, false);
  assert.ok(findingCodes(report, 'identity').length > 0);

  const missingBuild = inputFor(BETA);
  delete missingBuild.installed.build;
  const partial = evaluateReleaseProvenance(missingBuild);
  assert.equal(partial.verified, false);
  assert.notEqual(partial.status, 'Verified');
  assert.equal(partial.roles.installed.build, null);

  const limits = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.equal(/no runtime route observes its own build, commit, channel or artifact hash/i.test(limits), false);
  assert.match(limits, /server-owned runtime-build-info observation/i);
  assert.match(limits, /unsigned declaration only/i);
  assert.match(limits, /W378-G4 open/i);
  const adapterLimits = RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' ');
  assert.match(adapterLimits, /stable\|beta\|development/);
  assert.match(adapterLimits, /W378-G4 remains open/i);
  assert.equal(adapterLimits.includes('beta channel claim is Mismatched'), false);
});
