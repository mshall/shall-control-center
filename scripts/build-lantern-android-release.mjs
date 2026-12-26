// Build and release-sign the offline Android WebView wrapper using an owner-provided
// release keystore stored OUTSIDE the repository. Never creates or prints key material,
// never downloads an SDK, and never claims store submission or a device run.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'game', 'reference', 'android', 'LanternMeadows');
const WWW = join(PROJECT, 'app', 'src', 'main', 'assets', 'www');
const BUILD = join(PROJECT, 'build-release');
const OUT_APK = join(ROOT, 'reports', 'builds', 'LanternMeadows-release.apk');
const OUT_EVIDENCE = join(ROOT, 'reports', 'evidence', 'v6-reference-android-release-2026-12-21.json');
const sha = (b) => createHash('sha256').update(b).digest('hex');

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const envFile = process.env.SHALL_ANDROID_RELEASE_ENV_FILE || join(homedir(), '.shall-control-center', 'android-release.env');
loadEnvFile(envFile);
const keystore = process.env.SHALL_ANDROID_RELEASE_KEYSTORE || '';
const alias = process.env.SHALL_ANDROID_RELEASE_KEY_ALIAS || 'shall-release';
const storePass = process.env.SHALL_ANDROID_RELEASE_STORE_PASSWORD || '';
const keyPass = process.env.SHALL_ANDROID_RELEASE_KEY_PASSWORD || '';
const configured = Boolean(keystore && alias && storePass && keyPass && existsSync(keystore));
if (!configured) {
  console.error('Release signing is not configured. Set SHALL_ANDROID_RELEASE_KEYSTORE, SHALL_ANDROID_RELEASE_KEY_ALIAS, SHALL_ANDROID_RELEASE_STORE_PASSWORD and SHALL_ANDROID_RELEASE_KEY_PASSWORD (or provide SHALL_ANDROID_RELEASE_ENV_FILE). No APK or evidence was written.');
  process.exit(2);
}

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
const tools = { androidHome: Boolean(sdk), java: has('java'), javac: has('javac'), zip: has('zip'), aapt2: toolPresent('aapt2'), d8: toolPresent('d8'), apksigner: toolPresent('apksigner'), zipalign: toolPresent('zipalign'), androidJar: Boolean(jar) };
const missing = Object.entries(tools).filter(([, present]) => !present).map(([name]) => name);
const requiredTools = ['androidHome', 'java', 'javac', 'zip', 'aapt2', 'd8', 'apksigner', 'zipalign', 'androidJar'];
if (!requiredTools.every((name) => tools[name])) {
  console.error(JSON.stringify({ status: 'release_toolchain_missing', missing }));
  process.exit(2);
}
const run = (cmd, args, env = process.env) => { const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, env }); if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout).slice(-1500)}`); return r.stdout; };
rmSync(BUILD, { recursive: true, force: true }); mkdirSync(join(BUILD, 'classes'), { recursive: true }); mkdirSync(join(BUILD, 'dex'), { recursive: true }); mkdirSync(join(ROOT, 'reports', 'builds'), { recursive: true }); mkdirSync(join(ROOT, 'reports', 'evidence'), { recursive: true });
const java = join(PROJECT, 'app/src/main/java/com/shall/controlcenter/lanternmeadows/MainActivity.java');
run('javac', ['--release', '17', '-classpath', jar, '-d', join(BUILD, 'classes'), java]);
run(join(buildTools, 'aapt2'), ['compile', '--dir', join(PROJECT, 'app/src/main/res'), '-o', join(BUILD, 'res.zip')]);
run(join(buildTools, 'aapt2'), ['link', '-o', join(BUILD, 'unsigned.apk'), '-I', jar, '--manifest', join(PROJECT, 'app/src/main/AndroidManifest.xml'), '-A', join(PROJECT, 'app/src/main/assets'), '-R', join(BUILD, 'res.zip'), '--min-sdk-version', '24', '--target-sdk-version', '35', '--version-code', '1', '--version-name', '1.0.0', '--auto-add-overlay']);
const classDir = join(BUILD, 'classes/com/shall/controlcenter/lanternmeadows');
run(join(buildTools, 'd8'), ['--lib', jar, '--min-api', '24', '--output', join(BUILD, 'dex'), ...readdirSync(classDir).filter((f) => f.endsWith('.class')).map((f) => join(classDir, f))]);
const z = spawnSync('zip', ['-q', '-j', join(BUILD, 'unsigned.apk'), join(BUILD, 'dex/classes.dex')], { encoding: 'utf8' }); if (z.status !== 0) throw new Error(`zip failed: ${z.stderr}`);
run(join(buildTools, 'zipalign'), ['-f', '4', join(BUILD, 'unsigned.apk'), join(BUILD, 'aligned.apk')]);
const signEnv = { ...process.env, SHALL_ANDROID_RELEASE_STORE_PASSWORD: storePass, SHALL_ANDROID_RELEASE_KEY_PASSWORD: keyPass };
run(join(buildTools, 'apksigner'), ['sign', '--ks', keystore, '--ks-key-alias', alias, '--ks-pass', 'env:SHALL_ANDROID_RELEASE_STORE_PASSWORD', '--key-pass', 'env:SHALL_ANDROID_RELEASE_KEY_PASSWORD', '--out', OUT_APK, join(BUILD, 'aligned.apk')], signEnv);
const verify = run(join(buildTools, 'apksigner'), ['verify', '--verbose', '--print-certs', OUT_APK]);
const badging = run(join(buildTools, 'aapt2'), ['dump', 'badging', OUT_APK]);
const permissions = run(join(buildTools, 'aapt2'), ['dump', 'permissions', OUT_APK]);
const bytes = readFileSync(OUT_APK);
const certSha256 = /Signer #1 certificate SHA-256 digest: ([0-9a-f]+)/i.exec(verify)?.[1] ?? null;
const evidence = {
  name: 'LanternMeadows Android WebView wrapper — release-signed debug-content APK',
  bundleId: 'com.shall.controlcenter.lanternmeadows', version: '1.0.0',
  status: 'release_apk_built', apkBuilt: true, apkPath: 'reports/builds/LanternMeadows-release.apk',
  apkBytes: bytes.length, apkSha256: sha(bytes), packageId: 'com.shall.controlcenter.lanternmeadows', versionName: '1.0.0', versionCode: 1, minSdk: 24, targetSdk: 35,
  launchableActivity: /launchable-activity: name='([^']+)'/.exec(badging)?.[1] ?? null,
  signing: 'owner-provided release keystore; key material external to repository; not the debug key',
  signerCertificateSha256: certSha256,
  signatureVerified: /Verifies/.test(verify) && /Verified using v2 scheme \(APK Signature Scheme v2\): true/.test(verify) && /Verified using v3 scheme \(APK Signature Scheme v3\): true/.test(verify),
  verificationSchemes: { v1: /Verified using v1 scheme \(JAR signing\): true/.test(verify), v2: /Verified using v2 scheme \(APK Signature Scheme v2\): true/.test(verify), v3: /Verified using v3 scheme \(APK Signature Scheme v3\): true/.test(verify) },
  permissions, hasInternetPermission: /uses-permission:.*android\.permission\.INTERNET/.test(permissions),
  manifestHasInternetPermission: readFileSync(join(PROJECT, 'app/src/main/AndroidManifest.xml'), 'utf8').includes('android.permission.INTERNET'),
  deviceRun: false, emulatorRun: false, storeSubmission: false, monetization: false,
  keystoreLocation: 'external to repository (owner-managed); not committed',
  tools, missingTools: missing, source: 'game/reference/android/LanternMeadows',
  bundledFiles: ['index.html','game.js','style.css','manifest.webmanifest','sw.js','build-manifest.json','icon.svg','icon-192.png','icon-512.png'],
  boundary: 'Release-signed wrapper APK built and signature-verified locally with an owner-provided release key outside the repository. This signs the existing WebView wrapper content; it is not an engine build, Play Store submission, physical-device test, real monetization or paid capacity enablement. Release distribution requires the owner to keep the external keystore backed up and provide Play Console/store metadata in a later release step.'
};
writeFileSync(OUT_EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
writeFileSync(join(PROJECT, 'android-release-build-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ status: evidence.status, apkPath: evidence.apkPath, apkBytes: evidence.apkBytes, apkSha256: evidence.apkSha256, signatureVerified: evidence.signatureVerified, verificationSchemes: evidence.verificationSchemes, signerCertificateSha256: evidence.signerCertificateSha256, hasInternetPermission: evidence.hasInternetPermission }, null, 2));
