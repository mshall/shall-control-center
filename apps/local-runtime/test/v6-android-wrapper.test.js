import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PROJECT = resolve(ROOT, 'game/reference/android/LanternMeadows');

test('Android WebView wrapper is prepared offline with bundled assets and honestly reports missing toolchain/APK', () => {
  const java = readFileSync(resolve(PROJECT, 'app/src/main/java/com/shall/controlcenter/lanternmeadows/MainActivity.java'), 'utf8');
  assert.match(java, /class MainActivity extends Activity/); assert.match(java, /setJavaScriptEnabled\(true\)/); assert.match(java, /setDomStorageEnabled\(true\)/); assert.match(java, /setAllowFileAccess\(false\)/); assert.match(java, /https:\/\/shallgame\.local\/game\//); assert.match(java, /shouldInterceptRequest/); assert.match(java, /relative\.contains\("\.\."\)/); assert.match(java, /getAssets\(\)\.open/); assert.match(java, /mimeType|mime\(/); assert.doesNotMatch(java, /addJavascriptInterface|loadUrl\([^)]*http:\/\//);
  const manifest = readFileSync(resolve(PROJECT, 'app/src/main/AndroidManifest.xml'), 'utf8'); assert.match(manifest, /\.MainActivity/); assert.match(manifest, /android:exported="true"/); assert.doesNotMatch(manifest, /android\.permission\.INTERNET/); assert.match(manifest, /@drawable\/ic_launcher/);
  assert.ok(existsSync(resolve(PROJECT, 'settings.gradle.kts'))); assert.ok(existsSync(resolve(PROJECT, 'build.gradle.kts'))); assert.ok(existsSync(resolve(PROJECT, 'app/build.gradle.kts'))); assert.match(readFileSync(resolve(PROJECT, 'app/build.gradle.kts'), 'utf8'), /compileSdk = 35/);
  for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js', 'build-manifest.json']) assert.deepEqual(readFileSync(resolve(PROJECT, 'app/src/main/assets/www', file)), readFileSync(resolve(ROOT, 'game/reference/dist', file)), `${file} source/dist`);
  assert.deepEqual(readFileSync(resolve(PROJECT, 'app/src/main/assets/www/icon.svg')), readFileSync(resolve(ROOT, 'brand/shall-53B/shall-53B-mark.svg'))); assert.ok(existsSync(resolve(PROJECT, 'app/src/main/res/drawable/ic_launcher.png')));
  const build = readFileSync(resolve(ROOT, 'scripts/build-lantern-android.mjs'), 'utf8'); assert.match(build, /apkBuilt: false/); assert.match(build, /No APK is claimed/); assert.doesNotMatch(build, /\b(curl|wget)\s|sdkmanager\s+--install/);
  const evidence = JSON.parse(readFileSync(resolve(ROOT, 'reports/evidence/v6-reference-android-build-2026-12-21.json'), 'utf8'));
  assert.equal(evidence.apkBuilt, false); assert.equal(evidence.manifestHasInternetPermission, false); assert.equal(evidence.status, 'prepared_toolchain_missing'); assert.ok(evidence.missingTools.includes('gradle')); assert.ok(evidence.missingTools.includes('adb')); assert.ok(evidence.missingTools.includes('androidHome')); assert.match(evidence.boundary, /No APK is claimed/); assert.ok(evidence.bundledFiles.includes('game.js'));
});
