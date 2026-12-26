// P0 REMOTE-WORKER-RESILIENCE — pure controller-side state machine for a
// durable remote worker. No I/O, no timers, no network, no secrets.
//
// The controller (scripts/local/vanthor-remote-worker.mjs) owns the durable
// JSON checkpoint and feeds observations (SSH probe result, heartbeat response,
// remote marker observation) into these transitions. Every transition takes an
// explicit `at` ISO timestamp and returns a new object; randomness is injected
// (`rng`) so backoff is deterministic in tests.

import { createHash } from 'node:crypto';

export const REMOTE_WORKER_STATE_SCHEMA = 'shall.remote-worker.state.v1';
export const REMOTE_WORKER_STATE_VERSION = 1;

export const REMOTE_WORKER_JOB_STATUSES = Object.freeze(['queued', 'running', 'completed', 'failed', 'offline']);
export const REMOTE_WORKER_STATUSES = Object.freeze(['idle', ...REMOTE_WORKER_JOB_STATUSES]);
export const REMOTE_WORKER_CONNECTION_STATES = Object.freeze(['unknown', 'online', 'offline', 'auth-failed', 'host-key-failed', 'identity-mismatch']);
export const REMOTE_WORKER_FAILURE_KINDS = Object.freeze(['timeout', 'host-key', 'auth', 'network', 'identity-mismatch', 'remote', 'unknown']);
export const REMOTE_WORKER_HEARTBEAT_STATES = Object.freeze(['unknown', 'fresh', 'stale']);
export const REMOTE_WORKER_RECONCILIATION_ACTIONS = Object.freeze(['none', 'started', 'adopted', 'resumed', 'rerun', 'exhausted', 'recorded']);
export const REMOTE_WORKER_MARKER_STATES = Object.freeze(['running', 'completed', 'failed']);

export const DEFAULT_HEARTBEAT_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60 * 1000;
export const DEFAULT_JOB_MAX_ATTEMPTS = 3;
export const DEFAULT_MAX_CONNECTION_ATTEMPTS = 6;
export const DEFAULT_RETRY_POLICY = Object.freeze({ baseMs: 1000, maxMs: 60000, factor: 2, jitterRatio: 0.25 });
export const DEFAULT_NODE_BIN = '/usr/local/bin/node';
export const MAX_JOBS_RETAINED = 20;

export const REMOTE_WORKER_JOB_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const REMOTE_WORKER_IDEMPOTENCY_KEY_RE = /^[a-z0-9][a-z0-9-]{7,127}$/;
export const REMOTE_WORKER_COMMIT_RE = /^[0-9a-f]{40}$/;
export const REMOTE_WORKER_TEST_FILE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.test\.js$/;

const SECRET_KEY_RE = /^(token|worker_?token|workerToken|authorization|password|secret|api_?key|workerTokenHash)$/i;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export class RemoteWorkerStateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RemoteWorkerStateError';
    this.code = code;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));

export function isIsoTimestamp(value) {
  return typeof value === 'string' && ISO_UTC_RE.test(value) && Number.isFinite(Date.parse(value));
}

function corrupt(message) {
  throw new RemoteWorkerStateError('corrupt-state', `invalid remote-worker state: ${message}`);
}

function assertAt(at) {
  if (!isIsoTimestamp(at)) throw new RemoteWorkerStateError('invalid-timestamp', `expected an ISO-8601 UTC timestamp, got ${JSON.stringify(at)}`);
  return at;
}

function addMs(at, ms) {
  return new Date(Date.parse(at) + ms).toISOString();
}

// --- secret hygiene ---------------------------------------------------------

/** Redact anything that looks like worker-token material and bound the text. */
export function sanitizeDetail(text, max = 300) {
  let out = String(text ?? '').replace(/\s+/gu, ' ').trim();
  out = out.replace(/wt_[0-9a-f]{16,}/giu, '[REDACTED]');
  out = out.replace(/(x-compute-worker-token\s*[:=]\s*)[^\s"']+/giu, '$1[REDACTED]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/giu, 'Bearer [REDACTED]');
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/u, '[REDACTED-PRIVATE-KEY]');
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/**
 * Fail closed if a persisted object carries credential material. The state,
 * journal and evidence files are never allowed to contain a worker token.
 */
export function assertNoSecretMaterial(value, at = '$') {
  if (typeof value === 'string') {
    if (/wt_[0-9a-f]{20,}/iu.test(value)) throw new RemoteWorkerStateError('secret-material', `worker token material found at ${at}`);
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(value)) throw new RemoteWorkerStateError('secret-material', `private key material found at ${at}`);
    if (/x-compute-worker-token\s*:\s*(?!\[REDACTED\])[A-Za-z0-9_~.+\/=-]{6,}/iu.test(value)) throw new RemoteWorkerStateError('secret-material', `worker token header value found at ${at}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecretMaterial(item, `${at}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (child != null && typeof child === 'string' && child.trim() !== '' && SECRET_KEY_RE.test(key)) {
        throw new RemoteWorkerStateError('secret-material', `credential-like key ${key} found at ${at}`);
      }
      assertNoSecretMaterial(child, `${at}.${key}`);
    }
  }
}

// --- SSH failure classification --------------------------------------------

const HOST_KEY_RE = /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No [A-Za-z0-9-]+ host key is known|Host key for .* has changed|Host key type not supported|no matching host key type/iu;
const AUTH_RE = /Permission denied \(|Too many authentication failures|Authentication failed|Permission denied, please try again/iu;
const NETWORK_RE = /Could not resolve hostname|Connection refused|Network is unreachable|No route to host|Connection timed out|Operation timed out|Connection closed by|Connection reset|Broken pipe|kex_exchange_identification|Temporary failure in name resolution|ssh: connect to host|Connection to .* closed by remote host/iu;

/**
 * Classify an ssh client result. Strict host-key failures and auth failures
 * need an operator (not retried); timeouts and network errors are retryable;
 * a non-zero exit from a reachable host is a remote command failure.
 */
export function classifySshFailure({ stderr = '', stdout = '', timedOut = false, exitCode = null, errorCode = null } = {}) {
  const text = `${stderr ?? ''}\n${stdout ?? ''}`.trim();
  const detail = sanitizeDetail(text || (timedOut ? 'ssh command timed out' : `ssh exited ${exitCode ?? 'null'}`));
  if (timedOut) return { kind: 'timeout', retryable: true, requiresOperator: false, detail };
  if (HOST_KEY_RE.test(text)) return { kind: 'host-key', retryable: false, requiresOperator: true, detail };
  if (AUTH_RE.test(text)) return { kind: 'auth', retryable: false, requiresOperator: true, detail };
  if (NETWORK_RE.test(text)) return { kind: 'network', retryable: true, requiresOperator: false, detail };
  if (errorCode === 'ENOENT') return { kind: 'unknown', retryable: false, requiresOperator: true, detail: 'ssh client binary not found' };
  if (exitCode === 255) return { kind: 'network', retryable: true, requiresOperator: false, detail };
  if (Number.isInteger(exitCode) && exitCode !== 0) return { kind: 'remote', retryable: false, requiresOperator: false, detail };
  return { kind: 'unknown', retryable: false, requiresOperator: false, detail };
}

function connectionStateForFailure(kind) {
  if (kind === 'host-key') return 'host-key-failed';
  if (kind === 'auth') return 'auth-failed';
  if (kind === 'identity-mismatch') return 'identity-mismatch';
  return 'offline';
}

// --- bounded exponential backoff + jitter ----------------------------------

export function validateRetryPolicy(policy = {}) {
  const merged = { ...DEFAULT_RETRY_POLICY, ...policy };
  const { baseMs, maxMs, factor, jitterRatio } = merged;
  if (!Number.isFinite(baseMs) || baseMs <= 0) throw new RemoteWorkerStateError('invalid-input', 'retryPolicy.baseMs must be > 0');
  if (!Number.isFinite(maxMs) || maxMs < baseMs) throw new RemoteWorkerStateError('invalid-input', 'retryPolicy.maxMs must be >= baseMs');
  if (!Number.isFinite(factor) || factor < 1) throw new RemoteWorkerStateError('invalid-input', 'retryPolicy.factor must be >= 1');
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) throw new RemoteWorkerStateError('invalid-input', 'retryPolicy.jitterRatio must be within 0..1');
  return { baseMs, maxMs, factor, jitterRatio };
}

/**
 * Attempt 1..n → bounded exponential delay with symmetric jitter.
 * `rng` returns [0,1); 0.5 gives the un-jittered exponential value.
 */
export function computeBackoffDelayMs(attempt, policy = {}, rng = Math.random) {
  const { baseMs, maxMs, factor, jitterRatio } = validateRetryPolicy(policy);
  if (!Number.isInteger(attempt) || attempt < 1) throw new RemoteWorkerStateError('invalid-input', 'attempt must be a positive integer');
  const raw = Math.min(maxMs, baseMs * Math.pow(factor, attempt - 1));
  const u = Number(rng());
  if (!Number.isFinite(u)) throw new RemoteWorkerStateError('invalid-input', 'rng must return a finite number in [0,1)');
  const unit = Math.min(1, Math.max(0, u));
  const jittered = Math.round(raw * (1 - jitterRatio + 2 * jitterRatio * unit));
  return Math.max(0, Math.min(maxMs, jittered));
}

// --- workload spec ----------------------------------------------------------

export function normalizeWorkloadSpec(workload) {
  if (!isObject(workload)) throw new RemoteWorkerStateError('invalid-workload', 'workload must be an object');
  if (workload.kind !== 'node-test-files') throw new RemoteWorkerStateError('invalid-workload', 'workload.kind must be "node-test-files"');
  if (!Array.isArray(workload.files) || workload.files.length < 1 || workload.files.length > 20) {
    throw new RemoteWorkerStateError('invalid-workload', 'workload.files must contain 1..20 test files');
  }
  const files = [];
  for (const entry of workload.files) {
    if (typeof entry !== 'string' || entry.length < 1 || entry.length > 300) throw new RemoteWorkerStateError('invalid-workload', 'each workload file must be a relative path');
    const segments = entry.split('/');
    if (segments.some((part) => part === '' || part === '.' || part === '..')) throw new RemoteWorkerStateError('invalid-workload', `unsafe workload file path: ${entry}`);
    if (!REMOTE_WORKER_TEST_FILE_RE.test(entry)) throw new RemoteWorkerStateError('invalid-workload', `workload file must be a relative *.test.js path: ${entry}`);
    files.push(entry);
  }
  const unique = [...new Set(files)];
  const nodeBin = workload.nodeBin ?? DEFAULT_NODE_BIN;
  if (nodeBin !== DEFAULT_NODE_BIN) throw new RemoteWorkerStateError('invalid-workload', `workload.nodeBin must be the pinned ${DEFAULT_NODE_BIN}`);
  const timeoutMs = workload.timeoutMs ?? 120000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000) throw new RemoteWorkerStateError('invalid-workload', 'workload.timeoutMs must be an integer within 1000..900000');
  const normalized = { kind: 'node-test-files', files: unique, nodeBin, timeoutMs };
  if (workload.name != null) {
    if (typeof workload.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/u.test(workload.name)) throw new RemoteWorkerStateError('invalid-workload', 'workload.name must be short text');
    normalized.name = workload.name;
  }
  return normalized;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function workloadDigest(workload) {
  return createHash('sha256').update(canonicalJson(workload)).digest('hex');
}

// --- creation ---------------------------------------------------------------

function normalizeExpectedDevice(expectedDevice) {
  if (!isObject(expectedDevice)) throw new RemoteWorkerStateError('invalid-input', 'expectedDevice must be an object');
  const hostname = expectedDevice.hostname;
  if (typeof hostname !== 'string' || hostname.length < 1 || hostname.length > 120 || /\s/u.test(hostname)) throw new RemoteWorkerStateError('invalid-input', 'expectedDevice.hostname must be a non-empty hostname');
  if (!['x64', 'arm64'].includes(expectedDevice.arch)) throw new RemoteWorkerStateError('invalid-input', 'expectedDevice.arch must be x64 or arm64');
  const out = { hostname, arch: expectedDevice.arch };
  if (expectedDevice.osVersion != null) {
    if (typeof expectedDevice.osVersion !== 'string' || expectedDevice.osVersion.length > 60) throw new RemoteWorkerStateError('invalid-input', 'expectedDevice.osVersion must be short text');
    out.osVersion = expectedDevice.osVersion;
  }
  if (expectedDevice.nodeVersion != null) {
    if (typeof expectedDevice.nodeVersion !== 'string' || !/^v\d+\.\d+\.\d+/u.test(expectedDevice.nodeVersion)) throw new RemoteWorkerStateError('invalid-input', 'expectedDevice.nodeVersion must look like v24.15.0');
    out.nodeVersion = expectedDevice.nodeVersion;
  }
  return out;
}

function normalizeRemoteRoot(remoteRoot) {
  if (typeof remoteRoot !== 'string' || remoteRoot.length < 2 || remoteRoot.length > 200) throw new RemoteWorkerStateError('invalid-input', 'remoteRoot must be a path under the remote home or an absolute path');
  if (!/^(?:~\/|\/)[A-Za-z0-9._/-]+$/u.test(remoteRoot) || remoteRoot.includes('..') || remoteRoot === '/' || remoteRoot.endsWith('/')) throw new RemoteWorkerStateError('invalid-input', 'remoteRoot must be a clean ~/... or absolute path without traversal');
  return remoteRoot;
}

export function createRemoteWorkerState({
  nodeId, nodeName, sshHost, remoteRoot = '~/vanthor', expectedDevice, now = new Date().toISOString(),
  heartbeatTtlMs = DEFAULT_HEARTBEAT_TTL_MS, heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  maxConnectionAttempts = DEFAULT_MAX_CONNECTION_ATTEMPTS, retryPolicy = {}, maxJobAttempts = DEFAULT_JOB_MAX_ATTEMPTS,
} = {}) {
  if (typeof nodeId !== 'string' || !/^cn_[a-z0-9-]{3,64}$/u.test(nodeId)) throw new RemoteWorkerStateError('invalid-input', 'nodeId must look like cn_…');
  if (typeof nodeName !== 'string' || !/^[A-Za-z0-9._-]{1,90}$/u.test(nodeName)) throw new RemoteWorkerStateError('invalid-input', 'nodeName must be a safe short name');
  if (typeof sshHost !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,119}$/u.test(sshHost)) throw new RemoteWorkerStateError('invalid-input', 'sshHost must be an SSH config alias (no leading dash, no spaces)');
  if (!isIsoTimestamp(now)) throw new RemoteWorkerStateError('invalid-input', 'now must be an ISO-8601 UTC timestamp');
  if (!Number.isInteger(heartbeatTtlMs) || heartbeatTtlMs < 1000 || heartbeatTtlMs > 86400000) throw new RemoteWorkerStateError('invalid-input', 'heartbeatTtlMs must be within 1000..86400000');
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1000 || heartbeatIntervalMs > heartbeatTtlMs) throw new RemoteWorkerStateError('invalid-input', 'heartbeatIntervalMs must be within 1000..heartbeatTtlMs');
  if (!Number.isInteger(maxConnectionAttempts) || maxConnectionAttempts < 1 || maxConnectionAttempts > 100) throw new RemoteWorkerStateError('invalid-input', 'maxConnectionAttempts must be within 1..100');
  if (!Number.isInteger(maxJobAttempts) || maxJobAttempts < 1 || maxJobAttempts > 20) throw new RemoteWorkerStateError('invalid-input', 'maxJobAttempts must be within 1..20');

  const state = {
    schema: REMOTE_WORKER_STATE_SCHEMA,
    version: REMOTE_WORKER_STATE_VERSION,
    nodeId,
    nodeName,
    sshHost,
    remoteRoot: normalizeRemoteRoot(remoteRoot),
    expectedDevice: normalizeExpectedDevice(expectedDevice),
    createdAt: now,
    updatedAt: now,
    status: 'idle',
    activeJobId: null,
    device: null,
    connection: {
      state: 'unknown', lastProbeAt: null, lastOnlineAt: null, lastOfflineAt: null,
      consecutiveFailures: 0, nextAttemptAt: null, lastFailure: null,
      nodeHealthOfflineReportedAt: null, nodeHealthOfflineReportedFailures: 0,
    },
    heartbeat: {
      intervalMs: heartbeatIntervalMs, ttlMs: heartbeatTtlMs, state: 'unknown',
      lastAttemptAt: null, lastVerifiedAt: null, lastHttpStatus: null,
      lastHeartbeatAt: null, lastError: null,
    },
    retryPolicy: validateRetryPolicy(retryPolicy),
    maxConnectionAttempts,
    maxJobAttempts,
    jobs: [],
  };
  return validateRemoteWorkerState(state);
}

// --- validation -------------------------------------------------------------

function requireIsoOrNull(value, name) {
  if (value === null) return;
  if (!isIsoTimestamp(value)) corrupt(`${name} must be a valid ISO-8601 UTC timestamp or null`);
}

function validateFailureRecord(record, name, { allowExtended = false } = {}) {
  if (record === null) return;
  if (!isObject(record)) corrupt(`${name} must be an object or null`);
  if (typeof record.kind !== 'string' || record.kind.length < 1 || record.kind.length > 60) corrupt(`${name}.kind must be text`);
  if (!allowExtended && !REMOTE_WORKER_FAILURE_KINDS.includes(record.kind)) corrupt(`${name}.kind is unknown`);
  if (typeof record.detail !== 'string' || record.detail.length > 400) corrupt(`${name}.detail must be bounded text`);
  if (!isIsoTimestamp(record.at)) corrupt(`${name}.at must be an ISO-8601 timestamp`);
}

function validateJob(job) {
  if (!isObject(job)) corrupt('job must be an object');
  if (typeof job.id !== 'string' || !REMOTE_WORKER_JOB_ID_RE.test(job.id)) corrupt('job.id is invalid');
  if (typeof job.idempotencyKey !== 'string' || !REMOTE_WORKER_IDEMPOTENCY_KEY_RE.test(job.idempotencyKey)) corrupt('job.idempotencyKey is invalid');
  if (typeof job.commit !== 'string' || !REMOTE_WORKER_COMMIT_RE.test(job.commit)) corrupt('job.commit must be a full 40-hex commit SHA');
  let normalized;
  try { normalized = normalizeWorkloadSpec(job.workload); } catch (error) { corrupt(`job.workload is invalid: ${error.message}`); }
  if (typeof job.workloadDigest !== 'string' || job.workloadDigest !== workloadDigest(normalized)) corrupt('job.workloadDigest does not match job.workload');
  if (!REMOTE_WORKER_JOB_STATUSES.includes(job.status)) corrupt(`job.status is invalid: ${job.status}`);
  if (!Number.isInteger(job.attempts) || job.attempts < 0) corrupt('job.attempts must be a non-negative integer');
  if (!Number.isInteger(job.maxAttempts) || job.maxAttempts < 1 || job.maxAttempts > 20) corrupt('job.maxAttempts must be within 1..20');
  if (job.attempts > job.maxAttempts) corrupt('job.attempts exceeds job.maxAttempts');
  for (const key of ['createdAt', 'updatedAt']) if (!isIsoTimestamp(job[key])) corrupt(`job.${key} must be an ISO-8601 timestamp`);
  for (const key of ['startedAt', 'finishedAt', 'nextAttemptAt']) requireIsoOrNull(job[key], `job.${key}`);
  if (typeof job.needsReconciliation !== 'boolean') corrupt('job.needsReconciliation must be boolean');
  if (!isObject(job.reconciliation) || !REMOTE_WORKER_RECONCILIATION_ACTIONS.includes(job.reconciliation.action)) corrupt('job.reconciliation.action is invalid');
  requireIsoOrNull(job.reconciliation.at ?? null, 'job.reconciliation.at');
  if (!isObject(job.marker) || typeof job.marker.found !== 'boolean') corrupt('job.marker.found must be boolean');
  if (job.marker.state !== null && !REMOTE_WORKER_MARKER_STATES.includes(job.marker.state)) corrupt('job.marker.state is invalid');
  requireIsoOrNull(job.marker.checkedAt ?? null, 'job.marker.checkedAt');
  validateFailureRecord(job.lastError, 'job.lastError', { allowExtended: true });
  if (typeof job.remoteSourceDir !== 'string' || typeof job.remoteEvidenceDir !== 'string') corrupt('job remote paths must be text');
  if (job.result !== null && !isObject(job.result)) corrupt('job.result must be an object or null');
  if (job.evidenceRef !== null && (typeof job.evidenceRef !== 'string' || job.evidenceRef.length > 300)) corrupt('job.evidenceRef must be text or null');
  if (job.status === 'completed' || job.status === 'failed') {
    if (!isIsoTimestamp(job.finishedAt)) corrupt('finished job must have finishedAt');
  }
  if (job.attempts > 0 && !isIsoTimestamp(job.startedAt)) corrupt('attempted job must have startedAt');
  if (job.status === 'completed' && !isObject(job.result)) corrupt('completed job must carry a result');
}

/** Validate the persisted state; throws RemoteWorkerStateError (fail closed). */
export function validateRemoteWorkerState(state) {
  if (!isObject(state)) corrupt('state must be an object');
  if (state.schema !== REMOTE_WORKER_STATE_SCHEMA) corrupt('schema mismatch');
  if (state.version !== REMOTE_WORKER_STATE_VERSION) corrupt('version mismatch');
  for (const key of ['nodeId', 'nodeName', 'sshHost', 'remoteRoot']) if (typeof state[key] !== 'string' || !state[key]) corrupt(`${key} must be non-empty text`);
  if (!REMOTE_WORKER_STATUSES.includes(state.status)) corrupt(`status is invalid: ${state.status}`);
  if (!isIsoTimestamp(state.createdAt) || !isIsoTimestamp(state.updatedAt)) corrupt('createdAt/updatedAt must be ISO timestamps');
  if (state.activeJobId !== null && typeof state.activeJobId !== 'string') corrupt('activeJobId must be text or null');

  try { normalizeExpectedDevice(state.expectedDevice); } catch (error) { corrupt(`expectedDevice is invalid: ${error.message}`); }
  if (state.device !== null) {
    if (!isObject(state.device)) corrupt('device must be an object or null');
    for (const key of ['hostname', 'arch']) if (typeof state.device[key] !== 'string') corrupt(`device.${key} must be text`);
    requireIsoOrNull(state.device.probedAt ?? null, 'device.probedAt');
  }

  const c = state.connection;
  if (!isObject(c)) corrupt('connection must be an object');
  if (!REMOTE_WORKER_CONNECTION_STATES.includes(c.state)) corrupt('connection.state is invalid');
  requireIsoOrNull(c.lastProbeAt, 'connection.lastProbeAt');
  requireIsoOrNull(c.lastOnlineAt, 'connection.lastOnlineAt');
  requireIsoOrNull(c.lastOfflineAt, 'connection.lastOfflineAt');
  requireIsoOrNull(c.nextAttemptAt, 'connection.nextAttemptAt');
  if (!Number.isInteger(c.consecutiveFailures) || c.consecutiveFailures < 0 || c.consecutiveFailures > 1000) corrupt('connection.consecutiveFailures is invalid');
  validateFailureRecord(c.lastFailure, 'connection.lastFailure', { allowExtended: true });
  requireIsoOrNull(c.nodeHealthOfflineReportedAt ?? null, 'connection.nodeHealthOfflineReportedAt');
  if (!Number.isInteger(c.nodeHealthOfflineReportedFailures ?? 0) || (c.nodeHealthOfflineReportedFailures ?? 0) < 0) corrupt('connection.nodeHealthOfflineReportedFailures is invalid');
  if (c.lastIdentityReconciliation !== undefined && c.lastIdentityReconciliation !== null) {
    const rec = c.lastIdentityReconciliation;
    if (!isObject(rec)) corrupt('connection.lastIdentityReconciliation must be an object or null');
    if (rec.action !== 'reconcile-identity') corrupt('connection.lastIdentityReconciliation.action is invalid');
    if (!isIsoTimestamp(rec.at)) corrupt('connection.lastIdentityReconciliation.at must be an ISO-8601 timestamp');
    if (typeof rec.reason !== 'string' || rec.reason.length < 1 || rec.reason.length > 200) corrupt('connection.lastIdentityReconciliation.reason must be bounded text');
    if (rec.previousState !== 'identity-mismatch') corrupt('connection.lastIdentityReconciliation.previousState must be identity-mismatch');
    const previousFailure = rec.previousFailure ?? null;
    validateFailureRecord(previousFailure, 'connection.lastIdentityReconciliation.previousFailure', { allowExtended: true });
    if (previousFailure !== null && previousFailure.kind !== 'identity-mismatch') corrupt('connection.lastIdentityReconciliation.previousFailure.kind must be identity-mismatch');
  }

  const hb = state.heartbeat;
  if (!isObject(hb)) corrupt('heartbeat must be an object');
  if (!REMOTE_WORKER_HEARTBEAT_STATES.includes(hb.state)) corrupt('heartbeat.state is invalid');
  if (!Number.isInteger(hb.ttlMs) || hb.ttlMs < 1000 || !Number.isInteger(hb.intervalMs) || hb.intervalMs < 1000 || hb.intervalMs > hb.ttlMs) corrupt('heartbeat ttl/interval is invalid');
  requireIsoOrNull(hb.lastAttemptAt, 'heartbeat.lastAttemptAt');
  requireIsoOrNull(hb.lastVerifiedAt, 'heartbeat.lastVerifiedAt');
  requireIsoOrNull(hb.lastHeartbeatAt, 'heartbeat.lastHeartbeatAt');
  if (hb.lastHttpStatus !== null && !Number.isInteger(hb.lastHttpStatus)) corrupt('heartbeat.lastHttpStatus must be integer or null');
  validateFailureRecord(hb.lastError, 'heartbeat.lastError', { allowExtended: true });
  if (hb.state === 'fresh' && (!isIsoTimestamp(hb.lastVerifiedAt) || !isIsoTimestamp(hb.lastHeartbeatAt))) corrupt('fresh heartbeat must have lastVerifiedAt and lastHeartbeatAt');

  try { validateRetryPolicy(state.retryPolicy); } catch (error) { corrupt(`retryPolicy is invalid: ${error.message}`); }
  if (!Number.isInteger(state.maxConnectionAttempts) || state.maxConnectionAttempts < 1 || state.maxConnectionAttempts > 100) corrupt('maxConnectionAttempts is invalid');
  if (!Number.isInteger(state.maxJobAttempts) || state.maxJobAttempts < 1 || state.maxJobAttempts > 20) corrupt('maxJobAttempts is invalid');

  if (!Array.isArray(state.jobs) || state.jobs.length > MAX_JOBS_RETAINED) corrupt(`jobs must be an array of at most ${MAX_JOBS_RETAINED}`);
  const ids = new Set();
  const keys = new Set();
  for (const job of state.jobs) {
    validateJob(job);
    if (ids.has(job.id)) corrupt(`duplicate job id ${job.id}`);
    if (keys.has(job.idempotencyKey)) corrupt(`duplicate idempotency key ${job.idempotencyKey}`);
    ids.add(job.id); keys.add(job.idempotencyKey);
  }
  if (state.activeJobId === null) {
    if (state.status !== 'idle') corrupt('status must be idle without an active job');
  } else {
    const active = state.jobs.find((job) => job.id === state.activeJobId);
    if (!active) corrupt('activeJobId does not reference a stored job');
    if (state.status !== active.status) corrupt('status must mirror the active job status');
  }
  assertNoSecretMaterial(state);
  return state;
}

// --- helpers ----------------------------------------------------------------

export function activeJobOf(state) {
  if (!state.activeJobId) return null;
  return state.jobs.find((job) => job.id === state.activeJobId) ?? null;
}

export function getJob(state, id) {
  return state.jobs.find((job) => job.id === id) ?? null;
}

function syncStatus(state) {
  const job = activeJobOf(state);
  state.status = job ? job.status : 'idle';
  return state;
}

function failRecord(kind, detail, at) {
  return { kind, detail: sanitizeDetail(detail ?? ''), at };
}

// --- probe / connection transitions ----------------------------------------

/**
 * The single source of truth for expected-device identity comparison. Every
 * successful probe observation is checked against ALL pinned expected fields:
 * hostname and arch, plus osVersion/nodeVersion when configured. Returns an
 * array of human-readable mismatches (empty means identity matches).
 */
export function deviceIdentityMismatches(device, expectedDevice) {
  if (!isObject(device) || !isObject(expectedDevice)) throw new RemoteWorkerStateError('invalid-input', 'device and expectedDevice are required');
  const mismatches = [];
  if (device.hostname !== expectedDevice.hostname) mismatches.push(`hostname ${device.hostname} != ${expectedDevice.hostname}`);
  if (device.arch !== expectedDevice.arch) mismatches.push(`arch ${device.arch} != ${expectedDevice.arch}`);
  if (expectedDevice.osVersion != null && device.osVersion !== expectedDevice.osVersion) mismatches.push(`osVersion ${device.osVersion} != ${expectedDevice.osVersion}`);
  if (expectedDevice.nodeVersion != null && device.nodeVersion !== expectedDevice.nodeVersion) mismatches.push(`nodeVersion ${device.nodeVersion} != ${expectedDevice.nodeVersion}`);
  return mismatches;
}

/**
 * Fold one SSH probe observation into the state. On success the device
 * identity is checked against expectedDevice (hostname/arch, plus pinned
 * osVersion/nodeVersion when configured). A mismatch requires an operator.
 */
export function applyProbeResult(state, { at, ok, device = null, failure = null, rng = Math.random } = {}) {
  assertAt(at);
  const next = clone(state);
  next.updatedAt = at;
  const conn = next.connection;
  conn.lastProbeAt = at;
  const job = activeJobOf(next);

  const failProbe = (kind, detail, retryable, requiresOperator) => {
    conn.state = connectionStateForFailure(kind);
    conn.consecutiveFailures += 1;
    conn.lastOfflineAt = at;
    conn.lastFailure = failRecord(kind, detail, at);
    const canRetry = retryable && !requiresOperator && conn.consecutiveFailures < next.maxConnectionAttempts;
    conn.nextAttemptAt = canRetry ? addMs(at, computeBackoffDelayMs(conn.consecutiveFailures, next.retryPolicy, rng)) : null;
    if (next.heartbeat.state === 'fresh') next.heartbeat.state = 'stale';
    if (job && (job.status === 'running' || job.status === 'queued')) {
      if (job.status === 'running') job.needsReconciliation = true;
      job.status = 'offline';
      job.updatedAt = at;
      if (!job.lastError) job.lastError = failRecord(kind, detail, at);
    }
    syncStatus(next);
    return next;
  };

  if (!ok) {
    const kind = REMOTE_WORKER_FAILURE_KINDS.includes(failure?.kind) ? failure.kind : 'unknown';
    const retryable = typeof failure?.retryable === 'boolean' ? failure.retryable : (kind === 'timeout' || kind === 'network');
    const requiresOperator = typeof failure?.requiresOperator === 'boolean' ? failure.requiresOperator : (kind === 'host-key' || kind === 'auth' || kind === 'identity-mismatch');
    return failProbe(kind, failure?.detail ?? 'probe failed', retryable, requiresOperator);
  }

  if (!isObject(device)) throw new RemoteWorkerStateError('invalid-input', 'device observation is required for a successful probe');
  const mismatches = deviceIdentityMismatches(device, next.expectedDevice);
  if (mismatches.length > 0) return failProbe('identity-mismatch', mismatches.join('; '), false, true);

  conn.state = 'online';
  conn.consecutiveFailures = 0;
  conn.nextAttemptAt = null;
  conn.lastFailure = null;
  conn.lastOnlineAt = at;
  conn.nodeHealthOfflineReportedAt = null;
  conn.nodeHealthOfflineReportedFailures = 0;
  next.device = {
    hostname: device.hostname, arch: device.arch, platform: device.platform ?? null,
    osVersion: device.osVersion ?? null, nodeVersion: device.nodeVersion ?? null,
    home: device.home ?? null, probedAt: at,
  };
  if (job && job.status === 'offline' && !job.needsReconciliation) {
    job.status = 'queued';
    job.updatedAt = at;
  }
  syncStatus(next);
  return next;
}

// --- explicit operator identity reconciliation ------------------------------

export const IDENTITY_RECONCILE_MIN_REASON_CHARS = 8;
export const IDENTITY_RECONCILE_MAX_REASON_CHARS = 200;

/** Normalise and validate the operator-supplied audit reason. */
export function normalizeIdentityReconcileReason(reason) {
  if (typeof reason !== 'string') throw new RemoteWorkerStateError('invalid-input', 'reconcile-identity requires an operator-supplied --reason');
  if (/[\u0000-\u001f\u007f]/u.test(reason)) throw new RemoteWorkerStateError('invalid-input', 'reconcile reason must not contain control characters');
  const cleaned = sanitizeDetail(reason, IDENTITY_RECONCILE_MAX_REASON_CHARS);
  if (cleaned.length < IDENTITY_RECONCILE_MIN_REASON_CHARS) {
    throw new RemoteWorkerStateError('invalid-input', `reconcile reason must be at least ${IDENTITY_RECONCILE_MIN_REASON_CHARS} characters`);
  }
  return cleaned;
}

/**
 * Explicit operator reconciliation of an `identity-mismatch` block.
 *
 * Preconditions (fail closed): the persisted connection is in
 * `identity-mismatch`, the operator supplied a bounded reason, and a fresh
 * device observation is present. The observation must pass the EXACT same
 * expectedDevice checks as `applyProbeResult` (hostname, arch and every pinned
 * osVersion/nodeVersion). Nothing here clears `host-key-failed` or
 * `auth-failed`, and a still-mismatching / partial observation returns
 * `{ ok: false }` with the original state untouched — no bypass, no
 * auto-recovery when the mismatch persists.
 *
 * On success the connection becomes `online`, the prior failure is cleared by
 * the normal probe transition and preserved inside `lastIdentityReconciliation`
 * for audit. The heartbeat is forced to `stale`: only a NEW verified heartbeat
 * through the normal maintenance path can mark the node fresh/online again.
 */
export function reconcileIdentityMismatch(state, { at, reason, device } = {}) {
  assertAt(at);
  if (!isObject(state) || !isObject(state.connection) || state.connection.state !== 'identity-mismatch') {
    throw new RemoteWorkerStateError('invalid-transition', 'identity reconciliation requires connection.state identity-mismatch');
  }
  const cleanReason = normalizeIdentityReconcileReason(reason);
  if (!isObject(device)) throw new RemoteWorkerStateError('invalid-input', 'a fresh device observation is required for identity reconciliation');
  const mismatches = deviceIdentityMismatches(device, state.expectedDevice);
  if (mismatches.length > 0) return { ok: false, state: clone(state), mismatches, reason: cleanReason };

  const previousFailure = state.connection.lastFailure ? clone(state.connection.lastFailure) : null;
  const next = applyProbeResult(state, { at, ok: true, device });
  if (next.connection.state !== 'online') {
    throw new RemoteWorkerStateError('invalid-transition', `identity reconciliation did not pass: ${next.connection.lastFailure?.detail ?? 'unknown'}`);
  }
  next.heartbeat.state = 'stale';
  next.connection.lastIdentityReconciliation = {
    action: 'reconcile-identity',
    at,
    reason: cleanReason,
    previousState: 'identity-mismatch',
    previousFailure,
  };
  return { ok: true, state: validateRemoteWorkerState(next), reason: cleanReason };
}

// --- heartbeat transitions --------------------------------------------------

export function heartbeatFresh(state, nowMs = Date.now()) {
  const hb = state.heartbeat;
  if (hb.state !== 'fresh' || !hb.lastVerifiedAt) return false;
  return nowMs - Date.parse(hb.lastVerifiedAt) <= hb.ttlMs;
}

/** Online only when a probe succeeded AND the verified heartbeat is fresh. */
export function isOnline(state, nowMs = Date.now()) {
  return state.connection.state === 'online' && heartbeatFresh(state, nowMs);
}

export function heartbeatDue(state, nowMs = Date.now()) {
  const hb = state.heartbeat;
  if (hb.state !== 'fresh' || !hb.lastVerifiedAt) return true;
  return nowMs - Date.parse(hb.lastVerifiedAt) >= hb.intervalMs;
}

/**
 * Fold a heartbeat attempt. Verified only when HTTP 200, same node id,
 * networkHealth online and the returned lastHeartbeatAt advanced beyond the
 * previously recorded server value. A failed attempt never makes it fresh.
 */
export function applyHeartbeatResult(state, { at, httpStatus = null, node = null, error = null } = {}) {
  assertAt(at);
  const next = clone(state);
  const hb = next.heartbeat;
  hb.lastAttemptAt = at;
  hb.lastHttpStatus = Number.isInteger(httpStatus) ? httpStatus : null;
  next.updatedAt = at;

  const newAt = node?.lastHeartbeatAt;
  const advanced = isIsoTimestamp(newAt) && newAt !== hb.lastHeartbeatAt && (!hb.lastHeartbeatAt || Date.parse(newAt) >= Date.parse(hb.lastHeartbeatAt));
  const verified = Boolean(node) && node.id === next.nodeId && node.networkHealth === 'online' && httpStatus === 200 && advanced;
  if (verified) {
    hb.state = 'fresh';
    hb.lastVerifiedAt = at;
    hb.lastHeartbeatAt = newAt;
    hb.lastError = null;
    syncStatus(next);
    return { state: next, verified: true };
  }
  const kind = error?.kind ?? (httpStatus !== null && httpStatus !== 200 ? 'http-error' : 'heartbeat-not-verified');
  const detail = error?.detail ?? (httpStatus !== null && httpStatus !== 200 ? `heartbeat returned HTTP ${httpStatus}` : 'heartbeat response did not prove an advanced lastHeartbeatAt and online networkHealth');
  hb.lastError = failRecord(kind, detail, at);
  syncStatus(next);
  return { state: next, verified: false };
}

/**
 * Mark a fresh heartbeat stale once its TTL has elapsed, and demote the
 * connection (plus any in-flight job) to offline so nothing falsely reports
 * online with a stale heartbeat.
 */
export function expireHeartbeatIfStale(state, { at } = {}) {
  assertAt(at);
  const nowMs = Date.parse(at);
  const next = clone(state);
  const hb = next.heartbeat;
  if (hb.state !== 'fresh' || !hb.lastVerifiedAt || nowMs - Date.parse(hb.lastVerifiedAt) <= hb.ttlMs) {
    return { state: next, expired: false };
  }
  hb.state = 'stale';
  next.updatedAt = at;
  if (next.connection.state === 'online') {
    next.connection.state = 'offline';
    next.connection.lastOfflineAt = at;
    next.connection.lastFailure = failRecord('heartbeat-stale', 'heartbeat TTL expired without a verified refresh', at);
    next.connection.nextAttemptAt = null;
  }
  const job = activeJobOf(next);
  if (job && (job.status === 'running' || job.status === 'queued')) {
    if (job.status === 'running') job.needsReconciliation = true;
    job.status = 'offline';
    job.updatedAt = at;
  }
  syncStatus(next);
  return { state: next, expired: true };
}

export function shouldReportNodeOffline(state, { threshold = 2 } = {}) {
  const c = state.connection;
  if (c.state !== 'offline') return false;
  if (c.consecutiveFailures < threshold) return false;
  if (c.nodeHealthOfflineReportedFailures === c.consecutiveFailures) return false;
  return true;
}

export function markNodeOfflineReported(state, { at, httpStatus = null } = {}) {
  assertAt(at);
  const next = clone(state);
  next.connection.nodeHealthOfflineReportedAt = at;
  next.connection.nodeHealthOfflineReportedFailures = next.connection.consecutiveFailures;
  next.connection.nodeHealthOfflineReportHttpStatus = httpStatus;
  next.updatedAt = at;
  return next;
}

/**
 * True when the bounded connection retry window is exhausted: the connection
 * is offline, the last failure was retryable, `nextAttemptAt` is null and the
 * failure count reached `maxConnectionAttempts`. One-shot commands stop with
 * exit 3 here; a persistent daemon may reopen a fresh window after a bounded
 * cooldown (see beginConnectionRetryWindow) instead of giving up forever.
 */
export function isConnectionExhausted(state) {
  const c = state.connection;
  return c.state === 'offline' && c.nextAttemptAt === null
    && c.consecutiveFailures >= state.maxConnectionAttempts;
}

/**
 * Start a new bounded connection retry window after a daemon-level cooldown.
 * Only an exhausted connection may be reopened. `lastFailure` / `lastProbeAt`
 * are kept for audit; only the in-window failure counter is reset.
 */
export function beginConnectionRetryWindow(state, { at } = {}) {
  assertAt(at);
  if (!isConnectionExhausted(state)) {
    throw new RemoteWorkerStateError('invalid-transition', 'connection is not in an exhausted retry window');
  }
  const next = clone(state);
  next.connection.consecutiveFailures = 0;
  next.connection.nextAttemptAt = null;
  next.updatedAt = at;
  return validateRemoteWorkerState(next);
}

// --- job transitions --------------------------------------------------------

/**
 * Queue a job. Re-invoking with the same id + idempotency key + commit +
 * workload is a no-op (returns an equal state); reusing either identifier
 * with a different payload throws idempotency-conflict.
 */
export function queueJob(state, { id, idempotencyKey, commit, workload, at, maxAttempts = state.maxJobAttempts } = {}) {
  assertAt(at);
  if (typeof id !== 'string' || !REMOTE_WORKER_JOB_ID_RE.test(id)) throw new RemoteWorkerStateError('invalid-input', 'job id must match ^[a-z0-9][a-z0-9-]{2,63}$');
  if (typeof idempotencyKey !== 'string' || !REMOTE_WORKER_IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new RemoteWorkerStateError('invalid-input', 'idempotency key must match ^[a-z0-9][a-z0-9-]{7,127}$');
  if (typeof commit !== 'string' || !REMOTE_WORKER_COMMIT_RE.test(commit)) throw new RemoteWorkerStateError('invalid-input', 'commit must be a full 40-hex commit SHA');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new RemoteWorkerStateError('invalid-input', 'job maxAttempts must be within 1..20');
  const normalized = normalizeWorkloadSpec(workload);
  const digest = workloadDigest(normalized);

  const sameId = state.jobs.find((job) => job.id === id);
  if (sameId) {
    if (sameId.idempotencyKey === idempotencyKey && sameId.commit === commit && sameId.workloadDigest === digest) return clone(state);
    throw new RemoteWorkerStateError('idempotency-conflict', `job id ${id} already exists with a different payload`);
  }
  const sameKey = state.jobs.find((job) => job.idempotencyKey === idempotencyKey);
  if (sameKey) throw new RemoteWorkerStateError('idempotency-conflict', `idempotency key already belongs to job ${sameKey.id}`);
  const active = activeJobOf(state);
  if (active && (active.status === 'queued' || active.status === 'running' || active.status === 'offline')) {
    throw new RemoteWorkerStateError('job-in-progress', `job ${active.id} is still ${active.status}; single-process controller handles one active job`);
  }

  const next = clone(state);
  next.jobs.push({
    id, idempotencyKey, commit, workload: normalized, workloadDigest: digest,
    status: 'queued', attempts: 0, maxAttempts,
    createdAt: at, updatedAt: at, startedAt: null, finishedAt: null, nextAttemptAt: null,
    lastError: null, needsReconciliation: false,
    reconciliation: { action: 'none', at: null },
    marker: { found: false, state: null, checkedAt: null },
    remoteSourceDir: `${next.remoteRoot}/work/vanthor-${commit}`,
    remoteEvidenceDir: `${next.remoteRoot}/evidence/worker-jobs/${id}`,
    result: null, evidenceRef: null,
  });
  if (next.jobs.length > MAX_JOBS_RETAINED) next.jobs = next.jobs.slice(next.jobs.length - MAX_JOBS_RETAINED);
  next.activeJobId = id;
  next.updatedAt = at;
  syncStatus(next);
  return next;
}

/** Start exactly one new execution attempt for the active queued job. */
export function beginJobAttempt(state, { at } = {}) {
  assertAt(at);
  const next = clone(state);
  const job = activeJobOf(next);
  if (!job) throw new RemoteWorkerStateError('no-active-job', 'no active job');
  if (job.needsReconciliation) throw new RemoteWorkerStateError('reconciliation-required', 'reconcile the interrupted remote job before another attempt');
  if (job.status !== 'queued' && job.status !== 'offline') throw new RemoteWorkerStateError('invalid-transition', `cannot begin an attempt from job status ${job.status}`);
  if (job.attempts >= job.maxAttempts) throw new RemoteWorkerStateError('attempts-exhausted', `job ${job.id} has used all ${job.maxAttempts} attempts`);
  job.attempts += 1;
  job.status = 'running';
  job.startedAt = job.startedAt ?? at;
  job.finishedAt = null;
  job.updatedAt = at;
  job.nextAttemptAt = null;
  job.needsReconciliation = false;
  job.reconciliation = { action: 'started', at };
  next.updatedAt = at;
  syncStatus(next);
  return next;
}

/** Record a successful remote attempt result (after adoption or direct run). */
export function recordJobCompleted(state, { at, result, evidenceRef = null } = {}) {
  assertAt(at);
  if (!isObject(result)) throw new RemoteWorkerStateError('invalid-input', 'completed job needs a result object');
  const next = clone(state);
  const job = activeJobOf(next);
  if (!job) throw new RemoteWorkerStateError('no-active-job', 'no active job');
  job.status = 'completed';
  job.finishedAt = at;
  job.updatedAt = at;
  job.result = clone(result);
  job.evidenceRef = evidenceRef ?? job.evidenceRef ?? null;
  job.nextAttemptAt = null;
  job.lastError = null;
  job.needsReconciliation = false;
  job.reconciliation = { action: 'recorded', at };
  next.updatedAt = at;
  syncStatus(next);
  return next;
}

export function recordJobFailed(state, { at, error = null, result = null, evidenceRef = null } = {}) {
  assertAt(at);
  const next = clone(state);
  const job = activeJobOf(next);
  if (!job) throw new RemoteWorkerStateError('no-active-job', 'no active job');
  job.status = 'failed';
  job.finishedAt = at;
  job.updatedAt = at;
  job.result = result ? clone(result) : job.result;
  job.evidenceRef = evidenceRef ?? job.evidenceRef ?? null;
  job.nextAttemptAt = null;
  job.needsReconciliation = false;
  job.lastError = failRecord(error?.kind ?? 'job-failed', error?.detail ?? 'remote job failed', at);
  job.reconciliation = { action: 'recorded', at };
  next.updatedAt = at;
  syncStatus(next);
  return next;
}

/**
 * Record that an in-flight attempt was interrupted from the controller's point
 * of view (timeout / transport loss). It becomes `offline` and must be
 * reconciled against the remote marker before any rerun.
 */
export function recordJobInterrupted(state, { at, failure = null } = {}) {
  assertAt(at);
  const next = clone(state);
  const job = activeJobOf(next);
  if (!job) throw new RemoteWorkerStateError('no-active-job', 'no active job');
  if (!['running', 'queued', 'offline'].includes(job.status)) throw new RemoteWorkerStateError('invalid-transition', `cannot interrupt job status ${job.status}`);
  if (job.attempts > 0) job.needsReconciliation = true;
  job.status = 'offline';
  job.updatedAt = at;
  job.lastError = failRecord(failure?.kind ?? 'interrupted', failure?.detail ?? 'remote operation interrupted', at);
  job.nextAttemptAt = null;
  next.updatedAt = at;
  syncStatus(next);
  return next;
}

/**
 * Reconcile an interrupted job against the remote marker/evidence BEFORE any
 * rerun. A completed marker is adopted without re-execution; a live running
 * marker resumes polling; a dead marker (or an absent one) makes the job
 * queued again, bounded by job.attempts/maxAttempts.
 *
 * observation = { markerFound, jobId, commit, state: 'running'|'completed'|'failed',
 *                 pidAlive?: boolean, result?: object }
 */
export function applyReconciliation(state, { at, observation = {} } = {}) {
  assertAt(at);
  const next = clone(state);
  const job = activeJobOf(next);
  if (!job) throw new RemoteWorkerStateError('no-active-job', 'no active job to reconcile');

  const finish = (action) => {
    job.reconciliation = { action, at };
    job.updatedAt = at;
    next.updatedAt = at;
    syncStatus(next);
    return { state: next, action };
  };
  const exhaust = (detail) => {
    job.status = 'failed';
    job.finishedAt = at;
    job.needsReconciliation = false;
    job.nextAttemptAt = null;
    job.lastError = failRecord('attempts-exhausted', detail, at);
    return finish('exhausted');
  };

  if (observation.markerFound !== true) {
    job.marker = { found: false, state: null, checkedAt: at };
    job.needsReconciliation = false;
    if (job.attempts >= job.maxAttempts) return exhaust('remote marker missing and job attempts are exhausted');
    job.status = 'queued';
    return finish('rerun');
  }

  if (observation.jobId !== job.id) throw new RemoteWorkerStateError('marker-mismatch', `remote marker job ${observation.jobId} does not match ${job.id}`);
  if (observation.commit !== job.commit) throw new RemoteWorkerStateError('marker-mismatch', `remote marker commit ${observation.commit} does not match ${job.commit}`);
  if (!REMOTE_WORKER_MARKER_STATES.includes(observation.state)) throw new RemoteWorkerStateError('marker-mismatch', `unknown remote marker state ${observation.state}`);
  job.marker = { found: true, state: observation.state, checkedAt: at };

  if (observation.state === 'completed') {
    const result = observation.result;
    if (!isObject(result) || result.jobId !== job.id || result.commit !== job.commit || result.status !== 'completed') {
      throw new RemoteWorkerStateError('marker-mismatch', 'completed remote marker has no matching result');
    }
    job.status = 'completed';
    job.result = clone(result);
    job.finishedAt = isIsoTimestamp(result.finishedAt) ? result.finishedAt : at;
    job.needsReconciliation = false;
    job.nextAttemptAt = null;
    job.lastError = null;
    return finish('adopted');
  }

  if (observation.state === 'failed') {
    job.status = 'failed';
    job.result = isObject(observation.result) ? clone(observation.result) : null;
    job.finishedAt = isIsoTimestamp(observation.result?.finishedAt) ? observation.result.finishedAt : at;
    job.needsReconciliation = false;
    job.nextAttemptAt = null;
    job.lastError = failRecord('remote-job-failed', observation.result?.error ?? 'remote job reported failed', at);
    return finish('adopted');
  }

  // state === 'running'
  if (observation.pidAlive === true) {
    job.status = 'running';
    job.needsReconciliation = false;
    return finish('resumed');
  }
  if (observation.pidAlive === false) {
    job.needsReconciliation = false;
    if (job.attempts >= job.maxAttempts) return exhaust('remote process is gone and job attempts are exhausted');
    job.status = 'queued';
    return finish('rerun');
  }
  throw new RemoteWorkerStateError('marker-mismatch', 'running remote marker requires an explicit pidAlive boolean');
}

/** Compact view for CLI --json output. */
export function summarizeState(state) {
  const job = activeJobOf(state);
  return {
    schema: state.schema,
    nodeId: state.nodeId,
    nodeName: state.nodeName,
    sshHost: state.sshHost,
    status: state.status,
    updatedAt: state.updatedAt,
    expectedDevice: state.expectedDevice,
    device: state.device,
    connection: state.connection,
    heartbeat: state.heartbeat,
    activeJob: job ? {
      id: job.id, idempotencyKey: job.idempotencyKey, commit: job.commit,
      status: job.status, attempts: job.attempts, maxAttempts: job.maxAttempts,
      workloadDigest: job.workloadDigest, files: job.workload.files,
      startedAt: job.startedAt, finishedAt: job.finishedAt,
      needsReconciliation: job.needsReconciliation, reconciliation: job.reconciliation,
      marker: job.marker, result: job.result, evidenceRef: job.evidenceRef,
      lastError: job.lastError,
    } : null,
  };
}
