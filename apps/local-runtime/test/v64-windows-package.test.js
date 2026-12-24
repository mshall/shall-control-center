// V6.4 - Windows x64 portable package: static/unit contract + launcher-host integration.
//
// What runs by default (no network, no Windows, no PowerShell needed):
//   - channel plans, port/profile isolation, .cmd template rendering
//   - ASCII / contract checks on packaging/windows/*.ps1 and the .cmd templates
//   - PE32+ x64 validator (synthetic PE + Mach-O/ELF negatives; cached node.exe when present)
//   - ZIP writer/reader round-trip, determinism, path traversal rejection
//   - launcher-host config/authorisation helpers
//   - launcher-host lifecycle using the LOCAL Node.js and the unchanged runtime:
//     start on a free loopback port, ignore ambient SHALL_* values, single
//     instance, token-protected control endpoint, graceful shutdown, cleanup
//
// Opt-in full build (network + npm ci + Node win-x64 download/cache):
//   SHALL_WINDOWS_PACKAGE_E2E=1 node --test apps/local-runtime/test/v64-windows-package.test.js
//
// Honest limit: nothing here executes the PowerShell launchers or node.exe on
// Windows. Real Windows execution is UNVERIFIED (see
// docs/implementation/workstreams/v64-windows.md for the manual matrix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_NODE_VERSION, NODE_CHECKSUMS, WINDOWS_CHANNEL_PORTS, ZIP_EPOCH, createZip, crc32,
  defaultNodeCacheDir, extractZipEntries, inspectPeX64, readZipDirectory, renderWindowsTemplate,
  toCrlf, validateArchivePath, verifyWindowsZip, windowsChannelPlan,
} from '../../../scripts/build-windows-portable.mjs';
import { isAuthorized, parseHostArgs, validateRuntimeConfig } from '../../../packaging/windows/launcher-host.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TEMPLATE_DIR = join(REPO, 'packaging/windows');
const HOST_MODULE = join(TEMPLATE_DIR, 'launcher-host.mjs');
const SERVER_ENTRY = join(REPO, 'apps/local-runtime/src/server.js');
const BUILDER = join(REPO, 'scripts/build-windows-portable.mjs');
const WINDOWS_E2E = process.env.SHALL_WINDOWS_PACKAGE_E2E === '1';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function textOf(relativePath) {
  return readFileSync(join(TEMPLATE_DIR, relativePath), 'utf8');
}

function isAscii(buffer) {
  for (const byte of buffer) if (byte > 0x7f) return false;
  return true;
}

function syntheticPeX64() {
  const buffer = Buffer.alloc(0x200, 0x90);
  buffer.write('MZ', 0, 'latin1');
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write('PE\u0000\u0000', 0x80, 'latin1');
  buffer.writeUInt16LE(0x8664, 0x84);
  buffer.writeUInt16LE(0x20b, 0x80 + 24);
  return buffer;
}

function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.unref();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolveWait) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveWait({ code: child.exitCode, signal: child.signalCode, timedOut: false });
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolveWait({ code: child.exitCode, signal: child.signalCode, timedOut: true });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveWait({ code, signal, timedOut: false });
    });
  });
}

async function pollHealth(port, child, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'not tried';
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return { ok: false, reason: `host exited early (${child.exitCode ?? child.signalCode})` };
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
        redirect: 'error', signal: AbortSignal.timeout(1500), headers: { accept: 'application/json' },
      });
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === 'ok' && (String(body.app).startsWith('Vanthor') || String(body.app).startsWith('Shall Control Center'))) {
          return { ok: true, body };
        }
        lastReason = `unexpected payload ${JSON.stringify(body).slice(0, 120)}`;
      } else {
        lastReason = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastReason = error?.cause?.code || error?.message || 'fetch failed';
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 150));
  }
  return { ok: false, reason: `timeout (${lastReason})` };
}

// ---------------------------------------------------------------------------
// Channel plans + templates
// ---------------------------------------------------------------------------

test('Windows channel plans isolate Stable and Development on ports 3997/3998', () => {
  const stable = windowsChannelPlan('stable');
  const development = windowsChannelPlan('development');

  assert.equal(stable.channel, 'stable');
  assert.equal(development.channel, 'development');
  assert.equal(stable.appName, 'Vanthor');
  assert.equal(development.appName, 'Vanthor Dev');
  assert.equal(stable.port, 3997);
  assert.equal(development.port, 3998);
  assert.deepEqual(WINDOWS_CHANNEL_PORTS, { stable: 3997, development: 3998 });
  assert.equal(stable.profileName, 'shall-control-center');
  assert.equal(development.profileName, 'shall-control-center-dev');
  assert.notEqual(stable.profileName, development.profileName);
  assert.notEqual(stable.mutexName, development.mutexName);
  assert.match(stable.mutexName, /^Local\\ShallControlCenter-stable$/);
  assert.equal(stable.launcherFile, 'Vanthor.cmd');
  assert.equal(stable.stopLauncherFile, 'Stop Vanthor.cmd');
  assert.equal(development.launcherFile, 'Vanthor Dev.cmd');
  assert.equal(stable.iconFile, 'Vanthor.ico');
  assert.match(stable.artifactBase, /-windows-x64-portable$/);
  assert.equal(stable.rootDirectory, stable.artifactBase);
  assert.equal(stable.zipFileName, `${stable.artifactBase}.zip`);
  assert.notEqual(stable.rootDirectory, development.rootDirectory);
  assert.equal(windowsChannelPlan('stable', { port: 4100 }).port, 4100);
  assert.throws(() => windowsChannelPlan('nightly'), /unknown channel/);
  assert.throws(() => windowsChannelPlan('stable', { port: 70000 }), /integer from 1 to 65535/);
});

test('Windows .cmd templates render per channel with CRLF and no placeholders left', () => {
  const stable = windowsChannelPlan('stable');
  const development = windowsChannelPlan('development');
  const startTemplate = readFileSync(join(TEMPLATE_DIR, 'launch.cmd'), 'utf8');
  const stopTemplate = readFileSync(join(TEMPLATE_DIR, 'stop.cmd'), 'utf8');

  assert.match(startTemplate, /__APP_NAME__/);
  assert.match(startTemplate, /__CHANNEL__/);
  assert.match(startTemplate, /-Channel __CHANNEL__/);
  assert.match(startTemplate, /packaging\\windows\\launch\.ps1/);
  assert.match(startTemplate, /powershell\.exe/);
  assert.match(startTemplate, /-ExecutionPolicy Bypass/);
  assert.match(stopTemplate, /packaging\\windows\\stop\.ps1/);

  for (const plan of [stable, development]) {
    for (const [template, expectedScript] of [[startTemplate, 'launch.ps1'], [stopTemplate, 'stop.ps1']]) {
      const rendered = toCrlf(renderWindowsTemplate(template, plan));
      assert.ok(rendered.startsWith('@echo off\r\n'));
      assert.ok(rendered.includes(`-Channel ${plan.channel} `), `${plan.channel} must be passed to ${expectedScript}`);
      assert.ok(rendered.includes(`packaging\\windows\\${expectedScript}`));
      assert.ok(rendered.includes('%~dp0'));
      assert.ok(!rendered.includes('__'), 'no template placeholder may survive rendering');
      assert.ok(!/(?<!\r)\n/.test(rendered), 'rendered .cmd must be CRLF-only');
      assert.ok(rendered.includes(`${plan.appName}`), 'rendered launcher comment carries the channel app name');
    }
  }
  assert.notEqual(
    renderWindowsTemplate(startTemplate, stable),
    renderWindowsTemplate(startTemplate, development),
  );
  assert.equal(toCrlf(toCrlf('a\nb')), 'a\r\nb');
});

test('Windows PowerShell launchers are ASCII-only and contain the required lifecycle contract', () => {
  for (const name of ['launch.ps1', 'stop.ps1', 'launcher-host.mjs']) {
    const buffer = readFileSync(join(TEMPLATE_DIR, name));
    assert.ok(buffer.length > 1000, `${name} looks truncated`);
    if (name.endsWith('.ps1')) {
      assert.ok(isAscii(buffer), `${name} must stay ASCII for Windows PowerShell 5.1`);
      const text = buffer.toString('utf8');
      assert.ok(!text.includes('/Users/'), 'no author-machine absolute paths');
      assert.ok(!/Invoke-Expression|\biex\b|cmd\.exe\s+\/c/i.test(text), 'no shell evaluation');
      assert.equal((text.match(/\{/g) || []).length, (text.match(/\}/g) || []).length, `${name} has unbalanced braces`);
      assert.equal((text.match(/\(/g) || []).length, (text.match(/\)/g) || []).length, `${name} has unbalanced parentheses`);
    }
  }

  const launch = textOf('launch.ps1');
  for (const needle of [
    'LocalApplicationData', 'ShallControlCenter', 'runtime-config.json', 'runtime.log', 'launcher.log',
    'Local\\ShallControlCenter-', 'System.Threading.Mutex', 'Test-LoopbackPortFree', '-WindowStyle Hidden',
    'launcher-host.mjs', '/api/v1/health', '--app=', 'msedge.exe', 'chrome.exe', '--user-data-dir',
    'Start-Process $url', 'default-browser-tab', 'ConvertTo-Json', 'NoPause',
  ]) {
    assert.ok(launch.includes(needle), `launch.ps1 is missing: ${needle}`);
  }
  assert.ok(!launch.includes('Start-Process $NodeExe -ArgumentList'), 'launcher must build a quoted argument line');
  const stop = textOf('stop.ps1');
  for (const needle of [
    '/shutdown', 'Bearer', 'Win32_Process', 'launcher-host.mjs', 'runtime-config.json',
    'Stop-Process -Id $targetPid -Force', 'Get-Process -Id $targetPid', 'did not exit within 25s',
  ]) {
    assert.ok(stop.includes(needle), `stop.ps1 is missing: ${needle}`);
  }
  assert.ok(!/taskkill\s+\/IM\s+node\.exe/i.test(stop), 'never broad-kill node.exe');
  const readme = readFileSync(join(TEMPLATE_DIR, 'README.md'), 'utf8');
  assert.match(readme, /UNVERIFIED/);
  assert.match(readme, /3997/);
  assert.match(readme, /3998/);
  assert.match(readme, /%LOCALAPPDATA%/);
  assert.match(readme, /--app=/);
  assert.match(readme, /WebView2/);
  assert.match(readme, /not code-signed/i);
});

// ---------------------------------------------------------------------------
// PE32+ x64 validation
// ---------------------------------------------------------------------------

test('PE validator accepts PE32+ x64 and rejects Mach-O, ELF, wrong machine and truncated files', () => {
  const pe = syntheticPeX64();
  const inspected = inspectPeX64(pe);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.machine, 0x8664);
  assert.equal(inspected.optionalMagic, 0x20b);

  const wrongMachine = Buffer.from(pe);
  wrongMachine.writeUInt16LE(0x14c, 0x84);
  assert.equal(inspectPeX64(wrongMachine).ok, false);
  assert.match(inspectPeX64(wrongMachine).reason, /AMD64/);

  const wrongMagic = Buffer.from(pe);
  wrongMagic.writeUInt16LE(0x10b, 0x80 + 24);
  assert.equal(inspectPeX64(wrongMagic).ok, false);

  const machO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]);
  assert.equal(inspectPeX64(Buffer.concat([machO, Buffer.alloc(0x200)])).ok, false);
  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(0x200)]);
  assert.equal(inspectPeX64(elf).ok, false);
  assert.equal(inspectPeX64(Buffer.alloc(10)).ok, false);
  assert.equal(inspectPeX64(pe.subarray(0, 0x90)).ok, false);
});

test('cached Node win-x64 zip matches the pinned checksum and carries a PE32+ x64 node.exe', { skip: !existsSync(join(defaultNodeCacheDir(), `node-${DEFAULT_NODE_VERSION}-win-x64.zip`)) ? 'Node win-x64 zip is not cached on this machine' : false }, () => {
  const zipPath = join(defaultNodeCacheDir(), `node-${DEFAULT_NODE_VERSION}-win-x64.zip`);
  const zip = readFileSync(zipPath);
  assert.equal(sha256(zip), NODE_CHECKSUMS[DEFAULT_NODE_VERSION]['win-x64']);
  const entries = readZipDirectory(zip);
  const prefix = `node-${DEFAULT_NODE_VERSION}-win-x64/`;
  assert.ok(entries.some((entry) => entry.path === `${prefix}node.exe`));
  assert.ok(entries.some((entry) => entry.path === `${prefix}LICENSE`));
  const exeEntry = entries.find((entry) => entry.path === `${prefix}node.exe`);
  assert.ok(exeEntry.size > 50_000_000, 'expected a full node.exe, not a stub');
  const fromTest = extractZipEntries(zip);
  const pe = inspectPeX64(fromTest.get(`${prefix}node.exe`));
  assert.equal(pe.ok, true, pe.reason || 'node.exe is not PE32+ x64');
});

// ---------------------------------------------------------------------------
// ZIP writer/reader
// ---------------------------------------------------------------------------

test('deterministic ZIP writer round-trips files and rejects unsafe paths', () => {
  const entries = [
    { path: 'root/z.txt', data: Buffer.from('last\n') },
    { path: 'root/a.txt', data: Buffer.from('first\n') },
    { path: 'root/dir/b.bin', data: Buffer.from([0, 1, 2, 3, 250, 251, 252]) },
    { path: 'root/dir/unicode-\u00e9\u4e2d.txt', data: Buffer.from('utf8 name\n') },
  ];
  const first = createZip(entries);
  const second = createZip([...entries].reverse());
  assert.equal(first.equals(second), true, 'entry order must not change the archive bytes');
  assert.equal(sha256(first), sha256(second));

  const directory = readZipDirectory(first);
  assert.deepEqual(directory.map((entry) => entry.path), [
    'root/a.txt', 'root/dir/b.bin', 'root/dir/unicode-\u00e9\u4e2d.txt', 'root/z.txt',
  ]);
  const extracted = extractZipEntries(first);
  for (const entry of entries) assert.equal(extracted.get(entry.path).equals(entry.data), true);
  assert.equal(crc32(Buffer.from('hello')), 0x3610a686);

  const storedZip = createZip([{ path: 'root/random.bin', data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) }]);
  assert.equal(extractZipEntries(storedZip).get('root/random.bin').length, 8);

  for (const bad of ['../escape', '/absolute', 'C:/drive', 'back\\slash', 'a//b', '', 'a/./b', 'a/../b']) {
    assert.throws(() => validateArchivePath(bad), undefined, `path should be rejected: ${JSON.stringify(bad)}`);
  }
  for (const good of ['root/a.txt', 'root/dir/b.txt', 'root/unicode-\u00e9.txt']) {
    assert.equal(validateArchivePath(good), good);
  }
  assert.throws(() => createZip([{ path: 'root/a', data: Buffer.from('1') }, { path: 'root/a', data: Buffer.from('2') }]), /duplicate archive entry/);
  assert.ok(first.length > 0);
  assert.equal(ZIP_EPOCH instanceof Date, true);
});

test('ZIP extraction fails loudly on a corrupted payload instead of returning wrong bytes', () => {
  const zip = createZip([{ path: 'root/data.txt', data: Buffer.from('the quick brown fox jumps over the lazy dog'.repeat(20)) }]);
  const entry = readZipDirectory(zip)[0];
  const corrupted = Buffer.from(zip);
  const dataStart = entry.localOffset + 30 + Buffer.byteLength(entry.path) + 0;
  // Flip a byte in the middle of the compressed payload (local extra length is 0 for our writer).
  corrupted[dataStart + Math.floor(entry.compressedSize / 2)] ^= 0xff;
  assert.throws(() => extractZipEntries(corrupted), /CRC mismatch|invalid|unexpected/i);
});

test('verifyWindowsZip rejects an archive that only contains a partial manifest', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'shall-windows-verify-'));
  try {
    const manifest = {
      schema: 1, channel: 'stable', appName: 'Vanthor', version: '0.0.0', port: 3997,
      artifact: { rootDirectory: 'root', fileName: 'x.zip', size: null, sha256: null },
      executable: { launcher: 'Vanthor.cmd', stopLauncher: 'Stop Vanthor.cmd', icon: 'Vanthor.ico' },
      files: [], fileCount: 0, totalBytes: 0,
    };
    const zipPath = join(temporary, 'partial.zip');
    writeFileSync(zipPath, createZip([{ path: 'root/package-manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]));
    const result = verifyWindowsZip(zipPath);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('required file missing')));
    assert.ok(result.problems.some((problem) => problem.includes('SHA256SUMS.txt is missing')));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// launcher-host helpers
// ---------------------------------------------------------------------------

test('launcher-host config validation and bearer authorization are strict', () => {
  assert.deepEqual(parseHostArgs(['--config', 'C:\\state\\runtime-config.json', '--port', '3997']), {
    config: 'C:\\state\\runtime-config.json', port: 3997, help: false,
  });
  assert.equal(parseHostArgs(['--config=x', '--port=3998']).port, 3998);
  assert.equal(parseHostArgs(['--help']).help, true);
  assert.throws(() => parseHostArgs(['--unknown']), /unknown argument/);
  assert.throws(() => parseHostArgs(['--config']), /--config requires a value/);
  assert.throws(() => parseHostArgs(['--port', 'abc']), /invalid --port/);

  const token = 'a'.repeat(64);
  assert.equal(isAuthorized(`Bearer ${token}`, token), true);
  assert.equal(isAuthorized(`bearer ${token}`, token), true);
  assert.equal(isAuthorized(`Bearer ${token}x`, token), false);
  assert.equal(isAuthorized('Bearer', token), false);
  assert.equal(isAuthorized(undefined, token), false);
  assert.equal(isAuthorized(`Bearer ${'b'.repeat(64)}`, token), false);

  const valid = {
    schema: 1, channel: 'stable', appName: 'Vanthor', profileName: 'shall-control-center', version: '0.1.0', port: 3997,
    installRoot: '/tmp/x', runtimeRoot: '/tmp/x/app', stateDir: '/tmp/state', dataDir: '/tmp/state/data',
    logDir: '/tmp/state/logs', runDir: '/tmp/state/run', configPath: '/tmp/state/runtime-config.json',
    logFile: '/tmp/state/logs/runtime.log', browserProfileDir: '/tmp/state/browser-profile',
    nodeExe: '/tmp/x/runtime/node/node.exe', serverEntry: '/tmp/x/app/apps/local-runtime/src/server.js',
    hostScript: '/tmp/x/packaging/windows/launcher-host.mjs',
  };
  assert.equal(validateRuntimeConfig(valid).port, 3997);
  assert.throws(() => validateRuntimeConfig({ ...valid, channel: 'nightly' }), /unknown channel/);
  assert.throws(() => validateRuntimeConfig({ ...valid, appName: 'Something Else' }), /does not match channel/);
  assert.throws(() => validateRuntimeConfig({ ...valid, port: 0 }), /port is invalid/);
  assert.throws(() => validateRuntimeConfig({ ...valid, stateDir: 'relative\\state' }), /absolute path/);
  assert.throws(() => validateRuntimeConfig({ ...valid, serverEntry: '/tmp/x/app/server.js' }), /serverEntry/);
  const development = { ...valid, channel: 'development', appName: 'Vanthor Dev', profileName: 'shall-control-center-dev', port: 3998 };
  assert.equal(validateRuntimeConfig(development).channel, 'development');
  // In-place upgrade fallback: an old per-user runtime-config.json name label is
  // accepted for the same channel only; a foreign label is still refused.
  assert.equal(validateRuntimeConfig({ ...valid, appName: 'Shall Control Center' }).channel, 'stable');
  assert.throws(() => validateRuntimeConfig({ ...valid, appName: 'Shall Control Center Dev' }), /does not match channel/);
});

// ---------------------------------------------------------------------------
// launcher-host lifecycle on the local Node.js (not Windows PowerShell)
// ---------------------------------------------------------------------------

test('launcher-host starts the runtime on loopback, enforces single instance and stops cleanly', { timeout: 180_000 }, async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'shall-windows-host-'));
  const port = await findFreePort();
  const configPath = join(stateDir, 'runtime-config.json');
  const config = {
    schema: 1,
    channel: 'stable',
    appName: 'Vanthor',
    profileName: 'shall-control-center',
    version: 'test',
    port,
    installRoot: REPO,
    runtimeRoot: REPO,
    stateDir,
    dataDir: join(stateDir, 'data'),
    logDir: join(stateDir, 'logs'),
    runDir: join(stateDir, 'run'),
    browserProfileDir: join(stateDir, 'browser-profile'),
    configPath,
    logFile: join(stateDir, 'logs', 'runtime.log'),
    nodeExe: process.execPath,
    serverEntry: SERVER_ENTRY,
    hostScript: HOST_MODULE,
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const ambientDataDir = join(stateDir, 'ambient-must-be-ignored');
  let child = null;
  try {
    child = spawn(process.execPath, [HOST_MODULE, '--config', configPath, '--port', String(port)], {
      cwd: REPO,
      env: {
        ...process.env,
        SHALL_HOST: '0.0.0.0',
        SHALL_PORT: '1',
        SHALL_DATA_DIR: ambientDataDir,
        SHALL_COCKPIT_AUTOSTART: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let childOutput = '';
    child.stdout.on('data', (chunk) => { childOutput += chunk; });
    child.stderr.on('data', (chunk) => { childOutput += chunk; });

    const health = await pollHealth(port, child);
    if (!health.ok) {
      const log = existsSync(config.logFile) ? readFileSync(config.logFile, 'utf8').slice(-4000) : '(no log file)';
      assert.fail(`runtime did not become healthy: ${health.reason}\n${childOutput}\n${log}`);
    }
    // Canonical Vanthor after the brand/CLI merge; the pre-rename health name is
    // accepted only while the earlier runtime is still being upgraded in place.
    assert.ok(String(health.body.app).startsWith('Vanthor') || String(health.body.app).startsWith('Shall Control Center'));
    assert.equal(existsSync(ambientDataDir), false, 'ambient SHALL_DATA_DIR must be ignored');

    const metadataPath = join(stateDir, 'run', 'runtime.json');
    assert.equal(existsSync(metadataPath), true);
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
    assert.equal(metadata.pid, child.pid);
    assert.equal(metadata.port, port);
    assert.equal(metadata.url, `http://127.0.0.1:${port}/`);
    assert.equal(metadata.channel, 'stable');
    assert.match(metadata.token, /^[0-9a-f]{64}$/);
    assert.equal(Number.isInteger(metadata.controlPort), true);
    assert.notEqual(metadata.controlPort, port);
    assert.equal(existsSync(join(stateDir, 'run', 'runtime.lock')), true);
    assert.equal(existsSync(join(stateDir, 'data')), true, 'runtime data dir must live under the configured state dir');
    assert.ok(readdirSync(join(stateDir, 'data')).length > 0, 'runtime must create its database under the configured dataDir');

    // Second host for the same channel: must exit 0 without starting anything.
    const second = spawnSync(process.execPath, [HOST_MODULE, '--config', configPath, '--port', String(port)], {
      cwd: REPO, encoding: 'utf8', timeout: 30_000, env: { ...process.env },
    });
    assert.equal(second.status, 0, `second host exit: ${second.status} ${second.stderr || second.stdout}`);
    const logAfterSecond = readFileSync(config.logFile, 'utf8');
    assert.match(logAfterSecond, /already running: pid \d+/);
    const healthAfterSecond = await pollHealth(port, child, 10_000);
    assert.equal(healthAfterSecond.ok, true, 'original runtime must still be healthy after a duplicate launch');

    // The control endpoint requires the per-run bearer token.
    const unauthorized = await fetch(`http://127.0.0.1:${metadata.controlPort}/status`, { signal: AbortSignal.timeout(2000) });
    assert.equal(unauthorized.status, 401);
    const wrongToken = await fetch(`http://127.0.0.1:${metadata.controlPort}/shutdown`, {
      method: 'POST', headers: { authorization: `Bearer ${'0'.repeat(64)}` }, signal: AbortSignal.timeout(2000),
    });
    assert.equal(wrongToken.status, 401);
    assert.equal(child.exitCode, null, 'unauthorized shutdown must not stop the runtime');

    const authorized = await fetch(`http://127.0.0.1:${metadata.controlPort}/status`, {
      headers: { authorization: `Bearer ${metadata.token}` }, signal: AbortSignal.timeout(2000),
    });
    assert.equal(authorized.status, 200);
    const statusBody = await authorized.json();
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.pid, child.pid);
    assert.equal(statusBody.port, port);

    const shutdown = await fetch(`http://127.0.0.1:${metadata.controlPort}/shutdown`, {
      method: 'POST', headers: { authorization: `Bearer ${metadata.token}` }, signal: AbortSignal.timeout(2000),
    });
    assert.equal(shutdown.status, 202);
    assert.equal((await shutdown.json()).stopping, true);

    const exited = await waitForExit(child, 25_000);
    assert.equal(exited.timedOut, false, 'runtime did not exit after the graceful shutdown request');
    assert.equal(exited.code, 0, `graceful shutdown exit code: ${exited.code}`);

    const finalLog = readFileSync(config.logFile, 'utf8');
    assert.match(finalLog, /shutdown requested through the control endpoint/);
    assert.match(finalLog, /emitting SIGINT so the runtime runs its own graceful shutdown/);
    assert.match(finalLog, /received SIGINT/);
    // Cleanup + preservation: metadata/lock removed, logs/data kept.
    assert.equal(existsSync(metadataPath), false, 'runtime metadata must be removed on exit');
    assert.equal(existsSync(join(stateDir, 'run', 'runtime.lock')), false, 'run lock must be removed on exit');
    assert.equal(statSync(config.logFile).size > 0, true);
    assert.equal(existsSync(join(stateDir, 'data')), true);
    assert.ok(readdirSync(join(stateDir, 'data')).length > 0, 'user data must be preserved after stop');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForExit(child, 5000);
    }
    rmSync(stateDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Opt-in full build (needs network/cache for Node win-x64 and npm ci)
// ---------------------------------------------------------------------------

test('full Windows ZIP build on this machine verifies (opt-in SHALL_WINDOWS_PACKAGE_E2E=1)', { skip: WINDOWS_E2E ? false : 'set SHALL_WINDOWS_PACKAGE_E2E=1 to run the network/npm build', timeout: 900_000 }, () => {
  const outputDir = mkdtempSync(join(tmpdir(), 'shall-windows-e2e-out-'));
  const workDir = mkdtempSync(join(tmpdir(), 'shall-windows-e2e-work-'));
  try {
    const result = spawnSync(process.execPath, [BUILDER, '--channel', 'stable', '--output', outputDir, '--work', workDir, '--keep-work'], {
      cwd: REPO, encoding: 'utf8', timeout: 850_000, env: { ...process.env },
    });
    assert.equal(result.status, 0, `builder failed:\n${result.stderr}\n${result.stdout}`);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.artifacts.length, 1);
    const artifact = summary.artifacts[0];
    assert.equal(existsSync(artifact.zipPath), true);
    assert.equal(artifact.port, 3997);
    const verification = verifyWindowsZip(artifact.zipPath);
    assert.deepEqual(verification.problems, []);
    assert.equal(verification.ok, true);
    assert.equal(verification.channel, 'stable');
    assert.equal(verification.node.version, DEFAULT_NODE_VERSION);
    assert.equal(verification.node.target, 'win-x64');
    const extracted = extractZipEntries(readFileSync(artifact.zipPath));
    const prefix = `${verification.rootDirectory}/`;
    const manifest = JSON.parse(extracted.get(`${prefix}package-manifest.json`).toString('utf8'));
    assert.ok(manifest.limits.some((limit) => limit.includes('UNVERIFIED')));
    assert.equal(manifest.help.schema, 'shall.help.package.v1');
    assert.equal(manifest.help.bundle.schema, 'shall.help.bundle.v1');
    assert.equal(manifest.help.bundle.exportDigest, verification.help?.exportDigest);
    assert.equal(manifest.help.review.reviewed, false);
    assert.equal(manifest.help.review.pendingReview, 18);
    assert.equal(manifest.help.static.pages.length, 2);
    assert.equal(manifest.help.assets.count, 0);
    assert.ok(manifest.files.some((entry) => entry.path === 'app/help/help-bundle.json'));
    assert.ok(manifest.files.some((entry) => entry.path === 'app/help/help-package.json'));
    assert.ok(manifest.files.some((entry) => entry.path === 'app/help/static/en/index.html'));
    assert.ok(manifest.files.some((entry) => entry.path === 'app/help/static/ar/index.html'));
    assert.ok(manifest.files.some((entry) => entry.path === 'app/docs/help/shall-help.v1.json'));
    assert.ok(extracted.has(`${prefix}app/help/help-bundle.json`));
    assert.ok(extracted.has(`${prefix}app/docs/help/shall-help.v1.json`));
    for (const entry of extracted.keys()) {
      assert.ok(entry.startsWith(prefix), `entry outside root: ${entry}`);
      assert.equal(entry.includes('/Contents/MacOS/'), false);
      assert.ok(entry === `${prefix}runtime/node/node.exe` || !/\.exe$/i.test(entry));
    }
    const nodeExe = extracted.get(`${prefix}runtime/node/node.exe`);
    assert.equal(inspectPeX64(nodeExe).ok, true);
    assert.equal(sha256(nodeExe), manifest.node.exeSha256);
    assert.equal(sha256(readFileSync(artifact.zipPath)), artifact.zipSha256);
    assert.equal(readFileSync(artifact.checksumPath, 'utf8').trim().split(/\s+/)[0], artifact.zipSha256);
    assert.equal(readFileSync(artifact.manifestPath, 'utf8').includes(artifact.zipSha256), true);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
});
