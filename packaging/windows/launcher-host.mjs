#!/usr/bin/env node
// Vanthor - Windows portable launcher host.
//
// launch.ps1 starts the bundled Windows node.exe with this script after it has
// resolved the package root, channel profile and per-user state directory.
// This host is the platform-neutral half of the lifecycle that macOS implements
// with scripts/shall.mjs plus POSIX signals:
//
//   - single instance: an exclusive run lock plus an existing-health probe;
//   - one append-only log file (the hidden launcher window has no console);
//   - the unchanged runtime (apps/local-runtime/src/server.js) imported into
//     this process, with SHALL_* environment built from runtime-config.json only;
//   - a token-protected loopback control endpoint used by stop.ps1:
//       POST /shutdown -> process.emit('SIGINT') -> the runtime's own shutdown
//       handler (scheduler.stop, server.close, db.close, process.exit(0)).
//
// It binds only 127.0.0.1, never reads ambient SHALL_* values and never starts
// a shell command from configuration data.
//
// Verified on macOS with the local Node.js by the packaging test. Execution of
// the PowerShell launchers and the bundled node.exe on real Windows is NOT
// verified by this repository yet (see docs/implementation/workstreams/v64-windows.md).
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync,
  rmSync, writeFileSync, writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HOST_SCHEMA = 1;
export const LOOPBACK = '127.0.0.1';
export const EXPECTED_APP_NAMES = Object.freeze({
  stable: 'Vanthor',
  development: 'Vanthor Dev',
  beta: 'Vanthor Beta',
});
// /api/v1/health `app` values this host accepts. Canonical VANTHOR channel
// names come first; the previous names are upgrade-only fallback so a runtime
// that was already running before the rename can still be reused. Request
// shape, loopback address and token fences below are unchanged.
export const ACCEPTED_HEALTH_APP_NAMES = Object.freeze([
  'Vanthor', 'Vanthor Dev', 'Vanthor Beta',
  'Shall Control Center', 'Shall Control Center Dev', 'Shall Control Center Beta',
]);
// A per-user runtime-config.json written by a pre-rename package can survive
// an in-place upgrade. The host accepts that old display-name label only for
// the same channel; the canonical Vanthor name is always what it writes.
export const LEGACY_CONFIG_APP_NAMES = Object.freeze({
  stable: 'Shall Control Center',
  development: 'Shall Control Center Dev',
  beta: 'Shall Control Center Beta',
});
export const MAX_SHUTDOWN_GRACE_MS = 12_000;

const USAGE = [
  'usage: node launcher-host.mjs --config <runtime-config.json> [--port <n>]',
  '',
  'Internal launcher host for the Windows portable build. Start it through',
  'launch.ps1 / the .cmd launcher in the package root; it reads the runtime',
  'config written under %LOCALAPPDATA% and starts the bundled runtime.',
].join('\n');

class HostError extends Error {}

function fail(message) {
  throw new HostError(message);
}

export function parseHostArgs(argv) {
  const out = { config: null, port: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--config' || arg.startsWith('--config=')) {
      if (arg === '--config') {
        if (index + 1 >= argv.length) fail('--config requires a value');
        out.config = argv[index + 1];
        index += 1;
      } else {
        out.config = arg.slice('--config='.length);
      }
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg === '--port' ? argv[index + 1] : arg.slice('--port='.length);
      if (arg === '--port') {
        if (index + 1 >= argv.length) fail('--port requires a value');
        index += 1;
      }
      if (!/^\d{1,5}$/.test(String(raw))) fail(`invalid --port value: ${raw}`);
      out.port = Number(raw);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return out;
}

function hasTrailingSegments(path, segments) {
  const parts = String(path).split(/[\\/]+/).filter(Boolean).map((part) => part.toLowerCase());
  const wanted = segments.map((part) => part.toLowerCase());
  if (parts.length < wanted.length) return false;
  return wanted.every((part, index) => parts[parts.length - wanted.length + index] === part);
}

export function validateRuntimeConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) fail('runtime config must be a JSON object');
  if (config.schema !== HOST_SCHEMA) fail(`runtime config schema ${config.schema} is not supported (expected ${HOST_SCHEMA})`);
  if (typeof config.channel !== 'string' || !(config.channel in EXPECTED_APP_NAMES)) fail(`unknown channel in runtime config: ${config.channel}`);
  const expectedAppName = EXPECTED_APP_NAMES[config.channel];
  const legacyAppName = LEGACY_CONFIG_APP_NAMES[config.channel];
  if (config.appName !== expectedAppName && config.appName !== legacyAppName) {
    fail(`runtime config appName "${config.appName}" does not match channel "${config.channel}"`);
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) fail(`runtime config port is invalid: ${config.port}`);
  const pathKeys = [
    'installRoot', 'runtimeRoot', 'stateDir', 'dataDir', 'logDir', 'runDir', 'configPath',
    'logFile', 'browserProfileDir', 'nodeExe', 'serverEntry', 'hostScript',
  ];
  for (const key of pathKeys) {
    const value = config[key];
    if (typeof value !== 'string' || value === '') fail(`runtime config is missing ${key}`);
    if (!isAbsolute(value)) fail(`runtime config ${key} must be an absolute path`);
  }
  if (!hasTrailingSegments(config.serverEntry, ['apps', 'local-runtime', 'src', 'server.js'])) {
    fail('runtime config serverEntry does not point at apps/local-runtime/src/server.js');
  }
  if (!String(config.hostScript).toLowerCase().endsWith('launcher-host.mjs')) fail('runtime config hostScript is not launcher-host.mjs');
  return config;
}

export function readRuntimeConfig(configPath) {
  let raw;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch (error) {
    fail(`cannot read runtime config ${configPath}: ${error.code || error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    fail(`runtime config ${configPath} is not valid JSON: ${error.message}`);
  }
  return validateRuntimeConfig(parsed);
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function probeRuntimeHealth(port, timeoutMs = 1500, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`http://${LOOPBACK}:${port}/api/v1/health`, {
      method: 'GET',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    const body = await response.json();
    if (!body || body.status !== 'ok' || !ACCEPTED_HEALTH_APP_NAMES.includes(body.app)) {
      return { ok: false, reason: 'unexpected health payload' };
    }
    return { ok: true, app: body.app, version: typeof body.version === 'string' ? body.version : null };
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return { ok: false, reason: timedOut ? 'timeout' : (error?.cause?.code || error?.code || 'request failed') };
  }
}

export function readRuntimeMetadata(runDir) {
  const metadataPath = join(runDir, 'runtime.json');
  if (!existsSync(metadataPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(metadataPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function inspectExistingRuntime(config, { fetchImpl = fetch } = {}) {
  const metadata = readRuntimeMetadata(config.runDir);
  if (!metadata || !Number.isInteger(metadata.pid) || !Number.isInteger(metadata.port)) {
    return { state: 'none', metadata: null };
  }
  if (metadata.pid === process.pid) return { state: 'none', metadata: null };
  if (!pidAlive(metadata.pid)) return { state: 'stale', metadata };
  const health = await probeRuntimeHealth(metadata.port, 1500, fetchImpl);
  return { state: health.ok ? 'running' : 'unhealthy', metadata, health };
}

export function writeRuntimeMetadata(runDir, metadata) {
  mkdirSync(runDir, { recursive: true });
  const metadataPath = join(runDir, 'runtime.json');
  const temporaryPath = `${metadataPath}.tmp.${process.pid}`;
  writeFileSync(temporaryPath, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, metadataPath);
  return metadataPath;
}

export function removeRuntimeMetadata(runDir, expectedPid) {
  const metadataPath = join(runDir, 'runtime.json');
  try {
    const parsed = JSON.parse(readFileSync(metadataPath, 'utf8').replace(/^\uFEFF/, ''));
    if (Number.isInteger(expectedPid) && parsed.pid !== expectedPid) return false;
    rmSync(metadataPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function acquireRunLock(runDir) {
  mkdirSync(runDir, { recursive: true });
  const lockPath = join(runDir, 'runtime.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      return {
        ok: true,
        path: lockPath,
        owner: { pid: process.pid },
        release() {
          try {
            const owner = JSON.parse(readFileSync(lockPath, 'utf8').replace(/^\uFEFF/, ''));
            if (owner.pid === process.pid) rmSync(lockPath, { force: true });
          } catch {
            /* lock already gone or unreadable: leave it for stale-lock recovery */
          }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') fail(`cannot create run lock ${lockPath}: ${error.code || error.message}`);
      let owner = null;
      try {
        owner = JSON.parse(readFileSync(lockPath, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        owner = null;
      }
      if (owner && Number.isInteger(owner.pid) && owner.pid !== process.pid && pidAlive(owner.pid)) {
        return { ok: false, owner, path: lockPath };
      }
      try {
        rmSync(lockPath, { force: true });
      } catch {
        /* retry once below */
      }
    }
  }
  return { ok: false, owner: null, path: lockPath };
}

export function isAuthorized(authorizationHeader, token) {
  const text = typeof authorizationHeader === 'string' ? authorizationHeader : '';
  const match = /^Bearer\s+(.+)$/i.exec(text.trim());
  if (!match) return false;
  const candidate = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(token, 'utf8');
  if (candidate.length === 0 || candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

function sendJson(response, status, payload) {
  if (response.headersSent || response.writableEnded) return;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'connection': 'close',
  });
  response.end(`${JSON.stringify(payload)}\n`);
}

export function createControlServer(state, log) {
  return createServer((request, response) => {
    request.resume();
    if (!isAuthorized(request.headers.authorization, state.token)) {
      sendJson(response, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    let pathname = '/';
    try {
      pathname = new URL(request.url, `http://${LOOPBACK}`).pathname;
    } catch {
      pathname = '/';
    }
    if (request.method === 'GET' && pathname === '/status') {
      sendJson(response, 200, {
        ok: true,
        pid: process.pid,
        channel: state.metadata ? state.metadata.channel : null,
        port: state.metadata ? state.metadata.port : null,
        url: state.metadata ? state.metadata.url : null,
        startedAt: state.metadata ? state.metadata.startedAt : null,
        controlPort: state.controlPort,
      });
      return;
    }
    if (request.method === 'POST' && pathname === '/shutdown') {
      const alreadyRequested = Boolean(state.shuttingDown);
      sendJson(response, 202, { ok: true, stopping: true, pid: process.pid, alreadyRequested });
      if (!alreadyRequested) {
        state.shuttingDown = true;
        log('shutdown requested through the control endpoint');
        setImmediate(() => state.onShutdown());
      }
      return;
    }
    sendJson(response, 404, { ok: false, error: 'not-found' });
  });
}

export function isLoopbackPortFree(port) {
  return new Promise((resolvePort) => {
    const probe = createNetServer();
    probe.unref();
    probe.once('error', () => resolvePort(false));
    probe.listen({ port, host: LOOPBACK, exclusive: true }, () => {
      probe.close(() => resolvePort(true));
    });
  });
}

function closeServer(server) {
  return new Promise((resolveClose) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolveClose();
    };
    try {
      server.close(() => done());
    } catch {
      done();
      return;
    }
    const timer = setTimeout(done, 1000);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function createRuntimeLogger(logFile) {
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'a', 0o600);
  const sink = (chunk, encoding, callback) => {
    let enc = encoding;
    let cb = callback;
    if (typeof enc === 'function') {
      cb = enc;
      enc = undefined;
    }
    let bytes;
    if (typeof chunk === 'string') bytes = Buffer.from(chunk, typeof enc === 'string' ? enc : 'utf8');
    else if (chunk instanceof Uint8Array) bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else bytes = Buffer.from(String(chunk));
    try {
      writeSync(fd, bytes);
    } catch {
      /* logging must never crash the runtime */
    }
    if (typeof cb === 'function') process.nextTick(cb, null);
    return true;
  };
  process.stdout.write = sink;
  process.stderr.write = sink;
  process.on('exit', () => {
    try {
      closeSync(fd);
    } catch {
      /* already closed */
    }
  });
  return (message) => {
    try {
      appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
    } catch {
      /* best effort */
    }
  };
}

/**
 * Run the launcher host.
 *
 * Resolves to { code, running }. running=true means the runtime is now serving
 * in this process and the caller must not exit; any other result is terminal.
 */
export async function runHost(argv = process.argv.slice(2), { fetchImpl = fetch } = {}) {
  const args = parseHostArgs(argv);
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return { code: 0, running: false };
  }
  if (!args.config) fail('--config <path> is required');
  const configPath = resolve(args.config);
  const config = readRuntimeConfig(configPath);
  const port = args.port === null ? config.port : args.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`invalid --port: ${args.port}`);
  if (port !== config.port) fail(`--port ${port} does not match the runtime config port ${config.port}`);

  const log = createRuntimeLogger(config.logFile);
  log(`----- host start channel=${config.channel} port=${port} node=${process.version} pid=${process.pid} -----`);

  let cleaned = false;
  let cleanup = () => {};

  try {
    // Never trust ambient SHALL_* / PORT values: build the runtime environment
    // from runtime-config.json only.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_') || key === 'PORT') delete process.env[key];
    }
    process.env.SHALL_DATA_DIR = config.dataDir;
    process.env.SHALL_STATE_DIR = config.stateDir;
    process.env.SHALL_HOST = LOOPBACK;
    process.env.SHALL_PORT = String(port);
    process.env.PORT = String(port);
    process.env.SHALL_COCKPIT_AUTOSTART = '0';
    process.chdir(config.runtimeRoot);

    const existing = await inspectExistingRuntime(config, { fetchImpl });
    if (existing.state === 'running') {
      log(`already running: pid ${existing.metadata.pid} at ${existing.metadata.url}; not starting a second instance`);
      return { code: 0, running: false };
    }
    if (existing.state === 'unhealthy') {
      log(`refusing to start: pid ${existing.metadata.pid} is alive but its health probe failed; run the Stop launcher first`);
      return { code: 1, running: false };
    }
    if (existing.state === 'stale') {
      try {
        removeRuntimeMetadata(config.runDir, existing.metadata.pid);
      } catch {
        /* stale metadata cleanup is best effort */
      }
    }

    const lock = acquireRunLock(config.runDir);
    if (!lock.ok) {
      log(`refusing to start: another launcher host holds the run lock (pid ${lock.owner ? lock.owner.pid : 'unknown'})`);
      return { code: 1, running: false };
    }
    cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        removeRuntimeMetadata(config.runDir, process.pid);
      } catch {
        /* best effort */
      }
      try {
        lock.release();
      } catch {
        /* best effort */
      }
    };
    process.on('exit', cleanup);

    if (!(await isLoopbackPortFree(port))) {
      log(`refusing to start: 127.0.0.1:${port} is already in use (another service holds the channel port)`);
      cleanup();
      return { code: 3, running: false };
    }

    const state = {
      token: randomBytes(32).toString('hex'),
      metadata: null,
      controlPort: null,
      shuttingDown: false,
      onShutdown: () => {},
    };
    const controlServer = createControlServer(state, log);
    await new Promise((resolveListen, rejectListen) => {
      controlServer.once('error', rejectListen);
      controlServer.listen(0, LOOPBACK, resolveListen);
    });
    state.controlPort = controlServer.address().port;

    const metadata = {
      schema: HOST_SCHEMA,
      channel: config.channel,
      appName: config.appName,
      pid: process.pid,
      port,
      host: LOOPBACK,
      url: `http://${LOOPBACK}:${port}/`,
      controlPort: state.controlPort,
      token: state.token,
      startedAt: new Date().toISOString(),
      nodeVersion: process.version,
      nodeExe: config.nodeExe,
      serverEntry: config.serverEntry,
      stateDir: config.stateDir,
      logFile: config.logFile,
    };
    writeRuntimeMetadata(config.runDir, metadata);
    state.metadata = metadata;
    state.onShutdown = () => {
      log('emitting SIGINT so the runtime runs its own graceful shutdown');
      setTimeout(() => {
        log(`graceful shutdown did not finish within ${MAX_SHUTDOWN_GRACE_MS}ms; exiting`);
        process.exit(1);
      }, MAX_SHUTDOWN_GRACE_MS);
      process.emit('SIGINT');
    };

    try {
      await import(pathToFileURL(config.serverEntry).href);
    } catch (error) {
      log(`runtime import failed: ${error && error.stack ? error.stack : error}`);
      cleanup();
      await closeServer(controlServer);
      return { code: 1, running: false };
    }
    log(`runtime imported; control endpoint listening on ${LOOPBACK}:${state.controlPort}`);
    return { code: 0, running: true };
  } catch (error) {
    log(`host startup failed: ${error && error.stack ? error.stack : error}`);
    cleanup();
    return { code: 1, running: false };
  }
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = fileURLToPath(import.meta.url);
  if (process.platform === 'win32') return resolve(entry).toLowerCase() === here.toLowerCase();
  return resolve(entry) === here;
}

if (isMainModule()) {
  runHost()
    .then((result) => {
      if (!result.running) process.exit(result.code);
    })
    .catch((error) => {
      try {
        console.error(`launcher-host: ${error instanceof HostError ? error.message : (error && error.stack ? error.stack : error)}`);
      } catch {
        /* nothing else to do */
      }
      process.exit(1);
    });
  process.on('uncaughtException', (error) => {
    try {
      console.error(`launcher-host fatal uncaughtException: ${error && error.stack ? error.stack : error}`);
    } catch {
      /* ignore */
    }
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    try {
      console.error(`launcher-host fatal unhandledRejection: ${reason && reason.stack ? reason.stack : reason}`);
    } catch {
      /* ignore */
    }
    process.exit(1);
  });
}
