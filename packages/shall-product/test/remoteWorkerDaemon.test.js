// P0 PERSISTENT-REMOTE-WORKER — daemon loop, service manager and rotating log
// tests. Everything here is local: fake `ssh` executable in a temp PATH, a
// loopback HTTP stub, temp state dirs. No real device, no real launchctl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyProbeResult,
  beginConnectionRetryWindow,
  createRemoteWorkerState,
  isConnectionExhausted,
  isOnline,
  queueJob,
  validateRemoteWorkerState,
} from '../src/remoteWorkerState.js';
import { RemoteWorkerStore } from '../../../scripts/local/vanthor-remote-worker-store.mjs';
import {
  DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS,
  computeDaemonErrorBackoffMs,
  computeDaemonTickDelay,
  isOperatorBlocked,
  clearDaemonHalt,
  readDaemonHalt,
  shouldOpenConnectionRetryWindow,
  writeDaemonHalt,
  daemonHaltPath,
} from '../../../scripts/local/vanthor-remote-worker-daemon.mjs';
import { createRotatingLogger, rotateLogIfNeeded } from '../../../scripts/local/vanthor-remote-worker-log.mjs';
import {
  SERVICE_LABEL,
  SERVICE_SCHEMA,
  buildLaunchAgentPlist,
  buildServiceConfig,
  escapeXmlText,
  installService,
  parsePlistXml,
  parseLaunchctlPrint,
  programArguments,
  resumeService,
  serviceStatus,
  uninstallService,
  validateLaunchAgentPlistXml,
} from '../../../scripts/local/vanthor-remote-worker-service.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const WORKER = path.join(ROOT, 'scripts/local/vanthor-remote-worker.mjs');
// plutil is macOS-only (macOS ships it at /usr/bin/plutil; the Linux L4
// container does not). Pure XML assertions below always run; only the real
// plutil integration test is gated on this path existing.
const HAS_USR_BIN_PLUTIL = fs.existsSync('/usr/bin/plutil');
const PLUTIL_SKIP = HAS_USR_BIN_PLUTIL ? false : 'macOS-only /usr/bin/plutil is not available on this platform (Linux/L4 container)';
function plutilOnPath() {
  return (process.env.PATH ?? '').split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, 'plutil')));
}
const NODE_ID = 'cn_3bda8b13-1cc';
const COMMIT = 'a26c2ad258c0018c6a1c99fca828ade510cfb399';
const T0 = '2026-12-25T10:00:00.000Z';
const TOKEN = `wt_${'ab'.repeat(24)}`;
const DEVICE = { hostname: 'fixture-intel', arch: 'x64', platform: 'darwin', osVersion: '26.5.2', nodeVersion: 'v24.15.0', home: '/Users/fixture' };
const WORKLOAD = { kind: 'node-test-files', files: ['packages/shall-product/test/computeNetwork.test.js'], timeoutMs: 60000 };

function tempDir(t, prefix = 'vanthor-rw-daemon-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function freshState(overrides = {}) {
  return createRemoteWorkerState({
    nodeId: NODE_ID, nodeName: 'fixture-node', sshHost: 'vanthor-intel-worker',
    expectedDevice: { hostname: 'fixture-intel', arch: 'x64', osVersion: '26.5.2', nodeVersion: 'v24.15.0' },
    now: T0, heartbeatTtlMs: 60000, heartbeatIntervalMs: 1000,
    maxConnectionAttempts: 2,
    retryPolicy: { baseMs: 100, maxMs: 400, factor: 2, jitterRatio: 0 },
    ...overrides,
  });
}

function seededStore(t, overrides = {}) {
  const dir = tempDir(t);
  const stateDir = path.join(dir, 'state');
  const store = new RemoteWorkerStore({ dir: stateDir });
  store.init(freshState(overrides));
  const tokenPath = path.join(dir, 'node.token');
  fs.writeFileSync(tokenPath, `${TOKEN}\n`, { mode: 0o600 });
  return { dir, stateDir, store, tokenPath };
}

/** Fake `ssh` on PATH: prints the probe JSON or a classified failure. */
function installFakeSsh(t, dir) {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const modeFile = path.join(dir, 'ssh-mode.txt');
  const logFile = path.join(dir, 'ssh-calls.ndjson');
  fs.writeFileSync(modeFile, 'online');
  const script = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    'try { fs.appendFileSync(process.env.FAKE_RW_SSH_LOG, JSON.stringify({ at: Date.now(), argc: args.length, command: String(args[args.length - 1]).slice(0, 120) }) + "\\n"); } catch {}',
    'let mode = "online";',
    'try { mode = fs.readFileSync(process.env.FAKE_RW_SSH_MODE, "utf8").trim(); } catch {}',
    'let input = "";',
    'process.stdin.on("data", (chunk) => { input += chunk; });',
    'process.stdin.on("end", () => {',
    '  if (mode === "offline") { process.stderr.write("ssh: connect to host vanthor-intel-worker port 22: Connection timed out\\n"); process.exit(255); }',
    '  if (mode === "auth-failed") { process.stderr.write("Permission denied (publickey).\\n"); process.exit(255); }',
    '  if (mode === "host-key-failed") { process.stderr.write("Host key verification failed.\\n"); process.exit(255); }',
    '  const probe = { schema: "shall.remote-worker.probe.v1", hostname: "fixture-intel", arch: "x64", platform: "darwin", osVersion: "26.5.2", nodeVersion: "v24.15.0", home: "/Users/fixture" };',
    '  if (mode === "identity-mismatch") probe.hostname = "fixture-intel.local";',
    '  process.stdout.write(JSON.stringify(probe) + "\\n");',
    '  process.exit(0);',
    '});',
    '',
  ].join('\n');
  const sshPath = path.join(binDir, 'ssh');
  fs.writeFileSync(sshPath, script, { mode: 0o755 });
  fs.chmodSync(sshPath, 0o755);
  const readCalls = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  return {
    binDir, modeFile, logFile, readCalls,
    setMode: (mode) => fs.writeFileSync(modeFile, mode),
    env: (extra = {}) => ({
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      FAKE_RW_SSH_LOG: logFile,
      FAKE_RW_SSH_MODE: modeFile,
      ...extra,
    }),
  };
}

/** Loopback Dev-API stub: POST heartbeat advances lastHeartbeatAt; GET node returns it. */
async function startFakeApi(t, { initialLastHeartbeatAt = '2026-12-25T18:39:26.008Z' } = {}) {
  let lastHeartbeatAt = initialLastHeartbeatAt;
  let mode = 'ok';
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = body ? JSON.parse(body) : null; } catch { parsed = null; }
      requests.push({
        at: Date.now(), method: req.method, url: req.url,
        hasTokenHeader: Boolean(req.headers['x-compute-worker-token']),
        tokenMatches: req.headers['x-compute-worker-token'] === TOKEN,
        body: parsed,
      });
      if (mode !== 'ok') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'stub unavailable' }));
        return;
      }
      if (req.method === 'POST' && req.url === `/api/v1/compute/nodes/${NODE_ID}/heartbeat`) {
        // The POST heartbeat is token-authenticated; the node read below is the
        // worker's existing unauthenticated verification GET.
        if (req.headers['x-compute-worker-token'] !== TOKEN) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        if (parsed?.networkHealth === 'online') {
          lastHeartbeatAt = new Date(Math.max(Date.now(), Date.parse(lastHeartbeatAt) + 1)).toISOString();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET' && req.url === `/api/v1/compute/nodes/${NODE_ID}`) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: NODE_ID, name: 'fixture-node', status: 'enrolled', networkHealth: 'online',
          os: 'darwin', arch: 'x64', workerAuthConfigured: true, lastHeartbeatAt,
        }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    lastHeartbeatAt: () => lastHeartbeatAt,
    setMode: (next) => { mode = next; },
  };
}

function spawnWorker(args, env, { collect = true } = {}) {
  const child = spawn(process.execPath, [WORKER, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { child, stdout: '', stderr: '', code: null, signal: null };
  child.stdout.on('data', (chunk) => { out.stdout += chunk; });
  child.stderr.on('data', (chunk) => { out.stderr += chunk; });
  out.closed = new Promise((resolve) => {
    child.on('close', (code, signal) => { out.code = code; out.signal = signal; resolve(out); });
  });
  return out;
}

async function runWorker(args, env, { timeoutMs = 30000 } = {}) {
  const run = spawnWorker(args, env);
  const timer = setTimeout(() => { try { run.child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
  await run.closed;
  clearTimeout(timer);
  return run;
}

async function waitFor(predicate, { timeoutMs = 15000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function readState(store) { return store.load(); }

function snapshotBytes(store) {
  return {
    state: fs.readFileSync(store.statePath, 'utf8'),
    journal: fs.existsSync(store.journalPath) ? fs.readFileSync(store.journalPath, 'utf8') : '',
  };
}

// ============================================================================
// Pure daemon policy
// ============================================================================

test('exhausted connection retry window can be reopened only via beginConnectionRetryWindow', () => {
  let state = freshState({ maxConnectionAttempts: 2 });
  const rng = () => 0.5;
  state = applyProbeResult(state, { at: '2026-12-25T10:00:01.000Z', ok: false, failure: { kind: 'network', retryable: true, detail: 'Connection timed out' }, rng });
  assert.equal(state.connection.consecutiveFailures, 1);
  assert.equal(isConnectionExhausted(state), false, 'a scheduled retry is not exhaustion');
  assert.ok(Date.parse(state.connection.nextAttemptAt) > Date.parse('2026-12-25T10:00:01.000Z'));

  state = applyProbeResult(state, { at: '2026-12-25T10:00:03.000Z', ok: false, failure: { kind: 'network', retryable: true, detail: 'Connection timed out' }, rng });
  assert.equal(state.connection.consecutiveFailures, 2);
  assert.equal(state.connection.nextAttemptAt, null);
  assert.equal(isConnectionExhausted(state), true);

  assert.throws(() => beginConnectionRetryWindow(freshState(), { at: '2026-12-25T10:00:05.000Z' }), (error) => error.code === 'invalid-transition');
  const reopened = beginConnectionRetryWindow(state, { at: '2026-12-25T10:00:09.000Z' });
  assert.equal(reopened.connection.consecutiveFailures, 0);
  assert.equal(reopened.connection.nextAttemptAt, null);
  assert.equal(reopened.connection.state, 'offline');
  assert.equal(reopened.connection.lastFailure.kind, 'network', 'last failure is kept for audit');
  assert.equal(reopened.connection.lastProbeAt, state.connection.lastProbeAt);
  assert.equal(reopened.updatedAt, '2026-12-25T10:00:09.000Z');
  validateRemoteWorkerState(reopened);
  assert.throws(() => beginConnectionRetryWindow(reopened, { at: '2026-12-25T10:00:10.000Z' }), (error) => error.code === 'invalid-transition');
});

test('computeDaemonTickDelay: interval, retry-at, cooldown and bounded error backoff (no tight loop)', () => {
  let online = applyProbeResult(freshState(), { at: new Date().toISOString(), ok: true, device: DEVICE });
  assert.equal(computeDaemonTickDelay({ state: online, exitCode: 0, intervalMs: 30000 }).delayMs, 30000);

  // offline with a scheduled retry: sleep exactly until nextAttemptAt
  let offline = applyProbeResult(freshState(), { at: '2026-12-25T10:00:01.000Z', ok: false, failure: { kind: 'network', retryable: true, detail: 'reset' }, rng: () => 0.5 });
  let d = computeDaemonTickDelay({ state: offline, exitCode: 3, nowMs: Date.parse('2026-12-25T10:00:01.050Z'), intervalMs: 30000 });
  assert.equal(d.reason, 'connection-retry-at');
  assert.ok(d.delayMs > 0);
  assert.equal(d.delayMs, Date.parse(offline.connection.nextAttemptAt) - Date.parse('2026-12-25T10:00:01.050Z'));

  // repeated failures reach exhaustion -> cooldown, never 0 before it elapses
  offline = applyProbeResult(offline, { at: '2026-12-25T10:00:02.500Z', ok: false, failure: { kind: 'network', retryable: true, detail: 'reset' }, rng: () => 0.5 });
  assert.equal(isConnectionExhausted(offline), true);
  const lastProbe = Date.parse(offline.connection.lastProbeAt);
  d = computeDaemonTickDelay({ state: offline, exitCode: 3, nowMs: lastProbe + 1000, intervalMs: 30000, cooldownMs: 60000 });
  assert.equal(d.reason, 'connection-exhausted-cooldown');
  assert.equal(d.delayMs, 59000);
  assert.equal(shouldOpenConnectionRetryWindow(offline, lastProbe + 59000, 60000), false);
  assert.equal(shouldOpenConnectionRetryWindow(offline, lastProbe + 60000, 60000), true);
  assert.equal(computeDaemonTickDelay({ state: offline, exitCode: 3, nowMs: lastProbe + 60000, intervalMs: 30000, cooldownMs: 60000 }).delayMs, 0);

  // heartbeat/API failure while not offline: exponential error backoff from the interval up to the cap
  const stale = JSON.parse(JSON.stringify(online));
  stale.heartbeat.state = 'stale';
  const backoff = [1, 2, 3, 4, 5, 6, 7, 8].map((streak) => computeDaemonTickDelay({
    state: stale, exitCode: 3, intervalMs: 30000, errorStreak: streak, maxErrorBackoffMs: 300000,
    retryPolicy: { factor: 2, jitterRatio: 0 }, rng: () => 0.5,
  }));
  assert.ok(backoff.every((entry) => entry.reason === 'error-backoff'));
  assert.deepEqual(backoff.map((entry) => entry.delayMs), [30000, 60000, 120000, 240000, 300000, 300000, 300000, 300000]);
  // jitter never collapses the delay to zero
  const minJitter = computeDaemonErrorBackoffMs(1, { intervalMs: 30000, maxErrorBackoffMs: 300000, retryPolicy: { factor: 2, jitterRatio: 0.25 }, rng: () => 0 });
  assert.equal(minJitter, 22500);
  assert.ok(computeDaemonErrorBackoffMs(50, { intervalMs: 30000, maxErrorBackoffMs: DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS, retryPolicy: { factor: 2, jitterRatio: 0.25 }, rng: () => 0.999 }) <= DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS);
  assert.throws(() => computeDaemonErrorBackoffMs(0, { intervalMs: 30000, maxErrorBackoffMs: 300000 }), (error) => error.code === 'invalid-input');
});

test('isOperatorBlocked flags auth/host-key/identity states for a throttled stop', () => {
  const base = freshState();
  for (const kind of ['auth', 'host-key', 'identity-mismatch']) {
    const failure = kind === 'identity-mismatch'
      ? { kind, retryable: false, requiresOperator: true, detail: 'host mismatch' }
      : { kind, retryable: false, requiresOperator: true, detail: 'blocked' };
    const state = applyProbeResult(base, { at: '2026-12-25T10:00:01.000Z', ok: false, failure, rng: () => 0.5 });
    assert.equal(isOperatorBlocked(state), true, kind);
    assert.equal(isConnectionExhausted(state), false, kind);
  }
  assert.equal(isOperatorBlocked(base), false);
  const offline = applyProbeResult(base, { at: '2026-12-25T10:00:01.000Z', ok: false, failure: { kind: 'network', retryable: true, detail: 'reset' }, rng: () => 0.5 });
  assert.equal(isOperatorBlocked(offline), false);
});

// ============================================================================
// Rotating logger + halt sentinel
// ============================================================================

test('rotating logger rotates by size, keeps N files and redacts token material', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'logs', 'worker.log');
  const logger = createRotatingLogger({ filePath: file, maxBytes: 240, keep: 2 });
  const line = 'x'.repeat(80);
  for (let i = 0; i < 10; i += 1) logger.write(`${line}-${i}`);
  const files = fs.readdirSync(path.dirname(file)).sort();
  assert.deepEqual(files, ['worker.log', 'worker.log.1', 'worker.log.2']);
  for (const name of files) assert.ok(fs.statSync(path.join(dir, 'logs', name)).size <= 240 + 100);
  assert.match(fs.readFileSync(file, 'utf8'), /-9\n$/u);
  assert.match(fs.readFileSync(`${file}.1`, 'utf8'), /-8\n$/u);

  // a token-shaped line is redacted before it reaches the file
  logger.write(`Authorization: Bearer ${TOKEN} x-compute-worker-token: ${TOKEN} wt_${'cd'.repeat(20)}`);
  logger.write('plain heartbeat verified line');
  const all = files.concat(fs.readdirSync(path.dirname(file))).map((name) => fs.readFileSync(path.join(dir, 'logs', name), 'utf8')).join('\n');
  assert.ok(!all.includes(TOKEN), 'raw token must never be written to a log');
  assert.ok(!/wt_[0-9a-f]{16,}/iu.test(all), 'no token-shaped material in logs');
  assert.match(all, /\[REDACTED\]/u);
  assert.match(fs.readFileSync(file, 'utf8'), /plain heartbeat verified line/u);

  const rotated = rotateLogIfNeeded(file, { maxBytes: 1, keep: 0 });
  assert.equal(rotated, true);
  assert.equal(fs.existsSync(file), false);
});

test('daemon halt sentinel helpers are bounded, sanitised and reversible', (t) => {
  const dir = tempDir(t);
  assert.equal(readDaemonHalt(dir), null);
  assert.throws(() => writeDaemonHalt(dir, { reason: 'made-up' }), (error) => error.code === 'invalid-input');
  const doc = writeDaemonHalt(dir, { reason: 'corrupt-state', message: `bad state ${TOKEN}`, at: T0, pid: 12345 });
  assert.equal(doc.schema, 'shall.remote-worker.daemon-halt.v1');
  assert.equal(doc.reason, 'corrupt-state');
  assert.equal(fs.statSync(daemonHaltPath(dir)).mode & 0o777, 0o600);
  const raw = fs.readFileSync(daemonHaltPath(dir), 'utf8');
  assert.ok(!raw.includes(TOKEN));
  assert.match(raw, /\[REDACTED\]/u);
  assert.deepEqual(readDaemonHalt(dir), doc);
  assert.equal(clearDaemonHalt(dir), true);
  assert.equal(clearDaemonHalt(dir), false);
  fs.writeFileSync(daemonHaltPath(dir), 'not json', { mode: 0o600 });
  assert.equal(readDaemonHalt(dir).reason, 'unreadable-halt-marker');
});

// ============================================================================
// Service config / plist / install-uninstall (temp dirs, stubbed launchctl)
// ============================================================================

function tempServiceConfig(t, overrides = {}) {
  const base = tempDir(t, 'vanthor-rw-service-');
  const stateDir = path.join(base, 'state');
  const store = new RemoteWorkerStore({ dir: stateDir });
  store.init(freshState());
  const config = buildServiceConfig({
    plistDir: path.join(base, 'LaunchAgents'),
    logsDir: path.join(base, 'logs'),
    stateDir,
    workingDir: ROOT,
    ...overrides,
  });
  return { base, stateDir, store, config };
}

function fakeLaunchctl() {
  const state = { loaded: false };
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    if (args[0] === 'bootout') { state.loaded = false; return { status: state.loaded ? 0 : 0, stdout: '', stderr: '' }; }
    if (args[0] === 'bootstrap') { state.loaded = true; return { status: 0, stdout: '', stderr: '' }; }
    if (args[0] === 'print') {
      return state.loaded
        ? { status: 0, stdout: 'gui/501/com.vanthor.remote-worker = {\n\tstate = running\n\tpid = 4242\n\tlast exit code = 0\n\truns = 1\n}\n', stderr: '' }
        : { status: 113, stdout: '', stderr: 'Could not find service' };
    }
    if (args[0] === 'kickstart') return { status: 0, stdout: '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { fn, state, calls };
}

test('service config requires absolute paths and a safe label; ProgramArguments are absolute', () => {
  assert.throws(() => buildServiceConfig({ label: '../evil' }), /label/u);
  assert.throws(() => buildServiceConfig({ label: 'bad label' }), /label/u);
  assert.throws(() => buildServiceConfig({ plistDir: 'relative/dir' }), (error) => error.code === 'service-error');
  assert.throws(() => buildServiceConfig({ intervalMs: 10 }), /intervalMs/u);
  assert.throws(() => buildServiceConfig({ apiUrl: 'http://user:pass@127.0.0.1:3996' }), /credentials/u);
  assert.throws(() => buildServiceConfig({ domain: 'system' }), /domain/u);

  const config = buildServiceConfig({});
  assert.equal(config.label, SERVICE_LABEL);
  assert.equal(path.isAbsolute(config.plistPath), true);
  assert.equal(config.plistPath.endsWith(`${SERVICE_LABEL}.plist`), true);
  assert.equal(config.heartbeatOnly, true);
  const args = programArguments(config);
  assert.ok(path.isAbsolute(args[0]));
  assert.ok(path.isAbsolute(args[1]));
  assert.equal(args[1], path.join(ROOT, 'scripts/local/vanthor-remote-worker.mjs'));
  assert.ok(args.includes('--heartbeat-only'));
  assert.ok(args.includes('--log-file'));
  const drive = buildServiceConfig({ driveJobs: true });
  assert.equal(drive.heartbeatOnly, false);
  assert.equal(programArguments(drive).includes('--heartbeat-only'), false);
});

test('LaunchAgent plist: RunAtLoad, KeepAlive(SuccessfulExit=false), throttle, absolute args, no token', (t) => {
  const dir = tempDir(t);
  const config = buildServiceConfig({
    plistDir: path.join(dir, 'LaunchAgents'),
    logsDir: path.join(dir, 'logs'), stateDir: path.join(dir, 'state'),
    tokenFile: path.join(dir, 'node.token'),
  });
  const plist = buildLaunchAgentPlist(config);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/u);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/u);
  assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>60<\/integer>/u);
  assert.match(plist, /<key>WorkingDirectory<\/key>/u);
  assert.match(plist, /<key>StandardOutPath<\/key>/u);
  assert.ok(plist.includes('launchd.out.log'));
  assert.ok(!plist.includes(TOKEN));
  assert.ok(!/wt_[0-9a-f]{20,}/iu.test(plist));
  assert.ok(!/<key>(?:Worker)?Token<\/key>/iu.test(plist));

  // Portable structure assertions: the dependency-free XML reader in the
  // service manager (no plutil), so these run on Linux and macOS alike.
  const parsed = validateLaunchAgentPlistXml(plist, config);
  assert.equal(parsed.Label, SERVICE_LABEL);
  assert.deepEqual(parsed.KeepAlive, { SuccessfulExit: false });
  assert.equal(parsed.RunAtLoad, true);
  assert.equal(parsed.ThrottleInterval, 60);
  assert.equal(parsed.ProgramArguments[0], process.execPath);
  assert.ok(path.isAbsolute(parsed.ProgramArguments[1]));
  assert.equal(parsed.ProgramArguments[2], 'daemon');
  assert.ok(parsed.ProgramArguments.includes('--heartbeat-only'));
  assert.equal(parsed.ProgramArguments[parsed.ProgramArguments.indexOf('--state-dir') + 1], config.stateDir);
  assert.equal(parsed.ProgramArguments[parsed.ProgramArguments.indexOf('--log-file') + 1], path.join(config.logsDir, 'worker.log'));
  assert.equal(parsed.StandardOutPath, path.join(config.logsDir, 'launchd.out.log'));
  assert.equal(parsed.StandardErrorPath, path.join(config.logsDir, 'launchd.err.log'));
  assert.equal(parsed.EnvironmentVariables.HOME, os.homedir());
  assert.ok(!JSON.stringify(parsed).includes(TOKEN));
});

test('plist XML escaping round-trips paths containing & < > quotes and spaces', (t) => {
  const dir = tempDir(t);
  const odd = path.join(dir, 'odd & <dir> "q" \'s\' with space');
  const config = buildServiceConfig({
    plistDir: path.join(odd, 'Launch & Agents'),
    logsDir: path.join(odd, 'logs <x>'),
    stateDir: path.join(odd, 'state & "data"'),
    workingDir: odd,
  });
  const plist = buildLaunchAgentPlist(config);
  assert.ok(plist.includes('&amp;'));
  assert.ok(plist.includes('&lt;'));
  assert.ok(plist.includes('&gt;'));
  assert.ok(plist.includes('&quot;'));
  assert.ok(plist.includes('&apos;'));
  assert.ok(!/<string>[^<]*&(?!amp;|lt;|gt;|quot;|apos;)/u.test(plist));
  // Portable round-trip (no plutil): every special character must come back
  // byte-for-byte in the parsed values.
  const parsed = validateLaunchAgentPlistXml(plist, config);
  assert.equal(parsed.WorkingDirectory, odd);
  assert.equal(parsed.StandardOutPath, path.join(odd, 'logs <x>', 'launchd.out.log'));
  assert.equal(parsed.ProgramArguments[parsed.ProgramArguments.indexOf('--state-dir') + 1], path.join(odd, 'state & "data"'));
  assert.equal(parsed.ProgramArguments[parsed.ProgramArguments.indexOf('--log-file') + 1], path.join(odd, 'logs <x>', 'worker.log'));
});

test('plutil -lint and -convert json agree with the portable plist parser when /usr/bin/plutil exists', { skip: PLUTIL_SKIP }, (t) => {
  const dir = tempDir(t);
  const odd = path.join(dir, 'odd & <dir> "q" \'s\' with space');
  const configs = [
    buildServiceConfig({
      plistDir: path.join(dir, 'LaunchAgents'),
      logsDir: path.join(dir, 'logs'),
      stateDir: path.join(dir, 'state'),
      tokenFile: path.join(dir, 'node.token'),
    }),
    buildServiceConfig({
      plistDir: path.join(odd, 'Launch & Agents'),
      logsDir: path.join(odd, 'logs <x>'),
      stateDir: path.join(odd, 'state & "data"'),
      workingDir: odd,
    }),
  ];
  for (const [index, config] of configs.entries()) {
    const plist = buildLaunchAgentPlist(config);
    const file = path.join(dir, `launchagent-${index}.plist`);
    fs.writeFileSync(file, plist);
    const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' });
    assert.equal(lint.status, 0, lint.stderr || lint.stdout);
    const json = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
    assert.equal(json.status, 0, json.stderr || json.error?.message);
    assert.deepEqual(JSON.parse(json.stdout), parsePlistXml(plist), `plutil and the portable parser disagree for config ${index}`);
    assert.deepEqual(validateLaunchAgentPlistXml(plist, config), parsePlistXml(plist));
  }
});

test('portable plist validation rejects malformed XML and weakened LaunchAgent structure', (t) => {
  const { config } = tempServiceConfig(t);
  const plist = buildLaunchAgentPlist(config);
  assert.equal(validateLaunchAgentPlistXml(plist, config).Label, SERVICE_LABEL);
  const rejects = (mutated, reasonPattern, message) => assert.throws(
    () => validateLaunchAgentPlistXml(mutated, config),
    (error) => error.code === 'invalid-plist' && (!reasonPattern || reasonPattern.test(error.message)),
    message,
  );
  const labelEntry = `\t<key>Label</key>\n\t<string>${SERVICE_LABEL}</string>`;
  assert.ok(plist.includes(labelEntry), 'fixture must contain the exact Label entry');

  // --- malformed XML negative controls ------------------------------------
  rejects(plist.replace('</array>', ''), /mismatched closing tag|unterminated element/u, 'missing close tag');
  rejects(plist.replace(labelEntry, `\t<key>Label</key>\n\t<string>bad & label</string>`), /entity reference/u, 'bare ampersand');
  rejects(plist.slice(0, plist.indexOf('</plist>')), /unterminated element/u, 'truncated document');
  rejects(plist.replace('<dict>', '<dict><key>Label</key><string>duplicate</string>'), /duplicate dictionary key/u, 'duplicate dict key');
  rejects(`${plist}<plist version="1.0"><dict/></plist>`, /unexpected content after the root element/u, 'trailing content');
  rejects(plist.replace('<integer>60</integer>', '<integer>sixty</integer>'), /invalid <integer>/u, 'non-numeric integer');

  // --- structural / security negative controls ---------------------------
  rejects(
    plist.replace(labelEntry, `\t<key>Label</key>\n\t<string>com.example.other-worker</string>`),
    /Label does not match/u,
    'renamed label',
  );
  const scriptArg = `\t\t<string>${escapeXmlText(config.scriptPath)}</string>`;
  const nodeArg = `\t\t<string>${escapeXmlText(config.nodePath)}</string>`;
  assert.ok(plist.includes(scriptArg) && plist.includes(nodeArg), 'fixture must contain the absolute ProgramArguments');
  rejects(plist.replace(scriptArg, '\t\t<string>scripts/local/vanthor-remote-worker.mjs</string>'), /ProgramArguments/u, 'relative script argument');
  rejects(plist.replace(nodeArg, '\t\t<string>node</string>'), /ProgramArguments/u, 'relative node argument');
  rejects(
    plist.replace('\t<key>RunAtLoad</key>\n\t<true/>', '\t<key>RunAtLoad</key>\n\t<false/>'),
    /RunAtLoad/u,
    'RunAtLoad disabled',
  );
  rejects(
    plist.replace('\t\t<key>SuccessfulExit</key>\n\t\t<false/>', '\t\t<key>SuccessfulExit</key>\n\t\t<true/>'),
    /KeepAlive/u,
    'KeepAlive weakened to SuccessfulExit=true',
  );
  rejects(
    plist.replace('\t<key>EnvironmentVariables</key>', '\t<key>WorkerToken</key>\n\t<string>opaque-value</string>\n\t<key>EnvironmentVariables</key>'),
    /unexpected top-level keys/u,
    'extra WorkerToken dictionary key',
  );
  rejects(
    plist.replace(`\t\t<string>${escapeXmlText(config.envPath)}</string>`, `\t\t<string>${TOKEN}</string>`),
    /token-shaped/u,
    'token-shaped value in the plist',
  );
  rejects(plist.replace('<plist version="1.0">', '<plist version="2.0">'), /version|DOCTYPE/u, 'wrong plist version');
});

test('install/uninstall in temp dirs with a stubbed launchctl; status reflects loaded pid', (t) => {
  const { base, stateDir, store, config } = tempServiceConfig(t);
  const launcher = fakeLaunchctl();

  const installed = installService(config, { launchctl: launcher.fn });
  assert.equal(installed.ok, true);
  assert.equal(installed.loaded, true);
  assert.equal(installed.bootstrapped, true);
  assert.equal(installed.plistLint, 'ok');
  assert.equal(installed.plutilLint, plutilOnPath() ? 'ok' : 'unavailable');
  assert.equal(fs.existsSync(config.plistPath), true);
  assert.equal(fs.statSync(config.plistPath).mode & 0o777, 0o644);
  assert.equal(fs.existsSync(config.logsDir), true);
  const onDisk = validateLaunchAgentPlistXml(fs.readFileSync(config.plistPath, 'utf8'), config);
  assert.equal(onDisk.Label, SERVICE_LABEL);
  assert.deepEqual(onDisk.KeepAlive, { SuccessfulExit: false });
  assert.ok(path.isAbsolute(onDisk.ProgramArguments[0]) && path.isAbsolute(onDisk.ProgramArguments[1]));
  assert.ok(!fs.readFileSync(config.plistPath, 'utf8').includes(TOKEN));
  assert.ok(launcher.calls.some((call) => call[0] === 'bootstrap' && call[1] === `gui/${process.getuid()}` && call[2] === config.plistPath));
  assert.ok(launcher.calls.some((call) => call[0] === 'bootout'));

  const status = serviceStatus(config, { launchctl: launcher.fn });
  assert.equal(status.loaded, true);
  assert.equal(status.launchctl.pid, 4242);
  assert.equal(status.launchctl.state, 'running');
  assert.equal(status.worker.valid, true);
  assert.equal(status.worker.heartbeat.state, 'unknown');
  assert.equal(status.halted, false);
  assert.equal(status.plistExists, true);
  // JSON view of status can never carry the token
  assert.ok(!JSON.stringify(status).includes(TOKEN));
  assert.ok(launcher.calls.every((call) => call[0] === 'bootout' || call[0] === 'bootstrap' || call[0] === 'print'), 'install/status use only the stubbed launchctl');

  const removed = uninstallService(config, { launchctl: launcher.fn });
  assert.equal(removed.ok, true);
  assert.equal(removed.removedPlist, true);
  assert.equal(removed.unloaded, true);
  assert.equal(fs.existsSync(config.plistPath), false);
  assert.equal(serviceStatus(config, { launchctl: launcher.fn }).loaded, false);
  assert.equal(fs.existsSync(store.statePath), true, 'state is kept on uninstall');

  // staging-only mode: files written/removed without any launchctl call
  const staged = installService(config, { skipLaunchctl: true });
  assert.equal(staged.launchctlUsed, false);
  assert.equal(fs.existsSync(config.plistPath), true);
  assert.equal(staged.loaded, false);
  const unstaged = uninstallService(config, { skipLaunchctl: true });
  assert.equal(unstaged.removedPlist, true);
  assert.equal(fs.existsSync(config.plistPath), false);
  assert.equal(fs.existsSync(base), true);
});

test('install uses portable XML validation when plutil is not on PATH (Linux L4 shape)', (t) => {
  const { stateDir, config } = tempServiceConfig(t);
  const emptyBin = path.join(tempDir(t), 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });
  const savedPath = process.env.PATH;
  process.env.PATH = emptyBin;
  t.after(() => { process.env.PATH = savedPath; });

  const installed = installService(config, { skipLaunchctl: true });
  assert.equal(installed.ok, true);
  assert.equal(installed.launchctlUsed, false);
  assert.equal(installed.plistLint, 'ok');
  assert.equal(installed.plutilLint, 'unavailable');
  assert.equal(fs.existsSync(config.plistPath), true);
  const parsed = validateLaunchAgentPlistXml(fs.readFileSync(config.plistPath, 'utf8'), config);
  assert.equal(parsed.Label, SERVICE_LABEL);
  assert.equal(parsed.RunAtLoad, true);
  assert.deepEqual(parsed.KeepAlive, { SuccessfulExit: false });
  assert.equal(parsed.ThrottleInterval, 60);
  assert.ok(path.isAbsolute(parsed.ProgramArguments[0]));
  assert.ok(path.isAbsolute(parsed.ProgramArguments[1]));
  assert.equal(parsed.ProgramArguments[2], 'daemon');
  assert.ok(parsed.ProgramArguments.includes('--heartbeat-only'));
  assert.ok(!JSON.stringify(parsed).includes(TOKEN));

  const removed = uninstallService(config, { skipLaunchctl: true });
  assert.equal(removed.removedPlist, true);
  assert.equal(fs.existsSync(config.plistPath), false);
  assert.equal(fs.existsSync(stateDir), true);
});

test('a plutil on PATH that rejects the plist still fails install (no silent fallback)', (t) => {
  const { config } = tempServiceConfig(t);
  const bin = path.join(tempDir(t), 'fake-plutil-bin');
  fs.mkdirSync(bin, { recursive: true });
  const fake = path.join(bin, 'plutil');
  fs.writeFileSync(fake, '#!/bin/sh\necho "fake plutil rejected this plist" >&2\nexit 1\n', { mode: 0o755 });
  fs.chmodSync(fake, 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });

  assert.throws(
    () => installService(config, { skipLaunchctl: true }),
    (error) => error.code === 'service-error' && /plutil -lint rejected/u.test(error.message),
    'an available plutil that exits non-zero must fail the install',
  );
});

test('install refuses corrupt state (exit-5 class, no plist, bytes untouched) and clears a stale halt on valid state', (t) => {
  const { stateDir, store, config } = tempServiceConfig(t);
  writeDaemonHalt(stateDir, { reason: 'corrupt-state', message: 'old halt', at: T0 });
  assert.equal(readDaemonHalt(stateDir) !== null, true);
  const installed = installService(config, { skipLaunchctl: true });
  assert.equal(installed.clearedHalt, true);
  assert.equal(readDaemonHalt(stateDir), null);
  assert.equal(fs.existsSync(config.plistPath), true);
  fs.rmSync(config.plistPath);

  const corruptBytes = '{"schema": "broken"';
  fs.writeFileSync(store.statePath, corruptBytes);
  writeDaemonHalt(stateDir, { reason: 'corrupt-state', message: 'halt persists', at: T0 });
  assert.throws(() => installService(config, { skipLaunchctl: true }), (error) => error.code === 'corrupt-state');
  assert.equal(fs.existsSync(config.plistPath), false, 'no plist for a corrupt state');
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), corruptBytes, 'corrupt state bytes untouched');
  assert.notEqual(readDaemonHalt(stateDir), null, 'halt sentinel is kept until the operator repairs state');
  const status = serviceStatus(config, { launchctl: () => ({ status: 113, stdout: '', stderr: 'not loaded' }) });
  assert.equal(status.worker.valid, false);
  assert.equal(status.worker.errorCode, 'corrupt-state');
  assert.equal(status.halted, true);
});

test('resumeService validates state, clears the halt marker and kickstarts a loaded service', (t) => {
  const { stateDir, store, config } = tempServiceConfig(t);
  writeDaemonHalt(stateDir, { reason: 'corrupt-state', message: 'x', at: T0 });
  const launcher = fakeLaunchctl();
  // resume requires the job to be loaded
  assert.throws(() => resumeService(config, { launchctl: launcher.fn }), /not loaded/u);
  launcher.state.loaded = true;
  const resumed = resumeService(config, { launchctl: launcher.fn });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.clearedHalt, true);
  assert.equal(resumed.kickstarted, true);
  assert.equal(readDaemonHalt(stateDir), null);
  assert.ok(launcher.calls.some((call) => call[0] === 'kickstart' && call[2] === `gui/${process.getuid()}/${SERVICE_LABEL}`));
  assert.equal(fs.existsSync(store.statePath), true);
});

test('parseLaunchctlPrint extracts state/pid/last exit/runs and tolerates missing fields', () => {
  const parsed = parseLaunchctlPrint('gui/501/x = {\n\tstate = running\n\tpid = 777\n\tlast exit code = 3\n\truns = 12\n}\n');
  assert.deepEqual(parsed, { state: 'running', pid: 777, lastExitCode: 3, runs: 12 });
  assert.deepEqual(parseLaunchctlPrint('nothing here'), { state: null, pid: null, lastExitCode: null, runs: null });
});

// ============================================================================
// CLI integration: fake ssh on PATH + loopback API (no real device)
// ============================================================================

test('daemon --heartbeat-only: 3 ticks, one verified heartbeat, queued job untouched, token-free logs', async (t) => {
  const harness = { dir: tempDir(t) };
  const ssh = installFakeSsh(t, harness.dir);
  const api = await startFakeApi(t);
  const { dir, stateDir, store, tokenPath } = seededStore(t);
  const initialLastHeartbeatAt = api.lastHeartbeatAt();

  // a pending queued job the heartbeat-only tick must NOT drive
  let seeded = store.load();
  seeded = queueJob(seeded, { id: 'job-pending', idempotencyKey: 'job-pending-key-1', commit: COMMIT, workload: WORKLOAD, at: new Date().toISOString() });
  store.save(seeded, { event: 'job-queued', at: new Date().toISOString() });

  const logFile = path.join(dir, 'logs', 'worker.log');
  const env = ssh.env();
  const run = await runWorker([
    'daemon', '--heartbeat-only',
    '--state-dir', stateDir,
    '--api-url', api.url,
    '--token-file', tokenPath,
    '--daemon-interval-ms', '100',
    '--ticks', '3',
    '--log-file', logFile,
    '--log-max-bytes', '200000',
    '--log-keep', '2',
  ], env);
  assert.equal(run.code, 0, run.stderr);
  const state = readState(store);
  assert.equal(state.connection.state, 'online');
  assert.equal(state.heartbeat.state, 'fresh');
  assert.ok(state.heartbeat.lastHeartbeatAt !== initialLastHeartbeatAt, 'server lastHeartbeatAt advanced');
  assert.equal(state.heartbeat.lastHeartbeatAt, api.lastHeartbeatAt());
  assert.equal(state.heartbeat.lastVerifiedAt, state.heartbeat.lastAttemptAt);

  // heartbeat-only never drives the queued job
  assert.equal(state.activeJobId, 'job-pending');
  assert.equal(state.status, 'queued');
  assert.equal(state.jobs[0].status, 'queued');
  assert.equal(state.jobs[0].attempts, 0);
  assert.equal(state.jobs[0].needsReconciliation, false);

  // 3 ticks, heartbeat interval in state is 1000ms and daemon interval 100ms:
  // exactly one probe, one POST, one GET; later ticks are no-ops (no spam)
  assert.equal(ssh.readCalls().length, 1);
  assert.equal(api.requests.filter((r) => r.method === 'POST').length, 1);
  assert.equal(api.requests.filter((r) => r.method === 'GET').length, 1);
  const posts = api.requests.filter((r) => r.method === 'POST');
  assert.ok(posts.length > 0 && posts.every((r) => r.hasTokenHeader && r.tokenMatches), 'the heartbeat POST carries the token header');
  assert.ok(api.requests.filter((r) => r.method === 'GET').every((r) => r.hasTokenHeader === false), 'the verification GET is the existing unauthenticated node read');
  assert.ok(api.requests.every((r) => !r.hasTokenHeader || r.tokenMatches), 'no wrong token is ever sent');

  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /heartbeat verified \(/u);
  assert.match(log, /daemon tick 1:/u);
  assert.match(log, /daemon tick 3:/u);
  assert.ok(!log.includes(TOKEN), 'token must not appear in the rotating log');
  assert.ok(!/wt_[0-9a-f]{16,}/iu.test(log));
  const stateText = fs.readFileSync(store.statePath, 'utf8');
  const journalText = fs.readFileSync(store.journalPath, 'utf8');
  for (const text of [log, stateText, journalText]) assert.ok(!text.includes(TOKEN));
  assert.match(journalText, /heartbeat-verified/u);

  // no locks left behind by the bounded run
  assert.equal(fs.existsSync(path.join(stateDir, 'daemon.lock')), false);
  assert.equal(fs.existsSync(path.join(stateDir, 'controller.lock')), false);
});

test('daemon --heartbeat-only recovers an expired heartbeat (TTL) and re-verifies it', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  const logFile = path.join(dir, 'worker.log');

  const first = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', tokenPath, '--log-file', logFile,
  ], ssh.env());
  assert.equal(first.code, 0, first.stderr);
  const fresh = readState(store);
  assert.equal(fresh.heartbeat.state, 'fresh');
  assert.equal(isOnline(fresh, Date.now()), true);
  const firstVerifiedAt = fresh.heartbeat.lastVerifiedAt;

  // Simulate TTL elapsed: connection still says online, but lastVerifiedAt is old.
  const aged = JSON.parse(JSON.stringify(fresh));
  aged.heartbeat.lastVerifiedAt = '2026-12-25T18:00:00.000Z';
  aged.heartbeat.lastHeartbeatAt = '2026-12-25T18:00:00.000Z';
  aged.updatedAt = '2026-12-25T18:00:00.000Z';
  store.save(aged, { event: 'test-aged', at: aged.updatedAt });
  assert.equal(isOnline(aged, Date.now()), false);

  const second = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', tokenPath, '--log-file', logFile,
  ], ssh.env());
  assert.equal(second.code, 0, second.stderr);
  const recovered = readState(store);
  assert.equal(recovered.connection.state, 'online');
  assert.equal(recovered.heartbeat.state, 'fresh');
  assert.notEqual(recovered.heartbeat.lastVerifiedAt, firstVerifiedAt);
  assert.ok(Date.parse(recovered.heartbeat.lastHeartbeatAt) > Date.parse('2026-12-25T18:00:00.000Z'));
  const events = store.readJournal().map((entry) => entry.event);
  assert.ok(events.includes('heartbeat-expired'));
  assert.equal(events.at(-1), 'heartbeat-verified');
});

test('daemon bounds offline retries, waits the cooldown, reopens the retry window and recovers when the device returns', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t, {
    maxConnectionAttempts: 2,
    retryPolicy: { baseMs: 200, maxMs: 400, factor: 2, jitterRatio: 0 },
  });
  const logFile = path.join(dir, 'worker.log');
  ssh.setMode('offline');

  const run = spawnWorker([
    'daemon', '--heartbeat-only',
    '--state-dir', stateDir, '--api-url', api.url, '--token-file', tokenPath,
    '--daemon-interval-ms', '100',
    '--daemon-exhausted-cooldown-ms', '600',
    '--ticks', '2',
    '--log-file', logFile,
  ], ssh.env());

  // Wait until tick 1 has exhausted the two-attempt retry window, then the device comes back.
  await waitFor(() => {
    try {
      const s = readState(store);
      return s.connection.consecutiveFailures >= 2 && s.connection.nextAttemptAt === null;
    } catch { return false; }
  }, { label: 'exhausted connection window' });
  ssh.setMode('online');

  const timer = setTimeout(() => { try { run.child.kill('SIGKILL'); } catch { /* gone */ } }, 20000);
  await run.closed;
  clearTimeout(timer);
  assert.equal(run.code, 0, run.stderr);

  const state = readState(store);
  assert.equal(state.connection.state, 'online');
  assert.equal(state.connection.consecutiveFailures, 0);
  assert.equal(state.heartbeat.state, 'fresh');
  assert.ok(Date.parse(state.heartbeat.lastHeartbeatAt) > Date.parse('2026-12-25T18:39:26.008Z'));

  const calls = ssh.readCalls().map((entry) => entry.at);
  assert.equal(calls.length, 3, 'two failed probes then exactly one successful probe: no tight retry');
  assert.ok(calls[1] - calls[0] >= 120, `second probe must respect nextAttemptAt backoff (gap ${calls[1] - calls[0]}ms)`);
  assert.ok(calls[2] - calls[1] >= 450, `recovery probe must wait out the cooldown (gap ${calls[2] - calls[1]}ms)`);

  const events = store.readJournal().map((entry) => entry.event);
  assert.ok(events.includes('probe-failed'));
  assert.ok(events.includes('connection-retry-window'));
  assert.ok(events.includes('probe-online'));
  assert.ok(events.indexOf('connection-retry-window') < events.lastIndexOf('probe-online'));

  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /connection retry window reopened/u);
  assert.match(log, /heartbeat verified/u);
  assert.ok(!log.includes(TOKEN));
});

test('persistent daemon: single instance lock, operator command between ticks, graceful SIGTERM, locks released', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  const args = [
    'daemon', '--heartbeat-only', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', tokenPath, '--daemon-interval-ms', '5000', '--ticks', '10000',
  ];
  const daemon = spawnWorker(args, ssh.env());
  t.after(() => { try { daemon.child.kill('SIGKILL'); } catch { /* gone */ } });

  await waitFor(() => {
    try {
      return readState(store).heartbeat.state === 'fresh'
        && fs.existsSync(path.join(stateDir, 'daemon.lock'))
        && !fs.existsSync(path.join(stateDir, 'controller.lock'));
    } catch { return false; }
  }, { label: 'first heartbeat tick (and its controller lock released)' });
  assert.equal(fs.existsSync(path.join(stateDir, 'daemon.lock')), true);
  assert.equal(fs.existsSync(path.join(stateDir, 'controller.lock')), false, 'controller lock is only held during a tick');

  // Second persistent daemon refuses to start (daemon.lock) and does not touch the API.
  const requestsBeforeSecond = api.requests.length;
  const second = await runWorker([...args, '--ticks', '1'], ssh.env(), { timeoutMs: 10000 });
  assert.notEqual(second.code, 0);
  assert.match(second.stderr, /daemon\.lock/u);
  assert.equal(api.requests.length, requestsBeforeSecond);
  assert.equal(daemon.child.exitCode, null, 'first daemon is still alive after the refused second instance');

  // While the first daemon sleeps between ticks an operator command still works (controller lock free).
  const op = await runWorker(['heartbeat', '--state-dir', stateDir, '--api-url', api.url, '--token-file', tokenPath], ssh.env(), { timeoutMs: 15000 });
  assert.equal(op.code, 0, op.stderr);
  assert.equal(daemon.child.exitCode, null);

  const verifiedBeforeStop = readState(store).heartbeat.lastHeartbeatAt;
  daemon.child.kill('SIGTERM');
  const timer = setTimeout(() => { try { daemon.child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  await daemon.closed;
  clearTimeout(timer);
  assert.equal(daemon.code, 0, `SIGTERM must be a graceful exit 0 (stderr: ${daemon.stderr})`);
  assert.equal(daemon.signal, null);
  const summary = JSON.parse(daemon.stdout);
  assert.equal(summary.heartbeat.state, 'fresh');
  assert.equal(summary.connection.state, 'online');
  assert.ok(Date.parse(summary.heartbeat.lastHeartbeatAt) >= Date.parse(verifiedBeforeStop));
  assert.equal(fs.existsSync(path.join(stateDir, 'daemon.lock')), false);
  assert.equal(fs.existsSync(path.join(stateDir, 'controller.lock')), false);
  assert.match(daemon.stderr, /daemon stopped by SIGTERM/u);
  assert.ok(!daemon.stderr.includes(TOKEN));
});

test('corrupt state stops the daemon with exit 5, leaves bytes untouched and writes a halt sentinel; a restart is a no-op', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const corruptBytes = '{"schema": "broken"';
  fs.writeFileSync(path.join(stateDir, 'state.json'), corruptBytes, { mode: 0o600 });
  const logFile = path.join(dir, 'worker.log');
  const args = [
    'daemon', '--heartbeat-only', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', path.join(dir, 'missing.token'), '--daemon-interval-ms', '100', '--ticks', '2',
    '--log-file', logFile,
  ];

  const first = await runWorker(args, ssh.env(), { timeoutMs: 10000 });
  assert.equal(first.code, 5, first.stderr);
  assert.match(first.stderr, /corrupt-state/u);
  assert.equal(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'), corruptBytes, 'corrupt bytes must never be overwritten');
  const halt = readDaemonHalt(stateDir);
  assert.equal(halt.reason, 'corrupt-state');
  assert.equal(fs.statSync(daemonHaltPath(stateDir)).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(stateDir, 'daemon.lock')), false);
  assert.equal(api.requests.length, 0);
  assert.equal(ssh.readCalls().length, 0);

  // launchd KeepAlive restarts the job: the halt sentinel makes the restart exit 0 quietly.
  const second = await runWorker(args, ssh.env(), { timeoutMs: 10000 });
  assert.equal(second.code, 0, second.stderr);
  assert.equal(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'), corruptBytes);
  assert.equal(api.requests.length, 0);
  assert.equal(ssh.readCalls().length, 0);
  assert.match(fs.readFileSync(logFile, 'utf8'), /daemon halted \(corrupt-state/u);
  assert.equal(readDaemonHalt(stateDir).reason, 'corrupt-state');

  // operator repairs: clear halt and initialise a valid state -> daemon can run again
  clearDaemonHalt(stateDir);
  fs.rmSync(path.join(stateDir, 'state.json'));
  const store = new RemoteWorkerStore({ dir: stateDir });
  store.init(freshState());
  const third = await runWorker(['daemon', '--heartbeat-only', '--once', '--state-dir', stateDir, '--api-url', api.url, '--token-file', (() => {
    const p = path.join(dir, 't.token'); fs.writeFileSync(p, `${TOKEN}\n`, { mode: 0o600 }); return p;
  })()], ssh.env(), { timeoutMs: 15000 });
  assert.equal(third.code, 0, third.stderr);
  assert.equal(readState(store).heartbeat.state, 'fresh');
});

test('operator-blocked auth failure exits 3 after one probe (no tight retry) and records auth-failed', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  ssh.setMode('auth-failed');
  const started = Date.now();
  const run = await runWorker([
    'daemon', '--heartbeat-only', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', tokenPath, '--daemon-interval-ms', '100', '--ticks', '5',
  ], ssh.env(), { timeoutMs: 10000 });
  assert.equal(run.code, 3, run.stderr);
  assert.ok(Date.now() - started < 5000, 'must stop instead of retrying forever');
  assert.equal(ssh.readCalls().length, 1);
  const state = readState(store);
  assert.equal(state.connection.state, 'auth-failed');
  assert.equal(state.heartbeat.state, 'unknown');
  assert.equal(api.requests.length, 0);
  assert.match(run.stderr, /operator action required/u);
});

test('transport-successful probe with a wrong hostname never heartbeats: probe-failed identity-mismatch, no false fresh', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);

  // First tick: a genuinely matching device becomes online + fresh.
  const first = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir,
    '--api-url', api.url, '--token-file', tokenPath,
  ], ssh.env());
  assert.equal(first.code, 0, first.stderr);
  const before = readState(store);
  assert.equal(before.connection.state, 'online');
  assert.equal(before.heartbeat.state, 'fresh');
  const postsBefore = api.requests.filter((r) => r.method === 'POST').length;
  const getsBefore = api.requests.filter((r) => r.method === 'GET').length;
  assert.equal(postsBefore, 1);
  assert.equal(getsBefore, 1);

  // Age the verified heartbeat past TTL, then let the device report a different
  // hostname over a transport-successful SSH probe (the incident shape).
  const aged = JSON.parse(JSON.stringify(before));
  aged.heartbeat.lastVerifiedAt = new Date(Date.now() - 120000).toISOString();
  aged.updatedAt = new Date().toISOString();
  store.save(aged, { event: 'test-aged', at: aged.updatedAt });
  ssh.setMode('identity-mismatch');

  const second = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir,
    '--api-url', api.url, '--token-file', tokenPath,
  ], ssh.env());
  assert.equal(second.code, 3, second.stderr);
  const state = readState(store);
  assert.equal(state.connection.state, 'identity-mismatch');
  assert.equal(state.connection.lastFailure.kind, 'identity-mismatch');
  assert.match(state.connection.lastFailure.detail, /hostname fixture-intel\.local != fixture-intel/u);
  assert.equal(state.connection.nextAttemptAt, null, 'identity mismatch is operator-blocked, not auto-retried');
  assert.equal(state.heartbeat.state, 'stale');
  assert.equal(state.heartbeat.lastVerifiedAt, aged.heartbeat.lastVerifiedAt, 'no NEW verified heartbeat after rejected identity');
  assert.equal(state.heartbeat.lastHeartbeatAt, aged.heartbeat.lastHeartbeatAt, 'server heartbeat value was not accepted after rejected identity');
  assert.equal(api.requests.filter((r) => r.method === 'POST').length, postsBefore, 'identity-mismatch probe must never POST an online heartbeat');
  assert.equal(api.requests.filter((r) => r.method === 'GET').length, getsBefore, 'identity-mismatch probe must never run the heartbeat verification GET');

  const events = store.readJournal();
  assert.equal(events.at(-1).event, 'probe-failed', 'audit says probe-failed, never probe-online, on identity mismatch');
  assert.equal(events.at(-1).connection.state, 'identity-mismatch');
  assert.equal(events.at(-1).connection.lastFailureKind, 'identity-mismatch');
  assert.ok(!events.slice(-2).some((entry) => entry.event === 'heartbeat-verified'));
  assert.match(second.stderr, /probe identity rejected: hostname fixture-intel\.local != fixture-intel/u);
  assert.match(second.stderr, /connection blocked \(identity-mismatch\); operator action required/u);
  assert.doesNotMatch(second.stderr, /heartbeat verified/u);

  // The one-shot `heartbeat` command uses the same acceptance gate: a
  // transport-successful wrong-identity probe exits 3 and never POSTs.
  const hbRun = await runWorker([
    'heartbeat', '--state-dir', stateDir, '--api-url', api.url, '--token-file', tokenPath,
  ], ssh.env());
  assert.equal(hbRun.code, 3, hbRun.stderr);
  assert.match(hbRun.stderr, /probe identity rejected/u);
  assert.equal(api.requests.filter((r) => r.method === 'POST').length, postsBefore);
  assert.equal(api.requests.filter((r) => r.method === 'GET').length, getsBefore);
  assert.equal(readState(store).connection.state, 'identity-mismatch');

  // The one-shot `probe` command also exits non-zero and records probe-failed.
  const probeRun = await runWorker(['probe', '--state-dir', stateDir], ssh.env());
  assert.equal(probeRun.code, 3, probeRun.stderr);
  assert.equal(store.readJournal().at(-1).event, 'probe-failed');
  assert.equal(readState(store).connection.state, 'identity-mismatch');
});

function seedIdentityMismatch(store) {
  const at = new Date().toISOString();
  const blocked = applyProbeResult(store.load(), {
    at, ok: true, device: { ...DEVICE, hostname: 'fixture-intel.local' },
  });
  assert.equal(blocked.connection.state, 'identity-mismatch');
  store.save(blocked, { event: 'probe-failed', at });
  return blocked;
}

test('reconcile-identity refuses wrong preconditions and missing/short reason without probing', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  const before = fs.readFileSync(store.statePath, 'utf8');

  // Fresh state is `unknown`, not identity-mismatch: refused before any SSH.
  const unknown = await runWorker([
    'reconcile-identity', '--state-dir', stateDir, '--reason', 'operator verified hostname is back to pinned value',
  ], ssh.env());
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /requires connection\.state identity-mismatch|refused: connection\.state is unknown/u);
  assert.equal(ssh.readCalls().length, 0, 'no probe on a non-identity-mismatch state');
  assert.equal(api.requests.length, 0);
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before);

  // Missing or too-short --reason is a usage error before any lock/probe.
  const missing = await runWorker(['reconcile-identity', '--state-dir', stateDir], ssh.env());
  assert.equal(missing.code, 2, missing.stderr);
  assert.match(missing.stderr, /--reason is required/u);
  const short = await runWorker(['reconcile-identity', '--state-dir', stateDir, '--reason', 'ok'], ssh.env());
  assert.equal(short.code, 2, short.stderr);
  assert.match(short.stderr, /at least 8 characters/u);
  assert.equal(ssh.readCalls().length, 0);
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before);

  // auth-failed and host-key-failed are NOT identity mismatches: this command
  // must never clear them (host-key verification is never weakened).
  for (const kind of ['auth', 'host-key']) {
    const blocked = applyProbeResult(store.load(), {
      at: new Date().toISOString(), ok: false,
      failure: { kind, retryable: false, requiresOperator: true, detail: kind === 'auth' ? 'Permission denied (publickey).' : 'Host key verification failed.' },
    });
    store.save(blocked, { event: 'probe-failed', at: blocked.updatedAt });
    const blockedBytes = fs.readFileSync(store.statePath, 'utf8');
    const refused = await runWorker([
      'reconcile-identity', '--state-dir', stateDir, '--reason', 'operator tried to bypass a non-identity operator block',
    ], ssh.env());
    assert.notEqual(refused.code, 0, kind);
    assert.equal(ssh.readCalls().length, 0, `${kind}: no probe`);
    assert.equal(fs.readFileSync(store.statePath, 'utf8'), blockedBytes, `${kind}: state untouched`);
    assert.equal(api.requests.length, 0);
    // reset for the next loop iteration by restoring the initial unknown state
    fs.writeFileSync(store.statePath, before, { mode: 0o600 });
  }
});

test('reconcile-identity rejects a persisting mismatch or host-key failure: state.json untouched, journal-only rejection audit', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  const blocked = seedIdentityMismatch(store);
  const before = fs.readFileSync(store.statePath, 'utf8');
  const reason = 'founder incident 2026-12-26: macOS LocalHostName flap investigation';

  ssh.setMode('identity-mismatch');
  const mismatchRun = await runWorker([
    'reconcile-identity', '--state-dir', stateDir, '--reason', reason,
  ], ssh.env());
  assert.equal(mismatchRun.code, 3, mismatchRun.stderr);
  assert.match(mismatchRun.stderr, /identity reconciliation rejected: hostname fixture-intel\.local != fixture-intel/u);
  assert.match(mismatchRun.stderr, /operator block retained; state unchanged/u);
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before, 'state.json is byte-identical after a rejected reconcile');
  assert.equal(ssh.readCalls().length, 1, 'reconcile used the real probe path once');
  assert.equal(api.requests.length, 0, 'rejected reconcile never touches the heartbeat API');
  let last = store.readJournal().at(-1);
  assert.equal(last.event, 'identity-reconcile-rejected');
  assert.equal(last.connection.state, 'identity-mismatch');
  assert.equal(last.connection.lastFailureKind, 'identity-mismatch');
  assert.match(last.detail, /identity mismatch persists: hostname fixture-intel\.local != fixture-intel/u);
  assert.ok(last.detail.includes(reason));

  // Host-key verification failure during reconcile is classified and rejected;
  // the state stays in its original identity-mismatch block (no auto-clear, no
  // downgrade to a retryable state).
  ssh.setMode('host-key-failed');
  const hostKeyRun = await runWorker([
    'reconcile-identity', '--state-dir', stateDir, '--reason', reason,
  ], ssh.env());
  assert.equal(hostKeyRun.code, 3, hostKeyRun.stderr);
  assert.match(hostKeyRun.stderr, /probe failed \(host-key\)/u);
  assert.equal(fs.readFileSync(store.statePath, 'utf8'), before, 'state.json is byte-identical after a host-key-classified rejection');
  assert.equal(api.requests.length, 0);
  last = store.readJournal().at(-1);
  assert.equal(last.event, 'identity-reconcile-rejected');
  assert.match(last.detail, /probe failed \(host-key\)/u);
  assert.equal(readState(store).connection.state, blocked.connection.state);
  assert.equal(readState(store).heartbeat.state, blocked.heartbeat.state);
});

test('reconcile-identity success: only a matching pinned identity clears the block, audit is recorded, fresh heartbeat still requires normal verified path', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t);
  const blocked = seedIdentityMismatch(store);
  const reason = 'operator verified B hostname is back to expected Mohameds-MBP; WiFi flap';

  ssh.setMode('online');
  const run = await runWorker([
    'reconcile-identity', '--state-dir', stateDir, '--reason', reason,
  ], ssh.env());
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stderr, /identity reconciled: identity-mismatch -> online \(observed hostname fixture-intel\)/u);
  assert.match(run.stderr, /heartbeat marked stale pending normal verified refresh/u);
  assert.equal(ssh.readCalls().length, 1);
  assert.equal(api.requests.length, 0, 'reconcile itself never sends or verifies a heartbeat');

  const state = readState(store);
  validateRemoteWorkerState(state);
  assert.equal(state.connection.state, 'online');
  assert.equal(state.connection.lastFailure, null);
  assert.equal(state.connection.consecutiveFailures, 0);
  assert.equal(state.connection.nextAttemptAt, null);
  assert.equal(state.device.hostname, 'fixture-intel');
  assert.deepEqual(state.expectedDevice, blocked.expectedDevice, 'expectedDevice pins are original and unchanged');
  assert.equal(state.heartbeat.state, 'stale', 'reconciliation must not make heartbeat fresh');
  assert.equal(isOnline(state, Date.now()), false, 'online requires a NEW verified heartbeat');
  assert.deepEqual(state.connection.lastIdentityReconciliation, {
    action: 'reconcile-identity',
    at: state.connection.lastProbeAt,
    reason,
    previousState: 'identity-mismatch',
    previousFailure: blocked.connection.lastFailure,
  });
  assert.equal(state.connection.lastIdentityReconciliation.previousFailure.kind, 'identity-mismatch');

  const journal = store.readJournal();
  const reconciled = journal.at(-1);
  assert.equal(reconciled.event, 'identity-reconciled');
  assert.equal(reconciled.connection.state, 'online');
  assert.equal(reconciled.connection.lastFailureKind, null);
  assert.ok(reconciled.detail.includes(reason));
  assert.match(reconciled.detail, /observed hostname fixture-intel arch x64/u);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.connection.state, 'online');
  assert.equal(parsed.connection.lastIdentityReconciliation.reason, reason);

  // Normal daemon heartbeat path resumes: its own strict probe + token POST +
  // verified advanced lastHeartbeatAt are still required for fresh/online.
  const tick = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir,
    '--api-url', api.url, '--token-file', tokenPath,
  ], ssh.env());
  assert.equal(tick.code, 0, tick.stderr);
  const after = readState(store);
  assert.equal(after.connection.state, 'online');
  assert.equal(after.heartbeat.state, 'fresh');
  assert.equal(isOnline(after, Date.now()), true);
  assert.ok(Date.parse(after.heartbeat.lastHeartbeatAt) > Date.parse('2026-12-25T18:39:26.008Z'));
  assert.equal(after.heartbeat.lastHeartbeatAt, api.lastHeartbeatAt());
  assert.equal(after.connection.lastIdentityReconciliation.reason, reason, 'audit survives the normal heartbeat path');
  assert.equal(ssh.readCalls().length, 2, 'one reconcile probe + one normal daemon probe');
  const posts = api.requests.filter((r) => r.method === 'POST');
  assert.equal(posts.length, 1);
  assert.ok(posts[0].hasTokenHeader && posts[0].tokenMatches);
  assert.equal(api.requests.filter((r) => r.method === 'GET').length, 1);
  const events = store.readJournal().map((entry) => entry.event);
  assert.deepEqual(events.slice(-3), ['identity-reconciled', 'probe-online', 'heartbeat-verified']);
});

test('heartbeat failure after a successful probe never sets fresh/online; --once exits 3 after bounded retries', async (t) => {
  const dir = tempDir(t);
  const ssh = installFakeSsh(t, dir);
  const api = await startFakeApi(t);
  const { stateDir, store, tokenPath } = seededStore(t, {
    retryPolicy: { baseMs: 50, maxMs: 200, factor: 2, jitterRatio: 0 },
  });
  api.setMode('reject');
  const run = await runWorker([
    'daemon', '--heartbeat-only', '--once', '--state-dir', stateDir, '--api-url', api.url,
    '--token-file', tokenPath, '--max-heartbeat-failures', '3',
  ], ssh.env(), { timeoutMs: 20000 });
  assert.equal(run.code, 3, run.stderr);
  const state = readState(store);
  assert.equal(state.connection.state, 'online', 'probe succeeded');
  assert.notEqual(state.heartbeat.state, 'fresh');
  assert.equal(isOnline(state, Date.now()), false);
  assert.ok(state.heartbeat.lastError);
  assert.equal(state.heartbeat.lastHttpStatus, 503);
  assert.equal(api.requests.filter((r) => r.method === 'POST').length, 3);
  assert.equal(ssh.readCalls().length, 3);
});
