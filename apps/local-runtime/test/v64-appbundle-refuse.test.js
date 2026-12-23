// V6.4 §8 D08 safety — macOS app-bundle updates must fail closed.
//
// The update engine is a plain content-file updater: it cannot verify an .app
// bundle's code signature, cannot rewrite Contents/_CodeSignature and cannot
// re-sign after a swap. These tests pin the fail-closed guard added in
// scripts/shall-updates.mjs:
//   - a bundle-shaped managed app tree (<root>/app/Contents/Info.plist,
//     Contents/MacOS, _CodeSignature, nested *.app/framework/dylib) is refused
//     at preview with code unsupported_app_bundle and no consent token;
//   - candidate targets entering bundle/signed metadata are refused at preview;
//   - apply re-checks and refuses before backup/staging/swap even with a valid
//     consent token (tree changed since preview, or legacy pending consent);
//   - plain managed content updates and rollback still work unchanged.
//
// These tests are cross-platform and run in the default local-runtime suite.
// macOS codesign evidence for a real signed bundle lives in the opt-in
// v64-app-bundle-update-e2e.test.js (SHALL_V64_APP_BUNDLE_E2E=1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as engineModule from '../../../scripts/shall-updates.mjs';
import * as policy from '../../../packages/shall-product/src/updatePolicy.js';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const T0 = '2026-12-22T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const iso = (ms) => new Date(ms).toISOString();
const CODE = 'unsupported_app_bundle';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const shaFile = (path) => sha(readFileSync(path));

// SW-565: direct-engine fixtures carry a verified detached Ed25519 envelope
// and inject synthetic trust through the engine's documented option.
const TEST_SIGNING = createUpdateSigningTestKit({
  keyId: 'w565-v64-appbundle-key', signerId: 'w565-v64-appbundle-publisher', teamId: 'TEAM-W565-V64-APPBUNDLE',
});
const TEST_TRUST = TEST_SIGNING.updateSigningTrust;
const withTestSigningTrust = (options = {}) => (
  options.updateSigningTrust === undefined ? { ...options, updateSigningTrust: TEST_TRUST } : options
);
const updates = {
  ...engineModule,
  checkForUpdate: (options = {}) => engineModule.checkForUpdate(withTestSigningTrust(options)),
  previewUpdate: (options = {}) => engineModule.previewUpdate(withTestSigningTrust(options)),
  applyUpdate: (options = {}) => engineModule.applyUpdate(withTestSigningTrust(options)),
};

let candidateCounter = 0;

function newBox(t) {
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-appbundle-refuse-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

/** Content+mode snapshot; mode is included so mutation checks are strict. */
function treeSnapshot(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const st = lstatSync(child);
      if (st.isSymbolicLink()) out[key] = { special: 'symlink' };
      else if (st.isDirectory()) walk(child, key);
      else out[key] = { sha256: shaFile(child), bytes: st.size, mode: st.mode & 0o777 };
    }
  };
  walk(dir, '');
  return out;
}

function makeCandidate(box, options = {}) {
  const dir = join(box, `candidate-${++candidateCounter}`);
  const version = options.version ?? '1.1.0';
  const files = options.files ?? {
    'lib/feature.js': `export const feature = ${JSON.stringify(version)};\n`,
    'README.md': `# Shall candidate ${version}\n`,
  };
  const artifacts = [];
  for (const [target, content] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const source = join(dir, 'payload', ...target.split('/'));
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, buffer);
    artifacts.push({ path: `payload/${target}`, target, sha256: sha(buffer), bytes: buffer.length });
  }
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: options.channel ?? 'stable', version,
    releasedAt: T0, notes: options.notes ?? 'V6.4 D08 app-bundle safety candidate',
    compatibility: {
      minVersion: options.minVersion ?? '1.0.0', maxVersion: null, allowDowngrade: false,
      dataSchema: { from: 1, to: 1 },
    },
    artifacts,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  TEST_SIGNING.signCandidate(dir, { now: T0_MS });
  return { dir, manifest, artifacts, version };
}

const BUNDLE_FILES = {
  'Contents/Info.plist': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>3.0.0</string></dict></plist>\n',
  'Contents/MacOS/Shall': '#!/bin/sh\nexit 0\n',
  'Contents/_CodeSignature/CodeResources': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n',
  'Contents/Resources/runtime/main.js': 'export const BUNDLE_VERSION = "3.0.0";\n',
};

function initInstall(t, options = {}) {
  const box = newBox(t);
  const root = join(box, options.dirName ?? 'install');
  const files = options.files ?? { 'main.js': '// plain managed app\n' };
  const version = options.version ?? '1.0.0';
  const result = updates.initializeInstall({
    root, version, channel: 'stable', dataSchemaVersion: 1, files, now: T0,
  });
  assert.equal(result.ok, true, `initializeInstall failed: ${JSON.stringify(result)}`);
  const appDir = join(root, 'app');
  mkdirSync(join(root, 'data', 'owner'), { recursive: true });
  writeFileSync(join(root, 'data', 'owner', 'notes.txt'), 'owner notes must never change\n');
  const launcher = join(appDir, 'Contents', 'MacOS', 'Shall');
  if (existsSync(launcher)) chmodSync(launcher, 0o755);
  return {
    box, root, appDir, dataDir: join(root, 'data'), stateDir: join(root, 'state'),
    candidateDir: join(root, 'state', 'candidates'), backupDir: join(root, 'state', 'backups'),
    stagingDir: join(root, 'state', 'staging'), installFile: join(root, 'state', 'install.json'),
  };
}

/** A fresh plain managed root (the engine's own default single main.js). */
function initPlain(t, options = {}) {
  const box = newBox(t);
  const root = join(box, options.dirName ?? 'install');
  const result = updates.initializeInstall({ root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, now: T0 });
  assert.equal(result.ok, true, JSON.stringify(result));
  mkdirSync(join(root, 'data', 'owner'), { recursive: true });
  writeFileSync(join(root, 'data', 'owner', 'notes.txt'), 'owner notes must never change\n');
  return {
    box, root, appDir: join(root, 'app'), dataDir: join(root, 'data'), stateDir: join(root, 'state'),
    candidateDir: join(root, 'state', 'candidates'), backupDir: join(root, 'state', 'backups'),
    stagingDir: join(root, 'state', 'staging'), installFile: join(root, 'state', 'install.json'),
  };
}

function checkOk(ws, candidate, now = T0) {
  const checked = updates.checkForUpdate({ root: ws.root, source: candidate.dir, now });
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked)}`);
  assert.equal(checked.available, true, `candidate not available: ${JSON.stringify(checked)}`);
  return checked;
}

function readAudit(ws) {
  return JSON.parse(readFileSync(join(ws.stateDir, 'audit.json'), 'utf8')).entries;
}

function assertNoMutation(ws, before) {
  assert.deepEqual(treeSnapshot(ws.appDir), before.app, 'managed app tree (content + modes) must be unchanged');
  assert.deepEqual(treeSnapshot(ws.dataDir), before.data, 'owner data must be unchanged');
  assert.equal(shaFile(ws.installFile), before.installSha, 'state/install.json must be unchanged');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false, 'no pending consent may remain');
  assert.deepEqual(readdirSync(ws.backupDir).sort(), [], 'no backup may be created');
  assert.deepEqual(readdirSync(ws.stagingDir).sort(), [], 'no staging directory may be created');
}

// ---------------------------------------------------------------------------
// 1. Managed app tree shaped like a macOS .app bundle
// ---------------------------------------------------------------------------

test('preview refuses a bundle-shaped managed tree (unsupported_app_bundle) with no consent and no mutation', (t) => {
  const ws = initInstall(t, { files: BUNDLE_FILES, version: '3.0.0' });
  const candidate = makeCandidate(ws.box, {
    version: '3.0.1', minVersion: '3.0.0',
    files: {
      'Contents/Resources/runtime/main.js': 'export const BUNDLE_VERSION = "3.0.1";\n',
      'Contents/Resources/runtime/added.js': 'export const ADDED = true;\n',
    },
  });
  const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };
  const plistSha = shaFile(join(ws.appDir, 'Contents', 'Info.plist'));
  const codeResourcesSha = shaFile(join(ws.appDir, 'Contents', '_CodeSignature', 'CodeResources'));

  const checked = checkOk(ws, candidate);
  assert.equal(checked.kind, 'upgrade');
  assert.ok(typeof checked.candidateId === 'string' && checked.candidateId.length > 0);

  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, false, JSON.stringify(preview));
  assert.equal(preview.code, CODE);
  assert.equal(preview.consent, null, 'a blocked bundle preview must not issue a consent token');
  assert.equal(preview.autoInstall, false);
  assert.match(preview.message, /app bundle/i);
  assert.match(preview.message, /signature/i);
  assert.equal(preview.blockers.length, 1);
  assert.equal(preview.blockers[0].gate, 'appBundleSafety');
  assert.equal(preview.blockers[0].code, CODE);
  assert.equal(preview.gates[0].id, 'appBundleSafety');
  assert.equal(preview.gates[0].ok, false);
  assert.equal(preview.gates[0].code, CODE);
  assert.equal(preview.appBundleSafety.ok, false);
  assert.equal(preview.appBundleSafety.scope, 'managed_app_tree');
  assert.equal(preview.appBundleSafety.reason, 'info_plist');
  assert.equal(preview.appBundleSafety.path, 'Contents/Info.plist');
  assert.equal(preview.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);

  const audit = readAudit(ws);
  assert.deepEqual(
    { action: audit.at(-1).action, outcome: audit.at(-1).outcome, code: audit.at(-1).code, candidateId: audit.at(-1).candidateId },
    { action: 'preview', outcome: 'blocked', code: CODE, candidateId: checked.candidateId },
  );

  const status = updates.getStatus({ root: ws.root, now: T0 });
  assert.equal(status.ok, true);
  assert.equal(status.version, '3.0.0', 'the installed version must stay 3.0.0');
  assert.equal(status.revision, 0);
  assert.equal(status.pendingConsent, false);
  assert.deepEqual(status.backups, []);
  assertNoMutation(ws, before);
  assert.equal(shaFile(join(ws.appDir, 'Contents', 'Info.plist')), plistSha);
  assert.equal(shaFile(join(ws.appDir, 'Contents', '_CodeSignature', 'CodeResources')), codeResourcesSha);
  assert.equal(existsSync(join(ws.appDir, 'Contents', 'Resources', 'runtime', 'added.js')), false);

  const apply = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: '0'.repeat(64), activeTasks: 0, now: T0,
  });
  assert.equal(apply.ok, false);
  assert.equal(apply.code, 'consent_required');
  assertNoMutation(ws, before);
});

test('every bundle marker in the managed tree is refused: Contents/MacOS, _CodeSignature, nested .app/framework/dylib', (t) => {
  const fixtures = [
    { name: 'Contents/MacOS only', files: { 'Contents/MacOS/Shall': '#!/bin/sh\n' }, reason: 'contents_macos', path: 'Contents/MacOS' },
    { name: '_CodeSignature only', files: { 'Contents/_CodeSignature/CodeResources': '<plist/>\n' }, reason: 'code_signature_directory', path: 'Contents/_CodeSignature' },
    { name: 'nested .app root', files: { 'Vendor.app/Contents/Resources/runtime/x.js': 'export const x = 1;\n' }, reason: 'bundle_or_library_path', path: 'Vendor.app' },
    { name: 'nested .framework', files: { 'Vendor.framework/Resources/x.js': 'export const x = 1;\n' }, reason: 'bundle_or_library_path', path: 'Vendor.framework' },
    { name: 'dylib-named file', files: { 'lib/libvendor.dylib/x.js': 'export const x = 1;\n' }, reason: 'bundle_or_library_path', path: 'lib/libvendor.dylib' },
    { name: 'Contents/Helpers', files: { 'Contents/Helpers/helper.js': 'export const x = 1;\n' }, reason: 'contents_helpers', path: 'Contents/Helpers' },
  ];
  for (const fixture of fixtures) {
    const ws = initInstall(t, { files: fixture.files });
    const candidate = makeCandidate(ws.box, {
      version: '1.1.0', minVersion: '1.0.0', files: { 'plain/feature.js': 'export const y = 2;\n' },
    });
    const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };
    const checked = checkOk(ws, candidate);
    const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
    assert.equal(preview.ok, false, `${fixture.name}: ${JSON.stringify(preview)}`);
    assert.equal(preview.code, CODE, fixture.name);
    assert.equal(preview.consent, null, fixture.name);
    assert.equal(preview.appBundleSafety.scope, 'managed_app_tree', fixture.name);
    assert.equal(preview.appBundleSafety.reason, fixture.reason, fixture.name);
    assert.equal(preview.appBundleSafety.path, fixture.path, fixture.name);
    assertNoMutation(ws, before);
  }
});

test('a managed install root whose path is inside a .app bundle is refused at preview', (t) => {
  const ws = initPlain(t, { dirName: 'Shall Control Center.app' });
  const candidate = makeCandidate(ws.box, { version: '1.1.0', minVersion: '1.0.0' });
  const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };
  const checked = checkOk(ws, candidate);
  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, false, JSON.stringify(preview));
  assert.equal(preview.code, CODE);
  assert.equal(preview.consent, null);
  assert.equal(preview.appBundleSafety.scope, 'managed_root');
  assert.equal(preview.appBundleSafety.reason, 'root_path_is_app_bundle');
  assert.equal(preview.appBundleSafety.path, 'Shall Control Center.app');
  assertNoMutation(ws, before);
});

// ---------------------------------------------------------------------------
// 2. Candidate artifact targets entering bundle/signed metadata
// ---------------------------------------------------------------------------

test('preview refuses candidate targets inside app-bundle / framework / signed areas', (t) => {
  const targets = [
    { target: 'Vendor.app/Contents/Resources/runtime/feature.js', scope: 'candidate_target', reason: 'bundle_or_library_path' },
    { target: 'Vendor.framework/Resources/feature.js', scope: 'candidate_target', reason: 'bundle_or_library_path' },
    { target: 'Contents/MacOS/helper.js', scope: 'candidate_target', reason: 'contents_macos' },
    { target: 'Contents/Frameworks/Vendor.framework/Resources/feature.js', scope: 'candidate_target', reason: 'contents_frameworks' },
    { target: 'lib/libvendor.dylib/feature.js', scope: 'candidate_target', reason: 'bundle_or_library_path' },
    { target: 'Contents/Helpers/helper.js', scope: 'candidate_target', reason: 'contents_helpers' },
  ];
  for (const entry of targets) {
    const ws = initPlain(t);
    const candidate = makeCandidate(ws.box, { version: '1.1.0', minVersion: '1.0.0', files: { [entry.target]: 'export const x = 1;\n' } });
    const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };
    const checked = checkOk(ws, candidate);
    const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
    assert.equal(preview.ok, false, `${entry.target}: ${JSON.stringify(preview)}`);
    assert.equal(preview.code, CODE, entry.target);
    assert.equal(preview.consent, null, entry.target);
    assert.equal(preview.appBundleSafety.scope, entry.scope, entry.target);
    assert.equal(preview.appBundleSafety.reason, entry.reason, entry.target);
    assert.equal(preview.appBundleSafety.target, entry.target, entry.target);
    assert.ok(preview.message.includes(entry.target), entry.target);
    assertNoMutation(ws, before);
  }
});

test('policy-level refusals still run first for Info.plist, _CodeSignature and .dylib targets', (t) => {
  const ws = initPlain(t);
  const rejectedTargets = ['Contents/Info.plist', 'Contents/_CodeSignature/CodeResources.json', 'lib/libvendor.dylib'];
  for (const target of rejectedTargets) {
    const candidate = makeCandidate(ws.box, { version: '1.1.0', minVersion: '1.0.0', files: { [target]: 'not a valid payload\n' } });
    const checked = updates.checkForUpdate({ root: ws.root, source: candidate.dir, now: T0 });
    assert.equal(checked.ok, false, `${target}: ${JSON.stringify(checked)}`);
    assert.ok(['unsafe_artifact_path', 'unsafe_artifact_target'].includes(checked.code), `${target}: ${JSON.stringify(checked)}`);
  }
  assert.equal(policy.isSafeTargetPath('Contents/Info.plist'), false);
  assert.equal(policy.isSafeTargetPath('lib/libvendor.dylib'), false);
});

// ---------------------------------------------------------------------------
// 3. Apply-time defence in depth (tree changed after preview / legacy consent)
// ---------------------------------------------------------------------------

test('apply re-checks bundle safety: a plain preview whose managed tree became a bundle is refused before backup/staging/swap', (t) => {
  const ws = initPlain(t);
  const candidate = makeCandidate(ws.box, {
    version: '1.1.0', minVersion: '1.0.0', files: { 'main.js': '// candidate plain main.js\n' },
  });
  const checked = checkOk(ws, candidate);
  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.match(preview.consent.token, /^[0-9a-f]{64}$/);
  const token = preview.consent.token;

  // The managed tree changes between preview and apply: it is now a signed-looking
  // .app bundle. A plain preview token must not let apply invalidate that seal.
  rmSync(ws.appDir, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(BUNDLE_FILES)) {
    const target = join(ws.appDir, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  chmodSync(join(ws.appDir, 'Contents', 'MacOS', 'Shall'), 0o755);
  const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };

  const apply = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: iso(T0_MS + 1000),
  });
  assert.equal(apply.ok, false, JSON.stringify(apply));
  assert.equal(apply.code, CODE);
  assert.equal(apply.appBundleSafety.scope, 'managed_app_tree');
  assert.equal(apply.appBundleSafety.reason, 'info_plist');
  assert.equal(apply.appliedFiles, undefined, 'no files may be reported applied');
  assertNoMutation(ws, before);
  const status = updates.getStatus({ root: ws.root, now: iso(T0_MS + 2000) });
  assert.equal(status.version, '1.0.0');
  assert.equal(status.revision, 0);
  assert.equal(JSON.parse(readFileSync(ws.installFile, 'utf8')).version, '1.0.0');
  const audit = readAudit(ws);
  assert.deepEqual(
    { action: audit.at(-1).action, outcome: audit.at(-1).outcome, code: audit.at(-1).code, candidateId: audit.at(-1).candidateId },
    { action: 'apply', outcome: 'failed', code: CODE, candidateId: checked.candidateId },
  );
  // consent is single-use: the failed attempt consumed it
  const replay = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: iso(T0_MS + 3000),
  });
  assert.equal(replay.code, 'consent_required');
  assertNoMutation(ws, before);
});

test('apply refuses a bundle-target candidate even with a pre-existing (legacy) pending consent record', (t) => {
  const ws = initPlain(t);
  const target = 'Vendor.app/Contents/Resources/runtime/feature.js';
  const candidate = makeCandidate(ws.box, { version: '1.1.0', minVersion: '1.0.0', files: { [target]: 'export const x = 1;\n' } });
  const before = { app: treeSnapshot(ws.appDir), data: treeSnapshot(ws.dataDir), installSha: shaFile(ws.installFile) };
  const checked = checkOk(ws, candidate);
  // check is unchanged and still stages a bundle-target candidate (inert
  // state/candidates); preview is the first refusal and issues no token.
  // Simulate a pending consent written by an older engine for this staged candidate.
  const install = JSON.parse(readFileSync(ws.installFile, 'utf8'));
  const nonce = randomBytes(16).toString('hex');
  const backupId = `backup-${nonce.slice(0, 12)}`;
  const expiresAt = iso(T0_MS + policy.CONSENT_TTL_MS);
  const token = policy.computeConsentToken({
    nonce, installId: install.installId, revision: install.revision,
    candidateId: checked.candidateId, manifestDigest: checked.manifestDigest, backupId, expiresAt,
  });
  writeFileSync(join(ws.stateDir, 'pending-consent.json'), JSON.stringify({
    schema: 'shall-update-consent', schemaVersion: 1, token, nonce, installId: install.installId,
    revision: install.revision, candidateId: checked.candidateId, manifestDigest: checked.manifestDigest,
    backupId, createdAt: T0, expiresAt, fromVersion: '1.0.0', toVersion: '1.1.0', activeTasks: 0,
  }, null, 2));

  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, false, 'a fresh preview refuses and removes the stale consent');
  assert.equal(preview.code, CODE);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);

  // Recreate the legacy record and call apply directly (no preview).
  writeFileSync(join(ws.stateDir, 'pending-consent.json'), JSON.stringify({
    schema: 'shall-update-consent', schemaVersion: 1, token, nonce, installId: install.installId,
    revision: install.revision, candidateId: checked.candidateId, manifestDigest: checked.manifestDigest,
    backupId, createdAt: T0, expiresAt, fromVersion: '1.0.0', toVersion: '1.1.0', activeTasks: 0,
  }, null, 2));
  const apply = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: iso(T0_MS + 1000),
  });
  assert.equal(apply.ok, false, JSON.stringify(apply));
  assert.equal(apply.code, CODE);
  assert.equal(apply.appBundleSafety.scope, 'candidate_target');
  assert.equal(apply.appBundleSafety.target, target);
  assert.equal(existsSync(join(ws.appDir, 'Vendor.app')), false, 'the bundle target must not be written');
  assertNoMutation(ws, before);
  assert.equal(JSON.parse(readFileSync(ws.installFile, 'utf8')).version, '1.0.0');
});

// ---------------------------------------------------------------------------
// 4. Positive control: plain managed content updates/rollback still work
// ---------------------------------------------------------------------------

test('plain managed content updates and rollback still preview, apply and restore (no false positive)', (t) => {
  const ws = initPlain(t);
  const candidate = makeCandidate(ws.box, {
    version: '1.1.0', minVersion: '1.0.0',
    files: {
      'main.js': '// updated plain main.js\n',
      'lib/feature.js': 'export const feature = 1;\n',
      'README.md': '# updated\n',
      // near-miss names: macOS-like dirs without bundle markers / ordinary files
      'docs/macos/notes.md': 'not a bundle Contents/MacOS path\n',
      'src/framework.js': 'export const nearlyAFramework = true;\n',
      'assets/appcontent.json': '{}\n',
    },
  });
  const appBefore = treeSnapshot(ws.appDir);
  const dataBefore = treeSnapshot(ws.dataDir);
  const checked = checkOk(ws, candidate);
  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.gates.map((gate) => gate.id), ['candidate', 'compatibility', 'activeTasks', 'disk', 'backup']);
  assert.equal(preview.appBundleSafety, undefined, 'no app-bundle gate is added to a plain content preview');
  assert.match(preview.consent.token, /^[0-9a-f]{64}$/);

  const apply = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: preview.consent.token, activeTasks: 0, now: iso(T0_MS + 1000),
  });
  assert.equal(apply.ok, true, JSON.stringify(apply));
  assert.equal(apply.toVersion, '1.1.0');
  assert.equal(apply.revision, 1);
  assert.deepEqual(apply.appliedFiles.slice().sort(), candidate.artifacts.map((artifact) => artifact.target).sort());
  assert.equal(readFileSync(join(ws.appDir, 'lib', 'feature.js'), 'utf8'), 'export const feature = 1;\n');
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore, 'owner data is unchanged by a plain apply');

  const rollback = updates.rollbackUpdate({ root: ws.root, confirm: true, now: iso(T0_MS + 2000) });
  assert.equal(rollback.ok, true, JSON.stringify(rollback));
  assert.equal(rollback.toVersion, '1.0.0');
  assert.equal(rollback.dataPreserved, true);
  assert.equal(rollback.revision, 2);
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore, 'rollback restores the plain managed app byte+mode identically');
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
});

// ---------------------------------------------------------------------------
// 5. Static boundary: the guard is explicit and no signed-bundle path appears
// ---------------------------------------------------------------------------

test('engine source carries the explicit refusal code and never invokes codesign / claims a signed bundle path', () => {
  const source = readFileSync(new URL('../../../scripts/shall-updates.mjs', import.meta.url), 'utf8');
  assert.match(source, /unsupported_app_bundle/);
  assert.match(source, /signed_app_bundle_updater/);
  assert.doesNotMatch(source, /spawnSync|execFileSync|execSync|child_process/);
  // It may *name* codesign in comments/messages, but must not call it as a command.
  assert.doesNotMatch(source, /['"`]\/usr\/bin\/codesign['"`]|['"`]codesign['"`]/);
});
