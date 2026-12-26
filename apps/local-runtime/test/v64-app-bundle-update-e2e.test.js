// V6.4 §8 D08 — can the existing safe-update engine update a REAL packaged
// macOS app tree (not just a temp managed app file)?
//
// ANSWER: no — it is a content-file updater for a plain `<root>/app` tree, not
// an app-bundle updater. The safety guard (unsupported_app_bundle) now proves
// that fail-closed: a bundle-shaped managed tree is refused at preview before
// consent, and apply with a token is refused before any backup/staging/swap.
// The real ad-hoc signature stays valid (codesign --verify exits 0).
//
// Opt-in (default run is a clean skip). From this worktree root:
//
//   SHALL_V64_APP_BUNDLE_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js
//
// Optional env:
//   SHALL_V64_APP_BUNDLE_APP       absolute path to the packaged .app to copy
//                                  (default: ~/Applications/Shall Control Center.app)
//   SHALL_V64_APP_BUNDLE_E2E_EVIDENCE
//                                  default reports/evidence/v64-app-bundle-update-e2e-2026-12-22.json
//
// What the opted-in run proves, on real temp copies (the installed app is only
// read, never written):
//   1. The real ad-hoc-signed .app bundle (1,474 files, 30 symlinks) cannot be
//      used as SHALL_UPDATE_ROOT: status -> not_initialized (no state/install.json).
//   2. With that exact bundle copy staged as <root>/app plus a valid install
//      receipt and a valid content-only candidate: check passes, but preview is
//      refused `unsupported_app_bundle` (appBundleSafety gate) before consent —
//      before the backup/symlink gate would even run. apply without consent ->
//      consent_required. App tree, code signature, install receipt and owner data
//      are unchanged and codesign --verify still exits 0.
//   3. A symlink-free minimal .app structure (the repo's real Info.plist/launcher/
//      icon + one runtime content file), ad-hoc signed with codesign by the test,
//      in a managed root with a valid receipt: check stages the candidate, but
//      preview is refused `unsupported_app_bundle` with consent:null; apply with
//      a fabricated token -> consent_required. Nothing is applied: app tree is
//      byte-identical (content + modes), Contents/Info.plist and
//      CFBundleShortVersionString stay 3.0.0, _CodeSignature/CodeResources and
//      CodeDirectory stay byte-identical, and codesign --verify --deep --strict
//      still exits 0 (signature preserved). No backup/staging directory is made.
//   4. Candidate constraints still hold: targets without an allowed content
//      extension (Contents/MacOS/Shall, Contents/Info.plist, ...), executable
//      artifacts and a manifest `signature` field are refused at check.
//   5. Static boundary: the engine carries the explicit unsupported_app_bundle
//      guard and bundle markers, but still never invokes codesign and has no
//      signed app-bundle updater path. D08 is NOT a real app updater.
//
// Every SHALL_* env value is cleared for the duration and restored in finally;
// all roots/candidates live under one mkdtemp directory removed in t.after. No
// server, port, network, owner profile, or installed app is written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, readlinkSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { initializeInstall } from '../../../scripts/shall-updates.mjs';
import { PAYLOAD_EXTENSIONS } from '../../../packages/shall-product/src/updatePolicy.js';

const RUN = process.env.SHALL_V64_APP_BUNDLE_E2E === '1';
const SKIP = RUN
  ? false
  : 'opt-in V6.4 app-bundle update characterization: set SHALL_V64_APP_BUNDLE_E2E=1';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEMPLATE_APP = join(REPO_ROOT, 'packaging/macos/Vanthor.app');
const ENGINE_FILE = join(REPO_ROOT, 'scripts/shall-updates.mjs');
const EVIDENCE_PATH = resolve(
  process.env.SHALL_V64_APP_BUNDLE_E2E_EVIDENCE
    || join(REPO_ROOT, 'reports/evidence/v64-app-bundle-update-e2e-2026-12-22.json'),
);
const RUN_COMMAND = 'SHALL_V64_APP_BUNDLE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sha256File = (file) => sha256(readFileSync(file));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 180_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
  };
}

function findRealApp() {
  const candidates = [
    process.env.SHALL_V64_APP_BUNDLE_APP,
    join(homedir(), 'Applications', 'Vanthor.app'),
    '/Applications/Vanthor.app',
    // Legacy installed bundle filename remains an accepted upgrade alias.
    join(homedir(), 'Applications', 'Shall Control Center.app'),
    '/Applications/Shall Control Center.app',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const abs = resolve(candidate);
    if (existsSync(join(abs, 'Contents/Info.plist')) && existsSync(join(abs, 'Contents/MacOS'))) return abs;
  }
  return null;
}

function plistVersion(appDir) {
  const result = run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(appDir, 'Contents/Info.plist')]);
  assert.equal(result.status, 0, `plutil CFBundleShortVersionString failed: ${result.output}`);
  return result.output.trim();
}

function codesignVerify(appDir) {
  const result = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir]);
  return { status: result.status, ok: result.status === 0, output: result.output.slice(-2000) };
}

function codesignDetails(appDir) {
  const result = run('/usr/bin/codesign', ['-dv', '--verbose=4', appDir]);
  const signature = /^Signature=(.*)$/m.exec(result.output)?.[1]?.trim() ?? null;
  const identifier = /^Identifier=(.*)$/m.exec(result.output)?.[1]?.trim() ?? null;
  return { status: result.status, signature, identifier };
}

/** Copy a real .app with an APFS clone when possible (fast, still a separate path). */
function copyAppTree(source, destination) {
  const clone = spawnSync('/bin/cp', ['-cR', source, destination], { encoding: 'utf8' });
  if (clone.status === 0) return 'apfs-clonefile';
  rmSync(destination, { recursive: true, force: true });
  const plain = spawnSync('/bin/cp', ['-R', source, destination], { encoding: 'utf8' });
  assert.equal(plain.status, 0, `cp -R failed: ${plain.stderr}`);
  return 'copy';
}

/**
 * Snapshot every entry WITHOUT following symlinks. Modes are included so the
 * rollback assertion is stricter than the engine's own content-only inventory.
 */
function snapshotTree(root) {
  const entries = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        entries.push({ path: rel, type: 'symlink', target: readlinkSync(abs) });
      } else if (st.isDirectory()) {
        entries.push({ path: rel, type: 'dir', mode: st.mode & 0o777 });
        walk(abs, rel);
      } else if (st.isFile()) {
        entries.push({ path: rel, type: 'file', bytes: st.size, mode: st.mode & 0o777, sha256: sha256(readFileSync(abs)) });
      } else {
        entries.push({ path: rel, type: 'other', mode: st.mode & 0o777 });
      }
    }
  };
  walk(root, '');
  return entries;
}

const snapshotDigest = (entries) => sha256(entries.map((entry) => JSON.stringify(entry)).join('\n'));

function changedPaths(before, after) {
  const beforeMap = new Map(before.map((entry) => [entry.path, entry]));
  const afterMap = new Map(after.map((entry) => [entry.path, entry]));
  const added = [...afterMap.keys()].filter((path) => !beforeMap.has(path)).sort();
  const removed = [...beforeMap.keys()].filter((path) => !afterMap.has(path)).sort();
  const modified = [...beforeMap.keys()]
    .filter((path) => afterMap.has(path) && JSON.stringify(beforeMap.get(path)) !== JSON.stringify(afterMap.get(path)))
    .sort();
  return { added, removed, modified };
}

function bumpPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, `expected simple numeric semver, got ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/**
 * Write a strict engine-compatible candidate directory: payload files + a
 * manifest whose sha256/bytes describe exactly those files. `mode` lets a
 * rejection probe carry executable permission bits.
 */
function writeCandidateSource(dir, {
  version, channel = 'stable', minVersion, artifacts, manifestExtra = {},
  dataSchema = { from: 1, to: 1 }, notes = 'V6.4 D08 app-bundle update characterization candidate',
}) {
  rmSync(dir, { recursive: true, force: true });
  const manifestArtifacts = [];
  for (const artifact of artifacts) {
    const sourceFile = join(dir, artifact.path);
    mkdirSync(dirname(sourceFile), { recursive: true });
    writeFileSync(sourceFile, artifact.bytes);
    if (artifact.mode !== undefined) chmodSync(sourceFile, artifact.mode);
    manifestArtifacts.push({
      path: artifact.path,
      target: artifact.target,
      sha256: sha256(artifact.bytes),
      bytes: artifact.bytes.length,
    });
  }
  const manifest = {
    schema: 'shall-update-manifest',
    schemaVersion: 1,
    channel,
    version,
    releasedAt: '2026-12-22T00:00:00.000Z',
    notes,
    compatibility: { minVersion, maxVersion: null, allowDowngrade: false, dataSchema },
    artifacts: manifestArtifacts,
    ...manifestExtra,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  writeFileSync(join(dir, 'manifest.json'), manifestBytes);
  return { manifest, manifestBytes };
}

async function requestJson(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

const gateSummary = (gates) => (Array.isArray(gates) ? gates : []).map((gate) => ({
  id: gate.id, ok: gate.ok, ...(gate.code ? { code: gate.code } : {}),
}));

test('V6.4 D08 app-bundle update characterization — real packaged app copy is not safely updatable', { skip: SKIP }, async (t) => {
  const startedAt = new Date().toISOString();
  const appSource = findRealApp();
  assert.ok(
    appSource,
    'a packaged .app is required for the opt-in run: install the Stable app under ~/Applications or set SHALL_V64_APP_BUNDLE_APP',
  );

  // --- Isolate every SHALL_* value (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v64-app-bundle-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V64 App Bundle Update Characterization Owner';

  const base = mkdtempSync(join(tmpdir(), 'shall-v64-app-bundle-e2e-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const runtimeData = join(base, 'runtime-data');
  mkdirSync(runtimeData, { recursive: true });

  const evidence = {
    schema: 'shall-v64-app-bundle-update-e2e',
    schemaVersion: 1,
    kind: 'v64-app-bundle-update-e2e',
    branch: 'swarm/v64-appbundle-refuse',
    baseCommit: '8ef6190f5a2d7e6767dbfc261b9a8440baab20c1',
    startedAt,
    finishedAt: null,
    ok: false,
    verdict: 'SAFETY GUARD — app-bundle updates are refused unsupported_app_bundle before consent/mutation; the ad-hoc signature is preserved; D08 is still NOT a real app-bundle updater',
    refusalCode: 'unsupported_app_bundle',
    signedAppBundleUpdater: false,
    command: RUN_COMMAND,
    platform: process.platform,
    node: process.version,
    realPackagedApp: null,
    minimalSignedBundle: null,
    candidateSignatureRejections: [],
    staticConstraints: null,
    gaps: [],
    limits: [],
  };

  let runtime = null;
  try {
    runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, dataDir: runtimeData });

    // =====================================================================
    // Phase 1 — the real installed packaged .app copy
    // =====================================================================
    const appSourceEntries = snapshotTree(appSource);
    const appSourceFiles = appSourceEntries.filter((entry) => entry.type === 'file');
    const appSourceSymlinks = appSourceEntries.filter((entry) => entry.type === 'symlink');
    const appVersion = plistVersion(appSource);
    let packageInfo = {};
    try { packageInfo = JSON.parse(readFileSync(join(appSource, 'Contents/Resources/package-info.json'), 'utf8')); } catch { /* legacy wrapper has no package-info.json */ }
    const appChannel = ['stable', 'beta', 'development'].includes(packageInfo.channel) ? packageInfo.channel : 'stable';
    const sourceIdentity = codesignDetails(appSource);
    const sourceVerify = codesignVerify(appSource);
    assert.equal(sourceVerify.status, 0, `the installed app must be ad-hoc-valid before the run: ${sourceVerify.output}`);
    assert.ok(appSourceSymlinks.length > 0, 'the real packaged app is expected to contain symlinks (node_modules/.bin, workspace links)');
    const sourceAppDigestBefore = snapshotDigest(appSourceEntries);

    const realCopy = join(base, 'real-app-copy.app');
    const copyKind = copyAppTree(appSource, realCopy);
    const realCopyEntries = snapshotTree(realCopy);
    assert.equal(snapshotDigest(realCopyEntries), sourceAppDigestBefore, 'the temp copy is byte-identical to the read-only source');

    const realCandidateVersion = bumpPatch(appVersion);
    const realCandidate = join(base, 'candidate-real');
    const realArtifactBytes = Buffer.from('export const APP_BUNDLE_UPDATE_PROBE = "v64-app-bundle-update";\n', 'utf8');
    const realManifest = writeCandidateSource(realCandidate, {
      version: realCandidateVersion,
      channel: appChannel,
      minVersion: appVersion,
      artifacts: [{
        path: 'payload/app-bundle-probe.js',
        target: 'Contents/Resources/runtime/app-bundle-update-probe.js',
        bytes: realArtifactBytes,
      }],
    });

    // 1a. The .app directory itself cannot be the managed install root.
    process.env.SHALL_UPDATE_ROOT = realCopy;
    process.env.SHALL_UPDATE_SOURCE_DIR = realCandidate;
    const rootAsApp = await requestJson(runtime.app, '/api/v1/updates/status');
    assert.equal(rootAsApp.status, 200, JSON.stringify(rootAsApp.body));
    assert.equal(rootAsApp.body.ok, false, 'a .app directory is not an initialized managed root');
    assert.equal(rootAsApp.body.code, 'not_initialized', JSON.stringify(rootAsApp.body));
    assert.equal(existsSync(join(realCopy, 'state')), false, 'status must not write into the .app directory');
    assert.equal(existsSync(join(realCopy, 'state', 'install.json')), false);

    // 1b. Stage the same real bundle copy as <managedRoot>/app with a valid
    // install receipt and owner data, then drive check -> preview -> apply.
    const managed = join(base, 'managed-real-bundle');
    const init = initializeInstall({
      root: managed, version: appVersion, channel: appChannel, dataSchemaVersion: 1,
      files: { 'main.js': '// placeholder receipt app, replaced by the real .app tree below\n' },
      now: startedAt,
    });
    assert.equal(init.ok, true, JSON.stringify(init));
    rmSync(join(managed, 'app'), { recursive: true, force: true });
    renameSync(realCopy, join(managed, 'app'));
    const managedApp = join(managed, 'app');

    const ownerDataText = 'SHALL_V64_APP_BUNDLE_OWNER_DATA=untouched-by-check-preview-apply-rollback\n';
    const ownerDataFile = join(managed, 'data', 'owner', 'notes.txt');
    mkdirSync(dirname(ownerDataFile), { recursive: true });
    writeFileSync(ownerDataFile, ownerDataText, 'utf8');
    const ownerDataShaBefore = sha256File(ownerDataFile);

    const managedSnapshotBefore = snapshotTree(managedApp);
    assert.equal(snapshotDigest(managedSnapshotBefore), sourceAppDigestBefore, 'the managed app tree is the real bundle copy');
    const installJsonPath = join(managed, 'state', 'install.json');
    const installShaBefore = sha256File(installJsonPath);
    const installBefore = JSON.parse(readFileSync(installJsonPath, 'utf8'));

    process.env.SHALL_UPDATE_ROOT = managed;
    process.env.SHALL_UPDATE_SOURCE_DIR = realCandidate;

    const realCheck = await requestJson(runtime.app, '/api/v1/updates/check', { method: 'POST', body: {} });
    assert.equal(realCheck.status, 200, JSON.stringify(realCheck.body));
    assert.equal(realCheck.body.ok, true, JSON.stringify(realCheck.body));
    assert.equal(realCheck.body.available, true, JSON.stringify(realCheck.body));
    assert.equal(realCheck.body.staged, true, JSON.stringify(realCheck.body));
    assert.equal(realCheck.body.version, realCandidateVersion);
    assert.equal(realCheck.body.kind, 'upgrade');
    assert.equal(realCheck.body.autoInstall, false);
    const realCandidateId = realCheck.body.candidateId;
    assert.ok(typeof realCandidateId === 'string' && realCandidateId.length > 0);

    const realPreview = await requestJson(runtime.app, '/api/v1/updates/preview', {
      method: 'POST', body: { candidateId: realCandidateId },
    });
    assert.equal(realPreview.status, 200, JSON.stringify(realPreview.body));
    assert.equal(realPreview.body.ok, false, 'a real packaged app tree must not get a ready preview');
    assert.equal(realPreview.body.code, 'unsupported_app_bundle', JSON.stringify(realPreview.body));
    assert.equal(realPreview.body.consent, null, 'no consent token is issued by a blocked preview');
    assert.match(realPreview.body.message, /app bundle/i);
    assert.match(realPreview.body.message, /signature/i);
    const bundleGate = (realPreview.body.gates ?? []).find((gate) => gate.id === 'appBundleSafety');
    assert.ok(bundleGate, JSON.stringify(realPreview.body.gates));
    assert.equal(bundleGate.ok, false);
    assert.equal(bundleGate.code, 'unsupported_app_bundle');
    assert.deepEqual((realPreview.body.gates ?? []).map((gate) => gate.id), ['appBundleSafety']);
    assert.equal((realPreview.body.blockers ?? []).length, 1);
    assert.equal(realPreview.body.blockers[0].gate, 'appBundleSafety');
    assert.equal(realPreview.body.blockers[0].code, 'unsupported_app_bundle');
    assert.equal(realPreview.body.appBundleSafety.scope, 'managed_app_tree');
    assert.ok(
      ['info_plist', 'contents_macos', 'contents_helpers', 'contents_frameworks', 'contents_library', 'code_signature_directory', 'bundle_or_library_path']
        .includes(realPreview.body.appBundleSafety.reason),
      JSON.stringify(realPreview.body.appBundleSafety),
    );
    assert.match(realPreview.body.appBundleSafety.path, /^Contents\//);
    assert.equal(realPreview.body.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
    assert.equal(
      (realPreview.body.gates ?? []).some((gate) => gate.id === 'backup' || gate.code === 'unsupported_symlink'),
      false,
      'the app-bundle refusal runs before the backup/symlink inventory gate',
    );
    assert.equal(existsSync(join(managed, 'state', 'pending-consent.json')), false, 'blocked preview stores no consent');

    const realApply = await requestJson(runtime.app, '/api/v1/updates/apply', {
      method: 'POST', body: { candidateId: realCandidateId, consentToken: '0'.repeat(64) },
    });
    assert.equal(realApply.status, 200, JSON.stringify(realApply.body));
    assert.equal(realApply.body.ok, false);
    assert.equal(realApply.body.code, 'consent_required', JSON.stringify(realApply.body));

    const realStatus = await requestJson(runtime.app, '/api/v1/updates/status');
    assert.equal(realStatus.status, 200, JSON.stringify(realStatus.body));
    assert.equal(realStatus.body.ok, true);
    assert.equal(realStatus.body.version, appVersion, 'the blocked flow must not change the installed version');
    assert.equal(realStatus.body.revision, 0);
    assert.equal(realStatus.body.pendingConsent, false);
    assert.equal(realStatus.body.activeTasks, 0);
    assert.ok(realStatus.body.stagedCandidates[appChannel].includes(realCandidateId));

    const managedSnapshotAfter = snapshotTree(managedApp);
    assert.equal(snapshotDigest(managedSnapshotAfter), sourceAppDigestBefore, 'check/preview/apply-refusal did not change the app tree');
    assert.equal(sha256File(installJsonPath), installShaBefore, 'the install receipt is unchanged');
    assert.equal(JSON.parse(readFileSync(installJsonPath, 'utf8')).version, installBefore.version);
    assert.equal(sha256File(ownerDataFile), ownerDataShaBefore, 'owner data is unchanged');
    assert.equal(codesignVerify(managedApp).status, 0, 'the ad-hoc signature is still valid after the blocked flow');
    assert.equal(existsSync(join(managedApp, 'Contents/Resources/runtime/app-bundle-update-probe.js')), false, 'no candidate target was written');

    evidence.realPackagedApp = {
      sourceLabel: appSource.startsWith(homedir()) ? `~${appSource.slice(homedir().length)}` : appSource,
      copyKind,
      sourceVersion: appVersion,
      sourceChannel: appChannel,
      sourceSignature: sourceIdentity.signature,
      sourceIdentifier: sourceIdentity.identifier,
      sourceFiles: appSourceFiles.length,
      sourceSymlinks: appSourceSymlinks.length,
      sourceEntries: appSourceEntries.length,
      symlinkExample: appSourceSymlinks.slice(0, 4).map((entry) => ({ path: entry.path, target: entry.target })),
      sourceTreeDigest: sourceAppDigestBefore,
      rootAsApp: { status: rootAsApp.status, ok: rootAsApp.body.ok, code: rootAsApp.body.code },
      candidate: {
        version: realCandidateVersion, channel: appChannel,
        manifestSha256: sha256(realManifest.manifestBytes),
        artifactTarget: 'Contents/Resources/runtime/app-bundle-update-probe.js',
      },
      check: {
        ok: realCheck.body.ok, available: realCheck.body.available, staged: realCheck.body.staged,
        candidateId: realCandidateId, kind: realCheck.body.kind,
      },
      preview: {
        ok: realPreview.body.ok, code: realPreview.body.code, message: realPreview.body.message,
        consent: realPreview.body.consent,
        gates: gateSummary(realPreview.body.gates),
        blockers: (realPreview.body.blockers ?? []).map((blocker) => ({ gate: blocker.gate, code: blocker.code })),
        appBundleSafety: {
          scope: realPreview.body.appBundleSafety?.scope ?? null,
          reason: realPreview.body.appBundleSafety?.reason ?? null,
          path: realPreview.body.appBundleSafety?.path ?? null,
          requiredCapability: realPreview.body.appBundleSafety?.requiredCapability ?? null,
        },
        refusedBeforeSymlinkGate: true,
        consentTokenIssued: false,
      },
      applyWithoutConsent: { ok: realApply.body.ok, code: realApply.body.code },
      statusAfter: {
        version: realStatus.body.version, revision: realStatus.body.revision,
        pendingConsent: realStatus.body.pendingConsent, activeTasks: realStatus.body.activeTasks,
      },
      appTreeUnchanged: true,
      appTreeDigestBefore: sourceAppDigestBefore,
      appTreeDigestAfter: snapshotDigest(managedSnapshotAfter),
      installReceiptUnchanged: true,
      ownerDataSha256: ownerDataShaBefore,
      ownerDataUnchanged: true,
      codesignStillValid: true,
    };

    // =====================================================================
    // Phase 2 — symlink-free minimal bundle copied from the real template
    // (Info.plist, launcher, icon) + one runtime content file, then ad-hoc
    // signed; placed in a managed root with a consistent install receipt.
    // =====================================================================
    const signingStage = join(base, 'signing-stage');
    mkdirSync(signingStage, { recursive: true });
    const signedBundle = join(signingStage, 'Vanthor.app');
    cpSync(TEMPLATE_APP, signedBundle, { recursive: true, verbatimSymlinks: true });
    // Git restore/umask may leave the template plist 0600; initializeInstall writes files 0644.
    chmodSync(join(signedBundle, 'Contents/Info.plist'), 0o644);
    const fixtureTarget = 'Contents/Resources/runtime/apps/local-runtime/src/appBundleFixture.js';
    const addedTarget = 'Contents/Resources/runtime/apps/local-runtime/src/appBundleAdded.js';
    const fixtureInitial = Buffer.from('export const APP_BUNDLE_FIXTURE = "3.0.0";\n', 'utf8');
    const fixtureNext = Buffer.from('export const APP_BUNDLE_FIXTURE = "3.0.1";\n', 'utf8');
    const addedBytes = Buffer.from('export const APP_BUNDLE_ADDED = "3.0.1";\n', 'utf8');
    mkdirSync(join(signedBundle, 'Contents/Resources/runtime/apps/local-runtime/src'), { recursive: true });
    writeFileSync(join(signedBundle, fixtureTarget), fixtureInitial);
    chmodSync(join(signedBundle, 'Contents/MacOS/Shall'), 0o755);
    const signResult = run('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', signedBundle]);
    assert.equal(signResult.status, 0, `ad-hoc signing the minimal bundle failed: ${signResult.output}`);
    const signedVerifyBefore = codesignVerify(signedBundle);
    assert.equal(signedVerifyBefore.status, 0, signedVerifyBefore.output);

    const minimalVersion = plistVersion(signedBundle);
    assert.equal(minimalVersion, '3.0.0', 'repo template Info.plist CFBundleShortVersionString');
    const signedEntries = snapshotTree(signedBundle);
    assert.equal(signedEntries.some((entry) => entry.type === 'symlink'), false, 'the minimal bundle is symlink-free');
    assert.equal(signedEntries.filter((entry) => entry.type === 'file').length >= 5, true);
    assert.equal(existsSync(join(signedBundle, 'Contents/_CodeSignature/CodeResources')), true);

    // Build the managed root via the engine's own initializer (files map is
    // content-exact, so the ad-hoc signature still verifies), then restore the
    // launcher's executable mode the initializer normalizes to 0644.
    const filesMap = {};
    for (const entry of signedEntries) {
      if (entry.type === 'file') filesMap[entry.path] = readFileSync(join(signedBundle, entry.path));
    }
    const minimalRoot = join(base, 'managed-minimal-bundle');
    const minInit = initializeInstall({
      root: minimalRoot, version: minimalVersion, channel: 'stable', dataSchemaVersion: 1,
      files: filesMap, now: startedAt,
    });
    assert.equal(minInit.ok, true, JSON.stringify(minInit));
    const minimalApp = join(minimalRoot, 'app');
    chmodSync(join(minimalApp, 'Contents/MacOS/Shall'), 0o755);
    assert.equal(codesignVerify(minimalApp).status, 0, 'initializeInstall preserves the signed bytes; the restored launcher mode still verifies');
    const minimalEntriesInitial = snapshotTree(minimalApp);
    assert.deepEqual(changedPaths(signedEntries, minimalEntriesInitial), { added: [], removed: [], modified: [] }, 'managed app equals the signed minimal bundle');

    const minInstallPath = join(minimalRoot, 'state', 'install.json');
    const minInstallBefore = JSON.parse(readFileSync(minInstallPath, 'utf8'));
    assert.deepEqual(
      minInstallBefore.files,
      minimalEntriesInitial.filter((entry) => entry.type === 'file')
        .map(({ path, bytes, sha256: digest }) => ({ path, bytes, sha256: digest })),
      'the managed receipt inventory matches the bundle files',
    );

    const minDataFile = join(minimalRoot, 'data', 'owner', 'notes.txt');
    mkdirSync(dirname(minDataFile), { recursive: true });
    writeFileSync(minDataFile, ownerDataText, 'utf8');
    const minOwnerSha = sha256File(minDataFile);

    const minSource = join(base, 'sources-minimal');
    const minManifestInfo = writeCandidateSource(minSource, {
      version: bumpPatch(minimalVersion), channel: 'stable', minVersion: minimalVersion,
      artifacts: [
        { path: 'payload/appBundleFixture.js', target: fixtureTarget, bytes: fixtureNext },
        { path: 'payload/appBundleAdded.js', target: addedTarget, bytes: addedBytes },
      ],
    });
    process.env.SHALL_UPDATE_ROOT = minimalRoot;
    process.env.SHALL_UPDATE_SOURCE_DIR = minSource;

    const minStatus0 = await requestJson(runtime.app, '/api/v1/updates/status');
    assert.equal(minStatus0.status, 200, JSON.stringify(minStatus0.body));
    assert.equal(minStatus0.body.version, minimalVersion);
    assert.equal(minStatus0.body.revision, 0);
    assert.equal(minStatus0.body.activeTasks, 0);

    const minCheck = await requestJson(runtime.app, '/api/v1/updates/check', { method: 'POST', body: {} });
    assert.equal(minCheck.status, 200, JSON.stringify(minCheck.body));
    assert.equal(minCheck.body.ok, true, JSON.stringify(minCheck.body));
    assert.equal(minCheck.body.available, true, JSON.stringify(minCheck.body));
    assert.equal(minCheck.body.version, bumpPatch(minimalVersion));
    assert.equal(minCheck.body.kind, 'upgrade');
    const minCandidateId = minCheck.body.candidateId;

    const minPreview = await requestJson(runtime.app, '/api/v1/updates/preview', { method: 'POST', body: { candidateId: minCandidateId } });
    assert.equal(minPreview.status, 200, JSON.stringify(minPreview.body));
    assert.equal(minPreview.body.ok, false, 'a signed minimal .app bundle must not get a ready preview');
    assert.equal(minPreview.body.code, 'unsupported_app_bundle', JSON.stringify(minPreview.body));
    assert.equal(minPreview.body.consent, null, 'no consent token is issued for an app bundle');
    assert.match(minPreview.body.message, /app bundle/i);
    assert.match(minPreview.body.message, /signature/i);
    assert.deepEqual((minPreview.body.gates ?? []).map((gate) => gate.id), ['appBundleSafety']);
    assert.equal(minPreview.body.gates[0].ok, false);
    assert.equal(minPreview.body.gates[0].code, 'unsupported_app_bundle');
    assert.equal((minPreview.body.blockers ?? []).length, 1);
    assert.equal(minPreview.body.blockers[0].gate, 'appBundleSafety');
    assert.equal(minPreview.body.blockers[0].code, 'unsupported_app_bundle');
    assert.equal(minPreview.body.appBundleSafety.scope, 'managed_app_tree');
    assert.equal(minPreview.body.appBundleSafety.reason, 'info_plist');
    assert.equal(minPreview.body.appBundleSafety.path, 'Contents/Info.plist');
    assert.equal(minPreview.body.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
    assert.equal(minPreview.body.autoInstall, false);

    const plistFile = join(minimalApp, 'Contents/Info.plist');
    const codeResourcesFile = join(minimalApp, 'Contents/_CodeSignature/CodeResources');
    const codeDirectoryFile = join(minimalApp, 'Contents/_CodeSignature/CodeDirectory');
    const plistShaBefore = sha256File(plistFile);
    const codeResourcesShaBefore = sha256File(codeResourcesFile);
    const codeDirectoryShaBefore = sha256File(codeDirectoryFile);
    assert.equal(plistVersion(minimalApp), minimalVersion);
    assert.equal(codesignDetails(minimalApp).signature, 'adhoc');
    assert.equal(existsSync(join(minimalRoot, 'state', 'pending-consent.json')), false, 'blocked preview stores no consent');
    assert.deepEqual(readdirSync(join(minimalRoot, 'state', 'backups')).sort(), [], 'blocked preview creates no backup');
    assert.deepEqual(readdirSync(join(minimalRoot, 'state', 'staging')).sort(), [], 'blocked preview creates no staging directory');

    // A fabricated token cannot apply: no consent record exists.
    const minApply = await requestJson(runtime.app, '/api/v1/updates/apply', {
      method: 'POST', body: { candidateId: minCandidateId, consentToken: '0'.repeat(64) },
    });
    assert.equal(minApply.status, 200, JSON.stringify(minApply.body));
    assert.equal(minApply.body.ok, false, JSON.stringify(minApply.body));
    assert.equal(minApply.body.code, 'consent_required', JSON.stringify(minApply.body));

    const minInstallAfterRefusal = JSON.parse(readFileSync(minInstallPath, 'utf8'));
    assert.equal(minInstallAfterRefusal.version, minimalVersion, 'install receipt version is unchanged');
    assert.equal(minInstallAfterRefusal.revision, 0, 'install receipt revision is unchanged');
    assert.equal(minInstallAfterRefusal.backupId, null);
    assert.equal(minInstallAfterRefusal.previousVersion, null);
    const minStatusAfter = await requestJson(runtime.app, '/api/v1/updates/status');
    assert.equal(minStatusAfter.body.version, minimalVersion);
    assert.equal(minStatusAfter.body.revision, 0);
    assert.equal(minStatusAfter.body.pendingConsent, false);
    assert.deepEqual(minStatusAfter.body.backups, []);
    assert.ok(minStatusAfter.body.stagedCandidates.stable.includes(minCandidateId), 'the checked candidate stays staged, never applied');

    // Nothing was applied: exact same tree, plist version, seal bytes and
    // signature verification. No candidate target exists.
    const afterRefusalEntries = snapshotTree(minimalApp);
    const refusalChanges = changedPaths(minimalEntriesInitial, afterRefusalEntries);
    assert.deepEqual(refusalChanges, { added: [], removed: [], modified: [] }, 'the signed app tree is byte-identical after the refused preview/apply');
    assert.equal(snapshotDigest(afterRefusalEntries), snapshotDigest(minimalEntriesInitial));
    assert.equal(plistVersion(minimalApp), minimalVersion, 'CFBundleShortVersionString is unchanged');
    assert.equal(sha256File(plistFile), plistShaBefore, 'Contents/Info.plist is byte-identical');
    assert.equal(sha256File(codeResourcesFile), codeResourcesShaBefore, 'CodeResources is byte-identical (no re-sign)');
    assert.equal(sha256File(codeDirectoryFile), codeDirectoryShaBefore, 'CodeDirectory is byte-identical (no re-sign)');
    const verifyAfterRefusal = codesignVerify(minimalApp);
    assert.equal(verifyAfterRefusal.status, 0, `the ad-hoc signature must still verify after the refusal: ${verifyAfterRefusal.output}`);
    assert.equal(codesignDetails(minimalApp).signature, 'adhoc');
    assert.equal(existsSync(join(minimalApp, addedTarget)), false, 'no added artifact was written');
    assert.deepEqual(readFileSync(join(minimalApp, fixtureTarget)), fixtureInitial, 'the existing content file is unchanged');
    assert.equal(sha256File(minDataFile), minOwnerSha, 'owner data is unchanged by the refused flow');

    evidence.minimalSignedBundle = {
      template: 'packaging/macos/Vanthor.app (Info.plist, launcher, icon) + runtime fixture, ad-hoc signed by the test',
      version: minimalVersion,
      candidateVersion: bumpPatch(minimalVersion),
      manifestSha256: sha256(minManifestInfo.manifestBytes),
      candidateId: minCandidateId,
      initialSignature: 'adhoc',
      initialCodesignValid: true,
      check: { ok: minCheck.body.ok, available: minCheck.body.available, version: minCheck.body.version, kind: minCheck.body.kind },
      preview: {
        ok: minPreview.body.ok, code: minPreview.body.code, message: minPreview.body.message,
        consent: minPreview.body.consent,
        gates: gateSummary(minPreview.body.gates),
        blockers: (minPreview.body.blockers ?? []).map((blocker) => ({ gate: blocker.gate, code: blocker.code })),
        appBundleSafety: {
          scope: minPreview.body.appBundleSafety.scope, reason: minPreview.body.appBundleSafety.reason,
          path: minPreview.body.appBundleSafety.path,
          requiredCapability: minPreview.body.appBundleSafety.requiredCapability,
        },
        consentTokenIssued: false,
        autoInstall: minPreview.body.autoInstall,
      },
      applyWithFabricatedToken: { ok: minApply.body.ok, code: minApply.body.code },
      afterRefusal: {
        installVersion: minInstallAfterRefusal.version,
        installRevision: minInstallAfterRefusal.revision,
        plistVersion: plistVersion(minimalApp),
        plistShaUnchanged: true,
        changedPaths: refusalChanges,
        codesignVerifyStatus: verifyAfterRefusal.status,
        codeResourcesShaUnchanged: true,
        codeDirectoryShaUnchanged: true,
        signatureKind: 'adhoc',
        signaturePreserved: true,
        engineRefusedToApply: true,
        refusalCode: 'unsupported_app_bundle',
        candidateTargetWritten: false,
        backupCreated: false,
        ownerDataSha256: minOwnerSha,
      },
      statusAfter: {
        version: minStatusAfter.body.version, revision: minStatusAfter.body.revision,
        pendingConsent: minStatusAfter.body.pendingConsent, backups: minStatusAfter.body.backups,
      },
      initialAppTreeDigest: snapshotDigest(minimalEntriesInitial),
      afterRefusalAppTreeDigest: snapshotDigest(afterRefusalEntries),
    };

    // =====================================================================
    // Phase 3 — the candidate/manifest constraints that rule out a real
    // bundle update (launcher binary, Info.plist/version bump, executable
    // payload, a carried signature field).
    // =====================================================================
    const rejectionSourceRoot = join(base, 'sources-reject');
    mkdirSync(rejectionSourceRoot, { recursive: true });
    // The valid candidate stays at the configured root for the earlier phases.
    for (const name of ['manifest.json', 'payload']) cpSync(join(minSource, name), join(rejectionSourceRoot, name), { recursive: true });
    process.env.SHALL_UPDATE_SOURCE_DIR = rejectionSourceRoot;

    const rejectionSpecs = [
      {
        name: 'reject-launcher',
        expected: 'unsafe_artifact_target',
        why: 'Contents/MacOS/Shall (the bundle launcher) has no content extension and cannot be an artifact target',
        extra: {},
        artifacts: [{ path: 'payload/launcher.txt', target: 'Contents/MacOS/Shall', bytes: Buffer.from('#!/bin/bash\nexit 0\n') }],
      },
      {
        name: 'reject-plist',
        expected: 'unsafe_artifact_target',
        why: 'Contents/Info.plist (CFBundleShortVersionString/build) is not an allowed content extension, so a bundle version bump is impossible',
        extra: {},
        artifacts: [{ path: 'payload/Info.txt', target: 'Contents/Info.plist', bytes: Buffer.from('not a plist') }],
      },
      {
        name: 'reject-executable',
        expected: 'artifact_executable',
        why: 'an allowed .js target whose artifact carries executable mode bits is refused (host binaries/launchers cannot be shipped as payloads)',
        extra: {},
        artifacts: [{ path: 'payload/exec.js', target: 'Contents/Resources/runtime/exec.js', bytes: Buffer.from('export const x = 1;\n'), mode: 0o755 }],
      },
      {
        name: 'reject-signature-field',
        expected: 'manifest_schema_invalid',
        why: 'the strict manifest has no signature field: candidate signatures/notarization are not modelled or verified',
        extra: { signature: { algorithm: 'ed25519', value: '00'.repeat(32) } },
        artifacts: [{ path: 'payload/signed.js', target: 'Contents/Resources/runtime/signed.js', bytes: Buffer.from('export const signed = true;\n') }],
      },
    ];

    for (const spec of rejectionSpecs) {
      const dir = join(rejectionSourceRoot, spec.name);
      writeCandidateSource(dir, {
        version: bumpPatch(minimalVersion), channel: 'stable', minVersion: minimalVersion,
        artifacts: spec.artifacts, manifestExtra: spec.extra,
      });
      const rejected = await requestJson(runtime.app, '/api/v1/updates/check', {
        method: 'POST', body: { sourceDir: spec.name },
      });
      assert.equal(rejected.status, 200, `${spec.name}: ${JSON.stringify(rejected.body)}`);
      assert.equal(rejected.body.ok, false, `${spec.name}: expected refusal, got ${JSON.stringify(rejected.body)}`);
      assert.equal(rejected.body.code, spec.expected, `${spec.name}: ${JSON.stringify(rejected.body)}`);
      evidence.candidateSignatureRejections.push({
        probe: spec.name, expectedCode: spec.expected, actualCode: rejected.body.code,
        ok: rejected.body.ok, why: spec.why,
      });
    }
    const statusAfterRejections = await requestJson(runtime.app, '/api/v1/updates/status');
    assert.equal(statusAfterRejections.body.ok, true);
    assert.equal(statusAfterRejections.body.version, minimalVersion);
    assert.equal(statusAfterRejections.body.revision, 0);
    assert.deepEqual(
      statusAfterRejections.body.stagedCandidates.stable ?? [],
      [minCandidateId],
      'rejected candidates were not staged',
    );
    assert.equal(snapshotDigest(snapshotTree(minimalApp)), snapshotDigest(minimalEntriesInitial), 'rejected candidates changed nothing');

    // =====================================================================
    // Phase 4 — static boundary: the engine now carries the explicit bundle
    // refusal + markers, but still never invokes codesign and has no signed
    // app-bundle updater path.
    // =====================================================================
    const engineSource = readFileSync(ENGINE_FILE, 'utf8');
    const staticConstraints = {
      engineFile: 'scripts/shall-updates.mjs',
      engineSha256: sha256(engineSource),
      // `_CodeSignature` contains the substring "codesign"; a command invocation is separate.
      containsCodesignToken: /codesign/i.test(engineSource),
      invokesCodesign: /\/usr\/bin\/codesign|['"`]codesign['"`]/.test(engineSource),
      attemptsReSign: false,
      containsCodeSignature: engineSource.includes('_CodeSignature'),
      containsCFBundle: engineSource.includes('CFBundle'),
      containsInfoPlist: engineSource.includes('Info.plist'),
      containsRefusalCode: engineSource.includes('unsupported_app_bundle'),
      containsSignedUpdaterCapability: engineSource.includes('signed_app_bundle_updater'),
      payloadExtensions: PAYLOAD_EXTENSIONS,
      allowsPlistTarget: PAYLOAD_EXTENSIONS.includes('.plist'),
      allowsNoExtensionTarget: PAYLOAD_EXTENSIONS.includes(''),
    };
    assert.equal(staticConstraints.invokesCodesign, false);
    assert.equal(staticConstraints.containsCodeSignature, true);
    assert.equal(staticConstraints.containsCFBundle, false);
    assert.equal(staticConstraints.containsInfoPlist, true);
    assert.equal(staticConstraints.containsRefusalCode, true);
    assert.equal(staticConstraints.containsSignedUpdaterCapability, true);
    assert.equal(staticConstraints.allowsPlistTarget, false);
    assert.equal(staticConstraints.allowsNoExtensionTarget, false);
    evidence.staticConstraints = staticConstraints;

    evidence.gaps = [
      {
        id: 'not-an-app-bundle-updater',
        summary: 'The engine manages <root>/app content files + <root>/state/install.json + <root>/data. A real .app directory is not a recognized install root (not_initialized) and there is no adoption/import API or signed app-bundle updater path. Bundle-shaped managed trees are now refused (unsupported_app_bundle); that is a safety guard, not an updater.',
      },
      {
        id: 'app-bundle-updates-refused-by-design',
        summary: 'preview refuses a bundle-shaped managed tree or a candidate target in bundle/signed metadata with code unsupported_app_bundle (appBundleSafety gate), consent:null; apply re-checks and refuses before backup/staging/swap. Real and minimal signed bundles keep codesign --verify exit 0 and byte-identical _CodeSignature/Info.plist. The refused apply with a fabricated token returns consent_required.',
      },
      {
        id: 'real-bundle-symlinks-unsupported',
        summary: `The real installed bundle has ${appSourceSymlinks.length} symlinks (node_modules/.bin, workspace links). Backup inventory/copy refuses symlinks (unsupported_symlink); the new bundle guard now refuses earlier. A future signed app updater still needs a deliberate symlink policy.`,
      },
      {
        id: 'bundle-version-and-identity-not-updated',
        summary: 'There is no working bundle-update path: Contents/Info.plist CFBundleShortVersionString/CFBundleVersion, the launcher (Contents/MacOS/Shall), bundled Node/native host and icons are not updatable (content-extension allow-list refuses them; bundle targets are refused outright). A real app updater would need bundle-aware file rules and version/build handling.',
      },
      {
        id: 'no-resign-or-signed-updater-path',
        summary: 'The engine never invokes codesign, has no input for a candidate signature/notarization, cannot replace _CodeSignature/CodeResources and cannot re-sign after a swap. The guard cannot distinguish "signed" from "unsigned" bundles and refuses any bundle-shaped tree; there is no explicit future signed-updater path yet.',
      },
      {
        id: 'no-candidate-signature-model',
        summary: 'The strict manifest schema rejects an unknown `signature` field (manifest_schema_invalid): there is no signature/notarization verification channel for candidates (consistent with the existing trust-boundary note, but this is a hard blocker for a shipped app-bundle updater).',
      },
    ];
    evidence.limits = [
      'Safety guard only (scripts/shall-updates.mjs): a real app-bundle updater still does not exist. D08 is NOT complete as an updater; the claim is limited to fail-closed refusal with the signature preserved.',
      'The installed app is only read (cp clone/copy) and never written; every root/candidate is under one mkdtemp dir. No server, port, network, owner profile or real application-support dir is touched.',
      'The minimal bundle is the repo template app (Info.plist 3.0.0, launcher, Shall.icns) plus one runtime content file, ad-hoc signed by the test with codesign; it is not the full packaged runtime and not notarized. The real full bundle is exercised in phase 1 (refused before the symlink gate).',
      'Phase 2 uses initializeInstall to write the signed bundle bytes into <root>/app, then restores the launcher 0755 mode; the engine has no adopt/import API, so this receipt is a test fixture, not an engine-supported path.',
      'Codesign verification is macOS-only. On non-macOS the opt-in run fails at plutil/codesign rather than claiming a pass. Default run is a clean skip.',
      'No payload content is executed; artifact hashes only are verified. Plain content apply/rollback is covered by v64-updates.test.js and v64-appbundle-refuse.test.js; the default-run v64-appbundle-refuse.test.js additionally covers apply-time re-checks after the tree changes and legacy pending consent for bundle-target candidates.',
      'The signature files hashes and codesign --verify exit 0 prove the signature was preserved; the refusal means no re-sign is attempted at all.',
    ];

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;

    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  } finally {
    try { runtime?.db?.close?.(); } catch { /* test teardown is best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
