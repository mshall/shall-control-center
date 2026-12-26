#!/usr/bin/env node
// Vanthor remote worker controller — a controller-side daemon (run on A) that
// drives Device B only over the existing SSH alias, with a durable checkpoint
// outside the repository.
//
// Safety rails:
//   * SSH alias only; BatchMode, strict host-key checking, no agent forwarding.
//   * No user-controlled text is interpolated into a remote shell command.
//     Probes/requests travel on stdin to a fixed argv (/usr/local/bin/node …).
//   * The compute-node token is read from a 0600 file, sent only in an HTTP
//     header from this controller after a successful SSH probe, and never
//     appears in argv, state, journal, evidence or log output.
//   * Remote writes stay under ~/vanthor/{worker,evidence/worker-jobs} (the
//     existing user-owned root); no sudo, no system-wide change.
//   * A failed probe never marks the compute node online; heartbeat success
//     is accepted only when lastHeartbeatAt actually advanced.
//
// Usage: see HELP below or docs/guides/REMOTE_WORKER.md.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_HEARTBEAT_TTL_MS,
  DEFAULT_JOB_MAX_ATTEMPTS,
  DEFAULT_MAX_CONNECTION_ATTEMPTS,
  DEFAULT_NODE_BIN,
  RemoteWorkerStateError,
  activeJobOf,
  applyHeartbeatResult,
  applyProbeResult,
  applyReconciliation,
  assertNoSecretMaterial,
  beginJobAttempt,
  beginConnectionRetryWindow,
  classifySshFailure,
  computeBackoffDelayMs,
  createRemoteWorkerState,
  expireHeartbeatIfStale,
  heartbeatDue,
  isConnectionExhausted,
  isOnline,
  normalizeIdentityReconcileReason,
  normalizeWorkloadSpec,
  queueJob,
  reconcileIdentityMismatch,
  recordJobFailed,
  recordJobInterrupted,
  sanitizeDetail,
  shouldReportNodeOffline,
  markNodeOfflineReported,
  summarizeState,
  validateRemoteWorkerState,
  validateRetryPolicy,
  workloadDigest,
} from '../../packages/shall-product/src/remoteWorkerState.js';
import { RemoteWorkerStore, defaultRemoteWorkerStateDir } from './vanthor-remote-worker-store.mjs';
import {
  DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS,
  DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS,
  DEFAULT_DAEMON_INTERVAL_MS,
  MIN_DAEMON_INTERVAL_MS,
  computeDaemonErrorBackoffMs,
  computeDaemonTickDelay,
  daemonHaltPath,
  isOperatorBlocked,
  readDaemonHalt,
  shouldOpenConnectionRetryWindow,
  writeDaemonHalt,
} from './vanthor-remote-worker-daemon.mjs';
import { DEFAULT_LOG_KEEP, DEFAULT_LOG_MAX_BYTES, createRotatingLogger } from './vanthor-remote-worker-log.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');
const RUNNER_PATH = path.join(HERE, 'vanthor-remote-job-runner.mjs');
const READER_SCHEMA = 'shall.remote-worker.job-request.v1';
const DEFAULT_NODE_NAME = 'vanthor-intel-worker';
const DEFAULT_API_URL = 'http://127.0.0.1:3996';
const DEFAULT_EVIDENCE_DIR = `reports/evidence/remote-worker-resilience-${new Date().toISOString().slice(0, 10)}`;

const SSH_OPTIONS = [
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ForwardAgent=no',
  '-o', 'IdentitiesOnly=yes',
  '-o', 'PasswordAuthentication=no',
  '-o', 'KbdInteractiveAuthentication=no',
  '-o', 'ConnectTimeout=15',
  '-o', 'ServerAliveInterval=15',
  '-o', 'ServerAliveCountMax=3',
];

const BOOLEAN_FLAGS = new Set(['help', 'json', 'once', 'heartbeat-only', 'ignore-daemon-halt']);

const HELP = `Vanthor remote worker controller (controller-side; SSH alias only)

Commands:
  init       --node-id <cn_id> --node-name <name> --ssh-host <alias>
             --expected-hostname <hostname> --expected-arch <x64|arm64>
             [--expected-os-version <v>] [--expected-node-version <v24.15.0>]
             [--state-dir <dir>] [--max-connection-attempts N]
  status     [--state-dir <dir>] [--json]
  probe      [--state-dir <dir>] [--probe-timeout-ms N]
  heartbeat  [--state-dir <dir>] [--api-url <url>] [--token-file <0600 file>]
  reconcile-identity --reason <operator reason> [--state-dir <dir>]
             (ONLY while connection.state is identity-mismatch: runs the same
              strict SSH host-key + pinned expectedDevice probe; clears the
              operator block only when every expected field matches, records
              the audited reason, and forces a NEW verified heartbeat. A
              failed probe or persisting mismatch leaves state.json untouched
              and records identity-reconcile-rejected; exit 3. A missing or
              too-short --reason is a usage error, exit 2.)
  run        --job-id <id> --idempotency-key <key> --commit <40-hex sha>
             --files a,b,c   OR   --workload-file <json>
             [--timeout-ms N] [--job-max-attempts N] [--evidence-dir <dir>]
             [--api-url <url>] [--token-file <0600 file>] [--poll-interval-ms N]
             [--max-polls N] [--deadline-ms N] [--max-wait-ms N]
  resume     [--evidence-dir <dir>] (reconcile + continue the active job)
  daemon     [--once] [--ticks N] [--heartbeat-only]
             [--daemon-interval-ms N] [--daemon-exhausted-cooldown-ms N]
             [--daemon-error-backoff-max-ms N] [--max-runtime-ms N]
             [--log-file <abs path>] [--log-max-bytes N] [--log-keep N]
             [--ignore-daemon-halt]
             (persistent maintenance/job loop; --heartbeat-only refreshes a
              due heartbeat and never advances a job; transient failures use
              bounded backoff and the loop exits 5 on corrupt state)

Common: [--state-dir <dir>] [--api-url <url>] [--token-file <0600 file>]
        [--remote-root ~/vanthor] [--json]

Exit codes: 0 ok; 2 usage; 3 connection/heartbeat unavailable; 4 job failed
            or retries exhausted; 5 corrupt state (fail closed); 6 error.

Service (user-level launchd, no sudo): see
  scripts/local/vanthor-remote-worker-service.mjs install|status|uninstall

The token is read from
  ~/Library/Application Support/shall-control-center-dev/compute-nodes/<node-name>.token
(mode 0600) unless --token-file is given. It is never printed or persisted.
`;

class UsageError extends Error {}
class RemoteTransportError extends Error {
  constructor(failure) {
    super(`remote transport failed: ${failure.kind} — ${sanitizeDetail(failure.detail ?? '', 200)}`);
    this.name = 'RemoteTransportError';
    this.failure = failure;
  }
}

// When the daemon runs with --log-file, log lines go to the size-rotating log
// sink instead of stderr (launchd would otherwise grow its capture file with no
// bound). The token never reaches a log: every line is sanitised here and again
// by the sink.
let activeLogSink = null;
function log(message) {
  const line = `[vanthor-remote-worker] ${new Date().toISOString()} ${sanitizeDetail(message, 600)}`;
  if (activeLogSink) activeLogSink.write(line);
  else process.stderr.write(`${line}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const q = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function camel(key) { return key.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()); }

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { opts._.push(arg); continue; }
    const eq = arg.indexOf('=');
    const raw = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const key = camel(raw);
    if (BOOLEAN_FLAGS.has(raw)) {
      opts[key] = eq >= 0 ? !['0', 'false', 'no'].includes(arg.slice(eq + 1).toLowerCase()) : true;
      continue;
    }
    let value;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value == null || value.startsWith('--')) throw new UsageError(`--${raw} needs a value`);
      i += 1;
    }
    opts[key] = value;
  }
  return opts;
}

function need(value, flag) {
  if (value == null || value === '') throw new UsageError(`${flag} is required`);
  return value;
}

function intOpt(opts, key, fallback) {
  const raw = opts[key];
  if (raw == null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new UsageError(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} must be an integer`);
  return value;
}

function numOpt(opts, key, fallback) {
  const raw = opts[key];
  if (raw == null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new UsageError(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} must be a number`);
  return value;
}

function expandLocal(value) {
  if (typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function resolveFromCwd(value) { return path.resolve(process.cwd(), value); }

function stateDirOf(opts) {
  if (opts.stateDir) return resolveFromCwd(opts.stateDir);
  return defaultRemoteWorkerStateDir(opts.nodeName ?? DEFAULT_NODE_NAME);
}

function storeOf(opts) { return new RemoteWorkerStore({ dir: stateDirOf(opts) }); }

function requireState(store) {
  const state = store.load();
  if (!state) throw new UsageError(`no remote-worker state at ${store.statePath}; run "init" first`);
  return state;
}

function apiUrlOf(opts) {
  return String(opts.apiUrl ?? process.env.SHALL_LOCAL_API_URL ?? DEFAULT_API_URL).replace(/\/+$/u, '');
}

function defaultTokenFile(nodeName) {
  return path.join(os.homedir(), 'Library', 'Application Support', 'shall-control-center-dev', 'compute-nodes', `${nodeName}.token`);
}

function readTokenFile(file) {
  const resolved = resolveFromCwd(expandLocal(file));
  const stat = fs.statSync(resolved);
  const mode = stat.mode & 0o777;
  if (mode !== 0o600) throw new Error(`token file ${resolved} has mode ${mode.toString(8)}; expected 600`);
  const token = fs.readFileSync(resolved, 'utf8').trim();
  if (!token) throw new Error('token file is empty');
  if (/\s/u.test(token)) throw new Error('token file contains whitespace; refusing malformed token');
  return { resolved, token };
}

function publicNode(node) {
  if (!node || typeof node !== 'object') return null;
  const keep = ['id', 'name', 'os', 'arch', 'cpuCores', 'memoryGb', 'availableStorageGb', 'networkHealth', 'status', 'workerAuthConfigured', 'workerTokenExpiresAt', 'lastHeartbeatAt', 'createdAt', 'updatedAt', 'maxConcurrentLeases', 'supportedTools'];
  const out = {};
  for (const key of keep) if (key in node) out[key] = node[key];
  return out;
}

// --- HTTP (loopback Dev API) -------------------------------------------------

async function apiRequest(apiUrl, method, pathname, { body, token = null, timeoutMs = 15000 } = {}) {
  const url = new URL(pathname.replace(/^\//u, ''), `${apiUrl}/`).toString();
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['x-compute-worker-token'] = token;
  try {
    const res = await fetch(url, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text };
  } catch (error) {
    return { status: null, json: null, text: '', error: sanitizeDetail(error?.message ?? 'fetch failed', 200) };
  }
}

async function heartbeatAttempt(state, opts) {
  const at = new Date().toISOString();
  const apiUrl = apiUrlOf(opts);
  let token;
  try {
    token = readTokenFile(opts.tokenFile ?? defaultTokenFile(state.nodeName)).token;
  } catch (error) {
    const r = applyHeartbeatResult(state, { at, httpStatus: null, node: null, error: { kind: 'token-unavailable', detail: sanitizeDetail(error.message) } });
    return { state: r.state, verified: false, httpStatus: null, node: null, previousHeartbeatAt: state.heartbeat.lastHeartbeatAt };
  }
  const previousHeartbeatAt = state.heartbeat.lastHeartbeatAt;
  const post = await apiRequest(apiUrl, 'POST', `/api/v1/compute/nodes/${encodeURIComponent(state.nodeId)}/heartbeat`, { body: { networkHealth: 'online' }, token });
  if (post.status !== 200) {
    const detail = post.status == null ? `api unreachable: ${post.error}` : `HTTP ${post.status}: ${post.json?.error ?? sanitizeDetail(post.text, 200)}`;
    const r = applyHeartbeatResult(state, { at, httpStatus: post.status, node: null, error: { kind: post.status == null ? 'api-unreachable' : 'http-error', detail: sanitizeDetail(detail) } });
    return { state: r.state, verified: false, httpStatus: post.status, node: null, previousHeartbeatAt };
  }
  const get = await apiRequest(apiUrl, 'GET', `/api/v1/compute/nodes/${encodeURIComponent(state.nodeId)}`);
  if (get.status !== 200) {
    const r = applyHeartbeatResult(state, { at, httpStatus: get.status, node: null, error: { kind: 'http-error', detail: `verified-read failed: HTTP ${get.status}` } });
    return { state: r.state, verified: false, httpStatus: get.status, node: null, previousHeartbeatAt };
  }
  const r = applyHeartbeatResult(state, { at, httpStatus: 200, node: get.json, error: null });
  return { state: r.state, verified: r.verified, httpStatus: 200, node: get.json, previousHeartbeatAt };
}

// --- SSH transport ------------------------------------------------------------

function sshExec(host, command, { input = null, timeoutMs = 30000, extraArgs = [] } = {}) {
  return new Promise((resolve) => {
    const args = [...SSH_OPTIONS, ...extraArgs, host, command];
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; const err = [];
    let timedOut = false; let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000).unref?.();
    }, timeoutMs);
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status: extra.status ?? null, signal: extra.signal ?? null, timedOut,
        errorCode: extra.errorCode ?? null,
        stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'),
      });
    };
    child.on('error', (error) => finish({ errorCode: error.code ?? 'spawn-error' }));
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('close', (status, signal) => finish({ status, signal }));
    if (input == null) child.stdin.end();
    else child.stdin.end(input);
  });
}

function sshSucceeded(result) { return !result.errorCode && !result.timedOut && result.status === 0; }

function classifySshResult(result) {
  return classifySshFailure({ stderr: result.stderr, stdout: result.stdout, timedOut: result.timedOut, exitCode: result.status, errorCode: result.errorCode });
}

const PROBE_SCRIPT = [
  "const os = require('node:os');",
  "const { execFileSync } = require('node:child_process');",
  'let osVersion = null;',
  "try { osVersion = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim(); } catch {}",
  "console.log(JSON.stringify({ schema: 'shall.remote-worker.probe.v1', hostname: os.hostname(), arch: os.arch(), platform: os.platform(), osVersion, nodeVersion: process.version, home: os.homedir() }));",
  '',
].join('\n');

async function probeRemote(state, opts = {}) {
  const result = await sshExec(state.sshHost, `${q(DEFAULT_NODE_BIN)} -`, { input: PROBE_SCRIPT, timeoutMs: numOpt(opts, 'probeTimeoutMs', 25000) });
  if (!sshSucceeded(result)) return { ok: false, failure: classifySshResult(result) };
  const lines = result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  let parsed = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { const candidate = JSON.parse(lines[i]); if (candidate && typeof candidate === 'object') { parsed = candidate; break; } } catch { /* keep looking */ }
  }
  if (!parsed || typeof parsed.hostname !== 'string' || typeof parsed.arch !== 'string' || typeof parsed.nodeVersion !== 'string') {
    return { ok: false, failure: { kind: 'remote', retryable: false, requiresOperator: false, detail: 'probe output was not the expected JSON' } };
  }
  if (typeof parsed.home !== 'string' || !parsed.home.startsWith('/')) {
    return { ok: false, failure: { kind: 'remote', retryable: false, requiresOperator: false, detail: 'probe did not report an absolute home directory' } };
  }
  return {
    ok: true,
    device: {
      hostname: parsed.hostname, arch: parsed.arch, platform: parsed.platform ?? null,
      osVersion: parsed.osVersion ?? null, nodeVersion: parsed.nodeVersion, home: parsed.home,
    },
  };
}

function expandRemotePath(logical, home) {
  if (logical === '~') return home;
  if (logical.startsWith('~/')) return `${home}/${logical.slice(2)}`;
  return logical;
}

function runnerPathFor(state) {
  const home = state.device?.home;
  if (typeof home !== 'string' || !home.startsWith('/') || /[\0\n]/u.test(home)) {
    throw new RemoteTransportError({ kind: 'remote', retryable: false, requiresOperator: false, detail: 'no verified device home directory; probe first' });
  }
  return `${expandRemotePath(state.remoteRoot, home)}/worker/vanthor-remote-job-runner.mjs`;
}

async function ensureRemoteRunner(state, opts) {
  const runnerPath = runnerPathFor(state);
  const runnerDir = path.posix.dirname(runnerPath);
  const localBytes = fs.readFileSync(RUNNER_PATH);
  const localSha = sha256Hex(localBytes);
  let installed = false;

  const existing = await sshExec(state.sshHost, `shasum -a 256 ${q(runnerPath)}`, { timeoutMs: 15000 });
  let remoteSha = null;
  if (sshSucceeded(existing)) {
    const token = existing.stdout.trim().split(/\s+/u)[0];
    if (/^[0-9a-f]{64}$/u.test(token)) remoteSha = token;
  } else if (!sshSucceeded(existing)) {
    // If ssh itself failed (not just "file missing"), surface the transport error.
    const cls = classifySshResult(existing);
    if (cls.kind !== 'remote') throw new RemoteTransportError(cls);
  }

  if (remoteSha !== localSha) {
    const mk = await sshExec(state.sshHost, `mkdir -p ${q(runnerDir)}`, { timeoutMs: 15000 });
    if (!sshSucceeded(mk)) throw new RemoteTransportError(classifySshResult(mk));
    const tmp = `${runnerPath}.upload-${Date.now()}`;
    const put = await sshExec(state.sshHost, `cat > ${q(tmp)}`, { input: localBytes, timeoutMs: 60000 });
    if (!sshSucceeded(put)) throw new RemoteTransportError(classifySshResult(put));
    const verify = await sshExec(state.sshHost, `shasum -a 256 ${q(tmp)}`, { timeoutMs: 15000 });
    const got = sshSucceeded(verify) ? verify.stdout.trim().split(/\s+/u)[0] : null;
    if (got !== localSha) throw new RemoteTransportError({ kind: 'remote', retryable: false, requiresOperator: false, detail: 'uploaded remote job runner digest mismatch' });
    const mv = await sshExec(state.sshHost, `mv -f ${q(tmp)} ${q(runnerPath)}`, { timeoutMs: 15000 });
    if (!sshSucceeded(mv)) throw new RemoteTransportError(classifySshResult(mv));
    remoteSha = localSha;
    installed = true;
  }

  const next = { ...state, runner: { path: runnerPath, sha256: localSha, installed, verifiedAt: new Date().toISOString() } };
  return { state: next, installed, sha256: localSha, path: runnerPath };
}

async function remoteRunnerCall(state, request, opts, timeoutMs = 30000) {
  const runnerPath = runnerPathFor(state);
  const result = await sshExec(state.sshHost, `${q(DEFAULT_NODE_BIN)} ${q(runnerPath)}`, { input: `${JSON.stringify(request)}\n`, timeoutMs });
  if (!sshSucceeded(result)) throw new RemoteTransportError(classifySshResult(result));
  const lines = result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  let parsed = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { const candidate = JSON.parse(lines[i]); if (candidate && typeof candidate.ok === 'boolean') { parsed = candidate; break; } } catch { /* keep looking */ }
  }
  if (!parsed) throw new RemoteTransportError({ kind: 'remote', retryable: false, requiresOperator: false, detail: 'remote job runner returned no JSON response' });
  if (parsed.ok !== true) {
    throw new RemoteTransportError({
      kind: 'remote', retryable: false, requiresOperator: false,
      detail: sanitizeDetail(`runner error ${parsed.error?.code ?? 'unknown'}: ${parsed.error?.message ?? ''}`),
    });
  }
  return parsed;
}

function remoteStatusRequest(state) {
  const job = activeJobOf(state);
  if (!job) throw new Error('no active job');
  return {
    schema: READER_SCHEMA, op: 'status', jobId: job.id, commit: job.commit,
    evidenceRoot: expandRemotePath(state.remoteRoot, state.device.home) + '/evidence/worker-jobs',
  };
}

async function remoteStatus(state, opts) {
  return remoteRunnerCall(state, remoteStatusRequest(state), opts, 30000);
}

async function remoteStart(state, opts) {
  const job = activeJobOf(state);
  const home = state.device?.home;
  if (!home) throw new RemoteTransportError({ kind: 'remote', retryable: false, requiresOperator: false, detail: 'no probed device home' });
  const request = {
    schema: READER_SCHEMA, op: 'start', jobId: job.id, commit: job.commit, idempotencyKey: job.idempotencyKey,
    sourceDir: expandRemotePath(job.remoteSourceDir, home),
    evidenceRoot: expandRemotePath(state.remoteRoot, home) + '/evidence/worker-jobs',
    workload: job.workload, attempt: job.attempts,
  };
  return remoteRunnerCall(state, request, opts, 30000);
}

// --- driver -------------------------------------------------------------------

/**
 * Maintenance-only loop: bring the controller to "connection online AND
 * heartbeat fresh". It never reads or drives a job, so the heartbeat-only
 * daemon tick can use it without running tests; driveActiveJob also calls it
 * before job work. Bounded by deadline, step budget, --max-wait-ms and
 * --max-heartbeat-failures.
 */
async function ensureOnlineMaintenance(state, store, opts, { forceMaintenance = false, heartbeatEvents = [] } = {}) {
  const rng = opts.rng ?? Math.random;
  const startedAtMs = Date.now();
  const deadlineMs = numOpt(opts, 'deadlineMs', 15 * 60 * 1000);
  const maxSteps = intOpt(opts, 'maxSteps', 400);
  const maxWaitMs = numOpt(opts, 'maxWaitMs', 90000);
  const maxHeartbeatFailures = intOpt(opts, 'maxHeartbeatFailures', 3);
  const reportOffline = opts.reportOffline !== 'false';
  let lastNode = null;
  let heartbeatFailures = 0;
  let force = forceMaintenance === true;

  const result = (ok) => ({ state, ok, exitCode: ok ? 0 : 3, lastNode });

  for (let step = 0; step < maxSteps; step += 1) {
    if (Date.now() - startedAtMs > deadlineMs) { log(`maintenance deadline ${deadlineMs}ms exceeded`); return result(false); }
    let at = new Date().toISOString();
    const expired = expireHeartbeatIfStale(state, { at });
    if (expired.expired) {
      state = expired.state;
      store.save(state, { event: 'heartbeat-expired', at });
      log('heartbeat TTL expired: connection demoted to offline');
    }

    const nowMs = Date.now();
    if (!force && isOnline(state, nowMs) && !heartbeatDue(state, nowMs)) return result(true);

    const c = state.connection;
    if (!isOnline(state, nowMs)) {
      if (['auth-failed', 'host-key-failed', 'identity-mismatch'].includes(c.state)) {
        log(`connection blocked (${c.state}); operator action required`);
        return result(false);
      }
      if (c.state === 'offline' && c.nextAttemptAt) {
        const wait = Date.parse(c.nextAttemptAt) - Date.now();
        if (wait > 0) {
          if (wait > maxWaitMs) { log(`next retry ${c.nextAttemptAt} is beyond --max-wait-ms`); return result(false); }
          log(`waiting ${wait}ms before reconnect probe (failure ${c.consecutiveFailures})`);
          await sleep(wait);
          continue;
        }
      } else if (c.state === 'offline' && c.nextAttemptAt === null && c.consecutiveFailures > 0) {
        log('connection attempts exhausted; not probing again in this window');
        return result(false);
      }
    }

    const probe = await probeRemote(state, opts);
    at = new Date().toISOString();
    state = probe.ok
      ? applyProbeResult(state, { at, ok: true, device: probe.device, rng })
      : applyProbeResult(state, { at, ok: false, failure: probe.failure, rng });
    // A transport-successful SSH probe is NOT an accepted identity. When the
    // observed device differs from any pinned expectedDevice field,
    // applyProbeResult leaves connection.state=identity-mismatch; that must
    // never be followed by a heartbeat POST. A heartbeat may only attest a
    // reachability AND identity check that actually passed.
    const accepted = probe.ok && state.connection.state === 'online';
    store.save(state, { event: accepted ? 'probe-online' : 'probe-failed', at });
    if (accepted) log('probe online');
    else if (probe.ok) log(`probe identity rejected: ${state.connection.lastFailure?.detail ?? 'identity mismatch'}`);
    else log(`probe failed: ${state.connection.lastFailure?.kind ?? 'unknown'}`);
    if (!accepted) {
      if (!probe.ok && reportOffline && shouldReportNodeOffline(state)) {
        // Only mark the node offline through the EXISTING heartbeat API, with
        // networkHealth=offline, after consecutive classified failures.
        try {
          const token = readTokenFile(opts.tokenFile ?? defaultTokenFile(state.nodeName)).token;
          const post = await apiRequest(apiUrlOf(opts), 'POST', `/api/v1/compute/nodes/${encodeURIComponent(state.nodeId)}/heartbeat`, { body: { networkHealth: 'offline' }, token });
          if (post.status === 200) {
            state = markNodeOfflineReported(state, { at: new Date().toISOString(), httpStatus: 200 });
            store.save(state, { event: 'node-reported-offline', at: new Date().toISOString() });
            log('compute node networkHealth reported offline via existing heartbeat API');
          }
        } catch { /* token unavailable: keep local offline state only */ }
      }
      continue;
    }

    const hb = await heartbeatAttempt(state, opts);
    state = hb.state;
    at = new Date().toISOString();
    store.save(state, { event: hb.verified ? 'heartbeat-verified' : 'heartbeat-failed', at });
    heartbeatEvents.push({
      at, verified: hb.verified, httpStatus: hb.httpStatus,
      previousHeartbeatAt: hb.previousHeartbeatAt ?? null,
      lastHeartbeatAt: hb.node?.lastHeartbeatAt ?? state.heartbeat.lastHeartbeatAt ?? null,
      networkHealth: hb.node?.networkHealth ?? null,
    });
    if (hb.node) lastNode = hb.node;
    log(hb.verified
      ? `heartbeat verified (${hb.previousHeartbeatAt ?? 'none'} -> ${hb.node?.lastHeartbeatAt})`
      : `heartbeat not verified (${state.heartbeat.lastError?.kind ?? 'unknown'})`);
    if (!hb.verified) {
      heartbeatFailures += 1;
      if (heartbeatFailures >= maxHeartbeatFailures) { log('heartbeat refresh failed repeatedly; stopping this tick'); return result(false); }
      const delay = Math.min(maxWaitMs, computeBackoffDelayMs(heartbeatFailures, state.retryPolicy, rng));
      await sleep(delay);
      continue;
    }
    heartbeatFailures = 0;
    force = false;
  }
  log(`maintenance step budget ${maxSteps} exhausted`);
  return result(false);
}

/** Heartbeat-only tick: refresh a due heartbeat, never touch a job. */
async function runHeartbeatOnlyTick(state, store, opts) {
  const heartbeatEvents = [];
  const m = await ensureOnlineMaintenance(state, store, opts, { forceMaintenance: false, heartbeatEvents });
  return { state: m.state, exitCode: m.ok ? 0 : 3, heartbeatEvents, lastNode: m.lastNode ?? null };
}

async function driveActiveJob(state, store, opts) {
  const rng = opts.rng ?? Math.random;
  const startedAtMs = Date.now();
  const deadlineMs = numOpt(opts, 'deadlineMs', 15 * 60 * 1000);
  const maxSteps = intOpt(opts, 'maxSteps', 400);
  const maxPolls = intOpt(opts, 'maxPolls', 160);
  const pollIntervalMs = intOpt(opts, 'pollIntervalMs', 500);
  const heartbeatEvents = [];
  let lastNode = null;
  let forceMaintenance = opts.forceMaintenance === true;

  const result = (exitCode) => ({ state, exitCode, heartbeatEvents, lastNode });

  for (let step = 0; step < maxSteps; step += 1) {
    if (Date.now() - startedAtMs > deadlineMs) { log(`deadline ${deadlineMs}ms exceeded`); return result(4); }
    const nowMs = Date.now();
    if (forceMaintenance || !isOnline(state, nowMs) || heartbeatDue(state, nowMs)) {
      const m = await ensureOnlineMaintenance(state, store, opts, { forceMaintenance, heartbeatEvents });
      state = m.state;
      if (m.lastNode) lastNode = m.lastNode;
      if (!m.ok) return result(m.exitCode);
      forceMaintenance = false;
      continue;
    }

    let at;
    let job = activeJobOf(state);
    if (!job) return result(0);
    if (job.status === 'completed') return result(0);
    if (job.status === 'failed') return result(4);

    const absorbTransport = (error) => {
      const failure = error instanceof RemoteTransportError
        ? error.failure
        : { kind: 'unknown', retryable: false, requiresOperator: false, detail: sanitizeDetail(error?.message ?? 'transport error') };
      const errorAt = new Date().toISOString();
      state = applyProbeResult(state, { at: errorAt, ok: false, failure, rng });
      store.save(state, { event: 'transport-failed', at: errorAt });
      log(`transport failed during job step: ${failure.kind}`);
    };

    if (job.status === 'offline' && job.needsReconciliation) {
      let observation;
      try {
        observation = await remoteStatus(state, opts);
      } catch (error) {
        if (error instanceof RemoteTransportError) { absorbTransport(error); continue; }
        throw error;
      }
      at = new Date().toISOString();
      let reconciliation;
      try {
        reconciliation = applyReconciliation(state, { at, observation });
      } catch (error) {
        state = recordJobFailed(state, { at, error: { kind: 'reconciliation-error', detail: sanitizeDetail(error.message) } });
        store.save(state, { event: 'reconcile-error', at });
        log(`reconcile refused: ${error.message}`);
        return result(4);
      }
      state = reconciliation.state;
      store.save(state, { event: `reconcile-${reconciliation.action}`, at });
      log(`reconcile: ${reconciliation.action} -> ${state.status}`);
      continue;
    }

    if (job.status === 'queued' || (job.status === 'offline' && !job.needsReconciliation)) {
      at = new Date().toISOString();
      try {
        state = beginJobAttempt(state, { at });
      } catch (error) {
        if (error instanceof RemoteWorkerStateError && error.code === 'attempts-exhausted') {
          state = recordJobFailed(state, { at, error: { kind: 'attempts-exhausted', detail: error.message } });
          store.save(state, { event: 'job-exhausted', at });
          log('job attempts exhausted');
          return result(4);
        }
        throw error;
      }
      store.save(state, { event: 'job-attempt-started', at });
      const started = activeJobOf(state);
      log(`job ${started.id} attempt ${started.attempts}/${started.maxAttempts} started`);
      continue;
    }

    if (job.status === 'running') {
      let ensured;
      try {
        ensured = await ensureRemoteRunner(state, opts);
      } catch (error) {
        if (error instanceof RemoteTransportError) { absorbTransport(error); continue; }
        throw error;
      }
      if (ensured.installed || state.runner?.sha256 !== ensured.sha256 || state.runner?.path !== ensured.path) {
        state = ensured.state;
        at = new Date().toISOString();
        store.save(state, { event: 'runner-verified', at });
        log(`remote runner ${ensured.installed ? 'installed' : 'verified'} (sha256 ${ensured.sha256.slice(0, 12)}…)`);
      }

      let started;
      try {
        started = await remoteStart(state, opts);
      } catch (error) {
        if (error instanceof RemoteTransportError) { absorbTransport(error); continue; }
        throw error;
      }
      log(`remote start: ${started.state}${started.adopted ? ' (adopted existing result)' : started.resumed ? ' (resumed live pid)' : ''}`);

      if (started.state !== 'running') {
        let observation;
        try {
          observation = await remoteStatus(state, opts);
        } catch (error) {
          if (error instanceof RemoteTransportError) { absorbTransport(error); continue; }
          throw error;
        }
        at = new Date().toISOString();
        let reconciliation;
        try {
          reconciliation = applyReconciliation(state, { at, observation });
        } catch (error) {
          state = recordJobFailed(state, { at, error: { kind: 'reconciliation-error', detail: sanitizeDetail(error.message) } });
          store.save(state, { event: 'reconcile-error', at });
          log(`reconcile refused: ${error.message}`);
          return result(4);
        }
        state = reconciliation.state;
        store.save(state, { event: `reconcile-${reconciliation.action}`, at });
        log(`reconcile: ${reconciliation.action} -> ${state.status}`);
        continue;
      }

      let terminal = false;
      for (let polls = 0; polls < maxPolls; polls += 1) {
        await sleep(pollIntervalMs);
        let observation;
        try {
          observation = await remoteStatus(state, opts);
        } catch (error) {
          if (error instanceof RemoteTransportError) { absorbTransport(error); terminal = true; break; }
          throw error;
        }
        if (observation.state === 'running' && observation.pidAlive === true) continue;
        at = new Date().toISOString();
        let reconciliation;
        try {
          reconciliation = applyReconciliation(state, { at, observation });
        } catch (error) {
          state = recordJobFailed(state, { at, error: { kind: 'reconciliation-error', detail: sanitizeDetail(error.message) } });
          store.save(state, { event: 'reconcile-error', at });
          log(`reconcile refused: ${error.message}`);
          return result(4);
        }
        state = reconciliation.state;
        store.save(state, { event: `reconcile-${reconciliation.action}`, at });
        log(`remote observation: ${reconciliation.action} -> ${state.status}`);
        terminal = true;
        break;
      }
      if (!terminal) {
        at = new Date().toISOString();
        state = recordJobInterrupted(state, { at, failure: { kind: 'timeout', detail: 'local poll window elapsed while remote job still reported running' } });
        store.save(state, { event: 'poll-window-elapsed', at });
        log('local poll window elapsed; will reconcile and resume');
      }
      continue;
    }

    log(`unhandled job status ${job.status}`);
    return result(4);
  }
  log(`step budget ${maxSteps} exhausted`);
  return result(4);
}

// --- state lock ---------------------------------------------------------------

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

class LockBusyError extends Error {
  constructor(message, holderPid = null) {
    super(message);
    this.name = 'LockBusyError';
    this.code = 'controller-lock-busy';
    this.holderPid = holderPid;
  }
}

function tryAcquireLockFile(lockPath) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try { fs.writeFileSync(fd, `${process.pid}\n`); } finally { fs.closeSync(fd); }
      return { acquired: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let holder = NaN;
      try { holder = Number(fs.readFileSync(lockPath, 'utf8').trim()); } catch { holder = NaN; }
      if (pidAlive(holder)) return { acquired: false, holderPid: holder };
      try { fs.unlinkSync(lockPath); } catch { /* raced */ }
    }
  }
  return { acquired: false, holderPid: null };
}

/**
 * File lock helper. `controller.lock` guards state mutations: one-shot
 * commands wait a bounded time (operator command vs. a short daemon tick),
 * while the daemon's own tick never waits. `daemon.lock` is held for the whole
 * lifetime of a persistent daemon so a second daemon instance refuses to start;
 * it is a separate file, so operator `run`/`resume`/`probe` still work while
 * the service is alive (they only need the short-lived controller lock).
 */
async function withLockFile(store, lockName, fn, { waitMs = 0, pollMs = 100 } = {}) {
  store.ensureDir();
  const lockPath = path.join(store.dir, lockName);
  const deadline = Date.now() + Math.max(0, waitMs);
  while (true) {
    const attempt = tryAcquireLockFile(lockPath);
    if (attempt.acquired) break;
    if (Date.now() >= deadline) {
      throw new LockBusyError(`another controller (pid ${attempt.holderPid ?? 'unknown'}) holds ${lockPath}`, attempt.holderPid);
    }
    await sleep(pollMs);
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  }
}

async function withControllerLock(store, fn, options = {}) {
  return withLockFile(store, 'controller.lock', fn, options);
}

async function withDaemonLock(store, fn) {
  return withLockFile(store, 'daemon.lock', fn, { waitMs: 0 });
}

// --- evidence -----------------------------------------------------------------

function writeRunEvidence(state, store, opts, extra = {}) {
  if (!opts.evidenceDir) return null;
  const dir = resolveFromCwd(opts.evidenceDir);
  fs.mkdirSync(dir, { recursive: true });
  const job = activeJobOf(state);
  const doc = {
    schema: 'shall.remote-worker.run-evidence.v1',
    recordedAt: new Date().toISOString(),
    nodeId: state.nodeId, nodeName: state.nodeName, sshHost: state.sshHost,
    jobId: job?.id ?? null,
    commit: job?.commit ?? null,
    status: state.status,
    exitCode: extra.exitCode ?? null,
    expectedDevice: state.expectedDevice,
    device: state.device,
    connection: state.connection,
    heartbeat: state.heartbeat,
    heartbeatEvents: extra.heartbeatEvents ?? [],
    runner: state.runner ?? null,
    job: job ? {
      id: job.id, idempotencyKey: job.idempotencyKey, commit: job.commit, status: job.status,
      attempts: job.attempts, maxAttempts: job.maxAttempts,
      workload: job.workload, workloadDigest: job.workloadDigest,
      createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
      reconciliation: job.reconciliation, marker: job.marker, needsReconciliation: job.needsReconciliation,
      lastError: job.lastError, result: job.result, evidenceRef: job.evidenceRef,
    } : null,
    nodeAtEnd: extra.nodeAfter ? publicNode(extra.nodeAfter) : null,
    journalEntries: store.readJournal().length,
  };
  assertNoSecretMaterial(doc);
  fs.writeFileSync(path.join(dir, 'run-summary.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o644 });
  fs.writeFileSync(path.join(dir, 'state-snapshot.json'), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
  if (fs.existsSync(store.journalPath)) fs.copyFileSync(store.journalPath, path.join(dir, 'journal.ndjson'));
  return dir;
}

// --- commands -----------------------------------------------------------------

function printState(state, opts) {
  process.stdout.write(`${JSON.stringify(summarizeState(state), null, 2)}\n`);
}

async function cmdInit(opts) {
  const state = createRemoteWorkerState({
    nodeId: need(opts.nodeId, '--node-id'),
    nodeName: need(opts.nodeName, '--node-name'),
    sshHost: need(opts.sshHost, '--ssh-host'),
    remoteRoot: opts.remoteRoot ?? '~/vanthor',
    expectedDevice: {
      hostname: need(opts.expectedHostname, '--expected-hostname'),
      arch: need(opts.expectedArch, '--expected-arch'),
      ...(opts.expectedOsVersion ? { osVersion: opts.expectedOsVersion } : {}),
      ...(opts.expectedNodeVersion ? { nodeVersion: opts.expectedNodeVersion } : {}),
    },
    now: new Date().toISOString(),
    heartbeatTtlMs: intOpt(opts, 'heartbeatTtlMs', DEFAULT_HEARTBEAT_TTL_MS),
    heartbeatIntervalMs: intOpt(opts, 'heartbeatIntervalMs', DEFAULT_HEARTBEAT_INTERVAL_MS),
    maxConnectionAttempts: intOpt(opts, 'maxConnectionAttempts', DEFAULT_MAX_CONNECTION_ATTEMPTS),
    maxJobAttempts: intOpt(opts, 'maxJobAttempts', DEFAULT_JOB_MAX_ATTEMPTS),
    retryPolicy: validateRetryPolicy({
      ...(opts.backoffBaseMs ? { baseMs: intOpt(opts, 'backoffBaseMs', 1000) } : {}),
      ...(opts.backoffMaxMs ? { maxMs: intOpt(opts, 'backoffMaxMs', 60000) } : {}),
      ...(opts.jitterRatio ? { jitterRatio: numOpt(opts, 'jitterRatio', 0.25) } : {}),
    }),
  });
  const store = storeOf(opts);
  const { state: saved, created } = store.init(state);
  printState(saved, opts);
  log(created ? `initialized state at ${store.statePath}` : 'state already existed; verified identity and returned it');
  return 0;
}

function cmdStatus(opts) {
  const store = storeOf(opts);
  if (!store.exists()) {
    process.stdout.write(`${JSON.stringify({ exists: false, statePath: store.statePath })}\n`);
    return 0;
  }
  const state = store.load();
  printState(state, opts);
  return 0;
}

async function cmdProbe(opts) {
  const store = storeOf(opts);
  return withControllerLock(store, async () => {
    let state = requireState(store);
    const probe = await probeRemote(state, opts);
    const at = new Date().toISOString();
    state = probe.ok
      ? applyProbeResult(state, { at, ok: true, device: probe.device })
      : applyProbeResult(state, { at, ok: false, failure: probe.failure });
    const accepted = probe.ok && state.connection.state === 'online';
    store.save(state, { event: accepted ? 'probe-online' : 'probe-failed', at });
    printState(state, opts);
    return accepted ? 0 : 3;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 15000) });
}

async function cmdHeartbeat(opts) {
  const store = storeOf(opts);
  return withControllerLock(store, async () => {
    let state = requireState(store);
    // Always attest reachability with a fresh probe before touching the API.
    const probe = await probeRemote(state, opts);
    let at = new Date().toISOString();
    state = probe.ok
      ? applyProbeResult(state, { at, ok: true, device: probe.device })
      : applyProbeResult(state, { at, ok: false, failure: probe.failure });
    const accepted = probe.ok && state.connection.state === 'online';
    store.save(state, { event: accepted ? 'probe-online' : 'probe-failed', at });
    if (!accepted) {
      printState(state, opts);
      log(probe.ok
        ? `probe identity rejected: ${state.connection.lastFailure?.detail ?? 'identity mismatch'}`
        : `probe failed: ${state.connection.lastFailure?.kind ?? 'unknown'}`);
      return 3;
    }
    const hb = await heartbeatAttempt(state, opts);
    state = hb.state;
    at = new Date().toISOString();
    store.save(state, { event: hb.verified ? 'heartbeat-verified' : 'heartbeat-failed', at });
    printState(state, opts);
    return hb.verified ? 0 : 3;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 15000) });
}

/**
 * Explicit operator reconciliation for an identity-mismatch block.
 *
 * The operator can only supply the audit reason. The observation comes from
 * the same strict SSH probe (BatchMode, StrictHostKeyChecking=yes, no agent
 * forwarding, pinned remote node binary) and is checked by the same pinned
 * expectedDevice comparison as every other probe. The block is cleared ONLY
 * when every expected field matches; a host-key/auth/network failure or a
 * persisting identity mismatch leaves state.json byte-identical (journal-only
 * audit line) and exits 3. Heartbeat is marked stale; the normal daemon
 * maintenance path then has to pass its own fresh probe + verified heartbeat.
 */
async function cmdReconcileIdentity(opts) {
  const store = storeOf(opts);
  let reason;
  try {
    reason = normalizeIdentityReconcileReason(need(opts.reason, '--reason'));
  } catch (error) {
    if (error instanceof RemoteWorkerStateError) throw new UsageError(error.message);
    throw error;
  }
  return withControllerLock(store, async () => {
    const state = requireState(store);
    if (state.connection.state !== 'identity-mismatch') {
      throw new RemoteWorkerStateError('invalid-transition', `reconcile-identity refused: connection.state is ${state.connection.state}, not identity-mismatch`);
    }
    const probe = await probeRemote(state, opts);
    const at = new Date().toISOString();
    if (!probe.ok) {
      const detail = `reconcile-identity rejected: probe failed (${probe.failure.kind}): ${probe.failure.detail ?? ''}; operator reason: ${reason}`;
      store.appendJournal(state, { event: 'identity-reconcile-rejected', at, detail });
      log(`identity reconciliation rejected: probe failed (${probe.failure.kind}); operator block retained; state unchanged`);
      printState(state, opts);
      return 3;
    }
    let outcome;
    try {
      outcome = reconcileIdentityMismatch(state, { at, reason, device: probe.device });
    } catch (error) {
      if (error instanceof RemoteWorkerStateError && error.code === 'invalid-input') throw new UsageError(error.message);
      throw error;
    }
    if (!outcome.ok) {
      const detail = `reconcile-identity rejected: identity mismatch persists: ${outcome.mismatches.join('; ')}; operator reason: ${reason}`;
      store.appendJournal(state, { event: 'identity-reconcile-rejected', at, detail });
      log(`identity reconciliation rejected: ${outcome.mismatches.join('; ')}; operator block retained; state unchanged`);
      printState(state, opts);
      return 3;
    }
    const auditDetail = `operator reason: ${outcome.reason}; observed hostname ${probe.device.hostname} arch ${probe.device.arch} osVersion ${probe.device.osVersion ?? 'null'} nodeVersion ${probe.device.nodeVersion}; previous failure: ${state.connection.lastFailure?.kind ?? 'none'} at ${state.connection.lastFailure?.at ?? 'unknown'}`;
    store.save(outcome.state, { event: 'identity-reconciled', at, detail: auditDetail });
    log(`identity reconciled: identity-mismatch -> online (observed hostname ${probe.device.hostname}); heartbeat marked stale pending normal verified refresh`);
    printState(outcome.state, opts);
    return 0;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 15000) });
}

function workloadFromOpts(opts) {
  if (opts.workloadFile) {
    const raw = JSON.parse(fs.readFileSync(resolveFromCwd(opts.workloadFile), 'utf8'));
    return raw.workload ?? raw;
  }
  const files = String(opts.files ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (files.length === 0) throw new UsageError('--files a,b,c or --workload-file is required');
  return {
    kind: 'node-test-files',
    files,
    ...(opts.timeoutMs ? { timeoutMs: intOpt(opts, 'timeoutMs', 120000) } : {}),
  };
}

async function finalNodeSnapshot(state, opts) {
  const res = await apiRequest(apiUrlOf(opts), 'GET', `/api/v1/compute/nodes/${encodeURIComponent(state.nodeId)}`);
  return res.status === 200 ? res.json : null;
}

/** Record the local evidence ref on the job, validate and persist it. */
function attachEvidenceRef(state, store, opts) {
  if (!opts.evidenceDir) return state;
  const job = activeJobOf(state);
  if (!job) return state;
  const rel = path.relative(REPO_ROOT, path.join(resolveFromCwd(opts.evidenceDir), 'run-summary.json')).split(path.sep).join('/');
  if (job.evidenceRef === rel) return state;
  const at = new Date().toISOString();
  const next = JSON.parse(JSON.stringify(state));
  const target = next.jobs.find((candidate) => candidate.id === job.id);
  target.evidenceRef = rel;
  target.updatedAt = at;
  next.updatedAt = at;
  validateRemoteWorkerState(next);
  store.save(next, { event: 'evidence-recorded', at });
  return next;
}

async function cmdRun(opts) {
  const store = storeOf(opts);
  const jobId = need(opts.jobId, '--job-id');
  const idempotencyKey = opts.idempotencyKey ?? jobId;
  const commit = need(opts.commit, '--commit');
  const workload = normalizeWorkloadSpec(workloadFromOpts(opts));
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new UsageError('--commit must be a full 40-hex commit SHA');
  const maxAttempts = intOpt(opts, 'jobMaxAttempts', undefined) ?? DEFAULT_JOB_MAX_ATTEMPTS;

  return withControllerLock(store, async () => {
    let state = requireState(store);
    const beforeJob = state.jobs.find((job) => job.id === jobId);
    state = queueJob(state, { id: jobId, idempotencyKey, commit, workload, at: new Date().toISOString(), maxAttempts });
    const afterJob = state.jobs.find((job) => job.id === jobId);
    const duplicate = Boolean(beforeJob) && beforeJob.status === afterJob.status
      && beforeJob.attempts === afterJob.attempts && beforeJob.updatedAt === afterJob.updatedAt;
    if (!beforeJob) store.save(state, { event: 'job-queued', at: new Date().toISOString() });
    else log(`idempotent re-invoke: job ${jobId} already recorded (${afterJob.status}); no new job queued`);

    const driven = await driveActiveJob(state, store, { ...opts, forceMaintenance: true });
    state = driven.state;
    state = attachEvidenceRef(state, store, opts);
    const nodeAfter = await finalNodeSnapshot(state, opts);
    const dir = writeRunEvidence(state, store, opts, { exitCode: driven.exitCode, heartbeatEvents: driven.heartbeatEvents, nodeAfter });
    const job = activeJobOf(state);
    const ranNewAttempt = !beforeJob || (job?.attempts ?? 0) > beforeJob.attempts;
    process.stdout.write(`${JSON.stringify({
      ...summarizeState(state),
      ranNewAttempt,
      duplicateInvoke: Boolean(beforeJob),
      exitCode: driven.exitCode,
      heartbeatEvents: driven.heartbeatEvents,
      nodeAtEnd: publicNode(nodeAfter),
      evidenceDir: dir,
    }, null, 2)}\n`);
    return driven.exitCode;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 30000) });
}

async function cmdResume(opts) {
  const store = storeOf(opts);
  return withControllerLock(store, async () => {
    let state = requireState(store);
    const job = activeJobOf(state);
    if (!job) { log('no active job to resume'); printState(state, opts); return 0; }
    if (job.status === 'completed') { log(`job ${job.id} already completed; nothing to do`); printState(state, opts); return 0; }
    if (job.status === 'failed') { log(`job ${job.id} already failed; nothing to resume`); printState(state, opts); return 4; }
    const driven = await driveActiveJob(state, store, opts);
    state = driven.state;
    state = attachEvidenceRef(state, store, opts);
    const nodeAfter = await finalNodeSnapshot(state, opts);
    const dir = writeRunEvidence(state, store, opts, { exitCode: driven.exitCode, heartbeatEvents: driven.heartbeatEvents, nodeAfter });
    process.stdout.write(`${JSON.stringify({ ...summarizeState(state), exitCode: driven.exitCode, heartbeatEvents: driven.heartbeatEvents, nodeAtEnd: publicNode(nodeAfter), evidenceDir: dir }, null, 2)}\n`);
    return driven.exitCode;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 30000) });
}

function daemonLogSinkFromOpts(opts) {
  if (!opts.logFile) return null;
  const filePath = resolveFromCwd(expandLocal(String(opts.logFile)));
  if (!path.isAbsolute(filePath)) throw new UsageError('--log-file must resolve to an absolute path');
  try {
    return createRotatingLogger({
      filePath,
      maxBytes: intOpt(opts, 'logMaxBytes', DEFAULT_LOG_MAX_BYTES),
      keep: intOpt(opts, 'logKeep', DEFAULT_LOG_KEEP),
    });
  } catch (error) {
    throw new UsageError(`cannot use --log-file: ${error.message}`);
  }
}

async function runDaemonOnce(store, opts, { heartbeatOnly }) {
  return withControllerLock(store, async () => {
    let state = requireState(store);
    const outcome = heartbeatOnly
      ? await runHeartbeatOnlyTick(state, store, opts)
      : await driveActiveJob(state, store, opts);
    state = outcome.state;
    log(`daemon tick 1 (once${heartbeatOnly ? ', heartbeat-only' : ''}): status ${state.status}; heartbeat ${state.heartbeat.state}; connection ${state.connection.state}`);
    process.stdout.write(`${JSON.stringify(summarizeState(state), null, 2)}\n`);
    return outcome.exitCode;
  }, { waitMs: intOpt(opts, 'lockWaitMs', 15000) });
}

/**
 * Persistent daemon loop.
 *
 * Locks: `daemon.lock` for the whole lifetime (single instance) and
 * `controller.lock` only while a tick loads/mutates/saves state. Operator
 * commands (`run`, `resume`, `probe`, `heartbeat`) therefore still work while
 * the service is alive; a tick that collides with one is skipped.
 *
 * Failure policy: transient probe/heartbeat failures use the persisted
 * bounded backoff; after `maxConnectionAttempts` the loop waits
 * `--daemon-exhausted-cooldown-ms` and opens a fresh retry window (so an
 * offline device is eventually re-probed, without a tight loop); heartbeat /
 * API failures back off exponentially to `--daemon-error-backoff-max-ms`.
 * Operator-blocked states (auth/host-key/identity) exit 3 and launchd's
 * KeepAlive restarts after ThrottleInterval. Corrupt state is fatal: halt
 * sentinel + exit 5, bytes untouched. SIGTERM/SIGINT stop gracefully.
 */
async function runDaemonLoop(store, opts, { heartbeatOnly, interval }) {
  const ticks = intOpt(opts, 'ticks', Infinity);
  if (!(ticks === Infinity || (Number.isInteger(ticks) && ticks >= 1))) throw new UsageError('--ticks must be a positive integer');
  const cooldownMs = intOpt(opts, 'daemonExhaustedCooldownMs', DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS);
  const maxErrorBackoffMs = intOpt(opts, 'daemonErrorBackoffMaxMs', DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS);
  const maxRuntimeMs = intOpt(opts, 'maxRuntimeMs', 0);
  const rng = opts.rng ?? Math.random;
  if (!Number.isInteger(cooldownMs) || cooldownMs < 0) throw new UsageError('--daemon-exhausted-cooldown-ms must be a non-negative integer');
  if (!Number.isInteger(maxErrorBackoffMs) || maxErrorBackoffMs < interval) throw new UsageError('--daemon-error-backoff-max-ms must be an integer >= --daemon-interval-ms');
  if (!Number.isInteger(maxRuntimeMs) || maxRuntimeMs < 0) throw new UsageError('--max-runtime-ms must be a non-negative integer');

  return withDaemonLock(store, async () => {
    const halt = readDaemonHalt(store.dir);
    if (halt && opts.ignoreDaemonHalt !== true) {
      log(`daemon halted (${halt.reason ?? 'unknown'}${halt.at ? ` at ${halt.at}` : ''}); repair state and clear ${daemonHaltPath(store.dir)} (service clear-halt / install)`);
      return 0;
    }

    const startedAt = Date.now();
    let tick = 0;
    let lastExitCode = 0;
    let errorStreak = 0;
    let state = null;
    let stopRequested = false;
    let stopSignal = null;
    let wake = null;

    const onSignal = (signal) => {
      stopRequested = true;
      stopSignal = signal;
      if (wake) wake();
    };
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);

    const stoppableSleep = (ms) => new Promise((resolve) => {
      if (stopRequested) return resolve('signal');
      const timer = setTimeout(() => { wake = null; resolve('timer'); }, Math.max(0, ms));
      wake = () => { clearTimeout(timer); wake = null; resolve('signal'); };
    });

    try {
      while (!stopRequested && tick < ticks) {
        if (maxRuntimeMs > 0 && Date.now() - startedAt >= maxRuntimeMs) break;
        tick += 1;

        let outcome = null;
        let tickError = null;
        try {
          outcome = await withControllerLock(store, async () => {
            let current = requireState(store);
            if (isConnectionExhausted(current) && shouldOpenConnectionRetryWindow(current, Date.now(), cooldownMs)) {
              const at = new Date().toISOString();
              current = beginConnectionRetryWindow(current, { at });
              store.save(current, { event: 'connection-retry-window', at });
              log(`connection retry window reopened after ${cooldownMs}ms cooldown (failure counter reset)`);
            }
            return heartbeatOnly
              ? await runHeartbeatOnlyTick(current, store, opts)
              : await driveActiveJob(current, store, opts);
          }, { waitMs: 0 });
        } catch (error) {
          if (error instanceof RemoteWorkerStateError && (error.code === 'corrupt-state' || error.code === 'secret-material')) {
            try {
              writeDaemonHalt(store.dir, { reason: error.code, message: error.message, at: new Date().toISOString(), pid: process.pid });
            } catch { /* exit 5 below is still fail-closed; the state bytes were not touched */ }
            log(`daemon stopping: ${error.code}; state left untouched; halt marker written for operator`);
            throw error;
          }
          if (error instanceof UsageError) throw error;
          if (error instanceof LockBusyError) {
            log(`daemon tick ${tick} skipped: another controller is using the state lock`);
          } else {
            tickError = error;
          }
        }

        if (tickError) {
          errorStreak += 1;
          lastExitCode = 6;
          log(`daemon tick ${tick} error: ${sanitizeDetail(tickError?.message ?? String(tickError), 300)}`);
          const delayMs = computeDaemonErrorBackoffMs(errorStreak, {
            intervalMs: interval, maxErrorBackoffMs, retryPolicy: state?.retryPolicy, rng,
          });
          log(`daemon sleeping ${delayMs}ms after error (streak ${errorStreak})`);
          if (tick < ticks && !stopRequested) await stoppableSleep(delayMs);
          continue;
        }

        if (!outcome) {
          // Controller lock busy: a skipped tick changes nothing.
          errorStreak = 0;
          lastExitCode = 0;
          if (tick < ticks && !stopRequested) await stoppableSleep(interval);
          continue;
        }

        state = outcome.state;
        lastExitCode = outcome.exitCode;
        if (lastExitCode === 0) errorStreak = 0;
        else if (lastExitCode === 3) errorStreak += 1;

        log(`daemon tick ${tick}: status ${state.status}; heartbeat ${state.heartbeat.state}; connection ${state.connection.state}; exit ${lastExitCode}`);

        if (isOperatorBlocked(state)) {
          log(`daemon stopping: connection blocked (${state.connection.state}); operator action required`);
          process.stdout.write(`${JSON.stringify(summarizeState(state), null, 2)}\n`);
          return 3;
        }

        if (tick >= ticks) break;
        const delay = computeDaemonTickDelay({
          state, exitCode: lastExitCode, nowMs: Date.now(), intervalMs: interval,
          errorStreak, cooldownMs, maxErrorBackoffMs, retryPolicy: state.retryPolicy, rng,
        });
        log(`daemon sleeping ${delay.delayMs}ms (${delay.reason})`);
        if (delay.delayMs > 0) await stoppableSleep(delay.delayMs);
      }
    } finally {
      process.removeListener('SIGTERM', onSignal);
      process.removeListener('SIGINT', onSignal);
    }

    if (stopRequested) log(`daemon stopped by ${stopSignal}; releasing daemon lock`);
    // Re-read the authoritative checkpoint for the final summary: an operator
    // command may have advanced it while this daemon was sleeping between ticks.
    try { const latest = store.load(); if (latest) state = latest; } catch { /* keep last in-memory state */ }
    if (state) process.stdout.write(`${JSON.stringify(summarizeState(state), null, 2)}\n`);
    return stopRequested ? 0 : lastExitCode;
  });
}

async function cmdDaemon(opts) {
  const store = storeOf(opts);
  const once = Boolean(opts.once);
  const heartbeatOnly = opts.heartbeatOnly === true;
  const interval = intOpt(opts, 'daemonIntervalMs', DEFAULT_DAEMON_INTERVAL_MS);
  if (!Number.isInteger(interval) || interval < MIN_DAEMON_INTERVAL_MS) {
    throw new UsageError(`--daemon-interval-ms must be an integer >= ${MIN_DAEMON_INTERVAL_MS}`);
  }
  const logger = daemonLogSinkFromOpts(opts);
  const previousSink = activeLogSink;
  if (logger) activeLogSink = logger;
  try {
    if (once) return await runDaemonOnce(store, opts, { heartbeatOnly });
    return await runDaemonLoop(store, opts, { heartbeatOnly, interval });
  } finally {
    activeLogSink = previousSink;
    if (logger) logger.close();
  }
}

// --- entry --------------------------------------------------------------------

async function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) { process.stderr.write(`${error.message}\n`); return 2; }
  if (opts.help || opts._.length === 0) { process.stdout.write(opts.help ? HELP : `${HELP}\n`); return opts.help ? 0 : 2; }
  const command = opts._[0];
  try {
    switch (command) {
      case 'init': return await cmdInit(opts);
      case 'status': return cmdStatus(opts);
      case 'probe': return await cmdProbe(opts);
      case 'heartbeat': return await cmdHeartbeat(opts);
      case 'reconcile-identity': return await cmdReconcileIdentity(opts);
      case 'run': return await cmdRun(opts);
      case 'resume': return await cmdResume(opts);
      case 'daemon': return await cmdDaemon(opts);
      default: throw new UsageError(`unknown command: ${command}`);
    }
  } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 2; }
    if (error instanceof RemoteWorkerStateError) {
      process.stderr.write(`[${error.code}] ${error.message}\n`);
      return error.code === 'corrupt-state' || error.code === 'secret-material' ? 5 : 6;
    }
    process.stderr.write(`error: ${sanitizeDetail(error?.message ?? String(error), 600)}\n`);
    return 6;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code)).catch((error) => {
    process.stderr.write(`fatal: ${sanitizeDetail(error?.message ?? String(error), 600)}\n`);
    process.exit(6);
  });
}
