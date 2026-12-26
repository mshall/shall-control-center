// Build, validate and release-sign a Play-format Android App Bundle (.aab)
// for the offline WebView wrapper. Uses the owner keystore OUTSIDE the repo,
// existing SDK tools and bundletool; never prints key material or downloads tools.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'game', 'reference', 'android', 'LanternMeadows');
const BUILD = join(PROJECT, 'build-aab');
const OUT_AAB = join(ROOT, 'reports', 'builds', 'LanternMeadows-release.aab');
const OUT_EVIDENCE = join(ROOT, 'reports', 'evidence', 'v6-reference-android-aab-2026-12-21.json');
const sha = (b) => createHash('sha256').update(b).digest('hex');
function loadEnvFile(path) { if (!existsSync(path)) return; for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; } }
loadEnvFile(process.env.SHALL_ANDROID_RELEASE_ENV_FILE || join(homedir(), '.shall-control-center', 'android-release.env'));
const keystore = process.env.SHALL_ANDROID_RELEASE_KEYSTORE || ''; const alias = process.env.SHALL_ANDROID_RELEASE_KEY_ALIAS || 'shall-release';
const storePass = process.env.SHALL_ANDROID_RELEASE_STORE_PASSWORD || ''; const keyPass = process.env.SHALL_ANDROID_RELEASE_KEY_PASSWORD || '';
if (!(keystore && storePass && keyPass && existsSync(keystore))) { console.error('Release signing is not configured (keystore/alias/passwords). No AAB written.'); process.exit(2); }
const bundletool = process.env.BUNDLETOOL_JAR || join(homedir(), '.shall-control-center', 'tools', 'bundletool-all-1.18.1.jar');
if (!existsSync(bundletool)) { console.error('bundletool jar not found at ' + bundletool + '; set BUNDLETOOL_JAR. No AAB written.'); process.exit(2); }
const brewPrefix = spawnSync('brew', ['--prefix'], { encoding: 'utf8' }).stdout.trim();
const sdkCandidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, brewPrefix ? join(brewPrefix, 'share', 'android-commandlinetools') : null].filter(Boolean);
const sdk = sdkCandidates.find((dir) => existsSync(join(dir, 'platforms', 'android-35', 'android.jar'))) ?? sdkCandidates.find((dir) => existsSync(dir)) ?? null;
const buildTools = sdk ? join(sdk, 'build-tools', '35.0.0') : null; const jar = sdk ? join(sdk, 'platforms', 'android-35', 'android.jar') : null;
const has = (cmd) => spawnSync('bash', ['-lc', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const tools = { androidHome: Boolean(sdk), java: has('java'), javac: has('javac'), zip: has('zip'), unzip: has('unzip'), jarsigner: has('jarsigner'), aapt2: Boolean(buildTools && existsSync(join(buildTools, 'aapt2'))), d8: Boolean(buildTools && existsSync(join(buildTools, 'd8'))), androidJar: Boolean(jar) };
const required = ['androidHome', 'java', 'javac', 'zip', 'unzip', 'jarsigner', 'aapt2', 'd8', 'androidJar']; const missing = Object.entries(tools).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) { console.error(JSON.stringify({ status: 'aab_toolchain_missing', missing })); process.exit(2); }
const run = (cmd, args, env = process.env) => { const r = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, env, maxBuffer: 64 * 1024 * 1024 }); if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.stdout).slice(-2000)}`); return r.stdout; };
for (const file of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js', 'build-manifest.json']) cpSync(join(ROOT, 'game/reference/dist', file), join(PROJECT, 'app/src/main/assets/www', file));
cpSync(join(ROOT, 'brand/vanthor/app-icons/svg/vanthor-app-icon-dark.svg'), join(PROJECT, 'app/src/main/assets/www/icon.svg'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/pwa/icon-192.png'), join(PROJECT, 'app/src/main/assets/www/icon-192.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/pwa/icon-512.png'), join(PROJECT, 'app/src/main/assets/www/icon-512.png'));
mkdirSync(join(PROJECT, 'app/src/main/res/drawable'), { recursive: true }); mkdirSync(join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi'), { recursive: true });
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_foreground.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'));
cpSync(join(ROOT, 'brand/vanthor/app-icons/android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png'), join(PROJECT, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher_monochrome.png'));
rmSync(BUILD, { recursive: true, force: true }); for (const d of ['classes', 'dex', 'proto', 'module']) mkdirSync(join(BUILD, d), { recursive: true }); mkdirSync(join(ROOT, 'reports', 'builds'), { recursive: true });
const java = join(PROJECT, 'app/src/main/java/com/shall/controlcenter/lanternmeadows/MainActivity.java');
run('javac', ['--release', '17', '-classpath', jar, '-d', join(BUILD, 'classes'), java]);
run(join(buildTools, 'aapt2'), ['compile', '--dir', join(PROJECT, 'app/src/main/res'), '-o', join(BUILD, 'res.zip')]);
run(join(buildTools, 'aapt2'), ['link', '--proto-format', '-o', join(BUILD, 'proto.apk'), '-I', jar, '--manifest', join(PROJECT, 'app/src/main/AndroidManifest.xml'), '-A', join(PROJECT, 'app/src/main/assets'), '-R', join(BUILD, 'res.zip'), '--min-sdk-version', '24', '--target-sdk-version', '35', '--version-code', '1', '--version-name', '1.0.0', '--auto-add-overlay']);
const classDir = join(BUILD, 'classes/com/shall/controlcenter/lanternmeadows'); run(join(buildTools, 'd8'), ['--lib', jar, '--min-api', '24', '--output', join(BUILD, 'dex'), ...readdirSync(classDir).filter((f) => f.endsWith('.class')).map((f) => join(classDir, f))]);
run('unzip', ['-q', join(BUILD, 'proto.apk'), '-d', join(BUILD, 'module')]);
if (!existsSync(join(BUILD, 'module', 'AndroidManifest.xml')) || !existsSync(join(BUILD, 'module', 'resources.pb'))) throw new Error('aapt2 proto output missing root AndroidManifest.xml or resources.pb');
mkdirSync(join(BUILD, 'module', 'manifest'), { recursive: true }); renameSync(join(BUILD, 'module', 'AndroidManifest.xml'), join(BUILD, 'module', 'manifest', 'AndroidManifest.xml'));
mkdirSync(join(BUILD, 'module', 'dex'), { recursive: true }); cpSync(join(BUILD, 'dex', 'classes.dex'), join(BUILD, 'module', 'dex', 'classes.dex'));
const moduleZip = join(BUILD, 'base.zip');
const zres = spawnSync('zip', ['-q', '-r', moduleZip, '.'], { cwd: join(BUILD, 'module'), encoding: 'utf8' });
if (zres.status !== 0) throw new Error('zip module failed: ' + (zres.stderr || zres.stdout).slice(-1000));
run('java', ['-jar', bundletool, 'build-bundle', '--modules=' + moduleZip, '--output=' + OUT_AAB]);
run('java', ['-jar', bundletool, 'validate', '--bundle=' + OUT_AAB]);
const signEnv = { ...process.env, SHALL_ANDROID_RELEASE_STORE_PASSWORD: storePass, SHALL_ANDROID_RELEASE_KEY_PASSWORD: keyPass };
run('jarsigner', ['-keystore', keystore, '-storepass:env', 'SHALL_ANDROID_RELEASE_STORE_PASSWORD', '-keypass:env', 'SHALL_ANDROID_RELEASE_KEY_PASSWORD', '-sigalg', 'SHA256withRSA', '-digestalg', 'SHA-256', OUT_AAB, alias], signEnv);
const verify = run('jarsigner', ['-verify', '-verbose', '-certs', OUT_AAB]);
const keytool = run('keytool', ['-list', '-v', '-keystore', keystore, '-storepass:env', 'SHALL_ANDROID_RELEASE_STORE_PASSWORD', '-alias', alias], signEnv);
const certSha = (/SHA256:\s*([0-9A-F:]+)/i.exec(keytool)?.[1] ?? '').replace(/:/g, '').toLowerCase();
const bytes = readFileSync(OUT_AAB);
const evidence = { name: 'LanternMeadows Android WebView wrapper — signed Play-format App Bundle', bundleId: 'com.shall.controlcenter.lanternmeadows', status: 'release_aab_built_signed', aabBuilt: true, aabPath: 'reports/builds/LanternMeadows-release.aab', aabBytes: bytes.length, aabSha256: sha(bytes), packageId: 'com.shall.controlcenter.lanternmeadows', versionName: '1.0.0', versionCode: 1, minSdk: 24, targetSdk: 35, signing: 'owner-provided release keystore; key material external to repository; not the debug key', signerCertificateSha256: certSha, jarsignerVerified: /jar verified\./.test(verify), bundletoolValidated: true, bundletoolVersion: '1.18.1', storeSubmission: false, playConsoleUploaded: false, deviceRun: false, monetization: false, keystoreLocation: 'external to repository (owner-managed); not committed', tools, missingTools: missing, boundary: 'Signed Play-format .aab built locally and validated with bundletool 1.18.1 + jarsigner. This packages the existing offline WebView wrapper; it is not an engine build, Play Console upload/review, physical-device run or monetization. Store submission still requires Play Console account/app listing/privacy/review.' };
writeFileSync(OUT_EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
writeFileSync(join(PROJECT, 'android-release-aab-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ status: evidence.status, aabPath: evidence.aabPath, aabBytes: evidence.aabBytes, aabSha256: evidence.aabSha256, jarsignerVerified: evidence.jarsignerVerified, bundletoolValidated: evidence.bundletoolValidated, signerCertificateSha256: evidence.signerCertificateSha256 }, null, 2));
