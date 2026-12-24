// V6.4 D06 — Stable/Development packaged app channel isolation (macOS, opt-in).
//
// Default runs skip the end-to-end test: it launches two real AppKit/WKWebView
// packaged apps through LaunchServices and therefore takes foreground focus.
// Run it explicitly with:
//
//   SHALL_V64_CHANNEL_ISOLATION=1 node --test apps/local-runtime/test/v64-channel-isolation.test.js
//
// Optional environment:
//   SHALL_V64_CHANNEL_ISOLATION_EVIDENCE=<path>  write structured evidence JSON on pass
//   SHALL_V64_CHANNEL_ISOLATION_KEEP=1           keep the temp staging directory
//
// The e2e test stages BOTH channels in temp output directories, launches the
// two packaged apps side by side under ONE shared temp HOME (stronger than
// separate HOMEs: profile separation can only come from the channel plan) on
// distinct ports (Stable always gets a temp override because the owner's
// installed Stable runtime listens on 3995; Development prefers its default
// 3996), proves separate profile/runtime-config/dataDir/DB/PID/logs/processes,
// writes a synthetic workspace + project into each channel and proves the
// other channel cannot see it over HTTP or in its SQLite DB / state files,
// quits both with a PID-targeted Apple event, then restarts each channel alone
// and proves its data persists without starting the other channel.
//
// Owner state is never opened for writing, port 3995 is never connected to;
// the owner listener/host and its host-log stat are only observed read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLauncher, channelPlan } from '../../../scripts/v64-package-helpers.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PACKAGE_SCRIPT = join(REPO, 'scripts/package-macos-dmg.sh');
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const RESERVED_PORTS = new Set([3985, 3995, 3996, 64810]);
const RUN_ISOLATION = process.env.SHALL_V64_CHANNEL_ISOLATION === '1';
const KEEP_TEMP = process.env.SHALL_V64_CHANNEL_ISOLATION_KEEP === '1';
const EVIDENCE_ENV = process.env.SHALL_V64_CHANNEL_ISOLATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_ENV
  ? (isAbsolute(EVIDENCE_ENV) ? EVIDENCE_ENV : join(REPO, EVIDENCE_ENV))
  : null;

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

function psLines() {
  const listed = run('/bin/ps', ['-axww', '-o', 'pid=,command=']);
  return listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

function psForPid(pid) {
  const result = run('/bin/ps', ['-p', String(pid), '-ww', '-o', 'pid=,command=']);
  const line = result.stdout.trim();
  return line || null;
}

function listenersOn(port) {
  const listed = run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (listed.status !== 0) return [];
  return [...new Set(listed.stdout.split('\n').map((line) => Number(line.trim())).filter(Boolean))];
}

function listenOn(port) {
  return new Promise((resolvePromise) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolvePromise(null));
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      resolvePromise({
        port: actual,
        close: () => new Promise((closeResolve) => server.close(() => closeResolve())),
      });
    });
  });
}

async function reserveEphemeral(excluded) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const reservation = await listenOn(0);
    if (!reservation) continue;
    if (!excluded.has(reservation.port)) return reservation;
    await reservation.close();
  }
  throw new Error('could not reserve a free ephemeral loopback port');
}

async function waitForHealth(port, timeoutMs = 120_000) {
  return waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(1500) });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }, { timeoutMs, intervalMs: 300, label: `packaged runtime health on port ${port}` });
}

async function apiJson(port, pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  return { status: response.status, json, text };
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

function globToken(token) {
  return token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readOwnerLogText(file) {
  try {
    if (!existsSync(file)) return '';
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Owner host-log leak check.
 *
 * The owner's own host legitimately appends its health-check heartbeat lines
 * while this test runs, so a byte-identical owner-log stat is NOT an isolation
 * invariant and must not be asserted. What is required is that the full owner
 * log (after) and the bytes appended during this run (delta) contain no
 * temp-envelope or other-channel leak marker. Delta-only markers (e.g. a port
 * number that a historical owner log line may already have mentioned) are
 * checked against appended bytes only.
 */
function findOwnerLogLeaks(before, after, { fullMarkers = [], deltaMarkers = [] } = {}) {
  const appendOnly = after.startsWith(before);
  const delta = appendOnly ? after.slice(before.length) : after;
  const collect = (text, markers) => markers
    .filter(([, marker]) => typeof marker === 'string' && marker.length > 0 && text.includes(marker))
    .map(([name]) => name);
  return {
    appendOnly,
    delta,
    fullHits: collect(after, fullMarkers),
    deltaHits: collect(delta, deltaMarkers),
  };
}

// ---------------------------------------------------------------------------
// Always-run contract tests
// ---------------------------------------------------------------------------

test('V6.4 channel isolation contract: launcher derives per-channel profile paths from HOME, uses the channel port, and ignores ambient selectors', () => {
  const stable = channelPlan('stable');
  const development = channelPlan('development');

  assert.equal(stable.port, 3995);
  assert.equal(development.port, 3996);
  assert.notEqual(stable.bundleId, development.bundleId);
  assert.notEqual(stable.appName, development.appName);
  assert.notEqual(stable.profileName, development.profileName);
  assert.notEqual(stable.hostLogDirName, development.hostLogDirName);
  assert.notEqual(stable.appFileName, development.appFileName);
  assert.deepEqual(
    [stable.profileName, development.profileName].sort(),
    ['shall-control-center', 'shall-control-center-dev'],
  );

  // A temp port override must keep the channel identity (profile/bundle/name);
  // only the port differs. This is exactly how the test launches Stable
  // without touching the owner runtime that owns 3995.
  const stableOverride = channelPlan('stable', { port: '59123' });
  const developmentOverride = channelPlan('development', { port: '59124' });
  assert.equal(stableOverride.port, 59123);
  assert.equal(stableOverride.profileName, stable.profileName);
  assert.equal(stableOverride.bundleId, stable.bundleId);
  assert.equal(developmentOverride.profileName, development.profileName);
  assert.notEqual(stableOverride.profileName, developmentOverride.profileName);

  for (const plan of [stable, development]) {
    const launcher = buildLauncher(plan);
    assert.ok(launcher.includes(`PROFILE_NAME='${plan.profileName}'`));
    assert.ok(launcher.includes(`DEFAULT_PORT='${plan.port}'`));
    assert.ok(launcher.includes('STATE_DIR="$HOME/Library/Application Support/$PROFILE_NAME"'));
    assert.ok(launcher.includes('CONFIG_PATH="$STATE_DIR/runtime-config"'));
    assert.ok(launcher.includes('CLI_CONFIG_PATH="$STATE_DIR/cli-profile-config"'));
    assert.ok(launcher.includes('$(shell_quote "$DEFAULT_PORT")'));
    assert.ok(launcher.includes('$(shell_quote "$STATE_DIR")'));
    assert.ok(launcher.includes('export CFFIXED_USER_HOME="$HOME"'));
    assert.ok(launcher.includes('exec "$HOST_BIN" --config "$CONFIG_PATH" "$@"'));
    assert.equal(/\$\{?SHALL_[A-Z_]+\}?/.test(launcher), false, 'launcher must not read ambient SHALL_* variables');
    assert.equal(/\$\{?PORT\b/.test(launcher), false, 'launcher must not read an ambient PORT');
    // Guard the config re-use check: an existing config is reused only when
    // root, node, state dir and a valid port belong to this same channel app.
    assert.ok(launcher.includes('grep -Fxq "SHALL_STATE_DIR=$expected_state" "$CONFIG_PATH" || return 1'));
    assert.ok(launcher.includes('grep -Fxq "SHALL_ROOT=$expected_root" "$CONFIG_PATH" || return 1'));
    assert.ok(launcher.includes('grep -Fxq "SHALL_NODE_BIN=$expected_node" "$CONFIG_PATH" || return 1'));
  }

  if (existsSync('/bin/bash')) {
    for (const plan of [stable, development]) {
      const tmp = mkdtempSync(join(tmpdir(), 'shall-v64-channel-launcher-'));
      try {
        const file = join(tmp, 'Shall');
        writeFileSync(file, buildLauncher(plan), { mode: 0o755 });
        const syntax = run('/bin/bash', ['-n', file]);
        assert.equal(syntax.status, 0, `generated launcher for ${plan.channel} must pass bash -n: ${syntax.stderr}`);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
});

test('V6.4 owner-log leak check allows owner self-log growth but rejects temp-envelope/channel markers', () => {
  const before = [
    '2026-12-21T20:00:00.000Z health check start port=3995',
    '2026-12-21T20:00:00.001Z health verified version=0.1.0; loopbackOrigin=http://127.0.0.1:3995',
    '',
  ].join('\n');
  const grown = [
    before,
    '2026-12-21T20:00:02.000Z health check start port=3995',
    '2026-12-21T20:00:02.001Z health verified version=0.1.0; loopbackOrigin=http://127.0.0.1:3995',
    '',
  ].join('\n');
  const fullMarkers = [
    ['tempEnvelopeBase', '/tmp/shall-v64-channel-isolation-test-envelope'],
    ['devAppName', 'Shall Control Center Dev'],
  ];
  const deltaMarkers = [
    ...fullMarkers,
    ['devPort', 'port=3996'],
    ['devBundleId', 'com.shall.controlcenter.dev'],
  ];

  // Owner host heartbeat growth alone must pass: no leak marker, no byte-stat equality.
  const grownCheck = findOwnerLogLeaks(before, grown, { fullMarkers, deltaMarkers });
  assert.equal(grownCheck.appendOnly, true);
  assert.ok(grown.length > before.length, 'fixture must model owner-log growth');
  assert.deepEqual(grownCheck.fullHits, []);
  assert.deepEqual(grownCheck.deltaHits, []);

  // A temp path/envelope appended by a leak must fail both full and delta checks.
  const envelopeLeak = findOwnerLogLeaks(before, `${grown}2026-12-21T20:00:03.000Z loaded config /tmp/shall-v64-channel-isolation-test-envelope/runtime-config\n`, { fullMarkers, deltaMarkers });
  assert.deepEqual(envelopeLeak.fullHits, ['tempEnvelopeBase']);
  assert.deepEqual(envelopeLeak.deltaHits, ['tempEnvelopeBase']);

  // A channel marker appended by a leak must fail the delta check.
  const channelLeak = findOwnerLogLeaks(before, `${grown}2026-12-21T20:00:04.000Z health check start port=3996\n`, { fullMarkers, deltaMarkers });
  assert.deepEqual(channelLeak.fullHits, []);
  assert.deepEqual(channelLeak.deltaHits, ['devPort']);

  // A historical line that already mentioned another port must not fail a
  // later run's delta-only port check.
  const historical = '2026-12-21T19:00:00.000Z health check start port=3996\n';
  const historyCheck = findOwnerLogLeaks(historical, `${historical}2026-12-21T20:00:00.000Z health check start port=3995\n`, {
    fullMarkers: [fullMarkers[0]],
    deltaMarkers,
  });
  assert.deepEqual(historyCheck.fullHits, []);
  assert.deepEqual(historyCheck.deltaHits, []);
});

// ---------------------------------------------------------------------------
// Opt-in real two-channel packaged app test
// ---------------------------------------------------------------------------

test('V6.4 Stable + Development staged apps run side by side in one temp HOME with isolated profiles/data/DB/ports/PID/logs/processes, synthetic data cannot cross channels, both quit cleanly and restart independently', {
  skip: process.platform !== 'darwin'
    ? 'macOS-only packaged channel isolation test'
    : (RUN_ISOLATION ? false : 'set SHALL_V64_CHANNEL_ISOLATION=1 to run the real two-channel packaged app test'),
  timeout: 1_500_000,
}, async (t) => {
  if (run('xcrun', ['--find', 'swiftc']).status !== 0) {
    t.skip('swiftc is not available (Xcode Command Line Tools required)');
    return;
  }
  if (run('npm', ['--version']).status !== 0) {
    t.skip('npm is not available for the lockfile-pinned dependency install');
    return;
  }
  if (!existsSync('/usr/bin/sqlite3')) {
    t.skip('sqlite3 CLI is not available for the direct DB isolation check');
    return;
  }

  const base = mkdtempSync(join(tmpdir(), 'shall-v64-channel-isolation-'));
  const home = join(base, 'home');
  const tmp = join(base, 'tmp');
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  const testStartedAt = Date.now();
  let quitBinary = '';

  const evidence = {
    schemaVersion: 1,
    kind: 'shall-control-center/v64-channel-isolation',
    generatedAt: new Date().toISOString(),
    verdict: 'running',
    label: 'VERIFIED_TEST — Stable and Development staging apps launched side by side in one temp HOME on distinct ports; isolated profiles/runtime-config/dataDir/SQLite DB/PID/logs/processes; synthetic data does not cross channels; clean quit; independent restart',
    environment: {
      platform: process.platform,
      osProductVersion: run('/usr/bin/sw_vers', ['-productVersion']).stdout.trim(),
      osBuildVersion: run('/usr/bin/sw_vers', ['-buildVersion']).stdout.trim(),
      arch: process.arch,
      node: process.version,
      nodeExecutable: process.execPath,
      testRunnerPid: process.pid,
    },
    source: {},
    commands: {},
    artifacts: { baseDir: base, outputDir: {}, channels: {} },
    launch: {},
    isolation: {},
    syntheticData: {},
    quit: {},
    restart: {},
    ownerIsolation: {},
    tests: {},
    limits: [],
  };

  evidence.source = {
    branch: run('git', ['-C', REPO, 'branch', '--show-current']).stdout.trim() || null,
    commit: run('git', ['-C', REPO, 'rev-parse', 'HEAD']).stdout.trim() || null,
    trackedDirty: run('git', ['-C', REPO, 'status', '--porcelain', '--untracked-files=no']).stdout.trim().length > 0,
    stagedTest: 'apps/local-runtime/test/v64-channel-isolation.test.js',
  };

  // ---- owner snapshot (read-only; 3995 is never connected to) ---------------
  const ownerConfigPath = join(homedir(), 'Library', 'Application Support', 'shall-control-center', 'runtime-config');
  const ownerHostLogPath = join(homedir(), 'Library', 'Logs', 'Shall Control Center', 'native-host.log');

  const snapshotOwner = () => {
    const listenerPids = listenersOn(3995);
    const hostLines = psLines().filter((line) => line.includes(ownerConfigPath));
    let hostLogStat = null;
    try {
      const stats = statSync(ownerHostLogPath, { bigint: true });
      hostLogStat = {
        size: Number(stats.size),
        mtimeNs: String(stats.mtimeNs),
        ino: String(stats.ino),
      };
    } catch { /* owner host log may not exist */ }
    return {
      capturedAt: new Date().toISOString(),
      port: 3995,
      listenerPids,
      listenerLines: listenerPids.map((pid) => psForPid(pid)).filter(Boolean),
      hostLines,
      hostLogStat,
    };
  };

  const ownerBefore = snapshotOwner();
  const ownerLogBefore = readOwnerLogText(ownerHostLogPath);

  // ---- ports: Stable always gets a temp override; Dev prefers default 3996 -
  const reservations = new Set();
  let stableReservation = await reserveEphemeral(RESERVED_PORTS);
  reservations.add(stableReservation);
  let devReservation = await listenOn(3996);
  let devUsedDefaultPort = Boolean(devReservation);
  if (devReservation) {
    reservations.add(devReservation);
  } else {
    devReservation = await reserveEphemeral(RESERVED_PORTS);
    reservations.add(devReservation);
  }
  const stablePort = stableReservation.port;
  const devPort = devReservation.port;
  assert.notEqual(stablePort, 3995, 'Stable must never be launched on the owner runtime port 3995');
  assert.notEqual(stablePort, devPort, 'the two channels need distinct ports');
  assert.notEqual(stablePort, 3996);
  evidence.launch = {
    mechanism: 'LaunchServices /usr/bin/open -n -F --env HOME/TMPDIR/PATH ... <staged app>',
    ports: { stable: stablePort, development: devPort },
    stablePortIsTempOverride: true,
    stablePortReason: 'owner installed Stable host/runtime is live on 3995; test never connects to or binds 3995',
    developmentUsedDefaultPort3996: devUsedDefaultPort,
    sharedTempHome: home,
    sharedTempDir: tmp,
    minimalPath: SYSTEM_PATH,
    ownerListenerPidsOn3995AtStart: ownerBefore.listenerPids,
  };

  const channels = {};
  for (const [role, port, outDir] of [
    ['stable', stablePort, join(base, 'stable-out')],
    ['development', devPort, join(base, 'development-out')],
  ]) {
    channels[role] = {
      role,
      plan: channelPlan(role, { port: String(port) }),
      port,
      outDir,
      manifestPath: join(outDir, 'package-manifest.json'),
      appPath: join(outDir, `${role === 'stable' ? 'Shall Control Center' : 'Shall Control Center Dev'}.app`),
      stateDir: join(home, 'Library', 'Application Support', role === 'stable' ? 'shall-control-center' : 'shall-control-center-dev'),
      hostLog: join(home, 'Library', 'Logs', role === 'stable' ? 'Shall Control Center' : 'Shall Control Center Dev', 'native-host.log'),
    };
  }
  const [stableCh, devCh] = [channels.stable, channels.development];
  for (const ch of [stableCh, devCh]) {
    ch.configPath = join(ch.stateDir, 'runtime-config');
    ch.cliConfigPath = join(ch.stateDir, 'cli-profile-config');
    ch.dataDir = join(ch.stateDir, 'data');
    ch.dbPath = join(ch.dataDir, 'shall-control-center.db');
    ch.pidFile = join(ch.stateDir, 'run', 'local-runtime.json');
    ch.runtimeLog = join(ch.stateDir, 'logs', 'local-runtime.log');
    ch.url = `http://127.0.0.1:${ch.port}`;
    ch.key = ch.role;
  }
  evidence.artifacts.outputDir = { stable: stableCh.outDir, development: devCh.outDir };

  // Always clean up only this test's own temp apps/processes (matched by their
  // temp app path). This runs on assertion failure too, so a failed run never
  // leaves a host/runtime behind and never touches the owner runtime.
  t.after(async () => {
    for (const reservation of [...reservations]) {
      try { await reservation.close(); } catch { /* already closed */ }
    }
    reservations.clear();
    for (const ch of Object.values(channels)) {
      if (!ch.realApp) continue;
      const hostNeedle = `${ch.realApp}/Contents/MacOS/ShallHost`;
      const nodeNeedle = `${ch.realApp}/Contents/Helpers/node`;
      for (const line of psLines().filter((entry) => entry.includes(hostNeedle))) {
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (!pidAlive(pid)) continue;
        if (quitBinary && existsSync(quitBinary)) {
          run(quitBinary, [String(pid)], { timeout: 20_000 });
          await waitFor(() => !pidAlive(pid), { timeoutMs: 8000, intervalMs: 200, label: 'cleanup host quit' }).catch(() => {});
        }
        if (pidAlive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } await sleep(400); }
        if (pidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } await sleep(200); }
      }
      for (const line of psLines().filter((entry) => entry.includes(nodeNeedle))) {
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (pidAlive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
      }
      await sleep(500);
      for (const line of psLines().filter((entry) => entry.includes(nodeNeedle))) {
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (pidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      }
    }
    await sleep(300);
    const leftovers = psLines().filter((line) => Object.values(channels).some((ch) => ch.realApp && line.includes(`${ch.realApp}/Contents/`)));
    if (leftovers.length > 0) {
      process.stderr.write(`channel isolation cleanup left processes; kept ${base}:\n${leftovers.join('\n')}\n`);
    } else if (KEEP_TEMP) {
      process.stderr.write(`channel isolation temp staging kept at ${base}\n`);
    } else {
      rmSync(base, { recursive: true, force: true });
    }
  });

  const closeReservation = async (reservation) => {
    if (!reservation) return;
    reservations.delete(reservation);
    await reservation.close();
  };

  // ---- build both channels (full .app + DMG + manifest) ---------------------
  const buildCommands = {
    stable: [PACKAGE_SCRIPT, '--channel', 'stable', '--port', String(stablePort), '--output', stableCh.outDir, '--node', process.execPath],
    development: [PACKAGE_SCRIPT, '--channel', 'development', '--port', String(devPort), '--output', devCh.outDir, '--node', process.execPath],
  };
  evidence.commands.packageStable = `bash ${buildCommands.stable.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`;
  evidence.commands.packageDevelopment = `bash ${buildCommands.development.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`;

  for (const role of ['stable', 'development']) {
    const ch = channels[role];
    const command = buildCommands[role];
    const startedAt = Date.now();
    const build = run('/bin/bash', command, { timeout: 600_000, env: process.env });
    ch.buildMs = Date.now() - startedAt;
    ch.buildExitStatus = build.status;
    if (build.status !== 0) {
      process.stderr.write(`channel isolation build failed for ${role}\nstdout tail:\n${build.stdout.slice(-3000)}\nstderr tail:\n${build.stderr.slice(-5000)}\n`);
    }
    assert.equal(build.status, 0, `${role} packaging failed (status ${build.status}): ${build.stderr.slice(-3000)}`);
    ch.buildStdoutTail = build.stdout.slice(-1500);
    ch.manifest = JSON.parse(readFileSync(ch.manifestPath, 'utf8'));
    ch.appPath = join(ch.outDir, ch.manifest.app.directory);
    ch.realApp = realpathSync(ch.appPath);
    ch.realRuntimeRoot = join(ch.realApp, 'Contents', 'Resources', 'runtime');
    ch.bundledNode = join(ch.realApp, 'Contents', 'Helpers', 'node');

    assert.equal(ch.manifest.channel, role);
    assert.equal(ch.manifest.appName, ch.plan.appName);
    assert.equal(ch.manifest.bundleId, ch.plan.bundleId);
    assert.equal(ch.manifest.profileName, ch.plan.profileName);
    assert.equal(ch.manifest.port, ch.port);
    assert.equal(ch.manifest.stagingOnly, true);
    assert.equal(ch.manifest.signing.mode, 'ad-hoc');
    assert.equal(ch.manifest.signing.developerId, false);
    assert.equal(ch.manifest.signing.notarized, false);
    assert.equal(ch.manifest.verification.plistLint, true);
    assert.equal(ch.manifest.verification.codesignVerified, true);
    assert.equal(ch.manifest.verification.noPersonalData, true);
    assert.equal(ch.manifest.verification.dmgHdiutilVerify, true);
    assert.equal(ch.manifest.verification.dmgAttachCheck, true);
    assert.deepEqual(ch.manifest.verification.structureMissing, []);
    assert.equal(ch.manifest.verification.bundleId, ch.plan.bundleId);
    assert.ok(ch.manifest.dmg && ch.manifest.dmg.size > 0 && /^[0-9a-f]{64}$/.test(ch.manifest.dmg.sha256));
    const dmgPath = join(ch.outDir, ch.manifest.dmg.file);
    assert.equal(statSync(dmgPath).size, ch.manifest.dmg.size);
    assert.equal(sha256File(dmgPath), ch.manifest.dmg.sha256);
    assert.ok(existsSync(ch.appPath));
    assert.ok(existsSync(ch.bundledNode));

    // Independent manifest verification (re-hashes every file + DMG, codesign, plist).
    const verify = run('/bin/bash', [PACKAGE_SCRIPT, '--verify', ch.manifestPath], { timeout: 180_000 });
    assert.equal(verify.status, 0, `${role} manifest --verify failed: ${verify.stderr.slice(-2000)}`);
    ch.verifyExitStatus = verify.status;
    let verifyJson = null;
    try { verifyJson = JSON.parse(verify.stdout.trim().split('\n').pop()); } catch { /* keep null */ }
    assert.equal(verifyJson?.ok, true, `${role} verify output must be {ok:true}: ${verify.stdout.slice(-1000)}`);
    ch.verifyJson = verifyJson;

    // Info.plist identity, channel, profile, default port.
    const plistRun = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(ch.appPath, 'Contents', 'Info.plist')]);
    assert.equal(plistRun.status, 0, `plutil JSON conversion failed: ${plistRun.stderr}`);
    const plist = JSON.parse(plistRun.stdout);
    assert.equal(plist.CFBundleIdentifier, ch.plan.bundleId);
    assert.equal(plist.CFBundleDisplayName, ch.plan.appName);
    assert.equal(plist.CFBundleName, ch.plan.appName);
    assert.equal(plist.CFBundleExecutable, 'Shall');
    assert.equal(plist.ShallChannel, role);
    assert.equal(plist.ShallProfileName, ch.plan.profileName);
    assert.equal(plist.ShallDefaultPort, ch.port);
    assert.equal(plist.CFBundleShortVersionString, ch.manifest.version);
    assert.equal(plist.CFBundleVersion, String(ch.manifest.build));
    ch.plist = {
      CFBundleIdentifier: plist.CFBundleIdentifier,
      CFBundleDisplayName: plist.CFBundleDisplayName,
      CFBundleExecutable: plist.CFBundleExecutable,
      ShallChannel: plist.ShallChannel,
      ShallProfileName: plist.ShallProfileName,
      ShallDefaultPort: plist.ShallDefaultPort,
      CFBundleShortVersionString: plist.CFBundleShortVersionString,
      CFBundleVersion: plist.CFBundleVersion,
      ShallBundledNodeVersion: plist.ShallBundledNodeVersion ?? null,
    };

    ch.packageInfo = JSON.parse(readFileSync(join(ch.appPath, 'Contents', 'Resources', 'package-info.json'), 'utf8'));
    assert.equal(ch.packageInfo.channel, role);
    assert.equal(ch.packageInfo.profileName, ch.plan.profileName);
    assert.equal(ch.packageInfo.port, ch.port);

    ch.manifestSha256 = sha256File(ch.manifestPath);
    ch.hostExecutableSha256 = sha256File(join(ch.realApp, 'Contents', 'MacOS', 'ShallHost'));
    ch.launcherSha256 = sha256File(join(ch.realApp, 'Contents', 'MacOS', 'Shall'));

    evidence.artifacts.channels[role] = {
      appPath: ch.appPath,
      realAppPath: ch.realApp,
      bundleId: ch.manifest.bundleId,
      appName: ch.manifest.appName,
      version: ch.manifest.version,
      build: ch.manifest.build,
      port: ch.port,
      profileName: ch.manifest.profileName,
      app: {
        directory: ch.manifest.app.directory,
        fileCount: ch.manifest.app.fileCount,
        symlinkCount: ch.manifest.app.symlinkCount,
        totalBytes: ch.manifest.app.totalBytes,
      },
      dmg: ch.manifest.dmg,
      node: ch.manifest.node,
      signing: ch.manifest.signing,
      verification: ch.manifest.verification,
      manifestPath: ch.manifestPath,
      manifestSha256: ch.manifestSha256,
      hostExecutableSha256: ch.hostExecutableSha256,
      launcherSha256: ch.launcherSha256,
      plist: ch.plist,
      buildMs: ch.buildMs,
      buildExitStatus: ch.buildExitStatus,
      verifyExitStatus: ch.verifyExitStatus,
      verifyJson: ch.verifyJson,
      packageInfo: ch.packageInfo,
      inputs: ch.manifest.inputs,
    };
  }

  // Both apps must live in distinct temp locations, and the DMGs must be channel specific.
  assert.notEqual(stableCh.realApp, devCh.realApp);
  assert.notEqual(stableCh.manifest.dmg?.file, devCh.manifest.dmg?.file);
  assert.notEqual(stableCh.manifest.bundleId, devCh.manifest.bundleId);

  // ---- launch both apps under the SAME shared temp HOME ---------------------
  const decoyEnv = {
    PORT: '3995',
    SHALL_PORT: '3995',
    SHALL_ROOT: REPO,
    SHALL_DATA_DIR: join(base, 'decoy-data'),
    SHALL_STATE_DIR: join(base, 'decoy-state'),
    SHALL_RUN_DIR: join(base, 'decoy-run'),
    SHALL_LOG_DIR: join(base, 'decoy-logs'),
    SHALL_HOST_CONFIG: join(base, 'decoy-config'),
  };
  evidence.launch.ambientDecoyEnv = decoyEnv;
  const openArgsFor = (appPath) => {
    const args = ['-n', '-F'];
    for (const [key, value] of Object.entries({ HOME: home, PATH: SYSTEM_PATH, TMPDIR: tmp, LANG: 'en_US.UTF-8', ...decoyEnv })) {
      args.push('--env', `${key}=${value}`);
    }
    args.push(appPath);
    return args;
  };
  evidence.commands.openStable = `/usr/bin/open ${openArgsFor(stableCh.appPath).map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`;
  evidence.commands.openDevelopment = `/usr/bin/open ${openArgsFor(devCh.appPath).map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')}`;

  const missingNode = run('/usr/bin/env', ['node', '--version'], { env: { HOME: home, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8' } });
  assert.notEqual(missingNode.status, 0, 'test PATH must not provide a system node');
  evidence.launch.noSystemNode = { resolved: false, exitStatus: missingNode.status, stderr: missingNode.stderr.trim() };

  // Evidence that the temp HOME does not leak into the real owner home.
  assert.notEqual(realpathSync(home), realpathSync(homedir()));

  await closeReservation(stableReservation);
  await closeReservation(devReservation);

  const launchStartedAt = Date.now();
  const openStable = run('/usr/bin/open', openArgsFor(stableCh.appPath), { timeout: 30_000 });
  assert.equal(openStable.status, 0, `open Stable failed: ${openStable.stderr}`);
  const openDev = run('/usr/bin/open', openArgsFor(devCh.appPath), { timeout: 30_000 });
  assert.equal(openDev.status, 0, `open Development failed: ${openDev.stderr}`);

  const [stableHealth, devHealth] = await Promise.all([
    waitForHealth(stablePort, 120_000),
    waitForHealth(devPort, 120_000),
  ]);
  const launchToBothHealthyMs = Date.now() - launchStartedAt;
  evidence.launch.launchToBothHealthyMs = launchToBothHealthyMs;

  const observe = (ch) => {
    const lines = psLines();
    const hostLines = lines.filter((line) => line.includes(`${ch.realApp}/Contents/MacOS/ShallHost`));
    const nodeLines = lines.filter((line) => line.includes(`${ch.realApp}/Contents/Helpers/node`));
    const serverLines = nodeLines.filter((line) => line.includes('apps/local-runtime/src/server.js'));
    const helperLines = nodeLines.filter((line) => !line.includes('apps/local-runtime/src/server.js'));
    const hostPid = hostLines.length === 1 ? Number(hostLines[0].trim().split(/\s+/)[0]) : null;
    const runtimePid = serverLines.length === 1 ? Number(serverLines[0].trim().split(/\s+/)[0]) : null;
    let pidMeta = null;
    try { pidMeta = existsSync(ch.pidFile) ? JSON.parse(readFileSync(ch.pidFile, 'utf8')) : null; } catch { pidMeta = null; }
    return {
      hostLines,
      nodeLines,
      serverLines,
      helperLines,
      hostPid,
      runtimePid,
      listeners: listenersOn(ch.port),
      pidMeta,
    };
  };

  const assertChannelObservation = (ch) => {
    const obs = ch.obs;
    assert.equal(obs.hostLines.length, 1, `${ch.role}: expected exactly one staged ShallHost, got ${JSON.stringify(obs.hostLines)}`);
    assert.equal(obs.serverLines.length, 1, `${ch.role}: expected exactly one bundled runtime server, got ${JSON.stringify(obs.serverLines)}`);
    assert.equal(obs.nodeLines.length, 1, `${ch.role}: expected exactly one bundled Node process, got ${JSON.stringify(obs.nodeLines)}`);
    assert.ok(obs.hostPid > 0 && obs.runtimePid > 0);
    assert.notEqual(obs.hostPid, obs.runtimePid);
    assert.deepEqual(obs.listeners, [obs.runtimePid], `${ch.role}: port ${ch.port} must have exactly its own bundled runtime listener`);

    assert.ok(obs.hostLines[0].includes(`${ch.realApp}/Contents/MacOS/ShallHost`), obs.hostLines[0]);
    assert.ok(obs.serverLines[0].includes(`${ch.realApp}/Contents/Helpers/node`), obs.serverLines[0]);
    assert.ok(obs.serverLines[0].includes(`${ch.realApp}/Contents/Resources/runtime/apps/local-runtime/src/server.js`), obs.serverLines[0]);
    assert.ok(obs.serverLines[0].includes(`--port ${ch.port}`), obs.serverLines[0]);
    assert.ok(obs.hostLines[0].includes('--config '), obs.hostLines[0]);
    assert.equal(obs.hostLines[0].includes(REPO), false, 'host argv must not reference the source checkout');
    assert.equal(obs.serverLines[0].includes(REPO), false, 'runtime argv must not reference the source checkout');

    const observedConfigPath = obs.hostLines[0].slice(obs.hostLines[0].indexOf('--config ') + '--config '.length).trim();
    assert.equal(realpathSync(observedConfigPath), realpathSync(ch.configPath), `${ch.role}: host must use its own temp-HOME profile config`);
    ch.observedConfigPath = observedConfigPath;

    assert.ok(obs.pidMeta, `${ch.role}: PID metadata must exist at ${ch.pidFile}`);
    assert.equal(obs.pidMeta.pid, obs.runtimePid);
    assert.equal(obs.pidMeta.port, ch.port);
    assert.equal(obs.pidMeta.state, 'running');
    assert.equal(obs.pidMeta.url.replace(/\/$/, ''), `http://127.0.0.1:${ch.port}`);
    assert.equal(realpathSync(obs.pidMeta.repoRoot), ch.realRuntimeRoot);
    assert.equal(realpathSync(obs.pidMeta.entry), join(ch.realRuntimeRoot, 'apps', 'local-runtime', 'src', 'server.js'));
    assert.equal(realpathSync(obs.pidMeta.nodePath), realpathSync(ch.bundledNode));
  };

  const waitForSteadyChannel = async (ch, timeoutMs = 90_000) => {
    await waitFor(() => {
      const snap = observe(ch);
      return snap.hostLines.length === 1 && snap.serverLines.length === 1 && snap.nodeLines.length === 1;
    }, { timeoutMs, intervalMs: 300, label: `${ch.role}: one host + one bundled runtime (and no transient CLI helper)` });
    ch.obs = observe(ch);
    assertChannelObservation(ch);
    return ch.obs;
  };

  for (const ch of [stableCh, devCh]) {
    ch.health = ch === stableCh ? stableHealth : devHealth;
    assert.equal(ch.health.status, 'ok');
    assert.equal(ch.health.app, ch.plan.appName, `${ch.role}: health identity`);
    assert.equal(ch.health.version, '0.1.0');
    assert.equal(ch.health.dataProfile?.id, 'data');
    assert.equal(realpathSync(ch.health.dataProfile.dataDir), realpathSync(ch.dataDir), `${ch.role}: health dataDir must be its own temp-HOME profile`);
    assert.equal(realpathSync(ch.health.dataProfile.dataDir).startsWith(`${realpathSync(home)}${sep}`), true);

    const brand = await apiJson(ch.port, '/api/v1/brand');
    assert.equal(brand.status, 200);
    assert.equal(brand.json.appName, ch.plan.appName);
    ch.brandAppName = brand.json.appName;

    const v3 = await apiJson(ch.port, '/v3');
    assert.equal(v3.status, 200);
    const expectedTitle = ch.plan.appName === 'Vanthor' ? '<title>Vanthor</title>' : `<title>${ch.plan.appName} — Workspace</title>`;
    assert.ok(v3.text.includes(expectedTitle), `${ch.role}: /v3 title must carry its channel brand`);

    const hostLogText = await waitFor(() => {
      if (!existsSync(ch.hostLog)) return '';
      const text = readFileSync(ch.hostLog, 'utf8');
      return text.includes('workspace loaded path=/v3') ? text : '';
    }, { timeoutMs: 30_000, label: `${ch.role}: its own temp-HOME native host log with workspace loaded` });
    assert.ok(hostLogText.includes(`configuration loaded from ${ch.configPath}: port=${ch.port}`), `host log must record its own config + port: ${hostLogText.slice(-1500)}`);
    assert.ok(hostLogText.includes('post-start health verified'), hostLogText.slice(-1500));
    assert.ok(hostLogText.includes('workspace loaded path=/v3'), hostLogText.slice(-1500));
    ch.initialHostLogBytes = Buffer.byteLength(hostLogText);
    ch.initialHostLogChecks = {
      configurationLoadedOwnConfigAndPort: true,
      postStartHealthVerified: true,
      workspaceLoadedV3: true,
    };
  }
  await Promise.all([waitForSteadyChannel(stableCh), waitForSteadyChannel(devCh)]);

  evidence.launch.stable = {
    port: stablePort,
    health: stableHealth,
    brandAppName: stableCh.brandAppName,
    host: { pid: stableCh.obs.hostPid, argv: stableCh.obs.hostLines[0] },
    runtime: {
      pid: stableCh.obs.runtimePid,
      argv: stableCh.obs.serverLines[0],
      listenerPids: stableCh.obs.listeners,
      pidMetadata: stableCh.obs.pidMeta,
    },
    observedConfigPath: stableCh.observedConfigPath,
    initialHostLogChecks: stableCh.initialHostLogChecks,
  };
  evidence.launch.development = {
    port: devPort,
    health: devHealth,
    brandAppName: devCh.brandAppName,
    host: { pid: devCh.obs.hostPid, argv: devCh.obs.hostLines[0] },
    runtime: {
      pid: devCh.obs.runtimePid,
      argv: devCh.obs.serverLines[0],
      listenerPids: devCh.obs.listeners,
      pidMetadata: devCh.obs.pidMeta,
    },
    observedConfigPath: devCh.observedConfigPath,
    initialHostLogChecks: devCh.initialHostLogChecks,
  };

  // Ambient SHALL_* decoys must have been ignored completely (not even created).
  for (const key of ['SHALL_DATA_DIR', 'SHALL_STATE_DIR', 'SHALL_RUN_DIR', 'SHALL_LOG_DIR', 'SHALL_HOST_CONFIG']) {
    assert.equal(existsSync(decoyEnv[key]), false, `ambient decoy ${key} must not be consulted: ${decoyEnv[key]}`);
  }
  evidence.launch.decoyPathsUntouched = true;

  // ---- isolation assertions: profile paths, config, data, DB, pid, logs ------
  const pathsOf = (ch) => ({
    stateDir: ch.stateDir,
    cliConfigPath: ch.cliConfigPath,
    dataDir: ch.dataDir,
    dbPath: ch.dbPath,
    pidFile: ch.pidFile,
    hostLog: ch.hostLog,
    runtimeLog: ch.runtimeLog,
  });
  const stablePaths = pathsOf(stableCh);
  const devPaths = pathsOf(devCh);
  for (const field of ['stateDir', 'cliConfigPath', 'dataDir', 'dbPath', 'pidFile', 'hostLog', 'runtimeLog']) {
    assert.notEqual(stablePaths[field], devPaths[field], `${field} must differ between channels`);
  }
  assert.notEqual(stableCh.obs.hostPid, devCh.obs.hostPid);
  assert.notEqual(stableCh.obs.runtimePid, devCh.obs.runtimePid);
  assert.equal(new Set([stableCh.obs.hostPid, stableCh.obs.runtimePid, devCh.obs.hostPid, devCh.obs.runtimePid]).size, 4);
  assert.notEqual(stablePort, devPort);
  assert.notEqual(stablePort, 3995);
  assert.ok(stableCh.obs.listeners.every((pid) => pid === stableCh.obs.runtimePid));
  assert.ok(devCh.obs.listeners.every((pid) => pid === devCh.obs.runtimePid));

  // config files are per-profile, mode 0600 inside a 0700 directory, and hold only their own channel paths/port.
  const configEvidence = {};
  const cliConfigEvidence = {};
  for (const ch of [stableCh, devCh]) {
    const other = ch === stableCh ? devCh : stableCh;
    assert.ok(existsSync(ch.configPath), `${ch.role}: runtime-config exists`);
    assert.ok(existsSync(ch.cliConfigPath), `${ch.role}: cli-profile-config exists`);
    const stat = statSync(ch.configPath);
    assert.equal(stat.mode & 0o777, 0o600, `${ch.role}: runtime-config must be 0600`);
    assert.equal(statSync(ch.stateDir).mode & 0o777, 0o700, `${ch.role}: profile dir must be 0700`);
    const text = readFileSync(ch.configPath, 'utf8');
    const values = parseShellConfig(text);
    assert.deepEqual(Object.keys(values).sort(), ['SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_ROOT', 'SHALL_STATE_DIR']);
    assert.equal(realpathSync(values.SHALL_ROOT), ch.realRuntimeRoot);
    assert.equal(realpathSync(values.SHALL_NODE_BIN), realpathSync(ch.bundledNode));
    assert.equal(values.SHALL_PORT, String(ch.port));
    assert.equal(realpathSync(values.SHALL_STATE_DIR), realpathSync(ch.stateDir));
    assert.equal(text.includes(other.realApp), false, `${ch.role}: runtime-config must not reference the other channel app`);
    // Compare resolved paths: the state-dir strings are prefixes of each other
    // ("shall-control-center" vs "shall-control-center-dev"), so a substring
    // check is wrong here. The resolved equality above already proves the file
    // names its own profile only.
    assert.equal(realpathSync(values.SHALL_STATE_DIR) === realpathSync(other.stateDir), false);
    configEvidence[ch.role] = {
      path: ch.observedConfigPath,
      expectedPath: ch.configPath,
      mode: (stat.mode & 0o777).toString(8),
      profileDirMode: (statSync(ch.stateDir).mode & 0o777).toString(8),
      values,
      sha256: sha256File(ch.configPath),
    };

    const cliText = readFileSync(ch.cliConfigPath, 'utf8');
    const cliValues = parseShellConfig(cliText);
    assert.deepEqual(Object.keys(cliValues).sort(), ['SHALL_NODE_BIN', 'SHALL_PORT', 'SHALL_ROOT']);
    assert.equal(cliValues.SHALL_PORT, String(ch.port));
    assert.equal(realpathSync(cliValues.SHALL_ROOT), ch.realRuntimeRoot);
    assert.equal(realpathSync(cliValues.SHALL_NODE_BIN), realpathSync(ch.bundledNode));
    cliConfigEvidence[ch.role] = {
      path: ch.cliConfigPath,
      mode: (statSync(ch.cliConfigPath).mode & 0o777).toString(8),
      values: cliValues,
      sha256: sha256File(ch.cliConfigPath),
    };
  }
  assert.notEqual(configEvidence.stable.sha256, configEvidence.development.sha256);

  // data dir + DB paths, existence, distinct inodes, sizes.
  const dbEvidence = {};
  for (const ch of [stableCh, devCh]) {
    assert.ok(existsSync(ch.dataDir), `${ch.role}: dataDir exists`);
    assert.ok(existsSync(ch.dbPath), `${ch.role}: SQLite DB exists at ${ch.dbPath}`);
    const dbStat = statSync(ch.dbPath);
    assert.ok(dbStat.size > 0);
    ch.dbIno = dbStat.ino;
    ch.dbSize = dbStat.size;
    dbEvidence[ch.role] = { path: ch.dbPath, ino: dbStat.ino, size: dbStat.size };
  }
  assert.notEqual(stableCh.dbIno, devCh.dbIno, 'DB files must be distinct inodes');
  assert.notEqual(realpathSync(stableCh.dataDir), realpathSync(devCh.dataDir));

  // log files: own host log + own runtime log exist and reference only their own config/port.
  const logEvidence = {};
  for (const ch of [stableCh, devCh]) {
    const other = ch === stableCh ? devCh : stableCh;
    assert.ok(existsSync(ch.hostLog), `${ch.role}: host log exists at ${ch.hostLog}`);
    assert.ok(existsSync(ch.runtimeLog), `${ch.role}: runtime log exists at ${ch.runtimeLog}`);
    const hostLog = readFileSync(ch.hostLog, 'utf8');
    const runtimeLog = readFileSync(ch.runtimeLog, 'utf8');
    assert.ok(hostLog.includes(ch.configPath), 'host log references own config');
    assert.ok(hostLog.includes(`port=${ch.port}`), 'host log references own port');
    assert.equal(hostLog.includes(other.configPath), false, 'host log must not reference the other channel config');
    assert.equal(hostLog.includes(`port=${other.port}`), false, 'host log must not reference the other channel port');
    assert.ok(runtimeLog.length > 0, 'runtime log has content');
    assert.ok(runtimeLog.includes(String(ch.port)), 'runtime log references own port');
    assert.equal(runtimeLog.includes(String(other.port)), false, 'runtime log must not reference the other channel port');
    assert.notEqual(statSync(ch.hostLog).ino, statSync(other.hostLog).ino);
    logEvidence[ch.role] = {
      hostLog: { path: ch.hostLog, bytes: Buffer.byteLength(hostLog), ino: statSync(ch.hostLog).ino, sha256: sha256File(ch.hostLog) },
      runtimeLog: { path: ch.runtimeLog, bytes: Buffer.byteLength(runtimeLog), ino: statSync(ch.runtimeLog).ino, sha256: sha256File(ch.runtimeLog) },
      hostLogMentionsOwnConfig: true,
      hostLogMentionsOwnPort: true,
      hostLogMentionsOtherConfig: false,
      runtimeLogMentionsOwnPort: true,
      runtimeLogMentionsOtherPort: false,
    };
  }

  evidence.isolation = {
    sharedTempHome: home,
    ownerHomeRealPath: realpathSync(homedir()),
    tempHomeRealPath: realpathSync(home),
    portMapping: { stable: stablePort, development: devPort, owner3995Untouched: true },
    profileNames: { stable: stableCh.plan.profileName, development: devCh.plan.profileName },
    paths: { stable: stablePaths, development: devPaths },
    runtimeConfig: configEvidence,
    cliProfileConfig: cliConfigEvidence,
    db: dbEvidence,
    logs: logEvidence,
    processes: {
      stable: { hostPid: stableCh.obs.hostPid, runtimePid: stableCh.obs.runtimePid, hostCount: 1, bundledRuntimeCount: 1, listenerPids: stableCh.obs.listeners },
      development: { hostPid: devCh.obs.hostPid, runtimePid: devCh.obs.runtimePid, hostCount: 1, bundledRuntimeCount: 1, listenerPids: devCh.obs.listeners },
    },
    checks: {
      profileNamesDistinct: true,
      configPathsDistinct: true,
      dataDirsDistinct: true,
      dbPathsDistinct: true,
      dbInodesDistinct: true,
      pidFilesDistinct: true,
      hostLogsDistinct: true,
      runtimeLogsDistinct: true,
      portsDistinct: true,
      pidsDistinct: true,
      oneHostAndOneBundledRuntimePerChannel: true,
      eachListenerBelongsToItsOwnRuntimePid: true,
      processArgvReferencesOwnTempAppOnly: true,
    },
  };

  // ---- synthetic data isolation over HTTP + direct SQLite + byte scan ---------
  const tag = `v64iso-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const stableToken = `${tag}-stable`;
  const devToken = `${tag}-dev`;
  const names = {
    stableWorkspace: `V6.4 isolation STABLE ${stableToken}`,
    stableProject: `V6.4 isolation STABLE project ${stableToken}`,
    devWorkspace: `V6.4 isolation DEV ${devToken}`,
    devProject: `V6.4 isolation DEV project ${devToken}`,
  };
  assert.ok(names.stableWorkspace.length <= 120);

  const listWorkspaces = async (port) => (await apiJson(port, '/api/v1/workspaces')).json.workspaces;
  const listProjects = async (port) => (await apiJson(port, '/api/v1/projects')).json.projects;

  const stableOrgId = (await listWorkspaces(stablePort)).find((w) => w.organizationId)?.organizationId;
  const devOrgId = (await listWorkspaces(devPort)).find((w) => w.organizationId)?.organizationId;
  assert.ok(stableOrgId, 'stable bootstrap workspace exposes its organizationId');
  assert.ok(devOrgId, 'development bootstrap workspace exposes its organizationId');

  const createStableWorkspace = await apiJson(stablePort, '/api/v1/workspaces', { method: 'POST', body: { organizationId: stableOrgId, name: names.stableWorkspace } });
  assert.equal(createStableWorkspace.status, 201, `create stable workspace failed: ${createStableWorkspace.text}`);
  const stableWorkspace = createStableWorkspace.json.workspace;
  assert.equal(stableWorkspace.name, names.stableWorkspace);
  const createStableProject = await apiJson(stablePort, '/api/v1/projects', { method: 'POST', body: { name: names.stableProject, workspaceId: stableWorkspace.id } });
  assert.equal(createStableProject.status, 201, `create stable project failed: ${createStableProject.text}`);
  const stableProject = createStableProject.json.project;
  assert.equal(stableProject.workspaceId, stableWorkspace.id);

  // Immediately after writing to Stable, Development has neither marker.
  const devWsAfterStable = await listWorkspaces(devPort);
  const devProjectsAfterStable = await listProjects(devPort);
  assert.equal(devWsAfterStable.some((w) => w.id === stableWorkspace.id || w.name.includes(stableToken)), false);
  assert.equal(devProjectsAfterStable.some((p) => p.id === stableProject.id || p.name.includes(stableToken)), false);
  const devGetStableWorkspace = await apiJson(devPort, `/api/v1/workspaces/${encodeURIComponent(stableWorkspace.id)}`);
  assert.equal(devGetStableWorkspace.status, 404, `Development must not resolve Stable workspace id: ${devGetStableWorkspace.text}`);

  const stableWsAfterStable = await listWorkspaces(stablePort);
  const stableProjectsAfterStable = await listProjects(stablePort);
  assert.ok(stableWsAfterStable.some((w) => w.id === stableWorkspace.id));
  assert.ok(stableProjectsAfterStable.some((p) => p.id === stableProject.id));

  // Now write the Development-only marker and prove the reverse direction.
  const createDevWorkspace = await apiJson(devPort, '/api/v1/workspaces', { method: 'POST', body: { organizationId: devOrgId, name: names.devWorkspace } });
  assert.equal(createDevWorkspace.status, 201, `create dev workspace failed: ${createDevWorkspace.text}`);
  const devWorkspace = createDevWorkspace.json.workspace;
  assert.equal(devWorkspace.name, names.devWorkspace);
  const createDevProject = await apiJson(devPort, '/api/v1/projects', { method: 'POST', body: { name: names.devProject, workspaceId: devWorkspace.id } });
  assert.equal(createDevProject.status, 201, `create dev project failed: ${createDevProject.text}`);
  const devProject = createDevProject.json.project;
  assert.equal(devProject.workspaceId, devWorkspace.id);

  const stableWsAfterBoth = await listWorkspaces(stablePort);
  const stableProjectsAfterBoth = await listProjects(stablePort);
  assert.equal(stableWsAfterBoth.some((w) => w.id === devWorkspace.id || w.name.includes(devToken)), false);
  assert.equal(stableProjectsAfterBoth.some((p) => p.id === devProject.id || p.name.includes(devToken)), false);
  const stableGetDevWorkspace = await apiJson(stablePort, `/api/v1/workspaces/${encodeURIComponent(devWorkspace.id)}`);
  assert.equal(stableGetDevWorkspace.status, 404, `Stable must not resolve Development workspace id: ${stableGetDevWorkspace.text}`);
  assert.ok(stableWsAfterBoth.some((w) => w.id === stableWorkspace.id), 'Stable keeps its own marker');
  assert.equal(stableWsAfterBoth.some((w) => w.name.includes(devToken)), false);
  assert.ok((await listWorkspaces(devPort)).some((w) => w.id === devWorkspace.id), 'Development keeps its own marker');

  const sqliteRows = (dbPath, sql) => {
    const result = run('/usr/bin/sqlite3', ['-readonly', dbPath, sql]);
    assert.equal(result.status, 0, `sqlite3 failed on ${dbPath}: ${result.stderr}`);
    return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  };
  const stableWsDb = sqliteRows(stableCh.dbPath, `SELECT id || '|' || name FROM workspaces WHERE name LIKE '%${tag}%' ORDER BY id;`);
  const devWsDb = sqliteRows(devCh.dbPath, `SELECT id || '|' || name FROM workspaces WHERE name LIKE '%${tag}%' ORDER BY id;`);
  const stableProjectsDb = sqliteRows(stableCh.dbPath, `SELECT id || '|' || name FROM projects WHERE name LIKE '%${tag}%' ORDER BY id;`);
  const devProjectsDb = sqliteRows(devCh.dbPath, `SELECT id || '|' || name FROM projects WHERE name LIKE '%${tag}%' ORDER BY id;`);
  assert.deepEqual(stableWsDb, [`${stableWorkspace.id}|${names.stableWorkspace}`]);
  assert.deepEqual(devWsDb, [`${devWorkspace.id}|${names.devWorkspace}`]);
  assert.deepEqual(stableProjectsDb, [`${stableProject.id}|${names.stableProject}`]);
  assert.deepEqual(devProjectsDb, [`${devProject.id}|${names.devProject}`]);
  assert.equal(sqliteRows(devCh.dbPath, `SELECT id FROM workspaces WHERE name LIKE '%${stableToken}%';`).length, 0);
  assert.equal(sqliteRows(stableCh.dbPath, `SELECT id FROM workspaces WHERE name LIKE '%${devToken}%';`).length, 0);

  const grepMarker = (marker, directory) => run('/usr/bin/grep', ['-rlF', marker, directory]);
  const stableBytesInDevState = grepMarker(stableToken, devCh.stateDir);
  assert.equal(stableBytesInDevState.status, 1, `stable marker bytes must be absent from the whole development state dir: ${stableBytesInDevState.stdout}`);
  const devBytesInStableState = grepMarker(devToken, stableCh.stateDir);
  assert.equal(devBytesInStableState.status, 1, `development marker bytes must be absent from the whole stable state dir: ${devBytesInStableState.stdout}`);

  // Whole temp-HOME scan: a channel's token must never appear in a path owned
  // by the other channel (profiles, bundle-id preferences/caches, app bundle,
  // host log dir). Own-channel caches are allowed (WKWebView may store names).
  const stableHomeMatches = grepMarker(stableToken, home);
  assert.equal(stableHomeMatches.status, 0);
  const stableMatchList = stableHomeMatches.stdout.split('\n').filter(Boolean);
  assert.ok(stableMatchList.length > 0);
  for (const matched of stableMatchList) {
    const segments = matched.split(sep);
    assert.equal(segments.includes(devCh.plan.profileName), false, `stable token leaked into a development profile path: ${matched}`);
    assert.equal(segments.includes(devCh.plan.bundleId), false, `stable token leaked into a development bundle-id path: ${matched}`);
    assert.equal(segments.includes(devCh.plan.hostLogDirName), false, `stable token leaked into the development host log dir: ${matched}`);
    assert.equal(matched.startsWith(`${devCh.outDir}${sep}`), false, `stable token leaked into the development app output: ${matched}`);
  }
  const devHomeMatches = grepMarker(devToken, home);
  assert.equal(devHomeMatches.status, 0);
  for (const matched of devHomeMatches.stdout.split('\n').filter(Boolean)) {
    const segments = matched.split(sep);
    assert.equal(segments.includes(stableCh.plan.profileName), false, `development token leaked into a stable profile path: ${matched}`);
    assert.equal(segments.includes(stableCh.plan.bundleId), false, `development token leaked into a stable bundle-id path: ${matched}`);
    assert.equal(segments.includes(stableCh.plan.hostLogDirName), false, `development token leaked into the stable host log dir: ${matched}`);
    assert.equal(matched.startsWith(`${stableCh.outDir}${sep}`), false, `development token leaked into the stable app output: ${matched}`);
  }

  evidence.commands.sqliteWorkspacesStable = `/usr/bin/sqlite3 -readonly ${JSON.stringify(stableCh.dbPath)} "SELECT id || '|' || name FROM workspaces WHERE name LIKE '%${tag}%' ORDER BY id;"`;
  evidence.syntheticData = {
    tag,
    stableOnlyToken: stableToken,
    developmentOnlyToken: devToken,
    stable: {
      workspace: { id: stableWorkspace.id, name: stableWorkspace.name, organizationId: stableOrgId },
      project: { id: stableProject.id, name: stableProject.name, workspaceId: stableProject.workspaceId },
      dbWorkspaceRows: stableWsDb,
      dbProjectRows: stableProjectsDb,
      presentInOwnApi: true,
    },
    development: {
      workspace: { id: devWorkspace.id, name: devWorkspace.name, organizationId: devOrgId },
      project: { id: devProject.id, name: devProject.name, workspaceId: devProject.workspaceId },
      dbWorkspaceRows: devWsDb,
      dbProjectRows: devProjectsDb,
      presentInOwnApi: true,
    },
    crossChecks: {
      stableWorkspacePresentInDevelopmentApi: false,
      devWorkspacePresentInStableApi: false,
      stableProjectPresentInDevelopmentApi: false,
      devProjectPresentInStableApi: false,
      developmentGetStableWorkspaceHttpStatus: devGetStableWorkspace.status,
      stableGetDevWorkspaceHttpStatus: stableGetDevWorkspace.status,
      stableTokenBytesInDevelopmentStateDir: false,
      devTokenBytesInStableStateDir: false,
      stableHomeTokenMatchesOutsideStableStateDir: 0,
      devHomeTokenMatchesOutsideDevStateDir: 0,
      stableTokenHomeMatches: stableMatchList.map((p) => p.slice(home.length + 1)),
      devTokenHomeMatches: devHomeMatches.stdout.split('\n').filter(Boolean).map((p) => p.slice(home.length + 1)),
      directSqliteIsolation: true,
    },
  };

  // ---- quit both with PID-targeted Apple events -----------------------------
  const quitSwift = join(base, 'quit-target.swift');
  quitBinary = join(base, 'quit-target');
  writeFileSync(quitSwift, SWIFT_QUIT);
  const compileQuit = run('xcrun', ['swiftc', '-O', quitSwift, '-o', quitBinary], { timeout: 180_000 });
  assert.equal(compileQuit.status, 0, `compiling the targeted-quit helper failed: ${compileQuit.stderr.slice(-2000)}`);
  evidence.quit = {
    mechanism: 'compiled Swift helper: NSRunningApplication(processIdentifier: hostPid).terminate() — Apple event addressed to the staged host PID only (never bundle-id quit, because the installed Stable app shares the bundle id)',
  };

  const terminateChannelCleanly = async (ch) => {
    const obs = ch.obs;
    assert.ok(obs && obs.hostPid && obs.runtimePid, `${ch.role}: no live observation before quit`);
    const startedAt = Date.now();
    const quit = run(quitBinary, [String(obs.hostPid)], { timeout: 60_000 });
    assert.equal(quit.status, 0, `${ch.role}: targeted quit failed for host pid ${obs.hostPid}: ${quit.stderr} ${quit.stdout}`);
    assert.match(
      quit.stdout,
      new RegExp(`targeted NSRunningApplication\\.terminate\\(\\) pid=${obs.hostPid} bundle=${globToken(ch.plan.bundleId)}`),
      `targeted quit must address the staged host PID and its own bundle id: ${quit.stdout}`,
    );
    await waitFor(() => !pidAlive(obs.hostPid), { timeoutMs: 30_000, label: `${ch.role}: host exit after targeted Apple event quit` });
    const hostExitMs = Date.now() - startedAt;
    await waitFor(() => listenersOn(ch.port).length === 0, { timeoutMs: 30_000, label: `${ch.role}: listener on ${ch.port} to close` });
    const listenerClosedMs = Date.now() - startedAt;
    assert.equal(pidAlive(obs.runtimePid), false, `${ch.role}: bundled runtime PID must be gone`);
    await waitFor(() => !existsSync(ch.pidFile), { timeoutMs: 15_000, label: `${ch.role}: PID metadata to be removed` });
    await waitFor(() => {
      if (!existsSync(ch.hostLog)) return false;
      const text = readFileSync(ch.hostLog, 'utf8');
      return text.includes('canonical stop finished') && text.includes('stop confirmed: health endpoint is no longer healthy');
    }, { timeoutMs: 20_000, label: `${ch.role}: host log clean stop confirmation` });
    await waitFor(() => {
      const lines = psLines();
      return lines.filter((line) => line.includes(`${ch.realApp}/Contents/MacOS/ShallHost`)).length === 0
        && lines.filter((line) => line.includes(`${ch.realApp}/Contents/Helpers/node`)).length === 0;
    }, { timeoutMs: 15_000, label: `${ch.role}: no host/bundled runtime process remains` });

    const log = readFileSync(ch.hostLog, 'utf8');
    const flags = {
      terminationRequested: log.includes('termination requested'),
      canonicalStopFinished: log.includes('canonical stop finished'),
      stoppedState: log.includes('"state":"stopped"'),
      removedPidFile: log.includes('"removedPidFile":true'),
      stopConfirmed: log.includes('stop confirmed: health endpoint is no longer healthy'),
    };
    for (const [key, value] of Object.entries(flags)) assert.equal(value, true, `${ch.role}: host log must contain ${key}`);
    let healthUnreachable = false;
    try {
      await fetch(`${ch.url}/api/v1/health`, { signal: AbortSignal.timeout(1500) });
    } catch {
      healthUnreachable = true;
    }
    assert.equal(healthUnreachable, true, `${ch.role}: health must be unreachable after quit`);
    assert.equal(listenersOn(ch.port).length, 0);
    return {
      hostPid: obs.hostPid,
      runtimePid: obs.runtimePid,
      targetedQuitStdout: quit.stdout.trim(),
      hostExitMs,
      listenerClosedMs,
      pidMetadataRemoved: true,
      hostLogFlags: flags,
      healthUnreachable,
      hostProcessesRemaining: 0,
      runtimeProcessesRemaining: 0,
    };
  };

  // Quit Stable first while Development stays up: quits are independent too.
  const stableQuit = await terminateChannelCleanly(stableCh);
  const devHealthAfterStableQuit = await apiJson(devPort, '/api/v1/health');
  assert.equal(devHealthAfterStableQuit.status, 200);
  assert.equal(devHealthAfterStableQuit.json.app, devCh.plan.appName);
  assert.deepEqual(listenersOn(devPort), [devCh.obs.runtimePid], 'Development listener stays up after Stable quit');
  assert.deepEqual(listenersOn(stablePort), [], 'Stable listener is down after its own quit');
  stableQuit.developmentStayedHealthyAfterStableQuit = true;

  const devQuit = await terminateChannelCleanly(devCh);
  assert.deepEqual(listenersOn(stablePort), []);
  assert.deepEqual(listenersOn(devPort), []);
  assert.equal(psLines().filter((line) => line.includes(`${stableCh.realApp}/Contents/`) || line.includes(`${devCh.realApp}/Contents/`)).length, 0);
  evidence.quit.stable = stableQuit;
  evidence.quit.development = devQuit;
  evidence.quit.bothStopped = true;

  // ---- independent restart: Stable alone, then Development alone -----------
  const restartChannel = async (ch, otherCh) => {
    const before = {
      otherHostLines: psLines().filter((line) => line.includes(`${otherCh.realApp}/Contents/MacOS/ShallHost`)).length,
      otherNodeLines: psLines().filter((line) => line.includes(`${otherCh.realApp}/Contents/Helpers/node`)).length,
      otherListeners: listenersOn(otherCh.port),
      otherPidFileExists: existsSync(otherCh.pidFile),
    };
    assert.deepEqual([before.otherHostLines, before.otherNodeLines, before.otherPidFileExists], [0, 0, false]);
    assert.deepEqual(before.otherListeners, []);

    const opened = run('/usr/bin/open', openArgsFor(ch.appPath), { timeout: 30_000 });
    assert.equal(opened.status, 0, `${ch.role}: restart open failed: ${opened.stderr}`);
    const health = await waitForHealth(ch.port, 120_000);
    assert.equal(health.status, 'ok');
    assert.equal(health.app, ch.plan.appName);
    assert.equal(realpathSync(health.dataProfile.dataDir), realpathSync(ch.dataDir));
    ch.obs = await waitForSteadyChannel(ch);
    assert.equal(listenersOn(ch.port).length, 1);
    assert.equal(listenersOn(otherCh.port).length, 0, `${ch.role}: other channel port must stay closed`);
    assert.equal(psLines().filter((line) => line.includes(`${otherCh.realApp}/Contents/`)).length, 0, `${ch.role}: restart must not start the other channel`);

    const own = ch === stableCh ? stableToken : devToken;
    const other = ch === stableCh ? devToken : stableToken;
    const wsList = await listWorkspaces(ch.port);
    const projectList = await listProjects(ch.port);
    assert.equal(wsList.some((w) => w.name.includes(other)), false);
    assert.equal(projectList.some((p) => p.name.includes(other)), false);
    assert.ok(wsList.some((w) => w.name.includes(own)), `${ch.role}: own synthetic workspace must persist after restart`);
    assert.ok(projectList.some((p) => p.name.includes(own)), `${ch.role}: own synthetic project must persist after restart`);

    // other channel data is still only in the other (stopped) DB, never served by this channel
    const crossGet = ch === stableCh
      ? await apiJson(ch.port, `/api/v1/workspaces/${encodeURIComponent(devWorkspace.id)}`)
      : await apiJson(ch.port, `/api/v1/workspaces/${encodeURIComponent(stableWorkspace.id)}`);
    assert.equal(crossGet.status, 404);

    const quit = await terminateChannelCleanly(ch);
    assert.deepEqual(listenersOn(ch.port), []);
    assert.deepEqual(listenersOn(otherCh.port), []);
    return {
      restartedAlone: true,
      healthApp: health.app,
      dataProfile: health.dataProfile,
      ownMarkerPersisted: true,
      otherChannelMarkerAbsent: true,
      otherChannelWorkspaceGetHttpStatus: crossGet.status,
      otherChannelProcessesWhileRunning: 0,
      otherChannelListenersWhileRunning: 0,
      newHostPid: ch.obs.hostPid,
      newRuntimePid: ch.obs.runtimePid,
      quit,
      otherChannelStateBeforeRestart: before,
    };
  };

  const stableRestart = await restartChannel(stableCh, devCh);
  const devRestart = await restartChannel(devCh, stableCh);
  evidence.restart = {
    order: ['stable', 'development'],
    stable: stableRestart,
    development: devRestart,
    bothIndependentRestartsClean: true,
  };

  // ---- final owner isolation checks ----------------------------------------
  assert.deepEqual(listenersOn(stablePort), []);
  assert.deepEqual(listenersOn(devPort), []);
  assert.equal(psLines().filter((line) => line.includes(`${stableCh.realApp}/Contents/`) || line.includes(`${devCh.realApp}/Contents/`)).length, 0);

  const ownerAfter = snapshotOwner();
  const ownerLogAfter = readOwnerLogText(ownerHostLogPath);
  assert.deepEqual(ownerAfter.listenerPids, ownerBefore.listenerPids, 'owner listener on 3995 must be untouched');
  assert.deepEqual(ownerAfter.listenerLines, ownerBefore.listenerLines, 'owner runtime process must be untouched');
  assert.deepEqual(ownerAfter.hostLines, ownerBefore.hostLines, 'owner host process must be untouched');

  // The owner host legitimately appends its own health-check heartbeat lines
  // while this test runs (e.g. "health check start port=3995"). A byte-identical
  // owner-log stat is therefore NOT an isolation invariant. Require instead:
  //  - the owner host/listener identities are unchanged (asserted above), and
  //  - neither the full owner log nor the bytes appended during this run carry
  //    a temp-envelope/path or other-channel leak marker.
  const ownerFullLogMarkers = [
    ['tempEnvelopeBase', base],
    ['stableAppPath', stableCh.realApp],
    ['devAppPath', devCh.realApp],
    ['stableStateDir', stableCh.stateDir],
    ['devStateDir', devCh.stateDir],
    ['stableConfigPath', stableCh.configPath],
    ['devConfigPath', devCh.configPath],
    ['stableHostLog', stableCh.hostLog],
    ['devHostLog', devCh.hostLog],
    ['stableToken', stableToken],
    ['devToken', devToken],
  ];
  const ownerDeltaLogMarkers = [
    ...ownerFullLogMarkers,
    ['devAppName', devCh.plan.appName],
    ['devBundleId', devCh.plan.bundleId],
    ['stablePort', `port=${stablePort}`],
    ['stablePortUrl', `:${stablePort}/`],
    ['devPort', `port=${devPort}`],
    ['devPortUrl', `:${devPort}/`],
  ];
  const ownerLogLeakCheck = findOwnerLogLeaks(ownerLogBefore, ownerLogAfter, {
    fullMarkers: ownerFullLogMarkers,
    deltaMarkers: ownerDeltaLogMarkers,
  });
  assert.deepEqual(
    ownerLogLeakCheck.fullHits,
    [],
    `owner host log must not contain a temp/envelope/channel leak marker: ${ownerLogLeakCheck.fullHits.join(', ')}`,
  );
  assert.deepEqual(
    ownerLogLeakCheck.deltaHits,
    [],
    `owner host log bytes appended during this run must not contain a temp/envelope/channel leak marker: ${ownerLogLeakCheck.deltaHits.join(', ')}`,
  );
  assert.equal(ownerLogBefore.includes(base), false);
  assert.equal(ownerLogAfter.includes(base), false, 'owner host log must not mention the temp envelope');
  assert.equal(ownerLogAfter.includes(stableToken), false, 'owner host log must not contain the stable synthetic marker');
  assert.equal(ownerLogAfter.includes(devToken), false, 'owner host log must not contain the development synthetic marker');
  const ownerLogSizeBefore = ownerBefore.hostLogStat?.size ?? null;
  const ownerLogSizeAfter = ownerAfter.hostLogStat?.size ?? null;
  const ownerLogGrew = Number.isInteger(ownerLogSizeBefore) && Number.isInteger(ownerLogSizeAfter) && ownerLogSizeAfter > ownerLogSizeBefore;
  const ownerLogDeltaBytes = (ownerLogSizeBefore !== null && ownerLogSizeAfter !== null) ? ownerLogSizeAfter - ownerLogSizeBefore : null;
  const ownerLogDeltaLines = ownerLogLeakCheck.delta.split('\n').map((line) => line.trim()).filter(Boolean);
  const ownerLogDeltaHealthCheckOnly = ownerLogDeltaLines.length > 0
    && ownerLogDeltaLines.every((line) => /health (?:check start|verified|reverified)/.test(line));
  const ownerLogStatByteIdentical = JSON.stringify(ownerAfter.hostLogStat) === JSON.stringify(ownerBefore.hostLogStat);
  assert.equal((await fetch(`http://127.0.0.1:${stablePort}/api/v1/health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)), false);
  assert.equal((await fetch(`http://127.0.0.1:${devPort}/api/v1/health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)), false);

  evidence.ownerIsolation = {
    method: 'read-only observation only: ps/lsof/stat(host log), never connected to 3995 and never wrote owner state',
    ownerConfigPath,
    ownerHostLogPath,
    port3995ListenerPidsBefore: ownerBefore.listenerPids,
    port3995ListenerPidsAfter: ownerAfter.listenerPids,
    port3995ListenerPidsUnchanged: true,
    ownerRuntimeProcessLinesBefore: ownerBefore.listenerLines,
    ownerRuntimeProcessLinesAfter: ownerAfter.listenerLines,
    ownerHostLinesBefore: ownerBefore.hostLines,
    ownerHostLinesAfter: ownerAfter.hostLines,
    ownerHostProcessUnchanged: true,
    ownerHostLogStatBefore: ownerBefore.hostLogStat,
    ownerHostLogStatAfter: ownerAfter.hostLogStat,
    ownerHostLogStatByteIdentical: ownerLogStatByteIdentical,
    ownerHostLogGrowthAllowed: true,
    ownerHostLogGrew: ownerLogGrew,
    ownerHostLogDeltaBytes: ownerLogDeltaBytes,
    ownerHostLogAppendOnly: ownerLogLeakCheck.appendOnly,
    ownerHostLogDeltaLineCount: ownerLogDeltaLines.length,
    ownerHostLogDeltaHealthCheckOnly: ownerLogDeltaHealthCheckOnly,
    ownerHostLogDeltaSampleTail: ownerLogDeltaLines.slice(-6),
    ownerHostLogFullLeakMarkers: ownerLogLeakCheck.fullHits,
    ownerHostLogDeltaLeakMarkers: ownerLogLeakCheck.deltaHits,
    ownerHostLogMentionsTempEnvelope: false,
    ownerHostLogAssertionPolicy: 'owner host log growth (its own health-check lines) is allowed; fail only on temp-envelope/channel-leak markers in the full owner log or in the bytes appended during this run, or on owner process/listener identity changes',
    testConnectedToOwnerPort3995: false,
    testBoundOrSignaledOwnerPid: false,
  };

  // ---- sanity: no packaged process or listener from this test remains -------
  assert.equal(psLines().filter((line) => line.includes(`${stableCh.realApp}/Contents/`) || line.includes(`${devCh.realApp}/Contents/`)).length, 0);
  assert.deepEqual(listenersOn(stablePort), []);
  assert.deepEqual(listenersOn(devPort), []);

  evidence.tests = {
    command: 'SHALL_V64_CHANNEL_ISOLATION=1 node --test apps/local-runtime/test/v64-channel-isolation.test.js',
    alwaysRunContractTests: 2,
    optedInE2eTests: 1,
    durationMs: Date.now() - testStartedAt,
    note: 'This file is opt-in because it launches two real GUI apps through LaunchServices; the default run executes only the two contract tests.',
  };
  evidence.defectsFixed = [];
  evidence.testFixes = [
    'V6.4 channel isolation follow-up: removed the over-strict owner host-log stat equality assertion that failed when the owner host appended its own health-check lines during the test. Replaced it with a leak-marker check over the full owner log and the appended delta (temp envelope/path, channel app/state/config/host-log paths, synthetic tokens, dev app name/bundle id, this run channel ports). Owner process/listener identity equality remains asserted.',
  ];
  evidence.limits = [
    'Ad-hoc signed staging apps only (no Developer ID, no notarization, no Gatekeeper/spctl claim); staging output only, nothing installed into /Applications.',
    'Verified here: channel profiles/runtime-config/cli-profile-config, dataDir, SQLite DB rows/files, ports, PID metadata, host/runtime logs, per-channel host+runtime processes, HTTP visibility and restart persistence.',
    'NOT verified / not claimed: macOS Keychain items and credentials, Dock pin persistence, login items, LaunchServices registration/default handler, scheduler/lease/timer state, notification preferences, Swift UserDefaults/native preferences, WKWebView website-data/cache stores, keychain-backed secrets. These remain explicit gaps for D06.',
    'Shared read-only tool-discovery paths in runtime code still point at ~/Library/Application Support/shall-control-center/tools (Ollama/Go/worktrees) for both channels; not exercised here, and no claim is made that those tools are channel-isolated.',
    'Both channels used one shared fresh temp HOME in this run (stronger channel-evidence); the real owner HOME and the installed Stable runtime on 3995 were only observed read-only via ps/lsof/stat, never connected to or written.',
    'Stable was built and launched with an explicit temp port override (not 3995) because the owner Stable runtime was listening on 3995 during the test; the channel plan default remains 3995. Development used 3996 when free (see launch.developmentUsedDefaultPort3996) else a temp override.',
    'vendor/cezar is uninitialized and not bundled; no live Google auth, remote pairing, model provider or scheduler flow was exercised.',
    'macOS 27.0.1 arm64 only; only the arm64 slice of the bundled Node runtime was executed. DMG bytes are not claimed bit-reproducible.',
    'Temp staging directories are removed on a default pass; run with SHALL_V64_CHANNEL_ISOLATION_KEEP=1 to keep them. Evidence JSON records sizes/hashes captured before removal.',
  ];
  evidence.generatedAt = new Date().toISOString();
  evidence.verdict = 'pass';
  evidence.tempBaseKept = KEEP_TEMP;

  if (EVIDENCE_PATH) {
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    evidence.evidencePath = EVIDENCE_PATH;
  }

});
