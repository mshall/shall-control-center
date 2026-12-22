// V6.4 §8 D08 — explicit manual CLI around the macOS app-bundle updater
// prototype (scripts/shall-app-bundle-update.mjs).
//
// macOS only: every fixture is a fresh mkdtemp copy of the repo template
// packaging/macos/Shall Control Center.app, ad-hoc signed by the test and
// removed in t.after. The installed app is never opened, copied or launched.
// This suite writes no evidence file (keeps the change additive/scoped).
//
// What this suite pins:
//   1. help + usage: explicit commands, ad-hoc/not-production warning, JSON
//      refusals and exit code 2 for bad usage;
//   2. status is read-only and reports version/build, bundle id, ad-hoc
//      signature state and retained sibling backups (path + old version);
//   3. plan is read-only and apply refuses without BOTH --plan-digest and
//      --confirm-version, refuses a wrong version, a wrong digest and a
//      tampered candidate with zero mutation; exact consent applies and the
//      returned backupDir is a byte-identical signed copy of the old bundle;
//   4. rollback requires --confirm-version equal to the backup's short version
//      and restores the previous bytes + signature;
//   5. --discard-backup removes the backup only after a verified apply;
//   6. a changed-but-valid candidate after plan is refused (plan_digest_mismatch);
//   7. static boundary: imports only node builtins + ./app-bundle-updater.mjs,
//      never the shipped engine; engine keeps unsupported_app_bundle and never
//      references this CLI; no signing identity, notarization or auto-run code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '../../../scripts/shall-app-bundle-update.mjs';
import * as updater from '../../../scripts/app-bundle-updater.mjs';

const IS_DARWIN = process.platform === 'darwin';
const HAS_TOOLS = existsSync('/usr/bin/codesign') && existsSync('/usr/bin/plutil');
const SKIP = IS_DARWIN && HAS_TOOLS ? false : 'macOS /usr/bin/codesign and /usr/bin/plutil are required for the app-bundle updater CLI';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEMPLATE_APP = join(REPO_ROOT, 'packaging/macos/Shall Control Center.app');
const CLI_FILE = join(REPO_ROOT, 'scripts/shall-app-bundle-update.mjs');
const PROTOTYPE_FILE = join(REPO_ROOT, 'scripts/app-bundle-updater.mjs');
const ENGINE_FILE = join(REPO_ROOT, 'scripts/shall-updates.mjs');
const BUNDLE_ID = 'com.shall.controlcenter.personal';
const OWNER_DATA = 'owner data outside the app must remain byte-identical\n';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const shaFile = (file) => sha256(readFileSync(file));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
  };
}

function cli(...args) {
  const result = run(process.execPath, [CLI_FILE, ...args]);
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* --help / no-args text is not JSON */ }
  return { ...result, json };
}

function plutilGet(plistPath, key) {
  const result = run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath]);
  assert.equal(result.status, 0, `plutil -extract ${key} failed: ${result.output}`);
  return result.stdout.trim();
}

function plutilSet(plistPath, key, value) {
  const result = run('/usr/bin/plutil', ['-replace', key, '-string', value, plistPath]);
  assert.equal(result.status, 0, `plutil -replace ${key}=${value} failed: ${result.output}`);
}

function codesignVerify(appDir) {
  const result = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir]);
  return { status: result.status, ok: result.status === 0, output: result.output.slice(-1200) };
}

function formatMode(mode) {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`;
}

/** Complete tree description (files: size+sha256+mode; dirs: mode; symlinks: target). No following links. */
function describeTree(root) {
  const entries = [];
  const walk = (absDir, relDir) => {
    for (const name of readdirSync(absDir).sort()) {
      const abs = join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        entries.push({ path: rel, type: 'symlink', target: readlinkSync(abs) });
      } else if (st.isDirectory()) {
        entries.push({ path: rel, type: 'directory', mode: formatMode(st.mode) });
        walk(abs, rel);
      } else if (st.isFile()) {
        entries.push({ path: rel, type: 'file', mode: formatMode(st.mode), size: st.size, sha256: shaFile(abs) });
      } else {
        entries.push({ path: rel, type: 'other', mode: formatMode(st.mode) });
      }
    }
  };
  walk(root, '');
  return entries;
}

function snapshotTree(root) {
  const snapshot = {};
  for (const entry of describeTree(root)) snapshot[entry.path] = entry;
  return snapshot;
}

function leftovers(box) {
  return readdirSync(box).filter((name) => name.includes('.staging-') || name.includes('.failed-') || name.includes('.replaced-'));
}

function backupNames(box) {
  return readdirSync(box).filter((name) => name.includes('.backup-'));
}

let candidateSeq = 0;

/** Fresh signed source bundle: temp copy of the repo template with version/build and ad-hoc signature. */
function makeSource(t, options = {}) {
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-updater-cli-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const app = join(box, 'Shall Control Center.app');
  cpSync(TEMPLATE_APP, app, { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(app, 'Contents/Resources/source-only.txt'), 'resource shipped only in 3.0.0\n');
  const plistPath = join(app, 'Contents/Info.plist');
  plutilSet(plistPath, 'CFBundleShortVersionString', options.version ?? '3.0.0');
  plutilSet(plistPath, 'CFBundleVersion', options.build ?? '300');
  const ownerDir = join(box, 'owner');
  mkdirSync(ownerDir, { recursive: true });
  writeFileSync(join(ownerDir, 'profile.json'), `${JSON.stringify({ profile: 'fixture-owner', version: 1 }, null, 2)}\n`);
  writeFileSync(join(ownerDir, 'notes.txt'), OWNER_DATA);
  if (options.sign !== false) {
    const sign = run('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', app]);
    assert.equal(sign.status, 0, `fixture codesign failed: ${sign.output}`);
    assert.equal(codesignVerify(app).status, 0, 'fixture signature must verify');
  }
  return {
    box,
    app,
    ownerDir,
    snapshot: snapshotTree(app),
    ownerSnapshot: snapshotTree(ownerDir),
  };
}

/** Candidate directory: full copy of the signed source minus _CodeSignature, some content changes, generated manifest. */
function makeCandidate(box, sourceApp, options = {}) {
  candidateSeq += 1;
  const candidateDir = join(box, options.name ?? `candidate-${candidateSeq}`);
  const payloadDir = join(candidateDir, 'app');
  mkdirSync(candidateDir, { recursive: true });
  cpSync(sourceApp, payloadDir, { recursive: true, verbatimSymlinks: true });
  rmSync(join(payloadDir, 'Contents/_CodeSignature'), { recursive: true, force: true });
  rmSync(join(payloadDir, 'Contents/Resources/source-only.txt'), { force: true });
  const fromVersion = options.fromVersion ?? { shortVersion: '3.0.0', build: '300' };
  const toVersion = options.toVersion ?? { shortVersion: '3.1.0', build: '301' };
  const candidateId = options.candidateId ?? `3.1.0-v64-cli-${candidateSeq}`;
  writeFileSync(join(payloadDir, 'Contents/Resources/feature.js'), `export const featureVersion = ${JSON.stringify(toVersion.shortVersion)};\n`);
  const launcherPath = join(payloadDir, 'Contents/MacOS/Shall');
  writeFileSync(launcherPath, `${readFileSync(launcherPath, 'utf8')}\n# candidate ${candidateId}\n`);
  chmodSync(launcherPath, 0o755);
  if (options.safeSymlink) symlinkSync('feature.js', join(payloadDir, 'Contents/Resources/feature-alias.js'));
  const entries = describeTree(payloadDir);
  const manifest = {
    schema: updater.CANDIDATE_SCHEMA,
    candidateId,
    bundleId: BUNDLE_ID,
    createdAt: '2026-12-22T06:00:00.000Z',
    fromVersion: { ...fromVersion },
    toVersion: { ...toVersion },
    payload: {
      root: 'app',
      rootMode: formatMode(lstatSync(payloadDir).mode),
      entryCount: entries.length,
      totalBytes: entries.filter((entry) => entry.type === 'file').reduce((sum, entry) => sum + entry.size, 0),
      entries,
    },
  };
  writeFileSync(join(candidateDir, 'bundle-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { candidateDir, payloadDir };
}

function planThroughCli(source, candidateDir) {
  const planned = cli('plan', '--app', source.app, '--candidate', candidateDir);
  assert.equal(planned.status, 0, planned.stderr || planned.stdout);
  assert.equal(planned.json.ok, true, JSON.stringify(planned.json));
  assert.equal(planned.json.code, 'plan_ready');
  return planned.json;
}

function planAndApplyThroughCli(source, candidateDir) {
  const planned = planThroughCli(source, candidateDir);
  const applied = cli(
    'apply', '--app', source.app, '--candidate', candidateDir,
    '--plan-digest', planned.planDigest, '--confirm-version', planned.toVersion.shortVersion,
  );
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);
  assert.equal(applied.json.ok, true, JSON.stringify(applied.json));
  return { planned, applied: applied.json };
}

// ---------------------------------------------------------------------------
// 1. Help, usage errors and exit codes
// ---------------------------------------------------------------------------

test('help and usage: explicit manual commands, ad-hoc warning, JSON refusals, exit code 2', { skip: SKIP }, () => {
  const help = cli('--help');
  assert.equal(help.status, 0);
  for (const pattern of [
    /AD-HOC SIGNING ONLY/i,
    /NOT A PRODUCTION SIGNING OR DISTRIBUTION PATH/i,
    /Developer ID/,
    /notarization/i,
    /Gatekeeper/i,
    /--confirm-version/,
    /--plan-digest/,
    /status/,
    /plan/,
    /apply/,
    /rollback/,
    /never runs automatically/i,
    /unsupported_app_bundle/,
    /NOT wired to scripts\/shall-updates\.mjs/,
  ]) assert.match(help.stdout, pattern);

  const noArgs = cli();
  assert.equal(noArgs.status, 2);
  assert.match(noArgs.stdout, /Usage:/);

  const unknown = cli('frobnicate');
  assert.equal(unknown.status, 2);
  assert.equal(unknown.json.ok, false);
  assert.equal(unknown.json.code, 'invalid_command');
  assert.equal(unknown.json.autoRun, false);
  assert.equal(unknown.json.adHocSigningOnly, true);
  assert.ok(Array.isArray(unknown.json.warnings));

  const noApp = cli('plan');
  assert.equal(noApp.status, 2);
  assert.equal(noApp.json.code, 'invalid_arguments');
  assert.match(noApp.json.message, /--app/);

  const badOption = cli('plan', '--app', 'a.app', '--candidate', 'c', '--bogus');
  assert.equal(badOption.status, 2);
  assert.equal(badOption.json.code, 'invalid_arguments');
  assert.match(badOption.json.message, /unknown option/);

  const misplaced = cli('status', '--app', 'a.app', '--confirm-version', '3.1.0');
  assert.equal(misplaced.status, 2);
  assert.equal(misplaced.json.code, 'invalid_arguments');
  assert.match(misplaced.json.message, /not valid for status/);

  // Consent flags are checked before the paths are read or any updater API runs.
  const noConsent = cli('apply', '--app', '/does/not/exist.app', '--candidate', '/does/not/exist-candidate');
  assert.equal(noConsent.status, 1);
  assert.equal(noConsent.json.ok, false);
  assert.equal(noConsent.json.code, 'consent_required');
  assert.equal(noConsent.json.mutated, false);
  assert.deepEqual(noConsent.json.missing, ['--plan-digest', '--confirm-version']);
  assert.equal(noConsent.json.autoRun, false);
  assert.ok(Array.isArray(noConsent.json.warnings));

  assert.equal(typeof runCli, 'function');
});

// ---------------------------------------------------------------------------
// 2. status is read-only and reports version / signature / backups
// ---------------------------------------------------------------------------

test('status is read-only: reports version, bundle id, ad-hoc signature, no backups; refuses missing/unsigned sources', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const beforeBox = readdirSync(source.box).sort();
  const status = cli('status', '--app', source.app, '--json');
  assert.equal(status.status, 0, status.stderr || status.stdout);
  assert.equal(status.json.ok, true);
  assert.equal(status.json.code, 'status_ready');
  assert.equal(status.json.schema, 'shall.app-bundle-update-cli-result/v1');
  assert.equal(status.json.command, 'status');
  assert.equal(status.json.bundleId, BUNDLE_ID);
  assert.deepEqual(status.json.version, { shortVersion: '3.0.0', build: '300' });
  assert.equal(status.json.signature.kind, 'adhoc');
  assert.equal(status.json.signature.adHoc, true);
  assert.equal(status.json.signature.verified, true);
  assert.equal(status.json.updateable, true);
  assert.deepEqual(status.json.backups, []);
  assert.equal(status.json.autoRun, false);
  assert.equal(status.json.adHocSigningOnly, true);
  assert.match(status.json.warnings.join(' '), /Ad-hoc signing only/);
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'status must not mutate the bundle');
  assert.deepEqual(readdirSync(source.box).sort(), beforeBox, 'status must not create files');

  const missing = cli('status', '--app', join(source.box, 'Missing.app'));
  assert.equal(missing.status, 1);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.code, 'source_missing');
  assert.equal(missing.json.adHocSigningOnly, true);

  const unsigned = makeSource(t, { sign: false });
  const unsignedStatus = cli('status', '--app', unsigned.app);
  assert.equal(unsignedStatus.status, 1);
  assert.equal(unsignedStatus.json.ok, false);
  assert.equal(unsignedStatus.json.code, 'source_unsigned');
  assert.deepEqual(snapshotTree(unsigned.app), unsigned.snapshot);
});

// ---------------------------------------------------------------------------
// 3. plan is read-only; apply needs exact digest + confirm-version
// ---------------------------------------------------------------------------

test('plan is read-only; apply refuses missing/wrong confirm-version or digest and tampered payload, then exact consent applies with backup', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, source.app);
  const planned = cli('plan', '--app', source.app, '--candidate', candidate.candidateDir);
  assert.equal(planned.status, 0, planned.stderr || planned.stdout);
  assert.equal(planned.json.ok, true);
  assert.equal(planned.json.code, 'plan_ready');
  assert.match(planned.json.planDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(planned.json.fromVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(planned.json.toVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(planned.json.autoRun, false);
  assert.equal(planned.json.adHocSigningOnly, true);
  assert.ok(Array.isArray(planned.json.warnings));
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'plan must be read-only');
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(leftovers(source.box), []);

  const digest = planned.json.planDigest;
  const version = planned.json.toVersion.shortVersion;

  const digestOnly = cli('apply', '--app', source.app, '--candidate', candidate.candidateDir, '--plan-digest', digest);
  assert.equal(digestOnly.status, 1);
  assert.equal(digestOnly.json.ok, false);
  assert.equal(digestOnly.json.code, 'consent_required');
  assert.deepEqual(digestOnly.json.missing, ['--confirm-version']);
  assert.equal(digestOnly.json.mutated, false);

  const versionOnly = cli('apply', '--app', source.app, '--candidate', candidate.candidateDir, '--confirm-version', version);
  assert.equal(versionOnly.status, 1);
  assert.equal(versionOnly.json.code, 'consent_required');
  assert.deepEqual(versionOnly.json.missing, ['--plan-digest']);
  assert.equal(versionOnly.json.mutated, false);

  const confirmOnly = cli('apply', '--app', source.app, '--candidate', candidate.candidateDir, '--confirm', '--plan-digest', digest);
  assert.equal(confirmOnly.status, 1);
  assert.equal(confirmOnly.json.code, 'consent_required');
  assert.equal(confirmOnly.json.mutated, false);

  const malformedDigest = cli(
    'apply', '--app', source.app, '--candidate', candidate.candidateDir,
    '--plan-digest', 'not-a-64-hex-digest', '--confirm-version', version,
  );
  assert.equal(malformedDigest.status, 1);
  assert.equal(malformedDigest.json.code, 'consent_required');
  assert.match(malformedDigest.json.message, /64-character lowercase hex/);
  assert.equal(malformedDigest.json.mutated, false);

  const wrongVersion = cli(
    'apply', '--app', source.app, '--candidate', candidate.candidateDir,
    '--plan-digest', digest, '--confirm-version', '9.9.9',
  );
  assert.equal(wrongVersion.status, 1);
  assert.equal(wrongVersion.json.ok, false);
  assert.equal(wrongVersion.json.code, 'confirm_version_mismatch');
  assert.equal(wrongVersion.json.expectedVersion, version);
  assert.equal(wrongVersion.json.providedVersion, '9.9.9');
  assert.equal(wrongVersion.json.mutated, false);
  assert.equal(wrongVersion.json.consent, null);

  const wrongDigest = cli(
    'apply', '--app', source.app, '--candidate', candidate.candidateDir,
    '--plan-digest', '0'.repeat(64), '--confirm-version', version,
  );
  assert.equal(wrongDigest.status, 1);
  assert.equal(wrongDigest.json.ok, false);
  assert.equal(wrongDigest.json.code, 'plan_digest_mismatch');
  assert.equal(wrongDigest.json.mutated, false);

  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'all refusals must leave the app byte-identical');
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(leftovers(source.box), []);

  // Tamper the payload after plan: apply re-validates and refuses with the integrity code.
  const featurePath = join(candidate.payloadDir, 'Contents/Resources/feature.js');
  writeFileSync(featurePath, readFileSync(featurePath, 'utf8').replace('3.1.0', '9.9.9')); // same length: payload_hash_mismatch
  const tampered = cli(
    'apply', '--app', source.app, '--candidate', candidate.candidateDir,
    '--plan-digest', digest, '--confirm-version', version,
  );
  assert.equal(tampered.status, 1);
  assert.equal(tampered.json.ok, false);
  assert.equal(tampered.json.code, 'payload_hash_mismatch');
  assert.equal(tampered.json.mutated, false);
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'tampered candidate must not mutate the app');
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(leftovers(source.box), []);

  // A fresh, valid candidate + fresh plan + exact consent applies for real.
  const fresh = makeCandidate(source.box, source.app);
  const plannedFresh = planThroughCli(source, fresh.candidateDir);
  const applied = cli(
    'apply', '--app', source.app, '--candidate', fresh.candidateDir,
    '--plan-digest', plannedFresh.planDigest, '--confirm-version', plannedFresh.toVersion.shortVersion,
  );
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);
  assert.equal(applied.json.ok, true, JSON.stringify(applied.json));
  assert.equal(applied.json.code, 'updated');
  assert.equal(applied.json.updated, true);
  assert.deepEqual(applied.json.fromVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(applied.json.toVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(applied.json.backupRetained, true);
  assert.equal(typeof applied.json.backupDir, 'string');
  assert.ok(existsSync(applied.json.backupDir), 'apply must report the retained backup path');
  assert.ok(applied.json.backupDir.includes('Shall Control Center.app.backup-'));
  assert.equal(applied.json.signature.mode, 'ad-hoc');
  assert.equal(applied.json.signature.identity, '-');
  assert.equal(applied.json.signature.verified, true);
  assert.equal(applied.json.signature.signatureKind, 'adhoc');
  assert.equal(applied.json.infoPlist.updatedFromManifest, true);
  assert.equal(applied.json.autoRun, false);
  assert.equal(applied.json.adHocSigningOnly, true);
  assert.match(applied.json.warnings.join(' '), /no Developer ID/i);

  const plistPath = join(source.app, 'Contents/Info.plist');
  assert.equal(plutilGet(plistPath, 'CFBundleShortVersionString'), '3.1.0');
  assert.equal(plutilGet(plistPath, 'CFBundleVersion'), '301');
  assert.equal(codesignVerify(source.app).status, 0, 'updated bundle must pass codesign --verify');
  assert.notDeepEqual(snapshotTree(source.app), source.snapshot, 'apply must replace the bundle content');
  assert.deepEqual(snapshotTree(applied.json.backupDir), source.snapshot, 'retained backup must equal the old signed bundle bytes+modes');
  assert.equal(codesignVerify(applied.json.backupDir).status, 0);
  assert.equal(plutilGet(join(applied.json.backupDir, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
  assert.deepEqual(backupNames(source.box), [basename(applied.json.backupDir)]);
  assert.deepEqual(leftovers(source.box), []);
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'owner data outside the app must stay untouched');

  const status = cli('status', '--app', source.app);
  assert.equal(status.status, 0, status.stderr || status.stdout);
  assert.deepEqual(status.json.version, { shortVersion: '3.1.0', build: '301' });
  assert.equal(status.json.signature.adHoc, true);
  assert.equal(status.json.signature.verified, true);
  assert.equal(status.json.backups.length, 1);
  assert.equal(status.json.backups[0].path, applied.json.backupDir);
  assert.equal(status.json.backups[0].readable, true);
  assert.deepEqual(status.json.backups[0].version, { shortVersion: '3.0.0', build: '300' });
  assert.equal(status.json.backups[0].signature.verified, true);
  assert.equal(status.json.backups[0].signature.adHoc, true);
});

// ---------------------------------------------------------------------------
// 4. rollback requires --confirm-version of the restored backup version
// ---------------------------------------------------------------------------

test('rollback requires --confirm-version equal to the backup short version and restores the previous bytes + signature', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, source.app);
  const { applied } = planAndApplyThroughCli(source, candidate.candidateDir);
  const backupDir = applied.backupDir;
  assert.equal(typeof backupDir, 'string');
  assert.ok(existsSync(backupDir));
  const afterApply = snapshotTree(source.app);

  const noConfirm = cli('rollback', '--app', source.app, '--backup', backupDir);
  assert.equal(noConfirm.status, 1);
  assert.equal(noConfirm.json.code, 'consent_required');
  assert.equal(noConfirm.json.mutated, false);
  assert.deepEqual(noConfirm.json.missing, ['--confirm-version']);

  const confirmOnly = cli('rollback', '--app', source.app, '--backup', backupDir, '--confirm');
  assert.equal(confirmOnly.status, 1);
  assert.equal(confirmOnly.json.code, 'consent_required');
  assert.equal(confirmOnly.json.mutated, false);

  const wrongVersion = cli('rollback', '--app', source.app, '--backup', backupDir, '--confirm-version', '3.1.0');
  assert.equal(wrongVersion.status, 1);
  assert.equal(wrongVersion.json.ok, false);
  assert.equal(wrongVersion.json.code, 'confirm_version_mismatch');
  assert.equal(wrongVersion.json.expectedVersion, '3.0.0');
  assert.equal(wrongVersion.json.providedVersion, '3.1.0');
  assert.deepEqual(wrongVersion.json.restoredVersion, { shortVersion: '3.0.0', build: '300' });
  assert.equal(wrongVersion.json.mutated, false);
  assert.deepEqual(snapshotTree(source.app), afterApply, 'refused rollback must not change the app');
  assert.ok(existsSync(backupDir), 'refused rollback must keep the backup');
  assert.deepEqual(backupNames(source.box), [basename(backupDir)]);

  const missing = cli(
    'rollback', '--app', source.app,
    '--backup', join(source.box, 'Shall Control Center.app.backup-missing'),
    '--confirm-version', '3.0.0',
  );
  assert.equal(missing.status, 1);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.code, 'backup_path_invalid');
  assert.equal(missing.json.mutated, false);
  assert.deepEqual(snapshotTree(source.app), afterApply);

  const restored = cli('rollback', '--app', source.app, '--backup', backupDir, '--confirm-version', '3.0.0');
  assert.equal(restored.status, 0, restored.stderr || restored.stdout);
  assert.equal(restored.json.ok, true, JSON.stringify(restored.json));
  assert.equal(restored.json.code, 'rolled_back');
  assert.deepEqual(restored.json.restoredVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(restored.json.replacedVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(restored.json.restoredFrom, backupDir);
  assert.equal(restored.json.signature.mode, 'ad-hoc');
  assert.equal(restored.json.signature.verified, true);
  assert.equal(restored.json.autoRun, false);
  assert.ok(Array.isArray(restored.json.warnings));
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'rollback must restore the previous bytes+modes exactly');
  assert.equal(codesignVerify(source.app).status, 0);
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
  assert.deepEqual(backupNames(source.box), [], 'rollback consumes the backup');
  assert.deepEqual(leftovers(source.box), []);
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);

  const replay = cli('rollback', '--app', source.app, '--backup', backupDir, '--confirm-version', '3.0.0');
  assert.equal(replay.status, 1);
  assert.equal(replay.json.code, 'backup_path_invalid');
  assert.equal(replay.json.mutated, false);

  const status = cli('status', '--app', source.app);
  assert.equal(status.status, 0);
  assert.deepEqual(status.json.version, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(status.json.backups, []);
});

// ---------------------------------------------------------------------------
// 5. --discard-backup removes the backup only after a verified apply
// ---------------------------------------------------------------------------

test('apply --discard-backup removes the backup after a verified update; status reports no backup and rollback is refused', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, source.app);
  const planned = planThroughCli(source, candidate.candidateDir);
  const applied = cli(
    'apply', '--app', source.app, '--candidate', candidate.candidateDir,
    '--plan-digest', planned.planDigest, '--confirm-version', planned.toVersion.shortVersion,
    '--discard-backup',
  );
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);
  assert.equal(applied.json.ok, true, JSON.stringify(applied.json));
  assert.equal(applied.json.code, 'updated');
  assert.equal(applied.json.backupRetained, false);
  assert.equal(applied.json.backupDir, null);
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(leftovers(source.box), []);
  assert.equal(codesignVerify(source.app).status, 0);
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.1.0');
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleVersion'), '301');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);

  const status = cli('status', '--app', source.app);
  assert.equal(status.status, 0);
  assert.deepEqual(status.json.backups, []);

  const before = snapshotTree(source.app);
  const rollback = cli(
    'rollback', '--app', source.app,
    '--backup', join(source.box, 'Shall Control Center.app.backup-gone'),
    '--confirm-version', '3.0.0',
  );
  assert.equal(rollback.status, 1);
  assert.equal(rollback.json.code, 'backup_path_invalid');
  assert.deepEqual(snapshotTree(source.app), before);
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.1.0');
});

// ---------------------------------------------------------------------------
// 6. A different, still-valid candidate after plan is refused by the digest
// ---------------------------------------------------------------------------

test('a changed-but-valid candidate after plan is refused with plan_digest_mismatch and zero mutation', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const first = makeCandidate(source.box, source.app);
  const planned = planThroughCli(source, first.candidateDir);
  const second = makeCandidate(source.box, source.app);

  const applied = cli(
    'apply', '--app', source.app, '--candidate', second.candidateDir,
    '--plan-digest', planned.planDigest, '--confirm-version', planned.toVersion.shortVersion,
  );
  assert.equal(applied.status, 1);
  assert.equal(applied.json.ok, false);
  assert.equal(applied.json.code, 'plan_digest_mismatch');
  assert.equal(applied.json.mutated, false);
  assert.equal(applied.json.providedPlanDigest, planned.planDigest);
  assert.match(applied.json.expectedPlanDigest, /^[0-9a-f]{64}$/);
  assert.notEqual(applied.json.expectedPlanDigest, planned.planDigest);
  assert.deepEqual(snapshotTree(source.app), source.snapshot);
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(leftovers(source.box), []);
});

// ---------------------------------------------------------------------------
// 7. Static boundary
// ---------------------------------------------------------------------------

test('static boundary: only prototype + node builtins, no engine import, no production signing claim, no auto-run code', { skip: SKIP }, () => {
  const source = readFileSync(CLI_FILE, 'utf8');
  const prototype = readFileSync(PROTOTYPE_FILE, 'utf8');
  const engine = readFileSync(ENGINE_FILE, 'utf8');

  const importSpecifiers = [...source.matchAll(/^import[\s\S]*?from\s+'([^']+)';/gm)].map((match) => match[1]);
  assert.ok(importSpecifiers.includes('./app-bundle-updater.mjs'), 'the CLI must wrap the prototype module');
  assert.ok(
    importSpecifiers.every((specifier) => specifier.startsWith('node:') || specifier === './app-bundle-updater.mjs'),
    `unexpected import: ${importSpecifiers.filter((s) => !s.startsWith('node:') && s !== './app-bundle-updater.mjs').join(' | ')}`,
  );
  assert.equal(source.includes('import('), false, 'no dynamic import');
  assert.match(source, /if \(invokedDirectly\(\)\)/);
  assert.equal(/setInterval|setTimeout|node:http|node:https|node:net|node:dgram|fetch\(/.test(source), false, 'no timers, network or polling');

  const codeOnly = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.equal(/--options\s+runtime|notarytool|stapler|spctl|Developer ID Application:/.test(codeOnly), false, 'no hardened runtime, notarization, Gatekeeper tool or Developer ID identity');
  assert.equal(/'--sign'|"--sign"/.test(codeOnly), false, 'the CLI never signs itself; it only calls the ad-hoc-only prototype');
  assert.match(prototype, /'--force',\s*'--timestamp=none',\s*'--sign', AD_HOC_IDENTITY/);
  assert.match(prototype, /'--verify',\s*'--deep',\s*'--strict'/);
  assert.equal(updater.AD_HOC_IDENTITY, '-');
  assert.match(source, /AD_HOC_LIMITATIONS/);
  assert.match(source, /adHocSigningOnly: true|out\.adHocSigningOnly = true/);

  // Shipped engine guard stays in place and never references the prototype or this CLI.
  assert.ok(engine.includes('unsupported_app_bundle'));
  assert.ok(engine.includes('signed_app_bundle_updater'));
  for (const marker of ['app-bundle-updater', 'shall-app-bundle-update', 'planBundleUpdate', 'applyBundleUpdate', 'rollbackBundleUpdate']) {
    assert.equal(engine.includes(marker), false, `the shipped engine must not reference ${marker}`);
  }
});
