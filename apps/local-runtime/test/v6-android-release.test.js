import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PROJECT = resolve(ROOT, 'game/reference/android/LanternMeadows');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('release-signed Android WebView wrapper APK uses an external owner key and stays honestly scoped', () => {
  const script = readFileSync(resolve(ROOT, 'scripts/build-lantern-android-release.mjs'), 'utf8');
  assert.match(script, /SHALL_ANDROID_RELEASE_KEYSTORE/);
  assert.match(script, /env:SHALL_ANDROID_RELEASE_STORE_PASSWORD/);
  assert.match(script, /env:SHALL_ANDROID_RELEASE_KEY_PASSWORD/);
  assert.match(script, /keystoreLocation: 'external to repository/);
  assert.doesNotMatch(script, /pass:android|debug\.keystore|-----BEGIN/);
  const evidence = JSON.parse(readFileSync(resolve(ROOT, 'reports/evidence/v6-reference-android-release-2026-12-21.json'), 'utf8'));
  assert.equal(evidence.status, 'release_apk_built'); assert.equal(evidence.apkBuilt, true);
  assert.equal(evidence.signatureVerified, true); assert.equal(evidence.verificationSchemes.v2, true); assert.equal(evidence.verificationSchemes.v3, true); assert.equal(evidence.verificationSchemes.v1, false);
  assert.match(evidence.signing, /owner-provided release keystore/); assert.match(evidence.signing, /external to repository/); assert.match(evidence.keystoreLocation, /external to repository/);
  assert.match(evidence.signerCertificateSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(evidence.signerCertificateSha256, 'db48d4e1'); // never claim the debug key identity
  assert.equal(evidence.hasInternetPermission, false); assert.equal(evidence.manifestHasInternetPermission, false);
  assert.equal(evidence.deviceRun, false); assert.equal(evidence.emulatorRun, false); assert.equal(evidence.storeSubmission, false); assert.equal(evidence.monetization, false);
  assert.match(evidence.boundary, /not an engine build, Play Store submission, physical-device test/);
  const apkPath = resolve(ROOT, evidence.apkPath); assert.ok(existsSync(apkPath)); const apk = readFileSync(apkPath);
  assert.equal(apk.length, evidence.apkBytes); assert.equal(sha(apk), evidence.apkSha256); assert.equal(apk.readUInt32LE(0), 0x04034b50);
  for (const needle of ['AndroidManifest.xml', 'classes.dex', 'assets/www/game.js', 'assets/www/index.html', 'assets/www/icon.svg']) assert.ok(apk.includes(Buffer.from(needle)), `APK contains ${needle}`);
  assert.ok(existsSync(resolve(PROJECT, 'android-release-build-evidence.json')));

  const aabEvidence = JSON.parse(readFileSync(resolve(ROOT, 'reports/evidence/v6-reference-android-aab-2026-12-21.json'), 'utf8'));
  assert.equal(aabEvidence.status, 'release_aab_built_signed'); assert.equal(aabEvidence.aabBuilt, true); assert.equal(aabEvidence.jarsignerVerified, true); assert.equal(aabEvidence.bundletoolValidated, true);
  assert.equal(aabEvidence.signerCertificateSha256, evidence.signerCertificateSha256); assert.equal(aabEvidence.storeSubmission, false); assert.equal(aabEvidence.deviceRun, false);
  const aabPath = resolve(ROOT, aabEvidence.aabPath); assert.ok(existsSync(aabPath)); const aab = readFileSync(aabPath); assert.equal(aab.length, aabEvidence.aabBytes); assert.equal(sha(aab), aabEvidence.aabSha256); assert.equal(aab.readUInt32LE(0), 0x04034b50);
  for (const needle of ['BundleConfig.pb', 'base/manifest/AndroidManifest.xml', 'base/dex/classes.dex', 'base/assets/www/game.js', 'base/resources.pb', 'META-INF/SHALL-RE.RSA']) assert.ok(aab.includes(Buffer.from(needle)), 'AAB contains ' + needle);
  assert.ok(aabEvidence.aabBytes > 0 && aabEvidence.aabBytes < evidence.apkBytes); assert.match(aabEvidence.boundary, /not an engine build, Play Console upload\/review/);

});
