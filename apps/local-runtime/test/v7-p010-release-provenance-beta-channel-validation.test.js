// SW-544 / P0-10 / W378-G4 / R05 — INDEPENDENT validation of the W378-G4 phase 1
// beta release-provenance channel slice (w539 / f554281b, merged 7c7af8c2).
//
// No product source is edited by this file. It independently verifies:
//   - three distinct, collision-free channel plans (stable/beta/development),
//     with stable/development still matching the real V6.4 packaging helpers;
//   - beta candidate/complete Verified and beta upgrade / same-version paths;
//   - beta placement mismatches and cross-channel available candidates in both
//     directions stay Mismatched, never channel_unsupported;
//   - unknown channels stay unsupported and beta aliases normalize;
//   - policy channelPlan collisions across every channel pair are rejected,
//     while distinct overrides still evaluate and are echoed;
//   - a consistent single-team identity is still respected for beta;
//   - beta does not bypass signing or receipt gates;
//   - the real adapter maps beta observations (Verified) and maps a contradictory
//     stable channelSettings placement to Mismatched placement findings;
//   - honest limits: beta is a declaration-only model, the packaging helpers do
//     not emit beta, the runtime route ignores channel/build/commit claims
//     supplied through health, and the server-owned runtime-build-info
//     observation is unsigned (no producer/real artifact; W378-G4 stays open);
//   - pre-fix sensitivity against the unfixed 5ff0e8ee parent (beta unsupported,
//     colliding plan silently accepted) imported from a temp .mjs.
//
// All identities, hashes and receipts are synthetic caller-attested strings.
// Nothing here runs codesign/notarytool/Gatekeeper or builds/installs an app.
//
// Run: node --test --test-reporter=spec \
//   apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  RELEASE_CHANNELS,
  RELEASE_CHANNEL_PLAN,
  RELEASE_PROVENANCE_LIMITS,
  ReleaseProvenanceError,
  createReleaseProvenanceEvaluator,
  evaluateReleaseProvenance,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import {
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
  mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';
import { buildReleaseProvenanceResponse } from '../src/releaseRoute.js';
import { CHANNELS, channelPlan } from '../../../scripts/v64-package-helpers.mjs';
import { UPDATE_CENTER_CHANNELS } from '../src/updateCenter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const EVALUATOR_FILE = resolve(REPO_ROOT, 'packages/shall-product/src/releaseProvenance.js');
const ADAPTER_FILE = resolve(REPO_ROOT, 'apps/local-runtime/src/releaseProvenanceAdapter.js');
const ROUTE_FILE = resolve(REPO_ROOT, 'apps/local-runtime/src/releaseRoute.js');

const BASE_COMMIT = '7c7af8c2a55d61b1181656cc86993a0de552e1e5';
const FIX_COMMIT = 'f554281b01dbb3190b0535ff7600f829a2787b0b';
const PRE_FIX_COMMIT = '5ff0e8eef2f505a790afccfcfed7eb75502b310d';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const COMMIT = 'c'.repeat(40);
const COMMIT_B = 'd'.repeat(40);
const ARTIFACT = '5'.repeat(64);
const ARTIFACT_B = '6'.repeat(64);
const MANIFEST = '7'.repeat(64);
const MANIFEST_B = '8'.repeat(64);
const VERSION = '4.2.0';
const BUILD = '420';
const MIGRATION = '0071_v8_marketplace_favorites_collections.sql';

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

// One synthetic team/signer, consistent across every record. A single team
// identity is a signing fact, not a channel: all three channels may use it.
const TEAM = 'W544-TEAM-BETA';
const SIGNER = 'W544-SIGNER-BETA';
const SIGNED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: true, verified: true,
  teamIdentifier: TEAM, signerId: SIGNER,
});

function record(placement, overrides = {}) {
  return {
    version: VERSION,
    build: BUILD,
    commit: COMMIT,
    channel: placement.channel,
    artifactSha256: ARTIFACT,
    packageManifest: { sha256: MANIFEST },
    databaseMigrationVersion: MIGRATION,
    effectiveFlags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    signing: { ...SIGNED },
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
  const make = () => record(placement);
  return {
    now: NOW,
    installed: make(),
    running: make(),
    available: make(),
    tested: make(),
    testReceipt: {
      id: `w544-synthetic-receipt-${placement.channel}-${BUILD}`,
      testedAt: new Date(NOW - 3_600_000).toISOString(),
      outcome: 'passed',
      candidate: make(),
    },
    dockPin: { pinnedExecutablePath: placement.executablePath, pinnedBundleId: placement.bundleId },
  };
}

const recordsOf = (input) => [
  input.installed, input.running, input.available, input.tested, input.testReceipt.candidate,
];

function overrideAll(input, patch) {
  for (const entry of recordsOf(input)) patch(entry);
  return input;
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const findingCodes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);
const allFindingCodes = (report) => [...new Set(
  report.checks.flatMap((entry) => entry.findings.map((finding) => finding.code)),
)];

// ---------------------------------------------------------------------------
// 1. Three distinct plans; stable/development bind to the real packaging plan
// ---------------------------------------------------------------------------

test('three channel plans are distinct and stable/development still match the V6.4 packaging helpers', () => {
  assert.deepEqual([...RELEASE_CHANNELS], ['stable', 'beta', 'development']);
  assert.deepEqual([...UPDATE_CENTER_CHANNELS], [...RELEASE_CHANNELS],
    'releaseProvenance and the update center accept the same three channels');

  // The packaging helpers are the source of truth for stable/development. They
  // deliberately do not know beta: beta is a declared model, not a package.
  assert.deepEqual(Object.keys(CHANNELS).sort(), ['development', 'stable']);
  assert.equal('beta' in CHANNELS, false);
  assert.equal('beta' in RELEASE_CHANNEL_PLAN, true);

  for (const channel of ['stable', 'development']) {
    const helper = CHANNELS[channel];
    const plan = RELEASE_CHANNEL_PLAN[channel];
    assert.equal(plan.channel, channel);
    assert.equal(plan.appName, helper.appName, `${channel} appName preserved`);
    assert.equal(plan.bundleId, helper.bundleId, `${channel} bundleId preserved`);
    assert.equal(plan.profileName, helper.profileName, `${channel} profileName preserved`);
    assert.equal(plan.port, helper.defaultPort, `${channel} port preserved`);
  }

  assert.deepEqual({ ...RELEASE_CHANNEL_PLAN.beta }, {
    channel: 'beta',
    appName: 'Shall Control Center Beta',
    bundleId: 'com.shall.controlcenter.beta',
    profileName: 'shall-control-center-beta',
    port: 3999,
  });

  for (const field of ['bundleId', 'profileName', 'port']) {
    const values = RELEASE_CHANNELS.map((channel) => RELEASE_CHANNEL_PLAN[channel][field]);
    assert.equal(new Set(values).size, 3, `${field} must be distinct across all three channels`);
  }
  for (const channel of RELEASE_CHANNELS) {
    const port = RELEASE_CHANNEL_PLAN[channel].port;
    assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535, `${channel} port must be valid`);
  }

  assert.ok(Object.isFrozen(RELEASE_CHANNELS));
  assert.ok(Object.isFrozen(RELEASE_CHANNEL_PLAN));
  for (const channel of RELEASE_CHANNELS) assert.ok(Object.isFrozen(RELEASE_CHANNEL_PLAN[channel]));

  assert.throws(() => channelPlan('beta', { build: BUILD }), /unknown channel "beta"/,
    'the V6.4 packaging helpers still refuse beta');
});

// ---------------------------------------------------------------------------
// 2. Complete beta candidate is Verified; full three-channel plan is echoed
// ---------------------------------------------------------------------------

test('a complete beta attestation is Verified, all checks pass and the full channel plan is echoed', () => {
  const report = evaluateReleaseProvenance(inputFor(BETA));

  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.equal(report.exactCandidateMatch, true);
  assert.equal(report.testReceiptVerified, true);
  assert.equal(report.remedies.length, 0);
  assert.deepEqual(report.checks.map((check) => check.status),
    ['Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified', 'Verified']);

  assert.equal(report.candidate.channel, 'beta');
  assert.equal(report.candidate.bundleId, BETA.bundleId);
  assert.equal(report.candidate.profileName, BETA.profileName);
  assert.equal(report.candidate.port, BETA.port);
  for (const role of ['installed', 'running', 'available', 'tested']) {
    assert.equal(report.roles[role].channel, 'beta');
    assert.equal(report.roles[role].identityComplete, true);
  }

  assert.deepEqual(Object.keys(report.policy.channelPlan), ['stable', 'beta', 'development']);
  assert.deepEqual(report.policy.channelPlan, {
    stable: { ...RELEASE_CHANNEL_PLAN.stable },
    beta: { ...RELEASE_CHANNEL_PLAN.beta },
    development: { ...RELEASE_CHANNEL_PLAN.development },
  });
  const channelCheck = checkFor(report, 'channelIsolation');
  assert.equal(channelCheck.status, 'Verified');
  assert.deepEqual(channelCheck.evidence.channelPlan, report.policy.channelPlan);
  assert.deepEqual(Object.keys(channelCheck.evidence.channelPlan), ['stable', 'beta', 'development']);
  for (const role of ['installed', 'running', 'available', 'tested']) {
    assert.equal(channelCheck.evidence.placements[role].channel, 'beta');
  }
  assert.equal('unsupported' in (channelCheck.evidence.placements.installed ?? {}), false);

  assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
  assert.equal(JSON.stringify(report).includes('channel_unsupported'), false);
});

// ---------------------------------------------------------------------------
// 3. Beta upgrade and same-version comparison
// ---------------------------------------------------------------------------

test('beta compare: newer beta is an upgrade Limited for exact-candidate test; same-version different beta artifact is Mismatched', () => {
  const upgrade = inputFor(BETA);
  upgrade.available = record(BETA, {
    version: '4.3.0',
    build: '430',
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
  assert.equal(checkFor(upgradeReport, 'channelIsolation').status, 'Verified');
  assert.equal(upgradeReport.roles.available.channel, 'beta');
  assert.equal(allFindingCodes(upgradeReport).includes('channel_unsupported'), false);

  const sameVersion = inputFor(BETA);
  sameVersion.available = record(BETA, {
    build: '421',
    commit: COMMIT_B,
    artifactSha256: ARTIFACT_B,
    packageManifest: { sha256: MANIFEST_B },
  });
  const sameVersionReport = evaluateReleaseProvenance(sameVersion);
  assert.equal(sameVersionReport.status, 'Mismatched');
  assert.equal(sameVersionReport.verified, false);
  assert.ok(findingCodes(sameVersionReport, 'update').includes('same_version_different_artifact'));
  assert.equal(checkFor(sameVersionReport, 'channelIsolation').status, 'Verified',
    'a same-version beta artifact difference is not a channel failure');
  assert.equal(allFindingCodes(sameVersionReport).includes('channel_unsupported'), false);
});

// ---------------------------------------------------------------------------
// 4. Placement mismatches in both directions
// ---------------------------------------------------------------------------

test('a beta channel claim with stable or development placement is Mismatched with placement findings, never channel_unsupported', () => {
  for (const other of [STABLE, DEVELOPMENT]) {
    const report = evaluateReleaseProvenance(overrideAll(inputFor(BETA), (entry) => {
      entry.bundleId = other.bundleId;
      entry.profileName = other.profileName;
      entry.port = other.port;
      entry.executablePath = other.executablePath;
    }));
    assert.equal(report.status, 'Mismatched', `beta with ${other.channel} placement`);
    assert.equal(report.verified, false);
    assert.equal(report.roles.installed.channel, 'beta', 'the claimed channel is still beta');
    const codes = findingCodes(report, 'channelIsolation');
    for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
      assert.ok(codes.includes(code), `beta with ${other.channel} placement must include ${code}`);
    }
    assert.equal(codes.includes('channel_unsupported'), false);
    assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
  }

  // A single-field placement error is reported precisely: only the port.
  const portOnly = overrideAll(inputFor(BETA), (entry) => { entry.port = STABLE.port; });
  const portReport = evaluateReleaseProvenance(portOnly);
  assert.equal(portReport.status, 'Mismatched');
  assert.deepEqual([...new Set(findingCodes(portReport, 'channelIsolation'))], ['port_channel_mismatch']);

  // And the reverse: a stable claim using beta placement is Mismatched too.
  const stableWithBetaPlacement = overrideAll(inputFor(STABLE), (entry) => {
    entry.bundleId = BETA.bundleId;
    entry.profileName = BETA.profileName;
    entry.port = BETA.port;
    entry.executablePath = BETA.executablePath;
  });
  const reverse = evaluateReleaseProvenance(stableWithBetaPlacement);
  assert.equal(reverse.status, 'Mismatched');
  assert.equal(reverse.verified, false);
  assert.equal(reverse.roles.installed.channel, 'stable');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(findingCodes(reverse, 'channelIsolation').includes(code), `stable with beta placement must include ${code}`);
  }
  assert.equal(allFindingCodes(reverse).includes('channel_unsupported'), false);

  // A beta placement value shared by a record that claims a different channel
  // still raises the existing cross_channel_collision finding (now for beta too).
  const sharedPlacement = inputFor(BETA);
  sharedPlacement.available = record({
    channel: 'stable',
    bundleId: BETA.bundleId,
    profileName: BETA.profileName,
    port: BETA.port,
    executablePath: BETA.executablePath,
  });
  const sharedReport = evaluateReleaseProvenance(sharedPlacement);
  assert.equal(sharedReport.status, 'Mismatched');
  assert.ok(findingCodes(sharedReport, 'channelIsolation').includes('cross_channel_collision'),
    'beta placement values shared across channels must surface as cross_channel_collision');
  assert.ok(findingCodes(sharedReport, 'channelIsolation').includes('bundle_id_channel_mismatch'));
});

// ---------------------------------------------------------------------------
// 5. Cross-channel available candidates, both directions
// ---------------------------------------------------------------------------

test('cross-channel availability over beta is channel_change Mismatched in both directions, not a channel-support failure', () => {
  const pairs = [
    ['beta', BETA, STABLE],
    ['beta', BETA, DEVELOPMENT],
    ['stable', STABLE, BETA],
    ['development', DEVELOPMENT, BETA],
  ];
  for (const [installedChannel, installedPlacement, availablePlacement] of pairs) {
    const input = inputFor(installedPlacement);
    input.available = record(availablePlacement);
    const report = evaluateReleaseProvenance(input);

    assert.equal(report.update.kind, 'channel_change',
      `${installedChannel} -> ${availablePlacement.channel} must be a channel change`);
    assert.equal(report.status, 'Mismatched');
    assert.equal(report.verified, false);
    assert.ok(findingCodes(report, 'update').includes('available_channel_mismatch'));
    assert.equal(checkFor(report, 'channelIsolation').status, 'Verified',
      'each side is placed on its own channel; only the available channel differs');
    assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
    for (const role of ['installed', 'running', 'available', 'tested']) {
      assert.equal(report.roles[role].channel, role === 'available' ? availablePlacement.channel : installedChannel);
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Unknown channels and aliases
// ---------------------------------------------------------------------------

test('unknown channels stay channel_unsupported; beta and the existing stable/development aliases normalize', () => {
  for (const unknown of ['nightly', 'CANARY', 'beta2', 'stable-lts', '']) {
    const input = overrideAll(inputFor(BETA), (entry) => { entry.channel = unknown; });
    const report = evaluateReleaseProvenance(input);
    assert.equal(report.status, 'Mismatched', `unknown channel ${JSON.stringify(unknown)}`);
    assert.equal(report.verified, false);
    assert.ok(findingCodes(report, 'channelIsolation').includes('channel_unsupported'));
    assert.equal(report.roles.installed.channel, null, 'an unsupported channel is not guessed');
  }

  for (const alias of ['beta', 'BETA', ' Beta ', 'beTa\t']) {
    const report = evaluateReleaseProvenance(overrideAll(inputFor(BETA), (entry) => { entry.channel = alias; }));
    assert.equal(report.status, 'Verified', `beta alias ${JSON.stringify(alias)}`);
    assert.equal(report.roles.installed.channel, 'beta');
    assert.equal(report.candidate.channel, 'beta');
    assert.equal(allFindingCodes(report).includes('channel_unsupported'), false);
  }

  // A single alias on one record still normalizes (installed only).
  const singleAlias = inputFor(BETA);
  singleAlias.installed.channel = ' BETA ';
  assert.equal(evaluateReleaseProvenance(singleAlias).status, 'Verified');

  for (const [placement, alias, normalized] of [
    [STABLE, 'Stable', 'stable'],
    [DEVELOPMENT, 'DEVELOPMENT', 'development'],
    [DEVELOPMENT, 'dev', 'development'],
  ]) {
    const report = evaluateReleaseProvenance(overrideAll(inputFor(placement), (entry) => { entry.channel = alias; }));
    assert.equal(report.status, 'Verified', `existing alias ${JSON.stringify(alias)} preserved`);
    assert.equal(report.roles.installed.channel, normalized);
  }
});

// ---------------------------------------------------------------------------
// 7. Policy path collision validation across every channel pair
// ---------------------------------------------------------------------------

test('any plan override that shares bundleId/profileName/port across channels fails closed with invalid-policy', () => {
  const cases = [
    { label: 'beta port = stable port', input: 'beta', channelPlan: { beta: { port: STABLE.port } }, field: 'port', channels: ['stable', 'beta'] },
    { label: 'beta port = development port', input: 'beta', channelPlan: { beta: { port: DEVELOPMENT.port } }, field: 'port', channels: ['beta', 'development'] },
    { label: 'beta bundleId = stable bundleId', input: 'beta', channelPlan: { beta: { bundleId: STABLE.bundleId } }, field: 'bundleId', channels: ['stable', 'beta'] },
    { label: 'beta profileName = development profileName', input: 'beta', channelPlan: { beta: { profileName: DEVELOPMENT.profileName } }, field: 'profileName', channels: ['beta', 'development'] },
    { label: 'stable bundleId = beta bundleId (case/space-insensitive)', input: 'beta', channelPlan: { stable: { bundleId: '  COM.SHALL.CONTROLCENTER.BETA  ' } }, field: 'bundleId', channels: ['stable', 'beta'] },
    { label: 'beta profileName = stable profileName (case-insensitive)', input: 'beta', channelPlan: { beta: { profileName: ' SHALL-CONTROL-CENTER ' } }, field: 'profileName', channels: ['stable', 'beta'] },
    // Unused channels: validation must happen at policy time regardless of records.
    { label: 'development port = beta default port, stable-only records', input: 'stable', channelPlan: { development: { port: BETA.port } }, field: 'port', channels: ['development', 'beta'] },
    { label: 'stable port = development default port, beta-only records', input: 'beta', channelPlan: { stable: { port: DEVELOPMENT.port } }, field: 'port', channels: ['stable', 'development'] },
  ];

  for (const entry of cases) {
    const input = inputFor(entry.input === 'stable' ? STABLE : BETA);
    input.policy = { channelPlan: entry.channelPlan };
    assert.throws(
      () => evaluateReleaseProvenance(input),
      (error) => error instanceof ReleaseProvenanceError
        && error.code === 'release-provenance/invalid-policy'
        && error.message.includes(entry.field)
        && entry.channels.every((channel) => error.message.includes(channel)),
      `expected invalid-policy collision: ${entry.label}`,
    );
  }

  // Invalid policy shapes fail closed with the same stable code.
  for (const channelPlan of [
    { nightly: { port: 4100 } },
    { beta: null },
    { beta: { port: '3999' } },
    { beta: { port: 70000 } },
    { beta: { owner: 'not-a-plan-field' } },
  ]) {
    assert.throws(
      () => evaluateReleaseProvenance({ ...inputFor(BETA), policy: { channelPlan } }),
      (error) => error?.code === 'release-provenance/invalid-policy',
      `invalid plan shape ${JSON.stringify(channelPlan)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 8. Distinct overrides still evaluate and are echoed
// ---------------------------------------------------------------------------

test('distinct channel plan overrides still evaluate and are echoed in policy and channel evidence', () => {
  const customBeta = { bundleId: 'com.w544.beta', profileName: 'w544-beta-profile', port: 4199 };
  const input = inputFor(BETA);
  overrideAll(input, (entry) => {
    entry.bundleId = customBeta.bundleId;
    entry.profileName = customBeta.profileName;
    entry.port = customBeta.port;
  });
  input.dockPin = { pinnedExecutablePath: BETA.executablePath, pinnedBundleId: customBeta.bundleId };
  input.policy = {
    channelPlan: {
      stable: { appName: 'W544 Stable', port: 4195 },
      development: { port: 4196 },
      beta: customBeta,
    },
  };

  const report = evaluateReleaseProvenance(input);
  assert.equal(report.status, 'Verified');
  assert.equal(report.verified, true);
  assert.deepEqual(report.policy.channelPlan, {
    stable: {
      channel: 'stable', appName: 'W544 Stable',
      bundleId: RELEASE_CHANNEL_PLAN.stable.bundleId,
      profileName: RELEASE_CHANNEL_PLAN.stable.profileName, port: 4195,
    },
    beta: {
      channel: 'beta', appName: RELEASE_CHANNEL_PLAN.beta.appName,
      bundleId: customBeta.bundleId, profileName: customBeta.profileName, port: customBeta.port,
    },
    development: {
      channel: 'development', appName: RELEASE_CHANNEL_PLAN.development.appName,
      bundleId: RELEASE_CHANNEL_PLAN.development.bundleId,
      profileName: RELEASE_CHANNEL_PLAN.development.profileName, port: 4196,
    },
  });
  const channelCheck = checkFor(report, 'channelIsolation');
  assert.deepEqual(channelCheck.evidence.channelPlan, report.policy.channelPlan);
  assert.equal(channelCheck.evidence.placements.installed.bundleId, customBeta.bundleId);
  assert.equal(channelCheck.evidence.placements.installed.port, customBeta.port);

  // Swapping stable/development ports is still distinct and must not be rejected.
  const swapped = inputFor(STABLE);
  overrideAll(swapped, (entry) => { entry.port = DEVELOPMENT.port; });
  swapped.policy = { channelPlan: { stable: { port: DEVELOPMENT.port }, development: { port: STABLE.port } } };
  assert.equal(evaluateReleaseProvenance(swapped).status, 'Verified');

  // A distinct policy passed through the evaluator factory also evaluates.
  const rest = inputFor(BETA);
  overrideAll(rest, (entry) => {
    entry.bundleId = customBeta.bundleId;
    entry.profileName = customBeta.profileName;
    entry.port = customBeta.port;
  });
  rest.dockPin = { pinnedExecutablePath: BETA.executablePath, pinnedBundleId: customBeta.bundleId };
  delete rest.now;
  delete rest.policy;
  const evaluator = createReleaseProvenanceEvaluator({ clock: () => NOW, policy: input.policy });
  const viaFactory = evaluator.evaluate(rest);
  assert.equal(viaFactory.status, 'Verified');
  assert.equal(viaFactory.policy.channelPlan.beta.port, customBeta.port);

  const { now: _now, ...factoryRest } = inputFor(BETA);
  const colliding = createReleaseProvenanceEvaluator({
    clock: () => NOW,
    policy: { channelPlan: { beta: { port: STABLE.port } } },
  });
  assert.throws(() => colliding.evaluate(factoryRest),
    (error) => error?.code === 'release-provenance/invalid-policy' && /port/.test(error.message));
});

// ---------------------------------------------------------------------------
// 9. Single-team identity is still respected for beta
// ---------------------------------------------------------------------------

test('a consistent single team/signer identity is still respected for beta; a different team or a wrong allowlist is Mismatched', () => {
  const consistent = evaluateReleaseProvenance(inputFor(BETA));
  assert.equal(consistent.status, 'Verified');
  assert.equal(consistent.candidate.signing.teamIdentifier, TEAM);
  assert.equal(consistent.candidate.signing.signerId, SIGNER);

  // The same team is a signing identity, not a channel one: stable accepts it too.
  assert.equal(evaluateReleaseProvenance(inputFor(STABLE)).status, 'Verified');

  const trusted = inputFor(BETA);
  trusted.policy = { trustedTeamIdentifiers: [TEAM], trustedSignerIds: [SIGNER] };
  assert.equal(evaluateReleaseProvenance(trusted).status, 'Verified');

  const wrongTeam = inputFor(BETA);
  wrongTeam.policy = { trustedTeamIdentifiers: ['W544-OTHER-TEAM'] };
  const wrongTeamReport = evaluateReleaseProvenance(wrongTeam);
  assert.equal(wrongTeamReport.status, 'Mismatched');
  assert.equal(wrongTeamReport.verified, false);
  assert.ok(findingCodes(wrongTeamReport, 'signing').includes('signing_team_untrusted'));
  assert.equal(allFindingCodes(wrongTeamReport).includes('channel_unsupported'), false);

  const differentRunningTeam = inputFor(BETA);
  differentRunningTeam.running.signing = { ...differentRunningTeam.running.signing, teamIdentifier: 'W544-OTHER-TEAM' };
  const diffReport = evaluateReleaseProvenance(differentRunningTeam);
  assert.equal(diffReport.status, 'Mismatched');
  assert.equal(diffReport.verified, false);
  assert.ok(findingCodes(diffReport, 'identity').includes('installed_running_mismatch'));
  assert.ok(checkFor(diffReport, 'identity').findings
    .some((finding) => finding.code === 'installed_running_mismatch'
      && Array.isArray(finding.fields) && finding.fields.includes('signing')));
  assert.equal(checkFor(diffReport, 'channelIsolation').status, 'Verified');
  assert.equal(allFindingCodes(diffReport).includes('channel_unsupported'), false);
});

// ---------------------------------------------------------------------------
// 10. Beta does not bypass the signing or receipt gates
// ---------------------------------------------------------------------------

test('beta does not bypass gates: ad-hoc signed beta is Limited and a failed beta receipt is Blocked', () => {
  const adHoc = inputFor(BETA);
  overrideAll(adHoc, (entry) => {
    entry.signing = { kind: 'ad-hoc', developerId: false, notarized: false, verified: true };
  });
  const adHocReport = evaluateReleaseProvenance(adHoc);
  assert.equal(adHocReport.status, 'Limited');
  assert.equal(adHocReport.verified, false);
  assert.ok(findingCodes(adHocReport, 'signing').includes('signing_ad_hoc'));
  assert.equal(checkFor(adHocReport, 'channelIsolation').status, 'Verified');
  assert.equal(allFindingCodes(adHocReport).includes('channel_unsupported'), false);

  const failed = inputFor(BETA);
  failed.testReceipt.outcome = 'failed';
  const failedReport = evaluateReleaseProvenance(failed);
  assert.equal(failedReport.status, 'Blocked');
  assert.equal(failedReport.verified, false);
  assert.ok(findingCodes(failedReport, 'testReceipt').includes('test_receipt_failed'));
  assert.equal(checkFor(failedReport, 'channelIsolation').status, 'Verified');
  assert.equal(allFindingCodes(failedReport).includes('channel_unsupported'), false);
});

// ---------------------------------------------------------------------------
// 11. Real adapter: complete beta observations map and evaluate Verified
// ---------------------------------------------------------------------------

function betaObservations() {
  const packageInfo = {
    schema: 1,
    product: 'Shall Control Center Beta',
    channel: 'beta',
    appName: 'Shall Control Center Beta',
    bundleId: BETA.bundleId,
    version: VERSION,
    build: BUILD,
    profileName: BETA.profileName,
    port: BETA.port,
    sourceCommit: COMMIT,
    sourceBranch: 'main',
    sourceTrackedDirty: false,
    staging: false,
    signing: 'developer-id',
    developerId: true,
    notarized: true,
    codesignVerified: true,
    teamIdentifier: TEAM,
    signerId: SIGNER,
  };
  const packageManifest = {
    schema: 1,
    generator: 'scripts/package-macos-dmg.sh',
    generatedAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    channel: 'beta',
    appName: 'Shall Control Center Beta',
    bundleId: BETA.bundleId,
    version: VERSION,
    build: BUILD,
    port: BETA.port,
    profileName: BETA.profileName,
    signing: { mode: 'developer-id', developerId: true, notarized: true, teamIdentifier: TEAM, signerId: SIGNER },
    stagingOnly: false,
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    verification: { codesignVerified: true },
    dmg: { file: 'Shall-Control-Center-4.2.0.dmg', sha256: ARTIFACT, size: 1234 },
  };
  return {
    capturedAt: NOW_ISO,
    runtimeKind: 'packaged',
    help: { packaged: true },
    runtime: { packageJsonVersion: VERSION, cliVersion: VERSION },
    health: { status: 'ok', app: 'Shall Control Center Beta', version: VERSION, time: NOW_ISO },
    diagnostics: {
      capturedAt: NOW_ISO,
      runtimeVersion: { observedRuntime: VERSION, observedPackage: VERSION },
      database: { migrations: 70, migrationHead: '0071_v8_marketplace_favorites_collections' },
    },
    readiness: {
      evaluatedAt: NOW_ISO,
      flags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    },
    packageInfo,
    packageManifest,
    packageManifestSha256: MANIFEST,
    artifact: { sha256: ARTIFACT },
    channelSettings: {
      channel: 'beta',
      bundleId: BETA.bundleId,
      profileName: BETA.profileName,
      port: BETA.port,
    },
    executablePath: BETA.executablePath,
  };
}

function adapterAttestations(installed) {
  return {
    tested: { ...installed },
    available: { ...installed },
    testReceipt: {
      id: 'w544-adapter-receipt-beta-1',
      testedAt: NOW_ISO,
      outcome: 'passed',
      candidate: { ...installed },
    },
    dockPin: {
      pinnedExecutablePath: installed.executablePath,
      pinnedBundleId: installed.bundleId,
    },
  };
}

test('adapter: complete beta packaged observations map to beta placement and evaluate Verified', () => {
  const observations = betaObservations();
  const mapped = mapReleaseProvenanceInput(observations, { now: NOW });

  assert.equal(mapped.runtimeKind, 'packaged');
  assert.deepEqual(mapped.contradictions, []);
  assert.equal(mapped.input.installed.channel, 'beta');
  assert.equal(mapped.input.installed.bundleId, BETA.bundleId);
  assert.equal(mapped.input.installed.profileName, BETA.profileName);
  assert.equal(mapped.input.installed.port, BETA.port);
  assert.deepEqual(mapped.missing.records, ['available', 'tested', 'testReceipt']);
  assert.equal(mapped.missing.fields.installed, undefined);

  const full = betaObservations();
  full.attestations = adapterAttestations(mapped.input.installed);
  const ev = evaluateReleaseProvenanceFromObservations(full, { now: NOW });

  assert.equal(ev.status, 'Verified');
  assert.equal(ev.verified, true);
  assert.deepEqual(ev.contradictions, []);
  assert.equal(ev.report.status, 'Verified');
  assert.equal(ev.report.roles.installed.channel, 'beta');
  assert.equal(ev.report.candidate.channel, 'beta');
  assert.equal(ev.report.candidate.bundleId, BETA.bundleId);

  const channelCheck = checkFor(ev.report, 'channelIsolation');
  assert.equal(channelCheck.status, 'Verified');
  assert.deepEqual(channelCheck.evidence.channelPlan, ev.report.policy.channelPlan);
  assert.equal(channelCheck.evidence.channelPlan.beta.bundleId, BETA.bundleId);
  assert.equal(channelCheck.evidence.channelPlan.beta.profileName, BETA.profileName);
  assert.equal(channelCheck.evidence.channelPlan.beta.port, BETA.port);
  assert.equal(channelCheck.evidence.placements.installed.channel, 'beta');
  assert.equal(allFindingCodes(ev.report).includes('channel_unsupported'), false);

  // A colliding policy is rejected through the adapter evaluation path too
  // (mapReleaseProvenanceInput only maps; evaluateReleaseProvenanceFromObservations
  // normalizes the policy and must fail closed).
  assert.throws(
    () => evaluateReleaseProvenanceFromObservations(betaObservations(), {
      now: NOW, policy: { channelPlan: { beta: { port: STABLE.port } } },
    }),
    (error) => error?.code === 'release-provenance/invalid-policy' && /port/.test(error.message),
  );
});

test('adapter: beta packageInfo with stable channelSettings placement is Mismatched with placement findings, not channel_unsupported', () => {
  const wrong = betaObservations();
  wrong.channelSettings = {
    channel: 'stable',
    bundleId: STABLE.bundleId,
    profileName: STABLE.profileName,
    port: STABLE.port,
  };
  const mapped = mapReleaseProvenanceInput(wrong, { now: NOW });
  assert.equal(mapped.input.installed.channel, 'beta');
  assert.equal(mapped.input.installed.bundleId, STABLE.bundleId,
    'channelSettings is the caller placement, so the contradiction is visible');
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'channel_settings_channel_mismatch'));
  assert.equal(mapped.input.installed.channel, 'beta');

  wrong.attestations = adapterAttestations(mapped.input.installed);
  const ev = evaluateReleaseProvenanceFromObservations(wrong, { now: NOW });
  assert.equal(ev.status, 'Mismatched');
  assert.equal(ev.verified, false);
  assert.equal(ev.report.status, 'Mismatched');
  assert.equal(ev.report.roles.installed.channel, 'beta');
  const codes = findingCodes(ev.report, 'channelIsolation');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(codes.includes(code), `adapter beta/stable placement must include ${code}`);
  }
  assert.equal(codes.includes('channel_unsupported'), false);
  assert.equal(allFindingCodes(ev.report).includes('channel_unsupported'), false);
  assert.ok(ev.contradictions.some((entry) => entry.code === 'channel_settings_channel_mismatch'));
});

// ---------------------------------------------------------------------------
// 12. Honest limits: declaration-only beta, unsigned runtime-build-info observation, no beta build
// ---------------------------------------------------------------------------

test('honest limits: beta is declaration-only, packaging helpers emit no beta, the runtime-build-info observation is unsigned, and the runtime route takes no channel/build/commit from request or health claims', (t) => {
  const limits = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.match(limits, /declared channel model only/);
  assert.match(limits, /do not yet build a beta artifact/);
  assert.equal(/no runtime route observes its own build, commit, channel or artifact hash/i.test(limits), false);
  assert.match(limits, /server-owned runtime-build-info observation/i);
  assert.match(limits, /unsigned declaration only/i);
  assert.match(limits, /W378-G4 open/);

  const adapterLimits = RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' ');
  assert.match(adapterLimits, /stable\|beta\|development/);
  assert.match(adapterLimits, /observes build\/commit\/channel\/artifact identity ONLY from a server-owned runtime build info/);
  assert.match(adapterLimits, /never verifies the artifact bytes, signing or install/);
  assert.match(adapterLimits, /W378-G4 remains open/);
  assert.equal(adapterLimits.includes('beta channel claim is Mismatched'), false,
    'the old beta-unsupported limitation text is gone');

  // Adapter carries no hard-coded beta channel plan: beta can only come from
  // caller observations/attestations, never from the adapter itself.
  const adapterSource = readFileSync(ADAPTER_FILE, 'utf8');
  assert.equal(adapterSource.includes('com.shall.controlcenter.beta'), false);
  assert.equal(/\b3999\b/.test(adapterSource), false);

  // Runtime route never reads a channel: its health projection keeps only
  // status/app/version, so a disguised beta channel claim cannot become an
  // observed identity and is still listed as missing.
  const routeSource = readFileSync(ROUTE_FILE, 'utf8');
  assert.equal(/\bbeta\b/i.test(routeSource), false, 'the runtime route names no channel');
  assert.equal(/com\.shall\.controlcenter\./.test(routeSource), false, 'no channel identity constants in the route');

  const dir = mkdtempSync(join(tmpdir(), 'w544-route-observe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const response = buildReleaseProvenanceResponse({
    now: NOW_ISO,
    runtimeRoot: dir,
    runtimeVersion: '0.1.0',
    packageVersion: '0.1.0',
    health: () => ({
      status: 'ok',
      app: 'Shall Control Center Beta',
      version: '0.1.0',
      time: NOW_ISO,
      // A caller-supplied disguise: the route projects health to status/app/version.
      channel: 'beta',
      build: '777',
      commit: COMMIT,
      artifactSha256: ARTIFACT,
      bundleId: BETA.bundleId,
      profileName: BETA.profileName,
      port: BETA.port,
    }),
    databaseReadiness: () => ({ ready: true, migrations: [] }),
  });
  assert.equal(response.status, 'Unknown');
  assert.equal(response.verified, false);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256']) {
    assert.ok((response.missing.fields.running ?? []).includes(field),
      `health claims must not satisfy running.${field}`);
  }
  assert.equal(JSON.stringify(response).includes(BETA.bundleId), false);
  assert.equal(JSON.stringify(response).includes(String(BETA.port)), false);
  assert.equal(checkFor(response.report, 'channelIsolation').status, 'Unknown');

  // A source checkout cannot observe a packaged channel/build/commit/artifact.
  const sourceObservations = collectReleaseProvenanceObservations({ now: NOW });
  assert.equal(sourceObservations.runtimeKind, 'source-checkout');
  assert.equal(sourceObservations.packageInfo, null);
  assert.equal(sourceObservations.packageManifest, null);
  const sourceMapped = mapReleaseProvenanceInput(sourceObservations, { now: NOW });
  assert.deepEqual(sourceMapped.input, { now: NOW_ISO });
  const sourceEv = evaluateReleaseProvenanceFromObservations(sourceObservations, { now: NOW });
  assert.equal(sourceEv.status, 'Unknown');
  assert.equal(sourceEv.verified, false);
});

// ---------------------------------------------------------------------------
// 13. Pre-fix sensitivity against the unfixed 5ff0e8ee parent
// ---------------------------------------------------------------------------

test('pre-fix sensitivity: unfixed 5ff0e8ee rejects beta as channel_unsupported and silently accepts a colliding plan; fixed evaluator does not', async (t) => {
  const git = (args) => execFileSync('git', args, {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(git(['cat-file', '-t', FIX_COMMIT]).trim(), 'commit');
  assert.equal(git(['rev-parse', `${FIX_COMMIT}^`]).trim(), PRE_FIX_COMMIT);
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', BASE_COMMIT, 'HEAD']));
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', FIX_COMMIT, 'HEAD']));

  const oldSource = git(['show', `${PRE_FIX_COMMIT}:packages/shall-product/src/releaseProvenance.js`]);
  const currentSource = readFileSync(EVALUATOR_FILE, 'utf8');
  assert.match(oldSource, /export const RELEASE_CHANNELS = Object\.freeze\(\['stable', 'development'\]\);/);
  assert.equal(oldSource.includes("key === 'beta'"), false, 'pre-fix normalizeChannel does not know beta');
  assert.match(currentSource, /export const RELEASE_CHANNELS = Object\.freeze\(\['stable', 'beta', 'development'\]\);/);
  assert.equal(currentSource.includes("key === 'beta'"), true);

  const dir = mkdtempSync(join(tmpdir(), 'w544-prefix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const oldModulePath = join(dir, 'releaseProvenance-pre-fix.mjs');
  writeFileSync(oldModulePath, oldSource);
  const old = await import(pathToFileURL(oldModulePath).href);

  assert.deepEqual([...old.RELEASE_CHANNELS], ['stable', 'development']);
  assert.deepEqual(Object.keys(old.RELEASE_CHANNEL_PLAN), ['stable', 'development']);
  assert.equal(old.RELEASE_CHANNEL_PLAN.beta, undefined);

  // Old baseline still verifies stable; old beta is rejected as unsupported.
  assert.equal(old.evaluateReleaseProvenance(inputFor(STABLE)).status, 'Verified');
  const oldBeta = old.evaluateReleaseProvenance(inputFor(BETA));
  assert.equal(oldBeta.status, 'Mismatched');
  assert.equal(oldBeta.verified, false);
  assert.ok(findingCodes(oldBeta, 'channelIsolation').includes('channel_unsupported'));
  assert.equal(oldBeta.roles.installed.channel, null);

  const fixedBeta = evaluateReleaseProvenance(inputFor(BETA));
  assert.equal(fixedBeta.status, 'Verified');
  assert.equal(fixedBeta.verified, true);
  assert.equal(allFindingCodes(fixedBeta).includes('channel_unsupported'), false);

  // Old policy validation silently accepts a colliding development port (an
  // unused channel, so the stable-only records still evaluate Verified). The
  // fixed evaluator rejects the same policy immediately.
  const oldCollisionInput = inputFor(STABLE);
  oldCollisionInput.policy = { channelPlan: { development: { port: STABLE.port } } };
  const oldCollision = old.evaluateReleaseProvenance(oldCollisionInput);
  assert.equal(oldCollision.status, 'Verified');
  assert.equal(oldCollision.verified, true);
  assert.equal(allFindingCodes(oldCollision).length, 0);

  const fixedCollisionInput = inputFor(STABLE);
  fixedCollisionInput.policy = { channelPlan: { development: { port: STABLE.port } } };
  assert.throws(
    () => evaluateReleaseProvenance(fixedCollisionInput),
    (error) => error instanceof ReleaseProvenanceError
      && error.code === 'release-provenance/invalid-policy'
      && /port/.test(error.message)
      && error.message.includes('stable')
      && error.message.includes('development'),
  );

  t.diagnostic('pre-fix 5ff0e8ee: beta Mismatched/channel_unsupported; colliding development port Verified. fixed: beta Verified; colliding port release-provenance/invalid-policy.');
});
