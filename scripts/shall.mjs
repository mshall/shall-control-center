#!/usr/bin/env node
// Shall Control Center — user-space operations CLI for the local runtime.
//
// Safety model:
// - loopback-only management (127.0.0.1 / localhost / ::1);
// - a mutating command holds an exclusive lock in the run directory;
// - the only PID ever signalled is the one read from our own PID/metadata file
//   after its command line and health have been verified as this checkout's
//   local-runtime server;
// - no broad process-name kills, no process adoption, no secret values printed.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, mkdirSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../apps/local-runtime/src/brand.js';

const SCRIPT_FILE = realpathSync(fileURLToPath(import.meta.url));
export const REPO_ROOT = realpathSync(resolve(dirname(SCRIPT_FILE), '..'));
const SERVER_RELATIVE = join('apps', 'local-runtime', 'src', 'server.js');
const SERVER_ENTRY = join(REPO_ROOT, SERVER_RELATIVE);

export const VERSION = '0.1.0';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3985;
export const PID_FILENAME = 'local-runtime.json';
export const LOCK_FILENAME = 'local-runtime.lock';
export const LOG_FILENAME = 'local-runtime.log';
const DEFAULT_START_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const MIN_NODE = [22, 5];

export const EXIT_CODES = Object.freeze({
  ok: 0,
  error: 1,
  usage: 2,
  alreadyRunning: 3,
  refused: 4,
});

export class CliError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

// ---------------------------------------------------------------------------
// Paths, host, port
// ---------------------------------------------------------------------------

/**
 * Resolve runtime state paths. Data-dir resolution delegates to the app's own
 * brand.js so SHALL_DATA_DIR and the platform default always match the server.
 *
 * Precedence for the base of run/log paths:
 *   SHALL_STATE_DIR > explicit SHALL_DATA_DIR > platform app-support root.
 * An explicit SHALL_DATA_DIR contains run/ and logs/ by default so an isolated
 * data directory also gets an isolated PID file and log.
 */
export function resolvePaths(env = process.env) {
  const explicitData = env.SHALL_DATA_DIR ? resolveDataDir(env) : null;
  const envWithoutData = { ...env };
  delete envWithoutData.SHALL_DATA_DIR;
  const defaultSupport = dirname(resolveDataDir(envWithoutData));

  let stateRoot;
  if (env.SHALL_STATE_DIR) stateRoot = resolve(env.SHALL_STATE_DIR);
  else if (explicitData) stateRoot = explicitData;
  else stateRoot = defaultSupport;

  const dataDir = explicitData ?? join(stateRoot, 'data');
  const runDir = env.SHALL_RUN_DIR ? resolve(env.SHALL_RUN_DIR) : join(stateRoot, 'run');
  const logDir = env.SHALL_LOG_DIR ? resolve(env.SHALL_LOG_DIR) : join(stateRoot, 'logs');
  return {
    dataDir,
    stateRoot,
    // Platform app-support root (used only for read-only optional tool lookup).
    supportDir: defaultSupport,
    runDir,
    logDir,
    pidFile: join(runDir, PID_FILENAME),
    lockFile: join(runDir, LOCK_FILENAME),
    logFile: join(logDir, LOG_FILENAME),
  };
}

export function normalizeHost(raw) {
  let host = String(raw ?? '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

export function isLoopbackHost(host) {
  if (host === 'localhost' || host === '::1') return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(host)) return false;
  return host.split('.').every((part) => Number(part) <= 255);
}

export function resolveHost(hostFlag, env = process.env) {
  const raw = hostFlag ?? (env.SHALL_HOST ? env.SHALL_HOST : DEFAULT_HOST);
  const host = normalizeHost(raw);
  if (!isLoopbackHost(host)) {
    throw new CliError(EXIT_CODES.usage,
      `Refusing host "${raw}": this operations CLI manages loopback runtimes only (127.0.0.1, localhost, ::1). Remote binding is not managed here.`);
  }
  return host;
}

export function resolvePort(portFlag, env = process.env) {
  const envPort = env.PORT !== undefined && String(env.PORT).trim() !== '' ? env.PORT : undefined;
  const raw = portFlag !== undefined ? portFlag : (envPort !== undefined ? envPort : DEFAULT_PORT);
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${raw}": expected an integer from 0 to 65535 (0 = OS-assigned).`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${raw}": expected an integer from 0 to 65535 (0 = OS-assigned).`);
  }
  return port;
}

export function baseUrl(host, port) {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `http://${formattedHost}:${port}`;
}

export function launchUrl(host, port) {
  return `${baseUrl(host, port)}/`;
}

function entryFor(repoRoot) {
  return join(repoRoot, SERVER_RELATIVE);
}

// ---------------------------------------------------------------------------
// PID/port metadata
// ---------------------------------------------------------------------------

function metadataProblem(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'metadata must be a JSON object';
  if (meta.schema !== 1) return 'unsupported metadata schema';
  if (!Number.isInteger(meta.pid) || meta.pid <= 0) return 'pid must be a positive integer';
  if (meta.state !== 'starting' && meta.state !== 'running') return 'state must be "starting" or "running"';
  if (typeof meta.host !== 'string' || !isLoopbackHost(meta.host)) return 'host must be a loopback address';
  if (typeof meta.repoRoot !== 'string' || !isAbsolute(meta.repoRoot)) return 'repoRoot must be an absolute path';
  if (typeof meta.entry !== 'string' || !isAbsolute(meta.entry)) return 'entry must be an absolute path';
  if (meta.entry !== entryFor(meta.repoRoot)) return 'entry does not match repoRoot';
  if (!Number.isInteger(meta.requestedPort) || meta.requestedPort < 0 || meta.requestedPort > 65535) {
    return 'requestedPort must be an integer from 0 to 65535';
  }
  if (typeof meta.cockpitAutostart !== 'boolean') return 'cockpitAutostart must be a boolean';
  if (typeof meta.startedAt !== 'string' || Number.isNaN(Date.parse(meta.startedAt))) return 'startedAt must be an ISO timestamp';
  if (meta.state === 'starting') {
    if (meta.port !== null) return 'starting metadata must not claim a bound port';
    if (meta.url !== null) return 'starting metadata must not claim a URL';
  } else {
    if (!Number.isInteger(meta.port) || meta.port < 1 || meta.port > 65535) return 'running metadata must have a bound port';
    if (meta.url !== launchUrl(meta.host, meta.port)) return 'url does not match host and port';
  }
  return null;
}

export function validateMetadata(meta) {
  return metadataProblem(meta);
}

/** Atomic write (same-directory temp file + fsync + rename), mode 0600. */
export function writeMetadataAtomic(pidFile, metadata) {
  const problem = metadataProblem(metadata);
  if (problem) throw new CliError(EXIT_CODES.error, `Refusing to write invalid PID metadata: ${problem}`);
  mkdirSync(dirname(pidFile), { recursive: true, mode: 0o700 });
  const tmp = `${pidFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: 'utf8' });
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tmp, 0o600);
    renameSync(tmp, pidFile);
    try {
      const dirFd = openSync(dirname(pidFile), 'r');
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } catch { /* directory fsync is best-effort on platforms that do not support it */ }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

export function readPidFile(pidFile) {
  let raw;
  try {
    raw = readFileSync(pidFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, metadata: null, error: null };
    return { exists: true, metadata: null, error: `cannot read PID file (${error.code || error.message})` };
  }
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    return { exists: true, metadata: null, error: 'PID file is not valid JSON' };
  }
  const problem = metadataProblem(metadata);
  if (problem) return { exists: true, metadata: null, error: problem };
  return { exists: true, metadata, error: null };
}

function removePidFileForPid(pidFile, pid) {
  const info = readPidFile(pidFile);
  if (!info.exists) return { removed: false, alreadyGone: true };
  if (info.error) return { removed: false, error: info.error };
  if (info.metadata.pid !== pid) return { removed: false, changed: true };
  try {
    unlinkSync(pidFile);
    return { removed: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { removed: false, alreadyGone: true };
    return { removed: false, error: error.code || error.message };
  }
}

// ---------------------------------------------------------------------------
// Process identity + health
// ---------------------------------------------------------------------------

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function readProcessCommand(pid) {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

/**
 * True only when the command line runs this checkout's server entry as the
 * first argument of a Node executable. The health probe supplies the second,
 * independent identity check for stop/start decisions.
 */
export function isLocalRuntimeCommand(command, repoRoot = REPO_ROOT) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const expected = entryFor(repoRoot);
  const match = command.trimStart().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))\s+/);
  if (!match) return false;
  const executable = match[1] ?? match[2] ?? match[3];
  const exeBase = basename(executable.replaceAll('\\', '/')).toLowerCase();
  const nodeLike = exeBase === 'node' || exeBase === 'nodejs' || exeBase === 'node.exe'
    || (isAbsolute(executable) && resolve(executable) === resolve(process.execPath));
  if (!nodeLike) return false;
  const remainder = command.trimStart().slice(match[0].length).replace(/^["']/, '');
  return remainder === expected
    || remainder.startsWith(`${expected} `)
    || remainder.startsWith(`${expected}\t`)
    || remainder.startsWith(`${expected}"`)
    || remainder.startsWith(`${expected}'`);
}

export async function probeHealth({ host, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, fetchImpl = fetch }) {
  const url = `${baseUrl(host, port)}/api/v1/health`;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs))),
    });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const body = await res.json();
    if (!body || body.status !== 'ok' || body.app !== 'Shall Control Center') {
      return { ok: false, reason: 'unexpected health payload' };
    }
    return { ok: true, version: typeof body.version === 'string' ? body.version : null };
  } catch (error) {
    const code = error?.cause?.code || error?.code;
    const reason = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'timeout'
      : (code || 'request failed');
    return { ok: false, reason };
  }
}

// ---------------------------------------------------------------------------
// Exclusive operations lock
// ---------------------------------------------------------------------------

function acquireLock(paths) {
  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  const lockPath = paths.lockFile;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      return {
        path: lockPath,
        release() {
          try {
            const owner = JSON.parse(readFileSync(lockPath, 'utf8'));
            if (owner.pid === process.pid) unlinkSync(lockPath);
          } catch { /* lock already gone */ }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw new CliError(EXIT_CODES.refused, `Cannot create operations lock ${lockPath}: ${error.code || error.message}`);
      }
      let owner = null;
      try { owner = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { owner = null; }
      if (owner && Number.isInteger(owner.pid) && owner.pid > 0) {
        if (isPidAlive(owner.pid)) {
          throw new CliError(EXIT_CODES.refused,
            `Another shall command is already in progress (pid ${owner.pid}); retry when it finishes.`);
        }
        try { unlinkSync(lockPath); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        continue;
      }
      let ageMs = 0;
      try { ageMs = Date.now() - statSync(lockPath).mtimeMs; } catch { /* vanished */ }
      if (ageMs < 5000) {
        throw new CliError(EXIT_CODES.refused,
          `Another shall command appears to be starting (lock file ${lockPath}); retry shortly.`);
      }
      try { unlinkSync(lockPath); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
  throw new CliError(EXIT_CODES.refused, `Could not acquire the operations lock at ${lockPath}.`);
}

async function withLock(paths, fn) {
  const lock = acquireLock(paths);
  try { return await fn(); } finally { lock.release(); }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(100);
  }
  return !isPidAlive(pid);
}

async function terminateSpawnedChild(pid, timeoutMs = 5000) {
  if (!isPidAlive(pid)) return;
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  if (await waitForExit(pid, timeoutMs)) return;
  // This PID was created by this invocation moments ago and is still our
  // unreaped child; it is safe to escalate on the exact pid.
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  await waitForExit(pid, 2000);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export async function getRuntimeStatus({
  paths = resolvePaths(),
  repoRoot = REPO_ROOT,
  fetchImpl = fetch,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  const base = {
    pidFile: paths.pidFile,
    running: false,
    state: 'not-managed',
    pid: null,
    port: null,
    host: null,
    url: null,
  };
  const info = readPidFile(paths.pidFile);
  if (!info.exists) {
    return { ...base, reasonCode: 'no-pid-file', reason: 'no PID file' };
  }
  if (info.error) {
    return { ...base, state: 'invalid', reasonCode: 'invalid-metadata', reason: info.error };
  }
  const meta = info.metadata;
  const fromMeta = {
    ...base,
    state: 'stale',
    pid: meta.pid,
    port: meta.port,
    host: meta.host,
    url: meta.url,
  };
  if (meta.repoRoot !== repoRoot || meta.entry !== entryFor(repoRoot)) {
    return { ...fromMeta, reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path' };
  }
  if (!isPidAlive(meta.pid)) {
    return { ...fromMeta, reasonCode: 'not-running', reason: `PID ${meta.pid} is not running` };
  }
  if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot)) {
    return { ...fromMeta, reasonCode: 'command-mismatch', reason: `PID ${meta.pid} is alive, but its command is not this local-runtime server` };
  }
  if (meta.port === null) {
    return { ...fromMeta, state: 'starting', reasonCode: 'not-ready', reason: 'managed process is alive but has not recorded a bound port yet' };
  }
  const health = await probeHealth({ host: meta.host, port: meta.port, timeoutMs: probeTimeoutMs, fetchImpl });
  if (!health.ok) {
    return { ...fromMeta, state: 'unhealthy', reasonCode: 'health-failed', reason: `process is alive but health check failed (${health.reason})` };
  }
  return { ...fromMeta, state: 'running', running: true, health: { ok: true, version: health.version ?? null } };
}

function statusResult(status) {
  const code = status.state === 'running' ? EXIT_CODES.ok : EXIT_CODES.error;
  const json = { ok: code === 0, command: 'status', code, ...status };
  let text;
  if (status.state === 'running') {
    text = [
      'Shall Control Center: running (healthy)',
      `  pid: ${status.pid}`,
      `  url: ${status.url}`,
      `  pid file: ${status.pidFile}`,
      `  health: ok${status.health?.version ? ` (version ${status.health.version})` : ''}`,
    ].join('\n');
  } else if (status.state === 'not-managed') {
    text = `Shall Control Center: not managed (no PID file at ${status.pidFile})`;
  } else {
    text = [
      `Shall Control Center: ${status.state} - ${status.reason}`,
      `  pid file: ${status.pidFile}`,
      ...(status.pid ? [`  pid: ${status.pid}`] : []),
      ...(status.url ? [`  expected url: ${status.url}`] : []),
    ].join('\n');
  }
  return { code, stream: 'stdout', text, json };
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function readLogSlice(logFile, offset) {
  try {
    const fd = openSync(logFile, 'r');
    try {
      const size = fstatSync(fd).size;
      let start = offset > size ? 0 : offset;
      if (size - start > 256 * 1024) start = Math.max(0, size - 256 * 1024);
      const length = size - start;
      if (length <= 0) return '';
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, start);
      return buffer.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

function parsePortFromServerLog(text) {
  let found = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.includes('Shall Control Center') || !line.includes('(bound ')) continue;
    const match = line.match(/https?:\/\/\S+:(\d+)\//);
    if (match) found = Number(match[1]);
  }
  return found;
}

function failureResult(command, code, text, json) {
  return { code, stream: 'stderr', text, json: { ok: false, command, code, ...json } };
}

function checkTimeout(timeoutMs, flagName = '--timeout') {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300_000) {
    throw new CliError(EXIT_CODES.usage, `Invalid ${flagName}: expected an integer from 100 to 300000 milliseconds.`);
  }
}

async function startCore({
  env, paths, repoRoot, port, host, timeoutMs, cockpitAutostart, fetchImpl, nodePath = process.execPath,
}) {
  const entry = entryFor(repoRoot);
  if (!existsSync(entry)) {
    throw new CliError(EXIT_CODES.error, `Cannot start: runtime entry not found at ${entry}`);
  }

  const existing = readPidFile(paths.pidFile);
  let replacedStalePid = null;
  if (existing.error) {
    return failureResult('start', EXIT_CODES.refused,
      `Refusing to start: PID file ${paths.pidFile} is invalid (${existing.error}). Inspect or remove it manually; no process was signaled.`,
      { state: 'invalid', reasonCode: 'invalid-metadata', reason: existing.error, pidFile: paths.pidFile });
  }
  if (existing.exists) {
    const meta = existing.metadata;
    if (meta.repoRoot !== repoRoot || meta.entry !== entry) {
      return failureResult('start', EXIT_CODES.refused,
        `Refusing to start: PID file ${paths.pidFile} belongs to a different repository or entry (${meta.entry}). Inspect it manually; no process was signaled.`,
        { state: 'refused', reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path', pid: meta.pid, pidFile: paths.pidFile });
    }
    if (isPidAlive(meta.pid)) {
      if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot)) {
        return failureResult('start', EXIT_CODES.refused,
          `Refusing to start: PID file references live PID ${meta.pid}, whose command is not this local-runtime server. No signal was sent; inspect/remove ${paths.pidFile} manually.`,
          { state: 'refused', reasonCode: 'command-mismatch', reason: 'PID file references a live process that is not this local-runtime server', pid: meta.pid, pidFile: paths.pidFile });
      }
      const health = meta.port === null
        ? { ok: false, reason: 'metadata has no bound port yet' }
        : await probeHealth({ host: meta.host, port: meta.port, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS, fetchImpl });
      if (health.ok) {
        const url = launchUrl(meta.host, meta.port);
        return {
          code: EXIT_CODES.alreadyRunning,
          stream: 'stderr',
          text: `Shall Control Center is already running (pid ${meta.pid}) at ${url}. Refusing to start a second managed instance.`,
          json: {
            ok: false, command: 'start', code: EXIT_CODES.alreadyRunning, state: 'running', alreadyRunning: true,
            pid: meta.pid, port: meta.port, host: meta.host, url, pidFile: paths.pidFile, reasonCode: 'already-running',
          },
        };
      }
      return failureResult('start', EXIT_CODES.refused,
        `Refusing to start: managed process pid ${meta.pid} is alive but health did not match its metadata (${health.reason}). Refusing to start a second instance; run status/logs or stop it first.`,
        { state: 'unhealthy', alreadyRunning: false, reasonCode: 'existing-unhealthy', reason: health.reason, pid: meta.pid, port: meta.port, host: meta.host, url: meta.url, pidFile: paths.pidFile });
    }
    replacedStalePid = meta.pid;
  }

  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.logDir, { recursive: true, mode: 0o700 });
  let logFd;
  try {
    logFd = openSync(paths.logFile, 'a', 0o600);
    try { chmodSync(paths.logFile, 0o600); } catch { /* best effort */ }
  } catch (error) {
    throw new CliError(EXIT_CODES.error, `Cannot open runtime log ${paths.logFile}: ${error.code || error.message}`);
  }
  let logOffset = 0;
  try { logOffset = fstatSync(logFd).size; } catch { logOffset = 0; }

  const childEnv = {
    ...env,
    SHALL_DATA_DIR: paths.dataDir,
    SHALL_HOST: host,
    SHALL_COCKPIT_AUTOSTART: cockpitAutostart ? '1' : '0',
    PORT: String(port),
  };

  let child;
  try {
    child = spawn(nodePath, [entry, '--port', String(port)], {
      cwd: repoRoot,
      env: childEnv,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
  } catch (error) {
    try { closeSync(logFd); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error, `Could not spawn local runtime: ${error.message}`);
  }
  try { closeSync(logFd); } catch { /* ignore */ }

  let spawnError = null;
  let exitInfo = null;
  child.once('error', (error) => { spawnError = error; });
  child.once('exit', (code, signal) => { exitInfo = { code, signal }; });

  if (!child.pid) {
    await sleep(50);
    throw new CliError(EXIT_CODES.error, `Could not spawn local runtime: ${spawnError?.message ?? 'spawn returned no pid'}`);
  }

  const startedAt = new Date().toISOString();
  const metadata = {
    schema: 1,
    pid: child.pid,
    port: null,
    requestedPort: port,
    host,
    url: null,
    repoRoot,
    entry,
    state: 'starting',
    startedAt,
    cockpitAutostart: Boolean(cockpitAutostart),
  };

  try {
    writeMetadataAtomic(paths.pidFile, metadata);
  } catch (error) {
    await terminateSpawnedChild(child.pid, 5000);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error,
      `Could not write PID metadata ${paths.pidFile}: ${error.message}. The spawned runtime was terminated.`);
  }

  let actualPort = null;
  let health = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exitInfo) break;
    if (!isPidAlive(child.pid)) {
      await sleep(25);
      if (exitInfo) break;
    }
    if (actualPort === null) {
      const parsed = parsePortFromServerLog(readLogSlice(paths.logFile, logOffset));
      if (parsed !== null) actualPort = parsed;
    }
    if (actualPort !== null) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const probe = await probeHealth({
        host, port: actualPort, fetchImpl,
        timeoutMs: Math.max(100, Math.min(1000, remaining)),
      });
      if (probe.ok) { health = probe; break; }
    }
    await sleep(100);
  }

  if (!health) {
    const earlyExit = exitInfo;
    await terminateSpawnedChild(child.pid, 5000);
    const removal = removePidFileForPid(paths.pidFile, child.pid);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    const why = earlyExit
      ? `Runtime exited during startup (code ${earlyExit.code ?? 'none'}${earlyExit.signal ? `, signal ${earlyExit.signal}` : ''}).`
      : `Runtime did not become healthy within ${timeoutMs}ms.`;
    return failureResult('start', EXIT_CODES.error,
      `${why} See log: ${paths.logFile}`,
      {
        state: 'failed', reasonCode: earlyExit ? 'exited-during-start' : 'start-timeout',
        logFile: paths.logFile, pidFile: paths.pidFile, pidFileRemoved: Boolean(removal.removed || removal.alreadyGone),
        pid: child.pid, port: actualPort,
      });
  }

  const url = launchUrl(host, actualPort);
  const finalMetadata = {
    ...metadata,
    port: actualPort,
    url,
    state: 'running',
    readyAt: new Date().toISOString(),
  };
  try {
    writeMetadataAtomic(paths.pidFile, finalMetadata);
  } catch (error) {
    await terminateSpawnedChild(child.pid, 5000);
    removePidFileForPid(paths.pidFile, child.pid);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error,
      `Could not finalize PID metadata ${paths.pidFile}: ${error.message}. The spawned runtime was terminated.`);
  }

  try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }

  const lines = [];
  if (replacedStalePid !== null) lines.push(`Replaced stale PID file from pid ${replacedStalePid} (process was not running).`);
  lines.push(`Shall Control Center started (pid ${child.pid}).`);
  lines.push(`Launch URL: ${url}`);
  if (port === 0) lines.push(`OS-assigned port: ${actualPort}.`);
  else if (actualPort !== port) lines.push(`Requested port ${port} was busy; the runtime selected ${actualPort} (nothing was terminated).`);
  lines.push(`PID file: ${paths.pidFile} (mode 0600)`);
  lines.push(`Log file: ${paths.logFile}`);

  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text: lines.join('\n'),
    json: {
      ok: true, command: 'start', code: EXIT_CODES.ok, state: 'running',
      pid: child.pid, port: actualPort, requestedPort: port, host, url,
      pidFile: paths.pidFile, logFile: paths.logFile,
      cockpitAutostart: Boolean(cockpitAutostart), startedAt,
      stalePidReplaced: replacedStalePid,
    },
  };
}

export async function startRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, timeoutMs = DEFAULT_START_TIMEOUT_MS, cockpitAutostart = false,
  fetchImpl = fetch, nodePath = process.execPath,
} = {}) {
  const resolvedPort = port === undefined ? resolvePort(undefined, env) : port;
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  if (!Number.isInteger(resolvedPort) || resolvedPort < 0 || resolvedPort > 65535) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${port}": expected an integer from 0 to 65535.`);
  }
  if (!isLoopbackHost(resolvedHost)) {
    throw new CliError(EXIT_CODES.usage, `Refusing host "${resolvedHost}": only loopback hosts are managed.`);
  }
  checkTimeout(timeoutMs);
  return withLock(paths, () => startCore({
    env, paths, repoRoot, port: resolvedPort, host: resolvedHost,
    timeoutMs, cockpitAutostart: Boolean(cockpitAutostart), fetchImpl, nodePath,
  }));
}

// ---------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------

async function stopCore({
  paths, repoRoot, timeoutMs, force = false, fetchImpl = fetch,
}) {
  const info = readPidFile(paths.pidFile);
  if (!info.exists) {
    return {
      code: EXIT_CODES.ok,
      stream: 'stdout',
      text: `Shall Control Center is not managed (no PID file at ${paths.pidFile}); nothing to stop.`,
      json: {
        ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'not-managed',
        stopped: false, removedStale: false, pidFile: paths.pidFile, reasonCode: 'no-pid-file',
      },
    };
  }
  if (info.error) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop: PID file ${paths.pidFile} is invalid (${info.error}). No process was signaled; inspect/remove it manually.`,
      { state: 'invalid', reasonCode: 'invalid-metadata', reason: info.error, pidFile: paths.pidFile });
  }
  const meta = info.metadata;
  const entry = entryFor(repoRoot);
  if (meta.repoRoot !== repoRoot || meta.entry !== entry) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: PID file metadata belongs to a different repository or entry. No signal was sent; PID file left at ${paths.pidFile}.`,
      { state: 'refused', reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path', pid: meta.pid, pidFile: paths.pidFile });
  }
  if (!isPidAlive(meta.pid)) {
    const removal = removePidFileForPid(paths.pidFile, meta.pid);
    if (removal.removed || removal.alreadyGone) {
      return {
        code: EXIT_CODES.ok,
        stream: 'stdout',
        text: `Managed process is not running (stale PID file for pid ${meta.pid}); removed stale PID file.`,
        json: {
          ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'stale-removed',
          stopped: false, removedStale: true, pid: meta.pid, pidFile: paths.pidFile, removedPidFile: true,
        },
      };
    }
    return failureResult('stop', EXIT_CODES.error,
      `Managed process is not running, but the stale PID file ${paths.pidFile} could not be removed (${removal.error || 'it changed'}).`,
      { state: 'stale-removal-failed', stopped: false, pid: meta.pid, pidFile: paths.pidFile, reasonCode: 'pidfile-removal-failed', reason: removal.error || 'PID file changed' });
  }
  if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot)) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: its command line is not this local-runtime server. No signal was sent; PID file left at ${paths.pidFile}.`,
      { state: 'refused', reasonCode: 'command-mismatch', reason: 'PID is alive but its command is not this local-runtime server', pid: meta.pid, pidFile: paths.pidFile });
  }

  const health = meta.port === null
    ? { ok: false, reason: 'metadata has no bound port yet' }
    : await probeHealth({ host: meta.host, port: meta.port, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS, fetchImpl });
  if (!health.ok && !force) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: health check did not match PID metadata (${health.reason}). No signal was sent. If you have confirmed this is your runtime, retry with --force (still command- and metadata-verified, never a broad kill).`,
      {
        state: 'refused', reasonCode: 'health-failed', reason: health.reason,
        pid: meta.pid, port: meta.port, host: meta.host, url: meta.url,
        pidFile: paths.pidFile, healthVerified: false,
      });
  }

  let alreadyGone = false;
  const current = readPidFile(paths.pidFile);
  if (!isPidAlive(meta.pid)) {
    alreadyGone = true;
  } else if (!current.exists || current.error || current.metadata.pid !== meta.pid
    || !isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot)) {
    // Re-check after the health probe so a process that exited and a PID that
    // was reused in the meantime cannot receive the signal.
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to signal PID ${meta.pid}: ownership could not be re-verified after the health probe. No signal was sent; PID file left at ${paths.pidFile}.`,
      { state: 'refused', reasonCode: 'reverify-failed', reason: 'PID could not be re-verified before SIGTERM', pid: meta.pid, pidFile: paths.pidFile });
  } else {
    try {
      process.kill(meta.pid, 'SIGTERM');
    } catch (error) {
      if (error.code === 'ESRCH') alreadyGone = true;
      else {
        return failureResult('stop', EXIT_CODES.refused,
          `Could not send SIGTERM to PID ${meta.pid}: ${error.code || error.message}. PID file left at ${paths.pidFile}.`,
          { state: 'failed', reasonCode: 'signal-failed', reason: error.code || error.message, pid: meta.pid, pidFile: paths.pidFile });
      }
    }
  }

  let exited = alreadyGone || await waitForExit(meta.pid, timeoutMs);
  let hardKilled = false;

  if (!exited) {
    // SIGKILL is allowed only while the same PID still passes the command and
    // metadata ownership checks. A reused or foreign PID is never force-killed.
    const again = readPidFile(paths.pidFile);
    const stillOurs = again.exists && !again.error
      && again.metadata.pid === meta.pid
      && again.metadata.repoRoot === repoRoot
      && again.metadata.entry === entry
      && isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot);
    if (!stillOurs) {
      return failureResult('stop', EXIT_CODES.refused,
        `PID ${meta.pid} did not exit after SIGTERM and could not be re-verified as this local-runtime server; refusing SIGKILL. Inspect manually; PID file left at ${paths.pidFile}.`,
        { state: 'refused', reasonCode: 'reverify-failed', reason: 'PID could not be re-verified before SIGKILL', pid: meta.pid, pidFile: paths.pidFile });
    }
    try {
      process.kill(meta.pid, 'SIGKILL');
      hardKilled = true;
    } catch (error) {
      if (error.code === 'ESRCH') exited = true;
      else {
        return failureResult('stop', EXIT_CODES.error,
          `Could not send SIGKILL to PID ${meta.pid}: ${error.code || error.message}. PID file left at ${paths.pidFile}.`,
          { state: 'failed', reasonCode: 'signal-failed', reason: error.code || error.message, pid: meta.pid, pidFile: paths.pidFile });
      }
    }
    if (!exited) exited = await waitForExit(meta.pid, 2000);
  }

  if (!exited) {
    return failureResult('stop', EXIT_CODES.error,
      `PID ${meta.pid} is still alive after SIGKILL. PID file left at ${paths.pidFile}.`,
      { state: 'failed', reasonCode: 'still-running', reason: 'process did not exit after SIGKILL', pid: meta.pid, pidFile: paths.pidFile });
  }

  const removal = removePidFileForPid(paths.pidFile, meta.pid);
  if (!removal.removed && !removal.alreadyGone) {
    return failureResult('stop', EXIT_CODES.error,
      `Stopped PID ${meta.pid}, but could not remove PID file ${paths.pidFile} (${removal.error || 'it changed'}).`,
      { state: 'stopped-pidfile-remains', stopped: true, pid: meta.pid, pidFile: paths.pidFile, removedPidFile: false, reasonCode: 'pidfile-removal-failed', reason: removal.error || 'PID file changed' });
  }

  const forced = !health.ok;
  let text = `Shall Control Center stopped (pid ${meta.pid}${hardKilled ? '; SIGTERM timed out, SIGKILL sent to verified pid' : ''}).`;
  if (forced) text += ' Stopped with --force after health verification failed.';
  if (alreadyGone) text = `Managed process pid ${meta.pid} was already gone; removed PID file.`;

  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text,
    json: {
      ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'stopped', stopped: true,
      pid: meta.pid, port: meta.port, host: meta.host, url: meta.url,
      pidFile: paths.pidFile, removedPidFile: true, forced,
      healthVerified: Boolean(health.ok), hardKilled,
    },
  };
}

export async function stopRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  timeoutMs = DEFAULT_STOP_TIMEOUT_MS, force = false, fetchImpl = fetch,
} = {}) {
  void env;
  checkTimeout(timeoutMs);
  return withLock(paths, () => stopCore({ paths, repoRoot, timeoutMs, force: Boolean(force), fetchImpl }));
}

// ---------------------------------------------------------------------------
// Restart
// ---------------------------------------------------------------------------

export async function restartRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, timeoutMs, startTimeoutMs, stopTimeoutMs,
  force = false, cockpitAutostart = false, fetchImpl = fetch, nodePath = process.execPath,
} = {}) {
  const resolvedPort = port === undefined ? resolvePort(undefined, env) : port;
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  if (!Number.isInteger(resolvedPort) || resolvedPort < 0 || resolvedPort > 65535) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${port}": expected an integer from 0 to 65535.`);
  }
  if (!isLoopbackHost(resolvedHost)) {
    throw new CliError(EXIT_CODES.usage, `Refusing host "${resolvedHost}": only loopback hosts are managed.`);
  }
  const startTimeout = startTimeoutMs ?? timeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const stopTimeout = stopTimeoutMs ?? timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  checkTimeout(startTimeout);
  checkTimeout(stopTimeout);

  return withLock(paths, async () => {
    const stopResult = await stopCore({ paths, repoRoot, timeoutMs: stopTimeout, force: Boolean(force), fetchImpl });
    if (stopResult.code !== EXIT_CODES.ok) {
      return { ...stopResult, json: { ...stopResult.json, command: 'restart', restartStopped: false } };
    }
    const stoppedPid = stopResult.json.pid ?? null;
    const startResult = await startCore({
      env, paths, repoRoot, port: resolvedPort, host: resolvedHost,
      timeoutMs: startTimeout, cockpitAutostart: Boolean(cockpitAutostart), fetchImpl, nodePath,
    });
    return {
      ...startResult,
      text: startResult.code === EXIT_CODES.ok ? `Restart complete.\n${startResult.text}` : startResult.text,
      json: { ...startResult.json, command: 'restart', restartedFrom: stoppedPid },
    };
  });
}

// ---------------------------------------------------------------------------
// Doctor (strictly read-only + optional provider presence)
// ---------------------------------------------------------------------------

export function inspectWritableDirectory(dir) {
  let current = dir;
  let first = true;
  for (let guard = 0; guard < 100; guard++) {
    try {
      const st = statSync(current);
      if (!st.isDirectory()) {
        return {
          ok: false, exists: first, writable: false,
          detail: first ? `exists but is not a directory: ${dir}` : `missing; nearest existing parent ${current} is not a directory`,
        };
      }
      try {
        accessSync(current, constants.W_OK | constants.X_OK);
        return {
          ok: true, exists: first, writable: true,
          detail: first ? `exists and is writable: ${dir}` : `missing; will be created on start (writable parent: ${current})`,
        };
      } catch {
        return {
          ok: false, exists: first, writable: false,
          detail: first ? `exists but is not writable: ${dir}` : `missing; parent ${current} is not writable`,
        };
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
        return { ok: false, exists: false, writable: false, detail: `cannot inspect ${current}: ${error.code || error.message}` };
      }
    }
    first = false;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { ok: false, exists: false, writable: false, detail: `missing and no writable parent found: ${dir}` };
}

function portAvailability(host, port) {
  return new Promise((resolvePromise) => {
    const srv = createServer();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    srv.unref();
    srv.once('error', (error) => finish({ free: false, code: error.code || 'ERROR' }));
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => finish({ free: true }));
    });
  });
}

function findExecutableOnPath(name, { env, home, supportDir }) {
  const dirs = [
    ...String(env.PATH ?? '').split(delimiter).filter(Boolean),
    join(home, '.local', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, '.local', 'share', 'cursor-agent', 'current'),
    join(supportDir, 'tools', 'bin'),
    join(supportDir, 'tools', 'ollama'),
  ];
  const seen = new Set();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, name);
    try {
      const st = statSync(candidate);
      if (!st.isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* not here */ }
  }
  return null;
}

function nodeVersionAtLeast(version, minimum) {
  const parts = String(version).split('.').map((part) => Number.parseInt(part, 10));
  if (!Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return false;
  return parts[0] > minimum[0] || (parts[0] === minimum[0] && parts[1] >= minimum[1]);
}

function processInspectionAvailable() {
  try {
    const result = spawnSync('ps', ['-p', String(process.pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return result.status === 0 && !result.error && Boolean(String(result.stdout ?? '').trim());
  } catch {
    return false;
  }
}

const OPTIONAL_PROVIDERS = ['ollama', 'codex', 'claude', 'cursor-agent', 'kimi', 'opencode'];

export async function doctorRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, fetchImpl = fetch,
} = {}) {
  const resolvedPort = port === undefined ? resolvePort(undefined, env) : port;
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  const checks = [];
  const add = (name, status, basic, detail, extra = {}) => {
    checks.push({ name, status, basic, detail, ...extra });
  };

  const nodeOk = nodeVersionAtLeast(process.versions.node, MIN_NODE);
  add('node', nodeOk ? 'ok' : 'fail', true,
    `${process.version} (requires >=${MIN_NODE.join('.')} for the workspace)`);

  const entry = entryFor(repoRoot);
  let entryOk = false;
  try { entryOk = statSync(entry).isFile(); } catch { entryOk = false; }
  add('repo-entry', entryOk ? 'ok' : 'fail', true,
    entryOk ? `found ${entry}` : `missing runtime entry: ${entry}`);

  const psOk = processInspectionAvailable();
  add('process-inspection', psOk ? 'ok' : 'fail', true,
    psOk ? 'ps can read process command lines' : 'ps is unavailable; safe PID verification is not possible on this platform');

  for (const [name, dir] of [['data-dir', paths.dataDir], ['run-dir', paths.runDir], ['log-dir', paths.logDir]]) {
    const inspected = inspectWritableDirectory(dir);
    add(name, inspected.ok ? 'ok' : 'fail', true, inspected.detail,
      { exists: inspected.exists, writable: inspected.writable });
  }

  const status = await getRuntimeStatus({ paths, repoRoot, fetchImpl });

  if (resolvedPort === 0) {
    add('port', 'ok', true, '0 = OS-assigned; no fixed port to check');
  } else {
    const probe = await portAvailability(resolvedHost, resolvedPort);
    if (probe.free) {
      add('port', 'ok', true, `${resolvedHost}:${resolvedPort} is available`);
    } else if (probe.code === 'EADDRINUSE'
      && status.state === 'running' && status.host === resolvedHost && status.port === resolvedPort) {
      add('port', 'ok', true, `${resolvedHost}:${resolvedPort} is in use by verified managed runtime (pid ${status.pid})`);
    } else {
      add('port', 'fail', true,
        probe.code === 'EADDRINUSE'
          ? `${resolvedHost}:${resolvedPort} is unavailable (in use by another process)`
          : `${resolvedHost}:${resolvedPort} cannot be bound (${probe.code})`);
    }
  }

  if (status.state === 'not-managed') {
    add('pid-file', 'ok', true, `not managed (no PID file at ${paths.pidFile})`);
  } else if (status.state === 'running') {
    add('pid-file', 'ok', true, `running (pid ${status.pid}, ${status.url})`);
  } else if (status.state === 'stale' && status.reasonCode === 'not-running') {
    add('pid-file', 'warn', true, `stale PID file: ${status.reason}; start will replace it and stop will clear it`);
  } else {
    add('pid-file', 'fail', true, `${status.state}: ${status.reason}`);
  }

  const home = homedir();
  for (const name of OPTIONAL_PROVIDERS) {
    const found = findExecutableOnPath(name, { env, home, supportDir: paths.supportDir });
    add(`optional:provider:${name}`, found ? 'ok' : 'info', false,
      found ? `found at ${found}` : 'not found on PATH or in documented app-support tool directories',
      { optional: true, present: Boolean(found) });
  }

  const failed = checks.filter((check) => check.basic && check.status === 'fail');
  const warned = checks.filter((check) => check.status === 'warn');
  const okCount = checks.filter((check) => check.status === 'ok').length;
  const infoCount = checks.filter((check) => check.status === 'info').length;
  const ok = failed.length === 0;
  const code = ok ? EXIT_CODES.ok : EXIT_CODES.error;
  const lines = ['Shall Control Center doctor (read-only)'];
  for (const check of checks) lines.push(`[${check.status}] ${check.name}: ${check.detail}`);
  lines.push(`Summary: ${ok ? 'OK' : 'FAILED'} - ${failed.length} basic failure(s), ${warned.length} warning(s), ${infoCount} optional item(s) not found`);

  return {
    code,
    stream: 'stdout',
    text: lines.join('\n'),
    json: {
      ok, command: 'doctor', code, readOnly: true,
      host: resolvedHost, port: resolvedPort,
      paths: {
        dataDir: paths.dataDir, runDir: paths.runDir, logDir: paths.logDir,
        pidFile: paths.pidFile, logFile: paths.logFile,
      },
      checks,
      summary: { ok: okCount, warn: warned.length, fail: failed.length, info: infoCount },
    },
  };
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

const SECRET_ENV_NAME = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;

export function redactSecrets(text, env = process.env) {
  let out = String(text);
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.length < 4 || !SECRET_ENV_NAME.test(key)) continue;
    out = out.split(value).join('[redacted]');
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  return out;
}

export function readLogsRuntime({ env = process.env, paths = resolvePaths(env), lines = 50 } = {}) {
  let text;
  try {
    const st = statSync(paths.logFile);
    if (!st.isFile()) throw new CliError(EXIT_CODES.error, `Log path is not a regular file: ${paths.logFile}`);
    const maxBytes = 2 * 1024 * 1024;
    const start = Math.max(0, st.size - maxBytes);
    const length = st.size - start;
    const buffer = Buffer.alloc(length);
    const fd = openSync(paths.logFile, 'r');
    try { readSync(fd, buffer, 0, length, start); } finally { closeSync(fd); }
    text = buffer.toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      if (firstNewline >= 0) text = text.slice(firstNewline + 1);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error.code === 'ENOENT') {
      return {
        code: EXIT_CODES.ok,
        stream: 'stdout',
        text: `No log file yet at ${paths.logFile}.`,
        json: { ok: true, command: 'logs', code: EXIT_CODES.ok, state: 'no-log', logFile: paths.logFile, lines: [], reasonCode: 'no-log-file' },
      };
    }
    throw new CliError(EXIT_CODES.error, `Cannot read log file ${paths.logFile}: ${error.code || error.message}`);
  }

  const all = text.split(/\r?\n/);
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  const selected = lines === 0 ? [] : all.slice(-lines);
  const redacted = selected.map((line) => redactSecrets(line, env));
  const output = redacted.length > 0 ? redacted.join('\n') : `(no log lines to show; ${paths.logFile})`;
  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text: output,
    json: { ok: true, command: 'logs', code: EXIT_CODES.ok, logFile: paths.logFile, lines: redacted },
  };
}

// ---------------------------------------------------------------------------
// Argument parsing + help
// ---------------------------------------------------------------------------

const KNOWN_COMMANDS = ['status', 'start', 'stop', 'restart', 'doctor', 'logs', 'help'];

function requireValue(argv, index, flag) {
  if (index + 1 >= argv.length) throw new CliError(EXIT_CODES.usage, `${flag} requires a value`);
  return argv[index + 1];
}

function parseIntegerValue(value, flag, min, max) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new CliError(EXIT_CODES.usage, `Invalid ${flag} "${value}": expected an integer from ${min} to ${max}.`);
  const number = Number(text);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new CliError(EXIT_CODES.usage, `Invalid ${flag} "${value}": expected an integer from ${min} to ${max}.`);
  }
  return number;
}

export function parseArgv(argv = []) {
  const out = {
    positionals: [],
    help: false,
    version: false,
    json: false,
    cockpitAutostart: false,
    force: false,
    port: undefined,
    host: undefined,
    timeoutMs: undefined,
    lines: undefined,
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') { out.help = true; i++; continue; }
    if (arg === '--version') { out.version = true; i++; continue; }
    if (arg === '--json') { out.json = true; i++; continue; }
    if (arg === '--cockpit-autostart') { out.cockpitAutostart = true; i++; continue; }
    if (arg === '--force') { out.force = true; i++; continue; }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? requireValue(argv, i, '--port') : arg.slice('--port='.length);
      out.port = parseIntegerValue(value, '--port', 0, 65535);
      i += arg === '--port' ? 2 : 1;
      continue;
    }
    if (arg === '--host' || arg.startsWith('--host=')) {
      const value = arg === '--host' ? requireValue(argv, i, '--host') : arg.slice('--host='.length);
      if (!value.trim()) throw new CliError(EXIT_CODES.usage, '--host requires a non-empty value');
      out.host = value;
      i += arg === '--host' ? 2 : 1;
      continue;
    }
    if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const value = arg === '--timeout' ? requireValue(argv, i, '--timeout') : arg.slice('--timeout='.length);
      out.timeoutMs = parseIntegerValue(value, '--timeout', 100, 300_000);
      i += arg === '--timeout' ? 2 : 1;
      continue;
    }
    if (arg === '--lines' || arg.startsWith('--lines=')) {
      const value = arg === '--lines' ? requireValue(argv, i, '--lines') : arg.slice('--lines='.length);
      out.lines = parseIntegerValue(value, '--lines', 0, 10_000);
      i += arg === '--lines' ? 2 : 1;
      continue;
    }
    if (arg.startsWith('-')) throw new CliError(EXIT_CODES.usage, `Unknown option: ${arg}`);
    out.positionals.push(arg);
    i++;
  }

  out.command = out.positionals[0];
  if (out.positionals.length > 2) {
    throw new CliError(EXIT_CODES.usage, `Unexpected extra argument: ${out.positionals[2]}`);
  }
  if (out.command && !KNOWN_COMMANDS.includes(out.command)) {
    throw new CliError(EXIT_CODES.usage, `Unknown command: ${out.command}`);
  }
  if (out.command && out.command !== 'help' && out.positionals.length > 1) {
    throw new CliError(EXIT_CODES.usage, `Unexpected extra argument: ${out.positionals[1]}`);
  }
  return out;
}

function validateCommandFlags(parsed) {
  if (parsed.command !== 'logs' && parsed.lines !== undefined) {
    throw new CliError(EXIT_CODES.usage, '--lines is only valid with the logs command.');
  }
  if (!['start', 'restart'].includes(parsed.command) && parsed.cockpitAutostart) {
    throw new CliError(EXIT_CODES.usage, '--cockpit-autostart is only valid with start or restart.');
  }
  if (!['stop', 'restart'].includes(parsed.command) && parsed.force) {
    throw new CliError(EXIT_CODES.usage, '--force is only valid with stop or restart.');
  }
  if (!['start', 'stop', 'restart'].includes(parsed.command) && parsed.timeoutMs !== undefined) {
    throw new CliError(EXIT_CODES.usage, '--timeout is only valid with start, stop, or restart.');
  }
  if (parsed.command === 'help' && parsed.positionals[1] && !KNOWN_COMMANDS.includes(parsed.positionals[1])) {
    throw new CliError(EXIT_CODES.usage, `Unknown help topic: ${parsed.positionals[1]}`);
  }
}

const GLOBAL_HELP = `Shall Control Center operations CLI

Usage:
  node scripts/shall.mjs <command> [options]
  node scripts/shall.mjs --help
  node scripts/shall.mjs help [command]

Commands:
  status              Show managed runtime state (exit 0 only when running and healthy)
  start               Start a detached local runtime and wait for its health check
  stop                Stop the managed runtime (SIGTERM, then SIGKILL after timeout)
  restart             stop followed by start, under one lock
  doctor              Read-only environment diagnostics (exit 0 when basic checks pass)
  logs                Print recent lines from the runtime log (best-effort secret redaction)
  help [command]      Show this help or command-specific help

Options:
  --port <n>            Preferred port; 0 lets the OS choose (default: $PORT or 3985)
  --host <loopback>     Loopback host to bind (default: $SHALL_HOST or 127.0.0.1)
  --timeout <ms>        Health-wait / stop timeout in ms (defaults: 30000 start, 10000 stop)
  --cockpit-autostart   Allow the runtime to auto-start the Cezar cockpit (default: off)
  --force               stop/restart: allow stopping a command+metadata verified PID
                        even when its health probe fails (never bypasses PID checks)
  --lines <n>           logs: trailing line count (default 50, 0..10000)
  --json                Machine-readable output on stdout (never dumps environment)
  --version             Print the CLI version
  -h, --help            Show help

Paths:
  Defaults on macOS:
    data     ~/Library/Application Support/shall-control-center/data
    PID file ~/Library/Application Support/shall-control-center/run/local-runtime.json
    log      ~/Library/Application Support/shall-control-center/logs/local-runtime.log
  Overrides:
    SHALL_DATA_DIR   data directory (same variable the runtime uses)
    SHALL_STATE_DIR  base for data/run/logs when SHALL_DATA_DIR is not set
    SHALL_RUN_DIR    explicit run directory (PID + lock files)
    SHALL_LOG_DIR    explicit log directory
  An explicit SHALL_DATA_DIR keeps run/ and logs/ inside that directory unless
  SHALL_STATE_DIR, SHALL_RUN_DIR, or SHALL_LOG_DIR overrides them.

Exit codes: 0 ok; 1 not running/check failed; 2 usage; 3 already running; 4 refused
Safety: loopback-only management; only the verified PID from our own PID file is
signalled. Servers started outside this CLI are never adopted or killed.
Full guide: docs/guides/OPERATIONS_CLI.md`;

const COMMAND_HELP = {
  status: `Usage: node scripts/shall.mjs status [--json]

Read the managed PID/metadata file, verify that the PID is alive, that its command
line is this checkout's local-runtime server, and probe /api/v1/health.
Exit 0 only when the managed runtime is running and healthy; otherwise exit 1.
Status never creates or edits files and never signals a process.
--json emits the same facts as one JSON object on stdout.`,
  start: `Usage: node scripts/shall.mjs start [--port <n>] [--host <loopback>] [--timeout <ms>] [--cockpit-autostart] [--json]

Refuses to start if a managed instance is already alive and healthy (exit 3), or
if the PID file/process cannot be verified (exit 4). The spawned runtime is
detached, runs "node apps/local-runtime/src/server.js --port <n>" from this
checkout, inherits the caller environment, and has SHALL_COCKPIT_AUTOSTART=0
unless --cockpit-autostart is passed. Output and errors are appended to the log.

PID/port metadata is written atomically (mode 0600) as state "starting", then
updated with the actual bound port after the health check succeeds. If the
requested port is busy the server selects a later free port and the CLI reports
the actual launch URL. On timeout or startup exit, only the freshly spawned PID
is terminated and its metadata is removed.
--json emits {ok, pid, port, requestedPort, host, url, pidFile, logFile, ...}.`,
  stop: `Usage: node scripts/shall.mjs stop [--timeout <ms>] [--force] [--json]

Stops only the PID listed in this run directory's PID file after verifying:
  1. metadata belongs to this checkout's local-runtime entry;
  2. the live process command line runs this checkout's server;
  3. /api/v1/health matches the recorded host/port (unless --force).
--force skips only the health requirement; command and metadata checks remain.
SIGTERM is sent first. After the timeout (default 10000 ms) SIGKILL is sent to
the same PID only if it still passes the command and metadata checks. The PID
file is removed only after the process is confirmed gone. No broad pkill.
With no PID file, stop reports "not managed" and exits 0; a dead-PID stale file
is removed. A file that references a live, non-runtime PID is left untouched
and stop exits 4.`,
  restart: `Usage: node scripts/shall.mjs restart [--port <n>] [--host <loopback>] [--timeout <ms>] [--cockpit-autostart] [--force] [--json]

Runs stop then start while holding the operations lock. The port comes from
--port, $PORT, or the default 3985 (not from the previous instance's metadata),
so a restart after a port-conflict fallback returns to the preferred port when
it is free. --force applies only to the stop half; --timeout applies to both
halves when separate start/stop timeouts are not supplied. If stop is refused,
start is not attempted.`,
  doctor: `Usage: node scripts/shall.mjs doctor [--port <n>] [--host <loopback>] [--json]

Strictly read-only. Checks the Node version, local-runtime entry presence, ps
availability, data/run/log directory usability (no directories are created),
preferred port availability, PID-file state, and optional provider CLIs
(ollama, codex, claude, cursor-agent, kimi, opencode) on PATH and documented
app-support tool directories. Optional providers never affect the exit code.
Exit 0 when all basic checks are ok, otherwise exit 1.`,
  logs: `Usage: node scripts/shall.mjs logs [--lines <n>] [--json]

Print trailing lines from the runtime log (default 50, max 10000). Missing log
file is reported without error. Values of secret-named environment variables
and Bearer tokens are redacted from printed lines as a best-effort safeguard;
the log file itself is not encrypted and should still be reviewed before sharing.`,
  help: 'Usage: node scripts/shall.mjs help [command]\n\nShow global help or help for start, stop, restart, status, doctor, logs, or help.',
};

export function formatHelp(command) {
  if (command && COMMAND_HELP[command]) return `${COMMAND_HELP[command]}\n\nFull guide: docs/guides/OPERATIONS_CLI.md`;
  return GLOBAL_HELP;
}

// ---------------------------------------------------------------------------
// CLI orchestration
// ---------------------------------------------------------------------------

function emitError(error, { wantsJson, stdout, stderr, command = null, includeHelp = false }) {
  const code = error instanceof CliError ? error.exitCode : EXIT_CODES.error;
  const message = error?.message ?? String(error);
  if (wantsJson) {
    stdout.write(`${JSON.stringify({ ok: false, command, code, error: message })}\n`);
  } else {
    stderr.write(`shall: ${message}\n`);
    if (includeHelp) stderr.write("Run 'node scripts/shall.mjs --help' for usage.\n");
  }
  return code;
}

export async function runCli(
  argv = process.argv.slice(2),
  { env = process.env, stdout = process.stdout, stderr = process.stderr, repoRoot = REPO_ROOT, fetchImpl = fetch } = {},
) {
  const wantsJson = argv.includes('--json');
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, includeHelp: true });
  }

  if (parsed.version && !parsed.command) {
    stdout.write(`Shall Control Center operations CLI ${VERSION}\n`);
    return EXIT_CODES.ok;
  }
  if (parsed.help) {
    if (parsed.command === 'help') {
      const target = parsed.positionals[1];
      if (target && !KNOWN_COMMANDS.includes(target)) {
        return emitError(new CliError(EXIT_CODES.usage, `Unknown help topic: ${target}`), { wantsJson, stdout, stderr, includeHelp: true });
      }
      stdout.write(`${formatHelp(target)}\n`);
      return EXIT_CODES.ok;
    }
    stdout.write(`${formatHelp(parsed.command)}\n`);
    return EXIT_CODES.ok;
  }
  if (!parsed.command) {
    if (wantsJson) {
      stdout.write(`${JSON.stringify({ ok: false, command: null, code: EXIT_CODES.usage, error: 'missing command' })}\n`);
    } else {
      stderr.write('shall: missing command\n\n');
      stderr.write(`${GLOBAL_HELP}\n`);
    }
    return EXIT_CODES.usage;
  }
  if (parsed.command === 'help') {
    const target = parsed.positionals[1];
    stdout.write(`${formatHelp(target)}\n`);
    return EXIT_CODES.ok;
  }

  try {
    validateCommandFlags(parsed);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command, includeHelp: true });
  }

  let paths;
  let host;
  let port;
  try {
    paths = resolvePaths(env);
    host = resolveHost(parsed.host, env);
    port = resolvePort(parsed.port, env);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command, includeHelp: true });
  }

  let result;
  try {
    switch (parsed.command) {
      case 'status': {
        const status = await getRuntimeStatus({ paths, repoRoot, fetchImpl });
        result = statusResult(status);
        break;
      }
      case 'start': {
        result = await startRuntime({
          env, paths, repoRoot, port, host,
          timeoutMs: parsed.timeoutMs ?? DEFAULT_START_TIMEOUT_MS,
          cockpitAutostart: parsed.cockpitAutostart,
          fetchImpl,
        });
        break;
      }
      case 'stop': {
        result = await stopRuntime({
          env, paths, repoRoot,
          timeoutMs: parsed.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
          force: parsed.force,
          fetchImpl,
        });
        break;
      }
      case 'restart': {
        result = await restartRuntime({
          env, paths, repoRoot, port, host,
          startTimeoutMs: parsed.timeoutMs ?? DEFAULT_START_TIMEOUT_MS,
          stopTimeoutMs: parsed.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
          force: parsed.force,
          cockpitAutostart: parsed.cockpitAutostart,
          fetchImpl,
        });
        break;
      }
      case 'doctor': {
        result = await doctorRuntime({ env, paths, repoRoot, port, host, fetchImpl });
        break;
      }
      case 'logs': {
        result = readLogsRuntime({ env, paths, lines: parsed.lines ?? 50 });
        break;
      }
      default:
        throw new CliError(EXIT_CODES.usage, `Unknown command: ${parsed.command}`);
    }
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command });
  }

  if (parsed.json) {
    stdout.write(`${JSON.stringify(result.json)}\n`);
  } else if (result.text) {
    const stream = result.stream === 'stderr' ? stderr : stdout;
    stream.write(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
  }
  return result.code;
}

const INVOKED_DIRECTLY = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === SCRIPT_FILE;
  } catch {
    return false;
  }
})();

if (INVOKED_DIRECTLY) {
  runCli(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`shall: ${error?.message ?? String(error)}\n`);
      process.exitCode = EXIT_CODES.error;
    });
}
