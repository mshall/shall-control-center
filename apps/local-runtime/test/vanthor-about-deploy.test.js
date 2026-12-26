// VANTHOR-ABOUT-DEPLOY — native About metadata + safe local development deploy.
//
// Local-only, fixture-tested. No real app bundle, no live profile, no network
// beyond loopback, no credentials/Keychain, no deployment of the owner's app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const DEPLOY_SCRIPT = resolve(ROOT, 'scripts/deploy-macos-dev.sh');
const DEPLOY_HELPER = resolve(ROOT, 'scripts/local/deploy-macos-dev-helpers.mjs');
const SWIFT_SOURCE = resolve(ROOT, 'packaging/macos/native/ShallHost.swift');
const BUILD_SCRIPT = resolve(ROOT, 'scripts/build-macos-native-host.sh');
const swift = readFileSync(SWIFT_SOURCE, 'utf8');

const DEV_APP_NAME = 'Vanthor Dev';
const DEV_BUNDLE_ID = 'com.shall.controlcenter.dev';
const DEV_APP_FILE = 'Vanthor Dev.app';
const LEGACY_DEV_APP_FILE = 'Shall Control Center Dev.app';
const LEGACY_DEV_APP_NAME = LEGACY_DEV_APP_FILE.replace(/\.app$/, '');
const OLD_COMMIT = 'a'.repeat(40);
const OLD_VERSION = '0.0.9';

// The deploy tests drive a macOS toolchain (fixtures use /usr/bin/plutil,
// codesign, defaults, lsregister and the `open` bundle path), and the real
// Swift host build needs AppKit/WKWebView. Both skip cleanly on Linux; the
// pure source/model About tests stay cross-platform.
const MACOS_DEPLOY_SKIP = process.platform === 'darwin' ? false : 'macOS-only deploy tooling: fixtures use /usr/bin/plutil, codesign and macOS app bundles';
const MACOS_NATIVE_BUILD_SKIP = process.platform === 'darwin' ? false : 'macOS-only native Swift host build (AppKit/WKWebView)';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error };
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function plistEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const HOST_STUB = [
  '#!/bin/bash',
  "trap 'exit 0' TERM INT",
  'while true; do sleep 0.2; done',
  '',
].join('\n');
const LAUNCHER_STUB = ['#!/bin/bash', '# fixture launcher only; never executed by tests', 'exit 0', ''].join('\n');
const FAKE_SERVER = [
  "import http from 'node:http';",
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "import { spawn } from 'node:child_process';",
  'const argv = process.argv.slice(2);',
  "const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };",
  "const port = Number(argOf('--port'));",
  "const appDir = argOf('--app');",
  "const stateRoot = argOf('--state-root');",
  "const title = process.env.FAKE_TITLE || 'Vanthor Dev — Workspace';",
  "const infoPath = path.join(appDir, 'Contents/Resources/package-info.json');",
  "const runtimeRoot = path.resolve(appDir, 'Contents/Resources/runtime');",
  "const entryPath = path.join(runtimeRoot, 'apps/local-runtime/src/server.js');",
  "const runJsonPath = path.join(stateRoot, 'run/local-runtime.json');",
  "const readRunJson = () => { try { return JSON.parse(fs.readFileSync(runJsonPath, 'utf8')); } catch { return null; } };",
  // Mirror scripts/shall.mjs startCore: a valid schema-1 PID record that names
  // a different repoRoot/entry is refused with exit code 4 before anything is
  // created, even when the recorded PID is dead. This is the real failure mode
  // after the app bundle (and therefore its bundled runtime root) is renamed.
  "const existing = readRunJson();",
  "if (existing && existing.schema === 1 && typeof existing.repoRoot === 'string' && typeof existing.entry === 'string') {",
  "  if (existing.repoRoot !== runtimeRoot || existing.entry !== entryPath) {",
  "    console.error('Refusing to start: PID file ' + runJsonPath + ' belongs to a different repository or entry (' + existing.entry + '). Inspect it manually; no process was signaled.');",
  "    process.exit(4);",
  "  }",
  "}",
  'const readInfo = () => JSON.parse(fs.readFileSync(infoPath, \'utf8\'));',
  'const server = http.createServer((req, res) => {',
  "  if (req.url === '/api/v1/health') {",
  "    const info = readInfo();",
  "    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });",
  "    res.end(JSON.stringify({ status: 'ok', app: info.appName, version: info.version, time: new Date().toISOString() }));",
  '    return;',
  '  }',
  "  if (req.url === '/') {",
  "    res.writeHead(200, { 'content-type': 'text/html' });",
  `    res.end('<!doctype html><html><head><title>' + title + '</title></head><body>fixture</body></html>');`,
  '    return;',
  '  }',
  "  res.writeHead(404); res.end();",
  '});',
  "if (process.env.FAKE_MUTATE_DB === '1') {",
  "  const { DatabaseSync } = await import('node:sqlite');",
  "  const db = new DatabaseSync(path.join(stateRoot, 'data/shall-control-center.db'));",
  '  db.prepare("INSERT OR IGNORE INTO prompt_runs (id, status) VALUES (?, \'completed\')").run(\'write-\' + process.pid);',
  '  db.close();',
  '}',
  "server.listen(port, '127.0.0.1', () => {",
  "  fs.mkdirSync(path.join(stateRoot, 'run'), { recursive: true });",
  "  const metadata = { schema: 1, pid: process.pid, port, requestedPort: port, host: '127.0.0.1', url: 'http://127.0.0.1:' + port + '/', repoRoot: runtimeRoot, entry: entryPath, state: 'running', startedAt: new Date().toISOString(), cockpitAutostart: false, nodePath: process.execPath };",
  "  fs.writeFileSync(runJsonPath, JSON.stringify(metadata, null, 2) + '\\n', { mode: 0o600 });",
  '});',
  "if (process.env.FAKE_MODEL_CHILD === '1') {",
  "  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', '--', 'ollama'], { stdio: 'ignore' });",
  "  process.on('exit', () => { try { child.kill('SIGKILL'); } catch {} });",
  '}',
  'const shutdown = () => {',
  '  server.close(() => process.exit(0));',
  '  setTimeout(() => process.exit(0), 200).unref();',
  '};',
  "process.on('SIGTERM', shutdown);",
  "process.on('SIGINT', shutdown);",
  '',
].join('\n');

const PACKAGE_STUB = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const crypto = require('node:crypto');",
  "const { spawnSync } = require('node:child_process');",
  "function die(message) { console.error('fixture-package: ' + message); process.exit(1); }",
  'const args = process.argv.slice(2);',
  "function opt(name, fallback) { const i = args.indexOf('--' + name); if (i < 0) return fallback; if (i + 1 >= args.length) die('missing value for --' + name); return args[i + 1]; }",
  "const output = opt('output'); if (!output) die('--output required');",
  "const channel = opt('channel', 'development'); if (channel !== 'development') die('fixture supports development only');",
  "if (!fs.existsSync(output)) die('output missing');",
  "if (fs.readdirSync(output).length !== 0) die('output not empty');",
  "if (!args.includes('--no-dmg')) die('fixture expects --no-dmg');",
  "const root = path.resolve(__dirname, '..');",
  "const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));",
  "const version = opt('version', pkg.version);",
  "const build = String(opt('build', '301'));",
  "const port = Number(opt('port', '3996'));",
  "const git = (gitArgs) => { const r = spawnSync('git', ['-C', root, ...gitArgs], { encoding: 'utf8' }); if (r.status !== 0) die('git failed: ' + r.stderr); return r.stdout.trim(); };",
  "const commit = git(['rev-parse', 'HEAD']);",
  "const branch = git(['branch', '--show-current']);",
  "const dirty = git(['status', '--porcelain', '--untracked-files=no']).length > 0;",
  "const app = path.join(output, 'Vanthor Dev.app');",
  "const res = path.join(app, 'Contents/Resources');",
  "const mac = path.join(app, 'Contents/MacOS');",
  "const runtime = path.join(res, 'runtime');",
  "fs.mkdirSync(mac, { recursive: true }); fs.mkdirSync(runtime, { recursive: true });",
  "const fixture = path.join(root, '.fixture');",
  "fs.copyFileSync(path.join(fixture, 'host-stub'), path.join(mac, 'ShallHost')); chmod(path.join(mac, 'ShallHost'), 0o755);",
  "fs.copyFileSync(path.join(fixture, 'launcher-stub'), path.join(mac, 'Shall')); chmod(path.join(mac, 'Shall'), 0o755);",
  "fs.copyFileSync(path.join(fixture, 'fake-server.mjs'), path.join(runtime, 'fake-server.mjs')); chmod(path.join(runtime, 'fake-server.mjs'), 0o755);",
  'function chmod(p, mode) { fs.chmodSync(p, mode); }',
  'const plist = `<?xml version="1.0" encoding="UTF-8"?>',
  `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
  `<plist version="1.0"><dict>`,
  `<key>CFBundleIdentifier</key><string>com.shall.controlcenter.dev</string>`,
  `<key>CFBundleDisplayName</key><string>Vanthor Dev</string>`,
  `<key>CFBundleName</key><string>Vanthor Dev</string>`,
  `<key>CFBundleExecutable</key><string>Shall</string>`,
  `<key>CFBundlePackageType</key><string>APPL</string>`,
  `<key>CFBundleShortVersionString</key><string>\${version}</string>`,
  `<key>CFBundleVersion</key><string>\${build}</string>`,
  `</dict></plist>`,
  '`;',
  "fs.writeFileSync(path.join(app, 'Contents/Info.plist'), plist);",
  'const packageInfo = { schema: 1, product: \'Vanthor\', channel: \'development\', appName: \'Vanthor Dev\', bundleId: \'com.shall.controlcenter.dev\', version, build, profileName: \'shall-control-center-dev\', port, sourceCommit: commit, sourceBranch: branch, sourceTrackedDirty: dirty, bundledNodeVersion: process.version, bundledNodePlatform: process.platform, staging: true, signing: \'ad-hoc\', notarized: false, developerId: false };',
  "const infoPath = path.join(res, 'package-info.json');",
  "fs.writeFileSync(infoPath, JSON.stringify(packageInfo, null, 2) + '\\n');",
  "const nested = spawnSync('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', path.join(mac, 'ShallHost')], { encoding: 'utf8' }); if (nested.status !== 0) die('nested codesign failed: ' + nested.stderr);",
  "const sign = spawnSync('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', app], { encoding: 'utf8' }); if (sign.status !== 0) die('codesign failed: ' + sign.stderr);",
  "const sha = crypto.createHash('sha256').update(fs.readFileSync(infoPath)).digest('hex');",
  "const manifest = { schema: 1, generator: 'fixture', generatedAt: new Date().toISOString(), channel: 'development', appName: 'Vanthor Dev', bundleId: 'com.shall.controlcenter.dev', version, build, port, profileName: 'shall-control-center-dev', signing: { mode: 'ad-hoc', developerId: false, notarized: false }, stagingOnly: true, source: { commit, branch, trackedDirty: dirty }, app: { directory: 'Vanthor Dev.app', fileCount: 1, symlinkCount: 0, files: [{ path: 'Contents/Resources/package-info.json', size: fs.statSync(infoPath).size, sha256: sha }] }, verification: { codesignVerified: true, plistLint: true, noPersonalData: true, helpBundle: true, structureMissing: [] }, dmg: null };",
  "fs.writeFileSync(path.join(output, 'package-manifest.json'), JSON.stringify(manifest, null, 2) + '\\n');",
  "console.log('fixture package: ' + app);",
  '',
].join('\n');

const FAKE_OPEN_STUB = [
  '#!/bin/bash',
  'set -u',
  'last=""',
  'for arg in "$@"; do last="$arg"; done',
  'printf \'%s\\n\' "$last" >> "$FAKE_OPEN_LOG"',
  'if [ -n "${FAKE_OPEN_FAIL:-}" ]; then exit 1; fi',
  '"$last/Contents/MacOS/ShallHost" >/dev/null 2>&1 &',
  '"$FAKE_NODE_BIN" "$last/Contents/Resources/runtime/fake-server.mjs" --port "$FAKE_PORT" --app "$last" --state-root "$FAKE_STATE_ROOT" >/dev/null 2>&1 &',
  'exit 0',
  '',
].join('\n');
const FAKE_LOG_STUB = (envName) => [
  '#!/bin/bash',
  `printf '%s\\n' "$*" >> "$${envName}"`,
  'exit 0',
  '',
].join('\n');

function writeExecutable(path, text) {
  writeFileSync(path, text, { mode: 0o755 });
  chmodSync(path, 0o755);
}

function git(repo, args) {
  const result = run('git', ['-C', repo, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function makeFakeRepo(base) {
  const repo = join(base, 'repo');
  mkdirSync(join(repo, 'scripts/local'), { recursive: true });
  mkdirSync(join(repo, 'packaging/macos/native'), { recursive: true });
  mkdirSync(join(repo, 'apps/local-runtime'), { recursive: true });
  mkdirSync(join(repo, '.fixture'), { recursive: true });
  copyFileSync(DEPLOY_SCRIPT, join(repo, 'scripts/deploy-macos-dev.sh'));
  chmodSync(join(repo, 'scripts/deploy-macos-dev.sh'), 0o755);
  copyFileSync(DEPLOY_HELPER, join(repo, 'scripts/local/deploy-macos-dev-helpers.mjs'));
  chmodSync(join(repo, 'scripts/local/deploy-macos-dev-helpers.mjs'), 0o755);
  writeExecutable(join(repo, 'scripts/package-macos-dmg.sh'), PACKAGE_STUB);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'vanthor', version: '0.1.0', private: true }, null, 2) + '\n');
  writeFileSync(join(repo, 'apps/local-runtime/package.json'), JSON.stringify({ name: '@shall/local-runtime', version: '0.1.0' }, null, 2) + '\n');
  writeFileSync(join(repo, 'packaging/macos/native/ShallHost.swift'), '// fixture source marker\n');
  writeFileSync(join(repo, '.fixture/host-stub'), HOST_STUB);
  chmodSync(join(repo, '.fixture/host-stub'), 0o755);
  writeFileSync(join(repo, '.fixture/launcher-stub'), LAUNCHER_STUB);
  writeFileSync(join(repo, '.fixture/fake-server.mjs'), FAKE_SERVER);
  git(repo, ['init', '-q']);
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'add', '-A']);
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture base']);
  return { repo, head: git(repo, ['rev-parse', 'HEAD']) };
}

function writeAppFixture(appDir, { version, build, commit, branch, port, repo, appName = 'Vanthor Dev' }) {
  const res = join(appDir, 'Contents/Resources');
  const mac = join(appDir, 'Contents/MacOS');
  const runtime = join(res, 'runtime');
  mkdirSync(mac, { recursive: true });
  mkdirSync(runtime, { recursive: true });
  copyFileSync(join(repo, '.fixture/host-stub'), join(mac, 'ShallHost'));
  chmodSync(join(mac, 'ShallHost'), 0o755);
  copyFileSync(join(repo, '.fixture/launcher-stub'), join(mac, 'Shall'));
  chmodSync(join(mac, 'Shall'), 0o755);
  copyFileSync(join(repo, '.fixture/fake-server.mjs'), join(runtime, 'fake-server.mjs'));
  writeFileSync(join(appDir, 'Contents/Info.plist'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.shall.controlcenter.dev</string>',
    '<key>CFBundleDisplayName</key><string>Vanthor Dev</string>',
    '<key>CFBundleName</key><string>Vanthor Dev</string>',
    '<key>CFBundleExecutable</key><string>Shall</string>',
    '<key>CFBundlePackageType</key><string>APPL</string>',
    `<key>CFBundleShortVersionString</key><string>${version}</string>`,
    `<key>CFBundleVersion</key><string>${build}</string>`,
    '</dict></plist>',
    '',
  ].join('\n'));
  writeFileSync(join(res, 'package-info.json'), JSON.stringify({
    schema: 1,
    product: 'Vanthor',
    channel: 'development',
    appName,
    bundleId: 'com.shall.controlcenter.dev',
    version,
    build,
    profileName: 'shall-control-center-dev',
    port,
    sourceCommit: commit,
    sourceBranch: branch,
    sourceTrackedDirty: false,
  }, null, 2) + '\n');
}

function writeDockFixture(dockPath, appDir) {
  const encoded = appDir.split('/').map((part) => encodeURIComponent(part)).join('/') + '/';
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>persistent-apps</key><array>',
    '<dict><key>tile-data</key><dict>',
    '<key>bundle-identifier</key><string>com.shall.controlcenter.dev</string>',
    '<key>file-data</key><dict><key>_CFURLString</key><string>',
    plistEscape(`file://${encoded}`),
    '</string></dict>',
    '<key>file-label</key><string>Shall Control Center Dev</string>',
    '</dict><key>bookmark</key><data>AQIDBA==</data></dict>',
    '<dict><key>tile-data</key><dict>',
    '<key>file-data</key><dict><key>_CFURLString</key><string>file:///Applications/Other.app/</string></dict>',
    '<key>file-label</key><string>Other</string>',
    '</dict></dict>',
    '</array>',
    '<key>orientation</key><string>bottom</string>',
    '</dict></plist>',
    '',
  ].join('\n');
  const xmlPath = `${dockPath}.xml`;
  writeFileSync(xmlPath, xml);
  const converted = run('/usr/bin/plutil', ['-convert', 'binary1', '-o', dockPath, xmlPath]);
  assert.equal(converted.status, 0, converted.stderr);
  rmSync(xmlPath, { force: true });
}

function createDatabase(dbPath, rows) {
  const script = [
    "const { DatabaseSync } = require('node:sqlite');",
    "const db = new DatabaseSync(process.argv[1]);",
    "db.exec('CREATE TABLE prompt_runs (id TEXT PRIMARY KEY, status TEXT NOT NULL)');",
    "const insert = db.prepare('INSERT INTO prompt_runs (id, status) VALUES (?, ?)');",
    'for (const row of JSON.parse(process.argv[2])) insert.run(row.id, row.status);',
    'db.close();',
  ].join('\n');
  const created = run(process.execPath, ['--no-warnings', '-e', script, dbPath, JSON.stringify(rows)]);
  assert.equal(created.status, 0, created.stderr);
}

async function waitForHealth(port, predicate = () => true, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { cache: 'no-store' });
      if (response.ok) {
        last = await response.json();
        if (predicate(last)) return last;
      }
    } catch { /* not up yet */ }
    await sleep(100);
  }
  return last;
}

function jsonPlist(appDir, relPath) {
  const r = run('/usr/bin/plutil', ['-extract', relPath, 'raw', '-o', '-', join(appDir, 'Contents/Info.plist')]);
  return r.status === 0 ? r.stdout.trim() : null;
}

function readPackageInfo(appDir) {
  return JSON.parse(readFileSync(join(appDir, 'Contents/Resources/package-info.json'), 'utf8'));
}

async function makeWorld(options = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'vanthor-deploy-test-'));
  const { repo, head } = makeFakeRepo(tmp);
  const home = join(tmp, 'home');
  const targetRoot = join(tmp, 'Applications');
  let stateRoot = join(tmp, 'state');
  const bin = join(tmp, 'bin');
  const logs = join(tmp, 'logs');
  mkdirSync(home, { recursive: true });
  mkdirSync(targetRoot, { recursive: true });
  mkdirSync(join(stateRoot, 'data'), { recursive: true });
  mkdirSync(join(stateRoot, 'run'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(logs, { recursive: true });
  stateRoot = realpathSync(stateRoot);
  const port = await freePort();
  // Resolve symlinks now: the deploy script canonicalises --target-root, so
  // fixture processes must carry the same canonical app path in their argv.
  const resolvedTargetRoot = realpathSync(targetRoot);
  const legacyAppPath = join(resolvedTargetRoot, LEGACY_DEV_APP_FILE);
  const app = join(resolvedTargetRoot, options.legacyApp ? LEGACY_DEV_APP_FILE : DEV_APP_FILE);
  writeAppFixture(app, {
    version: OLD_VERSION, build: '300', commit: OLD_COMMIT, branch: 'fixture-old', port, repo,
    appName: options.oldAppName ?? 'Vanthor Dev',
  });
  if (options.createDatabase !== false) {
    createDatabase(join(stateRoot, 'data/shall-control-center.db'), options.rows ?? [
      { id: 'old-done', status: 'completed' },
    ]);
  }
  writeFileSync(join(stateRoot, 'runtime-config'), "SHALL_PORT='" + port + "'\n");
  writeFileSync(join(stateRoot, 'cli-profile-config'), "SHALL_PORT='" + port + "'\n");
  const dock = join(tmp, 'com.apple.dock.plist');
  writeDockFixture(dock, app);
  const l4Log = join(tmp, 'l4.log');
  writeFileSync(l4Log, `local test run\n[L4] PASSED (verified) sha=${head}\nok\n`);

  const openLog = join(logs, 'open.log');
  const lsregisterLog = join(logs, 'lsregister.log');
  const killallLog = join(logs, 'killall.log');
  const fakeOpen = join(bin, 'fake-open');
  const fakeLs = join(bin, 'fake-lsregister');
  const fakeKill = join(bin, 'fake-killall');
  writeExecutable(fakeOpen, FAKE_OPEN_STUB);
  writeExecutable(fakeLs, FAKE_LOG_STUB('FAKE_LSREGISTER_LOG'));
  writeExecutable(fakeKill, FAKE_LOG_STUB('FAKE_KILLALL_LOG'));
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    TMPDIR: join(tmp, 'T'),
    LANG: 'en_US.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    SHALL_DEPLOY_OPEN_BIN: fakeOpen,
    SHALL_DEPLOY_LSREGISTER_BIN: fakeLs,
    SHALL_DEPLOY_KILLALL_BIN: fakeKill,
    FAKE_OPEN_LOG: openLog,
    FAKE_LSREGISTER_LOG: lsregisterLog,
    FAKE_KILLALL_LOG: killallLog,
    FAKE_STATE_ROOT: stateRoot,
    FAKE_PORT: String(port),
    FAKE_NODE_BIN: process.execPath,
  };
  mkdirSync(env.TMPDIR, { recursive: true });
  const world = {
    tmp, repo, head, home, targetRoot: resolvedTargetRoot, stateRoot, app, legacyAppPath, port, dock, l4Log, env, logs,
    openLog, lsregisterLog, killallLog, fakeOpen, oldVersion: OLD_VERSION, oldCommit: OLD_COMMIT,
  };
  world.baseArgs = [
    join(repo, 'scripts/deploy-macos-dev.sh'),
    '--target-root', targetRoot,
    '--state-root', stateRoot,
    '--port', String(port),
    '--build', '301',
    '--dock-plist', dock,
  ];
  if (options.running) {
    const started = run(fakeOpen, ['-n', app], { env: { ...env, ...(options.startEnv ?? {}) } });
    assert.equal(started.status, 0, started.stderr);
    const health = await waitForHealth(port, (h) => h.version === OLD_VERSION);
    assert.equal(health?.version, OLD_VERSION, 'fixture old server did not start');
  }
  return world;
}

function scanWorldPids(world) {
  const result = run(process.execPath, [join(world.repo, 'scripts/local/deploy-macos-dev-helpers.mjs'), 'scan-processes',
    '--app', world.app, '--legacy-app', world.legacyAppPath,
    '--run-json', join(world.stateRoot, 'run/local-runtime.json')], { env: world.env });
  if (result.status !== 0) return [];
  try {
    const parsed = JSON.parse(result.stdout);
    return [...parsed.hostPids, ...parsed.runtimePids, ...parsed.descendants.map((entry) => entry.pid)];
  } catch {
    return [];
  }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

async function cleanupWorld(world) {
  const pids = new Set(scanWorldPids(world));
  try {
    const record = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8'));
    if (Number.isInteger(record.pid)) pids.add(record.pid);
  } catch { /* no run record */ }
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  await sleep(350);
  for (const pid of pids) { if (pidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
  rmSync(world.tmp, { recursive: true, force: true });
}

function deployResult(world, extraArgs = [], extraEnv = {}) {
  const result = run(world.baseArgs[0], [...world.baseArgs.slice(1), ...extraArgs], { env: { ...world.env, ...extraEnv }, timeout: 120_000 });
  return result;
}

// ---------------------------------------------------------------------------
// Native About panel
// ---------------------------------------------------------------------------

test('VANTHOR ABOUT: native menu uses AppDelegate About action reading installed package-info.json with safe fallback', () => {
  assert.doesNotMatch(swift, /#selector\(NSApplication\.orderFrontStandardAboutPanel\(_:\)\)/, 'stock About selector is no longer the menu action');
  assert.match(swift, /withTitle: "About Vanthor",\s*\n\s*action: #selector\(showAboutPanel\(_:\)\),\s*\n\s*keyEquivalent: ""/);
  assert.match(swift, /let aboutItem = appMenu\.addItem\([\s\S]*?aboutItem\.target = self/);
  assert.match(swift, /@objc private func showAboutPanel\(_ sender: Any\?\)[\s\S]*?AboutPresentation\(info: AboutPackageInfo\.installed\(\)\)[\s\S]*?NSApp\.orderFrontStandardAboutPanel\(nil\)/);
  assert.match(swift, /AboutPackageInfo\.installed\(\)[\s\S]*?NSApp\.orderFrontStandardAboutPanel\(options: options\)/);
  assert.match(swift, /static func installed\(in bundle: Bundle = \.main\)[\s\S]*?bundle\.url\(forResource: metadataResource, withExtension: metadataExtension\)/);
  assert.match(swift, /static let metadataResource = "package-info"/);
  assert.match(swift, /static let metadataExtension = "json"/);
  for (const key of ['appName', 'product', 'version', 'build', 'sourceCommit', 'sourceBranch', 'channel']) {
    assert.ok(swift.includes(`dictionary["${key}"]`), `package-info field ${key} is read`);
  }
  assert.match(swift, /\.applicationName: presentation\.appName/);
  assert.match(swift, /options\[\.applicationVersion\] = presentation\.version/);
  assert.match(swift, /options\[\.version\] = presentation\.build/);
  assert.match(swift, /options\[\.credits\] = NSAttributedString/);
  assert.match(swift, /lines\.append\("Commit \\\(sourceCommit\)"\)/);
  assert.match(swift, /shortCommit[\s\S]*?identity\.append\(shortCommit\)/);
  assert.match(swift, /identity\.append\("Build \\\(build\)"\)/);
  assert.match(swift, /identity\.append\(channel\)/);
  assert.match(swift, /if let product, product != appName \{ lines\.append\("Product \\\(product\)"\) \}/);
  assert.match(swift, /if let sourceBranch \{ lines\.append\("Branch \\\(sourceBranch\)"\) \}/);
  assert.match(swift, /guard let data = try\? Data\(contentsOf: url\),[\s\S]*?let object = try\? JSONSerialization\.jsonObject\(with: data, options: \[\]\)/);

  // The About path itself is read-only: no network, no exec, no file writes.
  const aboutBlock = swift.slice(swift.indexOf('private struct AboutPackageInfo'), swift.indexOf('private struct AboutPresentation'));
  const showBlock = swift.slice(swift.indexOf('@objc private func showAboutPanel'), swift.indexOf('private func buildMainMenu()'));
  for (const source of [aboutBlock, showBlock]) {
    assert.doesNotMatch(source, /URLSession|Process\(|NSTask|NSAppleScript|NSWorkspace|FileManager\.default\.create|write\(to:/);
  }
  assert.match(swift, /NSApp\.applicationIconImage = icon/); // approved icon path unchanged
  assert.match(swift, /Bundle\.main\.url\(forResource: "Shall", withExtension: "icns"\)/);
  // Existing menus are intact.
  assert.match(swift, /withTitle: "Hide Vanthor"/);
  assert.match(swift, /withTitle: "Quit Vanthor"/);
});

test('VANTHOR ABOUT: Development host transform keeps the About action and produces no double-brand title', async () => {
  const helpers = await import(resolve(ROOT, 'scripts/v64-package-helpers.mjs'));
  const dev = helpers.hostSourceTransform(swift, helpers.channelPlan('development'));
  assert.ok(dev.text.includes('withTitle: "About Vanthor Dev"'));
  assert.ok(dev.text.includes('action: #selector(showAboutPanel(_:))'));
  assert.ok(dev.text.includes('aboutItem.target = self'));
  assert.ok(dev.text.includes('package-info'));
  assert.ok(!dev.text.includes('Vanthor Dev Dev'), 'no double-rewritten brand strings');
  assert.ok(dev.text.includes('"Vanthor", "Vanthor Dev", "Vanthor Beta",'));
});

test('VANTHOR ABOUT: built Swift host renders app name, version/build, full+short commit, channel and falls back safely', { skip: MACOS_NATIVE_BUILD_SKIP }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vanthor-about-native-'));
  try {
    const built = run('bash', [join(ROOT, 'scripts/build-macos-native-host.sh'), '--output', join(tmp, 'build')], { timeout: 300_000 });
    assert.equal(built.status, 0, built.stderr + built.stdout);
    const binary = join(tmp, 'build', 'Vanthor.app', 'Contents/MacOS/ShallHost');
    assert.ok(existsSync(binary), 'native host executable built');
    const binaryBytes = readFileSync(binary);
    assert.ok(binaryBytes.includes(Buffer.from('package-info')), 'host binary carries package-info lookup');
    assert.ok(binaryBytes.includes(Buffer.from('sourceCommit')), 'host binary carries sourceCommit parsing');

    const good = join(tmp, 'package-info.json');
    writeFileSync(good, JSON.stringify({
      schema: 1, product: 'Vanthor', channel: 'development', appName: 'Vanthor Dev',
      version: '0.1.0', build: '301',
      sourceCommit: '1a6c8272652343365d14342575045cc247696691',
      sourceBranch: 'local-first/2026-12-24-steer',
    }));
    const shown = run(binary, ['--about-info', good], { timeout: 15_000 });
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^about: package-info$/m);
    assert.match(shown.stdout, /^appName=Vanthor Dev$/m);
    assert.match(shown.stdout, /^versionLine=Version 0\.1\.0 \(301\)$/m);
    assert.match(shown.stdout, /^fullCommit=1a6c8272652343365d14342575045cc247696691$/m);
    assert.match(shown.stdout, /^shortCommit=1a6c8272$/m);
    assert.match(shown.stdout, /^build=301$/m);
    assert.match(shown.stdout, /^channel=development$/m);
    assert.match(shown.stdout, /^creditLine=Commit 1a6c8272652343365d14342575045cc247696691$/m);
    assert.match(shown.stdout, /^creditLine=1a6c8272 · Build 301 · development$/m);
    assert.match(shown.stdout, /^creditLine=Product Vanthor$/m);
    assert.match(shown.stdout, /^creditLine=Branch local-first\/2026-12-24-steer$/m);

    const missing = run(binary, ['--about-info', join(tmp, 'absent.json')], { timeout: 15_000 });
    assert.equal(missing.status, 0);
    assert.match(missing.stdout, /^about: standard fallback$/m, 'absent metadata falls back to the stock About panel without crashing');

    const malformedPath = join(tmp, 'malformed.json');
    writeFileSync(malformedPath, '{"appName": "Vanthor Dev", this is not json');
    const malformed = run(binary, ['--about-info', malformedPath], { timeout: 15_000 });
    assert.equal(malformed.status, 0);
    assert.match(malformed.stdout, /^about: standard fallback$/m, 'malformed metadata falls back to the stock About panel without crashing');

    const wrongType = join(tmp, 'wrong-type.json');
    writeFileSync(wrongType, JSON.stringify({ appName: 42, version: ['0.1.0'], build: { nope: true }, sourceCommit: 'not-a-sha', channel: null }));
    const tolerant = run(binary, ['--about-info', wrongType], { timeout: 15_000 });
    assert.equal(tolerant.status, 0);
    assert.match(tolerant.stdout, /^about: package-info$/m);
    assert.doesNotMatch(tolerant.stdout, /^fullCommit=/m, 'non-hex commit is ignored instead of displayed');
    assert.doesNotMatch(tolerant.stdout, /^channel=/m, 'non-string channel is ignored');

    const emptyObject = join(tmp, 'empty.json');
    writeFileSync(emptyObject, '{}');
    const fallbackFields = run(binary, ['--about-info', emptyObject], { timeout: 15_000 });
    assert.equal(fallbackFields.status, 0);
    assert.match(fallbackFields.stdout, /^appName=Vanthor$/m, 'missing appName falls back to the bundle Info.plist');
    assert.match(fallbackFields.stdout, /^versionLine=Version \d+\.\d+\.\d+ \(301\)$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Deploy script static contract
// ---------------------------------------------------------------------------

test('VANTHOR DEPLOY: script parses, helper compiles, and required safe-deploy options are present', { skip: MACOS_DEPLOY_SKIP }, () => {
  const syntax = run('/bin/bash', ['-n', DEPLOY_SCRIPT]);
  assert.equal(syntax.status, 0, syntax.stderr);
  const helperSyntax = run(process.execPath, ['--check', DEPLOY_HELPER]);
  assert.equal(helperSyntax.status, 0, helperSyntax.stderr);
  const script = readFileSync(DEPLOY_SCRIPT, 'utf8');
  const helper = readFileSync(DEPLOY_HELPER, 'utf8');
  for (const flag of ['--l4-log', '--sha', '--skip-l4-check', '--dry-run', '--restart', '--target-root', '--state-root', '--port', '--dock-plist']) {
    assert.ok(script.includes(flag), `deploy script documents/handles ${flag}`);
  }
  assert.match(script, /--channel development\s+--output "\$STAGE"[\s\S]*?--no-dmg/);
  assert.match(script, /\[L4\] PASSED \(verified\)/);
  assert.match(helper, /const L4_MARKER = '\[L4\] PASSED \(verified\)'/);
  assert.match(script, /\/bin\/kill -TERM/);
  assert.doesNotMatch(script, /kill -9|killall -9|SIGKILL/, 'deploy only uses graceful SIGTERM; no force kill');
  assert.doesNotMatch(script, /ALLOW_DIRTY|--allow-dirty\)\s*(?:ALLOW|DRY|SKIP|RESTART|shift)/, 'there is no dirty-tree escape hatch');
  assert.doesNotMatch(script, /--force-restart/, 'there is no destructive force-restart flag');
  assert.match(script, /working tree is not clean/);
  assert.match(script, /data-status --db "\$DB"/);
  assert.match(helper, /readOnly: true/, 'prompt_runs are read through a read-only SQLite connection');
  assert.match(helper, /FROM prompt_runs WHERE status = 'running'/);
  assert.match(script, /active prompt run/);
  assert.match(script, /--restart/);
  assert.match(script, /rollback_deploy/);
  assert.match(script, /update-dock/);
  assert.match(script, /lsregister/);
  assert.match(script, /wait-health/);
  assert.match(script, /--title-contains|title/);
  assert.match(script, /SHALL_DEPLOY_OPEN_BIN/);
  assert.ok((statSync(DEPLOY_SCRIPT).mode & 0o111) !== 0, 'deploy script is executable');
  assert.ok((statSync(DEPLOY_HELPER).mode & 0o111) !== 0, 'deploy helper is executable');
  // No repo-writing, remote or credential surfaces in the deploy tooling.
  for (const source of [script, helper]) {
    assert.doesNotMatch(source, /\bgh\s+|git\s+(push|fetch|pull)|https?:\/\/(?!127\.0\.0\.1)/);
    assert.doesNotMatch(source, /security\s+find-(?:generic|internet)-password|\boauth\s+token\b/);
    assert.doesNotMatch(source, /notarytool|--deep.*--sign|codesign --force/);
  }
});

// ---------------------------------------------------------------------------
// Deploy guards (fixture repos, fake bundles, loopback stub servers only)
// ---------------------------------------------------------------------------

test('VANTHOR DEPLOY: a dirty or untracked worktree is refused before build, stop or backup', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld();
  try {
    const untracked = join(world.repo, 'apps/local-runtime/untracked-note.txt');
    writeFileSync(untracked, 'dirty\n');
    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /working tree is not clean/);
    assert.match(res.stderr, /untracked-note\.txt/);
    assert.equal(readPackageInfo(world.app).sourceCommit, OLD_COMMIT);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
    assert.equal(existsSync(world.openLog), false, 'no relaunch for a dirty tree');

    rmSync(untracked);
    writeFileSync(join(world.repo, 'package.json'), readFileSync(join(world.repo, 'package.json'), 'utf8') + '\n');
    const tracked = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run']);
    assert.notEqual(tracked.status, 0);
    assert.match(tracked.stderr, /working tree is not clean/);
    assert.match(tracked.stderr, /package\.json/);

    const escape = deployResult(world, ['--allow-dirty', '--dry-run']);
    assert.notEqual(escape.status, 0, 'there is no dirty-tree escape hatch');
    assert.match(escape.stderr, /unknown option|working tree is not clean/);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: local L4 evidence must contain the verified marker and name HEAD; --skip-l4-check warns loudly', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld();
  try {
    const noLog = deployResult(world, ['--dry-run']);
    assert.notEqual(noLog.status, 0);
    assert.match(noLog.stderr, /local L4 evidence required/);

    const missingMarker = join(world.tmp, 'missing-marker.log');
    writeFileSync(missingMarker, `runs\ncommit ${world.head}\nall good\n`);
    const missing = deployResult(world, ['--l4-log', missingMarker, '--dry-run']);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /does not contain "\[L4\] PASSED \(verified\)"/);

    const wrongSha = join(world.tmp, 'wrong-sha.log');
    writeFileSync(wrongSha, `[L4] PASSED (verified) sha=${'b'.repeat(40)}\n`);
    const mismatched = deployResult(world, ['--l4-log', wrongSha, '--dry-run']);
    assert.notEqual(mismatched.status, 0);
    assert.match(mismatched.stderr, /does not match HEAD/);

    const shaMismatch = deployResult(world, ['--l4-log', world.l4Log, '--sha', 'b'.repeat(40), '--dry-run']);
    assert.notEqual(shaMismatch.status, 0);
    assert.match(shaMismatch.stderr, /--sha b{40} resolves to|not a commit in this checkout/);

    const headOnlyElsewhere = join(world.tmp, 'head-elsewhere.log');
    writeFileSync(headOnlyElsewhere, `HEAD ${world.head}\n[L4] PASSED (verified)\n`);
    const prefix = deployResult(world, ['--l4-log', headOnlyElsewhere, '--sha', world.head.slice(0, 12), '--dry-run']);
    assert.equal(prefix.status, 0, prefix.stderr);
    assert.match(prefix.stderr, /L4 evidence: verified/);

    const skipped = deployResult(world, ['--skip-l4-check', '--dry-run']);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stderr, /WARNING: --skip-l4-check: local L4 verified evidence is NOT checked/);
    assert.match(skipped.stderr, /L4 evidence: SKIPPED/);
    assert.match(skipped.stderr, /dry run OK/);
    assert.equal(readPackageInfo(world.app).sourceCommit, OLD_COMMIT);
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: --dry-run writes nothing, signals nobody, and a running app refuses without --restart', { skip: MACOS_DEPLOY_SKIP }, async () => {
  let world = await makeWorld();
  try {
    const before = readFileSync(join(world.app, 'Contents/Resources/package-info.json'));
    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /DRY RUN — no files written/);
    assert.match(res.stderr, /dry run OK — nothing changed/);
    assert.equal(readFileSync(join(world.app, 'Contents/Resources/package-info.json')).equals(before), true);
    assert.deepEqual(readdirSync(world.targetRoot), [DEV_APP_FILE]);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
    assert.equal(existsSync(world.openLog), false);
    assert.equal(existsSync(world.lsregisterLog), false);
    assert.equal(existsSync(world.killallLog), false);
    assert.equal(existsSync(join(world.stateRoot, 'run/local-runtime.json')), false);
  } finally {
    await cleanupWorld(world);
  }

  world = await makeWorld({ running: true });
  try {
    const startedPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    const refused = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run']);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /is running/);
    assert.match(refused.stderr, /--restart/);

    const refusedReal = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head]);
    assert.notEqual(refusedReal.status, 0);
    assert.match(refusedReal.stderr, /pass --restart/);
    assert.ok(pidAlive(startedPid), 'running fixture is untouched without --restart');
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
    assert.equal(readFileSync(world.openLog, 'utf8').trim().split('\n').length, 1, 'only fixture startup called fake open');
    assert.equal((await waitForHealth(world.port, (h) => h.version === OLD_VERSION))?.version, OLD_VERSION);

    const planned = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run', '--restart']);
    assert.equal(planned.status, 0, planned.stderr);
    assert.match(planned.stderr, /would stop verified old host\/runtime gracefully/);
    assert.ok(pidAlive(startedPid), 'dry-run with --restart still stops nothing');
    assert.equal(readFileSync(world.openLog, 'utf8').trim().split('\n').length, 1, 'dry-run did not relaunch');
    assert.equal(readPackageInfo(world.app).sourceCommit, OLD_COMMIT);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: an active running prompt run refuses before build; queued/waiting are only reported', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({
    rows: [
      { id: 'done', status: 'completed' },
      { id: 'active', status: 'running' },
      { id: 'q', status: 'queued' },
    ],
  });
  try {
    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /active work: 1 prompt run\(s\) have status 'running'/);
    assert.equal(readPackageInfo(world.app).sourceCommit, OLD_COMMIT);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
    assert.deepEqual(readdirSync(world.targetRoot), [DEV_APP_FILE], 'no staging directory was left behind');
    assert.equal(existsSync(world.openLog), false);
  } finally {
    await cleanupWorld(world);
  }

  const world2 = await makeWorld({
    rows: [
      { id: 'done', status: 'completed' },
      { id: 'q', status: 'queued' },
      { id: 'w', status: 'waiting' },
    ],
  });
  try {
    const res = deployResult(world2, ['--skip-l4-check', '--dry-run']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /WARNING: --skip-l4-check/);
    assert.match(res.stderr, /1 queued and 1 waiting prompt run\(s\) exist \(not running; continuing\)/);
    assert.match(res.stderr, /dry run OK/);
  } finally {
    await cleanupWorld(world2);
  }
});

test('VANTHOR DEPLOY: a live child model process or a foreign app on the port refuses the deployment', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({ running: true, startEnv: { FAKE_MODEL_CHILD: '1' } });
  try {
    const oldPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run', '--restart']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /child model process\(es\) still running/);
    assert.match(res.stderr, /child model process\(es\) still running under the Vanthor Dev runtime: \d+\(node\)/);
    assert.ok(pidAlive(oldPid), 'the running fixture is not stopped');
    assert.equal(readPackageInfo(world.app).sourceCommit, OLD_COMMIT);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
  } finally {
    await cleanupWorld(world);
  }

  const world2 = await makeWorld();
  const otherApp = join(world2.tmp, 'Other.app');
  writeAppFixture(otherApp, { version: '0.1.0', build: '301', commit: 'c'.repeat(40), branch: 'stable-fixture', port: world2.port, repo: world2.repo });
  const otherInfo = readPackageInfo(otherApp);
  otherInfo.appName = 'Vanthor';
  otherInfo.channel = 'stable';
  otherInfo.bundleId = 'com.shall.controlcenter.personal';
  writeFileSync(join(otherApp, 'Contents/Resources/package-info.json'), JSON.stringify(otherInfo, null, 2) + '\n');
  const otherState = join(world2.tmp, 'other-state');
  mkdirSync(join(otherState, 'run'), { recursive: true });
  mkdirSync(join(otherState, 'data'), { recursive: true });
  const other = spawn(process.execPath, [
    join(otherApp, 'Contents/Resources/runtime/fake-server.mjs'),
    '--port', String(world2.port), '--app', otherApp, '--state-root', otherState,
  ], { stdio: 'ignore', detached: true });
  other.unref();
  try {
    const health = await waitForHealth(world2.port, (h) => h.app === 'Vanthor');
    assert.equal(health?.app, 'Vanthor');
    const res = deployResult(world2, ['--l4-log', world2.l4Log, '--sha', world2.head, '--dry-run', '--restart']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /port \d+ is answering as 'Vanthor' \(not Vanthor Dev\)/);
    assert.ok(pidAlive(other.pid), 'foreign server is not stopped');
    assert.equal(readPackageInfo(world2.app).sourceCommit, OLD_COMMIT);
    assert.equal(existsSync(join(world2.stateRoot, 'deploy-backups')), false);
  } finally {
    try { process.kill(other.pid, 'SIGTERM'); } catch { /* gone */ }
    await sleep(300);
    try { process.kill(other.pid, 'SIGKILL'); } catch { /* gone */ }
    await cleanupWorld(world2);
  }
});

test('VANTHOR DEPLOY: verified deploy backs up, stops old via SIGTERM, swaps bundle, updates Dock, relaunches and checks health/title/commit', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({ running: true, rows: [{ id: 'done', status: 'completed' }, { id: 'q', status: 'queued' }] });
  try {
    const oldPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    assert.ok(pidAlive(oldPid));
    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--restart']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stderr, /stopping verified old host\/runtime gracefully \(SIGTERM\)/);
    assert.match(res.stderr, /old host\/runtime stopped gracefully/);
    assert.match(res.stderr, /run PID record already names the runtime root that will start; left for the CLI's own stale-PID replacement/);
    assert.match(res.stderr, /LaunchServices registered/);
    assert.match(res.stderr, /Dock tile file-label updated to 'Vanthor Dev'/);
    assert.match(res.stderr, /health verified: app=Vanthor Dev version=0\.1\.0/);
    assert.match(res.stderr, /DEPLOYED Vanthor Dev 0\.1\.0 \(301\) commit /);

    const installed = readPackageInfo(world.app);
    assert.equal(installed.sourceCommit, world.head);
    assert.equal(installed.version, '0.1.0');
    assert.equal(installed.build, '301');
    assert.equal(installed.channel, 'development');
    assert.equal(installed.port, world.port);
    assert.equal(installed.appName, DEV_APP_NAME);
    assert.equal(installed.bundleId, DEV_BUNDLE_ID);
    assert.equal(jsonPlist(world.app, 'CFBundleIdentifier'), DEV_BUNDLE_ID);
    assert.equal(jsonPlist(world.app, 'CFBundleDisplayName'), DEV_APP_NAME);
    assert.equal(jsonPlist(world.app, 'CFBundleShortVersionString'), '0.1.0');
    assert.equal(jsonPlist(world.app, 'CFBundleVersion'), '301');
    assert.equal(jsonPlist(world.app, 'CFBundleExecutable'), 'Shall');

    const targetEntries = readdirSync(world.targetRoot);
    const appBackupNames = targetEntries.filter((name) => name.startsWith(`.${DEV_APP_FILE}.backup-`));
    assert.equal(appBackupNames.length, 1);
    const oldBackup = join(world.targetRoot, appBackupNames[0]);
    assert.equal(readPackageInfo(oldBackup).sourceCommit, OLD_COMMIT);
    assert.equal(readPackageInfo(oldBackup).version, OLD_VERSION);
    assert.ok(!targetEntries.some((name) => name.startsWith('.shall-deploy-dev.')), 'staging dir cleaned up');
    assert.ok(targetEntries.includes(DEV_APP_FILE));

    const backupsRoot = join(world.stateRoot, 'deploy-backups');
    const backupNames = readdirSync(backupsRoot);
    assert.equal(backupNames.length, 1);
    const backupDir = join(backupsRoot, backupNames[0]);
    const backupFiles = readdirSync(backupDir);
    for (const name of ['shall-control-center.db', 'runtime-config', 'cli-profile-config', 'com.apple.dock.plist', 'deploy-receipt.json']) {
      assert.ok(backupFiles.includes(name), `missing backup ${name}`);
    }
    assert.ok(!backupFiles.some((name) => name.startsWith('local-runtime.json.retired-')), 'same-root update leaves stale PID replacement to the CLI');
    assert.equal(run('/usr/bin/sqlite3', [join(backupDir, 'shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '2');
    assert.equal(readFileSync(join(backupDir, 'runtime-config'), 'utf8'), readFileSync(join(world.stateRoot, 'runtime-config'), 'utf8'));
    assert.equal(readFileSync(join(backupDir, 'cli-profile-config'), 'utf8'), readFileSync(join(world.stateRoot, 'cli-profile-config'), 'utf8'));
    const receipt = JSON.parse(readFileSync(join(backupDir, 'deploy-receipt.json'), 'utf8'));
    assert.equal(receipt.sourceCommit, world.head);
    assert.equal(receipt.version, '0.1.0');
    assert.equal(receipt.build, '301');
    assert.equal(receipt.l4Skipped, false);
    assert.equal(realpathSync(receipt.previousAppBackup), realpathSync(oldBackup));
    assert.equal(receipt.backupDirectory, backupDir);

    assert.equal(run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim(), 'Vanthor Dev');
    assert.equal(run('/usr/bin/plutil', ['-extract', 'persistent-apps.1.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim(), 'Other');
    const dockXml = run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', world.dock]).stdout;
    assert.match(dockXml, /<data>\s*AQIDBA==\s*<\/data>/, 'Dock plist data values survive the label rewrite');
    assert.equal(run('/usr/bin/plutil', ['-extract', 'orientation', 'raw', '-o', '-', world.dock]).stdout.trim(), 'bottom');

    assert.ok(!pidAlive(oldPid), 'old runtime exited after SIGTERM');
    const openLines = readFileSync(world.openLog, 'utf8').trim().split('\n');
    assert.equal(openLines.length, 2, 'fixture startup + deployment relaunch');
    assert.equal(realpathSync(openLines[1]), realpathSync(world.app), 'new launch uses the stable technical app path');
    assert.ok(readFileSync(world.lsregisterLog, 'utf8').includes(`-f ${realpathSync(world.app)}`), 'LaunchServices registered the installed app');
    assert.equal(readFileSync(world.killallLog, 'utf8').trim(), 'Dock');
    const newRun = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8'));
    assert.notEqual(newRun.pid, oldPid);
    assert.ok(pidAlive(newRun.pid));
    assert.equal(newRun.repoRoot, join(realpathSync(world.app), 'Contents/Resources/runtime'), 'new runtime records the canonical bundled-runtime root');
    assert.equal(newRun.entry, join(realpathSync(world.app), 'Contents/Resources/runtime/apps/local-runtime/src/server.js'));
    const newHealth = await waitForHealth(world.port, (h) => h.version === '0.1.0');
    assert.equal(newHealth.app, DEV_APP_NAME);
    const page = await (await fetch(`http://127.0.0.1:${world.port}/`)).text();
    assert.match(page, /<title>Vanthor Dev — Workspace<\/title>/);
    assert.equal(run('/usr/bin/sqlite3', [join(world.stateRoot, 'data/shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '2');
    assert.equal(existsSync(join(world.stateRoot, 'run/local-runtime.json')), true);
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: failed health/title verification rolls back the old app, data and Dock, relaunches it, and keeps the failed build', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({ running: true });
  try {
    const oldPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    const res = deployResult(
      world,
      ['--l4-log', world.l4Log, '--sha', world.head, '--restart', '--health-timeout', '2'],
      { FAKE_TITLE: 'Not the product', FAKE_MUTATE_DB: '1' },
    );
    assert.notEqual(res.status, 0, 'broken title must fail the deployment');
    assert.match(res.stderr, /ROLLING BACK to the previous app/);
    assert.match(res.stderr, /previous app restored/);
    assert.match(res.stderr, /ROLLED BACK/);
    assert.match(res.stderr, /did not pass loopback health\/title\/commit verification/);

    const restored = readPackageInfo(world.app);
    assert.equal(restored.sourceCommit, OLD_COMMIT, 'old app bundle is back at the stable path');
    assert.equal(restored.version, OLD_VERSION);
    const entries = readdirSync(world.targetRoot);
    assert.ok(entries.includes(DEV_APP_FILE));
    assert.ok(entries.some((name) => name.startsWith(`.${DEV_APP_FILE}.failed-`)), 'failed new app kept for inspection');
    assert.ok(!entries.some((name) => name.startsWith(`.${DEV_APP_FILE}.backup-`)), 'old app backup consumed by rollback');
    assert.ok(!pidAlive(oldPid));

    const backupsRoot = join(world.stateRoot, 'deploy-backups');
    const backupDir = join(backupsRoot, readdirSync(backupsRoot)[0]);
    assert.ok(existsSync(join(backupDir, 'shall-control-center.db')));
    assert.ok(existsSync(join(backupDir, 'com.apple.dock.plist')));
    assert.equal(existsSync(join(backupDir, 'deploy-receipt.json')), false, 'no success receipt for a rolled-back deploy');

    const openLines = readFileSync(world.openLog, 'utf8').trim().split('\n');
    assert.equal(openLines.length, 3, 'fixture old start + failed new launch + rollback relaunch');
    assert.equal(realpathSync(openLines[2]), realpathSync(openLines[0]));
    const oldAgain = await waitForHealth(world.port, (h) => h.version === OLD_VERSION, 8000);
    assert.equal(oldAgain?.version, OLD_VERSION, 'old app was relaunched after rollback');
    assert.equal(run('/usr/bin/sqlite3', [join(world.stateRoot, 'data/shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '2', 'pre-launch DB snapshot restored, then the old app relaunch appended its own row only');

    const label = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim();
    assert.equal(label, 'Shall Control Center Dev', 'Dock label restored from the exported backup');
    const lsLines = readFileSync(world.lsregisterLog, 'utf8').trim().split('\n');
    assert.ok(lsLines.length >= 2, 'LaunchServices re-registered the restored app');
    assert.ok(lsLines[lsLines.length - 1].includes('-f '));
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: legacy Shall Control Center Dev.app install migrates to Vanthor Dev.app with hidden old-name backup, legacy health/process alias, Dock relocation and untouched data', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({
    running: true,
    legacyApp: true,
    oldAppName: 'Shall Control Center Dev',
    startEnv: { FAKE_TITLE: 'Shall Control Center Dev — Workspace' },
  });
  try {
    const oldPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    assert.ok(pidAlive(oldPid));
    const canonicalApp = join(world.targetRoot, DEV_APP_FILE);
    const legacyActiveApp = world.legacyAppPath;
    assert.ok(existsSync(legacyActiveApp), 'fixture starts from the legacy installed filename');
    assert.equal(existsSync(canonicalApp), false, 'no canonical Vanthor Dev.app before migration');
    assert.equal(run('/usr/bin/sqlite3', [join(world.stateRoot, 'data/shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '1');

    const planned = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--dry-run', '--restart']);
    assert.equal(planned.status, 0, planned.stderr);
    const expectedRetirePattern = new RegExp(`would retire the stale run PID record ${world.stateRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/run/local-runtime\\.json -> ${world.stateRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/deploy-backups/<timestamp>/local-runtime\\.json\\.retired-before-migration-pid${oldPid}\\.json after the old host/runtime stops and the recorded port is closed \\(recorded root ${legacyActiveApp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Contents/Resources/runtime; recorded endpoint http://127\\.0\\.0\\.1:${world.port}/\\)`);
    assert.match(planned.stderr, expectedRetirePattern);
    assert.ok(pidAlive(oldPid), 'dry-run does not stop the old app');
    assert.equal(JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid, oldPid, 'dry-run leaves the PID record in place');
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false, 'dry-run writes no backup');

    const res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--restart']);
    assert.equal(res.status, 0, `legacy migration deploy failed:\n${res.stderr}\n${res.stdout}`);
    assert.match(res.stderr, /existing legacy app: .*migrating to Vanthor Dev\.app/);
    assert.match(res.stderr, /stopping verified old host\/runtime gracefully \(SIGTERM\)/);
    assert.match(res.stderr, new RegExp(`stale run PID record retired: ${world.stateRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/run/local-runtime\\.json -> .*/deploy-backups/[^/]+/local-runtime\\.json\\.retired-before-migration-pid${oldPid}\\.json \\(recorded root ${legacyActiveApp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Contents/Resources/runtime; pid ${oldPid} not running; recorded port closed\\)`));
    assert.match(res.stderr, /legacy app migrated to hidden backup: /);
    assert.match(res.stderr, /Dock tile file-label updated to 'Vanthor Dev'/);
    assert.match(res.stderr, /health verified: app=Vanthor Dev version=0\.1\.0/);
    assert.match(res.stderr, /DEPLOYED Vanthor Dev 0\.1\.0 \(301\) commit /);

    assert.equal(existsSync(canonicalApp), true, 'canonical Vanthor Dev.app installed');
    assert.equal(existsSync(legacyActiveApp), false, 'legacy active filename retired to its hidden backup');
    const entries = readdirSync(world.targetRoot);
    const legacyBackups = entries.filter((name) => name.startsWith(`.${LEGACY_DEV_APP_FILE}.backup-`));
    assert.equal(legacyBackups.length, 1, 'legacy bundle preserved under a hidden old-name backup');
    const legacyBackup = join(world.targetRoot, legacyBackups[0]);
    assert.equal(readPackageInfo(legacyBackup).sourceCommit, OLD_COMMIT);
    assert.equal(readPackageInfo(legacyBackup).appName, 'Shall Control Center Dev');
    assert.ok(!entries.some((name) => name.startsWith(`.${DEV_APP_FILE}.backup-`)), 'there was no previous canonical bundle to back up');
    assert.ok(!entries.some((name) => name.startsWith('.shall-deploy-dev.')), 'staging dir cleaned up');

    const installed = readPackageInfo(canonicalApp);
    assert.equal(installed.sourceCommit, world.head);
    assert.equal(installed.appName, DEV_APP_NAME);
    assert.equal(jsonPlist(canonicalApp, 'CFBundleIdentifier'), DEV_BUNDLE_ID);
    assert.equal(jsonPlist(canonicalApp, 'CFBundleDisplayName'), DEV_APP_NAME);

    // Existing profile/data/log locations are untouched: same database path and rows.
    assert.equal(run('/usr/bin/sqlite3', [join(world.stateRoot, 'data/shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '1');
    assert.equal(existsSync(join(world.stateRoot, 'runtime-config')), true);
    assert.equal(existsSync(join(world.stateRoot, 'cli-profile-config')), true);

    const backupDir = join(world.stateRoot, 'deploy-backups', readdirSync(join(world.stateRoot, 'deploy-backups'))[0]);
    const retiredNames = readdirSync(backupDir).filter((name) => name.startsWith('local-runtime.json.retired-before-migration-'));
    assert.equal(retiredNames.length, 1, 'the stale legacy-root PID record is quarantined in the deploy backup directory');
    const retiredRecord = JSON.parse(readFileSync(join(backupDir, retiredNames[0]), 'utf8'));
    assert.equal(retiredRecord.pid, oldPid);
    assert.equal(retiredRecord.repoRoot, join(legacyActiveApp, 'Contents/Resources/runtime'));
    assert.equal(retiredRecord.entry, join(legacyActiveApp, 'Contents/Resources/runtime/apps/local-runtime/src/server.js'));
    const receipt = JSON.parse(readFileSync(join(backupDir, 'deploy-receipt.json'), 'utf8'));
    assert.equal(receipt.sourceCommit, world.head);
    assert.equal(receipt.target, canonicalApp);
    assert.equal(realpathSync(receipt.previousAppBackup), realpathSync(legacyBackup));
    assert.ok(receipt.legacyAppBackup, 'receipt records the legacy hidden backup');
    assert.equal(realpathSync(receipt.legacyAppBackup), realpathSync(legacyBackup));
    assert.equal(receipt.legacyAppMigrated, true);
    assert.equal(receipt.appName, DEV_APP_NAME);

    assert.equal(run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim(), 'Vanthor Dev');
    const dockURL = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-data._CFURLString', 'raw', '-o', '-', world.dock]).stdout.trim();
    assert.equal(dockURL, `${pathToFileURL(realpathSync(canonicalApp)).href}/`, 'legacy Dock tile URL is relocated to the canonical Vanthor Dev.app');
    assert.equal(run('/usr/bin/plutil', ['-extract', 'persistent-apps.1.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim(), 'Other', 'other Dock tiles untouched');

    assert.ok(!pidAlive(oldPid), 'old legacy host/runtime stopped after SIGTERM');
    const openLines = readFileSync(world.openLog, 'utf8').trim().split('\n');
    assert.equal(openLines.length, 2, 'fixture legacy start + new canonical relaunch');
    assert.equal(resolve(openLines[0]), legacyActiveApp, 'initial fixture launch used the legacy installed path (now retired)');
    assert.equal(realpathSync(openLines[1]), realpathSync(canonicalApp));
    assert.ok(readFileSync(world.lsregisterLog, 'utf8').includes(`-f ${realpathSync(canonicalApp)}`), 'LaunchServices registered the canonical app');
    const newHealth = await waitForHealth(world.port, (h) => h.version === '0.1.0');
    assert.equal(newHealth.app, DEV_APP_NAME);
    const newRun = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8'));
    assert.notEqual(newRun.pid, oldPid);
    assert.equal(newRun.repoRoot, join(realpathSync(canonicalApp), 'Contents/Resources/runtime'), 'the migrated app starts from the canonical bundled-runtime root');
    assert.equal(newRun.entry, join(realpathSync(canonicalApp), 'Contents/Resources/runtime/apps/local-runtime/src/server.js'));
    assert.ok(pidAlive(newRun.pid));
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: an invalid or foreign run PID record refuses the legacy migration before anything is built, stopped or replaced', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({
    running: true,
    legacyApp: true,
    oldAppName: LEGACY_DEV_APP_NAME,
    startEnv: { FAKE_TITLE: `${LEGACY_DEV_APP_NAME} — Workspace` },
  });
  try {
    const runJson = join(world.stateRoot, 'run/local-runtime.json');
    const oldPid = JSON.parse(readFileSync(runJson, 'utf8')).pid;
    const canonicalApp = join(world.targetRoot, DEV_APP_FILE);
    assert.ok(pidAlive(oldPid));

    writeFileSync(runJson, '{not valid json\n');
    let res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--restart']);
    assert.notEqual(res.status, 0, 'an invalid PID record must refuse the migration');
    assert.match(res.stderr, /run PID record is not valid JSON/);
    assert.match(res.stderr, /cannot migrate safely/);
    assert.ok(pidAlive(oldPid), 'the running old app was not signalled');
    assert.equal(existsSync(world.legacyAppPath), true);
    assert.equal(existsSync(canonicalApp), false);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false, 'refusal happened before backups');
    assert.equal(readFileSync(world.openLog, 'utf8').trim().split('\n').length, 1, 'no relaunch was attempted');

    const foreignRoot = join(world.tmp, 'Somewhere Else.app/Contents/Resources/runtime');
    const foreign = {
      schema: 1,
      pid: oldPid,
      port: null,
      requestedPort: 0,
      host: '127.0.0.1',
      url: null,
      repoRoot: foreignRoot,
      entry: join(foreignRoot, 'apps/local-runtime/src/server.js'),
      state: 'starting',
      startedAt: new Date().toISOString(),
      cockpitAutostart: false,
    };
    writeFileSync(runJson, `${JSON.stringify(foreign, null, 2)}\n`);
    const foreignRaw = readFileSync(runJson, 'utf8');
    res = deployResult(world, ['--l4-log', world.l4Log, '--sha', world.head, '--restart']);
    assert.notEqual(res.status, 0, 'a PID record for another runtime root must refuse the migration');
    assert.match(res.stderr, /belongs to a different runtime root/);
    assert.match(res.stderr, /cannot migrate safely/);
    assert.equal(readFileSync(runJson, 'utf8'), foreignRaw, 'the unrelated PID record is never modified');
    assert.ok(pidAlive(oldPid), 'the running old app was not signalled');
    assert.equal(existsSync(canonicalApp), false);
    assert.equal(existsSync(join(world.stateRoot, 'deploy-backups')), false);
    assert.equal(readFileSync(world.openLog, 'utf8').trim().split('\n').length, 1);
    assert.deepEqual(readdirSync(world.targetRoot), [LEGACY_DEV_APP_FILE], 'nothing was staged or replaced');
  } finally {
    await cleanupWorld(world);
  }
});

test('VANTHOR DEPLOY: failed legacy migration rolls back to the original Shall Control Center Dev.app path, restores Dock/DB and keeps only the failed new bundle', { skip: MACOS_DEPLOY_SKIP }, async () => {
  const world = await makeWorld({
    running: true,
    legacyApp: true,
    oldAppName: 'Shall Control Center Dev',
    startEnv: { FAKE_TITLE: 'Shall Control Center Dev — Workspace' },
  });
  try {
    const oldPid = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8')).pid;
    const canonicalApp = join(world.targetRoot, DEV_APP_FILE);
    const legacyActiveApp = world.legacyAppPath;
    const res = deployResult(
      world,
      ['--l4-log', world.l4Log, '--sha', world.head, '--restart', '--health-timeout', '2'],
      { FAKE_TITLE: 'Not the product', FAKE_MUTATE_DB: '1' },
    );
    assert.notEqual(res.status, 0, 'broken title must fail the migration deployment');
    assert.match(res.stderr, /ROLLING BACK to the previous app/);
    assert.match(res.stderr, /previous legacy app restored at /);
    assert.match(res.stderr, new RegExp(`rollback: stale run PID record from the failed new app retired: ${world.stateRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/run/local-runtime\\.json -> .*/deploy-backups/[^/]+/local-runtime\\.json\\.retired-after-rollback-pid\\d+\\.json`));
    assert.match(res.stderr, /ROLLED BACK/);
    assert.match(res.stderr, /did not pass loopback health\/title\/commit verification/);

    assert.ok(existsSync(legacyActiveApp), 'legacy bundle restored at its original installed path');
    assert.equal(existsSync(canonicalApp), false, 'no canonical bundle left active after rollback');
    const restored = readPackageInfo(legacyActiveApp);
    assert.equal(restored.sourceCommit, OLD_COMMIT, 'old legacy app is back at the stable legacy path');
    assert.equal(restored.version, OLD_VERSION);
    assert.equal(restored.appName, 'Shall Control Center Dev');
    const entries = readdirSync(world.targetRoot);
    assert.ok(entries.includes(LEGACY_DEV_APP_FILE));
    assert.ok(entries.some((name) => name.startsWith(`.${DEV_APP_FILE}.failed-`)), 'failed new canonical app kept for inspection');
    assert.ok(!entries.some((name) => name.startsWith(`.${DEV_APP_FILE}.backup-`)));
    assert.ok(!entries.some((name) => name.startsWith(`.${LEGACY_DEV_APP_FILE}.backup-`)), 'legacy backup consumed by rollback');
    assert.ok(!pidAlive(oldPid));

    const backupsRoot = join(world.stateRoot, 'deploy-backups');
    const backupDir = join(backupsRoot, readdirSync(backupsRoot)[0]);
    assert.ok(existsSync(join(backupDir, 'shall-control-center.db')));
    assert.ok(existsSync(join(backupDir, 'com.apple.dock.plist')));
    assert.equal(existsSync(join(backupDir, 'deploy-receipt.json')), false, 'no success receipt for a rolled-back migration');
    const rollbackRetired = readdirSync(backupDir).filter((name) => name.startsWith('local-runtime.json.retired-after-rollback-'));
    assert.equal(rollbackRetired.length, 1, 'the failed new app PID record is quarantined before the old bundle relaunches');
    const rollbackRecord = JSON.parse(readFileSync(join(backupDir, rollbackRetired[0]), 'utf8'));
    assert.equal(rollbackRecord.repoRoot, join(canonicalApp, 'Contents/Resources/runtime'), 'the retired rollback record named the new canonical runtime root');
    assert.notEqual(rollbackRecord.pid, oldPid);
    assert.equal(existsSync(canonicalApp), false, 'quarantined record is not recreated for the removed canonical bundle');

    const openLines = readFileSync(world.openLog, 'utf8').trim().split('\n');
    assert.equal(openLines.length, 3, 'fixture legacy start + failed new canonical launch + rollback relaunch of the legacy bundle');
    assert.equal(realpathSync(openLines[2]), realpathSync(openLines[0]), 'rollback relaunches the restored legacy bundle path');
    assert.equal(realpathSync(openLines[2]), realpathSync(legacyActiveApp));
    const oldAgain = await waitForHealth(world.port, (h) => h.version === OLD_VERSION, 8000);
    assert.equal(oldAgain?.version, OLD_VERSION, 'old legacy app was relaunched after rollback');
    assert.equal(oldAgain?.app, 'Shall Control Center Dev', 'relaunched old app still answers with its legacy health label');
    const restoredRun = JSON.parse(readFileSync(join(world.stateRoot, 'run/local-runtime.json'), 'utf8'));
    assert.notEqual(restoredRun.pid, oldPid);
    assert.equal(restoredRun.repoRoot, join(realpathSync(legacyActiveApp), 'Contents/Resources/runtime'), 'the restored legacy app starts from its original runtime root');
    assert.ok(pidAlive(restoredRun.pid));
    // Pre-launch snapshot restored (1 row), then the relaunched old server appended its own row.
    assert.equal(run('/usr/bin/sqlite3', [join(world.stateRoot, 'data/shall-control-center.db'), 'select count(*) from prompt_runs']).stdout.trim(), '2');

    assert.equal(run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-label', 'raw', '-o', '-', world.dock]).stdout.trim(), 'Shall Control Center Dev', 'Dock label restored from the exported backup');
    const dockURL = run('/usr/bin/plutil', ['-extract', 'persistent-apps.0.tile-data.file-data._CFURLString', 'raw', '-o', '-', world.dock]).stdout.trim();
    assert.equal(realpathSync(fileURLToPath(dockURL)), realpathSync(legacyActiveApp), 'Dock tile URL restored to the legacy bundle path');
    const lsLines = readFileSync(world.lsregisterLog, 'utf8').trim().split('\n');
    assert.ok(lsLines.length >= 2, 'LaunchServices re-registered the restored app');
    assert.ok(lsLines[lsLines.length - 1].includes(`-f ${realpathSync(legacyActiveApp)}`), 'LaunchServices re-registered the restored legacy path');
  } finally {
    await cleanupWorld(world);
  }
});
