// SW-556 / P0-10 / W378-G4 phase 2 — release build observation lows (W554-F1, W554-F2).
//
// Fixes under test:
//   - W554-F1: the adapter build-info packageManifest claim comparison now
//     compares only the overlapping whitelisted claim fields
//     (schema/version/build/channel/bundleId/profileName/port). A realistic
//     manifest that also carries source/signing claims no longer produces a
//     false package_manifest_disagreement; a genuine conflicting overlapping
//     claim still becomes package_manifest_disagreement and Mismatched.
//   - W554-F2: RELEASE_PROVENANCE_LIMITS now states that a server-owned
//     runtime-build-info observation is possible but is an unsigned
//     declaration without producer or real artifact/build verification, and
//     that W378-G4 stays open/partial.
//
// All fixtures are synthetic temp files. No real app bundle, signing tool,
// network, database or owner data is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildHelpPayloadInto } from '../../../scripts/build-help-bundle.mjs';
import { RELEASE_PROVENANCE_LIMITS } from '../../../packages/shall-product/src/releaseProvenance.js';
import {
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
  mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';
import {
  RUNTIME_BUILD_INFO_FILE_NAME,
  RUNTIME_BUILD_INFO_SCHEMA,
} from '../src/runtimeBuildInfo.js';

const NOW = '2026-12-23T14:00:00.000Z';
const VERSION = '8.6.1';
const BUILD = '861';
const COMMIT = 'd'.repeat(40);
const OTHER_COMMIT = 'e'.repeat(40);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const ARTIFACT = sha256('w556-lows-artifact');
const BUILD_TIME = '2026-12-23T12:30:00.000+04:00';

const PLAN = Object.freeze({
  appName: 'Shall Control Center Beta',
  bundleId: 'com.shall.controlcenter.beta',
  profileName: 'shall-control-center-beta',
  port: 3999,
});

// The whitelisted claim fields a runtime-build-info packageManifest may echo
// (runtimeBuildInfo.js normaliseManifestClaims). signing/source are NOT part
// of this whitelist although the adapter's manifest projection carries them.
const CLAIM_FIELDS = Object.freeze([
  'schema', 'version', 'build', 'channel', 'bundleId', 'profileName', 'port',
]);

const DEFAULT_CLAIMS = Object.freeze({
  schema: 1,
  version: VERSION,
  build: BUILD,
  channel: 'beta',
  bundleId: PLAN.bundleId,
  profileName: PLAN.profileName,
  port: PLAN.port,
});

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function buildInfo(manifestSha, overrides = {}) {
  return {
    schema: RUNTIME_BUILD_INFO_SCHEMA,
    version: VERSION,
    build: BUILD,
    commit: COMMIT,
    channel: 'beta',
    artifactSha256: ARTIFACT,
    packageManifestSha256: manifestSha,
    buildTime: BUILD_TIME,
    appName: PLAN.appName,
    bundleId: PLAN.bundleId,
    profileName: PLAN.profileName,
    port: PLAN.port,
    sourceTrackedDirty: false,
    packageManifest: { ...DEFAULT_CLAIMS },
    ...overrides,
  };
}

// Real help payload bytes are built once from repo sources; each packaged
// fixture copies them so the adapter recognises the layout as packaged.
const HELP_TEMPLATE = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w556-lows-help-'));
  process.on('exit', () => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  buildHelpPayloadInto(dir);
  return dir;
})();

/**
 * Synthetic packaged layout carrying a realistic manifest (with source,
 * signing and dmg claims) plus a build-info that echoes the same whitelisted
 * packageManifest claims.
 */
function packagedFixture(t, options = {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'w556-lows-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const resources = path.join(base, `${PLAN.appName}.app`, 'Contents', 'Resources');
  const runtimeRoot = path.join(resources, 'runtime');
  mkdirSync(path.join(runtimeRoot, 'scripts'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'help'), path.join(runtimeRoot, 'help'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'docs'), path.join(runtimeRoot, 'docs'), { recursive: true });
  writeJson(path.join(runtimeRoot, 'package.json'), {
    name: 'shall-control-center', version: VERSION,
  });
  writeFileSync(
    path.join(runtimeRoot, 'scripts', 'shall.mjs'),
    `export const VERSION = '${VERSION}';\n`,
    'utf8',
  );

  writeJson(path.join(resources, 'package-info.json'), {
    schema: 1,
    product: PLAN.appName,
    channel: 'beta',
    appName: PLAN.appName,
    bundleId: PLAN.bundleId,
    version: VERSION,
    build: BUILD,
    profileName: PLAN.profileName,
    port: PLAN.port,
    sourceCommit: COMMIT,
    sourceBranch: 'main',
    sourceTrackedDirty: false,
    staging: false,
    signing: 'ad-hoc',
    notarized: false,
    developerId: false,
  });

  const manifest = {
    schema: 1,
    generator: 'w556-lows-fixture',
    generatedAt: '2026-12-23T07:00:00.000Z',
    channel: 'beta',
    appName: PLAN.appName,
    bundleId: PLAN.bundleId,
    version: VERSION,
    build: BUILD,
    port: PLAN.port,
    profileName: PLAN.profileName,
    stagingOnly: false,
    signing: { mode: 'ad-hoc', developerId: false, notarized: false },
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    dmg: { file: 'synthetic.dmg', size: 4321, sha256: ARTIFACT },
    ...(options.manifestExtra ?? {}),
  };
  const manifestPath = path.join(base, 'package-manifest.json');
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, manifestText, 'utf8');
  const manifestSha = sha256(manifestText);

  if (options.buildInfoFile === true) {
    writeJson(
      path.join(runtimeRoot, RUNTIME_BUILD_INFO_FILE_NAME),
      buildInfo(manifestSha, options.buildInfo ?? {}),
    );
  }
  return { base, runtimeRoot, manifestPath, manifestSha, manifest };
}

function observationsFor(fx, buildInfoOverrides = {}) {
  return collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
    runtimeBuildInfo: buildInfo(fx.manifestSha, buildInfoOverrides),
  });
}

function codesOf(evaluation) {
  return evaluation.contradictions.map((entry) => entry.code);
}

// ---------------------------------------------------------------------------
// 1. W554-F1 — a matching realistic manifest no longer contradicts build-info
// ---------------------------------------------------------------------------

test('W554-F1 fixed: a realistic manifest (with source/signing claims) and a build-info echoing the same whitelisted claims have no package_manifest_disagreement and stay Unknown', (t) => {
  const fx = packagedFixture(t);
  const obs = observationsFor(fx);

  assert.ok(obs.runtimeBuildInfo.packageManifest, 'the build-info claim echo survives the whitelist');
  assert.deepEqual(
    Object.keys(obs.runtimeBuildInfo.packageManifest).sort(),
    [...CLAIM_FIELDS].sort(),
    'build-info packageManifest carries only the whitelisted claim fields',
  );
  assert.equal('signing' in obs.runtimeBuildInfo.packageManifest, false);
  assert.equal('source' in obs.runtimeBuildInfo.packageManifest, false);

  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  assert.deepEqual(mapped.contradictions, [], 'no adapter contradiction for the matching realistic fixture');
  assert.equal(
    mapped.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'), false,
    'W554-F1: source/signing in the manifest must not be a false package_manifest_disagreement',
  );

  const evaluation = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.equal(evaluation.status, 'Unknown');
  assert.equal(evaluation.verified, false);
  assert.deepEqual(evaluation.contradictions, []);

  // The comparison fix must not strip the manifest's own signing/source
  // claims: the mapped candidate still carries them for the evaluator.
  const claims = mapped.input.installed.packageManifest;
  assert.equal(claims.signing.kind, 'ad-hoc');
  assert.equal(claims.signing.developerId, false);
  assert.equal(claims.signing.notarized, false);
  assert.equal(claims.source.commit, COMMIT);
  assert.equal(claims.source.trackedDirty, false);
});

test('W554-F1 fixed: a build-info file observation (not only the createApp option) with matching claims is also contradiction-free', (t) => {
  const fx = packagedFixture(t, { buildInfoFile: true });
  const obs = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
  });
  assert.equal(obs.runtimeBuildInfo.source, 'runtime-root-file');
  const evaluation = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.deepEqual(evaluation.contradictions, []);
  assert.equal(evaluation.status, 'Unknown');
  assert.equal(evaluation.verified, false);
});

// ---------------------------------------------------------------------------
// 2. W554-F1 — genuine conflicts on overlapping whitelisted claims persist
// ---------------------------------------------------------------------------

test('W554-F1 fixed: every conflicting overlapping whitelisted claim still yields package_manifest_disagreement, Mismatched and verified false', (t) => {
  const fx = packagedFixture(t);
  const clean = evaluateReleaseProvenanceFromObservations(observationsFor(fx), { now: NOW });
  assert.equal(clean.status, 'Unknown', 'the clean baseline is Unknown, so Mismatched below is driven by the conflict');

  const conflicts = {
    schema: 2,
    version: '8.6.2',
    build: '999',
    channel: 'stable',
    bundleId: 'com.shall.controlcenter.other',
    profileName: 'shall-control-center-other',
    port: 4000,
  };
  assert.deepEqual(Object.keys(conflicts).sort(), [...CLAIM_FIELDS].sort(), 'one conflict per whitelisted claim field');

  for (const [field, value] of Object.entries(conflicts)) {
    const evaluation = evaluateReleaseProvenanceFromObservations(
      observationsFor(fx, { packageManifest: { ...DEFAULT_CLAIMS, [field]: value } }),
      { now: NOW },
    );
    assert.ok(
      codesOf(evaluation).includes('package_manifest_disagreement'),
      `conflicting ${field} must still yield package_manifest_disagreement: ${codesOf(evaluation).join(',')}`,
    );
    assert.equal(evaluation.status, 'Mismatched', `conflicting ${field} must stay Mismatched`);
    assert.equal(evaluation.verified, false, `conflicting ${field} can never be Verified`);
  }
});

test('W554-F1 fixed: comparison is limited to claim fields declared on both sides (a partial matching echo is accepted, a conflicting overlap is not)', (t) => {
  const fx = packagedFixture(t);

  for (const partial of [
    { version: VERSION },
    { build: BUILD, channel: 'beta' },
    { schema: 1, port: PLAN.port },
  ]) {
    const evaluation = evaluateReleaseProvenanceFromObservations(
      observationsFor(fx, { packageManifest: partial }),
      { now: NOW },
    );
    assert.deepEqual(evaluation.contradictions, [],
      `a partial matching echo ${JSON.stringify(partial)} has no contradiction`);
    assert.equal(evaluation.status, 'Unknown');
    assert.equal(evaluation.verified, false);
  }

  const conflict = evaluateReleaseProvenanceFromObservations(
    observationsFor(fx, { packageManifest: { version: VERSION, port: 4000 } }),
    { now: NOW },
  );
  assert.ok(
    codesOf(conflict).includes('package_manifest_disagreement'),
    'a conflicting overlapping field in a partial echo is still a contradiction',
  );
  assert.equal(conflict.status, 'Mismatched');
  assert.equal(conflict.verified, false);
});

test('W554-F1 fixed: non-whitelisted build-info packageManifest keys (signing/source) are never part of the comparison', (t) => {
  const fx = packagedFixture(t);
  const obs = structuredClone(observationsFor(fx));
  // The supported path strips these via runtimeBuildInfo.normaliseManifestClaims.
  // Even a direct map() caller that injects them must not trigger the adapter
  // comparison: only the whitelisted overlapping fields are compared.
  obs.runtimeBuildInfo.packageManifest.signing = {
    kind: 'developer-id', developerId: true, notarized: true,
  };
  obs.runtimeBuildInfo.packageManifest.source = { commit: OTHER_COMMIT, trackedDirty: true };

  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  assert.equal(
    mapped.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'), false,
    'non-whitelisted build-info claim keys are ignored by the comparison',
  );
  assert.deepEqual(mapped.contradictions, []);
});

// ---------------------------------------------------------------------------
// 3. W554-F2 — core limitation text reflects the observation slice honestly
// ---------------------------------------------------------------------------

test('W554-F2 fixed: RELEASE_PROVENANCE_LIMITS states the server-owned runtime-build-info observation is unsigned/declared without producer or real artifact/build verification, W378-G4 open partial', () => {
  const limits = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.equal(
    /no runtime route observes its own build, commit, channel or artifact hash/i.test(limits), false,
    'the stale no-runtime-observation sentence is gone',
  );
  assert.match(limits, /The beta channel placement is a declared channel model only/);
  assert.match(limits, /do not yet build a beta artifact/);
  assert.match(limits, /no producer emits a runtime-build-info record/);
  assert.match(
    limits,
    /server-owned runtime-build-info observation \(trusted createApp option or the fixed file below the runtime root\)/,
  );
  assert.match(limits, /can supply the running build\/commit\/channel\/artifact\/manifest\/build-time/);
  assert.match(limits, /unsigned declaration only/);
  assert.match(limits, /it is not produced by the packaging pipeline/);
  assert.match(limits, /verifies no real artifact bytes, build output, signing or install/);
  assert.match(limits, /Every channel\/placement value it does not observe remains a caller attestation/);
  assert.match(limits, /W378-G4 open; partial/);
  assert.equal(RELEASE_PROVENANCE_LIMITS.length, 8, 'the existing limitation entries are preserved');

  const adapterLimits = RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' ');
  assert.match(adapterLimits, /server-owned runtime build info/);
  assert.match(adapterLimits, /never verifies the artifact bytes, signing or install/);
  assert.match(adapterLimits, /W378-G4 remains open/);
});
