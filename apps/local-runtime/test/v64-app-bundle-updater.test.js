// V6.4 §8 D08 — macOS app-bundle updater prototype (scripts/app-bundle-updater.mjs).
//
// Standalone prototype, NOT wired to scripts/shall-updates.mjs. macOS only:
// uses the real /usr/bin/codesign and /usr/bin/plutil on temp copies of the
// repo template `.app` (never the installed app). Default run on macOS; a clean
// skip on non-macOS.
//
// What this suite pins (real temp bundle copies, real ad-hoc signing):
//   1. plan is read-only, deterministic, returns a planDigest, and apply
//      refuses without BOTH confirm:true and that exact digest;
//   2. apply validates the source (valid signature + version/bundleId match) and
//      the candidate manifest/payload (exact inventory, hashes, sizes, modes,
//      in-bundle symlinks, Info.plist/launcher/resources, bundle id, version),
//      stages the FULL candidate, writes CFBundleShortVersionString /
//      CFBundleVersion from the candidate manifest with plutil, keeps a full
//      byte-identical backup of the old bundle, swaps by rename, re-signs
//      (codesign --force --timestamp=none --sign -, AD-HOC ONLY), verifies with
//      codesign --verify --deep --strict, and leaves owner data outside the app
//      untouched;
//   3. explicit rollback restores the previous bundle byte+signature exactly;
//   4. an injected post-swap failure, a codesign failure and a post-sign
//      manifest mismatch each roll back automatically to the old signed bundle;
//   5. tampered / incomplete / escaping candidates, unsigned or tampered
//      sources, wrong versions, plan->apply drift and consent bypass attempts
//      are refused with NO mutation;
//   6. the shipped engine still carries its unsupported_app_bundle guard and
//      never imports this prototype; only the ad-hoc '-' identity is used and
//      no Developer ID / notarization / Gatekeeper claim is made.
//
// Evidence (default reports/evidence/v64-app-bundle-updater-2026-12-22.json;
// override with SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE) is written by the
// passing run. Every fixture is a fresh mkdtemp removed in t.after.

import { test, after } from 'node:test';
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
import * as updater from '../../../scripts/app-bundle-updater.mjs';

const IS_DARWIN = process.platform === 'darwin';
const HAS_TOOLS = existsSync('/usr/bin/codesign') && existsSync('/usr/bin/plutil');
const SKIP = IS_DARWIN && HAS_TOOLS ? false : 'macOS /usr/bin/codesign and /usr/bin/plutil are required for the app-bundle updater prototype';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEMPLATE_APP = join(REPO_ROOT, 'packaging/macos/Shall Control Center.app');
const SCRIPT_FILE = join(REPO_ROOT, 'scripts/app-bundle-updater.mjs');
const ENGINE_FILE = join(REPO_ROOT, 'scripts/shall-updates.mjs');
const EVIDENCE_PATH = resolve(
  process.env.SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE
    || join(REPO_ROOT, 'reports/evidence/v64-app-bundle-updater-2026-12-22.json'),
);
const COMMAND = 'node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js';
const BRANCH = 'swarm/v64-bundle-updater';
const BASE_COMMIT = '2297e1303af735a44022c885a1525327c6875055';
const EXPECTED_CASES = 10;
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

function plutilGet(plistPath, key) {
  const result = run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath]);
  assert.equal(result.status, 0, `plutil -extract ${key} failed: ${result.output}`);
  return result.stdout.trim();
}

function plutilSet(plistPath, key, value) {
  const result = run('/usr/bin/plutil', ['-replace', key, '-string', value, plistPath]);
  assert.equal(result.status, 0, `plutil -replace ${key}=${value} failed: ${result.output}`);
}

function plutilLint(plistPath) {
  return run('/usr/bin/plutil', ['-lint', plistPath]);
}

function codesignVerify(appDir) {
  const result = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir]);
  return { status: result.status, ok: result.status === 0, output: result.output.slice(-1200) };
}

function codesignDetails(appDir) {
  const result = run('/usr/bin/codesign', ['-dv', '--verbose=4', appDir]);
  return {
    status: result.status,
    output: result.output.slice(-2000),
    signatureKind: /^Signature=(.+)$/m.exec(result.output)?.[1]?.trim() ?? null,
  };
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

function snapshotDigest(snapshot) {
  return sha256(JSON.stringify(snapshot));
}

function leftovers(box) {
  return readdirSync(box).filter((name) => name.includes('.staging-') || name.includes('.failed-') || name.includes('.replaced-'));
}

function backupNames(box) {
  return readdirSync(box).filter((name) => name.includes('.backup-'));
}

let candidateSeq = 0;

/**
 * Fresh signed source bundle: copy of packaging/macos/Shall Control Center.app
 * with a source-only resource, Info.plist set to version/build, ad-hoc signed.
 * A sibling `owner/` dir holds owner data outside the app that must never change.
 */
function makeSource(t, options = {}) {
  const box = mkdtempSync(join(tmpdir(), 'shall-v64-app-bundle-updater-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const app = join(box, options.appName ?? 'Shall Control Center.app');
  cpSync(TEMPLATE_APP, app, { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(app, 'Contents/Resources/source-only.txt'), 'resource shipped only in 3.0.0\n');
  const plistPath = join(app, 'Contents/Info.plist');
  plutilSet(plistPath, 'CFBundleShortVersionString', options.version ?? '3.0.0');
  plutilSet(plistPath, 'CFBundleVersion', options.build ?? '300');
  const ownerDir = join(box, 'owner');
  mkdirSync(ownerDir, { recursive: true });
  writeFileSync(join(ownerDir, 'profile.json'), `${JSON.stringify({ profile: 'fixture-owner', version: 1 }, null, 2)}\n`);
  writeFileSync(join(ownerDir, 'notes.txt'), OWNER_DATA);
  let signed = false;
  if (options.sign !== false) {
    const sign = run('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', app]);
    assert.equal(sign.status, 0, `fixture codesign failed: ${sign.output}`);
    const verify = codesignVerify(app);
    assert.equal(verify.status, 0, `fixture codesign --verify failed: ${verify.output}`);
    signed = true;
  }
  return {
    box,
    app,
    ownerDir,
    signed,
    snapshot: snapshotTree(app),
    ownerSnapshot: snapshotTree(ownerDir),
    snapshotDigest: snapshotDigest(snapshotTree(app)),
    ownerDigest: snapshotDigest(snapshotTree(ownerDir)),
  };
}

/**
 * Candidate: candidateDir/app is a full copy of sourceApp minus _CodeSignature,
 * with the default candidate content changes (new resource, modified launcher,
 * removed source-only resource) and a generated bundle-manifest.json.
 *
 * options.plistVersion: 'from' (default; leaves the copied source Info.plist,
 * which must equal manifest.fromVersion) or 'to' (sets toVersion via plutil).
 */
function makeCandidate(box, options) {
  assert.ok(options && options.sourceApp, 'makeCandidate needs sourceApp');
  candidateSeq += 1;
  const candidateDir = join(box, options.name ?? `candidate-${candidateSeq}`);
  const payloadDir = join(candidateDir, 'app');
  mkdirSync(candidateDir, { recursive: true });
  cpSync(options.sourceApp, payloadDir, { recursive: true, verbatimSymlinks: true });
  rmSync(join(payloadDir, 'Contents/_CodeSignature'), { recursive: true, force: true });
  rmSync(join(payloadDir, 'Contents/Resources/source-only.txt'), { force: true });
  const fromVersion = options.fromVersion ?? { shortVersion: '3.0.0', build: '300' };
  const toVersion = options.toVersion ?? { shortVersion: '3.1.0', build: '301' };
  const candidateId = options.candidateId ?? `3.1.0-v64-${candidateSeq}`;
  writeFileSync(join(payloadDir, 'Contents/Resources/feature.js'), `export const featureVersion = ${JSON.stringify(toVersion.shortVersion)};\n`);
  const launcherPath = join(payloadDir, 'Contents/MacOS/Shall');
  writeFileSync(launcherPath, `${readFileSync(launcherPath, 'utf8')}\n# candidate ${candidateId}\n`);
  chmodSync(launcherPath, 0o755);
  const plistPath = join(payloadDir, 'Contents/Info.plist');
  if (options.plistVersion === 'to') {
    plutilSet(plistPath, 'CFBundleShortVersionString', toVersion.shortVersion);
    plutilSet(plistPath, 'CFBundleVersion', toVersion.build);
  }
  if (options.safeSymlink) symlinkSync('feature.js', join(payloadDir, 'Contents/Resources/feature-alias.js'));
  if (options.beforeManifest) options.beforeManifest({ payloadDir, candidateDir, plistPath });
  const entries = describeTree(payloadDir);
  const manifest = {
    schema: updater.CANDIDATE_SCHEMA,
    candidateId,
    bundleId: options.bundleId ?? BUNDLE_ID,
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
  if (options.manifestPatch) options.manifestPatch(manifest);
  const manifestPath = join(candidateDir, 'bundle-manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  if (options.afterManifest) options.afterManifest({ candidateDir, payloadDir, manifestPath, manifest });
  return { candidateDir, payloadDir, manifestPath, manifest };
}

function readManifest(candidateDir) {
  return JSON.parse(readFileSync(join(candidateDir, 'bundle-manifest.json'), 'utf8'));
}

function writeManifest(candidateDir, manifest) {
  writeFileSync(join(candidateDir, 'bundle-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Rebuild manifest.payload entries from the candidate's actual tree (used only to reach a semantic check). */
function rebuildManifestFromPayload(candidateDir) {
  const manifest = readManifest(candidateDir);
  const payloadDir = join(candidateDir, 'app');
  const entries = describeTree(payloadDir);
  manifest.payload.entries = entries;
  manifest.payload.entryCount = entries.length;
  manifest.payload.totalBytes = entries.filter((entry) => entry.type === 'file').reduce((sum, entry) => sum + entry.size, 0);
  manifest.payload.rootMode = formatMode(lstatSync(payloadDir).mode);
  writeManifest(candidateDir, manifest);
  return manifest;
}

function entryFor(entries, rel) {
  return entries.find((entry) => entry.path === rel);
}

const evidence = {
  schema: 'shall-v64-app-bundle-updater',
  schemaVersion: 1,
  kind: 'v64-app-bundle-updater',
  branch: BRANCH,
  baseCommit: BASE_COMMIT,
  command: COMMAND,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  ok: false,
  expectedCases: EXPECTED_CASES,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  template: {
    path: 'packaging/macos/Shall Control Center.app',
    entryCount: describeTree(TEMPLATE_APP).length,
    infoPlistSha256: shaFile(join(TEMPLATE_APP, 'Contents/Info.plist')),
    committedUnsigned: null,
  },
  verdict: 'PROTOTYPE — real macOS temp .app copies are planned, staged, backed up, swapped, Info.plist version-stamped from the candidate manifest, re-signed AD-HOC only and verified; post-swap failures roll back to the previous signed bytes. NOT wired to the shipped updater and NOT a production signing/notarization/Gatekeeper path.',
  signedWith: 'codesign --force --timestamp=none --sign - (ad-hoc identity only)',
  verifiedWith: 'codesign --verify --deep --strict --verbose=2',
  capabilities: [
    'validate source .app: real directory named *.app, valid Info.plist, no escaping symlinks, valid existing codesign --verify --deep --strict signature, version/build/bundleId',
    'validate candidate bundle-manifest.json + candidateDir/app: strict schema, exact entry inventory, sha256/size/mode, relative in-bundle symlinks (no absolute/escaping links or loops), required Info.plist/launcher/Resources, bundle id + version/build, unsigned payload (no _CodeSignature)',
    'read-only deterministic plan with a planDigest; apply requires confirm:true + exact planDigest and re-validates the plan before any mutation',
    'stage the complete candidate next to the app on the same volume; verify staged tree against manifest',
    'write CFBundleShortVersionString/CFBundleVersion from manifest.toVersion into the staged Info.plist with /usr/bin/plutil, verify no other key changed and lint',
    'keep the complete old bundle as a byte-identical sibling backup; swap app and staging with atomic renames',
    're-sign ad-hoc with /usr/bin/codesign --force --timestamp=none --sign - after replacing content; verify with codesign --verify --deep --strict; check tree + Info.plist again',
    'automatic rollback on post-swap failure (hook throw, codesign failure, post-sign mismatch) and explicit rollback to the retained backup; rollback restores the previous bytes+signature and is codesign-verified',
    'owner data outside the app is never touched',
  ],
  limits: [
    'Ad-hoc signing only: no Developer ID Application identity, no hardened runtime, no secure timestamp, no notarization and no Gatekeeper distribution claim.',
    'Standalone prototype: scripts/shall-updates.mjs and its routes are not modified and never import it; the existing unsupported_app_bundle refusal for bundle-shaped trees stays in force.',
    'Candidate manifest is an integrity manifest (sha256), not a publisher signature/trust anchor: anyone with write access to the candidate can rewrite manifest + payload.',
    'Outer bundle signing only; candidate payload must be unsigned and nested Mach-O code is not re-signed. Exercised on the repo template minimal .app (shell launcher + icon), not the full packaged runtime.',
    'No crash journal: rollback covers in-process failures (staging, swap, hook, codesign, verification); a power loss between the two renames is not recovered automatically.',
    'Tests and prototype never touch installed apps, the owner profile, network or ports; every fixture is a fresh mkdtemp copy of the repo template removed in t.after.',
  ],
  cases: [],
};

function recordCase(name, details) {
  evidence.cases.push({ name, ok: true, ...details });
}

function warningsCoverAllLimits(warnings) {
  const joined = warnings.join(' ');
  return {
    adHocOnly: /ad-hoc/i.test(joined),
    developerIdLimit: /Developer ID/.test(joined) && /no Developer ID/i.test(joined),
    notarizationLimit: /notarization/i.test(joined),
    gatekeeperLimit: /Gatekeeper/i.test(joined),
    notWiredToEngine: /not wired/i.test(joined) && /shall-updates\.mjs/.test(joined),
  };
}

after(() => {
  if (!(IS_DARWIN && HAS_TOOLS)) return; // clean skip on other platforms: do not overwrite committed evidence
  evidence.finishedAt = new Date().toISOString();
  evidence.template.committedUnsigned = run('/usr/bin/codesign', ['-dv', TEMPLATE_APP]).status !== 0;
  const scriptSource = readFileSync(SCRIPT_FILE, 'utf8');
  const engineSource = readFileSync(ENGINE_FILE, 'utf8');
  evidence.artifacts = {
    script: { path: 'scripts/app-bundle-updater.mjs', sha256: sha256(scriptSource), bytes: Buffer.byteLength(scriptSource) },
    test: { path: 'apps/local-runtime/test/v64-app-bundle-updater.test.js', sha256: shaFile(fileURLToPath(import.meta.url)) },
    engineSha256: sha256(engineSource),
    engineContainsUnsupportedAppBundle: engineSource.includes('unsupported_app_bundle'),
    engineReferencesUpdaterModule: engineSource.includes('app-bundle-updater'),
    scriptImportsOnlyNodeBuiltins: [...scriptSource.matchAll(/^import[\s\S]*?from\s+'([^']+)';/gm)].every((match) => match[1].startsWith('node:')),
  };
  evidence.casesCompleted = evidence.cases.length;
  evidence.ok = evidence.cases.length === EXPECTED_CASES && evidence.cases.every((entry) => entry.ok === true);
  mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
  writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
});

// ---------------------------------------------------------------------------
// 1. Plan is read-only and consent is required
// ---------------------------------------------------------------------------

test('plan is read-only, deterministic and consent requires confirm + the exact planDigest', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, { sourceApp: source.app });
  const siblingsBefore = readdirSync(source.box).sort();

  const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.code, 'plan_ready');
  assert.match(plan.planDigest, /^[0-9a-f]{64}$/);
  assert.equal(plan.plan.schema, updater.PLAN_SCHEMA);
  assert.equal(plan.candidateId, candidate.manifest.candidateId);
  assert.equal(plan.bundleId, BUNDLE_ID);
  assert.deepEqual(plan.fromVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(plan.toVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(plan.plan.requiresAdHocSigning, true);
  assert.equal(plan.plan.sourceSignature, 'adhoc');
  assert.equal(plan.plan.payloadEntryCount, candidate.manifest.payload.entryCount);
  assert.equal(plan.plan.manifestSha256, shaFile(candidate.manifestPath));
  assert.equal(plan.warnings.length, updater.AD_HOC_LIMITATIONS.length);
  const warningCoverage = warningsCoverAllLimits(plan.warnings);
  assert.deepEqual(warningCoverage, { adHocOnly: true, developerIdLimit: true, notarizationLimit: true, gatekeeperLimit: true, notWiredToEngine: true });

  const planAgain = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(planAgain.ok, true);
  assert.equal(planAgain.planDigest, plan.planDigest, 'planDigest must be deterministic for the same source + candidate');

  // plan is read-only: no app/data/sibling mutation, no staging/backup dirs
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'plan must not change the source app');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'plan must not change owner data');
  assert.deepEqual(readdirSync(source.box).sort(), siblingsBefore, 'plan must not create any file/dir');

  // consent refusals: nothing may be mutated
  const refusals = {
    noOptions: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }),
    confirmOnly: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, confirm: true }),
    digestOnly: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: plan.planDigest }),
    confirmFalse: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: plan.planDigest, confirm: false }),
    wrongDigest: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: '0'.repeat(64), confirm: true }),
    malformedDigest: updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: 'not-a-digest', confirm: true }),
  };
  for (const [label, result] of Object.entries(refusals)) {
    assert.equal(result.ok, false, `${label}: expected refusal, got ${JSON.stringify(result)}`);
    assert.equal(result.code, label === 'wrongDigest' ? 'plan_digest_mismatch' : 'consent_required', `${label}: ${result.code}`);
    assert.equal(result.mutated, false, `${label}: must not report mutation`);
  }
  assert.equal(refusals.malformedDigest.code, 'consent_required', 'a malformed digest is a consent shape error, not a plan mismatch');
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'refused consent must not change the source app');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'refused consent must not change owner data');
  assert.deepEqual(readdirSync(source.box).sort(), siblingsBefore, 'refused consent must not create staging/backup dirs');

  recordCase('plan-readonly-consent', {
    planOk: true,
    planSchema: plan.plan.schema,
    planDigestPrefix: plan.planDigest.slice(0, 16),
    deterministic: planAgain.planDigest === plan.planDigest,
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    payloadEntryCount: plan.plan.payloadEntryCount,
    payloadTotalBytes: plan.plan.payloadTotalBytes,
    warningCoverage,
    refusalCodes: Object.fromEntries(Object.entries(refusals).map(([key, value]) => [key, value.code])),
    appUnchanged: true,
    ownerDataUnchanged: true,
    siblingsUnchanged: true,
  });
});

// ---------------------------------------------------------------------------
// 2. Full apply: stage, version stamp, backup, swap, ad-hoc sign, verify
// ---------------------------------------------------------------------------

test('apply replaces the full bundle, stamps Info.plist from the manifest, ad-hoc signs + verifies, keeps a byte-identical backup, owner data untouched', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, { sourceApp: source.app, safeSymlink: true });
  // Candidate Info.plist stays at 3.0.0 (fromVersion); the updater must stamp 3.1.0 / 301 from the manifest.
  assert.equal(plutilGet(join(candidate.payloadDir, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
  const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(plan.ok, true, JSON.stringify(plan));

  const applied = updater.applyBundleUpdate({
    appDir: source.app,
    candidateDir: candidate.candidateDir,
    planDigest: plan.planDigest,
    confirm: true,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.code, 'updated');
  assert.equal(applied.updated, true);
  assert.deepEqual(applied.fromVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(applied.toVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(applied.signature.mode, 'ad-hoc');
  assert.equal(applied.signature.identity, '-');
  assert.equal(applied.signature.verified, true);
  assert.equal(applied.signature.signatureKind, 'adhoc');
  assert.equal(applied.signature.verification, 'codesign --verify --deep --strict');
  assert.ok(applied.warnings.length >= 5);
  assert.equal(applied.backupRetained, true);
  assert.ok(applied.backupDir && existsSync(applied.backupDir));

  // --- Info.plist version stamped from the manifest with plutil
  const finalPlist = join(source.app, 'Contents/Info.plist');
  assert.equal(applied.infoPlist.updatedFromManifest, true);
  assert.equal(applied.infoPlist.shortVersion, '3.1.0');
  assert.equal(applied.infoPlist.build, '301');
  assert.notEqual(applied.infoPlist.sha256Before, applied.infoPlist.sha256After, 'the staged plist must have been rewritten by plutil');
  assert.equal(plutilGet(finalPlist, 'CFBundleShortVersionString'), '3.1.0');
  assert.equal(plutilGet(finalPlist, 'CFBundleVersion'), '301');
  assert.equal(plutilGet(finalPlist, 'CFBundleIdentifier'), BUNDLE_ID);
  assert.equal(plutilLint(finalPlist).status, 0);
  assert.equal(shaFile(finalPlist), applied.infoPlist.sha256After);

  // --- new payload content is present, old-only content is gone (full replacement)
  const newFeature = readFileSync(join(source.app, 'Contents/Resources/feature.js'), 'utf8');
  assert.match(newFeature, /featureVersion = "3\.1\.0"/);
  assert.equal(existsSync(join(source.app, 'Contents/Resources/source-only.txt')), false, 'old-only resource must be removed by a full candidate swap');
  assert.match(readFileSync(join(source.app, 'Contents/MacOS/Shall'), 'utf8'), /# candidate /);
  assert.equal(readlinkSync(join(source.app, 'Contents/Resources/feature-alias.js')), 'feature.js', 'in-bundle relative symlink must be preserved');
  assert.equal(lstatSync(join(source.app, 'Contents/MacOS/Shall')).mode & 0o111, 0o111, 'launcher must remain executable');

  // --- real ad-hoc signature created and verified, seal present
  const verifyAfter = codesignVerify(source.app);
  assert.equal(verifyAfter.status, 0, verifyAfter.output);
  const detailsAfter = codesignDetails(source.app);
  assert.equal(detailsAfter.status, 0, detailsAfter.output);
  assert.equal(detailsAfter.signatureKind, 'adhoc');
  assert.ok(existsSync(join(source.app, 'Contents/_CodeSignature/CodeResources')), 'codesign must create CodeResources');
  const newSnapshot = snapshotTree(source.app);
  const newDigest = snapshotDigest(newSnapshot);
  assert.notEqual(newDigest, source.snapshotDigest, 'updated bundle content must differ from the original');
  const oldSeal = source.snapshot['Contents/_CodeSignature/CodeResources'];
  const newSeal = newSnapshot['Contents/_CodeSignature/CodeResources'];
  assert.ok(oldSeal && newSeal && oldSeal.sha256 !== newSeal.sha256, 'the seal must have been replaced by the re-sign');

  // --- backup is byte-identical (content+modes+symlinks) and still signature-valid
  assert.deepEqual(snapshotTree(applied.backupDir), source.snapshot, 'backup must equal the complete original bundle snapshot');
  assert.equal(snapshotDigest(snapshotTree(applied.backupDir)), source.snapshotDigest);
  assert.equal(codesignVerify(applied.backupDir).status, 0, 'backup must keep its original valid signature');
  assert.equal(plutilGet(join(applied.backupDir, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
  assert.equal(plutilGet(join(applied.backupDir, 'Contents/Info.plist'), 'CFBundleVersion'), '300');

  // --- owner data outside the app unchanged; no temp siblings left
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'owner data outside the app must be byte-identical');
  assert.deepEqual(leftovers(source.box), [], 'no staging/failed/replaced dirs may remain');
  assert.deepEqual(backupNames(source.box), [basename(applied.backupDir)]);

  // --- re-applying the same candidate is refused by source version validation
  const reapply = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(reapply.ok, false);
  assert.equal(reapply.code, 'source_version_mismatch');
  assert.deepEqual(reapply.current, { shortVersion: '3.1.0', build: '301' });
  assert.deepEqual(reapply.expectedFromVersion, { shortVersion: '3.0.0', build: '300' });

  recordCase('apply-ad-hoc-full-bundle', {
    appliedCode: applied.code,
    fromVersion: applied.fromVersion,
    toVersion: applied.toVersion,
    plistStampedFromManifest: applied.infoPlist.updatedFromManifest,
    plistShaChanged: applied.infoPlist.sha256Before !== applied.infoPlist.sha256After,
    plutilExtractAfter: { shortVersion: '3.1.0', build: '301' },
    plutilLintStatus: 0,
    codesignVerifyStatus: verifyAfter.status,
    signatureKind: detailsAfter.signatureKind,
    codeResourcesPresent: true,
    sealChanged: oldSeal.sha256 !== newSeal.sha256,
    payloadOldOnlyRemoved: true,
    payloadNewResourceAdded: true,
    launcherUpdatedAndExecutable: true,
    safeRelativeSymlinkPreserved: true,
    backupMatchesOriginalSnapshot: true,
    backupCodesignVerifyStatus: 0,
    backupVersion: { shortVersion: '3.0.0', build: '300' },
    ownerDataUnchanged: true,
    noStagingLeftovers: true,
    reapplyRefusalCode: reapply.code,
    updatedTreeDigest: newDigest,
    originalTreeDigest: source.snapshotDigest,
  });
});

// ---------------------------------------------------------------------------
// 3. Explicit rollback restores previous bytes + signature
// ---------------------------------------------------------------------------

test('explicit rollback to the retained backup restores the previous bundle bytes and signature exactly', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, { sourceApp: source.app });
  const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const applied = updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: plan.planDigest, confirm: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const updatedDigest = snapshotDigest(snapshotTree(source.app));
  assert.notEqual(updatedDigest, source.snapshotDigest);
  assert.equal(codesignVerify(source.app).status, 0);
  const backupDir = applied.backupDir;

  // rollback without confirm -> consent_required, still the updated valid bundle
  const refused = updater.rollbackBundleUpdate({ appDir: source.app, backupDir });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'consent_required');
  assert.equal(refused.mutated, false);
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.1.0');
  assert.equal(codesignVerify(source.app).status, 0);

  const rolled = updater.rollbackBundleUpdate({ appDir: source.app, backupDir, confirm: true });
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  assert.equal(rolled.code, 'rolled_back');
  assert.deepEqual(rolled.restoredVersion, { shortVersion: '3.0.0', build: '300' });
  assert.deepEqual(rolled.replacedVersion, { shortVersion: '3.1.0', build: '301' });
  assert.equal(rolled.signature.mode, 'ad-hoc');
  assert.equal(rolled.signature.verified, true);

  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'rollback must restore the previous bytes+modes+symlinks');
  assert.equal(snapshotDigest(snapshotTree(source.app)), source.snapshotDigest);
  assert.equal(codesignVerify(source.app).status, 0, 'restored bundle must verify with codesign --verify --deep --strict');
  assert.equal(codesignDetails(source.app).signatureKind, 'adhoc');
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleVersion'), '300');
  assert.equal(existsSync(join(source.app, 'Contents/Resources/source-only.txt')), true);
  assert.equal(existsSync(join(source.app, 'Contents/Resources/feature.js')), false);
  assert.equal(existsSync(backupDir), false, 'the backup is consumed by the rollback');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'owner data must stay unchanged through rollback');
  assert.deepEqual(leftovers(source.box), []);
  assert.deepEqual(backupNames(source.box), []);

  recordCase('explicit-rollback', {
    applyOk: true,
    updatedDigest,
    restoreDigest: snapshotDigest(snapshotTree(source.app)),
    restoredOriginalDigest: source.snapshotDigest,
    restoredVersion: rolled.restoredVersion,
    restoredSignatureKind: 'adhoc',
    codesignVerifyRestoredStatus: 0,
    backupConsumed: true,
    ownerDataUnchanged: true,
    consentRefusalCode: refused.code,
  });
});

// ---------------------------------------------------------------------------
// 4. Automatic rollback on post-swap failure
// ---------------------------------------------------------------------------

test('automatic rollback restores the signed old bundle after a post-swap hook failure, a codesign failure and a post-sign manifest mismatch', { skip: SKIP }, (t) => {
  const outcomes = [];

  function assertRestored(source) {
    assert.deepEqual(snapshotTree(source.app), source.snapshot, 'automatic rollback must restore the original bundle snapshot');
    assert.equal(snapshotDigest(snapshotTree(source.app)), source.snapshotDigest);
    assert.equal(codesignVerify(source.app).status, 0, 'rolled-back bundle must still pass codesign --verify');
    assert.equal(codesignDetails(source.app).signatureKind, 'adhoc');
    assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.0.0');
    assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleVersion'), '300');
    assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);
    assert.deepEqual(leftovers(source.box), [], 'no staging/failed/replaced dirs may remain after rollback');
    assert.deepEqual(backupNames(source.box), [], 'the backup is consumed back into appDir on rollback');
  }

  // (a) synchronous hook throw right after the swap, before signing
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const failed = updater.applyBundleUpdate({
      appDir: source.app,
      candidateDir: candidate.candidateDir,
      planDigest: plan.planDigest,
      confirm: true,
      hooks: { afterSwap: () => { throw new Error('injected post-swap failure'); } },
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'post_swap_hook_failed');
    assert.match(failed.message, /injected post-swap failure/);
    assert.equal(failed.rolledBack, true);
    assert.equal(failed.rollbackVerified, true);
    assert.equal(failed.rollback.ok, true);
    assert.equal(failed.rollback.restoredSignature, 'adhoc');
    assertRestored(source);
    // the old bundle is still a valid source for a retry
    const retryPlan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(retryPlan.ok, true, JSON.stringify(retryPlan));
    outcomes.push({ scenario: 'afterSwap hook throws', code: failed.code, rolledBack: failed.rolledBack, rollbackVerified: failed.rollbackVerified, restoredDigest: snapshotDigest(snapshotTree(source.app)) });
  }

  // (b) real codesign failure after the swap (Info.plist removed by the hook)
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const failed = updater.applyBundleUpdate({
      appDir: source.app,
      candidateDir: candidate.candidateDir,
      planDigest: plan.planDigest,
      confirm: true,
      hooks: { afterSwap: ({ appDir }) => { rmSync(join(appDir, 'Contents/Info.plist'), { force: true }); } },
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'codesign_failed', `expected codesign_failed, got ${failed.code}: ${failed.message}`);
    assert.equal(failed.rolledBack, true);
    assert.equal(failed.rollbackVerified, true);
    assertRestored(source);
    outcomes.push({ scenario: 'codesign fails (staged Info.plist removed after swap)', code: failed.code, rolledBack: failed.rolledBack, rollbackVerified: failed.rollbackVerified, restoredDigest: snapshotDigest(snapshotTree(source.app)) });
  }

  // (c) codesign succeeds but the post-sign tree no longer matches the manifest
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const failed = updater.applyBundleUpdate({
      appDir: source.app,
      candidateDir: candidate.candidateDir,
      planDigest: plan.planDigest,
      confirm: true,
      hooks: { afterSwap: ({ appDir }) => { writeFileSync(join(appDir, 'Contents/Resources/feature.js'), 'export const featureVersion = "tampered-after-swap";\n'); } },
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'post_sign_verification_failed', `expected post_sign_verification_failed, got ${failed.code}: ${failed.message}`);
    assert.equal(failed.rolledBack, true);
    assert.equal(failed.rollbackVerified, true);
    assertRestored(source);
    outcomes.push({ scenario: 'post-sign tree differs from manifest (hook rewrites a staged file)', code: failed.code, rolledBack: failed.rolledBack, rollbackVerified: failed.rollbackVerified, restoredDigest: snapshotDigest(snapshotTree(source.app)) });
  }

  recordCase('automatic-rollback-on-post-swap-failure', { outcomes });
});

// ---------------------------------------------------------------------------
// 5. Candidate refusals
// ---------------------------------------------------------------------------

test('refuses tampered, incomplete, escaping or schema-bad candidate bundles without mutation', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const refusals = [];

  function refuse(probe, expectedCode, buildOptions = {}, tamper) {
    const candidate = makeCandidate(source.box, { sourceApp: source.app, ...buildOptions });
    if (tamper) tamper(candidate);
    const result = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(result.ok, false, `${probe}: expected refusal, got ${JSON.stringify(result)}`);
    assert.equal(result.code, expectedCode, `${probe}: expected ${expectedCode}, got ${result.code} (${result.message})`);
    refusals.push({ probe, expectedCode, actualCode: result.code });
  }

  // --- payload integrity
  refuse('payload bytes changed after manifest', 'payload_hash_mismatch', {}, ({ payloadDir }) => {
    writeFileSync(join(payloadDir, 'Contents/Resources/feature.js'), 'export const featureVersion = "3.1.1";\n');
  });
  refuse('unlisted extra payload file', 'payload_extra_entry', {}, ({ payloadDir }) => {
    writeFileSync(join(payloadDir, 'Contents/Resources/injected.js'), 'export const injected = true;\n');
  });
  refuse('listed payload file missing', 'payload_missing_entry', {}, ({ payloadDir }) => {
    rmSync(join(payloadDir, 'Contents/Resources/feature.js'));
  });
  refuse('payload file mode changed', 'payload_mode_mismatch', {}, ({ payloadDir }) => {
    chmodSync(join(payloadDir, 'Contents/Resources/feature.js'), 0o755);
  });
  refuse('payload file size changed', 'payload_size_mismatch', {}, ({ payloadDir }) => {
    writeFileSync(join(payloadDir, 'Contents/Resources/feature.js'), 'short\n');
  });
  refuse('safe relative symlink retargeted after manifest', 'payload_symlink_target_mismatch', { safeSymlink: true }, ({ payloadDir }) => {
    rmSync(join(payloadDir, 'Contents/Resources/feature-alias.js'));
    symlinkSync('Shall.icns', join(payloadDir, 'Contents/Resources/feature-alias.js'));
  });

  // --- symlink escapes / cycles
  refuse('relative escaping symlink listed in manifest', 'payload_symlink_escape', {
    beforeManifest: ({ payloadDir }) => { symlinkSync('../../../outside.txt', join(payloadDir, 'Contents/Resources/escape')); },
  });
  refuse('absolute symlink listed in manifest', 'payload_symlink_escape', {
    beforeManifest: ({ payloadDir }) => { symlinkSync('/etc/passwd', join(payloadDir, 'Contents/Resources/absolute-escape')); },
  });
  refuse('unlisted escaping symlink', 'payload_symlink_escape', {}, ({ payloadDir }) => {
    symlinkSync('../../../outside.txt', join(payloadDir, 'Contents/Resources/unlisted-escape'));
  });
  refuse('symlink chain loop', 'payload_symlink_loop', {
    beforeManifest: ({ payloadDir }) => {
      symlinkSync('loop-b', join(payloadDir, 'Contents/Resources/loop-a'));
      symlinkSync('loop-a', join(payloadDir, 'Contents/Resources/loop-b'));
    },
  });

  // --- manifest shape / paths
  refuse('candidate payload contains _CodeSignature', 'candidate_signature_present', {}, ({ payloadDir }) => {
    mkdirSync(join(payloadDir, 'Contents/_CodeSignature'), { recursive: true });
    writeFileSync(join(payloadDir, 'Contents/_CodeSignature/CodeResources'), '<stale seal/>\n');
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('manifest invalid JSON', 'manifest_invalid_json', {}, ({ manifestPath }) => {
    writeFileSync(manifestPath, '{not valid json');
  });
  refuse('manifest wrong schema', 'manifest_schema_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.schema = 'shall-update-manifest';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest unknown top-level signature field', 'manifest_schema_invalid', {
    manifestPatch: (manifest) => { manifest.signature = { algorithm: 'ed25519', value: '00'.repeat(32) }; },
  });
  refuse('manifest unknown payload entry field', 'manifest_schema_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.payload.entries[0].extra = 'not allowed';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest path traversal entry', 'payload_path_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.payload.entries.find((item) => item.type === 'file');
    entry.path = `../${entry.path}`;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest absolute path entry', 'payload_path_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.payload.entries.find((item) => item.type === 'file');
    entry.path = '/tmp/shall-outside.js';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest wrong entryCount', 'manifest_schema_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.payload.entryCount += 1;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest invalid sha256', 'manifest_schema_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.payload.entries.find((item) => item.type === 'file');
    entry.sha256 = 'zz'.repeat(32);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  refuse('manifest invalid mode', 'manifest_schema_invalid', {}, ({ manifestPath }) => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.payload.entries.find((item) => item.type === 'file');
    entry.mode = '07777';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  });

  // --- version / identity / required bundle structure (manifest re-pinned so the semantic check is reached)
  refuse('candidate Info.plist version pair not from/to', 'candidate_plist_version_mismatch', {}, ({ payloadDir }) => {
    plutilSet(join(payloadDir, 'Contents/Info.plist'), 'CFBundleShortVersionString', '9.9.9');
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate Info.plist bundle id mismatch', 'candidate_bundle_id_mismatch', {
    manifestPatch: (manifest) => { manifest.bundleId = 'com.shall.controlcenter.other'; },
  });
  refuse('candidate payload missing Info.plist', 'candidate_info_plist_missing', {}, ({ payloadDir }) => {
    rmSync(join(payloadDir, 'Contents/Info.plist'));
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate payload missing launcher', 'candidate_launcher_missing', {}, ({ payloadDir }) => {
    rmSync(join(payloadDir, 'Contents/MacOS/Shall'));
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate launcher not executable', 'candidate_launcher_not_executable', {}, ({ payloadDir }) => {
    chmodSync(join(payloadDir, 'Contents/MacOS/Shall'), 0o644);
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate payload missing resources dir', 'candidate_resources_missing', {}, ({ payloadDir }) => {
    rmSync(join(payloadDir, 'Contents/Resources'), { recursive: true, force: true });
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate payload Info.plist is not APPL', 'candidate_not_an_app', {}, ({ payloadDir }) => {
    plutilSet(join(payloadDir, 'Contents/Info.plist'), 'CFBundlePackageType', 'BNDL');
    rebuildManifestFromPayload(dirname(payloadDir));
  });
  refuse('candidate toVersion is not an upgrade', 'version_not_upgrade', {
    fromVersion: { shortVersion: '3.0.0', build: '300' },
    toVersion: { shortVersion: '3.0.0', build: '300' },
    plistVersion: 'from',
  });
  refuse('candidate payload root is a symlink', 'candidate_payload_missing', {}, ({ candidateDir, payloadDir }) => {
    const moved = `${payloadDir}-real`;
    // move the real dir out and replace app with a symlink (manifest stays at the old logical tree)
    cpSync(payloadDir, moved, { recursive: true, verbatimSymlinks: true });
    rmSync(payloadDir, { recursive: true, force: true });
    symlinkSync(basename(moved), join(candidateDir, 'app'));
  });

  // none of the refused candidates changed the source app or owner data
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'refused candidates must not change the source app');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot, 'refused candidates must not change owner data');
  assert.deepEqual(leftovers(source.box), [], 'refused candidates must not create staging/backup dirs');
  assert.deepEqual(backupNames(source.box), [], 'refused candidates must not create backup dirs');

  recordCase('candidate-refusals', {
    count: refusals.length,
    refusals,
    sourceUnchanged: true,
    ownerDataUnchanged: true,
    noBackupOrStagingCreated: true,
  });
});

// ---------------------------------------------------------------------------
// 6. Source refusals
// ---------------------------------------------------------------------------

test('refuses unsigned, tampered, wrong-version, wrong-bundle or symlink-escaping source bundles', { skip: SKIP }, (t) => {
  const refusals = [];

  function check(probe, expectedCode, result) {
    assert.equal(result.ok, false, `${probe}: expected refusal, got ${JSON.stringify(result)}`);
    assert.equal(result.code, expectedCode, `${probe}: expected ${expectedCode}, got ${result.code} (${result.message})`);
    refusals.push({ probe, expectedCode, actualCode: result.code });
  }

  // (a) unsigned source bundle
  {
    const source = makeSource(t, { sign: false });
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const before = snapshotTree(source.app);
    check('unsigned source bundle', 'source_unsigned', updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), before);
  }
  // (b) tampered source bundle (signed, then a sealed resource changed)
  {
    const source = makeSource(t);
    writeFileSync(join(source.app, 'Contents/Resources/Shall.icns'), Buffer.concat([readFileSync(join(source.app, 'Contents/Resources/Shall.icns')), Buffer.from('tampered')]));
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const before = snapshotTree(source.app);
    check('tampered signed source bundle', 'source_signature_invalid', updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), before);
  }
  // (c) source version does not match manifest.fromVersion
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, {
      sourceApp: source.app,
      fromVersion: { shortVersion: '2.9.0', build: '290' },
      plistVersion: 'to',
    });
    const before = snapshotTree(source.app);
    check('source version does not match manifest.fromVersion', 'source_version_mismatch', updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), before);
  }
  // (d) source has an escaping symlink (added after signing; the symlink check runs before codesign verify)
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    symlinkSync('../../../outside-the-bundle.txt', join(source.app, 'Contents/Resources/escape'));
    const before = snapshotTree(source.app);
    check('source bundle has an escaping symlink', 'source_symlink_escape', updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), before);
  }
  // (e) candidate bundleId differs from the source bundle's CFBundleIdentifier
  {
    const source = makeSource(t);
    const otherId = 'com.shall.controlcenter.other';
    const candidate = makeCandidate(source.box, {
      sourceApp: source.app,
      bundleId: otherId,
      beforeManifest: ({ payloadDir }) => {
        plutilSet(join(payloadDir, 'Contents/Info.plist'), 'CFBundleIdentifier', otherId);
      },
    });
    const before = snapshotTree(source.app);
    check('candidate bundle id differs from source', 'bundle_id_mismatch', updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), before);
  }
  // (f) appDir is not a *.app bundle / is a symlink
  {
    const source = makeSource(t);
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const notApp = join(source.box, 'not-a-bundle');
    cpSync(source.app, notApp, { recursive: true, verbatimSymlinks: true });
    check('appDir does not end in .app', 'source_not_an_app_bundle', updater.planBundleUpdate({ appDir: notApp, candidateDir: candidate.candidateDir }));
    const link = join(source.box, 'Shall Control Center Link.app');
    symlinkSync(source.app, link);
    check('appDir is a symlink', 'source_not_an_app_bundle', updater.planBundleUpdate({ appDir: link, candidateDir: candidate.candidateDir }));
    assert.deepEqual(snapshotTree(source.app), source.snapshot);
  }

  recordCase('source-refusals', { count: refusals.length, refusals });
});

// ---------------------------------------------------------------------------
// 7. plan -> apply drift / re-plan requirement
// ---------------------------------------------------------------------------

test('tampering or re-packing a candidate after plan is refused at apply without mutation', { skip: SKIP }, (t) => {
  const source = makeSource(t);

  // (a) payload tampered after plan -> apply re-validates the manifest and refuses the hash mismatch
  {
    const candidate = makeCandidate(source.box, { sourceApp: source.app });
    const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    writeFileSync(join(candidate.payloadDir, 'Contents/Resources/feature.js'), 'export const featureVersion = "9.9.9";\n');
    const refused = updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: plan.planDigest, confirm: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'payload_hash_mismatch', `${refused.code}: ${refused.message}`);
    assert.equal(refused.mutated, false);
    assert.deepEqual(snapshotTree(source.app), source.snapshot);
    assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);
    assert.deepEqual(leftovers(source.box), []);
    assert.deepEqual(backupNames(source.box), []);
  }

  // (b) a different but still valid candidate is packed under the same path -> old planDigest no longer matches
  {
    const candidate = makeCandidate(source.box, { sourceApp: source.app, candidateId: '3.1.0-v64-original' });
    const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const manifest = readManifest(candidate.candidateDir);
    manifest.candidateId = '3.1.0-v64-repacked';
    writeManifest(candidate.candidateDir, manifest);
    const refused = updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: plan.planDigest, confirm: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'plan_digest_mismatch', `${refused.code}: ${refused.message}`);
    assert.equal(refused.mutated, false);
    assert.notEqual(refused.expectedPlanDigest, plan.planDigest);
    assert.deepEqual(snapshotTree(source.app), source.snapshot);
    assert.deepEqual(leftovers(source.box), []);
    assert.deepEqual(backupNames(source.box), []);
    // Re-plan then consent succeeds (the refusal is about consent binding, not the candidate).
    const replanned = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
    assert.equal(replanned.ok, true);
    assert.notEqual(replanned.planDigest, plan.planDigest);
    const applied = updater.applyBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir, planDigest: replanned.planDigest, confirm: true, keepBackup: true });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.candidateId, '3.1.0-v64-repacked');
  }

  recordCase('plan-apply-drift', {
    payloadTamperCode: 'payload_hash_mismatch',
    repackedCandidateCode: 'plan_digest_mismatch',
    mutatedOnRefusal: false,
    appUnchangedOnRefusal: true,
    replanThenApplyOk: true,
  });
});

// ---------------------------------------------------------------------------
// 8. CLI: explicit consent, JSON output, help states the ad-hoc limits
// ---------------------------------------------------------------------------

test('CLI plan/apply/rollback require --confirm, print JSON and the help states the ad-hoc limits', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, { sourceApp: source.app });
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [SCRIPT_FILE, ...args], { encoding: 'utf8', timeout: 120_000 });
    let json = null;
    try { json = JSON.parse(result.stdout); } catch { /* help text is not JSON */ }
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
  };

  const help = cli('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /AD-HOC signing only/);
  assert.match(help.stdout, /NOT a production signing or distribution path/);
  assert.match(help.stdout, /Developer ID/);
  assert.match(help.stdout, /notarization/);
  assert.match(help.stdout, /NOT wired to scripts\/shall-updates\.mjs/);

  const planned = cli('plan', '--app', source.app, '--candidate', candidate.candidateDir);
  assert.equal(planned.status, 0, planned.stderr || planned.stdout);
  assert.equal(planned.json.ok, true, JSON.stringify(planned.json));
  assert.equal(planned.json.code, 'plan_ready');
  assert.match(planned.json.planDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'CLI plan must be read-only');

  const noConfirm = cli('apply', '--app', source.app, '--candidate', candidate.candidateDir, '--plan-digest', planned.json.planDigest);
  assert.equal(noConfirm.status, 1);
  assert.equal(noConfirm.json.ok, false);
  assert.equal(noConfirm.json.code, 'consent_required');
  assert.deepEqual(snapshotTree(source.app), source.snapshot, 'CLI apply without --confirm must not mutate');
  assert.deepEqual(leftovers(source.box), []);
  assert.deepEqual(backupNames(source.box), []);
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);

  const rollbackNoConfirm = cli('rollback', '--app', source.app, '--backup', join(source.box, 'Shall Control Center.app.backup-does-not-exist'), '--confirm');
  // --confirm given but the backup path is not a real sibling backup -> refused without mutation
  assert.equal(rollbackNoConfirm.status, 1);
  assert.equal(rollbackNoConfirm.json.ok, false);
  assert.equal(rollbackNoConfirm.json.code, 'backup_path_invalid');
  assert.deepEqual(snapshotTree(source.app), source.snapshot);

  const rollbackNoFlag = cli('rollback', '--app', source.app, '--backup', join(source.box, 'Shall Control Center.app.backup-does-not-exist'));
  assert.equal(rollbackNoFlag.status, 1);
  assert.equal(rollbackNoFlag.json.code, 'consent_required');

  const badCommand = cli('frobnicate');
  assert.equal(badCommand.status, 2);
  assert.equal(badCommand.json.code, 'invalid_arguments');

  recordCase('cli-consent-and-help', {
    helpMentionsAdHocOnly: true,
    helpMentionsNotProduction: true,
    helpMentionsDeveloperIdNotarization: true,
    helpMentionsNotWired: true,
    planExit: planned.status,
    planReadOnly: true,
    applyWithoutConfirmExit: noConfirm.status,
    applyWithoutConfirmCode: noConfirm.json.code,
    rollbackWithoutConfirmCode: rollbackNoFlag.json.code,
    rollbackMissingBackupCode: rollbackNoConfirm.json.code,
    unknownCommandExit: badCommand.status,
  });
});

// ---------------------------------------------------------------------------
// 9. keepBackup:false discards the backup only after success
// ---------------------------------------------------------------------------

test('keepBackup:false removes the backup only after a verified update', { skip: SKIP }, (t) => {
  const source = makeSource(t);
  const candidate = makeCandidate(source.box, { sourceApp: source.app });
  const plan = updater.planBundleUpdate({ appDir: source.app, candidateDir: candidate.candidateDir });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const applied = updater.applyBundleUpdate({
    appDir: source.app,
    candidateDir: candidate.candidateDir,
    planDigest: plan.planDigest,
    confirm: true,
    keepBackup: false,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.backupRetained, false);
  assert.equal(applied.backupDir, null);
  assert.deepEqual(backupNames(source.box), [], 'no backup directory may remain with keepBackup:false');
  assert.deepEqual(leftovers(source.box), []);
  assert.equal(codesignVerify(source.app).status, 0);
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleShortVersionString'), '3.1.0');
  assert.equal(plutilGet(join(source.app, 'Contents/Info.plist'), 'CFBundleVersion'), '301');
  assert.deepEqual(snapshotTree(source.ownerDir), source.ownerSnapshot);
  // Without a retained backup, rollback has nothing to consume (refused before mutation).
  const rollback = updater.rollbackBundleUpdate({ appDir: source.app, backupDir: join(source.box, 'Shall Control Center.app.backup-none'), confirm: true });
  assert.equal(rollback.ok, false);
  assert.equal(rollback.code, 'backup_path_invalid');
  assert.equal(codesignVerify(source.app).status, 0);

  recordCase('keep-backup-false', {
    appliedOk: true,
    backupRetained: false,
    backupDirNull: true,
    noBackupLeftovers: true,
    codesignVerifyStatus: 0,
    ownerDataUnchanged: true,
    rollbackWithoutBackupCode: rollback.code,
  });
});

// ---------------------------------------------------------------------------
// 10. Static boundary
// ---------------------------------------------------------------------------

test('static boundary: only ad-hoc identity, no production signing claim, not wired to the shipped engine guard', { skip: SKIP }, () => {
  const scriptSource = readFileSync(SCRIPT_FILE, 'utf8');
  const engineSource = readFileSync(ENGINE_FILE, 'utf8');
  const importSpecifiers = [...scriptSource.matchAll(/^import[\s\S]*?from\s+'([^']+)';/gm)].map((match) => match[1]);

  // only node builtins are imported: no route/engine/app import
  assert.ok(importSpecifiers.length >= 5);
  assert.ok(importSpecifiers.every((specifier) => specifier.startsWith('node:')), `unexpected import: ${importSpecifiers.filter((specifier) => !specifier.startsWith('node:')).join(' | ')}`);
  assert.equal(importSpecifiers.some((specifier) => /shall-updates|local-runtime|updatePolicy/.test(specifier)), false);
  assert.equal(scriptSource.includes('import('), false, 'no dynamic import may load a non-builtin module');

  // the only signing identity is the literal '-' (ad-hoc); no Developer ID / runtime / notarytool / spctl invocation in code
  assert.equal(updater.AD_HOC_IDENTITY, '-');
  assert.ok(scriptSource.includes("export const AD_HOC_IDENTITY = '-'"));
  assert.match(scriptSource, /'--force',\s*'--timestamp=none',\s*'--sign', AD_HOC_IDENTITY/);
  assert.match(scriptSource, /'--verify',\s*'--deep',\s*'--strict'/);
  const codeLines = scriptSource.split('\n').filter((line) => !line.trim().startsWith('//'));
  const codeOnly = codeLines.join('\n');
  assert.equal(/--options\s+runtime/.test(codeOnly), false, 'hardened runtime must not be claimed');
  assert.equal(/notarytool|stapler|spctl/.test(codeOnly), false, 'no notarization or Gatekeeper tool may be invoked');
  assert.equal(/Developer ID Application:/.test(codeOnly), false, 'no Developer ID identity may be used');
  assert.equal(/'--sign',\s*['"][^'"]+['"]/.test(codeOnly.replace(/'--sign', AD_HOC_IDENTITY/g, '')), false, 'only the ad-hoc identity may be passed to --sign');

  // the shipped engine keeps its fail-closed guard and never references the prototype module
  assert.ok(engineSource.includes('unsupported_app_bundle'));
  assert.ok(engineSource.includes('signed_app_bundle_updater'));
  assert.equal(engineSource.includes('app-bundle-updater'), false, 'the shipped engine must not reference the prototype module');
  assert.equal(engineSource.includes('applyBundleUpdate'), false);
  assert.equal(engineSource.includes('planBundleUpdate'), false);

  // the prototype header states the limits honestly
  assert.match(scriptSource, /ad-hoc signing only/i);
  assert.match(scriptSource, /not wired/i);
  assert.match(scriptSource, /no Developer ID/i);
  assert.match(scriptSource, /notarization/i);
  assert.match(scriptSource, /Gatekeeper/i);

  // plan/apply/rollback must be exported; CLI guard must exist
  assert.equal(typeof updater.planBundleUpdate, 'function');
  assert.equal(typeof updater.applyBundleUpdate, 'function');
  assert.equal(typeof updater.rollbackBundleUpdate, 'function');
  assert.match(scriptSource, /if \(invokedDirectly\(\)\)/);

  recordCase('static-boundary', {
    scriptSha256: sha256(scriptSource),
    scriptBytes: Buffer.byteLength(scriptSource),
    engineSha256: sha256(engineSource),
    importsOnlyNodeBuiltins: true,
    adHocIdentityOnly: true,
    usesForceTimestampNoneSignMinus: true,
    usesVerifyDeepStrict: true,
    invokesDeveloperId: false,
    invokesNotarizationTools: false,
    engineGuardPresent: true,
    engineReferencesUpdaterModule: false,
    exports: ['planBundleUpdate', 'applyBundleUpdate', 'rollbackBundleUpdate'],
  });
});
