// V6.4 — staging macOS package + DMG workflow tests.
//
// Static channel-plan tests run everywhere. The end-to-end packaging test is
// macOS-only (needs swiftc + hdiutil + codesign) and builds a Development
// staging app in a temp directory, starts its runtime with the BUNDLED Node
// (PATH has no node), checks the health/brand identity on a free loopback port
// and stops it again. It never starts anything on 3995/3996 and never writes an
// Application Support profile outside the test's temp HOME.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHANNELS, buildLauncher, channelInfoPlist, channelPlan, hostSourceTransform, runtimeSourceVersion, serialisePlist,
} from '../../../scripts/v64-package-helpers.mjs';
import { verifyHelpPayloadDirectory } from '../../../scripts/build-help-bundle.mjs';
import {
  collectReleaseProvenanceObservations, mapReleaseProvenanceInput,
} from '../src/releaseProvenanceAdapter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PACKAGE_SCRIPT = join(REPO, 'scripts/package-macos-dmg.sh');
const HELPER_SCRIPT = join(REPO, 'scripts/v64-package-helpers.mjs');
const SWIFT_SOURCE = join(REPO, 'packaging/macos/native/ShallHost.swift');
const MAC_ONLY = process.platform === 'darwin' ? false : 'macOS-only packaging test';
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const RESERVED_PORTS = new Set([3985, 3995, 3996, 64810]);
const RUNTIME_VERSION = runtimeSourceVersion();

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha256File = (file) => sha256(readFileSync(file));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 60_000,
    cwd: options.cwd,
    env: options.env,
  });
  if (result.error) throw result.error;
  return result;
}

function parseShellConfig(text) {
  const values = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    assert.ok(equals > 0, `config line without key: ${rawLine}`);
    const key = line.slice(0, equals);
    let rest = line.slice(equals + 1);
    let value = '';
    let index = 0;
    while (index < rest.length) {
      const char = rest[index];
      if (char === "'") {
        const end = rest.indexOf("'", index + 1);
        assert.notEqual(end, -1, `unterminated quote in ${key}`);
        value += rest.slice(index + 1, end);
        index = end + 1;
      } else if (char === '\\') {
        value += rest[index + 1];
        index += 2;
      } else {
        value += char;
        index += 1;
      }
    }
    values[key] = value;
  }
  return values;
}

function plistRaw(plistPath, key) {
  const result = run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath]);
  assert.equal(result.status, 0, `plutil -extract ${key} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function findFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.unref();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => (RESERVED_PORTS.has(port) ? findFreePort().then(resolvePromise, rejectPromise) : resolvePromise(port)));
    });
  });
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// ---------------------------------------------------------------------------
// Cross-platform contract tests
// ---------------------------------------------------------------------------

test('V6.4 channel plan separates Stable and Development identity, profile, port and metadata', () => {
  const stable = channelPlan('stable');
  const development = channelPlan('development');

  assert.equal(stable.bundleId, 'com.shall.controlcenter.personal');
  assert.equal(development.bundleId, 'com.shall.controlcenter.dev');
  assert.equal(stable.appName, 'Vanthor');
  assert.equal(development.appName, 'Vanthor Dev');
  assert.equal(stable.windowTitle, stable.appName);
  assert.equal(development.windowTitle, development.appName);
  assert.equal(stable.profileName, 'shall-control-center');
  assert.equal(development.profileName, 'shall-control-center-dev');
  assert.equal(stable.port, 3995);
  assert.equal(development.port, 3996);
  assert.equal(stable.hostLogDirName, 'Shall Control Center');
  assert.equal(development.hostLogDirName, 'Shall Control Center Dev');
  assert.equal(stable.appFileName, 'Vanthor.app');
  assert.equal(development.appFileName, 'Vanthor Dev.app');
  // Legacy installed filenames stay declared as migration aliases only; new
  // packages never emit them and stable inside identifiers are not renamed.
  assert.equal(stable.legacyAppFileName, 'Shall Control Center.app');
  assert.equal(development.legacyAppFileName, 'Shall Control Center Dev.app');
  assert.equal(stable.bundleId, 'com.shall.controlcenter.personal');
  assert.equal(development.bundleId, 'com.shall.controlcenter.dev');
  assert.equal(stable.dmgFileName, `Vanthor-${RUNTIME_VERSION}.dmg`);
  assert.equal(development.dmgFileName, `Vanthor-Dev-${RUNTIME_VERSION}.dmg`);
  assert.equal(stable.version, RUNTIME_VERSION);
  assert.equal(development.version, RUNTIME_VERSION);
  assert.notEqual(stable.volumeName, development.volumeName);
  assert.notEqual(stable.bundleId, development.bundleId);
  assert.notEqual(stable.profileName, development.profileName);
  assert.notEqual(stable.port, development.port);
  assert.equal(stable.dmgBaseName.includes('Dev'), false);

  const custom = channelPlan('development', { version: RUNTIME_VERSION, build: 640, port: '41234' });
  assert.equal(custom.version, RUNTIME_VERSION);
  assert.equal(custom.build, '640');
  assert.equal(custom.port, 41234);
  assert.equal(custom.dmgFileName, `Vanthor-Dev-${RUNTIME_VERSION}.dmg`);
  const mismatchedVersion = RUNTIME_VERSION === '9.9.9' ? '8.8.8' : '9.9.9';
  assert.throws(
    () => channelPlan('development', { version: mismatchedVersion }),
    new RegExp(`does not match the runtime source version ${RUNTIME_VERSION.replaceAll('.', '\\.')}`),
  );
  assert.throws(() => channelPlan('nightly'), /unknown channel/);
  assert.throws(() => channelPlan('stable', { port: '0' }), /--port/);
  assert.throws(() => channelPlan('stable', { port: '70000' }), /--port/);
  assert.throws(() => channelPlan('stable', { version: 'nope' }), /--version/);
});

test('V6.4 package scripts are staging-only, ad-hoc only, and build the DMG with hdiutil', () => {
  const script = readFileSync(PACKAGE_SCRIPT, 'utf8');
  const helper = readFileSync(HELPER_SCRIPT, 'utf8');
  const both = `${script}\n${helper}`;

  // Temp-by-default output (never an implicit /Applications target).
  assert.match(script, /mktemp -d "\$\{TMPDIR:-\/tmp\}\/shall-v64-dmg-\$\{CHANNEL\}\.XXXXXX"/);
  assert.match(script, /output directory is not empty \(refusing to overwrite\)/);
  assert.match(script, /-format UDZO/);
  assert.match(script, /hdiutil verify/);
  assert.match(script, /hdiutil attach -nobrowse -noautoopen -readonly -mountpoint/);
  assert.match(script, /ln -s \/Applications "\$DMG_ROOT\/Applications"/);
  assert.match(script, /readlink "\$MOUNT_DIR\/Applications"\)" = "\/Applications"/);
  assert.match(script, /--dmg-mount-verified/);

  // Ad-hoc signing only: no paid identity, no notarization claim.
  assert.match(helper, /'--force', '--timestamp=none', '--sign', '-'/);
  assert.match(helper, /mode: 'ad-hoc', developerId: false, notarized: false/);
  assert.match(helper, /NOT Developer ID signed and NOT notarized/);
  assert.doesNotMatch(both, /--options\s+runtime/);
  assert.doesNotMatch(both, /notarytool|stapler|Developer ID Application:/);
  assert.match(script, /Signing: ad-hoc only/);
  assert.match(helper, /stagingOnly: true/);

  // Every staged file is hashed, and the DMG is hashed too.
  assert.match(helper, /files\.push\(\{ path: rel, size: stats\.size, sha256: sha256File\(absolute\) \}\)/);
  assert.match(helper, /dmg = \{ file: .*size: .*sha256: sha256File\(dmgPath\) \}/);
  assert.match(script, /--verify/);
  assert.match(helper, /verifyManifest/);

  // Bytecode checks for both scripts and the generated launcher templates.
  if (existsSync('/bin/bash')) {
    assert.equal(run('/bin/bash', ['-n', PACKAGE_SCRIPT]).status, 0, 'package-macos-dmg.sh must pass bash -n');
  }
  assert.equal(run(process.execPath, ['--check', HELPER_SCRIPT]).status, 0, 'helpers must parse');
});

test('V6.4 Development transformation changes host brand/lifecycle identity; Stable source is untouched', () => {
  const source = readFileSync(SWIFT_SOURCE, 'utf8');
  const stable = channelPlan('stable');
  const development = channelPlan('development');

  const stableTransform = hostSourceTransform(source, stable);
  assert.equal(stableTransform.transform, 'identity');
  assert.equal(stableTransform.replaced, 0);
  assert.equal(stableTransform.text, source);

  const devTransform = hostSourceTransform(source, development);
  assert.equal(devTransform.transform, 'development-app-name');
  assert.ok(devTransform.replaced >= 10, 'the whole host identity surface is renamed, not only the window title');
  for (const expected of [
    'window.title = "Vanthor Dev"',
    'NSMenu(title: "Vanthor Dev")',
    'withTitle: "About Vanthor Dev"',
    'withTitle: "Hide Vanthor Dev"',
    'withTitle: "Quit Vanthor Dev"',
    'appendingPathComponent("Library/Logs/Shall Control Center Dev", isDirectory: true)',
    '"Vanthor", "Vanthor Dev", "Vanthor Beta",',
    'Self.acceptedHealthAppNames.contains(appName)',
  ]) {
    assert.ok(devTransform.text.includes(expected), `missing Development host line: ${expected}`);
  }
  assert.ok(!devTransform.text.includes('Vanthor Dev Dev'), 'health allowlist must not be rewritten twice');
  assert.ok(devTransform.text.includes('"Vanthor", "Vanthor Dev", "Vanthor Beta",'), 'canonical health allowlist stays intact');
  assert.throws(
    () => hostSourceTransform('window.title = "Vanthor"', development),
    /refusing an under-patched Development host/,
  );
});

test('V6.4 channel plist and launcher metadata differ per channel without touching the built host identity', () => {
  const built = {
    CFBundleIdentifier: 'com.shall.controlcenter.personal',
    CFBundleDisplayName: 'Vanthor',
    CFBundleName: 'Vanthor',
    CFBundleExecutable: 'ShallHost',
    CFBundleShortVersionString: '3.1.0',
    CFBundleVersion: '301',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundlePackageType: 'APPL',
    LSUIElement: false,
  };
  const frozenBuilt = JSON.stringify(built);

  const stablePlan = channelPlan('stable');
  const devPlan = channelPlan('development');
  const stableInfo = channelInfoPlist({ builtPlist: built, plan: stablePlan, nodeVersion: 'v24.15.0' });
  const devInfo = channelInfoPlist({ builtPlist: built, plan: devPlan, nodeVersion: 'v24.15.0' });
  assert.equal(JSON.stringify(built), frozenBuilt, 'channelInfoPlist must not mutate the built plist input');

  assert.equal(stableInfo.CFBundleIdentifier, 'com.shall.controlcenter.personal');
  assert.equal(devInfo.CFBundleIdentifier, 'com.shall.controlcenter.dev');
  assert.equal(stableInfo.CFBundleDisplayName, 'Vanthor');
  assert.equal(devInfo.CFBundleDisplayName, 'Vanthor Dev');
  assert.equal(stableInfo.CFBundleName, 'Vanthor');
  assert.equal(devInfo.CFBundleName, 'Vanthor Dev');
  assert.equal(stableInfo.CFBundleExecutable, 'Shall');
  assert.equal(devInfo.CFBundleExecutable, 'Shall');
  assert.equal(stableInfo.CFBundleShortVersionString, RUNTIME_VERSION);
  assert.equal(devInfo.CFBundleShortVersionString, RUNTIME_VERSION);
  assert.equal(stableInfo.CFBundleVersion, '301');
  assert.equal(devInfo.CFBundleVersion, '301');
  assert.equal(stableInfo.ShallChannel, 'stable');
  assert.equal(devInfo.ShallChannel, 'development');
  assert.equal(stableInfo.ShallProfileName, 'shall-control-center');
  assert.equal(devInfo.ShallProfileName, 'shall-control-center-dev');
  assert.equal(stableInfo.ShallDefaultPort, 3995);
  assert.equal(devInfo.ShallDefaultPort, 3996);
  assert.equal(stableInfo.ShallBundledNodeVersion, 'v24.15.0');
  assert.equal(stableInfo.CFBundlePackageType, 'APPL');

  const devXml = serialisePlist(devInfo);
  assert.match(devXml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
  assert.match(devXml, /<key>CFBundleIdentifier<\/key>\n\s*<string>com\.shall\.controlcenter\.dev<\/string>/);
  assert.match(devXml, /<key>ShallDefaultPort<\/key>\n\s*<integer>3996<\/integer>/);
  assert.match(devXml, /<key>LSUIElement<\/key>\n\s*<false\/>/);
  assert.ok(!devXml.includes('com.shall.controlcenter.personal'));

  const stableLauncher = buildLauncher(stablePlan);
  const devLauncher = buildLauncher(devPlan);
  assert.ok(stableLauncher.includes("CHANNEL='stable'"));
  assert.ok(stableLauncher.includes("APP_NAME='Vanthor'"));
  assert.ok(stableLauncher.includes("PROFILE_NAME='shall-control-center'"));
  assert.ok(stableLauncher.includes("DEFAULT_PORT='3995'"));
  assert.ok(devLauncher.includes("CHANNEL='development'"));
  assert.ok(devLauncher.includes("APP_NAME='Vanthor Dev'"));
  assert.ok(devLauncher.includes("PROFILE_NAME='shall-control-center-dev'"));
  assert.ok(devLauncher.includes("DEFAULT_PORT='3996'"));
  assert.ok(devLauncher.includes('exec "$HOST_BIN" --config "$CONFIG_PATH" "$@"'));
  assert.ok(devLauncher.includes('STATE_DIR="$HOME/Library/Application Support/$PROFILE_NAME"'));
  assert.ok(!devLauncher.includes(REPO));
  assert.ok(!devLauncher.includes('/Users/'));
  // The launcher never evaluates the config: values are quoted data for the Swift parser.
  assert.ok(!devLauncher.includes('source "$CONFIG_PATH"'));
  assert.ok(!devLauncher.includes('. "$CONFIG_PATH"'));
  if (existsSync('/bin/bash')) {
    const tmp = mkdtempSync(join(tmpdir(), 'shall-v64-launcher-'));
    try {
      const file = join(tmp, 'Shall');
      writeFileSync(file, devLauncher, { mode: 0o755 });
      const syntax = run('/bin/bash', ['-n', file]);
      assert.equal(syntax.status, 0, `generated launcher must pass bash -n: ${syntax.stderr}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  assert.ok(JSON.stringify(CHANNELS.stable).includes('com.shall.controlcenter.personal'));
});

// ---------------------------------------------------------------------------
// Full macOS end-to-end packaging test
// ---------------------------------------------------------------------------

function spawnPackager(args, extraEnv = {}) {
  return run('/bin/bash', [PACKAGE_SCRIPT, ...args], {
    timeout: 580_000,
    env: { ...process.env, ...extraEnv },
  });
}

test('V6.4 Development app + DMG builds in temp, starts via bundled Node on an isolated port, and stops', {
  skip: MAC_ONLY,
  timeout: 600_000,
}, async (t) => {
  if (run('xcrun', ['--find', 'swiftc']).status !== 0) {
    t.skip('swiftc is not available (Xcode Command Line Tools required)');
    return;
  }
  if (run('npm', ['--version']).status !== 0) {
    t.skip('npm is not available for the lockfile-pinned dependency install');
    return;
  }

  const base = mkdtempSync(join(tmpdir(), 'shall-v64-package-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const outputDir = join(base, 'out');
  const port = await findFreePort();
  const development = channelPlan('development', { port: String(port) });

  // ---- build ----
  const build = spawnPackager([
    '--channel', 'development',
    '--output', outputDir,
    '--port', String(port),
    '--node', process.execPath,
  ]);
  assert.equal(build.status, 0, `packaging failed:\nstdout:\n${build.stdout}\nstderr:\n${build.stderr}`);

  const app = join(outputDir, development.appFileName);
  const dmg = join(outputDir, development.dmgFileName);
  const manifestPath = join(outputDir, 'package-manifest.json');
  assert.ok(existsSync(app), 'staged app missing');
  assert.ok(existsSync(dmg), 'DMG missing');
  assert.ok(existsSync(manifestPath), 'manifest missing');
  assert.match(build.stdout, /DMG SHA-256: [0-9a-f]{64}/);
  assert.match(build.stdout, /ad-hoc only/);
  assert.match(build.stdout, /not notarized/);
  assert.match(build.stdout, /Staging artifact only/);

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const packageInfo = JSON.parse(readFileSync(join(app, 'Contents/Resources/package-info.json'), 'utf8'));
  const packagedPackageJson = JSON.parse(readFileSync(join(app, 'Contents/Resources/runtime/package.json'), 'utf8'));
  assert.equal(packageInfo.version, manifest.version, 'package-info.json version must equal package-manifest.json version');
  assert.equal(packagedPackageJson.version, manifest.version, 'bundled runtime package.json version must equal package-manifest.json version');
  assert.equal(manifest.version, RUNTIME_VERSION, 'default package metadata must equal the runtime source version');
  assert.equal(manifest.channel, 'development');
  assert.equal(manifest.appName, 'Vanthor Dev');
  assert.equal(manifest.bundleId, 'com.shall.controlcenter.dev');
  assert.equal(manifest.port, port);
  assert.equal(manifest.profileName, 'shall-control-center-dev');
  assert.equal(manifest.version, RUNTIME_VERSION);
  assert.equal(manifest.build, '301');
  assert.equal(manifest.stagingOnly, true);
  assert.deepEqual(manifest.signing, { mode: 'ad-hoc', developerId: false, notarized: false });
  assert.equal(manifest.app.directory, development.appFileName);
  assert.ok(manifest.app.fileCount > 800, `expected a bundled runtime, got ${manifest.app.fileCount} files`);
  assert.ok(manifest.app.totalBytes > 200_000_000, 'the bundled Node runtime should be accounted for');
  assert.equal(manifest.dmg.file, development.dmgFileName);
  assert.equal(manifest.dmg.size, statSync(dmg).size);
  assert.equal(manifest.dmg.sha256, sha256File(dmg));
  assert.equal(manifest.verification.plistLint, true);
  assert.equal(manifest.verification.codesignVerified, true);
  assert.equal(manifest.verification.dmgHdiutilVerify, true);
  assert.equal(manifest.verification.dmgAttachCheck, true);
  assert.equal(manifest.verification.bundleId, 'com.shall.controlcenter.dev');
  assert.deepEqual(manifest.verification.structureMissing, []);
  assert.equal(manifest.verification.noPersonalData, true);
  assert.equal(manifest.verification.helpBundle, true);
  assert.equal(manifest.help.schema, 'shall.help.package.v1');
  assert.equal(manifest.help.bundle.schema, 'shall.help.bundle.v1');
  assert.equal(manifest.help.review.reviewed, false);
  assert.equal(manifest.help.review.pendingReview, 18);
  assert.equal(manifest.help.validation.ok, true);
  assert.equal(manifest.help.validation.warnings, 20);
  assert.equal(manifest.help.validation.releaseReady, false);
  assert.equal(manifest.help.static.pages.length, 2);
  const helpCheck = verifyHelpPayloadDirectory(join(app, 'Contents/Resources/runtime'), { expected: manifest.help });
  assert.deepEqual(helpCheck.problems, [], 'the packaged help payload must verify against the manifest help block');
  assert.equal(manifest.verification.helpReviewStoreTemplate, true);
  assert.equal(manifest.reviewStoreTemplate.relativePath, 'docs/help/review/help-review-state.v1.json');
  assert.equal(manifest.reviewStoreTemplate.sha256, sha256File(join(REPO, 'docs/help/review/help-review-state.v1.json')));
  assert.equal(manifest.reviewStoreTemplate.decidedArticles, 0);
  assert.equal(manifest.reviewStoreTemplate.criticalPending, 18);
  assert.equal(manifest.reviewStoreTemplate.events, 0);
  assert.equal(typeof manifest.source.trackedDirty, 'boolean', 'manifest records whether tracked files were dirty at build time');
  assert.ok(/^[0-9a-f]{40}$/.test(manifest.source.commit || ''), 'manifest records the source commit');

  // ---- manifest completeness: runtime source, deps, brand, editor, game, migrations ----
  const filePaths = new Set(manifest.app.files.map((entry) => entry.path));
  const linkPaths = new Map(manifest.app.symlinks.map((entry) => [entry.path, entry.target]));
  const runtimePrefix = 'Contents/Resources/runtime/';
  for (const requiredPath of [
    'Contents/Info.plist',
    'Contents/MacOS/Shall',
    'Contents/MacOS/ShallHost',
    'Contents/Helpers/node',
    'Contents/Resources/Shall.icns',
    'Contents/Resources/package-info.json',
    'Contents/Resources/PACKAGE-NOTICE.md',
    `${runtimePrefix}package.json`,
    `${runtimePrefix}package-lock.json`,
    `${runtimePrefix}scripts/shall.mjs`,
    `${runtimePrefix}apps/local-runtime/src/server.js`,
    `${runtimePrefix}apps/local-runtime/src/app.js`,
    `${runtimePrefix}apps/local-runtime/src/brand.js`,
    `${runtimePrefix}apps/local-runtime/src/editor/prompt-editor-core.js`,
    `${runtimePrefix}brand/shall-53B/manifest.json`,
    `${runtimePrefix}brand/shall-53B/shall-logo.js`,
    `${runtimePrefix}brand/shall-53B/derivatives/macos/Shall.icns`,
    `${runtimePrefix}game/reference/dist/index.html`,
    `${runtimePrefix}game/reference/dist/build-manifest.json`,
    `${runtimePrefix}assets/fonts/NotoSansArabic-Regular.ttf`,
    `${runtimePrefix}assets/fonts/NotoSansArabic-OFL.txt`,
    `${runtimePrefix}node_modules/hono/package.json`,
    `${runtimePrefix}node_modules/@hono/node-server/package.json`,
    `${runtimePrefix}packages/shall-store/package.json`,
    `${runtimePrefix}packages/shall-router/package.json`,
    `${runtimePrefix}packages/shall-store/migrations/0001_init.sql`,
    `${runtimePrefix}docs/help/shall-help.v1.json`,
    `${runtimePrefix}docs/help/review/help-review-state.v1.json`,
    `${runtimePrefix}help/help-package.json`,
    `${runtimePrefix}help/help-bundle.json`,
    `${runtimePrefix}help/static/manifest.json`,
    `${runtimePrefix}help/static/en/index.html`,
    `${runtimePrefix}help/static/ar/index.html`,
  ]) {
    assert.ok(filePaths.has(requiredPath), `bundled payload is missing ${requiredPath}`);
  }
  assert.ok(manifest.app.files.filter((entry) => entry.path.startsWith(`${runtimePrefix}packages/shall-store/migrations/`)).length >= 50);
  assert.ok(linkPaths.has(`${runtimePrefix}node_modules/@shall/shall-router`), 'workspace package symlink must be shipped');
  assert.equal(linkPaths.get(`${runtimePrefix}node_modules/@shall/shall-router`), '../../packages/shall-router');
  assert.equal(linkPaths.get(`${runtimePrefix}node_modules/@shall/shall-product`), '../../packages/shall-product');

  // No source-checkout reference or personal data in the runtime config/payload.
  for (const path of [...filePaths, ...linkPaths.keys()]) {
    assert.ok(!/(^|\/)(runtime-config|cli-profile-config|brand\.json)$/.test(path), `baked profile shipped: ${path}`);
    assert.ok(!/(^|\/)(apps|packages)\/[^/]+\/(test|tests)\//.test(path), `workspace tests shipped: ${path}`);
    assert.ok(!/(^|\/)\.env(\..*)?$|\.sqlite\d?$|\.db(-wal|-shm)?$|\.pem$|\/\.git\//.test(path), `secret-like payload: ${path}`);
  }
  assert.ok(!manifest.app.files.some((entry) => entry.path.includes('runtime-config')), 'runtime-config must be generated per user, not shipped');
  for (const entry of manifest.app.files) {
    assert.ok(!entry.path.includes('..'), `manifest path escapes app: ${entry.path}`);
    assert.ok(/^[0-9a-f]{64}$/.test(entry.sha256), `file entry without sha256: ${entry.path}`);
  }

  // ---- Info.plist + signature + bundled payload sanity ----
  const plistPath = join(app, 'Contents/Info.plist');
  assert.equal(plistRaw(plistPath, 'CFBundleIdentifier'), 'com.shall.controlcenter.dev');
  assert.equal(plistRaw(plistPath, 'CFBundleDisplayName'), 'Vanthor Dev');
  assert.equal(plistRaw(plistPath, 'CFBundleName'), 'Vanthor Dev');
  assert.equal(plistRaw(plistPath, 'CFBundleExecutable'), 'Shall');
  assert.equal(plistRaw(plistPath, 'CFBundleShortVersionString'), manifest.version);
  assert.equal(plistRaw(plistPath, 'CFBundleVersion'), '301');
  assert.equal(plistRaw(plistPath, 'ShallChannel'), 'development');
  assert.equal(plistRaw(plistPath, 'ShallProfileName'), 'shall-control-center-dev');
  assert.equal(plistRaw(plistPath, 'ShallDefaultPort'), String(port));
  assert.equal(plistRaw(plistPath, 'ShallBundledNodeVersion'), manifest.node.version);
  assert.equal(existsSync(join(app, 'Contents/Resources/runtime-config')), false);
  assert.equal(existsSync(join(app, 'Contents/Resources/cli-profile-config')), false);

  const codesign = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  assert.equal(codesign.status, 0, `codesign verify failed: ${codesign.stderr}`);
  const signInfo = run('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  assert.match(signInfo.stderr, /Signature=adhoc/);
  assert.match(signInfo.stderr, /TeamIdentifier=not set/);
  assert.match(signInfo.stderr, /Identifier=com\.shall\.controlcenter\.dev/);

  const bundledNode = join(app, 'Contents/Helpers/node');
  const bundledRuntime = join(app, 'Contents/Resources/runtime');
  const realNode = realpathSync(bundledNode);
  const realRuntime = realpathSync(bundledRuntime);
  const realBundle = realpathSync(app);
  assert.equal(sha256File(bundledNode), manifest.node.sha256);
  const nodeVersion = run(bundledNode, ['--version'], { env: { HOME: base, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8' } });
  assert.equal(nodeVersion.status, 0, `bundled node failed to run: ${nodeVersion.stderr}`);
  assert.equal(nodeVersion.stdout.trim(), manifest.node.version);
  const noNode = run('/usr/bin/env', ['node', '--version'], { env: { HOME: base, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8' } });
  assert.notEqual(noNode.status, 0, 'the isolated PATH must not expose a system node');
  assert.ok(!realNode.startsWith(`${REPO}${sep}`), 'bundled node must not be the checkout/system node path');

  const devBrand = readFileSync(join(bundledRuntime, 'apps/local-runtime/src/brand.js'), 'utf8');
  assert.match(devBrand, /appName: 'Vanthor Dev',/);
  const devCli = readFileSync(join(bundledRuntime, 'scripts/shall.mjs'), 'utf8');
  assert.ok(devCli.includes("body.app !== 'Vanthor Dev'"));

  // ---- launcher writes a per-user profile with bundle-relative absolute paths ----
  const home = join(base, 'home');
  mkdirSync(home, { recursive: true });
  const isolatedEnv = { HOME: home, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8', TMPDIR: base };
  const launcher = join(app, 'Contents/MacOS/Shall');

  const printed = run(launcher, ['--print-config'], { env: isolatedEnv });
  assert.equal(printed.status, 0, `launcher --print-config failed: ${printed.stderr}`);
  const configPath = printed.stdout.trim();
  const stateDir = join(home, 'Library', 'Application Support', 'shall-control-center-dev');
  assert.equal(configPath, join(stateDir, 'runtime-config'));
  assert.ok(existsSync(configPath));
  const configText = readFileSync(configPath, 'utf8');
  const config = parseShellConfig(configText);
  assert.equal(realpathSync(config.SHALL_ROOT), realRuntime);
  assert.equal(realpathSync(config.SHALL_NODE_BIN), realNode);
  assert.equal(config.SHALL_PORT, String(port));
  assert.equal(realpathSync(config.SHALL_STATE_DIR), realpathSync(stateDir));
  assert.ok(!configText.includes(REPO), 'generated runtime profile must not reference the source checkout');
  assert.ok(!configText.includes(`'${process.execPath}'`), 'generated runtime profile must not use the build-time node');
  assert.equal(statSync(configPath).mode & 0o777, 0o600);

  const cliProfilePath = join(stateDir, 'cli-profile-config');
  assert.ok(existsSync(cliProfilePath));
  const cliProfileText = readFileSync(cliProfilePath, 'utf8');
  const cliProfile = parseShellConfig(cliProfileText);
  assert.deepEqual(Object.keys(cliProfile).sort(), ['SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_ROOT']);
  assert.equal(realpathSync(cliProfile.SHALL_ROOT), realRuntime);
  assert.equal(realpathSync(cliProfile.SHALL_NODE_BIN), realNode);
  assert.equal(cliProfile.SHALL_PORT, String(port));

  const checkConfig = run(launcher, ['--check-config'], { env: isolatedEnv });
  assert.equal(checkConfig.status, 0, `native host --check-config failed: ${checkConfig.stderr}`);
  assert.match(checkConfig.stdout, /configuration ok/);
  assert.match(checkConfig.stdout, new RegExp(`port=${port}\\b`));
  assert.ok(checkConfig.stdout.includes(`root=${realRuntime}`) || checkConfig.stdout.includes(`root=${bundledRuntime}`));

  // ---- start the real runtime via the bundled Node, with no node on PATH ----
  const runtimeEnv = {
    HOME: home,
    PATH: SYSTEM_PATH,
    LANG: 'en_US.UTF-8',
    TMPDIR: base,
    SHALL_STATE_DIR: stateDir,
  };
  const cli = join(realRuntime, 'scripts', 'shall.mjs');
  let runtimePid = null;
  let runtimeStarted = false;
  const stopRuntime = () => {
    if (!runtimePid) return null;
    return run(realNode, [cli, 'stop', '--profile-config', cliProfilePath, '--timeout', '10000', '--json'], {
      env: runtimeEnv, timeout: 30_000,
    });
  };

  try {
    const start = run(realNode, [
      cli, 'start', '--profile-config', cliProfilePath, '--port', String(port), '--timeout', '30000', '--json',
    ], { env: runtimeEnv, timeout: 60_000 });
    assert.equal(start.status, 0, `runtime start failed:\nstdout: ${start.stdout}\nstderr: ${start.stderr}`);
    const started = JSON.parse(start.stdout.trim());
    assert.equal(started.ok, true);
    assert.equal(started.state, 'running');
    assert.equal(started.port, port);
    assert.equal(started.actualPort, port);
    assert.equal(realpathSync(started.nodePath), realNode);
    assert.equal(realpathSync(started.repoRoot), realRuntime);
    assert.ok(!started.repoRoot.startsWith(`${REPO}${sep}`), 'runtime root must be the bundled payload, not the source checkout');
    assert.ok(started.pidFile.startsWith(stateDir + sep), 'pid file must live in the isolated temp profile');
    runtimePid = started.pid;
    runtimeStarted = true;

    const health = await (await fetch(`http://127.0.0.1:${port}/api/v1/health`, { redirect: 'error' })).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.app, 'Vanthor Dev');
    assert.equal(health.version, manifest.version, 'packaged runtime health version must equal package metadata');
    assert.equal(health.version, RUNTIME_VERSION);
    assert.equal(health.dataProfile.dataDir, join(stateDir, 'data'));

    // The w386 release-provenance adapter must no longer see a packaged
    // version_disagreement: runtime package.json, CLI VERSION, package-info,
    // package-manifest and the live health version all name the same version.
    const observations = collectReleaseProvenanceObservations({
      now: new Date().toISOString(),
      runtimeRoot: realRuntime,
      packageInfoPath: join(app, 'Contents/Resources/package-info.json'),
      packageManifestPath: manifestPath,
      health,
    });
    assert.deepEqual(
      [...new Set([
        observations.runtime.packageJsonVersion,
        observations.runtime.cliVersion,
        observations.health?.version,
        observations.packageInfo?.version,
        observations.packageManifest?.version,
      ])],
      [manifest.version],
      'all packaged runtime and release-provenance version facts must agree',
    );
    assert.equal(observations.runtimeKind, 'packaged');
    assert.equal(observations.help.packaged, true);
    const mapped = mapReleaseProvenanceInput(observations);
    assert.equal(
      mapped.contradictions.some((entry) => entry.code === 'version_disagreement'),
      false,
      `release provenance must not report version_disagreement: ${JSON.stringify(mapped.contradictions)}`,
    );

    const brand = await (await fetch(`http://127.0.0.1:${port}/api/v1/brand`)).json();
    assert.equal(brand.appName, 'Vanthor Dev');

    // The w324 help runtime resolves its default ../../../docs/help path from
    // its own file inside this temp app; a 200 here proves it found the
    // bundled source (a missing source would be a structured 503).
    const helpStatusResponse = await fetch(`http://127.0.0.1:${port}/api/v1/help/status`, { redirect: 'error' });
    assert.equal(helpStatusResponse.status, 200);
    const helpStatus = await helpStatusResponse.json();
    assert.equal(helpStatus.ok, true);
    assert.equal(helpStatus.available, true);
    assert.equal(helpStatus.reviewed, false);
    assert.equal(helpStatus.pendingReview, 18);
    assert.equal(helpStatus.pendingReviewArticles, 30);
    assert.equal(helpStatus.releaseReady, false);
    assert.equal(helpStatus.coverageOk, false);
    assert.equal(helpStatus.generatedBundleHash, manifest.help.bundle.exportDigest);
    assert.equal(helpStatus.sourceHash, manifest.help.source.sourceHash);
    assert.equal(helpStatus.sourceVersion, manifest.help.source.version);
    assert.equal(helpStatus.validation.ok, true);
    assert.equal(helpStatus.validation.warnings, 20);

    // W852: packaged human review gets a real writable per-user store seeded
    // from the bundled template. The signed app bundle is never written.
    const bundledTemplatePath = join(realRuntime, 'docs', 'help', 'review', 'help-review-state.v1.json');
    const bundledTemplateBefore = readFileSync(bundledTemplatePath);
    assert.equal(sha256(bundledTemplateBefore), manifest.reviewStoreTemplate.sha256);
    const reviewResponse = await fetch(`http://127.0.0.1:${port}/api/v1/v7/help/review`, { redirect: 'error' });
    assert.equal(reviewResponse.status, 200, 'packaged help review GET should answer 200');
    const review = await reviewResponse.json();
    assert.equal(review.store.mode, 'packaged-user-data');
    assert.equal(review.store.writable, true);
    assert.equal(review.store.path, join(stateDir, 'data', 'help-review', 'help-review-state.v1.json'));
    assert.match(review.store.note, /not copied into the repository review store/i);
    assert.equal(readFileSync(review.store.path, 'utf8'), bundledTemplateBefore.toString('utf8'));
    assert.equal(review.helpSource.reviewed, false);
    assert.equal(review.helpGate.ready, false);
    assert.equal(review.humanReview.critical.pending, 18);
    assert.equal(review.events.count, 0);
    assert.equal(sha256File(bundledTemplatePath), manifest.reviewStoreTemplate.sha256);

    // A synthetic fixture decision through the actual packaged runtime writes
    // only the temp-HOME per-user store; the bundled template and repo stay pending.
    const reviewArticle = review.articles.find((entry) => entry.id === 'emergency-stop');
    assert.ok(reviewArticle && /^[0-9a-f]{64}$/.test(reviewArticle.articleDigest));
    const reviewDecision = await fetch(`http://127.0.0.1:${port}/api/v1/v7/help/review/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        articleId: 'emergency-stop', decision: 'approve', reviewer: 'V6.4 Packaged Fixture Reviewer',
        humanAttestation: true, note: 'synthetic temp-HOME packaged store test',
        expectedArticleDigest: reviewArticle.articleDigest,
      }),
    });
    assert.equal(reviewDecision.status, 200, 'packaged help review POST should persist in the per-user store');
    const reviewDecisionBody = await reviewDecision.json();
    assert.equal(reviewDecisionBody.mutation.type, 'decision_recorded');
    assert.equal(reviewDecisionBody.article.status, 'approved');
    assert.equal(reviewDecisionBody.events.count, 1);
    assert.equal(readFileSync(review.store.path, 'utf8') !== bundledTemplateBefore.toString('utf8'), true);
    assert.equal(sha256File(bundledTemplatePath), manifest.reviewStoreTemplate.sha256, 'bundled review template must stay byte-identical');
    const reviewAfter = await (await fetch(`http://127.0.0.1:${port}/api/v1/v7/help/review`, { redirect: 'error' })).json();
    assert.equal(reviewAfter.humanReview.critical.approved, 1);
    assert.equal(reviewAfter.humanReview.critical.pending, 17);
    assert.equal(reviewAfter.helpGate.ready, false);
    assert.equal(reviewAfter.helpSource.reviewed, false);

    const shellResponse = await fetch(`http://127.0.0.1:${port}/v3`);
    assert.equal(shellResponse.status, 200);
    const shellHtml = await shellResponse.text();
    assert.ok(shellHtml.includes('Vanthor Dev'), 'the web workspace must use the Development app name');

    for (const assetPath of ['/v3/client.js', '/v3/style.css', '/assets/brand/icon-192.png', '/assets/brand/logo-light.svg', '/game/']) {
      const response = await fetch(`http://127.0.0.1:${port}${assetPath}`);
      assert.equal(response.status, 200, `${assetPath} should be served from the bundled payload`);
      await response.arrayBuffer();
    }

    const processResult = run('/bin/ps', ['-p', String(runtimePid), '-o', 'command=']);
    assert.equal(processResult.status, 0);
    const commandLine = processResult.stdout.trim();
    assert.ok(commandLine.includes(realNode), 'the live runtime must run from the bundled Node binary');
    assert.ok(commandLine.includes(realRuntime), 'the live runtime must run the bundled server entry');
    assert.ok(!commandLine.includes('/usr/local/bin/node'), 'the owner system node must not be involved');

    const metadata = JSON.parse(readFileSync(join(stateDir, 'run', 'local-runtime.json'), 'utf8'));
    assert.equal(metadata.pid, runtimePid);
    assert.equal(realpathSync(metadata.repoRoot), realRuntime);
    assert.equal(realpathSync(metadata.nodePath), realNode);
    assert.equal(metadata.port, port);
    assert.ok(existsSync(join(stateDir, 'logs', 'local-runtime.log')));

    const stop = stopRuntime();
    assert.equal(stop.status, 0, `runtime stop failed: ${stop.stdout}\n${stop.stderr}`);
    const stopped = JSON.parse(stop.stdout.trim());
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.pid, runtimePid);
    runtimePid = null;

    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(2000) }));
    assert.equal(pidAlive(started.pid), false, 'runtime PID must be gone after stop');
    runtimeStarted = false;
  } finally {
    if (runtimeStarted) {
      try {
        const stop = stopRuntime();
        const aliveFromStart = runtimePid;
        if (stop && stop.status !== 0 && aliveFromStart && pidAlive(aliveFromStart)) {
          const ps = run('/bin/ps', ['-p', String(aliveFromStart), '-o', 'command=']);
          if (ps.stdout.includes(realRuntime) && ps.stdout.includes(realNode)) process.kill(aliveFromStart, 'SIGTERM');
        }
      } catch { /* best-effort cleanup only */ }
    }
  }

  // ---- manifest verify mode: ok, detects tampering, and DMG mounts with /Applications ----
  const verify = spawnPackager(['--verify', manifestPath]);
  assert.equal(verify.status, 0, `manifest verify failed: ${verify.stderr}`);
  assert.equal(JSON.parse(verify.stdout.trim()).ok, true);

  const tampered = join(outputDir, 'tampered-manifest.json');
  const tamperedJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
  tamperedJson.app.files[0].sha256 = '0'.repeat(64);
  writeFileSync(tampered, `${JSON.stringify(tamperedJson)}\n`);
  const tamperCheck = spawnPackager(['--verify', tampered]);
  assert.notEqual(tamperCheck.status, 0, 'verify must reject a manifest whose sha256 does not match the staged app');
  assert.match(tamperCheck.stderr, /sha256 mismatch/);
  rmSync(tampered);

  const mountPoint = join(base, 'mnt');
  mkdirSync(mountPoint);
  const attach = run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mountPoint, dmg], { timeout: 120_000 });
  assert.equal(attach.status, 0, `hdiutil attach failed: ${attach.stderr}`);
  try {
    assert.equal(readlinkSync(join(mountPoint, 'Applications')), '/Applications');
    const mountedApp = join(mountPoint, development.appFileName);
    assert.ok(existsSync(mountedApp), 'the DMG must contain the staged app next to the Applications symlink');
    assert.equal(plistRaw(join(mountedApp, 'Contents/Info.plist'), 'CFBundleIdentifier'), 'com.shall.controlcenter.dev');
    assert.equal(readlinkSync(join(mountPoint, 'Applications')), '/Applications');
    const volumeInfo = run('/usr/sbin/diskutil', ['info', mountPoint]);
    assert.equal(volumeInfo.status, 0);
    assert.match(volumeInfo.stdout, /Vanthor Dev/);
  } finally {
    const detach = run('/usr/bin/hdiutil', ['detach', mountPoint], { timeout: 60_000 });
    assert.equal(detach.status, 0, `hdiutil detach failed: ${detach.stderr}`);
  }

  // ---- relocatability: move the app to a directory with spaces + an apostrophe ----
  const movedRoot = join(base, "Moved O'Brien Dev");
  mkdirSync(movedRoot);
  const movedApp = join(movedRoot, development.appFileName);
  renameSync(app, movedApp);
  try {
    const movedCodesign = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', movedApp]);
    assert.equal(movedCodesign.status, 0, 'ad-hoc signature must survive a drag-style move');
    const reprinted = run(join(movedApp, 'Contents/MacOS/Shall'), ['--print-config'], { env: isolatedEnv });
    assert.equal(reprinted.status, 0, `relocated launcher failed: ${reprinted.stderr}`);
    assert.equal(reprinted.stdout.trim(), configPath);
    const movedConfig = parseShellConfig(readFileSync(configPath, 'utf8'));
    assert.equal(realpathSync(movedConfig.SHALL_ROOT), join(realpathSync(movedApp), 'Contents/Resources/runtime'));
    assert.equal(realpathSync(movedConfig.SHALL_NODE_BIN), join(realpathSync(movedApp), 'Contents/Helpers/node'));
    const movedCheck = run(join(movedApp, 'Contents/MacOS/Shall'), ['--check-config'], { env: isolatedEnv });
    assert.equal(movedCheck.status, 0, `relocated host config check failed: ${movedCheck.stderr}\n${movedCheck.stdout}`);
    assert.match(movedCheck.stdout, /configuration ok/);
  } finally {
    renameSync(movedApp, app);
  }
  // The kept config now points at the old move; a normal launch refreshes it.
  const refreshed = run(launcher, ['--print-config'], { env: isolatedEnv });
  assert.equal(refreshed.status, 0);
  assert.equal(realpathSync(parseShellConfig(readFileSync(configPath, 'utf8')).SHALL_ROOT), realRuntime);
  const verifyAfterMove = spawnPackager(['--verify', manifestPath]);
  assert.equal(verifyAfterMove.status, 0, 'manifest still verifies after the app was moved back');
});

test('V6.4 Stable staging app keeps the personal bundle id, profile and port 3995 without starting anything', {
  skip: MAC_ONLY,
  timeout: 300_000,
}, async (t) => {
  if (run('xcrun', ['--find', 'swiftc']).status !== 0) {
    t.skip('swiftc is not available (Xcode Command Line Tools required)');
    return;
  }
  if (run('npm', ['--version']).status !== 0) {
    t.skip('npm is not available for the lockfile-pinned dependency install');
    return;
  }

  const base = mkdtempSync(join(tmpdir(), 'shall-v64-stable-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const outputDir = join(base, 'out');

  // --no-dmg: identity/staging metadata only. The runtime is never started, so
  // the default port 3995 (the owner's live runtime) cannot be touched.
  const build = spawnPackager(['--channel', 'stable', '--output', outputDir, '--no-dmg', '--node', process.execPath]);
  assert.equal(build.status, 0, `stable packaging failed:\nstdout:\n${build.stdout}\nstderr:\n${build.stderr}`);
  assert.match(build.stdout, /DMG: not created \(--no-dmg\)/);

  const stable = channelPlan('stable');
  const app = join(outputDir, stable.appFileName);
  const manifest = JSON.parse(readFileSync(join(outputDir, 'package-manifest.json'), 'utf8'));
  assert.equal(manifest.channel, 'stable');
  assert.equal(manifest.appName, 'Vanthor');
  assert.equal(manifest.bundleId, 'com.shall.controlcenter.personal');
  assert.equal(manifest.profileName, 'shall-control-center');
  assert.equal(manifest.port, 3995);
  assert.equal(manifest.dmg, null);
  assert.equal(manifest.signing.mode, 'ad-hoc');
  assert.equal(manifest.signing.notarized, false);
  assert.equal(manifest.verification.codesignVerified, true);
  assert.equal(manifest.verification.plistLint, true);
  assert.equal(manifest.verification.noPersonalData, true);
  assert.equal(manifest.verification.helpBundle, true);
  assert.equal(manifest.help.schema, 'shall.help.package.v1');
  assert.equal(manifest.help.review.reviewed, false);
  assert.equal(manifest.help.review.pendingReview, 18);
  const stableHelpCheck = verifyHelpPayloadDirectory(join(app, 'Contents/Resources/runtime'), { expected: manifest.help });
  assert.deepEqual(stableHelpCheck.problems, []);
  assert.ok(existsSync(app));

  const plistPath = join(app, 'Contents/Info.plist');
  assert.equal(plistRaw(plistPath, 'CFBundleIdentifier'), 'com.shall.controlcenter.personal');
  assert.equal(plistRaw(plistPath, 'CFBundleDisplayName'), 'Vanthor');
  assert.equal(plistRaw(plistPath, 'CFBundleName'), 'Vanthor');
  assert.equal(plistRaw(plistPath, 'CFBundleExecutable'), 'Shall');
  assert.equal(plistRaw(plistPath, 'ShallChannel'), 'stable');
  assert.equal(plistRaw(plistPath, 'ShallProfileName'), 'shall-control-center');
  assert.equal(plistRaw(plistPath, 'ShallDefaultPort'), '3995');

  const stableBrand = readFileSync(join(app, 'Contents/Resources/runtime/apps/local-runtime/src/brand.js'), 'utf8');
  assert.match(stableBrand, /appName: 'Vanthor',/);
  const stableCli = readFileSync(join(app, 'Contents/Resources/runtime/scripts/shall.mjs'), 'utf8');
  assert.ok(stableCli.includes("body.app !== 'Shall Control Center'"));
  assert.ok(!stableCli.includes('Shall Control Center Dev'));
  const hostBinary = readFileSync(join(app, 'Contents/MacOS/ShallHost'));
  assert.ok(hostBinary.includes(Buffer.from('Vanthor')), 'stable host carries Vanthor display strings');
  assert.ok(!hostBinary.includes(Buffer.from('About Vanthor Dev')), 'stable host must not carry the Development menu title');

  const codesign = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  assert.equal(codesign.status, 0, codesign.stderr);
  const verify = spawnPackager(['--verify', join(outputDir, 'package-manifest.json')]);
  assert.equal(verify.status, 0, verify.stderr);

  const home = join(base, 'home');
  mkdirSync(home, { recursive: true });
  const isolatedEnv = { HOME: home, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8', TMPDIR: base };
  const launcher = join(app, 'Contents/MacOS/Shall');
  const printed = run(launcher, ['--print-config'], { env: isolatedEnv });
  assert.equal(printed.status, 0, printed.stderr);
  const configPath = printed.stdout.trim();
  assert.equal(configPath, join(home, 'Library', 'Application Support', 'shall-control-center', 'runtime-config'));
  const config = parseShellConfig(readFileSync(configPath, 'utf8'));
  assert.equal(config.SHALL_PORT, '3995');
  assert.equal(realpathSync(config.SHALL_ROOT), join(realpathSync(app), 'Contents/Resources', 'runtime'));
  assert.equal(realpathSync(config.SHALL_NODE_BIN), join(realpathSync(app), 'Contents', 'Helpers', 'node'));
  assert.equal(realpathSync(config.SHALL_STATE_DIR), join(realpathSync(home), 'Library', 'Application Support', 'shall-control-center'));

  const check = run(launcher, ['--check-config'], { env: isolatedEnv });
  assert.equal(check.status, 0, `${check.stderr}\n${check.stdout}`);
  assert.match(check.stdout, /configuration ok/);
  assert.match(check.stdout, /port=3995\b/);
  assert.ok(check.stdout.includes(`log=${join(home, 'Library', 'Application Support', 'shall-control-center', 'logs', 'local-runtime.log')}`));
});
