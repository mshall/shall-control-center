// Prepare and (when an actual Android SDK is present) manually build a signed
// debug APK for the offline WebView wrapper. Never downloads an SDK or claims
// an APK/device run without performing/recording it.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'game', 'reference', 'android', 'LanternMeadows');
const WWW = join(PROJECT, 'app', 'src', 'main', 'assets', 'www');
const BUILD = join(PROJECT, 'build');
const OUT_APK = join(ROOT, 'reports', 'builds', 'LanternMeadows-debug.apk');
const sha = (b) => createHash('sha256').update(b).digest('hex');
for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js', 'build-manifest.json']) cpSync(join(ROOT, 'game/reference/dist', file), join(WWW, file));
cpSync(join(ROOT, 'brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg'), join(WWW, 'icon.svg'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/pwa/icon-192.png'), join(WWW, 'icon-192.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/pwa/icon-512.png'), join(WWW, 'icon-512.png'));
mkdirSync(join(PROJECT, 'app/src/main/res/drawable'), { recursive: true }); mkdirSync(join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi'), { recursive: true });
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher_monochrome.png'));
const has = (cmd) => spawnSync('bash', ['-lc', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const brewPrefix = spawnSync('brew', ['--prefix'], { encoding: 'utf8' }).stdout.trim();
const sdkCandidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, brewPrefix ? join(brewPrefix, 'share', 'android-commandlinetools') : null].filter(Boolean);
const sdk = sdkCandidates.find((dir) => existsSync(join(dir, 'platforms', 'android-35', 'android.jar'))) ?? sdkCandidates.find((dir) => existsSync(dir)) ?? null;
const buildTools = sdk ? join(sdk, 'build-tools', '35.0.0') : null;
const jar = sdk ? join(sdk, 'platforms', 'android-35', 'android.jar') : null;
const toolPresent = (name) => Boolean(buildTools && existsSync(join(buildTools, name)));
const tools = { gradle: has('gradle'), adb: has('adb'), androidHome: Boolean(sdk), java: has('java'), javac: has('javac'), keytool: has('keytool'), zip: has('zip'), sdkmanager: has('sdkmanager'), aapt2: toolPresent('aapt2'), d8: toolPresent('d8'), apksigner: toolPresent('apksigner'), zipalign: toolPresent('zipalign'), androidJar: Boolean(jar) };
const missing = Object.entries(tools).filter(([, present]) => !present).map(([name]) => name);
const requiredTools = ['androidHome', 'java', 'javac', 'keytool', 'zip', 'aapt2', 'd8', 'apksigner', 'zipalign', 'androidJar']; const canBuild = requiredTools.every((name) => tools[name]);
let apkBuilt = false, apkEvidence = {};
if (canBuild) {
  const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT }); if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout).slice(-1500)}`); return r.stdout; };
  rmSync(BUILD, { recursive: true, force: true }); mkdirSync(join(BUILD, 'classes'), { recursive: true }); mkdirSync(join(BUILD, 'dex'), { recursive: true }); mkdirSync(join(ROOT, 'reports', 'builds'), { recursive: true });
  const java = join(PROJECT, 'app/src/main/java/com/shall/controlcenter/lanternmeadows/MainActivity.java');
  run('javac', ['--release', '17', '-classpath', jar, '-d', join(BUILD, 'classes'), java]);
  run(join(buildTools, 'aapt2'), ['compile', '--dir', join(PROJECT, 'app/src/main/res'), '-o', join(BUILD, 'res.zip')]);
  run(join(buildTools, 'aapt2'), ['link', '-o', join(BUILD, 'unsigned.apk'), '-I', jar, '--manifest', join(PROJECT, 'app/src/main/AndroidManifest.xml'), '-A', join(PROJECT, 'app/src/main/assets'), '-R', join(BUILD, 'res.zip'), '--min-sdk-version', '24', '--target-sdk-version', '35', '--version-code', '1', '--version-name', '1.0.0', '--auto-add-overlay']);
  const classDir = join(BUILD, 'classes/com/shall/controlcenter/lanternmeadows'); run(join(buildTools, 'd8'), ['--lib', jar, '--min-api', '24', '--output', join(BUILD, 'dex'), ...readdirSync(classDir).filter((f) => f.endsWith('.class')).map((f) => join(classDir, f))]);
  const z = spawnSync('zip', ['-q', '-j', join(BUILD, 'unsigned.apk'), join(BUILD, 'dex/classes.dex')], { encoding: 'utf8' }); if (z.status !== 0) throw new Error(`zip failed: ${z.stderr}`);
  run(join(buildTools, 'zipalign'), ['-f', '4', join(BUILD, 'unsigned.apk'), join(BUILD, 'aligned.apk')]);
  const keystore = join(BUILD, 'debug.keystore'); spawnSync('keytool', ['-genkeypair', '-keystore', keystore, '-storepass', 'android', '-alias', 'androiddebugkey', '-keypass', 'android', '-dname', 'CN=Android Debug,O=Shall,C=AE', '-keyalg', 'RSA', '-validity', '10000'], { encoding: 'utf8' });
  run(join(buildTools, 'apksigner'), ['sign', '--ks', keystore, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey', '--out', OUT_APK, join(BUILD, 'aligned.apk')]);
  const verify = run(join(buildTools, 'apksigner'), ['verify', '--verbose', OUT_APK]); const badging = run(join(buildTools, 'aapt2'), ['dump', 'badging', OUT_APK]); const permissions = run(join(buildTools, 'aapt2'), ['dump', 'permissions', OUT_APK]); const bytes = readFileSync(OUT_APK); apkBuilt = true;
  apkEvidence = { apkBuilt: true, apkPath: 'reports/builds/LanternMeadows-debug.apk', appIcon: { legacy: '@mipmap/ic_launcher (xxxhdpi approved Vanthor rounded app icon)', adaptive: '@mipmap/ic_launcher v26 XML: @mipmap/ic_launcher_foreground + @mipmap/ic_launcher_monochrome (approved Vanthor adaptive layers) + #141614 Obsidian background' }, apkBytes: bytes.length, apkSha256: sha(bytes), packageId: 'com.shall.controlcenter.lanternmeadows', versionName: '1.0.0', versionCode: 1, minSdk: 24, targetSdk: 35, launchableActivity: /launchable-activity: name='([^']+)'/.exec(badging)?.[1] ?? null, signing: 'debug ad-hoc keystore (not release/store signing)', signatureVerified: /Verifies/.test(verify) && /Verified using v2 scheme \(APK Signature Scheme v2\): true/.test(verify), permissions, hasInternetPermission: /uses-permission:.*android\.permission\.INTERNET/.test(permissions), deviceRun: false, emulatorRun: false };
}
const evidence = { name: 'LanternMeadows Android WebView wrapper', bundleId: 'com.shall.controlcenter.lanternmeadows', version: '1.0.0', status: apkBuilt ? 'debug_apk_built' : missing.length ? 'prepared_toolchain_missing' : 'prepared_not_built', ...apkEvidence, apkBuilt, tools, missingTools: missing, source: 'game/reference/android/LanternMeadows', bundledFiles: ['index.html','game.js','style.css','manifest.webmanifest','sw.js','build-manifest.json','icon.svg','icon-192.png','icon-512.png'], manifestHasInternetPermission: readFileSync(join(PROJECT, 'app/src/main/AndroidManifest.xml'), 'utf8').includes('android.permission.INTERNET'), boundary: apkBuilt ? 'Debug APK built, ad-hoc signed and verified locally. No emulator/device run, release signing, Play submission or device performance claim.' : 'No APK is claimed. Actual build requires Android SDK/build-tools 35 + javac/keytool/zip; no SDK was downloaded by this script.' };
const out = join(PROJECT, 'android-build-evidence.json'); writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n'); console.log(JSON.stringify(evidence, null, 2));
