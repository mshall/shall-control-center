import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isLocalRuntimeCommand, isPidAlive, readProcessCommand, redactSecrets,
  resolveHost, resolvePaths, resolvePort, validateMetadata, writeMetadataAtomic,
} from '../../../scripts/shall.mjs';
import { loadBrand } from '../src/brand.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const CLI = join(REPO, 'scripts', 'shall.mjs');
const ENTRY = join(REPO, 'apps', 'local-runtime', 'src', 'server.js');

function testEnv(base) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    SHALL_DATA_DIR: join(base, 'data'),
    SHALL_RUN_DIR: join(base, 'run'),
    SHALL_LOG_DIR: join(base, 'logs'),
    SHALL_HOST: '127.0.0.1',
    SHALL_COCKPIT_AUTOSTART: '0',
  };
}

function runCli(args, env, timeoutMs = 30_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: REPO,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    timer.unref();
    child.once('error', (error) => { clearTimeout(timer); rejectPromise(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function parseJson(result, label) {
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(`${label}: stdout was not JSON.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

function getFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', rejectPromise);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePromise(port));
    });
  });
}

function readJsonIfExists(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

async function cleanupTestRuntime(tempDir, pidFile, startedPids = new Set()) {
  const candidates = new Set([...startedPids].filter((pid) => Number.isInteger(pid)));
  const meta = readJsonIfExists(pidFile);
  if (meta && Number.isInteger(meta.pid)) candidates.add(meta.pid);
  for (const pid of candidates) {
    if (pid <= 1 || pid === process.pid || !isPidAlive(pid)) continue;
    // Only the PIDs this test itself started (or a live process whose command
    // line is the test's local-runtime entry) may be force-cleaned here.
    if (!startedPids.has(pid) && !isLocalRuntimeCommand(readProcessCommand(pid), REPO)) continue;
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && [...candidates].some((pid) => isPidAlive(pid) && startedPids.has(pid))) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  rmSync(tempDir, { recursive: true, force: true });
}

test('help, unknown commands, and pure safety helpers', async () => {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
  const help = await runCli(['--help'], env);
  assert.equal(help.code, 0);
  for (const needle of ['status', 'start', 'stop', 'restart', 'doctor', 'logs', '3985', 'SHALL_DATA_DIR', '--json']) {
    assert.ok(help.stdout.includes(needle), `global help should mention ${needle}`);
  }

  const startHelp = await runCli(['start', '--help'], env);
  assert.equal(startHelp.code, 0);
  assert.match(startHelp.stdout, /detached/i);
  assert.match(startHelp.stdout, /SHALL_COCKPIT_AUTOSTART=0/);
  assert.match(startHelp.stdout, /0600/);

  const unknown = await runCli(['not-a-command'], env);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown command/);

  const badPort = await runCli(['start', '--port', 'not-a-port'], env);
  assert.equal(badPort.code, 2);
  assert.match(badPort.stderr, /Invalid --port/);

  assert.equal(resolvePort(undefined, {}), 3985);
  assert.equal(resolvePort(undefined, { PORT: '4123' }), 4123);
  assert.equal(resolvePort(4555, { PORT: '4123' }), 4555);
  assert.equal(resolvePort('0', {}), 0);
  assert.throws(() => resolvePort('65536', {}), /Invalid port/);
  assert.equal(resolveHost(undefined, {}), '127.0.0.1');
  assert.equal(resolveHost('localhost', {}), 'localhost');
  assert.equal(resolveHost('[::1]', {}), '::1');
  assert.throws(() => resolveHost('0.0.0.0', {}), /loopback/);
  assert.throws(() => resolveHost('example.com', {}), /loopback/);

  assert.equal(isLocalRuntimeCommand(`${process.execPath} ${ENTRY} --port 3985`, REPO), true);
  assert.equal(isLocalRuntimeCommand(`node ${ENTRY}`, REPO), true);
  assert.equal(isLocalRuntimeCommand(`${process.execPath} -e "setInterval(()=>{},1)" ${ENTRY}`, REPO), false);
  assert.equal(isLocalRuntimeCommand(`sleep 30 ${ENTRY}`, REPO), false);
  assert.equal(isLocalRuntimeCommand(`node ${join(REPO, 'another-checkout', 'apps', 'local-runtime', 'src', 'server.js')}`, REPO), false);
  assert.equal(redactSecrets('value=supersecretvalue Bearer abc.def-123', { MY_API_TOKEN: 'supersecretvalue' }),
    'value=[redacted] Bearer [redacted]');
});

test('paths: SHALL_DATA_DIR isolates data, run, and logs; explicit overrides win', () => {
  const isolated = resolvePaths({ SHALL_DATA_DIR: '/tmp/shall-ops-path-test/data' });
  assert.equal(isolated.dataDir, '/tmp/shall-ops-path-test/data');
  assert.equal(isolated.runDir, '/tmp/shall-ops-path-test/data/run');
  assert.equal(isolated.logDir, '/tmp/shall-ops-path-test/data/logs');
  assert.equal(isolated.pidFile, '/tmp/shall-ops-path-test/data/run/local-runtime.json');
  assert.equal(isolated.logFile, '/tmp/shall-ops-path-test/data/logs/local-runtime.log');

  const state = resolvePaths({ SHALL_STATE_DIR: '/tmp/shall-ops-state-test' });
  assert.equal(state.dataDir, '/tmp/shall-ops-state-test/data');
  assert.equal(state.runDir, '/tmp/shall-ops-state-test/run');
  assert.equal(state.logDir, '/tmp/shall-ops-state-test/logs');

  const overridden = resolvePaths({
    SHALL_DATA_DIR: '/tmp/shall-ops-path-test/data',
    SHALL_RUN_DIR: '/tmp/shall-ops-run-test',
    SHALL_LOG_DIR: '/tmp/shall-ops-log-test',
  });
  assert.equal(overridden.dataDir, '/tmp/shall-ops-path-test/data');
  assert.equal(overridden.runDir, '/tmp/shall-ops-run-test');
  assert.equal(overridden.logDir, '/tmp/shall-ops-log-test');
});

test('lifecycle: status/doctor -> start -> health -> duplicate refusal -> restart -> stop -> stopped', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-ops-cli-'));
  const env = testEnv(temp);
  const paths = resolvePaths(env);
  const port = await getFreePort();
  const startedPids = new Set();

  try {
    const statusNone = await runCli(['status', '--json'], env);
    assert.equal(statusNone.code, 1, statusNone.stderr);
    const none = parseJson(statusNone, 'status none');
    assert.equal(none.state, 'not-managed');
    assert.equal(none.running, false);
    assert.equal(none.pid, null);

    const humanNone = await runCli(['status'], env);
    assert.equal(humanNone.code, 1);
    assert.match(humanNone.stdout, /not managed/i);

    const doctorNone = await runCli(['doctor', '--json', '--port', String(port)], env);
    assert.equal(doctorNone.code, 0, `${doctorNone.stdout}\n${doctorNone.stderr}`);
    const doc0 = parseJson(doctorNone, 'doctor none');
    assert.equal(doc0.ok, true);
    assert.equal(doc0.readOnly, true);
    const doctorCheck = (name) => doc0.checks.find((check) => check.name === name);
    assert.equal(doctorCheck('node').status, 'ok');
    assert.equal(doctorCheck('repo-entry').status, 'ok');
    assert.equal(doctorCheck('process-inspection').status, 'ok');
    assert.equal(doctorCheck('data-dir').status, 'ok');
    assert.equal(doctorCheck('run-dir').exists, false);
    assert.equal(doctorCheck('port').status, 'ok');
    assert.equal(doctorCheck('pid-file').status, 'ok');
    assert.ok(doc0.checks.some((check) => check.name.startsWith('optional:provider:')));
    // doctor is read-only: no directory or file is created in this isolated env.
    assert.equal(existsSync(paths.dataDir), false);
    assert.equal(existsSync(paths.runDir), false);
    assert.equal(existsSync(paths.logDir), false);

    const start = await runCli(['start', '--json', '--port', String(port)], env);
    assert.equal(start.code, 0, `${start.stdout}\n${start.stderr}`);
    const started = parseJson(start, 'start');
    assert.equal(started.ok, true);
    assert.equal(started.state, 'running');
    assert.equal(started.host, '127.0.0.1');
    assert.equal(started.cockpitAutostart, false);
    assert.ok(Number.isInteger(started.pid) && started.pid > 1);
    assert.ok(started.port >= port && started.port <= Math.min(65535, port + 19), `bound ${started.port}, requested ${port}`);
    assert.equal(started.url, `http://127.0.0.1:${started.port}/`);
    startedPids.add(started.pid);

    // PID/port metadata is present, complete, and mode 0600.
    const metadataStat = statSync(paths.pidFile);
    assert.equal(metadataStat.mode & 0o777, 0o600);
    const metadata = JSON.parse(readFileSync(paths.pidFile, 'utf8'));
    assert.equal(metadata.pid, started.pid);
    assert.equal(metadata.port, started.port);
    assert.equal(metadata.state, 'running');
    assert.equal(metadata.repoRoot, REPO);
    assert.equal(metadata.entry, ENTRY);
    assert.equal(validateMetadata(metadata), null);

    // Output was redirected to the app-support-style log and the server is live.
    assert.equal(existsSync(paths.logFile), true);
    assert.equal(statSync(paths.logFile).mode & 0o777, 0o600);
    assert.match(readFileSync(paths.logFile, 'utf8'), new RegExp(`:${started.port}/`));
    const health = await fetch(`${started.url}api/v1/health`).then((response) => response.json());
    assert.equal(health.status, 'ok');
    // Dynamic on the runtime brand default so the CLI test covers both the
    // legacy Shall Control Center and canonical Vanthor brand slices.
    assert.equal(health.app, loadBrand(paths.dataDir).appName);

    const statusRunning = await runCli(['status', '--json'], env);
    assert.equal(statusRunning.code, 0, statusRunning.stderr);
    const running = parseJson(statusRunning, 'status running');
    assert.equal(running.state, 'running');
    assert.equal(running.running, true);
    assert.equal(running.pid, started.pid);
    assert.equal(running.port, started.port);
    assert.equal(running.health.ok, true);

    const doctorRunning = await runCli(['doctor', '--json', '--port', String(started.port)], env);
    assert.equal(doctorRunning.code, 0, `${doctorRunning.stdout}\n${doctorRunning.stderr}`);
    const doc1 = parseJson(doctorRunning, 'doctor running');
    assert.match(doc1.checks.find((check) => check.name === 'port').detail, /verified managed runtime/);
    assert.equal(doc1.checks.find((check) => check.name === 'pid-file').status, 'ok');

    // Duplicate start is refused; the original PID, metadata, and health stay intact.
    const duplicate = await runCli(['start', '--json', '--port', String(port)], env);
    assert.equal(duplicate.code, 3);
    const dup = parseJson(duplicate, 'duplicate start');
    assert.equal(dup.alreadyRunning, true);
    assert.equal(dup.pid, started.pid);
    assert.equal(isPidAlive(started.pid), true);
    assert.equal(JSON.parse(readFileSync(paths.pidFile, 'utf8')).pid, started.pid);
    const healthAfterDuplicate = await fetch(`${started.url}api/v1/health`).then((response) => response.json());
    assert.equal(healthAfterDuplicate.status, 'ok');

    const duplicateHuman = await runCli(['start', '--port', String(port)], env);
    assert.equal(duplicateHuman.code, 3);
    assert.match(duplicateHuman.stderr, /already running/i);

    // logs reads the runtime log and redacts values of secret-named env vars.
    appendFileSync(paths.logFile, 'synthetic probe token=test-secret-value-12345\n');
    const logs = await runCli(['logs', '--lines', '20', '--json'], { ...env, MY_API_TOKEN: 'test-secret-value-12345' });
    assert.equal(logs.code, 0, logs.stderr);
    const logJson = parseJson(logs, 'logs');
    assert.equal(logJson.lines.some((line) => line.includes('[redacted]')), true);
    assert.equal(logJson.lines.some((line) => line.includes('test-secret-value-12345')), false);

    // restart stops the verified instance and starts a fresh one under one lock.
    const restart = await runCli(['restart', '--json', '--port', String(port)], env);
    assert.equal(restart.code, 0, `${restart.stdout}\n${restart.stderr}`);
    const restarted = parseJson(restart, 'restart');
    assert.equal(restarted.command, 'restart');
    assert.equal(restarted.restartedFrom, started.pid);
    assert.notEqual(restarted.pid, started.pid);
    assert.equal(restarted.state, 'running');
    startedPids.add(restarted.pid);
    assert.equal(isPidAlive(started.pid), false);
    assert.equal(isPidAlive(restarted.pid), true);
    const statusRestarted = await runCli(['status', '--json'], env);
    assert.equal(statusRestarted.code, 0, statusRestarted.stderr);
    const afterRestart = parseJson(statusRestarted, 'status after restart');
    assert.equal(afterRestart.pid, restarted.pid);
    assert.equal(afterRestart.state, 'running');
    assert.equal(JSON.parse(readFileSync(paths.pidFile, 'utf8')).pid, restarted.pid);

    // stop signals only the verified PID, waits for it, then removes the PID file.
    const stop = await runCli(['stop', '--json'], env);
    assert.equal(stop.code, 0, `${stop.stdout}\n${stop.stderr}`);
    const stopped = parseJson(stop, 'stop');
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.pid, restarted.pid);
    assert.equal(stopped.hardKilled, false);
    assert.equal(stopped.healthVerified, true);
    assert.equal(isPidAlive(restarted.pid), false);
    assert.equal(existsSync(paths.pidFile), false);
    assert.equal(existsSync(paths.lockFile), false);

    const statusStopped = await runCli(['status', '--json'], env);
    assert.equal(statusStopped.code, 1);
    assert.equal(parseJson(statusStopped, 'status stopped').state, 'not-managed');
    const stopAgain = await runCli(['stop', '--json'], env);
    assert.equal(stopAgain.code, 0);
    assert.equal(parseJson(stopAgain, 'stop again').state, 'not-managed');
  } finally {
    await cleanupTestRuntime(temp, paths.pidFile, startedPids);
  }
});

test('port conflict: the server selects the next free port and the CLI records the real port', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-ops-conflict-'));
  const env = testEnv(temp);
  const paths = resolvePaths(env);
  let preferred = await getFreePort();
  while (preferred > 65000) preferred = await getFreePort();
  const startedPids = new Set();
  let blocker = createServer();
  await new Promise((resolvePromise, rejectPromise) => {
    blocker.once('error', rejectPromise);
    blocker.listen(preferred, '127.0.0.1', resolvePromise);
  });

  try {
    let start = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      start = await runCli(['start', '--json', '--port', String(preferred)], env);
      if (start.code === 0) break;
      let reasonCode = null;
      try { reasonCode = JSON.parse(String(start.stdout || '').trim()).reasonCode; } catch {}
      if (attempt === 2 || (reasonCode !== 'exited-during-start' && reasonCode !== 'health-timeout')) break;
      await new Promise((resolvePromise) => blocker.close(() => resolvePromise()));
      preferred = await getFreePort();
      while (preferred > 65000) preferred = await getFreePort();
      blocker = createServer();
      await new Promise((resolvePromise, rejectPromise) => {
        blocker.once('error', rejectPromise);
        blocker.listen(preferred, '127.0.0.1', resolvePromise);
      });
    }
    assert.equal(start.code, 0, `${start.stdout}\n${start.stderr}`);
    const started = parseJson(start, 'conflict start');
    startedPids.add(started.pid);
    assert.equal(started.requestedPort, preferred);
    assert.ok(started.port > preferred && started.port <= Math.min(65535, preferred + 19),
      `expected fallback above ${preferred}, got ${started.port}`);
    assert.equal(started.url, `http://127.0.0.1:${started.port}/`);
    const metadata = JSON.parse(readFileSync(paths.pidFile, 'utf8'));
    assert.equal(metadata.requestedPort, preferred);
    assert.equal(metadata.port, started.port);
    const health = await fetch(`${started.url}api/v1/health`).then((response) => response.json());
    assert.equal(health.status, 'ok');
    const status = await runCli(['status', '--json'], env);
    assert.equal(status.code, 0, status.stderr);
    assert.equal(parseJson(status, 'conflict status').port, started.port);
    const stop = await runCli(['stop', '--json'], env);
    assert.equal(stop.code, 0, stop.stderr);
    assert.equal(parseJson(stop, 'conflict stop').state, 'stopped');
  } finally {
    await new Promise((resolvePromise) => blocker.close(() => resolvePromise()));
    await cleanupTestRuntime(temp, paths.pidFile, startedPids);
  }
});

test('safety: stop and start never signal an unrelated PID referenced by a live PID file', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-ops-unrelated-'));
  const env = testEnv(temp);
  const paths = resolvePaths(env);
  const port = await getFreePort();
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
  await new Promise((resolvePromise, rejectPromise) => {
    unrelated.once('spawn', resolvePromise);
    unrelated.once('error', rejectPromise);
  });

  try {
    mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
    writeMetadataAtomic(paths.pidFile, {
      schema: 1,
      pid: unrelated.pid,
      port,
      requestedPort: port,
      host: '127.0.0.1',
      url: `http://127.0.0.1:${port}/`,
      repoRoot: REPO,
      entry: ENTRY,
      state: 'running',
      startedAt: new Date().toISOString(),
      cockpitAutostart: false,
    });

    const status = await runCli(['status', '--json'], env);
    assert.equal(status.code, 1, status.stderr);
    const statusJson = parseJson(status, 'unrelated status');
    assert.equal(statusJson.state, 'stale');
    assert.equal(statusJson.reasonCode, 'command-mismatch');
    assert.equal(statusJson.running, false);

    const stop = await runCli(['stop', '--json'], env);
    assert.equal(stop.code, 4);
    const stopJson = parseJson(stop, 'unrelated stop');
    assert.equal(stopJson.state, 'refused');
    assert.equal(stopJson.reasonCode, 'command-mismatch');
    assert.equal(isPidAlive(unrelated.pid), true, 'unrelated process must survive stop');
    assert.equal(existsSync(paths.pidFile), true, 'refused stop leaves the PID file in place');

    const start = await runCli(['start', '--json', '--port', String(port)], env);
    assert.equal(start.code, 4);
    const startJson = parseJson(start, 'unrelated start');
    assert.equal(startJson.reasonCode, 'command-mismatch');
    assert.equal(isPidAlive(unrelated.pid), true, 'unrelated process must survive start');
    assert.equal(JSON.parse(readFileSync(paths.pidFile, 'utf8')).pid, unrelated.pid);
  } finally {
    try { unrelated.kill('SIGKILL'); } catch { /* ignore */ }
    await new Promise((resolvePromise) => {
      if (unrelated.exitCode !== null || unrelated.signalCode !== null) resolvePromise();
      else {
        unrelated.once('exit', resolvePromise);
        setTimeout(resolvePromise, 1000).unref();
      }
    });
    await cleanupTestRuntime(temp, paths.pidFile, new Set());
  }
});

test('stale dead-PID metadata is reported honestly and cleaned by stop without signalling anyone', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-ops-stale-'));
  const env = testEnv(temp);
  const paths = resolvePaths(env);
  const completed = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  const deadPid = completed.pid;
  const port = await getFreePort();
  assert.equal(isPidAlive(deadPid), false);

  try {
    mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
    writeMetadataAtomic(paths.pidFile, {
      schema: 1,
      pid: deadPid,
      port,
      requestedPort: port,
      host: '127.0.0.1',
      url: `http://127.0.0.1:${port}/`,
      repoRoot: REPO,
      entry: ENTRY,
      state: 'running',
      startedAt: new Date().toISOString(),
      cockpitAutostart: false,
    });

    const status = await runCli(['status', '--json'], env);
    assert.equal(status.code, 1, status.stderr);
    const statusJson = parseJson(status, 'stale status');
    assert.equal(statusJson.state, 'stale');
    assert.equal(statusJson.reasonCode, 'not-running');
    assert.equal(existsSync(paths.pidFile), true, 'status is read-only and leaves the stale file');

    const stop = await runCli(['stop', '--json'], env);
    assert.equal(stop.code, 0, `${stop.stdout}\n${stop.stderr}`);
    const stopJson = parseJson(stop, 'stale stop');
    assert.equal(stopJson.state, 'stale-removed');
    assert.equal(stopJson.removedStale, true);
    assert.equal(existsSync(paths.pidFile), false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
