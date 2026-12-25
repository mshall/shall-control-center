// Persistent-daemon policy helpers for the controller-side remote worker.
//
// Pure scheduling / classification helpers (no timers, no SSH, no network)
// plus the tiny filesystem helpers for the launchd halt sentinel. The CLI
// (vanthor-remote-worker.mjs) owns the actual loop, signals and locks; these
// helpers keep its decisions unit-testable.
//
// Policy in one line: a transient failure never tight-loops. Connection
// retries use the persisted bounded exponential backoff in state.json; after
// `maxConnectionAttempts` the daemon waits a bounded cooldown and then opens a
// fresh retry window; heartbeat/API failures back off exponentially from the
// daemon interval up to `maxErrorBackoffMs`. State corruption is fatal: the
// daemon records a halt sentinel, leaves the bytes untouched and exits 5.

import fs from 'node:fs';
import path from 'node:path';

import {
  RemoteWorkerStateError,
  computeBackoffDelayMs,
  isConnectionExhausted,
  sanitizeDetail,
} from '../../packages/shall-product/src/remoteWorkerState.js';

export const DEFAULT_DAEMON_INTERVAL_MS = 30000;
export const DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS = 5 * 60 * 1000;
export const MIN_DAEMON_INTERVAL_MS = 50;
export const DAEMON_HALT_SCHEMA = 'shall.remote-worker.daemon-halt.v1';
export const DAEMON_HALT_REASONS = Object.freeze(['corrupt-state', 'secret-material']);
export const OPERATOR_BLOCKED_CONNECTION_STATES = Object.freeze(['auth-failed', 'host-key-failed', 'identity-mismatch']);

const isInt = (value) => Number.isInteger(value);
const positiveInt = (value) => isInt(value) && value >= 1;

/** Connection states that need a human (host key / auth / identity). Never retried in a tight loop. */
export function isOperatorBlocked(state) {
  return Boolean(state?.connection) && OPERATOR_BLOCKED_CONNECTION_STATES.includes(state.connection.state);
}

/**
 * Bounded exponential backoff for daemon-level errors (a tick that threw
 * before it could persist a state transition, or repeated heartbeat/API
 * failures where the connection itself is not offline). Never returns 0.
 */
export function computeDaemonErrorBackoffMs(
  errorStreak,
  {
    intervalMs = DEFAULT_DAEMON_INTERVAL_MS,
    maxErrorBackoffMs = DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS,
    retryPolicy = {},
    rng = Math.random,
  } = {},
) {
  if (!positiveInt(errorStreak)) throw new RemoteWorkerStateError('invalid-input', 'errorStreak must be a positive integer');
  if (!positiveInt(intervalMs)) throw new RemoteWorkerStateError('invalid-input', 'intervalMs must be a positive integer');
  if (!positiveInt(maxErrorBackoffMs) || maxErrorBackoffMs < intervalMs) {
    throw new RemoteWorkerStateError('invalid-input', 'maxErrorBackoffMs must be an integer >= intervalMs');
  }
  const policy = {
    baseMs: intervalMs,
    maxMs: maxErrorBackoffMs,
    factor: retryPolicy.factor ?? 2,
    jitterRatio: retryPolicy.jitterRatio ?? 0,
  };
  const delayMs = computeBackoffDelayMs(errorStreak, policy, rng);
  return Math.max(1, Math.min(maxErrorBackoffMs, delayMs));
}

/**
 * How long the persistent daemon should sleep after a tick.
 *
 *  - exhausted connection retry window -> wait out the bounded cooldown
 *    (the next tick then reopens the window via beginConnectionRetryWindow)
 *  - exit 3 while the connection has a scheduled retry -> sleep until it is due
 *  - any other exit 3 (heartbeat/API failure, probes beyond --max-wait-ms)
 *    -> exponential error backoff starting at the daemon interval
 *  - exit 0/4 -> the configured interval
 */
export function computeDaemonTickDelay({
  state,
  exitCode = 0,
  nowMs = Date.now(),
  intervalMs = DEFAULT_DAEMON_INTERVAL_MS,
  errorStreak = 0,
  cooldownMs = DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS,
  maxErrorBackoffMs = DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS,
  retryPolicy = state?.retryPolicy ?? {},
  rng = Math.random,
} = {}) {
  if (!state || typeof state !== 'object') throw new RemoteWorkerStateError('invalid-input', 'state is required');
  if (!positiveInt(intervalMs)) throw new RemoteWorkerStateError('invalid-input', 'intervalMs must be a positive integer');
  if (!isInt(cooldownMs) || cooldownMs < 0) throw new RemoteWorkerStateError('invalid-input', 'cooldownMs must be a non-negative integer');
  const conflict = state.connection;
  if (isConnectionExhausted(state)) {
    const lastProbe = Date.parse(conflict.lastProbeAt ?? '');
    const remaining = Number.isFinite(lastProbe) ? Math.max(0, lastProbe + cooldownMs - nowMs) : 0;
    return { delayMs: remaining, reason: 'connection-exhausted-cooldown' };
  }
  if (exitCode === 3 && conflict.state === 'offline' && conflict.nextAttemptAt) {
    return { delayMs: Math.max(0, Date.parse(conflict.nextAttemptAt) - nowMs), reason: 'connection-retry-at' };
  }
  if (exitCode === 3) {
    return {
      delayMs: computeDaemonErrorBackoffMs(Math.max(1, errorStreak), { intervalMs, maxErrorBackoffMs, retryPolicy, rng }),
      reason: 'error-backoff',
    };
  }
  return { delayMs: intervalMs, reason: 'interval' };
}

/**
 * True when an exhausted connection's cooldown has elapsed and the daemon may
 * reopen a fresh bounded retry window (reset in-window failure counter).
 */
export function shouldOpenConnectionRetryWindow(state, nowMs = Date.now(), cooldownMs = DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS) {
  if (!isConnectionExhausted(state)) return false;
  const lastProbe = Date.parse(state.connection.lastProbeAt ?? '');
  if (!Number.isFinite(lastProbe)) return true;
  return nowMs - lastProbe >= cooldownMs;
}

// --- halt sentinel ----------------------------------------------------------
//
// A corrupt / secret-bearing state stops the daemon with exit 5 and leaves the
// bytes untouched. launchd's KeepAlive would restart it, so the daemon also
// writes `daemon.halt` (0600) next to state.json; a restarted daemon sees the
// marker, logs one line and exits 0 (successful -> launchd does not restart).
// The operator repairs the state, then `service install` / `service clear-halt`
// removes the marker.

export function daemonHaltPath(stateDir) {
  return path.join(stateDir, 'daemon.halt');
}

export function readDaemonHalt(stateDir) {
  const file = daemonHaltPath(stateDir);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.reason === 'string') return parsed;
  } catch { /* fall through to the unreadable marker below */ }
  return { schema: DAEMON_HALT_SCHEMA, reason: 'unreadable-halt-marker', at: null, message: 'daemon.halt is not valid JSON' };
}

export function writeDaemonHalt(stateDir, { reason, message = '', at = new Date().toISOString(), pid = process.pid } = {}) {
  if (!DAEMON_HALT_REASONS.includes(reason)) {
    throw new RemoteWorkerStateError('invalid-input', `daemon halt reason must be one of ${DAEMON_HALT_REASONS.join(', ')}`);
  }
  const doc = {
    schema: DAEMON_HALT_SCHEMA,
    reason,
    at,
    pid: Number.isInteger(pid) ? pid : null,
    message: sanitizeDetail(message, 300),
  };
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const target = daemonHaltPath(stateDir);
  const tmp = path.join(stateDir, `.daemon.halt.tmp-${process.pid}-${Date.now()}`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`, 'utf8'); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, target);
  try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
  return doc;
}

export function clearDaemonHalt(stateDir) {
  const file = daemonHaltPath(stateDir);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}
