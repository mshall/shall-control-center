import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PROJECT = resolve(ROOT, 'game/reference/android/LanternMeadows');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('Android WebView wrapper bundles validated assets and has a real verified debug APK with honest device/store limits', () => {
  const java = readFileSync(resolve(PROJECT, 'app/src/main/java/com/shall/controlcenter/lanternmeadows/MainActivity.java'), 'utf8');
  assert.match(java, /class MainActivity extends Activity/); assert.match(java, /setJavaScriptEnabled\(true\)/); assert.match(java, /setDomStorageEnabled\(true\)/); assert.match(java, /setAllowFileAccess\(false\)/); assert.match(java, /https:\/\/shallgame\.local\/game\//); assert.match(java, /shouldInterceptRequest/); assert.match(java, /relative\.contains\("\.\."\)/); assert.match(java, /getAssets\(\)\.open/); assert.match(java, /mimeType|mime\(/); assert.doesNotMatch(java, /addJavascriptInterface|loadUrl\([^)]*http:\/\//);
  const manifest = readFileSync(resolve(PROJECT, 'app/src/main/AndroidManifest.xml'), 'utf8'); assert.match(manifest, /\.MainActivity/); assert.match(manifest, /android:exported="true"/); assert.doesNotMatch(manifest, /android\.permission\.INTERNET/); assert.match(manifest, /@drawable\/ic_launcher/);
  assert.ok(existsSync(resolve(PROJECT, 'settings.gradle.kts'))); assert.ok(existsSync(resolve(PROJECT, 'build.gradle.kts'))); assert.ok(existsSync(resolve(PROJECT, 'app/build.gradle.kts'))); assert.match(readFileSync(resolve(PROJECT, 'app/build.gradle.kts'), 'utf8'), /compileSdk = 35/);
  for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js', 'build-manifest.json']) assert.deepEqual(readFileSync(resolve(PROJECT, 'app/src/main/assets/www', file)), readFileSync(resolve(ROOT, 'game/reference/dist', file)), `${file} source/dist`);
  assert.deepEqual(readFileSync(resolve(PROJECT, 'app/src/main/assets/www/icon.svg')), readFileSync(resolve(ROOT, 'brand/shall-53B/shall-53B-mark.svg'))); assert.ok(existsSync(resolve(PROJECT, 'app/src/main/res/drawable/ic_launcher.png')));
  const build = readFileSync(resolve(ROOT, 'scripts/build-lantern-android.mjs'), 'utf8'); assert.match(build, /apkBuilt/); assert.match(build, /Debug APK built/); assert.doesNotMatch(build, /\b(curl|wget)\s|sdkmanager\s+--install/);
  const evidence = JSON.parse(readFileSync(resolve(ROOT, 'reports/evidence/v6-reference-android-build-2026-12-21.json'), 'utf8'));
  assert.equal(evidence.apkBuilt, true); assert.equal(evidence.manifestHasInternetPermission, false); assert.equal(evidence.status, 'debug_apk_built'); assert.equal(evidence.hasInternetPermission, false); assert.equal(evidence.signatureVerified, true); assert.equal(evidence.deviceRun, false); assert.equal(evidence.emulatorRun, false); assert.equal(evidence.minSdk, 24); assert.equal(evidence.targetSdk, 35); assert.equal(evidence.packageId, 'com.shall.controlcenter.lanternmeadows'); assert.match(evidence.signing, /debug ad-hoc/); assert.match(evidence.boundary, /Debug APK built/); assert.ok(evidence.missingTools.includes('gradle')); assert.ok(evidence.missingTools.includes('adb')); assert.ok(evidence.bundledFiles.includes('game.js'));
  const apkPath = resolve(ROOT, evidence.apkPath); assert.ok(existsSync(apkPath)); const apk = readFileSync(apkPath); assert.equal(apk.length, evidence.apkBytes); assert.equal(sha(apk), evidence.apkSha256); for (const needle of ['AndroidManifest.xml', 'classes.dex', 'assets/www/game.js', 'assets/www/index.html', 'assets/www/icon.svg']) assert.ok(apk.includes(Buffer.from(needle)), `APK contains ${needle}`); assert.equal(apk.readUInt32LE(0), 0x04034b50);
});
