// V7.1 P0-10 / G1 — release-provenance adapter tests (SW-386).
//
// These tests use only synthetic temp fixtures: a real help payload built by
// scripts/build-help-bundle.mjs into a temp runtime root, synthetic
// package-info.json / package-manifest.json metadata and synthetic route
// payloads. No real installed app, codesign, notarytool, network, database or
// owner data is touched. All temp directories are removed by t.after().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHelpPayloadInto } from '../../../scripts/build-help-bundle.mjs';
import {
  collectReleaseProvenanceObservations,
  mapReleaseProvenanceInput,
  evaluateReleaseProvenanceFromObservations,
  ReleaseProvenanceAdapterError,
  RELEASE_PROVENANCE_ADAPTER_SCHEMA,
  RELEASE_PROVENANCE_ADAPTER_OBSERVATIONS_SCHEMA,
  RELEASE_PROVENANCE_ADAPTER_DEFAULT_RUNTIME_ROOT,
  RELEASE_PROVENANCE_ADAPTER_LIMITATIONS,
  RELEASE_PROVENANCE_ADAPTER_RUNTIME_KINDS,
} from '../src/releaseProvenanceAdapter.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const LATER_8_DAYS = NOW + 8 * 24 * 60 * 60 * 1000;
const LATER_8_DAYS_ISO = new Date(LATER_8_DAYS).toISOString();
const COMMIT = 'a'.repeat(40);
const DMG_SHA = 'b'.repeat(64);
const SENTINEL = 'SENTINEL-CONTENT-MUST-NEVER-LEAK-386';
// schema_migrations.version of the 69th migration. Migration 0068 is unused, so
// the applied-row count is 68 while the head ordinal is 69.
const MIGRATION_HEAD = '0071_v8_marketplace_favorites_collections';

const CHANNEL_PLANS = {
  stable: {
    channel: 'stable',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    port: 3995,
    appName: 'Shall Control Center',
  },
  development: {
    channel: 'development',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
    appName: 'Shall Control Center Dev',
  },
  beta: {
    channel: 'beta',
    bundleId: 'com.shall.controlcenter.beta',
    profileName: 'shall-control-center-beta',
    port: 3999,
    appName: 'Shall Control Center Beta',
  },
};

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function checkById(report, id) {
  return report.checks.find((entry) => entry.id === id);
}

function findingCodes(check) {
  return check.findings.map((finding) => finding.code);
}

// A real help payload is built once into a temp template; each packaged test
// copies those bytes into its own temp runtime root.
const HELP_TEMPLATE = (() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shall-release-provenance-help-template-'));
  process.on('exit', () => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  });
  buildHelpPayloadInto(dir);
  return dir;
})();

function copyHelpPayload(runtimeRoot) {
  cpSync(path.join(HELP_TEMPLATE, 'help'), path.join(runtimeRoot, 'help'), { recursive: true });
  cpSync(path.join(HELP_TEMPLATE, 'docs'), path.join(runtimeRoot, 'docs'), { recursive: true });
}

/**
 * Build a synthetic packaged runtime layout:
 *   <base>/<App>.app/Contents/Resources/runtime/{package.json,scripts/shall.mjs,help/...}
 *   <base>/<App>.app/Contents/Resources/package-info.json
 *   <base>/package-manifest.json
 */
function packagedFixture(t, options = {}) {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'shall-release-provenance-adapter-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));

  const channel = options.channel ?? 'stable';
  const plan = CHANNEL_PLANS[channel]
    ?? { ...CHANNEL_PLANS.stable, channel, appName: 'Shall Control Center' };
  const placement = options.placement ?? {
    channel,
    bundleId: plan.bundleId,
    profileName: plan.profileName,
    port: plan.port,
  };
  const appName = options.appName ?? plan.appName;
  const appDir = path.join(baseDir, `${appName}.app`);
  const resourcesDir = path.join(appDir, 'Contents', 'Resources');
  const runtimeRoot = path.join(resourcesDir, 'runtime');
  mkdirSync(runtimeRoot, { recursive: true });
  copyHelpPayload(runtimeRoot);

  const version = options.version ?? '3.1.0';
  const packageJsonVersion = options.packageJsonVersion ?? version;
  const cliVersion = options.cliVersion ?? version;
  const packageInfoVersion = options.packageInfoVersion ?? version;
  const manifestVersion = options.manifestVersion ?? version;
  const healthVersion = options.healthVersion ?? version;

  writeJson(path.join(runtimeRoot, 'package.json'), { name: 'shall-control-center', version: packageJsonVersion });
  mkdirSync(path.join(runtimeRoot, 'scripts'), { recursive: true });
  writeFileSync(path.join(runtimeRoot, 'scripts', 'shall.mjs'), `export const VERSION = '${cliVersion}';\n`, 'utf8');

  const signingMode = options.signingMode ?? 'developer-id';
  const hasSigning = signingMode !== 'none';
  const developerId = options.developerId !== undefined
    ? options.developerId
    : signingMode === 'developer-id';
  const notarized = options.notarized !== undefined
    ? options.notarized
    : signingMode === 'developer-id';
  const codesignVerified = options.codesignVerified !== undefined
    ? options.codesignVerified
    : (signingMode === 'developer-id' || signingMode === 'ad-hoc');
  const sourceTrackedDirty = options.sourceTrackedDirty ?? false;

  const packageInfo = {
    schema: 1,
    product: appName,
    channel,
    appName,
    bundleId: placement.bundleId,
    version: packageInfoVersion,
    build: options.build ?? '301',
    profileName: placement.profileName,
    port: placement.port,
    sourceCommit: COMMIT,
    sourceBranch: 'main',
    sourceTrackedDirty,
    bundledNodeVersion: 'v24.15.0',
    bundledNodePlatform: 'darwin-arm64',
    staging: false,
    ...(hasSigning ? { signing: signingMode, notarized, developerId } : {}),
  };
  const packageInfoPath = path.join(resourcesDir, 'package-info.json');
  writeJson(packageInfoPath, packageInfo);

  const manifest = {
    schema: 1,
    generator: 'scripts/package-macos-dmg.sh',
    generatedAt: '2026-12-23T09:00:00.000Z',
    channel,
    appName,
    bundleId: placement.bundleId,
    version: manifestVersion,
    build: options.build ?? '301',
    port: placement.port,
    profileName: placement.profileName,
    ...(hasSigning ? { signing: { mode: signingMode, developerId, notarized } } : {}),
    stagingOnly: false,
    source: { commit: COMMIT, branch: 'main', trackedDirty: sourceTrackedDirty },
    verification: { codesignVerified: hasSigning ? codesignVerified : null },
    dmg: { file: 'Shall-Control-Center-3.1.0.dmg', size: 1234, sha256: DMG_SHA },
    app: {
      directory: `${appName}.app`,
      fileCount: 1,
      symlinkCount: 0,
      totalBytes: 10,
      files: [{ path: 'Contents/Resources/private-note.txt', size: 10, sha256: 'c'.repeat(64) }],
      symlinks: [],
    },
  };
  const manifestPath = path.join(baseDir, 'package-manifest.json');
  writeJson(manifestPath, manifest);

  return {
    baseDir,
    appDir,
    resourcesDir,
    runtimeRoot,
    packageInfoPath,
    manifestPath,
    channel,
    appName,
    placement,
    version,
    packageJsonVersion,
    cliVersion,
    packageInfoVersion,
    manifestVersion,
    healthVersion,
  };
}

/** Synthetic route payloads as an owner route would receive them. */
function runtimeFacts(fx, overrides = {}) {
  const capturedAt = overrides.capturedAt ?? NOW_ISO;
  const healthVersion = overrides.healthVersion ?? fx.healthVersion;
  const observedPackage = overrides.observedPackage ?? fx.packageJsonVersion;
  const migrations = overrides.migrations ?? 70;
  const migrationHead = overrides.migrationHead ?? MIGRATION_HEAD;

  const health = {
    status: 'ok',
    app: fx.appName,
    version: healthVersion,
    time: overrides.healthTime ?? capturedAt,
    dataProfile: { id: fx.placement.profileName, dataDir: `/Users/example/${SENTINEL}` },
    promptText: SENTINEL,
  };
  const diagnostics = {
    schemaVersion: 1,
    kind: 'shall.runtime-diagnostics',
    capturedAt: overrides.diagnosticsCapturedAt ?? capturedAt,
    overall: { status: 'ready', summary: SENTINEL },
    counts: { pass: 9, warn: 0, fail: 0, untested: 1, total: 10 },
    checks: [
      {
        id: 'runtime_version',
        status: 'pass',
        summary: SENTINEL,
        details: {
          expected: healthVersion,
          observedRuntime: healthVersion,
          observedPackage,
          match: true,
          secretNote: SENTINEL,
        },
        findings: [{ code: SENTINEL }],
      },
      {
        id: 'database',
        status: 'pass',
        summary: SENTINEL,
        details: { migrations, migrationHead, ready: true, exists: true, readable: true, integrityOk: true, path: `/tmp/${SENTINEL}` },
        findings: [],
      },
      { id: 'bundle', status: 'pass', summary: SENTINEL, details: {}, findings: [] },
    ],
  };
  const readiness = {
    readiness: {
      schema: 'shall.v7ExecutionReadiness.snapshot.v1',
      evaluatedAt: overrides.readinessEvaluatedAt ?? capturedAt,
      provenance: [
        { id: 'flagOne', effectiveValue: false, source: 'runtime', observedAt: capturedAt, detail: SENTINEL },
        { id: 'flagTwo', effectiveValue: true, source: 'runtime', observedAt: capturedAt, detail: SENTINEL },
      ],
      statusByFlag: { flagOne: 'Disabled', flagTwo: 'Enabled' },
      secretNote: SENTINEL,
    },
  };
  const updateStatus = overrides.updateStatus ?? {
    ok: true,
    version: fx.version,
    channel: fx.channel,
    dataSchemaVersion: 1,
    revision: 0,
    backupId: null,
    previousVersion: null,
    installedAt: NOW_ISO,
    autoInstall: false,
    pendingConsent: false,
    backups: [],
    stagedCandidates: { stable: [], beta: [], development: [] },
    audit: { count: 1, recent: [{ message: SENTINEL }] },
    activeTasks: 0,
  };

  return {
    health,
    diagnostics,
    readiness,
    updateStatus,
    channelSettings: overrides.channelSettings !== undefined ? overrides.channelSettings : fx.placement,
    executablePath: overrides.executablePath !== undefined
      ? overrides.executablePath
      : `/Applications/${fx.appName}.app/Contents/MacOS/Shall`,
  };
}

function collectFromFixture(fx, facts, extra = {}) {
  return collectReleaseProvenanceObservations({
    now: extra.now ?? NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
    ...facts,
    ...(extra.attestations ? { attestations: extra.attestations } : {}),
  });
}

/**
 * Build complete caller attestations from the mapped installed candidate:
 * tested record, available record (same exact candidate, up-to-date),
 * a fresh passed receipt and a matching Dock pin. Every value is derived from
 * the synthetic package fixture — never from ambient state.
 */
function completeEvaluation(fx, factOverrides = {}, evalOptions = {}) {
  const now = evalOptions.now ?? NOW;
  const facts = runtimeFacts(fx, factOverrides);
  const baseObs = collectFromFixture(fx, facts, { now });
  const baseMapped = mapReleaseProvenanceInput(baseObs, { now });
  const installed = baseMapped.input.installed;
  assert.ok(installed, 'packaged fixture must map an installed candidate');

  const testedAt = evalOptions.receiptTestedAt ?? new Date(now).toISOString();
  const attestations = {
    tested: installed,
    available: installed,
    testReceipt: {
      id: 'receipt-2026-12-23-001',
      testedAt,
      outcome: evalOptions.receiptOutcome ?? 'passed',
      candidate: installed,
      note: SENTINEL,
    },
    ...(installed.executablePath && installed.bundleId
      ? { dockPin: { pinnedExecutablePath: installed.executablePath, pinnedBundleId: installed.bundleId } }
      : {}),
  };
  const obs = collectFromFixture(fx, facts, { now, attestations });
  return {
    obs,
    mapped: mapReleaseProvenanceInput(obs, { now }),
    ev: evaluateReleaseProvenanceFromObservations(obs, { now }),
  };
}

function treeDigest(root) {
  const lines = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) lines.push(`${path.relative(root, full)}:${sha256(readFileSync(full))}`);
      else if (entry.isSymbolicLink()) lines.push(`${path.relative(root, full)}:symlink`);
    }
  };
  walk(root);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 1-2. source checkout is honest
// ---------------------------------------------------------------------------

test('repo checkout is source-checkout: package/CLI semver is read, no packaged facts exist, evaluation is Unknown', (t) => {
  const repoPkg = readJson(path.join(REPO_ROOT, 'package.json'));
  const cliSource = readFileSync(path.join(REPO_ROOT, 'scripts', 'shall.mjs'), 'utf8');
  const cliVersion = /export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(cliSource)?.[1] ?? null;

  assert.equal(RELEASE_PROVENANCE_ADAPTER_DEFAULT_RUNTIME_ROOT, REPO_ROOT);
  assert.equal(RELEASE_PROVENANCE_ADAPTER_SCHEMA, 'shall.releaseProvenanceAdapter.v1');
  assert.deepEqual([...RELEASE_PROVENANCE_ADAPTER_RUNTIME_KINDS].sort(), [
    'packaged', 'source-checkout', 'unverified-package',
  ]);
  assert.ok(RELEASE_PROVENANCE_ADAPTER_LIMITATIONS.length >= 8);

  const obs = collectReleaseProvenanceObservations({ now: NOW });
  assert.equal(obs.schema, RELEASE_PROVENANCE_ADAPTER_OBSERVATIONS_SCHEMA);
  assert.equal(obs.capturedAt, NOW_ISO);
  assert.equal(obs.runtimeKind, 'source-checkout');
  assert.equal(obs.runtime.packageJsonVersion, repoPkg.version);
  assert.equal(obs.runtime.cliVersion, cliVersion);
  assert.equal(obs.runtime.cliVersion, repoPkg.version);
  assert.equal(obs.help.packaged, false);
  assert.equal(obs.help.metadataPresent, false);
  assert.equal(obs.help.reason, 'metadata-missing');
  assert.equal(obs.packageInfo, null, 'a source checkout must not pick up an ancestor package-info.json');
  assert.equal(obs.packageManifest, null);
  assert.equal(obs.packageManifestSha256, null);

  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  assert.deepEqual(mapped.input, { now: NOW_ISO });
  assert.deepEqual(mapped.missing.records, ['installed', 'running', 'available', 'tested', 'testReceipt']);

  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.equal(ev.status, 'Unknown');
  assert.equal(ev.verified, false);
  assert.equal(ev.report.status, 'Unknown');
  assert.equal(ev.report.verified, false);
  assert.equal(ev.report.roles.installed, null);
  assert.ok(checkById(ev.report, 'observations').findings.some((finding) => finding.code === 'observation_missing'));
  assert.equal(checkById(ev.report, 'signing').status, 'Unknown');
});

test('source checkout route facts stay Unknown: build/commit/channel/artifact/manifest/signing are missing, never Verified', (t) => {
  const pkgVersion = readJson(path.join(REPO_ROOT, 'package.json')).version;
  const health = {
    status: 'ok',
    app: 'Shall Control Center',
    version: pkgVersion,
    time: NOW_ISO,
    dataProfile: { id: 'shall-control-center', dataDir: `/Users/example/${SENTINEL}` },
  };
  const diagnostics = {
    schemaVersion: 1,
    kind: 'shall.runtime-diagnostics',
    capturedAt: NOW_ISO,
    overall: { status: 'untested' },
    checks: [
      {
        id: 'runtime_version',
        status: 'pass',
        summary: SENTINEL,
        details: { observedRuntime: pkgVersion, observedPackage: pkgVersion, match: true },
        findings: [],
      },
      { id: 'database', status: 'pass', details: { migrations: 70, migrationHead: MIGRATION_HEAD, ready: true }, findings: [] },
      { id: 'bundle', status: 'untested', details: {}, findings: [] },
    ],
  };
  const readiness = {
    readiness: {
      evaluatedAt: NOW_ISO,
      provenance: [
        { id: 'flagOne', effectiveValue: false, source: 'runtime', observedAt: NOW_ISO, detail: SENTINEL },
        { id: 'flagTwo', effectiveValue: true, source: 'runtime', observedAt: NOW_ISO },
      ],
      statusByFlag: { flagOne: 'Disabled', flagTwo: 'Enabled' },
    },
  };

  const obs = collectReleaseProvenanceObservations({ now: NOW, health, diagnostics, readiness });
  assert.equal(obs.runtimeKind, 'source-checkout');
  assert.equal(obs.readiness.flags.flagOne, false);
  assert.equal(obs.readiness.flags.flagTwo, true);
  assert.equal(obs.diagnostics.database.migrations, 70);

  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  assert.equal(mapped.input.installed, undefined, 'no installed packaged candidate exists in a source checkout');
  assert.ok(mapped.missing.records.includes('installed'));
  assert.ok(mapped.missing.records.includes('testReceipt'));
  assert.deepEqual(mapped.missing.fields.running, [
    'build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'signing',
  ]);
  assert.equal(mapped.input.running.version, pkgVersion);
  assert.equal(mapped.input.running.databaseMigrationVersion, MIGRATION_HEAD);
  assert.equal(mapped.input.running.databaseMigrationCount, 70);
  assert.equal(mapped.input.running.effectiveFlags.flagOne, false);
  assert.equal('build' in mapped.input.running, false);
  assert.equal('signing' in mapped.input.running, false);

  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.equal(ev.status, 'Unknown');
  assert.equal(ev.verified, false);
  assert.equal(ev.report.verified, false);
  assert.equal(ev.report.roles.installed, null);

  const identity = checkById(ev.report, 'identity');
  assert.equal(identity.status, 'Unknown');
  const incomplete = identity.findings.filter((finding) => finding.code === 'candidate_incomplete');
  assert.ok(incomplete.length > 0);
  const missingFields = new Set(incomplete.flatMap((finding) => finding.fields ?? []));
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifest.sha256', 'signing']) {
    assert.ok(missingFields.has(field), `missing identity must include ${field}`);
  }
  assert.deepEqual(ev.report.roles.running.signing, {
    kind: null, developerId: null, notarized: null, verified: null,
  });
  assert.ok(findingCodes(checkById(ev.report, 'signing')).includes('signing_state_unknown'));
  assert.ok(findingCodes(checkById(ev.report, 'source')).includes('source_state_unknown'));
});

// ---------------------------------------------------------------------------
// 3-5. packaged / ad-hoc / unsigned
// ---------------------------------------------------------------------------

test('synthetic packaged runtime with verified help metadata and ad-hoc signing is Limited, never Verified', (t) => {
  const fx = packagedFixture(t, { signingMode: 'ad-hoc' });
  const { obs, mapped, ev } = completeEvaluation(fx);

  assert.equal(obs.runtimeKind, 'packaged');
  assert.equal(obs.help.packaged, true);
  assert.equal(obs.help.reason, 'verified');
  assert.deepEqual(obs.help.problems, []);
  assert.ok(obs.help.metadataSha256);
  assert.ok(obs.help.sourceSha256);
  assert.ok(obs.help.bundleSha256);
  assert.equal(mapped.contradictions.length, 0);
  assert.deepEqual(mapped.missing.records, []);
  assert.deepEqual(mapped.missing.fields, {});

  assert.equal(ev.status, 'Limited');
  assert.equal(ev.verified, false);
  assert.equal(ev.report.status, 'Limited');
  assert.equal(ev.report.verified, false);
  assert.equal(ev.report.exactCandidateMatch, true);

  const signing = checkById(ev.report, 'signing');
  assert.equal(signing.status, 'Limited');
  assert.ok(findingCodes(signing).includes('signing_ad_hoc'));
  assert.equal(checkById(ev.report, 'identity').status, 'Verified');
  assert.equal(ev.report.roles.installed.signing.kind, 'ad-hoc');
  assert.equal(ev.report.roles.installed.signing.notarized, false);
});

test('synthetic packaged Developer ID + notarized + verified needs explicit complete attestations to reach Verified', (t) => {
  const fx = packagedFixture(t); // developer-id, notarized, codesignVerified:true
  const facts = runtimeFacts(fx);

  const observationsOnly = collectFromFixture(fx, facts);
  assert.equal(observationsOnly.runtimeKind, 'packaged');
  const mappedOnly = mapReleaseProvenanceInput(observationsOnly, { now: NOW });
  assert.equal(mappedOnly.input.installed.signing.kind, 'developer-id');
  assert.equal(mappedOnly.input.installed.signing.notarized, true);
  assert.equal(mappedOnly.input.installed.signing.verified, true);
  assert.ok(mappedOnly.missing.records.includes('available'));
  assert.ok(mappedOnly.missing.records.includes('tested'));
  assert.ok(mappedOnly.missing.records.includes('testReceipt'));
  assert.equal(mappedOnly.input.testReceipt, undefined);

  const evOnly = evaluateReleaseProvenanceFromObservations(observationsOnly, { now: NOW });
  assert.equal(evOnly.verified, false);
  assert.equal(evOnly.status, 'Unknown');
  assert.equal(evOnly.report.status, 'Unknown');
  assert.equal(evOnly.report.roles.installed.build, '301');
  assert.equal(evOnly.report.roles.installed.commit, COMMIT);
  assert.equal(evOnly.report.roles.installed.channel, 'stable');
  assert.equal(evOnly.report.roles.installed.artifactSha256, DMG_SHA);
  assert.equal(evOnly.report.roles.installed.packageManifestSha256, observationsOnly.packageManifestSha256);
  assert.equal(evOnly.report.roles.running.databaseMigrationVersion, MIGRATION_HEAD);
  assert.equal(evOnly.report.roles.running.databaseMigrationCount, 70);

  const { ev, mapped } = completeEvaluation(fx);
  assert.deepEqual(mapped.contradictions, []);
  assert.equal(ev.status, 'Verified');
  assert.equal(ev.verified, true);
  assert.equal(ev.report.status, 'Verified');
  assert.equal(ev.report.verified, true);
  assert.equal(ev.report.exactCandidateMatch, true);
  assert.equal(ev.report.testReceiptVerified, true);
  assert.ok(ev.report.checks.every((check) => check.status === 'Verified'));
  assert.equal(ev.report.update.kind, 'up_to_date');
});

test('synthetic unsigned package is Blocked (signing_unsigned), never Verified', (t) => {
  const fx = packagedFixture(t, { signingMode: 'unsigned' });
  const { ev, mapped } = completeEvaluation(fx);

  assert.deepEqual(mapped.contradictions, []);
  assert.equal(ev.status, 'Blocked');
  assert.equal(ev.verified, false);
  const signing = checkById(ev.report, 'signing');
  assert.equal(signing.status, 'Blocked');
  assert.ok(findingCodes(signing).includes('signing_unsigned'));
  assert.equal(ev.report.roles.installed.signing.kind, 'unsigned');
});

// ---------------------------------------------------------------------------
// 6. stale observations and stale receipt
// ---------------------------------------------------------------------------

test('stale observations and stale receipts stay Unknown, never Verified', (t) => {
  const fx = packagedFixture(t);
  const { obs } = completeEvaluation(fx);

  // Observations captured at NOW; evaluate six minutes later.
  const sixMinutesLater = NOW + 6 * 60 * 1000;
  const staleObservation = evaluateReleaseProvenanceFromObservations(obs, { now: sixMinutesLater });
  assert.equal(staleObservation.status, 'Unknown');
  assert.equal(staleObservation.verified, false);
  assert.ok(findingCodes(checkById(staleObservation.report, 'observations')).includes('observation_stale'));

  // Fresh observations eight days later, but the receipt predates the window.
  const staleReceipt = completeEvaluation(fx, { capturedAt: LATER_8_DAYS_ISO }, {
    now: LATER_8_DAYS,
    receiptTestedAt: NOW_ISO,
  });
  assert.equal(staleReceipt.ev.status, 'Unknown');
  assert.equal(staleReceipt.ev.verified, false);
  assert.ok(findingCodes(checkById(staleReceipt.ev.report, 'testReceipt')).includes('test_receipt_stale'));
  assert.equal(checkById(staleReceipt.ev.report, 'observations').status, 'Verified');
});

// ---------------------------------------------------------------------------
// 7-9. mismatch and contradictions
// ---------------------------------------------------------------------------

test('mismatch: package-info version vs health version is Mismatched with installed_running_mismatch', (t) => {
  const fx = packagedFixture(t, { healthVersion: '3.1.1' });
  const { ev, mapped } = completeEvaluation(fx);

  assert.equal(ev.status, 'Mismatched');
  assert.equal(ev.verified, false);
  assert.ok(mapped.contradictions.some((entry) => entry.code === 'version_disagreement'));
  const identity = checkById(ev.report, 'identity');
  assert.equal(identity.status, 'Mismatched');
  assert.ok(findingCodes(identity).includes('installed_running_mismatch'));

  const stale = ev.report.checks.find((check) => check.id === 'identity').findings
    .find((finding) => finding.code === 'installed_running_mismatch');
  assert.ok(stale.fields.includes('version'));
});

test('mismatch: package-manifest version claim disagreeing with package-info is Mismatched', (t) => {
  const fx = packagedFixture(t, { manifestVersion: '3.1.1' });
  const { ev, mapped } = completeEvaluation(fx);

  assert.ok(mapped.contradictions.some((entry) => entry.code === 'version_disagreement'));
  assert.equal(ev.status, 'Mismatched');
  assert.equal(ev.verified, false);
  const identity = checkById(ev.report, 'identity');
  assert.equal(identity.status, 'Mismatched');
  assert.ok(findingCodes(identity).includes('manifest_version_mismatch'));
});

test('package.json/CLI version disagreement caps an otherwise Verified core report at Mismatched', (t) => {
  const fx = packagedFixture(t, { packageJsonVersion: '0.1.0', cliVersion: '0.1.0' });
  const { ev, mapped } = completeEvaluation(fx);

  assert.ok(mapped.contradictions.some((entry) => entry.code === 'version_disagreement'));
  // The pure evaluator only sees the mapped roles; the adapter notices the
  // package.json/CLI disagreement that identity fields do not carry.
  assert.equal(ev.report.status, 'Verified');
  assert.equal(ev.report.verified, true);
  assert.equal(ev.status, 'Mismatched');
  assert.equal(ev.verified, false);
});

// ---------------------------------------------------------------------------
// 10. channel placement and beta
// ---------------------------------------------------------------------------

test('wrong channel placement is Mismatched; a beta candidate with beta placement is a valid provenance path', (t) => {
  const stableFx = packagedFixture(t, { channel: 'stable', placement: CHANNEL_PLANS.stable });
  const wrongPlacement = completeEvaluation(stableFx, {
    channelSettings: { ...CHANNEL_PLANS.development },
  });
  assert.equal(wrongPlacement.ev.status, 'Mismatched');
  assert.equal(wrongPlacement.ev.verified, false);
  assert.ok(wrongPlacement.mapped.contradictions.some((entry) => entry.code === 'channel_settings_channel_mismatch'));
  const channelCheck = checkById(wrongPlacement.ev.report, 'channelIsolation');
  assert.equal(channelCheck.status, 'Mismatched');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(findingCodes(channelCheck).includes(code), `wrong placement must include ${code}`);
  }

  const betaFx = packagedFixture(t, {
    channel: 'beta',
    placement: CHANNEL_PLANS.beta,
  });
  const beta = completeEvaluation(betaFx);
  assert.equal(beta.ev.status, 'Verified');
  assert.equal(beta.ev.verified, true);
  assert.equal(beta.ev.report.roles.installed.channel, 'beta');
  const betaChannel = checkById(beta.ev.report, 'channelIsolation');
  assert.equal(betaChannel.status, 'Verified');
  assert.equal(betaChannel.evidence.channelPlan.beta.port, CHANNEL_PLANS.beta.port);
  assert.equal(findingCodes(betaChannel).includes('channel_unsupported'), false);

  // A beta channel claim with stable placement is Mismatched, not unsupported.
  const misplacedBetaFx = packagedFixture(t, {
    channel: 'beta',
    placement: {
      channel: 'beta',
      bundleId: CHANNEL_PLANS.stable.bundleId,
      profileName: CHANNEL_PLANS.stable.profileName,
      port: CHANNEL_PLANS.stable.port,
    },
  });
  const misplacedBeta = completeEvaluation(misplacedBetaFx);
  assert.equal(misplacedBeta.ev.status, 'Mismatched');
  assert.equal(misplacedBeta.ev.verified, false);
  const misplacedCodes = findingCodes(checkById(misplacedBeta.ev.report, 'channelIsolation'));
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(misplacedCodes.includes(code), `beta with stable placement must include ${code}`);
  }
  assert.equal(misplacedCodes.includes('channel_unsupported'), false);
  assert.equal(misplacedBeta.ev.report.roles.installed.channel, 'beta');
});

// ---------------------------------------------------------------------------
// 11. tampered packaged help metadata
// ---------------------------------------------------------------------------

test('tampered packaged help metadata is unverified-package and can never be Verified', (t) => {
  const fx = packagedFixture(t);
  const metadataPath = path.join(fx.runtimeRoot, 'help', 'help-package.json');
  const metadata = readJson(metadataPath);
  metadata.source.sha256 = 'f'.repeat(64);
  writeJson(metadataPath, metadata);

  const facts = runtimeFacts(fx);
  const baseObs = collectFromFixture(fx, facts);
  assert.equal(baseObs.runtimeKind, 'unverified-package');
  assert.equal(baseObs.help.packaged, false);
  assert.ok(baseObs.help.problems.includes('source-sha256-mismatch'));

  const baseMapped = mapReleaseProvenanceInput(baseObs, { now: NOW });
  assert.ok(baseMapped.contradictions.some((entry) => entry.code === 'help_packaging_unverified'));

  const installed = baseMapped.input.installed;
  const attestations = {
    tested: installed,
    available: installed,
    testReceipt: { id: 'receipt-tampered', testedAt: NOW_ISO, outcome: 'passed', candidate: installed },
  };
  const obs = collectFromFixture(fx, facts, { attestations });
  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.equal(ev.report.status, 'Verified', 'the pure evaluator has no help-packaging input');
  assert.equal(ev.status, 'Mismatched');
  assert.equal(ev.verified, false);
  assert.ok(ev.contradictions.some((entry) => entry.code === 'help_packaging_unverified'));
});

// ---------------------------------------------------------------------------
// 12. update status / backup receipts are facts only
// ---------------------------------------------------------------------------

test('update status and backup receipts are reported facts only: never identity, available/tested or a test receipt', (t) => {
  const fx = packagedFixture(t);
  const facts = runtimeFacts(fx, {
    updateStatus: {
      ok: true,
      installId: 'install-id-SECRET',
      version: '3.1.0',
      channel: 'stable',
      dataSchemaVersion: 1,
      revision: 4,
      backupId: 'backup-0123456789ab',
      previousVersion: '3.0.0',
      installedAt: NOW_ISO,
      autoInstall: false,
      pendingConsent: false,
      backups: ['backup-0123456789ab'],
      stagedCandidates: { stable: ['3.2.0-abcdef123456'], beta: [], development: [] },
      audit: { count: 1, recent: [{ message: SENTINEL }] },
      extraSecret: SENTINEL,
    },
  });
  const backupReceipt = {
    schema: 'shall-update-backup',
    schemaVersion: 1,
    backupId: 'backup-0123456789ab',
    createdAt: NOW_ISO,
    fromVersion: '3.0.0',
    fromChannel: 'stable',
    dataSchemaVersion: 1,
    candidateId: '3.1.0-abcdef',
    toVersion: '3.1.0',
    bytes: { app: 111, data: 222 },
    appInventory: [{ path: `prompts/${SENTINEL}.md`, sha256: 'd'.repeat(64), size: 1 }],
    dataInventory: [{ path: `data/${SENTINEL}.sqlite`, sha256: 'e'.repeat(64), size: 2 }],
    fromInstall: { secretNote: SENTINEL },
    verified: true,
    extraSecret: SENTINEL,
  };

  const obs = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
    ...facts,
    backupReceipts: [backupReceipt],
  });
  assert.equal(obs.updateStatus.version, '3.1.0');
  assert.equal(obs.updateStatus.revision, 4);
  assert.equal(obs.updateStatus.backupId, 'backup-0123456789ab');
  assert.equal(obs.updateStatus.stagedCandidateCount, 1);
  assert.equal(obs.updateStatus.audit, undefined);
  assert.equal(obs.updateStatus.installId, undefined);
  assert.equal(obs.backupReceipts.length, 1);
  assert.equal(obs.backupReceipts[0].fromVersion, '3.0.0');
  assert.equal(obs.backupReceipts[0].appBytes, 111);
  assert.equal(obs.backupReceipts[0].verified, true);
  assert.equal('appInventory' in obs.backupReceipts[0], false);

  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });
  assert.equal(ev.report.testReceipt.present, false);
  assert.equal(ev.report.roles.available, null);
  assert.equal(ev.report.roles.tested, null);
  assert.equal(ev.report.roles.installed.version, '3.1.0');
  assert.equal(ev.verified, false);
  assert.notEqual(ev.status, 'Verified');
  assert.ok(ev.missing.records.includes('available'));
  assert.ok(ev.missing.records.includes('tested'));
  assert.ok(ev.missing.records.includes('testReceipt'));
});

// ---------------------------------------------------------------------------
// 13. missing signing / notarization remains Unknown
// ---------------------------------------------------------------------------

test('missing signing evidence and missing notarization remain Unknown, never Verified', (t) => {
  const noSigningFx = packagedFixture(t, { signingMode: 'none' });
  const noSigning = completeEvaluation(noSigningFx);
  assert.equal(noSigning.ev.status, 'Unknown');
  assert.equal(noSigning.ev.verified, false);
  assert.ok(noSigning.mapped.missing.fields.installed.includes('signing'));
  assert.ok(findingCodes(checkById(noSigning.ev.report, 'signing')).includes('signing_state_unknown'));

  const noNotaryFx = packagedFixture(t, { notarized: null });
  const noNotary = completeEvaluation(noNotaryFx);
  assert.equal(noNotary.ev.status, 'Unknown');
  assert.equal(noNotary.ev.verified, false);
  assert.ok(findingCodes(checkById(noNotary.ev.report, 'signing')).includes('signing_notarization_unknown'));
  assert.ok(noNotary.mapped.missing.fields.installed.includes('signing'));
});

// ---------------------------------------------------------------------------
// 14. attestation conflicts are never silently trusted
// ---------------------------------------------------------------------------

test('an attestation that contradicts an observed field is recorded and the field is left unknown', (t) => {
  const fx = packagedFixture(t);
  const facts = runtimeFacts(fx);
  const baseObs = collectFromFixture(fx, facts);
  const baseMapped = mapReleaseProvenanceInput(baseObs, { now: NOW });
  const installed = baseMapped.input.installed;

  const conflictingAttestations = {
    installed: { ...installed, version: '9.9.9' },
    tested: installed,
    available: installed,
    testReceipt: { id: 'receipt-conflict', testedAt: NOW_ISO, outcome: 'passed', candidate: installed },
  };
  const obs = collectFromFixture(fx, facts, { attestations: conflictingAttestations });
  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });

  assert.ok(mapped.contradictions.some((entry) => (
    entry.code === 'attestation_conflict' && entry.role === 'installed' && entry.field === 'version'
  )));
  assert.equal(mapped.input.installed.version, undefined, 'contradicted fact stays unknown');
  assert.equal(ev.verified, false);
  assert.notEqual(ev.status, 'Verified');
});

// ---------------------------------------------------------------------------
// 15-16. read-only + content-free
// ---------------------------------------------------------------------------

test('read-only: files and caller payloads are untouched, output is frozen, source has no write/network/ambient clock', (t) => {
  const fx = packagedFixture(t, { signingMode: 'developer-id' });
  const facts = runtimeFacts(fx);
  const factsBefore = JSON.stringify(facts);
  const before = treeDigest(fx.baseDir);

  const obs = collectFromFixture(fx, facts);
  mapReleaseProvenanceInput(obs, { now: NOW });
  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });

  assert.equal(treeDigest(fx.baseDir), before, 'no file under the temp fixture may change or be created');
  assert.equal(JSON.stringify(facts), factsBefore, 'caller payloads must not be mutated');
  assert.equal(Object.isFrozen(facts.health), false, 'caller objects must not be frozen by the adapter');
  assert.equal(Object.isFrozen(obs), true);
  assert.equal(Object.isFrozen(obs.help), true);
  assert.equal(Object.isFrozen(ev), true);
  assert.equal(Object.isFrozen(ev.input), true);
  assert.equal(Object.isFrozen(ev.report), true);

  const source = readFileSync(path.join(HERE, '../src/releaseProvenanceAdapter.js'), 'utf8');
  assert.equal(
    /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|node:sqlite|node:http|node:net|Date\.now|new Date\(\s*\)|Math\.random|fetch\s*\(/.test(source),
    false,
    'adapter must not use write/network/child-process APIs or an ambient clock',
  );
  // This slice adds the adapter only; it must not be imported by app.js yet.
  const appSource = readFileSync(path.join(HERE, '../src/app.js'), 'utf8');
  assert.equal(appSource.includes('releaseProvenanceAdapter'), false, 'no source wiring is part of this slice');
});

test('content-free: whitelist drops arbitrary payload fields, prose, paths and sentinels everywhere', (t) => {
  const fx = packagedFixture(t);

  // Plant the sentinel in extra fields of the real files the adapter reads.
  const packageInfo = readJson(fx.packageInfoPath);
  packageInfo.extraSecret = SENTINEL;
  writeJson(fx.packageInfoPath, packageInfo);
  const manifest = readJson(fx.manifestPath);
  manifest.extraSecret = SENTINEL;
  manifest.app.files[0].path = `Contents/Resources/${SENTINEL}.txt`;
  manifest.app.directory = SENTINEL;
  writeJson(fx.manifestPath, manifest);

  const facts = runtimeFacts(fx);
  facts.health.extraSecret = SENTINEL;
  facts.diagnostics.checks[0].details.secretNote = SENTINEL;
  facts.diagnostics.checks[1].details.path = `/tmp/${SENTINEL}`;
  facts.readiness.readiness.provenance[0].detail = SENTINEL;
  facts.updateStatus.audit.recent[0].message = SENTINEL;
  facts.updateStatus.extraSecret = SENTINEL;

  const attestations = {
    installed: { extraSecret: SENTINEL, note: SENTINEL },
    tested: { extraSecret: SENTINEL },
    testReceipt: { id: 'receipt-content-free', testedAt: NOW_ISO, outcome: 'passed', note: SENTINEL },
    dockPin: { pinnedExecutablePath: '/Applications/Shall Control Center.app/Contents/MacOS/Shall', note: SENTINEL },
  };
  const backupReceipt = {
    backupId: 'backup-0123456789ab',
    createdAt: NOW_ISO,
    fromVersion: '3.0.0',
    appInventory: [{ path: `prompts/${SENTINEL}.md` }],
    extraSecret: SENTINEL,
  };

  const obs = collectReleaseProvenanceObservations({
    now: NOW,
    runtimeRoot: fx.runtimeRoot,
    packageManifestPath: fx.manifestPath,
    ...facts,
    backupReceipts: [backupReceipt],
    attestations,
  });
  const mapped = mapReleaseProvenanceInput(obs, { now: NOW });
  const ev = evaluateReleaseProvenanceFromObservations(obs, { now: NOW });

  for (const [name, value] of [['observations', obs], ['mapped', mapped], ['evaluation', ev]]) {
    assert.equal(JSON.stringify(value).includes(SENTINEL), false, `${name} must not contain the sentinel`);
  }
  assert.equal(JSON.stringify(obs).includes('dataDir'), false, 'health dataDir is not copied');
  assert.equal('extraSecret' in obs.packageInfo, false);
  assert.equal('extraSecret' in obs.packageManifest, false);
  assert.equal('extraSecret' in obs.health, false);
  assert.equal('extraSecret' in obs.updateStatus, false);
  assert.equal('note' in obs.attestations.testReceipt, false);
  assert.equal('note' in obs.attestations.dockPin, false);
});

// ---------------------------------------------------------------------------
// 17. validation, determinism, freeze
// ---------------------------------------------------------------------------

test('validation and determinism: bad clock throws, fallback is capturedAt (never ambient), output is frozen', (t) => {
  assert.throws(
    () => collectReleaseProvenanceObservations({}),
    (error) => error instanceof ReleaseProvenanceAdapterError
      && error.code === 'release_provenance_adapter/invalid_now',
  );
  assert.throws(
    () => collectReleaseProvenanceObservations({ now: '2026-12-23 10:00:00' }),
    (error) => error instanceof ReleaseProvenanceAdapterError
      && error.code === 'release_provenance_adapter/invalid_now',
  );
  assert.throws(
    () => mapReleaseProvenanceInput(null),
    (error) => error instanceof ReleaseProvenanceAdapterError
      && error.code === 'release_provenance_adapter/invalid_observations',
  );

  const a = collectReleaseProvenanceObservations({ now: NOW });
  const b = collectReleaseProvenanceObservations({ now: NOW });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.ok(Object.isFrozen(a));

  // No `now` option: the mapper falls back to the captured observation time,
  // never to Date.now().
  const mapped = mapReleaseProvenanceInput(a);
  assert.equal(mapped.input.now, NOW_ISO);
  assert.equal(mapped.evaluatedAt, NOW_ISO);

  assert.throws(
    () => mapReleaseProvenanceInput(a, { now: '2026-12-23T10:00:00' }),
    (error) => error instanceof ReleaseProvenanceAdapterError
      && error.code === 'release_provenance_adapter/invalid_now',
  );

  const ev1 = evaluateReleaseProvenanceFromObservations(a);
  const ev2 = evaluateReleaseProvenanceFromObservations(b);
  assert.equal(JSON.stringify(ev1), JSON.stringify(ev2));
  assert.equal(ev1.evaluatedAt, NOW_ISO);
  assert.ok(Object.isFrozen(ev1));
  assert.ok(Object.isFrozen(ev1.report));
  assert.ok(Object.isFrozen(ev1.contradictions));
});

// ---------------------------------------------------------------------------
// 18. W602 — diagnostics applied-row COUNT vs schema_migrations HEAD
// ---------------------------------------------------------------------------

test('W602: applied migration count 70 with head 0071 is not a mismatch; wrong head or count is Mismatched', (t) => {
  const fx = packagedFixture(t);
  const { mapped, ev } = completeEvaluation(fx);
  assert.equal(mapped.input.installed.databaseMigrationVersion, MIGRATION_HEAD);
  assert.equal(ev.report.roles.installed.databaseMigrationOrdinal, 71);
  assert.equal(mapped.input.installed.databaseMigrationCount, 70);
  assert.equal(mapped.input.running.databaseMigrationVersion, MIGRATION_HEAD);
  assert.equal(mapped.input.running.databaseMigrationCount, 70);
  assert.equal(ev.status, 'Verified');
  assert.equal(ev.verified, true);

  const facts = runtimeFacts(fx);
  const baseObs = collectFromFixture(fx, facts, { now: NOW });
  const baseMap = mapReleaseProvenanceInput(baseObs, { now: NOW });
  const installed = baseMap.input.installed;
  assert.equal(installed?.databaseMigrationVersion, MIGRATION_HEAD);

  const withTested = (patch) => {
    const tested = { ...installed, ...patch };
    const attestations = {
      tested,
      available: installed,
      testReceipt: {
        id: 'w602-migration-receipt-301',
        testedAt: new Date(NOW).toISOString(),
        outcome: 'passed',
        candidate: installed,
      },
      dockPin: {
        pinnedExecutablePath: installed.executablePath,
        pinnedBundleId: installed.bundleId,
      },
    };
    return collectFromFixture(fx, facts, { now: NOW, attestations });
  };

  // The manifest spelling with the ".sql" suffix is the same head: Verified.
  const suffixObs = withTested({ databaseMigrationVersion: `${MIGRATION_HEAD}.sql` });
  assert.equal(evaluateReleaseProvenanceFromObservations(suffixObs, { now: NOW }).status, 'Verified');

  // Same head, stale applied-row count: Mismatched, never Verified.
  const staleObs = withTested({ databaseMigrationCount: 69 });
  const stale = evaluateReleaseProvenanceFromObservations(staleObs, { now: NOW });
  assert.equal(stale.status, 'Mismatched');
  assert.equal(stale.verified, false);
  const staleDatabase = stale.report.checks.find((entry) => entry.id === 'database');
  assert.ok(staleDatabase.findings.some((finding) => finding.code === 'database_migration_mismatch'
    && finding.fields.includes('databaseMigrationCount')));
  assert.equal(stale.report.roles.tested.databaseMigrationCount, 69);

  // Another head with the same count is still a head mismatch.
  const otherHeadObs = withTested({ databaseMigrationVersion: '0068_other_head.sql' });
  const otherHead = evaluateReleaseProvenanceFromObservations(otherHeadObs, { now: NOW });
  assert.equal(otherHead.status, 'Mismatched');
  assert.equal(otherHead.verified, false);
  assert.ok(otherHead.report.checks.find((entry) => entry.id === 'database').findings.some(
    (finding) => finding.code === 'database_migration_mismatch'
      && finding.fields.includes('databaseMigrationVersion'),
  ));

  // A count above the head ordinal is impossible and never accepted.
  const impossibleObs = withTested({ databaseMigrationCount: 72 });
  const impossible = evaluateReleaseProvenanceFromObservations(impossibleObs, { now: NOW });
  assert.equal(impossible.status, 'Mismatched');
  assert.ok(impossible.report.checks.find((entry) => entry.id === 'database').findings.some(
    (finding) => finding.code === 'database_migration_count_inconsistent',
  ));
});
