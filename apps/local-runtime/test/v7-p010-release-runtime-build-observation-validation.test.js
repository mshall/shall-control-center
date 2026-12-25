// IMM-02 legacy compatibility: this suite pins the pre-gate release provenance
// response shape (source-checkout Unknown / legacy helper contract). The
// production default is the governed evidence-gate precondition; it explicitly
// opts out here with the documented compat mode env (IMM-02 hook tests cover
// the governed missing/stale/mismatched -> Blocked path).
process.env.SHALL_V7_RELEASE_EVIDENCE_GATE_MODE = 'compat';

// SW-554 / P0-10 / W378-G4 phase 2 / R05 — INDEPENDENT validation of the
// server-owned runtime build observation slice (w549 / 122640b9).
//
// Read-only validation: NO source edits. Fixtures are independent of the w549
// test (different version/build/commit/hash values, new helper code). Only the
// documented contract is used:
//   - runtime-build-info.json under the runtime root OR the trusted
//     createApp({ runtimeBuildInfo }) option; never a request/query/header;
//   - a strict whitelist (version/build/commit/channel/artifact/manifest/
//     buildTime), stable|beta|development only, unknown/path/secret/signing
//     keys dropped, missing/invalid => null, never a default;
//   - source checkout stays Unknown, never Verified, even with build info;
//   - conflicts become adapter contradictions => Mismatched, never Verified;
//   - no network, no child process, no write, no producer/real artifact/signing
//     claim; W378-G4 remains open.
//
// This file also records finding W554-F1 (build-info packageManifest claims
// compared against the adapter's manifest claims, whose shape includes
// source/signing that the build-info whitelist drops). That false
// package_manifest_disagreement was fixed in w556; the probe test below now
// asserts that a matching realistic manifest is accepted and that a genuine
// overlapping-claim conflict still becomes package_manifest_disagreement.
//
// SW-601/R05 current-validation pin refresh at base 3aa3f402: later legitimate
// merges changed app.js to 1001927 bytes (still 16276 lines, SHA-256
// b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185) after
// the w549/w550 pins. The static-scope assertion now pins those current bytes;
// the 14 tests, findings and verdict are unchanged.
//
// SW-617/R05 current-validation pin refresh at base 0c113267: SW-614's Help
// v1.4.3 sync changed app.js to 1003465 bytes / 16410 lines.
// SW-627 re-pinned app.js to 1003917 bytes / 16410 lines (w620 PWR route wiring).
// W678Final re-pinned the current app.js to 1018745 bytes / 16410 lines, SHA-256
// fe0c86eaceffe17c54f60e04f7c62dc4e8a02f34df89e7785aa017e3a27eacce (W683-F1).
// The static-scope assertion pins those current bytes/lines; the 14 tests,
// findings and verdict are unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Hono } from 'hono';

import { buildHelpPayloadInto } from '../../../scripts/build-help-bundle.mjs';
import { CHANNELS, channelPlan } from '../../../scripts/v64-package-helpers.mjs';
import { RELEASE_PROVENANCE_LIMITS } from '../../../packages/shall-product/src/releaseProvenance.js';
import { createApp } from '../src/app.js';
import {
  RELEASE_PROVENANCE_ROUTE_PATH,
  buildReleaseProvenanceResponse,
  registerReleaseProvenanceRoute,
} from '../src/releaseRoute.js';
import {
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
  mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';
import {
  RUNTIME_BUILD_INFO_CHANNELS,
  RUNTIME_BUILD_INFO_FILE_NAME,
  RUNTIME_BUILD_INFO_SCHEMA,
  RUNTIME_BUILD_INFO_SOURCES,
  normaliseRuntimeBuildInfo,
  observeRuntimeBuildInfo,
  readRuntimeBuildInfoFile,
} from '../src/runtimeBuildInfo.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');

const BASE_COMMIT = '359bf11aa9ff73852d0df38f04ac012dd91520d3';
const FIX_COMMIT = '122640b9b4b03fb8accebf953cf06aed9fbf1ad4';
const PRE_FIX_COMMIT = 'ac8a380facc6abb35d3107c5b8014e73d0c4c331';

const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const VERSION = '7.4.2';
const BUILD = '742';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const OTHER_COMMIT = 'f'.repeat(40);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const ARTIFACT = sha256('w554-artifact');
const MANIFEST = sha256('w554-manifest');
const OTHER_HASH = sha256('w554-other');
const BUILD_TIME = '2026-12-22T21:15:30.000+04:00';
const BUILD_TIME_UTC = '2026-12-22T17:15:30.000Z';
const SENTINEL = 'W554_SENTINEL_BUILD_OBSERVATION_MUST_NOT_BE_ECHOED';
const APP_VERSION = '0.1.0';

const CHANNEL_PLACEMENT = Object.freeze({
  stable: {
    appName: 'Vanthor',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    port: 3995,
  },
  beta: {
    appName: 'Vanthor Beta',
    bundleId: 'com.shall.controlcenter.beta',
    profileName: 'shall-control-center-beta',
    port: 3999,
  },
  development: {
    appName: 'Vanthor Dev',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  },
});

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Independent raw build-info record following the documented contract. */
function rawInfo(channel, overrides = {}) {
  const plan = CHANNEL_PLACEMENT[channel] ?? CHANNEL_PLACEMENT.stable;
  return {
    schema: RUNTIME_BUILD_INFO_SCHEMA,
    version: VERSION,
    build: BUILD,
    commit: COMMIT,
    channel,
    artifactSha256: ARTIFACT,
    packageManifestSha256: MANIFEST,
    buildTime: BUILD_TIME,
    appName: plan.appName,
    bundleId: plan.bundleId,
    profileName: plan.profileName,
    port: plan.port,
    sourceTrackedDirty: false,
    ...overrides,
  };
}

function sourceShapedRoot(t, options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'w554-source-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = options.version ?? VERSION;
  writeJson(path.join(root, 'package.json'), { name: 'shall-control-center', version });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'scripts', 'shall.mjs'), `export const VERSION = '${version}';\n`, 'utf8');
  return root;
}

// Real help payload bytes, built once from the repo sources; each packaged
// fixture copies them so the adapter recognises the layout as packaged.
const HELP_TEMPLATE = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w554-help-template-'));
  process.on('exit', () => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  buildHelpPayloadInto(dir);
  return dir;
})();

/**
 * A synthetic packaged layout (independent fixture values):
 *   <base>/<App>.app/Contents/Resources/runtime/{package.json, scripts/shall.mjs,
 *     help/..., docs/..., runtime-build-info.json}
 *   <base>/<App>.app/Contents/Resources/package-info.json
 *   <base>/package-manifest.json
 */
function packagedFixture(t, options = {}) {
  const channel = options.channel ?? 'beta';
  const plan = CHANNEL_PLACEMENT[channel];
  const version = options.version ?? VERSION;
  const base = mkdtempSync(path.join(tmpdir(), 'w554-packaged-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const appDir = path.join(base, `${plan.appName}.app`);
  const resourcesDir = path.join(appDir, 'Contents', 'Resources');
  const runtimeRoot = path.join(resourcesDir, 'runtime');
  mkdirSync(path.join(runtimeRoot, 'scripts'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'help'), path.join(runtimeRoot, 'help'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'docs'), path.join(runtimeRoot, 'docs'), { recursive: true });
  writeJson(path.join(runtimeRoot, 'package.json'), { name: 'shall-control-center', version });
  writeFileSync(path.join(runtimeRoot, 'scripts', 'shall.mjs'), `export const VERSION = '${version}';\n`, 'utf8');

  const packageInfo = {
    schema: 1,
    product: plan.appName,
    channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version,
    build: BUILD,
    profileName: plan.profileName,
    port: plan.port,
    sourceCommit: COMMIT,
    sourceBranch: 'main',
    sourceTrackedDirty: false,
    bundledNodeVersion: 'v24.15.0',
    bundledNodePlatform: 'darwin-arm64',
    staging: false,
    signing: 'ad-hoc',
    notarized: false,
    developerId: false,
  };
  writeJson(path.join(resourcesDir, 'package-info.json'), packageInfo);

  // A realistic manifest: it carries source and signing fields, which is the
  // shape the real macOS packager emits (scripts/v64-package-helpers.mjs).
  const manifest = {
    schema: 1,
    generator: 'w554-validation-fixture',
    generatedAt: '2026-12-22T16:00:00.000Z',
    channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version,
    build: BUILD,
    port: plan.port,
    profileName: plan.profileName,
    stagingOnly: false,
    signing: { mode: 'ad-hoc', developerId: false, notarized: false },
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    dmg: { file: 'w554-synthetic.dmg', size: 4321, sha256: ARTIFACT },
  };
  const manifestPath = path.join(base, 'package-manifest.json');
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, manifestText, 'utf8');
  const manifestSha = sha256(manifestText);

  const buildInfo = options.buildInfo ?? rawInfo(channel, {
    version,
    packageManifestSha256: manifestSha,
  });
  writeJson(path.join(runtimeRoot, RUNTIME_BUILD_INFO_FILE_NAME), buildInfo);

  return {
    base, appDir, resourcesDir, runtimeRoot, manifestPath, manifestSha,
    packageInfoPath: path.join(resourcesDir, 'package-info.json'), buildInfo,
  };
}

function readinessObservation() {
  return {
    evaluatedAt: NOW,
    provenance: [
      { id: 'flagAlpha', effectiveValue: false },
      { id: 'flagBeta', effectiveValue: true },
    ],
  };
}

/** Route-visible deps derived only from the fixture (server-owned values). */
function responseDeps(fx, options = {}) {
  const plan = CHANNEL_PLACEMENT[options.channel ?? 'beta'];
  return {
    now: () => NOW,
    runtimeRoot: fx.runtimeRoot,
    health: () => ({
      status: 'ok', app: plan.appName, version: VERSION, time: NOW,
      dataDir: `/Users/private/${SENTINEL}`,
    }),
    databaseReadiness: () => ({ ready: true, migrations: new Array(70).fill(0) }),
    readinessLatest: readinessObservation,
    runtimeVersion: VERSION,
    packageVersion: VERSION,
  };
}

function checkById(body, id) {
  return body.report.checks.find((check) => check.id === id);
}

function findingCodes(check) {
  return check.findings.map((finding) => finding.code);
}

// ---------------------------------------------------------------------------
// 1. Whitelist validation (pure)
// ---------------------------------------------------------------------------

test('W554 pure whitelist: exactly stable|beta|development; all identity values validated and normalised; invalid values dropped', () => {
  assert.deepEqual([...RUNTIME_BUILD_INFO_CHANNELS], ['stable', 'beta', 'development']);
  assert.deepEqual([...RUNTIME_BUILD_INFO_SOURCES], ['createApp-option', 'runtime-root-file']);
  assert.equal(RUNTIME_BUILD_INFO_SCHEMA, 'shall.runtimeBuildInfo.v1');
  assert.equal(RUNTIME_BUILD_INFO_FILE_NAME, 'runtime-build-info.json');

  for (const channel of ['stable', 'beta', 'development']) {
    const n = normaliseRuntimeBuildInfo(rawInfo(channel));
    assert.ok(n, `${channel} must be observable`);
    assert.equal(n.channel, channel);
    assert.equal(n.version, VERSION);
    assert.equal(n.build, BUILD);
    assert.equal(n.commit, COMMIT);
    assert.equal(n.artifactSha256, ARTIFACT);
    assert.equal(n.packageManifestSha256, MANIFEST);
    assert.equal(n.buildTime, BUILD_TIME_UTC);
    assert.equal(n.port, CHANNEL_PLACEMENT[channel].port);
    assert.equal(n.sourceTrackedDirty, false);
    assert.ok(Object.isFrozen(n), 'the observation must be frozen');
    assert.deepEqual(Object.keys(n).sort(), [
      'appName', 'artifactSha256', 'build', 'buildTime', 'bundleId', 'channel', 'commit',
      'packageManifestSha256', 'port', 'profileName', 'sourceTrackedDirty', 'version',
    ]);
  }

  // Case/whitespace and alias normalisation.
  const n = normaliseRuntimeBuildInfo(rawInfo('beta', {
    channel: '  BeTa ',
    commit: COMMIT.toUpperCase(),
    build: 742,
    buildTime: BUILD_TIME,
    artifactSha256: ARTIFACT.toUpperCase(),
    packageManifestSha256: MANIFEST.toUpperCase(),
    appName: '  Vanthor Beta  ',
  }));
  assert.equal(n.channel, 'beta');
  assert.equal(n.build, '742', 'an integer build becomes the existing build string');
  assert.equal(n.commit, COMMIT, 'commit is lower-cased');
  assert.equal(n.artifactSha256, ARTIFACT);
  assert.equal(n.packageManifestSha256, MANIFEST);
  assert.equal(n.buildTime, BUILD_TIME_UTC, 'zone-qualified time is normalised to UTC');
  assert.equal(n.appName, 'Vanthor Beta');

  // builtAt alias and source.trackedDirty alias.
  const aliased = normaliseRuntimeBuildInfo(rawInfo('beta', {
    buildTime: undefined, builtAt: BUILD_TIME,
    sourceTrackedDirty: undefined, source: { trackedDirty: true },
  }));
  assert.equal(aliased.buildTime, BUILD_TIME_UTC);
  assert.equal(aliased.sourceTrackedDirty, true);
  assert.equal('source' in aliased, false, 'only the whitelisted boolean is kept');

  // packageManifest sha256 alias + whitelisted nested claims.
  const nested = normaliseRuntimeBuildInfo(rawInfo('beta', {
    packageManifestSha256: undefined,
    packageManifest: {
      sha256: MANIFEST, schema: 1, version: VERSION, build: BUILD, channel: ' BETA ',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName, port: 3999,
    },
  }));
  assert.equal(nested.packageManifestSha256, MANIFEST);
  assert.deepEqual(nested.packageManifest, {
    schema: 1, version: VERSION, build: BUILD, channel: 'beta',
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName, port: 3999,
  });

  // Info W554-O1 (observation): when both the top-level packageManifestSha256
  // and a nested packageManifest.sha256 are present and differ, the top-level
  // value silently wins; the conflicting nested sha is not reported.
  const nestedShaConflict = normaliseRuntimeBuildInfo(rawInfo('beta', {
    packageManifest: {
      sha256: OTHER_HASH, schema: 1, version: VERSION, build: BUILD, channel: 'beta',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName, port: 3999,
    },
  }));
  assert.equal(nestedShaConflict.packageManifestSha256, MANIFEST,
    'W554-O1: top-level manifest sha takes precedence over a conflicting nested sha');

  // Invalid individual values are dropped (the field stays Unknown).
  const invalidFieldCases = [
    [{ channel: 'nightly' }, 'channel'],
    [{ channel: '' }, 'channel'],
    [{ commit: 'abc123' }, 'commit'],
    [{ commit: 'z'.repeat(40) }, 'commit'],
    [{ artifactSha256: 'a'.repeat(63) }, 'artifactSha256'],
    [{ packageManifestSha256: 'b'.repeat(65) }, 'packageManifestSha256'],
    [{ buildTime: '2026-12-23T09:00:00' }, 'buildTime'],
    [{ buildTime: 'yesterday' }, 'buildTime'],
    [{ build: 742.5 }, 'build'],
    [{ build: true }, 'build'],
    [{ port: 0 }, 'port'],
    [{ port: 65536 }, 'port'],
    [{ port: '99999' }, 'port'],
    [{ appName: 'x'.repeat(129) }, 'appName'],
    [{ version: 'v'.repeat(65) }, 'version'],
    [{ bundleId: 42 }, 'bundleId'],
    [{ profileName: ['not', 'text'] }, 'profileName'],
  ];
  for (const [override, field] of invalidFieldCases) {
    const candidate = normaliseRuntimeBuildInfo(rawInfo('beta', override));
    assert.ok(candidate, `other fields remain observable for ${JSON.stringify(override).slice(0, 60)}`);
    assert.equal(field in candidate, false, `${field} must be dropped for ${JSON.stringify(override).slice(0, 60)}`);
  }

  // Not a record / wrong schema / no observable identity field => null.
  assert.equal(normaliseRuntimeBuildInfo(null), null);
  assert.equal(normaliseRuntimeBuildInfo(undefined), null);
  assert.equal(normaliseRuntimeBuildInfo('beta'), null);
  assert.equal(normaliseRuntimeBuildInfo(5), null);
  assert.equal(normaliseRuntimeBuildInfo([]), null);
  assert.equal(normaliseRuntimeBuildInfo({ ...rawInfo('beta'), schema: 'shall.other.v1' }), null);
  const noSchema = rawInfo('beta');
  delete noSchema.schema;
  assert.equal(normaliseRuntimeBuildInfo(noSchema), null);
  assert.equal(normaliseRuntimeBuildInfo({
    schema: RUNTIME_BUILD_INFO_SCHEMA,
    appName: CHANNEL_PLACEMENT.beta.appName,
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName,
    port: 3999,
    sourceTrackedDirty: false,
  }), null, 'placement-only records carry no observable identity and are null');
});

// ---------------------------------------------------------------------------
// 2. Unknown keys, paths, secrets and signing claims are dropped
// ---------------------------------------------------------------------------

test('W554 pure whitelist drops unknown/path/secret/signing keys top-level and nested; observed output carries no sentinel', () => {
  const dirty = rawInfo('beta', {
    executablePath: `/Users/private/${SENTINEL}`,
    path: `/Users/private/${SENTINEL}`,
    token: SENTINEL,
    secret: SENTINEL,
    developerId: true,
    notarized: true,
    verified: true,
    codesignVerified: true,
    signing: {
      kind: 'developer-id', mode: 'developer-id', developerId: true, notarized: true,
      verified: true, teamIdentifier: SENTINEL, signerId: SENTINEL,
    },
    verification: { codesignVerified: true },
    files: [SENTINEL],
    packageManifestSha256: undefined,
    packageManifest: {
      sha256: MANIFEST,
      schema: 1, version: VERSION, build: BUILD, channel: 'beta',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName,
      port: 3999,
      signing: { kind: 'developer-id', developerId: true, notarized: true, verified: true },
      source: { commit: COMMIT, trackedDirty: false },
      files: [SENTINEL],
      path: `/Users/private/${SENTINEL}`,
      executablePath: SENTINEL,
    },
  });
  const n = normaliseRuntimeBuildInfo(dirty);
  assert.ok(n);
  const text = JSON.stringify(n);
  assert.equal(text.includes(SENTINEL), false, 'no path/secret/signing sentinel may survive');
  assert.equal(text.includes('/Users/'), false);
  for (const key of ['signing', 'developerId', 'notarized', 'verified', 'codesignVerified',
    'verification', 'executablePath', 'path', 'token', 'secret', 'files']) {
    assert.equal(key in n, false, `${key} is not whitelisted at top level`);
    assert.equal(key in (n.packageManifest ?? {}), false, `${key} is not whitelisted in packageManifest claims`);
  }
  assert.equal(n.packageManifestSha256, MANIFEST, 'the nested sha256 alias is still whitelisted');
  assert.deepEqual(Object.keys(n.packageManifest).sort(), [
    'build', 'bundleId', 'channel', 'port', 'profileName', 'schema', 'version',
  ]);
});

// ---------------------------------------------------------------------------
// 3. File reader: fixed file below runtimeRoot only, fail closed
// ---------------------------------------------------------------------------

test('W554 file reader reads only the fixed runtimeRoot/runtime-build-info.json and fails closed on absent/malformed/wrong-schema/wrong-path', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w554-reader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixed = path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME);

  assert.equal(readRuntimeBuildInfoFile(dir), null, 'absent file is Unknown, not a default');
  assert.equal(observeRuntimeBuildInfo(dir), null);

  writeFileSync(fixed, `{ not json ${SENTINEL}`, 'utf8');
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'malformed JSON is ignored');

  writeJson(fixed, { schema: 'shall.other.v1', channel: 'stable', build: '1' });
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'unknown schema is ignored');

  writeJson(fixed, rawInfo('beta', { path: `/Users/private/${SENTINEL}`, token: SENTINEL }));
  const valid = readRuntimeBuildInfoFile(dir);
  assert.equal(valid.channel, 'beta');
  assert.equal(JSON.stringify(valid).includes(SENTINEL), false, 'file keys go through the same whitelist');
  const observed = observeRuntimeBuildInfo(dir);
  assert.equal(observed.source, 'runtime-root-file');

  // The fixed name below runtimeRoot is the ONLY path read.
  rmSync(fixed);
  writeJson(path.join(dir, 'build-info.json'), rawInfo('stable'));
  writeJson(path.join(dir, 'runtime-build-info.json.bak'), rawInfo('stable'));
  writeJson(path.join(dir, 'runtime-build-info.json', 'nested.json'), rawInfo('stable'));
  writeJson(path.join(dir, 'sub', RUNTIME_BUILD_INFO_FILE_NAME), rawInfo('stable'));
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'other names / nested files are never read');

  const sibling = mkdtempSync(path.join(tmpdir(), 'w554-sibling-'));
  t.after(() => rmSync(sibling, { recursive: true, force: true }));
  writeJson(path.join(sibling, RUNTIME_BUILD_INFO_FILE_NAME), rawInfo('development'));
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'a sibling runtimeRoot file is not consulted');

  // The root must be a non-empty string; a file path as root fails closed.
  for (const bad of [null, undefined, '', '   ', 5, {}, []]) {
    assert.equal(readRuntimeBuildInfoFile(bad), null);
    assert.equal(observeRuntimeBuildInfo(bad), null);
  }
  const aFile = path.join(dir, 'package.json');
  writeJson(aFile, { name: 'shall-control-center', version: VERSION });
  assert.equal(readRuntimeBuildInfoFile(aFile), null, 'a file as runtimeRoot fails closed');
});

// ---------------------------------------------------------------------------
// 4. Trusted option authority and no invalid fallback
// ---------------------------------------------------------------------------

test('W554 trusted createApp option is authoritative over the file; an invalid supplied option never falls back to a valid file', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w554-option-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeJson(path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME), rawInfo('stable'));

  const fromFile = observeRuntimeBuildInfo(dir);
  assert.equal(fromFile.source, 'runtime-root-file');
  assert.equal(fromFile.channel, 'stable');

  const fromOption = observeRuntimeBuildInfo(dir, rawInfo('beta'));
  assert.equal(fromOption.source, 'createApp-option', 'a valid supplied option overrides the file');
  assert.equal(fromOption.channel, 'beta');
  assert.equal(fromOption.version, VERSION);

  for (const invalid of [
    { schema: 'wrong' },
    {},
    [],
    false,
    0,
    'beta',
    rawInfo('beta', {
      version: undefined, build: undefined, commit: undefined, channel: undefined,
      artifactSha256: undefined, packageManifestSha256: undefined, buildTime: undefined,
    }),
  ]) {
    assert.equal(
      observeRuntimeBuildInfo(dir, invalid), null,
      'an invalid supplied option is authoritative and never falls back to the valid file',
    );
  }

  // undefined/null mean "not supplied" (createApp's default is null) => the file is read.
  assert.equal(observeRuntimeBuildInfo(dir, undefined).source, 'runtime-root-file');
  assert.equal(observeRuntimeBuildInfo(dir, null).source, 'runtime-root-file');
});

// ---------------------------------------------------------------------------
// 5. Source checkout with a build-info file stays Unknown, never Verified
// ---------------------------------------------------------------------------

test('W554 source-shaped checkout with a valid build-info file stays Unknown, never Verified; observedBuild is whitelisted/absent-safe', (t) => {
  const root = sourceShapedRoot(t);
  const deps = {
    now: () => NOW,
    runtimeRoot: root,
    health: () => ({ status: 'ok', app: 'Vanthor Beta', version: VERSION, time: NOW, dataDir: `/Users/private/${SENTINEL}` }),
    databaseReadiness: () => ({ ready: true, migrations: new Array(70).fill(0) }),
    readinessLatest: readinessObservation,
    runtimeVersion: VERSION,
    packageVersion: VERSION,
  };

  const absent = buildReleaseProvenanceResponse(deps);
  assert.equal(absent.observedBuild, null, 'absent build info is null, not a default');
  assert.equal(absent.runtimeKind, 'source-checkout');
  assert.equal(absent.status, 'Unknown');
  assert.equal(absent.verified, false);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'signing']) {
    assert.ok((absent.missing.fields.running ?? []).includes(field), `absent build-info leaves running.${field} missing`);
  }

  writeJson(path.join(root, RUNTIME_BUILD_INFO_FILE_NAME), rawInfo('beta'));
  const present = buildReleaseProvenanceResponse(deps);
  assert.equal(present.runtimeKind, 'source-checkout', 'a build-info file does not fabricate packaging evidence');
  assert.equal(present.status, 'Unknown');
  assert.equal(present.verified, false);
  assert.equal(present.observedBuild.observed, true);
  assert.equal(present.observedBuild.source, 'runtime-root-file');
  assert.equal(present.observedBuild.channel, 'beta');
  assert.equal(present.observedBuild.build, BUILD);
  assert.equal(present.observedBuild.commit, COMMIT);
  assert.equal(present.observedBuild.artifactSha256, ARTIFACT);
  assert.equal(present.observedBuild.packageManifestSha256, MANIFEST);
  assert.equal(present.observedBuild.buildTime, BUILD_TIME_UTC);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
    assert.equal((present.missing.fields.running ?? []).includes(field), false, `running.${field} is observed from the file`);
  }
  assert.ok((present.missing.fields.running ?? []).includes('signing'), 'signing is never observed from build-info');
  assert.ok(present.missing.records.includes('installed'), 'a source checkout has no installed candidate');
  assert.ok(present.missing.records.includes('tested'));
  assert.ok(present.missing.records.includes('testReceipt'));
  assert.equal(present.missing.fields.installed, undefined);
  assert.equal(checkById(present, 'signing').status, 'Unknown');
  assert.equal(checkById(present, 'testReceipt').status, 'Unknown');
  const text = JSON.stringify(present);
  assert.equal(text.includes(root), false, 'no temp root path');
  assert.equal(text.includes('/Users/'), false, 'no home path');
  assert.equal(text.includes(SENTINEL), false, 'no health dataDir sentinel');
  assert.equal(text.includes(tmpdir()), false, 'no OS temp path');
  assert.equal(/"signing"\s*:/.test(JSON.stringify(present.observedBuild)), false);
  assert.equal(JSON.stringify(present.observedBuild).includes('executablePath'), false);
});

// ---------------------------------------------------------------------------
// 6. Real createApp owner route with the trusted option
// ---------------------------------------------------------------------------

test('W554 real createApp owner route with trusted runtimeBuildInfo fills running build/commit/channel/artifact/manifest, signing+testReceipt stay Unknown and the verdict is Unknown', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'w554-app-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = CHANNEL_PLACEMENT.development;
  const trusted = rawInfo('development', {
    version: APP_VERSION,
    build: '554',
    commit: 'e'.repeat(40),
    artifactSha256: sha256('w554-app-artifact'),
    packageManifestSha256: sha256('w554-app-manifest'),
    packageManifest: {
      schema: 1, version: APP_VERSION, build: '554', channel: 'development',
      bundleId: plan.bundleId, profileName: plan.profileName, port: plan.port,
    },
  });
  const runtime = createApp({
    dbPath: ':memory:', dataDir: dir, autoStartScheduler: false,
    v7HostResourceFacts: () => ({}),
    runtimeBuildInfo: trusted,
  });
  t.after(async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  });

  const call = async (url, init) => {
    const response = await runtime.app.request(`http://localhost${url}`, init);
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* leave null */ }
    return { status: response.status, body, text };
  };

  const baseline = await call(RELEASE_PROVENANCE_ROUTE_PATH);
  assert.equal(baseline.status, 200);
  assert.equal(baseline.body.runtimeKind, 'source-checkout');
  assert.equal(baseline.body.status, 'Unknown');
  assert.equal(baseline.body.verified, false);
  assert.deepEqual(baseline.body.contradictions, []);
  assert.deepEqual(baseline.body.observedBuild, {
    observed: true,
    source: 'createApp-option',
    version: APP_VERSION,
    build: '554',
    commit: 'e'.repeat(40),
    channel: 'development',
    artifactSha256: sha256('w554-app-artifact'),
    packageManifestSha256: sha256('w554-app-manifest'),
    buildTime: BUILD_TIME_UTC,
    appName: plan.appName,
    bundleId: plan.bundleId,
    profileName: plan.profileName,
    port: plan.port,
    sourceTrackedDirty: false,
    packageManifest: {
      schema: 1, version: APP_VERSION, build: '554', channel: 'development',
      bundleId: plan.bundleId, profileName: plan.profileName, port: plan.port,
    },
  });
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
    assert.equal((baseline.body.missing.fields.running ?? []).includes(field), false,
      `running.${field} is observed from the trusted createApp option`);
  }
  assert.ok((baseline.body.missing.fields.running ?? []).includes('signing'), 'signing was not injected');
  assert.ok((baseline.body.missing.fields.running ?? []).includes('effectiveFlags'), 'no fabricated flags');
  assert.ok(baseline.body.missing.records.includes('installed'), 'a source checkout still has no installed candidate');
  assert.ok(baseline.body.missing.records.includes('testReceipt'));
  assert.equal(checkById(baseline.body, 'signing').status, 'Unknown');
  assert.equal(checkById(baseline.body, 'testReceipt').status, 'Unknown');
  const baselineText = JSON.stringify(baseline.body.observedBuild);
  for (const key of ['signing', 'developerId', 'notarized', 'verified', 'executablePath', 'path']) {
    assert.equal(baselineText.includes(`"${key}"`), false, `observedBuild carries no ${key}`);
  }
  assert.equal(baseline.text.includes(dir), false, 'no temp dataDir path');
  assert.equal(baseline.text.includes('/Users/'), false, 'no home path');

  // Request tamper: query, headers, cookies and a GET body all try to replace
  // or extend the observation. None of it may influence observedBuild or status.
  const query = new URLSearchParams({
    runtimeBuildInfo: JSON.stringify(rawInfo('stable', { version: APP_VERSION })),
    channel: 'stable', build: '999', commit: OTHER_COMMIT,
    artifactSha256: OTHER_HASH, packageManifestSha256: OTHER_HASH,
    buildTime: '2030-01-01T00:00:00.000Z',
    runtimeRoot: `/Users/private/${SENTINEL}`, packageManifestPath: `/tmp/${SENTINEL}`,
    path: `/tmp/${SENTINEL}`, secret: SENTINEL,
    signing: 'developer-id', verified: 'true', developerId: 'true', notarized: 'true',
  });
  const tampered = await call(`${RELEASE_PROVENANCE_ROUTE_PATH}?${query.toString()}`, {
    headers: {
      'x-runtime-build-info': SENTINEL,
      'x-build-info': SENTINEL,
      'x-shall-build-commit': OTHER_COMMIT,
      'x-channel': 'stable',
      authorization: `Bearer ${SENTINEL}`,
      cookie: `build-info=${SENTINEL}`,
    },
  });
  assert.equal(tampered.status, 200);
  assert.deepEqual(tampered.body.observedBuild, baseline.body.observedBuild,
    'request query/headers/cookies cannot replace the server-owned build info');
  assert.deepEqual(tampered.body.missing, baseline.body.missing);
  assert.equal(tampered.body.status, baseline.body.status);
  assert.equal(tampered.body.verified, false);
  assert.equal(tampered.text.includes(SENTINEL), false, 'request values are never echoed');
  assert.equal(tampered.text.includes(dir), false, 'no temp dataDir path');
  assert.equal(tampered.text.includes('/Users/'), false, 'no home path');
  assert.equal(JSON.stringify(tampered.body.observedBuild).includes('"signing"'), false,
    'observedBuild carries no signing claim from a request');

  // Non-GET/HEAD methods are a 405 no-op; HEAD returns no body.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await call(RELEASE_PROVENANCE_ROUTE_PATH, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verified: true, status: 'Verified', runtimeBuildInfo: rawInfo('stable') }),
    });
    assert.equal(res.status, 405, `${method} must be 405`);
    assert.equal(res.body && 'report' in res.body, false, `${method} must not return a report`);
    assert.equal(res.text.includes(SENTINEL), false);
  }
  const head = await call(RELEASE_PROVENANCE_ROUTE_PATH, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '', 'HEAD carries no body');
});

// ---------------------------------------------------------------------------
// 7. All three channels through the real response helper
// ---------------------------------------------------------------------------

test('W554 source checkout accepts exactly the three channels from the server option with matching placement and no channel_unsupported', (t) => {
  const root = sourceShapedRoot(t);
  for (const channel of ['stable', 'beta', 'development']) {
    const plan = CHANNEL_PLACEMENT[channel];
    const body = buildReleaseProvenanceResponse({
      now: () => NOW,
      runtimeRoot: root,
      runtimeBuildInfo: rawInfo(channel),
      health: () => ({ status: 'ok', app: plan.appName, version: VERSION, time: NOW }),
      runtimeVersion: VERSION,
      packageVersion: VERSION,
    });
    assert.equal(body.observedBuild.channel, channel);
    assert.equal(body.status, 'Unknown');
    assert.equal(body.verified, false);
    const channelCheck = checkById(body, 'channelIsolation');
    assert.equal(findingCodes(channelCheck).includes('channel_unsupported'), false,
      `${channel} is a supported observed channel`);
    assert.equal(findingCodes(channelCheck).includes('bundle_id_channel_mismatch'), false);
    assert.equal(findingCodes(channelCheck).includes('profile_channel_mismatch'), false);
    assert.equal(findingCodes(channelCheck).includes('port_channel_mismatch'), false);
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
      assert.equal((body.missing.fields.running ?? []).includes(field), false);
    }
    assert.ok((body.missing.fields.running ?? []).includes('signing'));
  }
});

// ---------------------------------------------------------------------------
// 8. Packaged fixture: observed identity reaches installed+running; Unknown
// ---------------------------------------------------------------------------

test('W554 packaged beta fixture: file build-info fills installed+running identity but signing/testReceipt stay Unknown and the verdict stays Unknown', (t) => {
  const fx = packagedFixture(t, { channel: 'beta' });
  const body = buildReleaseProvenanceResponse(responseDeps(fx, { channel: 'beta' }));
  assert.equal(body.runtimeKind, 'packaged');
  assert.equal(body.status, 'Unknown');
  assert.equal(body.verified, false);
  assert.deepEqual(body.contradictions, []);
  assert.equal(body.missing.records.includes('installed'), false);
  assert.equal(body.missing.records.includes('running'), false);
  for (const role of ['installed', 'running']) {
    const missing = body.missing.fields[role] ?? [];
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
      assert.equal(missing.includes(field), false, `${role}.${field} is observed from the server build-info file`);
    }
    assert.ok(missing.includes('signing'), `${role}.signing stays Unknown without signing evidence`);
  }
  assert.deepEqual(body.observedBuild, {
    observed: true,
    source: 'runtime-root-file',
    version: VERSION,
    build: BUILD,
    commit: COMMIT,
    channel: 'beta',
    artifactSha256: ARTIFACT,
    packageManifestSha256: fx.manifestSha,
    buildTime: BUILD_TIME_UTC,
    appName: CHANNEL_PLACEMENT.beta.appName,
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName,
    port: CHANNEL_PLACEMENT.beta.port,
    sourceTrackedDirty: false,
  });
  assert.equal(checkById(body, 'signing').status, 'Unknown');
  assert.equal(checkById(body, 'testReceipt').status, 'Unknown');
  const text = JSON.stringify(body);
  assert.equal(text.includes(fx.base), false, 'no temp path');
  assert.equal(text.includes('/Users/'), false, 'no home path');
  assert.equal(text.includes(SENTINEL), false, 'no health dataDir sentinel');
  assert.equal(text.includes(tmpdir()), false, 'no OS temp path');
  assert.equal(/"runtimeBuildInfo"\s*:/.test(text), false, 'raw observation block is not echoed');
  assert.equal(/"executablePath"\s*:/.test(text), false, 'no executable path field');
  assert.equal('signing' in body.observedBuild, false, 'observedBuild carries no fabricated signing claim');
});

// ---------------------------------------------------------------------------
// 9. Conflicts => contradictions => Mismatched, never Verified
// ---------------------------------------------------------------------------

test('W554 conflicts become adapter contradictions and Mismatched: build/commit/channel/version/placement/source-state', (t) => {
  const fx = packagedFixture(t, { channel: 'beta' });
  const baseInfo = rawInfo('beta', { packageManifestSha256: fx.manifestSha });

  const baseline = buildReleaseProvenanceResponse(responseDeps(fx));
  assert.deepEqual(baseline.contradictions, [], 'the clean fixture has no contradiction');

  const cases = [
    ['build_disagreement', { build: '999' }],
    ['commit_disagreement', { commit: OTHER_COMMIT }],
    ['version_disagreement', { version: '7.4.3' }],
    ['source_state_conflict', { sourceTrackedDirty: true }],
  ];
  for (const [code, override] of cases) {
    const body = buildReleaseProvenanceResponse({
      ...responseDeps(fx, { channel: 'beta' }),
      runtimeBuildInfo: { ...baseInfo, ...override },
    });
    const codes = body.contradictions.map((entry) => entry.code);
    assert.ok(codes.includes(code), `${code} recorded: ${codes.join(',')}`);
    assert.equal(body.status, 'Mismatched');
    assert.equal(body.verified, false);
  }

  // Channel mismatch + all three placement mismatches: the observation is
  // reported as read (stable) but never trusted, and the verdict is Mismatched.
  const channelBody = buildReleaseProvenanceResponse({
    ...responseDeps(fx, { channel: 'beta' }),
    runtimeBuildInfo: rawInfo('stable', { version: VERSION, packageManifestSha256: fx.manifestSha }),
  });
  const codes = channelBody.contradictions.map((entry) => entry.code);
  assert.ok(codes.includes('channel_disagreement'), `channel disagreement recorded: ${codes.join(',')}`);
  assert.equal(channelBody.observedBuild.channel, 'stable', 'the observation is reported as read, not trusted');
  assert.equal(channelBody.status, 'Mismatched');
  assert.equal(channelBody.verified, false);
  const placement = channelBody.contradictions.filter((entry) => entry.code === 'placement_disagreement');
  assert.deepEqual(placement.map((entry) => entry.field).sort(), ['bundleId', 'port', 'profileName']);

  // A single wrong placement field is reported by name.
  const singlePlacement = buildReleaseProvenanceResponse({
    ...responseDeps(fx, { channel: 'beta' }),
    runtimeBuildInfo: { ...baseInfo, port: 4000 },
  });
  const single = singlePlacement.contradictions.filter((entry) => entry.code === 'placement_disagreement');
  assert.equal(single.length, 1);
  assert.equal(single[0].field, 'port');
  assert.equal(single[0].observed, CHANNEL_PLACEMENT.beta.port);
  assert.equal(single[0].runtimeBuildInfo, 4000);
  assert.equal(singlePlacement.status, 'Mismatched');

  // Missing build info leaves the verdict Unknown, no contradiction invented.
  const noBuild = buildReleaseProvenanceResponse({
    ...responseDeps(fx, { channel: 'beta' }),
    runtimeBuildInfo: { schema: 'wrong', channel: 'stable', build: '1' },
  });
  assert.equal(noBuild.observedBuild, null, 'an invalid server record is ignored, not defaulted');
  assert.equal(noBuild.status, 'Unknown');
  assert.deepEqual(noBuild.contradictions, []);
});

test('W554 adapter conflicts with an explicit package manifest: artifact hash, manifest hash and manifest claims become Mismatched', (t) => {
  const fx = packagedFixture(t, { channel: 'beta' });
  const baseInfo = rawInfo('beta', { packageManifestSha256: fx.manifestSha });

  const collect = (info) => collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
    runtimeBuildInfo: info,
  });
  const evaluate = (info) => evaluateReleaseProvenanceFromObservations(collect(info), { now: NOW });

  const clean = mapReleaseProvenanceInput(collect(baseInfo), { now: NOW });
  assert.deepEqual(clean.contradictions, [], 'the realistic manifest agrees with a clean build-info');

  const artifact = evaluate({ ...baseInfo, artifactSha256: OTHER_HASH });
  assert.ok(artifact.contradictions.some((entry) => entry.code === 'artifact_hash_disagreement'));
  assert.equal(artifact.status, 'Mismatched');
  assert.equal(artifact.verified, false);

  const manifestHash = evaluate({ ...baseInfo, packageManifestSha256: OTHER_HASH });
  assert.ok(manifestHash.contradictions.some((entry) => entry.code === 'package_manifest_hash_disagreement'));
  assert.equal(manifestHash.status, 'Mismatched');
  assert.equal(manifestHash.verified, false);

  const claims = evaluate({
    ...baseInfo,
    packageManifest: {
      schema: 1, version: VERSION, build: '999', channel: 'beta',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName,
      port: CHANNEL_PLACEMENT.beta.port,
    },
  });
  assert.ok(claims.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'));
  assert.equal(claims.status, 'Mismatched');
  assert.equal(claims.verified, false);

  // The same conflict reaches Mismatched through the pure mapping.
  const mapped = mapReleaseProvenanceInput(collect({ ...baseInfo, artifactSha256: OTHER_HASH }), { now: NOW });
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'artifact_hash_disagreement'));
});

// ---------------------------------------------------------------------------
// 10. Unobservable runtime root: build-info cannot turn 503 into a 200
// ---------------------------------------------------------------------------

test('W554 HTTP handler still refuses an unobservable runtime root with a content-free 503 even when a valid build-info option is supplied', async (t) => {
  const empty = mkdtempSync(path.join(tmpdir(), 'w554-empty-root-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const app = new Hono();
  registerReleaseProvenanceRoute(app, {
    now: () => NOW,
    runtimeRoot: empty,
    runtimeBuildInfo: rawInfo('beta'),
    health: () => ({ status: 'ok', app: CHANNEL_PLACEMENT.beta.appName, version: VERSION, time: NOW }),
    runtimeVersion: VERSION,
    packageVersion: VERSION,
  });
  const res = await app.request(`http://localhost${RELEASE_PROVENANCE_ROUTE_PATH}`);
  assert.equal(res.status, 503);
  const text = await res.text();
  const body = JSON.parse(text);
  assert.equal(body.code, 'release_provenance_route/unavailable');
  assert.equal(text.includes(empty), false, 'no runtime root path in the 503 body');
  assert.equal(text.includes(SENTINEL), false);
  assert.equal('observedBuild' in body, false, 'no partial observation in the 503 body');
  assert.equal('report' in body, false);
});

// ---------------------------------------------------------------------------
// 11. Finding probe W554-F1: build-info manifest claims vs realistic manifest
// ---------------------------------------------------------------------------

test('W554-F1 probe: a build-info packageManifest echoing a realistic manifest claim set (manifest also carries source/signing) no longer produces a false package_manifest_disagreement; an overlapping conflicting claim still does', (t) => {
  const root = sourceShapedRoot(t);
  const infoBase = rawInfo('beta', {
    packageManifestSha256: undefined,
    version: VERSION,
    build: BUILD,
    channel: 'beta',
    packageManifest: {
      schema: 1, version: VERSION, build: BUILD, channel: 'beta',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName,
      port: CHANNEL_PLACEMENT.beta.port,
    },
  });
  const normalised = normaliseRuntimeBuildInfo(infoBase);
  assert.ok(normalised.packageManifest, 'the build-info whitelist keeps only the plain manifest claims');
  assert.deepEqual(Object.keys(normalised.packageManifest).sort(), [
    'build', 'bundleId', 'channel', 'port', 'profileName', 'schema', 'version',
  ]);

  const minimalManifest = {
    schema: 1, version: VERSION, build: BUILD, channel: 'beta',
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName,
    port: CHANNEL_PLACEMENT.beta.port,
  };
  const minimalPath = path.join(root, 'minimal-manifest.json');
  writeFileSync(minimalPath, `${JSON.stringify(minimalManifest)}\n`, 'utf8');
  const minimalSha = sha256(`${JSON.stringify(minimalManifest)}\n`);
  const minimalInfo = {
    schema: RUNTIME_BUILD_INFO_SCHEMA, ...normalised, packageManifestSha256: minimalSha,
  };
  const minimalObs = collectReleaseProvenanceObservations({
    now: NOW, runtimeRoot: root, packageManifestPath: minimalPath, runtimeBuildInfo: minimalInfo,
  });
  const minimalMapped = mapReleaseProvenanceInput(minimalObs, { now: NOW });
  assert.equal(
    minimalMapped.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'), false,
    'the exactly-equal minimal claim set is accepted',
  );

  for (const [label, extra] of [
    ['source', { source: { commit: COMMIT, branch: 'main', trackedDirty: false } }],
    ['signing', { signing: { mode: 'ad-hoc', developerId: false, notarized: false } }],
  ]) {
    const manifest = { ...minimalManifest, ...extra };
    const manifestText = `${JSON.stringify(manifest)}\n`;
    const manifestPath = path.join(root, `realistic-${label}.json`);
    writeFileSync(manifestPath, manifestText, 'utf8');
    const info = {
      schema: RUNTIME_BUILD_INFO_SCHEMA, ...normalised, packageManifestSha256: sha256(manifestText),
    };
    const obs = collectReleaseProvenanceObservations({
      now: NOW, runtimeRoot: root, packageManifestPath: manifestPath, runtimeBuildInfo: info,
    });
    const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
    assert.equal(
      mapped.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'), false,
      `W554-F1 fixed: a matching manifest with ${label} must not yield package_manifest_disagreement`,
    );
    assert.equal(mapped.contradictions.some((entry) => entry.code === 'package_manifest_hash_disagreement'), false,
      'the manifest hash still matches');

    // Control: a genuine conflict on an overlapping whitelisted claim is still
    // a contradiction (only the whitelisted fields both sides declare compare).
    const conflictInfo = {
      ...info,
      packageManifest: { ...normalised.packageManifest, build: '999' },
    };
    const conflictObs = collectReleaseProvenanceObservations({
      now: NOW, runtimeRoot: root, packageManifestPath: manifestPath, runtimeBuildInfo: conflictInfo,
    });
    const conflictMapped = mapReleaseProvenanceInput(conflictObs, { now: NOW });
    assert.ok(
      conflictMapped.contradictions.some((entry) => entry.code === 'package_manifest_disagreement'),
      `W554-F1 control: a conflicting build claim with a realistic ${label} manifest is still package_manifest_disagreement`,
    );
  }
  t.diagnostic('W554-F1 fixed in w556: build-info packageManifest claims carry no source/signing (runtimeBuildInfo whitelist), so the adapter compares only the overlapping whitelisted claim fields; a matching realistic manifest is accepted and a conflicting claim still becomes package_manifest_disagreement. Route does not pass packageManifestPath, so this remains adapter-level.');
});

// ---------------------------------------------------------------------------
// 12. Static scope: read-only helper, no producer, no signing claim
// ---------------------------------------------------------------------------

test('W554 static scope: helper is read-only (fs read + path only), route imports only the adapter, app.js stays 16410 lines, no producer/beta packaging claim', () => {
  const helperSource = readFileSync(path.join(HERE, '../src/runtimeBuildInfo.js'), 'utf8');
  const helperCode = helperSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.deepEqual(
    [...helperSource.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]),
    ['node:fs', 'node:path'],
    'the helper imports only the fixed fs read and path',
  );
  assert.equal(
    /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|execFile|execSync|spawn\s*\(|node:sqlite|node:http|node:https|node:net|fetch\s*\(|codesign|notarytool|Gatekeeper|git\s/.test(helperCode),
    false,
    'build observation helper has no write/network/child-process/git/codesign API',
  );
  assert.ok(helperCode.includes('readFileSync'), 'only a fixed server-owned file read');
  assert.equal(/\bprocess\b|\brequest\b|\bquery\b|\bheader\b|c\.req/.test(helperCode), false,
    'the helper reads no env/request/query/header input');

  const route = readFileSync(path.join(HERE, '../src/releaseRoute.js'), 'utf8');
  assert.equal((route.match(/^import\b/gm) ?? []).length, 2, 'releaseRoute imports only the adapter + IMM-02 gate precondition');
  assert.deepEqual([...route.matchAll(/from '([^']+)';/g)].map((m) => m[1]).sort(),
    ['./evidenceGateReleasePrecondition.js', './releaseProvenanceAdapter.js']);
  assert.equal(/\bbeta\b/i.test(route), false, 'the route names no channel');
  assert.ok(route.includes('runtimeBuildInfo'));
  assert.ok(route.includes('observedBuild'));

  const adapter = readFileSync(path.join(HERE, '../src/releaseProvenanceAdapter.js'), 'utf8');
  assert.ok(adapter.includes("from './runtimeBuildInfo.js'"));
  assert.equal(adapter.includes('com.shall.controlcenter.beta'), false, 'adapter hard-codes no channel plan');
  assert.equal(/\b3999\b/.test(adapter), false, 'adapter hard-codes no beta port');
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /W378-G4 remains open/);
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /stable\|beta\|development/);
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /server-owned runtime build info/);
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /never verifies the artifact bytes, signing or install/);

  const appSource = readFileSync(path.join(HERE, '../src/app.js'), 'utf8');
  const appLines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.equal(appLines, 16410, 'app.js stays exactly at its 16410-line base');
  assert.equal(Buffer.byteLength(appSource, 'utf8'), 1018745,
    'app.js bytes are the W678Final current pin 1018745');
  assert.equal(createHash('sha256').update(appSource).digest('hex'),
    'fe0c86eaceffe17c54f60e04f7c62dc4e8a02f34df89e7785aa017e3a27eacce',
    'app.js SHA-256 is the W678Final current pin');
  assert.equal((appSource.match(/registerReleaseRoute\(app/g) ?? []).length, 1);
  assert.equal((appSource.match(/runtimeBuildInfo/g) ?? []).length, 2, 'one createApp option + one pass-through');
  assert.ok(appSource.includes('runtimeBuildInfo = null'));
  assert.ok(appSource.includes('runtimeBuildInfo,'));

  // No producer exists: packaging helpers never mention build-info, and beta
  // packaging is still not implemented (W378-G4 stays PARTIAL/OPEN).
  for (const file of [
    'scripts/v64-package-helpers.mjs', 'scripts/package-macos-dmg.sh',
    'scripts/build-windows-portable.mjs', 'scripts/shall.mjs',
  ]) {
    const source = readFileSync(path.join(REPO, file), 'utf8');
    assert.equal(/runtime-build-info|runtimeBuildInfo/.test(source), false,
      `${file} does not emit a runtime-build-info record`);
  }
  assert.equal(existsSync(path.join(REPO, RUNTIME_BUILD_INFO_FILE_NAME)), false,
    'the source checkout carries no runtime-build-info.json fixture');
  assert.equal(existsSync(path.join(REPO, 'apps/local-runtime', RUNTIME_BUILD_INFO_FILE_NAME)), false);
  assert.deepEqual(Object.keys(CHANNELS).sort(), ['development', 'stable']);
  assert.throws(() => channelPlan('beta', { version: VERSION }), /unknown channel "beta"/);

  // W554-F2 fixed in w556: the core limitation sentence now reflects the
  // server-owned runtime-build-info observation while remaining honest that it
  // is an unsigned declaration without a producer or real artifact/build proof.
  const coreLimits = RELEASE_PROVENANCE_LIMITS.join(' ');
  assert.equal(
    /no runtime route observes its own build, commit, channel or artifact hash/.test(coreLimits), false,
    'W554-F2: the stale no-observation sentence is gone',
  );
  assert.match(coreLimits, /server-owned runtime-build-info observation/i);
  assert.match(coreLimits, /unsigned declaration only/i);
  assert.match(coreLimits, /no producer emits a runtime-build-info record/i);
  assert.match(coreLimits, /verifies no real artifact bytes, build output, signing or install/i);
  assert.match(coreLimits, /W378-G4 open; partial/);
});

// ---------------------------------------------------------------------------
// 13. Pre-fix sensitivity against the unfixed ac8a380f parent
// ---------------------------------------------------------------------------

test('W554 pre-fix sensitivity: at ac8a380f there is no runtimeBuildInfo helper and the route ignores an injected build-info (fields stay missing); the fixed route observes them', async (t) => {
  const git = (args) => execFileSync('git', args, {
    cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(git(['cat-file', '-t', FIX_COMMIT]).trim(), 'commit');
  assert.equal(git(['rev-parse', `${FIX_COMMIT}^`]).trim(), PRE_FIX_COMMIT);
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', BASE_COMMIT, 'HEAD']));
  assert.doesNotThrow(() => git(['merge-base', '--is-ancestor', FIX_COMMIT, 'HEAD']));

  let helperAtParent = true;
  try {
    execFileSync('git', ['cat-file', '-e', `${PRE_FIX_COMMIT}:apps/local-runtime/src/runtimeBuildInfo.js`], {
      cwd: REPO, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch { helperAtParent = false; }
  assert.equal(helperAtParent, false, 'the runtimeBuildInfo helper does not exist at the pre-fix parent');
  assert.equal(existsSync(path.join(HERE, '../src/runtimeBuildInfo.js')), true);

  const oldAdapterSource = git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/releaseProvenanceAdapter.js`]);
  const oldRouteSource = git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/releaseRoute.js`]);
  const oldAppSource = git(['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/app.js`]);
  assert.equal(oldAdapterSource.includes('runtimeBuildInfo'), false);
  assert.equal(oldRouteSource.includes('observedBuild'), false);
  assert.equal(oldAppSource.includes('runtimeBuildInfo'), false);

  // Load the unfixed adapter/route into a temp tree (same relative import
  // layout, untouched dependency files read from the same parent commit).
  const tree = mkdtempSync(path.join(tmpdir(), 'w554-prefix-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const write = (rel, source) => {
    const dest = path.join(tree, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, source, 'utf8');
  };
  const parentFiles = [
    'apps/local-runtime/src/releaseProvenanceAdapter.js',
    'apps/local-runtime/src/releaseRoute.js',
    'apps/local-runtime/src/helpPackagedProvenance.js',
    'packages/shall-product/src/releaseProvenance.js',
    'packages/shall-product/src/helpBundle.js',
    'packages/shall-product/src/helpCenter.js',
  ];
  for (const rel of parentFiles) write(rel, git(['show', `${PRE_FIX_COMMIT}:${rel}`]));

  const oldAdapter = await import(pathToFileURL(path.join(tree, 'apps/local-runtime/src/releaseProvenanceAdapter.js')).href);
  const oldRoute = await import(pathToFileURL(path.join(tree, 'apps/local-runtime/src/releaseRoute.js')).href);

  const root = sourceShapedRoot(t);
  writeJson(path.join(root, RUNTIME_BUILD_INFO_FILE_NAME), rawInfo('beta'));
  const deps = {
    now: () => NOW,
    runtimeRoot: root,
    runtimeBuildInfo: rawInfo('beta'),
    health: () => ({ status: 'ok', app: CHANNEL_PLACEMENT.beta.appName, version: VERSION, time: NOW }),
    databaseReadiness: () => ({ ready: true, migrations: new Array(70).fill(0) }),
    readinessLatest: readinessObservation,
    runtimeVersion: VERSION,
    packageVersion: VERSION,
  };

  const oldObservations = oldAdapter.collectReleaseProvenanceObservations({ ...deps, now: NOW });
  assert.equal('runtimeBuildInfo' in oldObservations, false,
    'pre-fix collector ignores the runtimeBuildInfo option and never reads the file');
  const oldBody = oldRoute.buildReleaseProvenanceResponse(deps);
  assert.equal(oldBody.runtimeKind, 'source-checkout');
  assert.equal(oldBody.status, 'Unknown');
  assert.equal(oldBody.verified, false);
  assert.equal('observedBuild' in oldBody, false, 'pre-fix response has no observedBuild');
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
    assert.ok((oldBody.missing.fields.running ?? []).includes(field),
      `pre-fix running.${field} stays missing even with a build-info file and option`);
  }

  // The fixed modules observe the same input.
  const fixedObservations = collectReleaseProvenanceObservations({ ...deps, now: NOW });
  assert.equal(fixedObservations.runtimeBuildInfo.channel, 'beta');
  const fixedBody = buildReleaseProvenanceResponse(deps);
  assert.equal(fixedBody.observedBuild.source, 'createApp-option');
  assert.equal(fixedBody.observedBuild.channel, 'beta');
  assert.equal(fixedBody.runtimeKind, 'source-checkout');
  assert.equal(fixedBody.status, 'Unknown');
  assert.equal(fixedBody.verified, false);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
    assert.equal((fixedBody.missing.fields.running ?? []).includes(field), false,
      `fixed running.${field} is observed`);
  }
  t.diagnostic('W554 pre-fix ac8a380f: helper absent, observedBuild absent, running build/commit/channel/artifact/manifest missing; fixed 122640b9 observes them and stays Unknown.');
});
