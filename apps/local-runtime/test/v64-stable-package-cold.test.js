// V6.4 — Stable packaged app cold-launch QA (macOS, opt-in).
//
// Default test runs skip the GUI test: launching a real AppKit/WKWebView app
// needs a logged-in macOS desktop session and takes over the foreground. Run
// it explicitly with:
//
//   SHALL_V64_COLD_GUI=1 node --test apps/local-runtime/test/v64-stable-package-cold.test.js
//
// The test builds a Stable staging app + DMG in temp on a dynamically chosen
// loopback port (never 3995/3996), mounts the DMG and copies the app to a cold
// directory, launches it through LaunchServices with HOME/PATH under test
// control, verifies the bundled Node/runtime serves health, /v3, assets and
// the account UI markers, then quits with an Apple event addressed to the host
// PID only and verifies the runtime, listener and PID metadata are down.
//
// No owner state is used: HOME, TMPDIR, state dir, port and the decoy SHALL_*
// environment values are all inside the test's temp directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLauncher, channelPlan } from '../../../scripts/v64-package-helpers.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '../../..');
const PACKAGE_SCRIPT = join(REPO, 'scripts/package-macos-dmg.sh');
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const RESERVED_PORTS = new Set([3985, 3995, 3996, 64810]);
const RUN_GUI_TEST = process.env.SHALL_V64_COLD_GUI === '1';
const SWIFT_QUIT = [
  'import AppKit',
  'import Foundation',
  'guard CommandLine.arguments.count == 2, let raw = Int32(CommandLine.arguments[1]) else { exit(2) }',
  'let pid = pid_t(raw)',
  'guard let running = NSRunningApplication(processIdentifier: pid) else { fputs("pid not running\\n", stderr); exit(3) }',
  'print("targeted NSRunningApplication.terminate() pid=\\(pid) bundle=\\(running.bundleIdentifier ?? "unknown")")',
  'exit(running.terminate() ? 0 : 4)',
  '',
].join('\n');

const sha256File = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 60_000,
    cwd: options.cwd,
    env: options.env,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error && result.error.message,
  };
}

function findFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.unref();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => {
        if (RESERVED_PORTS.has(port)) resolvePromise(findFreePort());
        else resolvePromise(port);
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitFor(predicate, { timeoutMs = 30_000, intervalMs = 250, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// ---------------------------------------------------------------------------
// Always-run contract: HOME must reach Foundation's home lookup too
// ---------------------------------------------------------------------------

test('V6.4 generated launcher exports CFFIXED_USER_HOME so the host log follows HOME', () => {
  const launcher = buildLauncher(channelPlan('stable'));
  const exportIndex = launcher.indexOf('export CFFIXED_USER_HOME="$HOME"');
  const execIndex = launcher.indexOf('exec "$HOST_BIN"');
  assert.ok(exportIndex >= 0, 'launcher must export CFFIXED_USER_HOME');
  assert.ok(execIndex > exportIndex, 'CFFIXED_USER_HOME must be exported before exec');
  assert.match(launcher, /\[ -n "\$\{HOME:-\}" \] \|\| die "HOME is not set/);
  if (existsSync('/bin/bash')) {
    const tmp = mkdtempSync(join(tmpdir(), 'shall-v64-launcher-'));
    try {
      const file = join(tmp, 'Shall');
      writeFileSync(file, launcher, { mode: 0o755 });
      const syntax = run('/bin/bash', ['-n', file]);
      assert.equal(syntax.status, 0, `generated launcher must pass bash -n: ${syntax.stderr}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Opt-in real macOS Stable cold-launch GUI test
// ---------------------------------------------------------------------------

test('V6.4 Stable app + DMG cold-launches via LaunchServices, serves /v3, and Apple-event quit stops the bundled runtime', {
  skip: process.platform !== 'darwin'
    ? 'macOS-only packaged GUI test'
    : (RUN_GUI_TEST ? false : 'set SHALL_V64_COLD_GUI=1 to run the real packaged app GUI test'),
  timeout: 900_000,
}, async (t) => {
  if (run('xcrun', ['--find', 'swiftc']).status !== 0) {
    t.skip('swiftc is not available (Xcode Command Line Tools required)');
    return;
  }
  if (run('npm', ['--version']).status !== 0) {
    t.skip('npm is not available for the lockfile-pinned dependency install');
    return;
  }

  const base = mkdtempSync(join(tmpdir(), 'shall-v64-stable-cold-'));
  let mounted = false;
  let mountPoint = '';
  let hostPid = 0;
  let runtimePid = 0;
  let port = 0;
  let realApp = '';
  let home = '';
  const quitSwift = join(base, 'quit-target.swift');
  writeFileSync(quitSwift, SWIFT_QUIT);

  // macOS ships ps at /bin/ps (there is no /usr/bin/ps).
  const psLines = () => {
    const listed = run('/bin/ps', ['-axww', '-o', 'pid=,command=']);
    return listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  };
  const listenerPids = () => {
    if (!port) return [];
    const listed = run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
    if (listed.status !== 0) return [];
    return [...new Set(listed.stdout.split('\n').map((line) => Number(line.trim())).filter(Boolean))];
  };
  const hostLines = () => (realApp ? psLines().filter((line) => line.includes(`${realApp}/Contents/MacOS/ShallHost`)) : []);
  const runtimeLines = () => (realApp ? psLines().filter((line) => line.includes(`${realApp}/Contents/Helpers/node`)) : []);

  try {
    const outputDir = join(base, 'out');
    port = await findFreePort();
    const stable = channelPlan('stable', { port: String(port) });

    // Real Stable app + DMG build, isolated on a free loopback port. The port
    // is baked only into this build's generated temp-HOME profile.
    const build = run('/bin/bash', [
      PACKAGE_SCRIPT, '--channel', 'stable', '--port', String(port), '--output', outputDir,
      '--node', process.execPath,
    ], { timeout: 580_000, env: process.env });
    assert.equal(build.status, 0, `Stable packaging failed:\nstdout:\n${build.stdout}\nstderr:\n${build.stderr}`);

    const manifestPath = join(outputDir, 'package-manifest.json');
    const app = join(outputDir, stable.appFileName);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.channel, 'stable');
    assert.equal(manifest.appName, 'Shall Control Center');
    assert.equal(manifest.bundleId, 'com.shall.controlcenter.personal');
    assert.equal(manifest.profileName, 'shall-control-center');
    assert.equal(manifest.port, port);
    assert.notEqual(manifest.port, 3995);
    assert.equal(manifest.signing.mode, 'ad-hoc');
    assert.equal(manifest.signing.notarized, false);
    assert.equal(manifest.verification.codesignVerified, true);
    assert.equal(manifest.verification.plistLint, true);
    assert.equal(manifest.verification.noPersonalData, true);
    assert.equal(manifest.verification.dmgHdiutilVerify, true);
    assert.equal(manifest.verification.dmgAttachCheck, true);
    assert.ok(manifest.dmg && /^[0-9a-f]{64}$/.test(manifest.dmg.sha256));
    const dmgPath = join(outputDir, manifest.dmg.file);
    assert.equal(statSync(dmgPath).size, manifest.dmg.size);
    assert.equal(sha256File(dmgPath), manifest.dmg.sha256);
    const verify = run('/bin/bash', [PACKAGE_SCRIPT, '--verify', manifestPath], { timeout: 120_000 });
    assert.equal(verify.status, 0, `manifest verify failed:\n${verify.stderr}\n${verify.stdout}`);

    // Mount the real DMG, assert the drag-to-Applications layout, copy the app
    // out of the read-only image, detach it, then launch only that cold copy.
    mountPoint = join(base, 'mnt');
    mkdirSync(mountPoint, { recursive: true });
    const attach = run('/usr/bin/hdiutil', [
      'attach', '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mountPoint, dmgPath,
    ], { timeout: 60_000 });
    assert.equal(attach.status, 0, `hdiutil attach failed: ${attach.stderr}`);
    mounted = true;
    assert.ok(existsSync(join(mountPoint, stable.appFileName)), 'DMG lacks the Stable app');
    assert.equal(readlinkSync(join(mountPoint, 'Applications')), '/Applications');

    const coldApplications = join(base, 'cold', 'Applications');
    mkdirSync(coldApplications, { recursive: true });
    const coldApp = join(coldApplications, stable.appFileName);
    const copy = run('/usr/bin/ditto', [join(mountPoint, stable.appFileName), coldApp], { timeout: 120_000 });
    assert.equal(copy.status, 0, `ditto from DMG failed: ${copy.stderr}`);
    const detach = run('/usr/bin/hdiutil', ['detach', mountPoint], { timeout: 60_000 });
    assert.equal(detach.status, 0, `hdiutil detach failed: ${detach.stderr}`);
    mounted = false;

    realApp = realpathSync(coldApp);
    const codesign = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', coldApp]);
    assert.equal(codesign.status, 0, `cold copy codesign failed: ${codesign.stderr}`);

    home = join(base, 'home');
    const temp = join(base, 'tmp');
    mkdirSync(home, { recursive: true });
    mkdirSync(temp, { recursive: true });
    const missingNode = run('/usr/bin/env', ['node', '--version'], {
      env: { HOME: home, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8' },
    });
    assert.notEqual(missingNode.status, 0, 'the test PATH must not provide a system node');

    const stateDir = join(home, 'Library', 'Application Support', 'shall-control-center');
    const configPath = join(stateDir, 'runtime-config');
    const pidFile = join(stateDir, 'run', 'local-runtime.json');
    const hostLog = join(home, 'Library', 'Logs', 'Shall Control Center', 'native-host.log');
    const url = `http://127.0.0.1:${port}`;

    // LaunchServices launch with temp HOME, minimal PATH and deliberately
    // misleading ambient SHALL_*/PORT values that the host must ignore.
    const opened = run('/usr/bin/open', [
      '-n', '-F',
      '--env', `HOME=${home}`,
      '--env', `PATH=${SYSTEM_PATH}`,
      '--env', `TMPDIR=${temp}`,
      '--env', 'LANG=en_US.UTF-8',
      '--env', 'PORT=3995',
      '--env', 'SHALL_PORT=3995',
      '--env', `SHALL_ROOT=${REPO}`,
      '--env', `SHALL_STATE_DIR=${join(base, 'decoy-state')}`,
      '--env', `SHALL_HOST_CONFIG=${join(base, 'decoy-config')}`,
      coldApp,
    ], { timeout: 30_000 });
    assert.equal(opened.status, 0, `open failed: ${opened.stderr}\n${opened.stdout}`);

    try {
      const health = await waitFor(async () => {
        const response = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(1500) });
        if (!response.ok) return null;
        return response.json();
      }, { timeoutMs: 90_000, intervalMs: 300, label: 'packaged runtime health' });

      assert.equal(health.status, 'ok');
      assert.equal(health.app, 'Shall Control Center');
      assert.equal(health.version, '0.1.0');
      assert.equal(health.dataProfile?.id, 'data');
      assert.equal(
        realpathSync(health.dataProfile.dataDir),
        realpathSync(join(stateDir, 'data')),
        'health dataProfile must be the temp-HOME Stable data directory',
      );

      const hosts = hostLines();
      assert.equal(hosts.length, 1, 'exactly one packaged ShallHost must be running');
      hostPid = Number(hosts[0].split(/\s+/)[0]);
      assert.ok(hosts[0].includes(`${realApp}/Contents/MacOS/ShallHost`), hosts[0]);
      assert.ok(hosts[0].includes(`--config ${configPath}`), 'host must use the temp-HOME profile');
      assert.ok(!hosts[0].includes(REPO), 'host argv must not reference the source checkout');

      const listeners = listenerPids();
      assert.equal(listeners.length, 1, `expected one listener on port ${port}, got ${listeners.join(', ')}`);
      runtimePid = listeners[0];
      const runtimeLine = psLines().find((line) => line.trim().split(/\s+/)[0] === String(runtimePid)) ?? '';
      assert.ok(runtimeLine.includes(`${realApp}/Contents/Helpers/node`), runtimeLine);
      assert.ok(runtimeLine.includes(`${realApp}/Contents/Resources/runtime/apps/local-runtime/src/server.js`), runtimeLine);
      assert.ok(runtimeLine.includes(`--port ${port}`), runtimeLine);
      assert.ok(!runtimeLine.includes(REPO), 'runtime argv must not reference the source checkout');
      assert.equal(runtimeLines().length, 1, 'exactly one bundled Node runtime process must be running');

      const hostLogText = await waitFor(() => {
        if (!existsSync(hostLog)) return '';
        const text = readFileSync(hostLog, 'utf8');
        return text.includes('workspace loaded path=/v3') ? text : '';
      }, { timeoutMs: 30_000, label: 'temp-HOME native host log with workspace loaded' });
      assert.ok(hostLogText.includes(`configuration loaded from ${configPath}: port=${port}`), hostLogText.slice(-1000));
      assert.ok(hostLogText.includes('post-start health verified'), hostLogText.slice(-1000));
      assert.ok(hostLogText.includes('workspace loaded path=/v3'), hostLogText.slice(-1000));
      assert.ok(existsSync(configPath), 'launcher must write runtime-config under temp HOME');
      assert.ok(!existsSync(join(base, 'decoy-config')), 'ambient SHALL_HOST_CONFIG decoy must not be consulted');

      const fetchText = async (path) => {
        const response = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(5000) });
        assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`);
        return { text: await response.text(), contentType: response.headers.get('content-type') ?? '' };
      };

      const v3 = await fetchText('/v3');
      assert.match(v3.text, /<title>Shall Control Center — Workspace<\/title>/);
      assert.ok(v3.text.includes('Shall Control Center'));

      const client = await fetchText('/v3/client.js');
      assert.equal(client.text, readFileSync(join(coldApp, 'Contents/Resources/runtime/apps/local-runtime/src/v3-client.js'), 'utf8'));
      for (const marker of [
        'v3-account-button', 'v3-account-menu', 'v3-account-settings',
        'Account &amp; Login', 'Not signed in', 'Account status unavailable',
      ]) {
        assert.ok(client.text.includes(marker), `served /v3/client.js is missing account UI marker: ${marker}`);
      }

      const style = await fetchText('/v3/style.css');
      assert.ok(style.text.includes('.account-button'), 'served style must include account button styling');
      assert.ok(style.text.includes('.account-menu'), 'served style must include account menu styling');

      const icon = await fetch(`${url}/assets/brand/icon-192.png`, { signal: AbortSignal.timeout(5000) });
      assert.equal(icon.status, 200);
      const iconBytes = Buffer.from(await icon.arrayBuffer());
      assert.ok(iconBytes.length > 1000 && iconBytes.subarray(1, 4).toString('ascii') === 'PNG');
      const logo = await fetchText('/assets/brand/logo-light.svg');
      assert.ok(logo.text.includes('<svg'));

      // Apple event quit addressed to this PID only: the installed Stable app
      // uses the same bundle id and must never be the target of the quit.
      const quit = run('/usr/bin/swift', [quitSwift, String(hostPid)], { timeout: 120_000 });
      assert.equal(quit.status, 0, `targeted Apple-event quit failed: ${quit.stderr}\n${quit.stdout}`);
      assert.match(quit.stdout, new RegExp(`targeted NSRunningApplication\\.terminate\\(\\) pid=${hostPid} bundle=com\\.shall\\.controlcenter\\.personal`));

      await waitFor(() => !pidAlive(hostPid), { timeoutMs: 30_000, label: 'host process exit after Apple event quit' });
      await waitFor(() => listenerPids().length === 0, { timeoutMs: 30_000, label: 'runtime listener to close' });
      assert.equal(pidAlive(runtimePid), false, 'bundled runtime PID must be gone');
      assert.equal(existsSync(pidFile), false, 'runtime PID metadata must be removed after quit');
      assert.equal(hostLines().length, 0, 'no packaged host process may remain');
      assert.equal(runtimeLines().length, 0, 'no bundled runtime process may remain');

      const finalLog = readFileSync(hostLog, 'utf8');
      assert.ok(finalLog.includes('termination requested'), finalLog.slice(-1500));
      assert.ok(finalLog.includes('canonical stop finished'), finalLog.slice(-1500));
      assert.ok(finalLog.includes('"state":"stopped"'), finalLog.slice(-1500));
      assert.ok(finalLog.includes('"removedPidFile":true'), finalLog.slice(-1500));
      assert.ok(finalLog.includes('stop confirmed: health endpoint is no longer healthy'), finalLog.slice(-1500));

      await assert.rejects(fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(1500) }));
    } catch (error) {
      // Give a failing run readable evidence instead of only a timeout.
      if (existsSync(hostLog)) process.stderr.write(`native-host.log (temp HOME):\n${readFileSync(hostLog, 'utf8').slice(-4000)}\n`);
      throw error;
    }
  } finally {
    try {
      // If an assertion failed before the PIDs were recorded, rediscover only
      // processes whose argv points at this test's own cold app copy.
      if (!hostPid) {
        const remainingHosts = hostLines();
        if (remainingHosts.length === 1) hostPid = Number(remainingHosts[0].split(/\s+/)[0]) || 0;
      }
      if (!runtimePid) {
        const remainingListeners = listenerPids();
        for (const candidate of remainingListeners) {
          const line = psLines().find((entry) => entry.trim().split(/\s+/)[0] === String(candidate)) ?? '';
          if (line.includes(`${realApp}/Contents/Helpers/node`) && line.includes('apps/local-runtime/src/server.js')) {
            runtimePid = candidate;
            break;
          }
        }
      }
      if (hostPid && pidAlive(hostPid) && existsSync(quitSwift)) {
        run('/usr/bin/swift', [quitSwift, String(hostPid)], { timeout: 30_000 });
        await waitFor(() => !pidAlive(hostPid), { timeoutMs: 10_000, intervalMs: 200, label: 'host exit during cleanup' }).catch(() => {});
      }
      if (hostPid && pidAlive(hostPid)) {
        try { process.kill(hostPid, 'SIGTERM'); } catch { /* already gone */ }
        await sleep(500);
      }
      if (hostPid && pidAlive(hostPid)) { try { process.kill(hostPid, 'SIGKILL'); } catch { /* already gone */ } }
      if (runtimePid && pidAlive(runtimePid)) {
        try { process.kill(runtimePid, 'SIGTERM'); } catch { /* already gone */ }
        await sleep(500);
      }
      if (runtimePid && pidAlive(runtimePid)) { try { process.kill(runtimePid, 'SIGKILL'); } catch { /* already gone */ } }
      if (mounted && mountPoint) run('/usr/bin/hdiutil', ['detach', mountPoint, '-force'], { timeout: 30_000 });
    } finally {
      if ((!hostPid || !pidAlive(hostPid)) && (!runtimePid || !pidAlive(runtimePid))) {
        rmSync(base, { recursive: true, force: true });
      } else {
        process.stderr.write(`cold test cleanup incomplete; kept ${base} for inspection\n`);
      }
    }
  }
});
