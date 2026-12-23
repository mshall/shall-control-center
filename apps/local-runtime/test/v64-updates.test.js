// V6.4 §8 — safe local update workflow (real filesystem, temp dirs only).
//
// Covers: manifest/schema/sha256 validation, channel separation, check-now
// local candidate staging, active-task/disk/compatibility/backup gates, explicit
// consent, disabled automatic installation, verified backup + data-preserving
// rollback, incompatible-downgrade refusal, bounded failed-attempt audit and
// intentionally failed staged update recovery (fault injection + crash journal).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as engineModule from '../../../scripts/shall-updates.mjs';
import * as policy from '../../../packages/shall-product/src/updatePolicy.js';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const SCRIPT = join(ROOT, 'scripts', 'shall-updates.mjs');
const T0 = '2026-12-21T12:00:00.000Z';
const T0_MS = Date.parse(T0);
const iso = (ms) => new Date(ms).toISOString();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const shaFile = (path) => sha(readFileSync(path));

// SW-565: the direct engine path is signature-gated like the owner routes.
// This file's fixtures share one synthetic per-process Ed25519 key and bind it
// through the documented `updateSigningTrust` parameter on every candidate
// operation. The same trust is supplied to CLI spawns as a JSON trust file.
const TEST_SIGNING = createUpdateSigningTestKit({
  keyId: 'w565-v64-updates-key', signerId: 'w565-v64-updates-publisher', teamId: 'TEAM-W565-V64-UPDATES',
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
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-updates-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

function treeSnapshot(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const st = lstatSync(child);
      if (st.isDirectory()) walk(child, key);
      else if (st.isFile()) out[key] = { sha256: shaFile(child), bytes: st.size };
      else out[key] = { special: 'non-regular' };
    }
  };
  walk(dir, '');
  return out;
}

function defaultCompatibility(overrides = {}) {
  return { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 }, ...overrides };
}

function makeCandidate(box, options = {}) {
  const dir = join(box, `candidate-${++candidateCounter}`);
  const version = options.version ?? '1.1.0';
  const files = options.files ?? {
    'lib/feature.js': `export const feature = ${JSON.stringify(version)};\n`,
    'README.md': `# Shall candidate ${version}\n`,
  };
  const compatibility = options.compatibility ?? defaultCompatibility();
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
    releasedAt: options.releasedAt ?? T0, notes: options.notes ?? 'synthetic candidate bundle',
    compatibility, artifacts,
  };
  const patched = options.manifestPatch ? options.manifestPatch(manifest) : manifest;
  writeFileSync(join(dir, 'manifest.json'), options.rawManifest ?? JSON.stringify(patched, null, 2));
  if (options.rawManifest === undefined) TEST_SIGNING.signCandidate(dir, { now: T0_MS });
  return { dir, manifest: patched, artifacts, version };
}

function initInstall(t, options = {}) {
  const box = newBox(t);
  const root = join(box, 'install');
  const result = updates.initializeInstall({
    root, version: options.version ?? '1.0.0', channel: options.channel ?? 'stable',
    dataSchemaVersion: options.dataSchemaVersion ?? 1, now: T0,
  });
  assert.equal(result.ok, true, `initializeInstall failed: ${JSON.stringify(result)}`);
  writeFileSync(join(root, 'data', 'notes.md'), 'owner notes, must survive\n');
  mkdirSync(join(root, 'data', 'nested'), { recursive: true });
  writeFileSync(join(root, 'data', 'nested', 'journal.txt'), 'nested owner data\n');
  return {
    box, root, appDir: join(root, 'app'), dataDir: join(root, 'data'), stateDir: join(root, 'state'),
    candidateDir: join(root, 'state', 'candidates'), backupDir: join(root, 'state', 'backups'),
  };
}

function checkOk(ws, candidate, now = T0) {
  const checked = updates.checkForUpdate({ root: ws.root, source: candidate.dir, now });
  assert.equal(checked.ok, true, `check failed: ${JSON.stringify(checked)}`);
  assert.equal(checked.available, true, `candidate not available: ${JSON.stringify(checked)}`);
  return checked;
}

function previewOk(ws, candidateId, now = T0) {
  const preview = updates.previewUpdate({ root: ws.root, candidateId, activeTasks: 0, now });
  assert.equal(preview.ok, true, `preview blocked: ${JSON.stringify(preview)}`);
  return preview;
}

function readAudit(ws) {
  return JSON.parse(readFileSync(join(ws.stateDir, 'audit.json'), 'utf8')).entries;
}

// ---------------------------------------------------------------------------
// 1. Pure policy: manifest schema, semver/compatibility, audit bounds, tokens
// ---------------------------------------------------------------------------

test('policy: manifest schema/schemaVersion/sha256/target rules fail closed', () => {
  assert.equal(policy.isSemver('1.2.3'), true);
  assert.equal(policy.isSemver('1.2'), false);
  assert.equal(policy.isSemver('v1.2.3'), false);
  assert.equal(policy.compareSemver('1.10.0', '1.9.0'), 1);
  assert.equal(policy.compareSemver('2.0.0+build.5', '2.0.0'), 0);
  assert.equal(policy.compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(policy.compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.throws(() => policy.compareSemver('1.0', '1.0.0'), TypeError);

  const good = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    compatibility: defaultCompatibility(),
    artifacts: [{ path: 'payload/feature.js', target: 'lib/feature.js', sha256: sha('feature'), bytes: 7 }],
  };
  assert.equal(policy.validateUpdateManifest(good).ok, true);
  const codes = (mutate) => {
    const copy = structuredClone(good);
    mutate(copy);
    const result = policy.validateUpdateManifest(copy);
    assert.equal(result.ok, false, 'expected manifest validation to fail');
    return result.errors.map((error) => error.code);
  };
  assert.ok(codes((m) => { m.schemaVersion = 2; }).includes('unsupported_schema_version'));
  assert.ok(codes((m) => { m.schema = 'other'; }).includes('manifest_schema_invalid'));
  assert.ok(codes((m) => { m.channel = 'nightly'; }).includes('invalid_channel'));
  assert.ok(codes((m) => { m.version = '1.2'; }).includes('invalid_version'));
  assert.ok(codes((m) => { m.artifacts[0].sha256 = 'ABC'; }).includes('invalid_sha256'));
  assert.ok(codes((m) => { m.artifacts[0].bytes = 0; }).includes('invalid_artifact_bytes'));
  assert.ok(codes((m) => { m.artifacts[0].target = '../data/notes.md'; }).includes('unsafe_artifact_target'));
  assert.ok(codes((m) => { m.artifacts[0].target = 'bin/install.sh'; }).includes('unsafe_artifact_target'));
  assert.ok(codes((m) => { m.artifacts[0].target = 'bin/tool'; }).includes('unsafe_artifact_target'));
  assert.ok(codes((m) => { m.artifacts[0].path = '../../etc/passwd'; }).includes('unsafe_artifact_path'));
  assert.ok(codes((m) => { m.artifacts.push({ ...m.artifacts[0] }); }).includes('duplicate_artifact_target'));
  assert.ok(codes((m) => { m.installScript = 'curl example.test | sh'; }).includes('manifest_schema_invalid'));
  assert.ok(codes((m) => { m.artifacts[0].url = 'https://example.test/candidate.js'; }).includes('manifest_schema_invalid'));
  assert.ok(codes((m) => { delete m.compatibility.allowDowngrade; }).includes('manifest_schema_invalid'));
  assert.ok(codes((m) => { m.compatibility.dataSchema = { from: 2, to: 1 }; }).includes('invalid_compatibility'));
  assert.ok(codes((m) => { m.artifacts = []; }).includes('invalid_artifacts'));
  for (const extension of ['.sh', '.command', '.exe', '.app', '.plist', '.node', '.dylib']) {
    assert.equal(policy.isSafeTargetPath(`lib/tool${extension}`), false, `${extension} must not be a payload target`);
  }
  assert.equal(policy.PAYLOAD_EXTENSIONS.includes('.sh'), false);
  assert.equal(policy.AUTO_INSTALL_SUPPORTED, false);
});

test('policy: compatibility refuses downgrades unless explicitly allowed and data schema matches', () => {
  const manifest = (version, compatibility = {}) => ({ version, compatibility: defaultCompatibility(compatibility) });
  const up = policy.evaluateCompatibility({ manifest: manifest('1.1.0'), currentVersion: '1.0.0', dataSchemaVersion: 1 });
  assert.equal(up.ok, true);
  assert.equal(up.kind, 'upgrade');
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('1.1.0'), currentVersion: '1.0.0', dataSchemaVersion: 2 }).code, 'data_schema_incompatible');
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('1.0.0'), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'no_change');
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('1.1.0', { minVersion: '1.0.1' }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'incompatible_current_version');
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('1.1.0', { maxVersion: '0.9.9' }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'incompatible_current_version');
  // Plain downgrade is refused...
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('0.9.0', { minVersion: '0.5.0' }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'downgrade_not_allowed');
  // ...unless the manifest explicitly allows it and the current version is in range.
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('0.9.0', { minVersion: '0.5.0' }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).ok, false);
  const allowed = policy.evaluateCompatibility({ manifest: manifest('0.9.0', { minVersion: '0.5.0', allowDowngrade: true }), currentVersion: '1.0.0', dataSchemaVersion: 1 });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.kind, 'downgrade');
  // Even an "allowed" downgrade is refused if the current version is outside range or the data schema differs.
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('0.9.0', { minVersion: '1.1.0', allowDowngrade: true }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'incompatible_current_version');
  assert.equal(policy.evaluateCompatibility({ manifest: manifest('0.9.0', { minVersion: '0.5.0', allowDowngrade: true, dataSchema: { from: 2, to: 2 } }), currentVersion: '1.0.0', dataSchemaVersion: 1 }).code, 'data_schema_incompatible');
});

test('policy: audit is bounded, the failed-attempt budget blocks and recovers, consent tokens bind state', () => {
  let entries = [];
  for (let index = 1; index <= 250; index += 1) entries = policy.appendAuditEntry(entries, { seq: index }, 200);
  assert.equal(entries.length, 200);
  assert.equal(entries[0].seq, 51);
  assert.equal(entries[199].seq, 250);
  assert.equal(policy.MAX_AUDIT_ENTRIES, 200);

  const failed = (at, candidateId = 'cand-a') => ({ at, action: 'apply', outcome: 'failed', candidateId });
  const three = [failed(iso(T0_MS)), failed(iso(T0_MS + 1000)), failed(iso(T0_MS + 2000))];
  const blocked = policy.failureBudget(three, { candidateId: 'cand-a', nowMs: T0_MS + 3000 });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.failures, 3);
  assert.equal(blocked.retryAfter, iso(T0_MS + 2000 + policy.FAILURE_COOLDOWN_MS));
  assert.equal(policy.failureBudget(three, { candidateId: 'cand-a', nowMs: T0_MS + 2000 + policy.FAILURE_COOLDOWN_MS }).blocked, false);
  assert.equal(policy.failureBudget(three, { candidateId: 'cand-other', nowMs: T0_MS + 3000 }).blocked, false);
  const withSuccess = [...three, { at: iso(T0_MS + 4000), action: 'apply', outcome: 'success', candidateId: 'cand-a' }];
  assert.equal(policy.failureBudget(withSuccess, { candidateId: 'cand-a', nowMs: T0_MS + 5000 }).blocked, false);
  const crashed = [{ at: iso(T0_MS), action: 'recovery', outcome: 'rolled_back', failedAttempt: true, candidateId: 'cand-a' }];
  assert.equal(policy.failureBudget(crashed, { candidateId: 'cand-a', nowMs: T0_MS + 1000 }).failures, 1);
  const inProcessRecovery = [{ at: iso(T0_MS), action: 'recovery', outcome: 'rolled_back', candidateId: 'cand-a' }];
  assert.equal(policy.failureBudget(inProcessRecovery, { candidateId: 'cand-a', nowMs: T0_MS + 1000 }).failures, 0, 'in-process recovery is not double-counted with its apply/failed entry');

  const base = { nonce: 'a'.repeat(32), installId: 'install-1', revision: 0, candidateId: 'cand-a', manifestDigest: 'b'.repeat(64), backupId: 'backup-0123456789ab', expiresAt: iso(T0_MS + 900000) };
  const token = policy.computeConsentToken(base);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(policy.computeConsentToken({ ...base }), token);
  assert.notEqual(policy.computeConsentToken({ ...base, candidateId: 'cand-b' }), token);
  assert.notEqual(policy.computeConsentToken({ ...base, revision: 1 }), token);
  assert.notEqual(policy.computeConsentToken({ ...base, expiresAt: iso(T0_MS + 900001) }), token);
  assert.notEqual(policy.computeConsentToken({ ...base, nonce: 'c'.repeat(32) }), token);
});

// ---------------------------------------------------------------------------
// 2. Real filesystem: check-now validates + stages; nothing is auto-applied
// ---------------------------------------------------------------------------

test('check-now validates and stages a local candidate per channel without touching app/data', (t) => {
  const ws = initInstall(t);
  const appBefore = treeSnapshot(ws.appDir);
  const dataBefore = treeSnapshot(ws.dataDir);
  const candidate = makeCandidate(ws.box);

  const checked = checkOk(ws, candidate);
  assert.equal(checked.available, true);
  assert.equal(checked.autoInstall, false);
  assert.equal(checked.staged, true);
  assert.equal(checked.kind, 'upgrade');
  assert.match(checked.candidateId, /^1\.1\.0-[0-9a-f]{12}$/);
  const stagedDir = join(ws.candidateDir, 'stable', checked.candidateId);
  assert.equal(shaFile(join(stagedDir, 'manifest.json')), checked.manifestDigest);
  for (const artifact of candidate.artifacts) {
    assert.equal(shaFile(join(stagedDir, artifact.path)), artifact.sha256);
  }
  // No automatic installation: install/app/data are untouched by check.
  const install = JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8'));
  assert.equal(install.version, '1.0.0');
  assert.equal(install.autoInstall, false);
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.deepEqual(readdirSync(ws.backupDir), []);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);
  // No apply has happened.
  assert.equal(readAudit(ws).some((entry) => entry.action === 'apply'), false);

  // Re-checking the same candidate is idempotent.
  const again = checkOk(ws, candidate);
  assert.equal(again.candidateId, checked.candidateId);

  // Policy-invalid candidates are reported as not available and are not staged.
  const same = makeCandidate(ws.box, { version: '1.0.0' });
  const sameResult = updates.checkForUpdate({ root: ws.root, source: same.dir, now: T0 });
  assert.equal(sameResult.ok, true);
  assert.equal(sameResult.available, false);
  assert.equal(sameResult.code, 'no_change');
  assert.equal(existsSync(join(ws.candidateDir, 'stable', sameResult.candidateId)), false);

  const downgrade = makeCandidate(ws.box, { version: '0.9.0', compatibility: defaultCompatibility({ minVersion: '0.5.0' }) });
  const downgradeResult = updates.checkForUpdate({ root: ws.root, source: downgrade.dir, now: T0 });
  assert.equal(downgradeResult.ok, true);
  assert.equal(downgradeResult.available, false);
  assert.equal(downgradeResult.code, 'downgrade_not_allowed');

  const tooNew = makeCandidate(ws.box, { version: '1.2.0', compatibility: defaultCompatibility({ minVersion: '9.0.0' }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: tooNew.dir, now: T0 }).code, 'incompatible_current_version');

  const schemaMismatch = makeCandidate(ws.box, { version: '1.3.0', compatibility: defaultCompatibility({ dataSchema: { from: 2, to: 2 } }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: schemaMismatch.dir, now: T0 }).code, 'data_schema_incompatible');

  // The only staged candidate is still the original 1.1.0.
  assert.deepEqual(readdirSync(join(ws.candidateDir, 'stable')), [checked.candidateId]);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
});

test('check-now rejects tampered artifacts, bad schema versions, unsafe targets and executable payloads', (t) => {
  const ws = initInstall(t);
  const dataBefore = treeSnapshot(ws.dataDir);
  const appBefore = treeSnapshot(ws.appDir);

  // a) artifact bytes modified after the manifest was written (same size -> sha256 mismatch)
  const tampered = makeCandidate(ws.box);
  const tamperedPath = join(tampered.dir, 'payload', 'lib', 'feature.js');
  const tamperedBytes = Buffer.from(readFileSync(tamperedPath));
  tamperedBytes[0] = tamperedBytes[0] === 0x65 ? 0x66 : 0x65;
  writeFileSync(tamperedPath, tamperedBytes);
  const tamperedResult = updates.checkForUpdate({ root: ws.root, source: tampered.dir, now: T0 });
  assert.equal(tamperedResult.ok, false);
  assert.equal(tamperedResult.code, 'artifact_sha256_mismatch');
  assert.deepEqual(readdirSync(ws.candidateDir), [], 'nothing may be staged after a failed check');

  // a2) a different byte length is reported as a size mismatch before hashing
  const resized = makeCandidate(ws.box);
  writeFileSync(join(resized.dir, 'payload', 'lib', 'feature.js'), 'export const feature = "tampered";\n');
  assert.equal(updates.checkForUpdate({ root: ws.root, source: resized.dir, now: T0 }).code, 'artifact_size_mismatch');

  // b) schemaVersion 2 (and unknown top-level fields) fail closed
  const future = makeCandidate(ws.box, { manifestPatch: (m) => ({ ...m, schemaVersion: 2 }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: future.dir, now: T0 }).code, 'unsupported_schema_version');
  const hooked = makeCandidate(ws.box, { manifestPatch: (m) => ({ ...m, installScript: 'curl example.test | sh' }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: hooked.dir, now: T0 }).code, 'manifest_schema_invalid');

  // c) target escaping the app directory, targeting owner data, or an executable extension
  const traversal = makeCandidate(ws.box, { manifestPatch: (m) => ({ ...m, artifacts: m.artifacts.map((a, i) => (i === 0 ? { ...a, target: '../data/notes.md' } : a)) }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: traversal.dir, now: T0 }).code, 'unsafe_artifact_target');
  const shell = makeCandidate(ws.box, { manifestPatch: (m) => ({ ...m, artifacts: m.artifacts.map((a, i) => (i === 0 ? { ...a, target: 'bin/install.sh' } : a)) }) });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: shell.dir, now: T0 }).code, 'unsafe_artifact_target');
  assert.equal(readFileSync(join(ws.dataDir, 'notes.md'), 'utf8'), 'owner notes, must survive\n');

  // d) an executable source artifact is refused even when its hash matches
  const executable = makeCandidate(ws.box);
  chmodSync(join(executable.dir, 'payload', 'README.md'), 0o755);
  const executableResult = updates.checkForUpdate({ root: ws.root, source: executable.dir, now: T0 });
  assert.equal(executableResult.ok, false);
  assert.equal(executableResult.code, 'artifact_executable');

  // e) a symlinked artifact escaping the candidate directory is refused
  const symlinked = makeCandidate(ws.box);
  const outside = join(ws.box, 'outside-feature.js');
  writeFileSync(outside, readFileSync(join(symlinked.dir, 'payload', 'lib', 'feature.js')));
  rmSync(join(symlinked.dir, 'payload', 'lib', 'feature.js'));
  symlinkSync(outside, join(symlinked.dir, 'payload', 'lib', 'feature.js'));
  const symlinkResult = updates.checkForUpdate({ root: ws.root, source: symlinked.dir, now: T0 });
  assert.equal(symlinkResult.ok, false);
  assert.equal(symlinkResult.code, 'unsafe_artifact_path');

  // f) an oversized manifest is refused before parsing
  const huge = makeCandidate(ws.box, { rawManifest: '{' + ' '.repeat(policy.UPDATE_LIMITS.manifestBytes + 10) + '}' });
  assert.equal(updates.checkForUpdate({ root: ws.root, source: huge.dir, now: T0 }).code, 'manifest_too_large');

  assert.deepEqual(treeSnapshot(ws.appDir), appBefore);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.equal(existsSync(join(ws.candidateDir, 'stable')), false, 'no rejected candidate may be staged');
});

test('a staged candidate tampered after check is refused at preview and apply; re-check restores it', (t) => {
  const ws = initInstall(t);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);
  const stagedArtifact = join(ws.candidateDir, 'stable', checked.candidateId, 'payload', 'README.md');
  const original = readFileSync(stagedArtifact);
  const flipFirstByte = (buffer) => {
    const copy = Buffer.from(buffer);
    copy[0] = copy[0] === 0x65 ? 0x66 : 0x65;
    return copy;
  };
  writeFileSync(stagedArtifact, flipFirstByte(original));

  const blockedPreview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(blockedPreview.ok, false);
  assert.equal(blockedPreview.code, 'artifact_sha256_mismatch');
  assert.equal(blockedPreview.consent, null);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);

  // Restore via a fresh check -> stage is valid and preview succeeds.
  const checkedAgain = checkOk(ws, candidate);
  assert.equal(checkedAgain.candidateId, checked.candidateId);
  const preview = previewOk(ws, checked.candidateId);
  // Tamper again after preview: apply must refuse on integrity and leave the app alone.
  const appBefore = treeSnapshot(ws.appDir);
  writeFileSync(stagedArtifact, flipFirstByte(original));
  const applied = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(applied.ok, false);
  assert.equal(applied.code, 'candidate_integrity_failed');
  assert.equal(applied.cause, 'artifact_sha256_mismatch');
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore);
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
});

// ---------------------------------------------------------------------------
// 3. Channel separation
// ---------------------------------------------------------------------------

test('channels stable/beta/development are separated per directory and switching invalidates pending consent', (t) => {
  const ws = initInstall(t);
  const stable = makeCandidate(ws.box, { version: '1.1.0', channel: 'stable' });
  const beta = makeCandidate(ws.box, { version: '1.2.0-beta.1', channel: 'beta', compatibility: defaultCompatibility({ minVersion: '1.0.0' }) });
  const dev = makeCandidate(ws.box, { version: '1.3.0-dev.1', channel: 'development', compatibility: defaultCompatibility({ minVersion: '1.0.0' }) });

  // A beta manifest is not considered while the install follows stable.
  const betaOnStable = updates.checkForUpdate({ root: ws.root, source: beta.dir, now: T0 });
  assert.equal(betaOnStable.ok, false);
  assert.equal(betaOnStable.code, 'channel_mismatch');
  assert.equal(updates.checkForUpdate({ root: ws.root, source: dev.dir, now: T0 }).code, 'channel_mismatch');

  const stableChecked = checkOk(ws, stable);
  const preview = previewOk(ws, stableChecked.candidateId);
  assert.ok(readdirSync(join(ws.candidateDir, 'stable')).includes(stableChecked.candidateId));

  // Switching channel is explicit, bumps the revision and drops pending consent.
  const switched = updates.setChannel({ root: ws.root, channel: 'beta', now: T0 });
  assert.equal(switched.ok, true);
  assert.equal(switched.changed, true);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);
  const staleApply = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, activeTasks: 0, now: T0 });
  assert.equal(staleApply.ok, false);
  assert.equal(staleApply.code, 'consent_required');
  assert.equal(updates.setChannel({ root: ws.root, channel: 'nightly', now: T0 }).code, 'invalid_channel');

  // Now beta manifests are accepted and stable manifests are not.
  assert.equal(updates.checkForUpdate({ root: ws.root, source: stable.dir, now: T0 }).code, 'channel_mismatch');
  const betaChecked = checkOk(ws, beta);
  assert.ok(existsSync(join(ws.candidateDir, 'beta', betaChecked.candidateId)));
  assert.ok(readdirSync(join(ws.candidateDir, 'stable')).includes(stableChecked.candidateId), 'stable staging is preserved separately');
  // Staged candidates from another channel cannot be previewed on beta (they are not in beta's directory)...
  const crossChannel = updates.previewUpdate({ root: ws.root, candidateId: stableChecked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(crossChannel.ok, false);
  assert.equal(crossChannel.code, 'candidate_not_found');
  // ...and a stable-channel candidate copied into beta's directory is refused by manifest.channel.
  cpSync(join(ws.candidateDir, 'stable', stableChecked.candidateId), join(ws.candidateDir, 'beta', stableChecked.candidateId), { recursive: true });
  const mislabelled = updates.previewUpdate({ root: ws.root, candidateId: stableChecked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(mislabelled.ok, false);
  assert.equal(mislabelled.code, 'channel_mismatch');
  rmSync(join(ws.candidateDir, 'beta', stableChecked.candidateId), { recursive: true, force: true });

  // Development is its own channel too.
  assert.equal(updates.setChannel({ root: ws.root, channel: 'development', now: T0 }).ok, true);
  const devChecked = checkOk(ws, dev);
  assert.ok(existsSync(join(ws.candidateDir, 'development', devChecked.candidateId)));
  assert.equal(updates.getStatus({ root: ws.root, now: T0 }).channel, 'development');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
});

// ---------------------------------------------------------------------------
// 4. Preview gates: active tasks, disk, compatibility, backup, auto-install
// ---------------------------------------------------------------------------

test('preview gates: active tasks required/zero, disk required, backup plan required; autoInstall true is rejected', (t) => {
  const ws = initInstall(t);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);

  const unknown = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, now: T0 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'active_tasks_unknown');
  assert.equal(unknown.consent, null);
  assert.deepEqual(unknown.gates.map((gate) => gate.id).sort(), ['activeTasks', 'backup', 'candidate', 'compatibility', 'disk']);
  assert.equal(unknown.gates.find((gate) => gate.id === 'activeTasks').ok, false);

  const busy = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 2, now: T0 });
  assert.equal(busy.ok, false);
  assert.equal(busy.code, 'active_tasks_running');
  assert.equal(busy.consent, null);

  const negative = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: -1, now: T0 });
  assert.equal(negative.ok, false);
  assert.equal(negative.code, 'active_tasks_unknown');

  const noDisk = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, reserveBytes: 1e15, now: T0 });
  assert.equal(noDisk.ok, false);
  assert.equal(noDisk.code, 'insufficient_disk');
  const diskGate = noDisk.gates.find((gate) => gate.id === 'disk');
  assert.equal(diskGate.ok, false);
  assert.ok(diskGate.detail.availableBytes > 0);
  assert.ok(diskGate.detail.requiredBytes > diskGate.detail.availableBytes);
  assert.equal(noDisk.consent, null);

  const ready = previewOk(ws, checked.candidateId);
  assert.equal(ready.autoInstall, false);
  for (const id of ['candidate', 'compatibility', 'activeTasks', 'disk', 'backup']) {
    assert.equal(ready.gates.find((gate) => gate.id === id)?.ok, true, `gate ${id} must pass`);
  }
  const backupGate = ready.gates.find((gate) => gate.id === 'backup');
  assert.deepEqual(backupGate.detail.includes, ['app', 'data']);
  assert.ok(backupGate.detail.bytes > 0);
  assert.equal(ready.consent.required, true);
  assert.match(ready.consent.token, /^[0-9a-f]{64}$/);
  assert.equal(ready.consent.expiresAt, iso(T0_MS + policy.CONSENT_TTL_MS));
  assert.equal(ready.backup.includes.includes('data'), true);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), true);
  // Previewing cannot install anything on its own.
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');

  // A new preview invalidates the previous token (pending consent is replaced).
  const second = previewOk(ws, checked.candidateId);
  assert.notEqual(second.consent.token, ready.consent.token);
  const oldToken = updates.applyUpdate({ root: ws.root, consentToken: ready.consent.token, activeTasks: 0, now: T0 });
  assert.equal(oldToken.ok, false);
  assert.equal(oldToken.code, 'consent_invalid');

  // Stored autoInstall: true is not accepted by any command.
  const installPath = join(ws.stateDir, 'install.json');
  const install = JSON.parse(readFileSync(installPath, 'utf8'));
  writeFileSync(installPath, JSON.stringify({ ...install, autoInstall: true }, null, 2));
  const status = updates.getStatus({ root: ws.root, now: T0 });
  assert.equal(status.ok, false);
  assert.equal(status.code, 'auto_install_not_supported');
  const applyAuto = updates.applyUpdate({ root: ws.root, consentToken: second.consent.token, activeTasks: 0, now: T0 });
  assert.equal(applyAuto.ok, false);
  assert.equal(applyAuto.code, 'auto_install_not_supported');
  writeFileSync(installPath, JSON.stringify(install, null, 2));
});

test('preview backup gate blocks when app/data cannot be inventoried (symlink) and falls back to no consent', (t) => {
  const ws = initInstall(t);
  symlinkSync(join(ws.dataDir, 'notes.md'), join(ws.dataDir, 'linked-notes.md'));
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);
  const preview = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, false);
  const backupGate = preview.gates.find((gate) => gate.id === 'backup');
  assert.equal(backupGate.ok, false);
  assert.equal(backupGate.code, 'unsupported_symlink');
  assert.equal(preview.consent, null);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
});

// ---------------------------------------------------------------------------
// 5. Explicit consent semantics
// ---------------------------------------------------------------------------

test('consent is explicit, one-time, expiring, bound to candidate + revision, and gates re-check at apply', (t) => {
  const ws = initInstall(t);
  const candidate = makeCandidate(ws.box);
  const noPreview = updates.applyUpdate({ root: ws.root, consentToken: '0'.repeat(64), activeTasks: 0, now: T0 });
  assert.equal(noPreview.ok, false);
  assert.equal(noPreview.code, 'consent_required');

  const checked = checkOk(ws, candidate);
  const preview = previewOk(ws, checked.candidateId);

  const wrongToken = updates.applyUpdate({ root: ws.root, consentToken: 'f'.repeat(64), activeTasks: 0, now: T0 });
  assert.equal(wrongToken.ok, false);
  assert.equal(wrongToken.code, 'consent_invalid');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), true, 'a wrong token does not consume the real one');

  const wrongCandidate = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, candidateId: '1.1.0-000000000000', activeTasks: 0, now: T0 });
  assert.equal(wrongCandidate.ok, false);
  assert.equal(wrongCandidate.code, 'consent_invalid');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), true);

  // Expired token: 15 minutes after issue is no longer valid.
  const expired = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, activeTasks: 0, now: iso(T0_MS + policy.CONSENT_TTL_MS) });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'consent_expired');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');

  // Fresh preview, then a blocked apply (active task) consumes the single-use token.
  const fresh = previewOk(ws, checked.candidateId, iso(T0_MS + 1000));
  const blockedApply = updates.applyUpdate({ root: ws.root, consentToken: fresh.consent.token, activeTasks: 1, now: iso(T0_MS + 2000) });
  assert.equal(blockedApply.ok, false);
  assert.equal(blockedApply.code, 'active_tasks_running');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);
  const replay = updates.applyUpdate({ root: ws.root, consentToken: fresh.consent.token, activeTasks: 0, now: iso(T0_MS + 3000) });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'consent_required', 'a consumed token cannot be replayed');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');

  // Fresh preview, then an apply-time disk failure: still explicit, still no change.
  const third = previewOk(ws, checked.candidateId, iso(T0_MS + 4000));
  const noDisk = updates.applyUpdate({ root: ws.root, consentToken: third.consent.token, activeTasks: 0, reserveBytes: 1e15, now: iso(T0_MS + 5000) });
  assert.equal(noDisk.ok, false);
  assert.equal(noDisk.code, 'insufficient_disk');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);

  // Fresh preview + apply with a valid token succeeds.
  const fourth = previewOk(ws, checked.candidateId, iso(T0_MS + 6000));
  const applied = updates.applyUpdate({ root: ws.root, consentToken: fourth.consent.token, activeTasks: 0, now: iso(T0_MS + 7000) });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(applied.autoInstall, false);
  const replayAfterSuccess = updates.applyUpdate({ root: ws.root, consentToken: fourth.consent.token, activeTasks: 0, now: iso(T0_MS + 8000) });
  assert.equal(replayAfterSuccess.ok, false);
  assert.equal(replayAfterSuccess.code, 'consent_required');
});

// ---------------------------------------------------------------------------
// 6. Apply: verified backup, data preservation, explicit rollback
// ---------------------------------------------------------------------------

test('apply makes a verified app+data backup, preserves owner data, and rollback restores the app while keeping live data', (t) => {
  const ws = initInstall(t);
  // An untracked app file another owner added must survive the update and rollback.
  writeFileSync(join(ws.appDir, 'local-notes.txt'), 'my local app note\n');
  const appBefore = treeSnapshot(ws.appDir);
  const dataBefore = treeSnapshot(ws.dataDir);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);
  const preview = previewOk(ws, checked.candidateId);

  // Owner data changes after preview but before apply: backup + apply must use the latest data.
  writeFileSync(join(ws.dataDir, 'written-after-preview.txt'), 'late owner data\n');

  const applied = updates.applyUpdate({ root: ws.root, candidateId: checked.candidateId, consentToken: preview.consent.token, activeTasks: 0, now: T0 });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.fromVersion, '1.0.0');
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(applied.backupId, preview.backup.backupId);
  assert.equal(applied.dataPreserved, true);
  assert.deepEqual(applied.appliedFiles.sort(), candidate.artifacts.map((a) => a.target).sort());

  // App now has the candidate content + untouched local file; modes are non-executable.
  assert.equal(readFileSync(join(ws.appDir, 'lib', 'feature.js'), 'utf8'), readFileSync(join(candidate.dir, 'payload', 'lib', 'feature.js'), 'utf8'));
  assert.equal(shaFile(join(ws.appDir, 'lib', 'feature.js')), candidate.artifacts.find((a) => a.target === 'lib/feature.js').sha256);
  assert.equal(shaFile(join(ws.appDir, 'README.md')), candidate.artifacts.find((a) => a.target === 'README.md').sha256);
  assert.equal(statSync(join(ws.appDir, 'lib', 'feature.js')).mode & 0o111, 0, 'payload files must not be executable');
  assert.equal(statSync(join(ws.appDir, 'README.md')).mode & 0o777, 0o644);
  assert.equal(readFileSync(join(ws.appDir, 'local-notes.txt'), 'utf8'), 'my local app note\n');
  assert.equal(shaFile(join(ws.appDir, 'main.js')), appBefore['main.js'].sha256, 'untouched original app file remains');

  // Owner data is byte-for-byte unchanged by apply (including the late file).
  assert.deepEqual(treeSnapshot(ws.dataDir), { ...dataBefore, 'written-after-preview.txt': { sha256: sha('late owner data\n'), bytes: 'late owner data\n'.length } });

  // Backup is complete and holds the pre-update app + latest owner data.
  const backupDir = join(ws.backupDir, applied.backupId);
  const backupManifest = JSON.parse(readFileSync(join(backupDir, 'backup.json'), 'utf8'));
  assert.equal(backupManifest.backupId, applied.backupId);
  assert.equal(backupManifest.fromVersion, '1.0.0');
  assert.equal(backupManifest.toVersion, '1.1.0');
  assert.equal(backupManifest.candidateId, checked.candidateId);
  assert.equal(backupManifest.fromInstall.version, '1.0.0');
  assert.deepEqual(treeSnapshot(join(backupDir, 'app')), appBefore);
  assert.equal(readFileSync(join(backupDir, 'data', 'written-after-preview.txt'), 'utf8'), 'late owner data\n');

  // Install receipt and audit reflect the applied update.
  const install = JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8'));
  assert.equal(install.version, '1.1.0');
  assert.equal(install.previousVersion, '1.0.0');
  assert.equal(install.backupId, applied.backupId);
  assert.equal(install.dataSchemaVersion, 1);
  assert.equal(install.autoInstall, false);
  assert.ok(install.files.some((file) => file.path === 'local-notes.txt'));
  for (const artifact of candidate.artifacts) {
    assert.equal(install.files.find((file) => file.path === artifact.target)?.sha256, artifact.sha256);
  }
  assert.ok(readAudit(ws).some((entry) => entry.action === 'apply' && entry.outcome === 'success' && entry.toVersion === '1.1.0'));
  assert.equal(existsSync(join(ws.stateDir, 'journal.json')), false);
  assert.deepEqual(readdirSync(join(ws.stateDir, 'staging')), []);

  // A rollback needs an explicit confirmation.
  const unconfirmed = updates.rollbackUpdate({ root: ws.root, now: T0 });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, 'rollback_confirmation_required');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.1.0');

  // More owner data created after the update: rollback must NOT clobber it.
  writeFileSync(join(ws.dataDir, 'after-update.txt'), 'written after update\n');
  const dataAfterUpdate = treeSnapshot(ws.dataDir);

  const rolledBack = updates.rollbackUpdate({ root: ws.root, confirm: true, now: iso(T0_MS + 5000) });
  assert.equal(rolledBack.ok, true, JSON.stringify(rolledBack));
  assert.equal(rolledBack.backupId, applied.backupId);
  assert.equal(rolledBack.fromVersion, '1.1.0');
  assert.equal(rolledBack.toVersion, '1.0.0');
  assert.equal(rolledBack.dataPreserved, true);

  // App is byte-for-byte the pre-update app again; live data (incl. after-update file) is untouched.
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore);
  assert.equal(existsSync(join(ws.appDir, 'lib', 'feature.js')), false);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataAfterUpdate);
  assert.equal(readFileSync(join(ws.dataDir, 'after-update.txt'), 'utf8'), 'written after update\n');
  const installAfter = JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8'));
  assert.equal(installAfter.version, '1.0.0');
  assert.equal(installAfter.previousVersion, '1.1.0');
  assert.equal(installAfter.backupId, null);
  assert.equal(installAfter.revision, 2);
  assert.equal(installAfter.autoInstall, false);
  // The backup is retained for manual recovery and the rollback is audited.
  assert.ok(existsSync(backupDir));
  assert.ok(ws.box && existsSync(join(ws.backupDir, applied.backupId, 'backup.json')));
  assert.ok(readAudit(ws).some((entry) => entry.action === 'rollback' && entry.outcome === 'success' && entry.toVersion === '1.0.0'));
  assert.equal(existsSync(join(ws.stateDir, 'journal.json')), false);
  assert.deepEqual(readdirSync(join(ws.stateDir, 'staging')), []);

  // Rolling back again has nothing to restore.
  const again = updates.rollbackUpdate({ root: ws.root, confirm: true, now: iso(T0_MS + 6000) });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'no_backup');
});

// ---------------------------------------------------------------------------
// 7. Downgrades: refused unless explicitly declared compatible; data schema refusal
// ---------------------------------------------------------------------------

test('incompatible downgrades are refused; an explicitly declared compatible downgrade can apply and roll back', (t) => {
  const ws = initInstall(t);
  const refused = makeCandidate(ws.box, { version: '0.9.0', compatibility: defaultCompatibility({ minVersion: '0.5.0' }) });
  const refusedResult = updates.checkForUpdate({ root: ws.root, source: refused.dir, now: T0 });
  assert.equal(refusedResult.ok, true);
  assert.equal(refusedResult.available, false);
  assert.equal(refusedResult.code, 'downgrade_not_allowed');
  assert.equal(existsSync(join(ws.candidateDir, 'stable', refusedResult.candidateId)), false);

  const allowed = makeCandidate(ws.box, { version: '0.9.0', compatibility: defaultCompatibility({ minVersion: '0.5.0', allowDowngrade: true }) });
  const checked = checkOk(ws, allowed);
  assert.equal(checked.kind, 'downgrade');
  const preview = previewOk(ws, checked.candidateId);
  assert.equal(preview.kind, 'downgrade');
  assert.equal(preview.gates.find((gate) => gate.id === 'compatibility').ok, true);
  const applied = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, activeTasks: 0, now: T0 });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '0.9.0');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '0.9.0');
  assert.equal(readFileSync(join(ws.dataDir, 'notes.md'), 'utf8'), 'owner notes, must survive\n');

  const rolledBack = updates.rollbackUpdate({ root: ws.root, confirm: true, now: iso(T0_MS + 1000) });
  assert.equal(rolledBack.ok, true, JSON.stringify(rolledBack));
  assert.equal(rolledBack.toVersion, '1.0.0');
});

// ---------------------------------------------------------------------------
// 8. Intentionally failed staged update recovery (in-process + crash journal)
// ---------------------------------------------------------------------------

test('a failed staged update rolls back automatically and leaves app, data and receipt intact', (t) => {
  const ws = initInstall(t);
  const appBefore = treeSnapshot(ws.appDir);
  const dataBefore = treeSnapshot(ws.dataDir);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);

  const preview = previewOk(ws, checked.candidateId);
  const failed = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: preview.consent.token,
    activeTasks: 0, now: T0, __faultAt: 'after-swap',
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'apply_failed_rolled_back');
  assert.equal(failed.cause, 'injected_fault');
  assert.equal(failed.rolledBack, true);
  assert.equal(failed.backupId, preview.backup.backupId);

  // The staged swap happened and was undone from the verified backup.
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore, 'app must be byte-for-byte restored after a failed swap');
  assert.equal(existsSync(join(ws.appDir, 'lib', 'feature.js')), false);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore, 'owner data must survive the failed update');
  const install = JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8'));
  assert.equal(install.version, '1.0.0');
  assert.equal(install.backupId, null);
  assert.equal(install.revision, 1, 'recovery bumps the revision so stale consents cannot be replayed');
  assert.equal(existsSync(join(ws.stateDir, 'journal.json')), false);
  assert.deepEqual(readdirSync(join(ws.stateDir, 'staging')), []);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false);
  assert.ok(existsSync(join(ws.backupDir, preview.backup.backupId, 'backup.json')), 'the verified backup is retained after rollback');
  assert.ok(readAudit(ws).some((entry) => entry.action === 'apply' && entry.outcome === 'failed' && entry.candidateId === checked.candidateId));
  assert.ok(readAudit(ws).some((entry) => entry.action === 'recovery' && entry.outcome === 'rolled_back'));
  assert.equal(readAudit(ws).filter((entry) => entry.action === 'apply' && entry.outcome === 'failed').length, 1, 'one failed attempt is counted once');

  // A failure before the swap leaves the app untouched and also recovers cleanly.
  const second = previewOk(ws, checked.candidateId);
  const failedBeforeSwap = updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: second.consent.token,
    activeTasks: 0, now: iso(T0_MS + 1000), __faultAt: 'while-staging',
  });
  assert.equal(failedBeforeSwap.ok, false);
  assert.equal(failedBeforeSwap.code, 'apply_failed_rolled_back');
  assert.equal(failedBeforeSwap.cause, 'injected_fault');
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.equal(existsSync(join(ws.stateDir, 'journal.json')), false);
  assert.deepEqual(readdirSync(join(ws.stateDir, 'staging')), []);

  // The install is still usable: a fresh preview + apply succeeds after the failures.
  const third = previewOk(ws, checked.candidateId, iso(T0_MS + 2000));
  const applied = updates.applyUpdate({ root: ws.root, consentToken: third.consent.token, activeTasks: 0, now: iso(T0_MS + 3000) });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(ws.appDir, 'lib', 'feature.js'), 'utf8'), readFileSync(join(candidate.dir, 'payload', 'lib', 'feature.js'), 'utf8'));
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.1.0');
});

test('an interrupted update (simulated crash after swap) is recovered by the journal on the next command', (t) => {
  const ws = initInstall(t);
  const appBefore = treeSnapshot(ws.appDir);
  const dataBefore = treeSnapshot(ws.dataDir);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);
  const preview = previewOk(ws, checked.candidateId);

  assert.throws(() => updates.applyUpdate({
    root: ws.root, candidateId: checked.candidateId, consentToken: preview.consent.token,
    activeTasks: 0, now: T0, __simulateCrashAt: 'after-swap',
  }), (error) => error.code === 'simulated_crash');

  // Mid-swap state on disk: receipt still says 1.0.0, journal exists, app is the new tree.
  assert.ok(existsSync(join(ws.stateDir, 'journal.json')));
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
  assert.ok(existsSync(join(ws.appDir, 'lib', 'feature.js')), 'the crash happened after the app swap');
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.equal(existsSync(join(ws.stateDir, 'pending-consent.json')), false, 'consent was consumed before the crash');
  assert.equal(existsSync(join(ws.stateDir, 'update.lock')), false, 'the simulated crash releases the lock');

  // The next command recovers from the journal before doing anything else.
  const status = updates.getStatus({ root: ws.root, now: iso(T0_MS + 1000) });
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.version, '1.0.0');
  assert.equal(status.recovery?.recovered, true);
  assert.deepEqual(treeSnapshot(ws.appDir), appBefore, 'journal recovery restores the verified pre-update app');
  assert.equal(existsSync(join(ws.appDir, 'lib', 'feature.js')), false);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore);
  assert.equal(existsSync(join(ws.stateDir, 'journal.json')), false);
  assert.deepEqual(readdirSync(join(ws.stateDir, 'staging')), []);
  const install = JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8'));
  assert.equal(install.revision, 1);
  assert.ok(readAudit(ws).some((entry) => entry.action === 'recovery' && entry.outcome === 'rolled_back' && entry.failedAttempt === true));
  assert.equal(readAudit(ws).filter((entry) => entry.action === 'recovery').length, 1);

  // Recovery is a counted failed attempt (1), so a fresh preview + apply still works.
  const next = previewOk(ws, checked.candidateId, iso(T0_MS + 2000));
  const applied = updates.applyUpdate({ root: ws.root, consentToken: next.consent.token, activeTasks: 0, now: iso(T0_MS + 3000) });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.1.0');
  assert.deepEqual(treeSnapshot(ws.dataDir), dataBefore, 'owner data is untouched by crash recovery and the retry');
});

// ---------------------------------------------------------------------------
// 9. Bounded failed-attempt audit / quarantine
// ---------------------------------------------------------------------------

test('three failed apply attempts quarantine the candidate until the cooldown; success resets the budget', (t) => {
  const ws = initInstall(t);
  const candidate = makeCandidate(ws.box);
  const checked = checkOk(ws, candidate);
  let nowMs = T0_MS;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const preview = previewOk(ws, checked.candidateId, iso(nowMs));
    const failed = updates.applyUpdate({
      root: ws.root, candidateId: checked.candidateId, consentToken: preview.consent.token,
      activeTasks: 0, now: iso(nowMs), __faultAt: 'after-swap',
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'apply_failed_rolled_back');
    nowMs += 1000;
  }
  const blocked = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: iso(nowMs) });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'too_many_failures');
  assert.equal(blocked.consent, null);
  assert.equal(blocked.gates.length, 0);
  assert.equal(blocked.retryAfter, iso(nowMs - 1000 + policy.FAILURE_COOLDOWN_MS));
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.0.0');
  assert.equal(readAudit(ws).filter((entry) => entry.action === 'apply' && entry.outcome === 'failed').length, 3);

  // Before the cooldown the candidate cannot be previewed, so no token can be issued.
  const stillBlocked = updates.previewUpdate({ root: ws.root, candidateId: checked.candidateId, activeTasks: 0, now: iso(nowMs + 1000) });
  assert.equal(stillBlocked.code, 'too_many_failures');

  // After the cooldown a fresh preview is allowed and the next apply succeeds, resetting the budget.
  const retryAt = Date.parse(blocked.retryAfter);
  const after = previewOk(ws, checked.candidateId, iso(retryAt));
  const applied = updates.applyUpdate({ root: ws.root, consentToken: after.consent.token, activeTasks: 0, now: iso(retryAt + 1000) });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.1.0');
  const audit = readAudit(ws);
  assert.ok(audit.length <= policy.MAX_AUDIT_ENTRIES);
  assert.equal(audit.at(-1).action, 'apply');
  assert.equal(audit.at(-1).outcome, 'success');
});

// ---------------------------------------------------------------------------
// 10. Data-schema-changing update: rollback is refused to protect owner data
// ---------------------------------------------------------------------------

test('rollback after a data-schema-changing update is refused; the newer app and owner data stay intact', (t) => {
  const ws = initInstall(t, { dataSchemaVersion: 1 });
  const candidate = makeCandidate(ws.box, {
    version: '1.2.0', files: { 'lib/schema.js': 'export const DATA_SCHEMA = 2;\n', 'README.md': '# 1.2.0\n' },
    compatibility: defaultCompatibility({ dataSchema: { from: 1, to: 2 } }),
  });
  const checked = checkOk(ws, candidate);
  const preview = previewOk(ws, checked.candidateId);
  const applied = updates.applyUpdate({ root: ws.root, consentToken: preview.consent.token, activeTasks: 0, now: T0 });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.dataSchemaVersion, 2);
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).dataSchemaVersion, 2);

  writeFileSync(join(ws.dataDir, 'schema-2-data.txt'), 'owner data written under schema 2\n');
  const appAfterUpdate = treeSnapshot(ws.appDir);
  const dataAfterUpdate = treeSnapshot(ws.dataDir);

  const refused = updates.rollbackUpdate({ root: ws.root, confirm: true, now: iso(T0_MS + 1000) });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'incompatible_downgrade');
  assert.equal(refused.dataPreserved, true);
  assert.equal(JSON.parse(readFileSync(join(ws.stateDir, 'install.json'), 'utf8')).version, '1.2.0');
  assert.deepEqual(treeSnapshot(ws.appDir), appAfterUpdate);
  assert.deepEqual(treeSnapshot(ws.dataDir), dataAfterUpdate);
  assert.equal(readFileSync(join(ws.dataDir, 'schema-2-data.txt'), 'utf8'), 'owner data written under schema 2\n');
  assert.ok(existsSync(join(ws.backupDir, applied.backupId, 'backup.json')), 'the pre-update backup (including data snapshot) is retained');
  assert.equal(readFileSync(join(ws.backupDir, applied.backupId, 'data', 'notes.md'), 'utf8'), 'owner notes, must survive\n');
  assert.ok(readAudit(ws).some((entry) => entry.action === 'rollback' && entry.outcome === 'failed' && entry.code === 'incompatible_downgrade'));

  // The install remains usable for a later candidate that expects data schema 2.
  const newer = makeCandidate(ws.box, {
    version: '1.3.0', compatibility: defaultCompatibility({ minVersion: '1.0.0', dataSchema: { from: 2, to: 2 } }),
  });
  const newerChecked = checkOk(ws, newer);
  const newerPreview = previewOk(ws, newerChecked.candidateId, iso(T0_MS + 2000));
  const newerApplied = updates.applyUpdate({ root: ws.root, consentToken: newerPreview.consent.token, activeTasks: 0, now: iso(T0_MS + 3000) });
  assert.equal(newerApplied.ok, true, JSON.stringify(newerApplied));
  assert.equal(newerApplied.toVersion, '1.3.0');
  assert.equal(readFileSync(join(ws.dataDir, 'schema-2-data.txt'), 'utf8'), 'owner data written under schema 2\n');
});

// ---------------------------------------------------------------------------
// 11. CLI smoke: JSON, exit codes, full check -> preview -> apply -> rollback
// ---------------------------------------------------------------------------

function runCli(args) {
  const fullArgs = cliTrustFile === null ? args : [...args, '--trusted-keys', cliTrustFile];
  const result = spawnSync(process.execPath, [SCRIPT, ...fullArgs], { encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* --help prints text */ }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

let cliTrustFile = null;

test('CLI: JSON output, exit codes and explicit --confirm/--consent flow work in a temp root', (t) => {
  const ws = newBox(t);
  const root = join(ws, 'install');
  const candidate = makeCandidate(ws, { version: '1.1.0' });
  cliTrustFile = join(ws, 'trusted-keys.json');
  writeFileSync(cliTrustFile, JSON.stringify({ trustedKeys: TEST_SIGNING.trustedKeys }, null, 2));
  t.after(() => { cliTrustFile = null; });

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /safe local updates/);
  assert.match(help.stdout, /--consent <token>/);

  assert.equal(runCli(['bogus-command']).status, 2);
  assert.equal(runCli(['preview', '--root', root, '--bogus', 'x']).status, 2);

  const init = runCli(['init', '--root', root, '--version', '1.0.0', '--channel', 'stable', '--now', T0]);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  assert.equal(init.json.ok, true);
  writeFileSync(join(root, 'data', 'notes.md'), 'owner notes, must survive\n');

  const check = runCli(['check-now', '--root', root, '--source', candidate.dir, '--now', T0, '--json']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.json.available, true);
  const candidateId = check.json.candidateId;
  assert.match(candidateId, /^1\.1\.0-[0-9a-f]{12}$/);

  const busy = runCli(['preview', '--root', root, '--candidate', candidateId, '--active-tasks', '1', '--now', T0]);
  assert.equal(busy.status, 1);
  assert.equal(busy.json.code, 'active_tasks_running');
  const unknown = runCli(['preview', '--root', root, '--candidate', candidateId, '--now', T0]);
  assert.equal(unknown.status, 1);
  assert.equal(unknown.json.code, 'active_tasks_unknown');

  const preview = runCli(['preview', '--root', root, '--candidate', candidateId, '--active-tasks', '0', '--now', T0]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(preview.json.ok, true);
  assert.match(preview.json.consent.token, /^[0-9a-f]{64}$/);

  // Apply without the explicit token is refused (no implicit consent flag exists).
  const noConsent = runCli(['apply', '--root', root, '--candidate', candidateId, '--active-tasks', '0', '--now', T0]);
  assert.equal(noConsent.status, 1);
  assert.equal(noConsent.json.code, 'consent_invalid');

  const apply = runCli(['apply', '--root', root, '--consent', preview.json.consent.token, '--candidate', candidateId, '--active-tasks', '0', '--now', T0]);
  assert.equal(apply.status, 0, apply.stdout + apply.stderr);
  assert.equal(apply.json.toVersion, '1.1.0');
  assert.equal(apply.json.autoInstall, false);

  const status = runCli(['status', '--root', root, '--now', iso(T0_MS + 1000)]);
  assert.equal(status.status, 0);
  assert.equal(status.json.version, '1.1.0');

  const unconfirmed = runCli(['rollback', '--root', root, '--now', iso(T0_MS + 2000)]);
  assert.equal(unconfirmed.status, 1);
  assert.equal(unconfirmed.json.code, 'rollback_confirmation_required');
  const rollback = runCli(['rollback', '--root', root, '--confirm', '--now', iso(T0_MS + 3000)]);
  assert.equal(rollback.status, 0, rollback.stdout + rollback.stderr);
  assert.equal(rollback.json.toVersion, '1.0.0');
  assert.equal(readFileSync(join(root, 'data', 'notes.md'), 'utf8'), 'owner notes, must survive\n');
  assert.equal(runCli(['status', '--root', root]).json.version, '1.0.0');
});

// ---------------------------------------------------------------------------
// 12. Static boundary: no network, no process execution, no auto-install path
// ---------------------------------------------------------------------------

test('workflow source imports only local/Node stdlib modules and contains no network, process-exec or auto-install path', () => {
  const scriptSource = readFileSync(SCRIPT, 'utf8');
  const policySource = readFileSync(join(ROOT, 'packages', 'shall-product', 'src', 'updatePolicy.js'), 'utf8');
  const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  const scriptCode = stripComments(scriptSource);
  const policyCode = stripComments(policySource);

  const importsOf = (code) => [...code.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1]).sort();
  // SW-484: the staging code also carries the pure detached-signature module
  // (no FS/network; the pure module's only import is node:crypto).
  assert.deepEqual(importsOf(scriptCode), [
    '../apps/local-runtime/src/updateSigningGate.js',
    '../packages/shall-product/src/updatePolicy.js', '../packages/shall-product/src/updateSigning.js',
    'node:crypto', 'node:fs', 'node:path', 'node:url',
  ].sort());
  assert.deepEqual(importsOf(policyCode), ['node:crypto', 'node:path'].sort());

  for (const [label, code] of [['script', scriptCode], ['policy', policyCode]]) {
    for (const banned of [/node:(?:http|https|net|tls|dgram|child_process|worker_threads)/, /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bnpm\s+install\b/, /\bgit\s+pull\b/, /\bgit\s+clone\b/, /\bexecSync\b/, /\bspawnSync\b/, /\bexecFile\b/, /\bcurl\b/, /\bwget\b/]) {
      assert.equal(banned.test(code), false, `${label} must not match ${banned}`);
    }
    assert.equal(/\bimport\s*\(/.test(code), false, `${label} must not dynamically import code`);
  }
  // Automatic installation is not implemented: the only stored value is literal false.
  assert.equal(policy.AUTO_INSTALL_SUPPORTED, false);
  assert.match(scriptSource, /autoInstall: false/);
  assert.doesNotMatch(scriptCode, /autoApply|autoInstall:\s*true|SHALL_UPDATE_AUTO/);
  // Payloads are content files under <root>/app; no installers, binaries or host runtime files.
  for (const extension of ['.sh', '.command', '.app', '.exe', '.bat', '.cmd', '.ps1', '.dylib', '.so', '.node']) {
    assert.equal(policy.PAYLOAD_EXTENSIONS.includes(extension), false);
  }
  // The script never resolves paths from the repo checkout or the app bundle — only the provided --root tree.
  assert.equal(scriptCode.includes('__dirname'), false);
  assert.equal(/import\.meta\.url[^\n]*\.\.\/\.\./.test(scriptCode), false);
});
