// Prepare the offline Android WebView wrapper and report toolchain truth. This
// script never downloads an SDK or claims an APK without an actual Gradle build.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'game', 'reference', 'android', 'LanternMeadows');
const WWW = join(PROJECT, 'app', 'src', 'main', 'assets', 'www');
const sha = (b) => createHash('sha256').update(b).digest('hex');
for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js', 'build-manifest.json']) cpSync(join(ROOT, 'game/reference/dist', file), join(WWW, file));
cpSync(join(ROOT, 'brand/shall-53B/shall-53B-mark.svg'), join(WWW, 'icon.svg'));
cpSync(join(ROOT, 'brand/shall-53B/derivatives/web/icon-192.png'), join(WWW, 'icon-192.png'));
cpSync(join(ROOT, 'brand/shall-53B/derivatives/web/icon-512.png'), join(WWW, 'icon-512.png'));
mkdirSync(join(PROJECT, 'app/src/main/res/drawable'), { recursive: true });
cpSync(join(ROOT, 'brand/shall-53B/derivatives/web/icon-192.png'), join(PROJECT, 'app/src/main/res/drawable/ic_launcher.png'));
const has = (cmd) => spawnSync('bash', ['-lc', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const tools = { gradle: has('gradle'), adb: has('adb'), androidHome: Boolean(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT), java: has('java'), sdkmanager: has('sdkmanager') };
const missing = Object.entries(tools).filter(([, present]) => !present).map(([name]) => name);
const evidence = { name: 'LanternMeadows Android WebView wrapper', bundleId: 'com.shall.controlcenter.lanternmeadows', version: '1.0.0', status: missing.length ? 'prepared_toolchain_missing' : 'prepared_not_built', apkBuilt: false, tools, missingTools: missing, source: 'game/reference/android/LanternMeadows', bundledFiles: ['index.html','game.js','style.css','manifest.webmanifest','sw.js','build-manifest.json','icon.svg','icon-192.png','icon-512.png'], manifestHasInternetPermission: readFileSync(join(PROJECT, 'app/src/main/AndroidManifest.xml'), 'utf8').includes('android.permission.INTERNET'), boundary: 'No APK is claimed. Actual build requires Gradle + Android SDK/build-tools and an explicit build run; no SDK was downloaded.' };
const out = join(PROJECT, 'android-build-evidence.json'); writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n'); console.log(JSON.stringify(evidence, null, 2));
