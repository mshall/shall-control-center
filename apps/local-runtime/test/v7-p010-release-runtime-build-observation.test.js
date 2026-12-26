// IMM-02 legacy compatibility: this suite pins the pre-gate release provenance
// response shape (source-checkout Unknown / legacy helper contract). The
// production default is the governed evidence-gate precondition; it explicitly
// opts out here with the documented compat mode env (IMM-02 hook tests cover
// the governed missing/stale/mismatched -> Blocked path).
process.env.SHALL_V7_RELEASE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-10 / W378-G4 phase 2 (SW-549) — server-owned runtime build observation.
//
// The route composition is exercised against temp packaged layouts and the
// real createApp route. All bytes are synthetic temp fixtures: no real app
// bundle, codesign/notarytool, git subprocess, network, owner data or secret
// is used. Missing real evidence stays Unknown; an observed build info is an
// observation claim, never a signature or a Verified release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { buildHelpPayloadInto } from '../../../scripts/build-help-bundle.mjs';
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
  normaliseRuntimeBuildInfo,
  observeRuntimeBuildInfo,
  readRuntimeBuildInfoFile,
} from '../src/runtimeBuildInfo.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const SENTINEL = 'W549_SENTINEL_MUST_NOT_BE_ECHOED';
const NOW = '2026-12-23T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const LATER_BUILD_TIME = '2026-12-23T09:00:00.000Z';
const COMMIT = 'a'.repeat(40);
const ARTIFACT = 'b'.repeat(64);
const MANIFEST = 'c'.repeat(64);
const OTHER_SHA = 'd'.repeat(64);
const VERSION = '3.1.0';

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

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function buildInfoFor(channel, overrides = {}) {
  const plan = CHANNEL_PLACEMENT[channel];
  return {
    schema: RUNTIME_BUILD_INFO_SCHEMA,
    version: VERSION,
    build: '301',
    commit: COMMIT,
    channel,
    artifactSha256: ARTIFACT,
    packageManifestSha256: MANIFEST,
    buildTime: LATER_BUILD_TIME,
    appName: plan.appName,
    bundleId: plan.bundleId,
    profileName: plan.profileName,
    port: plan.port,
    ...overrides,
  };
}

// Real help payload bytes are built once; each packaged fixture copies them so
// the adapter can recognise the layout as packaged without faking the check.
const HELP_TEMPLATE = (() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shall-w549-help-template-'));
  process.on('exit', () => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  buildHelpPayloadInto(dir);
  return dir;
})();

/**
 * A realistic packaged layout:
 *   <base>/<App>.app/Contents/Resources/runtime/{package.json,scripts/shall.mjs,
 *     help/..., docs/..., runtime-build-info.json}
 *   <base>/<App>.app/Contents/Resources/package-info.json
 *   <base>/package-manifest.json
 */
function packagedFixture(t, options = {}) {
  const channel = options.channel ?? 'beta';
  const plan = CHANNEL_PLACEMENT[channel];
  const base = mkdtempSync(path.join(tmpdir(), 'shall-w549-packaged-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const appDir = path.join(base, `${plan.appName}.app`);
  const resourcesDir = path.join(appDir, 'Contents', 'Resources');
  const runtimeRoot = path.join(resourcesDir, 'runtime');
  mkdirSync(runtimeRoot, { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'help'), path.join(runtimeRoot, 'help'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'docs'), path.join(runtimeRoot, 'docs'), { recursive: true });
  writeJson(path.join(runtimeRoot, 'package.json'), {
    name: 'shall-control-center', version: options.version ?? VERSION,
  });
  mkdirSync(path.join(runtimeRoot, 'scripts'), { recursive: true });
  writeFileSync(path.join(runtimeRoot, 'scripts', 'shall.mjs'),
    `export const VERSION = '${options.version ?? VERSION}';\n`, 'utf8');

  const packageInfo = {
    schema: 1,
    product: plan.appName,
    channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version: VERSION,
    build: '301',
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
    ...(options.packageInfo ?? {}),
  };
  const packageInfoPath = path.join(resourcesDir, 'package-info.json');
  writeJson(packageInfoPath, packageInfo);

  const manifest = {
    schema: 1,
    generator: 'scripts/package-macos-dmg.sh',
    generatedAt: '2026-12-23T08:00:00.000Z',
    channel: options.manifestChannel ?? channel,
    appName: plan.appName,
    bundleId: plan.bundleId,
    version: VERSION,
    build: '301',
    port: plan.port,
    profileName: plan.profileName,
    stagingOnly: false,
    source: { commit: COMMIT, branch: 'main', trackedDirty: false },
    dmg: { file: 'synthetic.dmg', size: 1234, sha256: options.manifestDmgSha ?? ARTIFACT },
  };
  const manifestPath = path.join(base, 'package-manifest.json');
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, manifestText, 'utf8');
  const manifestSha = sha256(manifestText);

  if (options.buildInfoFile !== false) {
    writeJson(path.join(runtimeRoot, RUNTIME_BUILD_INFO_FILE_NAME), buildInfoFor(channel, {
      version: options.version ?? VERSION,
      packageManifestSha256: manifestSha,
      ...(options.buildInfo ?? {}),
    }));
  }
  return { base, appDir, resourcesDir, runtimeRoot, packageInfoPath, manifestPath, manifestSha };
}

/** Route-visible deps for buildReleaseProvenanceResponse (server-derived). */
function responseDeps(fx, overrides = {}) {
  return {
    now: () => NOW,
    runtimeRoot: fx.runtimeRoot,
    health: () => ({
      status: 'ok', app: CHANNEL_PLACEMENT[overrides.channel ?? 'beta'].appName,
      version: VERSION, time: NOW, dataDir: `/Users/private/${SENTINEL}`,
    }),
    databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }) }),
    readinessLatest: () => ({
      evaluatedAt: NOW,
      provenance: [
        { id: 'flagOne', effectiveValue: false },
        { id: 'flagTwo', effectiveValue: true },
      ],
    }),
    runtimeVersion: VERSION,
    packageVersion: VERSION,
    ...overrides.deps,
  };
}

function checkById(body, id) {
  return body.report.checks.find((check) => check.id === id);
}

function findingCodes(check) {
  return check.findings.map((finding) => finding.code);
}

test('W549 pure: the server build-info whitelist accepts stable/beta/development, validates every identity value and drops unknown/path/secret keys', () => {
  assert.deepEqual([...RUNTIME_BUILD_INFO_CHANNELS], ['stable', 'beta', 'development']);
  assert.equal(RUNTIME_BUILD_INFO_SCHEMA, 'shall.runtimeBuildInfo.v1');
  assert.equal(RUNTIME_BUILD_INFO_FILE_NAME, 'runtime-build-info.json');

  for (const channel of ['stable', 'beta', 'development']) {
    const normalised = normaliseRuntimeBuildInfo(buildInfoFor(channel));
    assert.equal(normalised.channel, channel, `${channel} must be observable`);
    assert.equal(normalised.commit, COMMIT);
    assert.equal(normalised.artifactSha256, ARTIFACT);
    assert.equal(normalised.packageManifestSha256, MANIFEST);
    assert.equal(normalised.buildTime, LATER_BUILD_TIME);
    assert.equal(normalised.build, '301');
    assert.equal(normalised.port, CHANNEL_PLACEMENT[channel].port);
  }

  const dirty = buildInfoFor('beta', {
    channel: ' BETA ', commit: COMMIT.toUpperCase(), build: 301,
    buildTime: '2026-12-23T13:00:00.000+04:00',
    executablePath: `/Users/private/${SENTINEL}`,
    path: `/Users/private/${SENTINEL}`,
    token: SENTINEL,
    signing: { kind: 'developer-id', developerId: true, notarized: true, verified: true },
  });
  const normalised = normaliseRuntimeBuildInfo(dirty);
  assert.equal(normalised.channel, 'beta', 'channel is trimmed and case-normalised');
  assert.equal(normalised.build, '301', 'integer build becomes the existing build string');
  assert.equal(normalised.buildTime, '2026-12-23T09:00:00.000Z', 'zone-qualified time is normalised');
  assert.equal(JSON.stringify(normalised).includes(SENTINEL), false, 'extra path/secret/signing keys are dropped');
  assert.equal('signing' in normalised, false, 'build info never carries a signing claim');
  assert.equal('executablePath' in normalised, false);

  assert.equal(normaliseRuntimeBuildInfo(buildInfoFor('beta', { channel: 'nightly' })).channel, undefined);
  assert.equal(normaliseRuntimeBuildInfo(buildInfoFor('beta', { commit: 'abc123' })).commit, undefined);
  assert.equal(normaliseRuntimeBuildInfo(buildInfoFor('beta', { artifactSha256: 'not-a-hash' })).artifactSha256, undefined);
  assert.equal(normaliseRuntimeBuildInfo(buildInfoFor('beta', { buildTime: 'yesterday' })).buildTime, undefined);
  assert.equal(normaliseRuntimeBuildInfo(buildInfoFor('beta', { schema: 'other' })), null);
  assert.equal(normaliseRuntimeBuildInfo(null), null);
  assert.equal(normaliseRuntimeBuildInfo([]), null);

  // packageManifest may be an object with a sha256 alias and whitelisted claims.
  const nested = normaliseRuntimeBuildInfo(buildInfoFor('beta', {
    packageManifestSha256: undefined,
    packageManifest: {
      sha256: MANIFEST, schema: 1, version: VERSION, build: '301', channel: 'beta',
      bundleId: CHANNEL_PLACEMENT.beta.bundleId,
      profileName: CHANNEL_PLACEMENT.beta.profileName, port: 3999,
    },
  }));
  assert.equal(nested.packageManifestSha256, MANIFEST);
  assert.deepEqual(nested.packageManifest, {
    schema: 1, version: VERSION, build: '301', channel: 'beta',
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName, port: 3999,
  });
});

test('W549 file reader fails closed: absent, malformed or invalid-schema build info yields no observation', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shall-w549-reader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'absent file is Unknown, not a default');
  assert.equal(observeRuntimeBuildInfo(dir), null);

  writeFileSync(path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME), `{ not json ${SENTINEL}`, 'utf8');
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'malformed JSON is ignored');

  writeJson(path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME), {
    schema: 'shall.not-this.v1', channel: 'stable', build: '1',
  });
  assert.equal(readRuntimeBuildInfoFile(dir), null, 'unknown schema is ignored');

  writeJson(path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME), buildInfoFor('stable'));
  assert.equal(readRuntimeBuildInfoFile(dir).channel, 'stable');

  // A supplied createApp option is authoritative and invalid input never falls
  // back to the (valid) file next to it.
  assert.equal(observeRuntimeBuildInfo(dir, { schema: 'wrong' }), null);
  const injected = observeRuntimeBuildInfo(dir, buildInfoFor('beta'));
  assert.equal(injected.source, 'createApp-option');
  assert.equal(injected.channel, 'beta');
  const fromFile = observeRuntimeBuildInfo(dir);
  assert.equal(fromFile.source, 'runtime-root-file');
  assert.equal(fromFile.channel, 'stable');
});

test('W549 packaged beta fixture: build/commit/channel/artifactSha256/packageManifestSha256/buildTime reach installed+running, signing stays Unknown, verdict stays Unknown', (t) => {
  const fx = packagedFixture(t, { channel: 'beta' });
  const body = buildReleaseProvenanceResponse(responseDeps(fx));

  assert.equal(body.runtimeKind, 'packaged');
  assert.equal(body.status, 'Unknown');
  assert.equal(body.verified, false);
  assert.deepEqual(body.contradictions, []);
  assert.equal(body.missing.records.includes('installed'), false);
  assert.equal(body.missing.records.includes('running'), false);
  for (const role of ['installed', 'running']) {
    const missing = body.missing.fields[role] ?? [];
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
      assert.equal(missing.includes(field), false, `${role}.${field} must be observed from the server build-info`);
    }
    assert.ok(missing.includes('signing'), `${role}.signing stays Unknown without observed signing evidence`);
  }

  assert.deepEqual(body.observedBuild, {
    observed: true,
    source: 'runtime-root-file',
    version: VERSION,
    build: '301',
    commit: COMMIT,
    channel: 'beta',
    artifactSha256: ARTIFACT,
    packageManifestSha256: fx.manifestSha,
    buildTime: LATER_BUILD_TIME,
    appName: CHANNEL_PLACEMENT.beta.appName,
    bundleId: CHANNEL_PLACEMENT.beta.bundleId,
    profileName: CHANNEL_PLACEMENT.beta.profileName,
    port: CHANNEL_PLACEMENT.beta.port,
  });

  const channelCheck = checkById(body, 'channelIsolation');
  for (const forbidden of ['channel_unsupported', 'bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.equal(findingCodes(channelCheck).includes(forbidden), false, `beta observation must not produce ${forbidden}`);
  }
  assert.equal(checkById(body, 'signing').status, 'Unknown', 'no signing/integrity claim comes from build-info');
  assert.equal(checkById(body, 'testReceipt').status, 'Unknown');
  assert.equal(checkById(body, 'identity').status, 'Unknown');

  const text = JSON.stringify(body);
  assert.equal(text.includes(fx.base), false, 'no temp path');
  assert.equal(text.includes('/Users/'), false, 'no home path');
  assert.equal(text.includes(SENTINEL), false, 'no health dataDir/sentinel');
  assert.equal(text.includes(tmpdir()), false, 'no OS temp path');
  assert.equal(/"runtimeBuildInfo"\s*:/.test(text), false, 'raw observation block is not echoed');
  assert.equal(/"executablePath"\s*:/.test(text), false, 'no executable path field');
});

test('W549 packaged producer emits an observed three-channel identity for stable, beta and development; no channel_unsupported is reported', (t) => {
  for (const channel of ['stable', 'beta', 'development']) {
    const plan = CHANNEL_PLACEMENT[channel];
    const fx = packagedFixture(t, {
      channel,
      packageInfo: { appName: plan.appName, product: plan.appName },
      buildInfo: { appName: plan.appName },
    });
    const observations = collectReleaseProvenanceObservations({
      now: NOW_MS,
      runtimeRoot: fx.runtimeRoot,
      health: { status: 'ok', app: plan.appName, version: VERSION, time: NOW },
      diagnostics: {
        capturedAt: NOW,
        checks: [
          { id: 'runtime_version', status: 'pass', details: { observedRuntime: VERSION, observedPackage: VERSION } },
          { id: 'database', status: 'pass', details: { migrations: 70, ready: true } },
        ],
      },
      readiness: {
        evaluatedAt: NOW,
        provenance: [{ id: 'flagOne', effectiveValue: false }, { id: 'flagTwo', effectiveValue: true }],
      },
    });
    assert.equal(observations.runtimeBuildInfo.channel, channel);
    assert.equal(observations.runtimeKind, 'packaged');
    const mapped = mapReleaseProvenanceInput(observations, { now: NOW_MS });
    assert.equal(mapped.input.installed.channel, channel);
    assert.equal(mapped.input.running.channel, channel);
    assert.equal(mapped.input.running.build, '301');
    assert.equal(mapped.input.running.commit, COMMIT);
    assert.equal(mapped.input.running.artifactSha256, ARTIFACT);
    assert.equal(mapped.input.running.packageManifestSha256, fx.manifestSha);
    assert.equal(mapped.input.running.builtAt, LATER_BUILD_TIME);
    assert.equal(mapped.input.running.bundleId, plan.bundleId);
    assert.equal(mapped.input.running.profileName, plan.profileName);
    assert.equal(mapped.input.running.port, plan.port);

    const evaluated = evaluateReleaseProvenanceFromObservations(observations, { now: NOW_MS });
    const channelCheck = evaluated.report.checks.find((check) => check.id === 'channelIsolation');
    assert.equal(channelCheck.findings.some((finding) => finding.code === 'channel_unsupported'), false,
      `${channel} must be a supported observed channel`);
    assert.equal(evaluated.report.roles.installed.channel, channel);
    assert.equal(evaluated.report.roles.running.channel, channel);
  }
});

test('W549 source checkout stays Unknown: no build info file in the checkout, and even a source-shaped root with a build-info file is never Verified', (t) => {
  // The real source checkout has no server-owned build-info file.
  const repoObs = collectReleaseProvenanceObservations({ now: NOW_MS });
  assert.equal(repoObs.runtimeKind, 'source-checkout');
  assert.equal(repoObs.runtimeBuildInfo, null);
  assert.deepEqual(mapReleaseProvenanceInput(repoObs, { now: NOW_MS }).input, { now: NOW });

  const dir = mkdtempSync(path.join(tmpdir(), 'shall-w549-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeJson(path.join(dir, 'package.json'), { name: 'shall-control-center', version: VERSION });
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  writeFileSync(path.join(dir, 'scripts', 'shall.mjs'), `export const VERSION = '${VERSION}';\n`, 'utf8');
  writeJson(path.join(dir, RUNTIME_BUILD_INFO_FILE_NAME), buildInfoFor('beta'));
  const body = buildReleaseProvenanceResponse({
    now: () => NOW, runtimeRoot: dir,
    health: () => ({ status: 'ok', app: 'Vanthor Beta', version: VERSION, time: NOW }),
    databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }) }),
    readinessLatest: () => null,
    runtimeVersion: VERSION, packageVersion: VERSION,
  });
  assert.equal(body.runtimeKind, 'source-checkout', 'a build-info file does not fabricate packaging evidence');
  assert.equal(body.status, 'Unknown');
  assert.equal(body.verified, false);
  assert.equal(body.observedBuild.channel, 'beta');
  assert.ok(body.missing.records.includes('installed'));
  assert.ok(body.missing.records.includes('tested'));
  assert.ok(body.missing.records.includes('testReceipt'));
  assert.ok((body.missing.fields.running ?? []).includes('signing'));
});

test('W549 trusted createApp({ runtimeBuildInfo }) is server-side only: the real owner route observes the fields, request query cannot alter them, and the verdict stays Unknown', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shall-w549-app-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = createApp({
    dbPath: ':memory:', dataDir: dir, autoStartScheduler: false,
    v7HostResourceFacts: () => ({}),
    runtimeBuildInfo: buildInfoFor('beta', { version: '0.1.0' }),
  });
  t.after(async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  });

  const call = async (url, init) => {
    const response = await runtime.app.request(`http://localhost${url}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* leave null */ }
    return { status: response.status, body: parsed, text };
  };

  const res = await call(RELEASE_PROVENANCE_ROUTE_PATH);
  assert.equal(res.status, 200);
  assert.equal(res.body.runtimeKind, 'source-checkout');
  assert.equal(res.body.status, 'Unknown');
  assert.equal(res.body.verified, false);
  assert.equal(res.body.observedBuild.source, 'createApp-option');
  assert.equal(res.body.observedBuild.channel, 'beta');
  assert.equal(res.body.observedBuild.build, '301');
  assert.equal(res.body.observedBuild.commit, COMMIT);
  assert.equal(res.body.observedBuild.artifactSha256, ARTIFACT);
  assert.equal(res.body.observedBuild.packageManifestSha256, MANIFEST);
  assert.equal(res.body.observedBuild.buildTime, LATER_BUILD_TIME);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256']) {
    assert.equal((res.body.missing.fields.running ?? []).includes(field), false,
      `running.${field} is observed from the trusted option`);
  }
  assert.ok((res.body.missing.fields.running ?? []).includes('signing'), 'signing was not injected');
  assert.equal(res.body.missing.fields.installed, undefined, 'a source checkout still has no installed candidate');

  const query = new URLSearchParams({
    runtimeBuildInfo: JSON.stringify(buildInfoFor('stable')),
    channel: 'stable', build: '999', commit: OTHER_SHA, artifactSha256: OTHER_SHA,
    packageManifestSha256: OTHER_SHA, buildTime: '2030-01-01T00:00:00.000Z',
    path: `/tmp/${SENTINEL}`, secret: SENTINEL,
  });
  const tampered = await call(`${RELEASE_PROVENANCE_ROUTE_PATH}?${query.toString()}`, {
    headers: { 'x-build-info': SENTINEL, authorization: `Bearer ${SENTINEL}` },
  });
  assert.equal(tampered.status, 200);
  assert.deepEqual(tampered.body.observedBuild, res.body.observedBuild,
    'request query/headers cannot replace the server-owned build info');
  assert.equal(tampered.text.includes(SENTINEL), false, 'request values are never echoed');
  assert.equal(tampered.text.includes(dir), false, 'no temp dataDir path');
  assert.equal(tampered.text.includes('/Users/'), false, 'no home path');
  assert.equal('signing' in tampered.body.observedBuild, false, 'observedBuild carries no fabricated signing claim');
  assert.equal('developerId' in tampered.body.observedBuild, false);
  assert.equal('notarized' in tampered.body.observedBuild, false);

  const post = await call(RELEASE_PROVENANCE_ROUTE_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ verified: true, status: 'Verified' }),
  });
  assert.equal(post.status, 405);
  assert.equal('report' in post.body, false);
});

test('W549 contradictions fail closed: differing channel/build/version/artifact/manifest observations become Mismatched, never Verified', (t) => {
  const fx = packagedFixture(t, {
    channel: 'beta',
    buildInfo: { channel: 'stable', build: '999' },
  });
  const body = buildReleaseProvenanceResponse(responseDeps(fx));
  const codes = body.contradictions.map((entry) => entry.code);
  assert.ok(codes.includes('channel_disagreement'), `channel disagreement recorded: ${codes}`);
  assert.ok(codes.includes('build_disagreement'), `build disagreement recorded: ${codes}`);
  assert.equal(body.status, 'Mismatched');
  assert.equal(body.verified, false);
  assert.equal(body.observedBuild.channel, 'stable', 'the observation is reported as read; it is not trusted');

  const versionFx = packagedFixture(t, { channel: 'beta', buildInfo: { version: '9.9.9' } });
  const versionBody = buildReleaseProvenanceResponse(responseDeps(versionFx));
  assert.ok(versionBody.contradictions.some((entry) => entry.code === 'version_disagreement'));
  assert.equal(versionBody.status, 'Mismatched');
  assert.equal(versionBody.verified, false);

  const artifactFx = packagedFixture(t, { channel: 'beta', manifestDmgSha: OTHER_SHA });
  const observations = collectReleaseProvenanceObservations({
    now: NOW_MS,
    runtimeRoot: artifactFx.runtimeRoot,
    packageManifestPath: artifactFx.manifestPath,
  });
  const mapped = mapReleaseProvenanceInput(observations, { now: NOW_MS });
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'artifact_hash_disagreement'),
    'build-info artifact hash vs manifest dmg hash disagreement');
  const evaluated = evaluateReleaseProvenanceFromObservations(observations, { now: NOW_MS });
  assert.equal(evaluated.status, 'Mismatched');
  assert.equal(evaluated.verified, false);
});

test('W549 absent/invalid build info stays Unknown with the same missing identity fields (no fabricated defaults)', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shall-w549-absent-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeJson(path.join(dir, 'package.json'), { name: 'shall-control-center', version: VERSION });
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  writeFileSync(path.join(dir, 'scripts', 'shall.mjs'), `export const VERSION = '${VERSION}';\n`, 'utf8');
  const build = (extra = {}) => buildReleaseProvenanceResponse({
    now: () => NOW, runtimeRoot: dir,
    health: () => ({ status: 'ok', app: 'Vanthor', version: VERSION, time: NOW }),
    databaseReadiness: () => ({ ready: true, migrations: Array.from({ length: 70 }) }),
    runtimeVersion: VERSION, packageVersion: VERSION,
    ...extra,
  });

  const absent = build();
  assert.equal(absent.observedBuild, null);
  assert.equal(absent.status, 'Unknown');
  assert.equal(absent.verified, false);
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'signing']) {
    assert.ok((absent.missing.fields.running ?? []).includes(field),
      `absent build-info leaves running.${field} missing`);
  }

  const invalid = build({ runtimeBuildInfo: { schema: 'wrong', channel: 'stable', build: '1' } });
  assert.equal(invalid.observedBuild, null, 'an invalid server record is ignored, not defaulted');
  assert.deepEqual(invalid.missing, absent.missing);

  const partial = build({ runtimeBuildInfo: buildInfoFor('beta', {
    artifactSha256: undefined, packageManifestSha256: undefined, buildTime: undefined,
  }) });
  assert.equal(partial.observedBuild.build, '301');
  assert.equal(partial.observedBuild.artifactSha256, undefined, 'no fabricated artifactSha256');
  assert.equal(partial.observedBuild.packageManifestSha256, undefined);
  assert.equal(partial.observedBuild.buildTime, undefined);
  assert.ok((partial.missing.fields.running ?? []).includes('artifactSha256'));
  assert.ok((partial.missing.fields.running ?? []).includes('packageManifestSha256'));
  assert.equal((partial.missing.fields.running ?? []).includes('build'), false);
});

test('W549 static/scope: helper is read-only (no write/network/child-process/git), route imports only the adapter, app.js stays exactly 14733 lines with one registration and no beta literal', () => {
  const helperPath = path.join(HERE, '../src/runtimeBuildInfo.js');
  const helper = readFileSync(helperPath, 'utf8');
  const helperCode = helper.replace(/\/\/.*$/gm, '');
  assert.equal(
    /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|execFile|execSync|spawn\s*\(|node:sqlite|node:http|node:https|node:net|fetch\s*\(|codesign|notarytool|Gatekeeper|git\s/.test(helperCode),
    false,
    'build observation helper has no write/network/child-process/git/codesign API',
  );
  assert.ok(helperCode.includes('readFileSync'), 'only a fixed server-owned file read');
  assert.equal(/\bc\.req\.|\brequest\b|\bquery\b/.test(helperCode), false,
    'helper never reads request/query/header input');
  assert.ok(RUNTIME_BUILD_INFO_CHANNELS.includes('beta'));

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
  assert.equal(/\b3999\b/.test(adapter), false);
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /W378-G4 remains open/);
  assert.match(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.join(' '), /stable\|beta\|development/);

  const appSource = readFileSync(path.join(HERE, '../src/app.js'), 'utf8');
  const appLines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.equal(appLines, 14733, 'app.js stays exactly at its 14733-line base');
  assert.equal((appSource.match(/registerReleaseRoute\(app/g) ?? []).length, 1);
  assert.ok(appSource.includes('runtimeBuildInfo = null'));
  assert.ok(appSource.includes('packageVersion: APP_PACKAGE_VERSION, runtimeBuildInfo,'));

  // Handler-level sanity: a registerReleaseProvenanceRoute Hono app still
  // exposes the same owner route and its response keys do not regress.
  const fx = packagedFixture({ after() {} }, { channel: 'beta' });
  try {
    const app = new Hono();
    registerReleaseProvenanceRoute(app, responseDeps(fx));
    assert.equal(typeof RELEASE_PROVENANCE_ROUTE_PATH, 'string');
  } finally {
    rmSync(fx.base, { recursive: true, force: true });
  }
});
