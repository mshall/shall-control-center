// V7.1 P0-07 — durable Execution Readiness check/recheck history (SW-409 / F4).
//
// The readiness evaluator itself stays live-only: every GET/POST rebuilds its
// snapshot from CURRENT observations. This module only owns the durable audit
// trail around it:
//   * a monotonic `checkNumber` that survives a restart (never resets to 1);
//   * a bounded (last 50) list of CONTENT-FREE result summaries: check ids,
//     statuses and reason codes plus counts/timestamps. No evidence objects,
//     remedy text, provenance details, inputs, prompt text, ids, paths,
//     tokens or credentials are ever persisted;
//   * the timestamp and diff summary of the last recheck;
//   * one `workforce_settings` JSON row (no migration) with a SHA-256
//     tamper-evident envelope. Any parse / schema / integrity / sequence
//     failure is a hard corruption: readiness reads fail closed (HTTP 503 via
//     the caller) and the stored row is never silently reset or overwritten.
//
// Shape of the persisted document (`workforce_settings[key]`):
//   { schema, version, checkNumber, entries, lastRecheck, updatedAt, integrity }
// `integrity` is an unkeyed sha256 of the canonical JSON of every other field
// (same local tamper-evidence model as the other v7.* state rows: it detects
// edits, it is not a secret-keyed MAC).
//
// The pure evaluator (packages/shall-product/src/executionReadiness.js) still
// owns every status/reason/recheck decision. This adapter never derives a
// status; it copies only whitelisted result-summary fields from the snapshot
// it is given and prefixes the returned checkNumber with the durable counter.

import { createHash } from 'node:crypto';

export const V7_READINESS_HISTORY_KEY = 'v7.readiness.history.v1';
export const V7_READINESS_HISTORY_SCHEMA = 'shall.v7.readinessHistory.state.v1';
export const V7_READINESS_HISTORY_VIEW_SCHEMA = 'shall.v7.readinessHistory.view.v1';
export const V7_READINESS_HISTORY_VERSION = 1;
export const V7_READINESS_HISTORY_DEFAULT_LIMIT = 50;
export const V7_READINESS_HISTORY_ERROR_CODE = 'v7/readiness-history-corrupt';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

/** Deterministic JSON (sorted object keys) for the integrity digest. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export class V7ReadinessHistoryError extends Error {
  constructor(code, message, status = 503, details = null) {
    super(message);
    this.name = 'V7ReadinessHistoryError';
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A zone-qualified ISO timestamp with the millisecond shape produced by the evaluator. */
export function isReadinessHistoryIso(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

// Result-summary strings are short codes, never content. Reject anything else
// so a corrupt/tampered row can never smuggle arbitrary text into the API.
const SAFE_TEXT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$/;
const safeText = (value) => (typeof value === 'string' && SAFE_TEXT_RE.test(value) ? value : null);

const isCount = (value) => Number.isInteger(value) && value >= 0;

const SUMMARY_KEYS = ['status', 'supervisedReady', 'unattendedAllowed', 'unattendedReasonCode', 'needsRecheck', 'checkCount', 'enabledCount', 'notEnabledCount'];
const RESULT_KEYS = ['id', 'status', 'reasonCode'];
const CHANGE_KEYS = ['id', 'from', 'to', 'fromReasonCode', 'toReasonCode'];
const RECHECK_KEYS = ['previousEvaluatedAt', 'checkedAt', 'changedCount', 'unchangedCount', 'invalidatedCount', 'previousUnattendedAllowed', 'becameUnattendedAllowed', 'lostUnattendedAllowed', 'previousSupervisedReady', 'becameSupervisedReady', 'lostSupervisedReady', 'invalidated', 'changed'];
const ENTRY_KEYS = ['checkNumber', 'kind', 'checkedAt', 'summary', 'results', 'recheck'];
const LAST_RECHECK_KEYS = ['checkNumber', 'checkedAt', 'recheck'];
const STATE_KEYS = ['schema', 'version', 'checkNumber', 'entries', 'lastRecheck', 'updatedAt', 'integrity'];

function keysExactly(record, keys) {
  if (!isRecord(record)) return false;
  const actual = Object.keys(record);
  return actual.length === keys.length && keys.every((key) => hasOwn(record, key));
}

// ---------------------------------------------------------------------------
// Snapshot -> content-free summary (whitelist only; never spread a snapshot)
// ---------------------------------------------------------------------------

function summaryResults(snapshot) {
  const checks = Array.isArray(snapshot.checks) ? snapshot.checks : [];
  return checks.map((check) => ({
    id: safeText(check?.id),
    status: safeText(check?.status),
    reasonCode: safeText(check?.reasonCode),
  })).filter((result) => result.id !== null && result.status !== null);
}

function summaryRecheck(snapshot, checkedAt) {
  const recheck = snapshot.recheck;
  if (!isRecord(recheck)) return null;
  const changed = Array.isArray(recheck.changed)
    ? recheck.changed.map((change) => ({
      id: safeText(change?.id),
      from: safeText(change?.from),
      to: safeText(change?.to),
      fromReasonCode: safeText(change?.fromReasonCode),
      toReasonCode: safeText(change?.toReasonCode),
    })).filter((change) => change.id !== null && change.to !== null)
    : [];
  const invalidated = Array.isArray(recheck.invalidated)
    ? recheck.invalidated.map((id) => safeText(id)).filter((id) => id !== null)
    : [];
  return {
    previousEvaluatedAt: isReadinessHistoryIso(recheck.previousEvaluatedAt) ? recheck.previousEvaluatedAt : null,
    checkedAt: isReadinessHistoryIso(recheck.checkedAt) ? recheck.checkedAt : checkedAt,
    changedCount: changed.length,
    unchangedCount: isCount(recheck.unchanged) ? recheck.unchanged : 0,
    invalidatedCount: invalidated.length,
    previousUnattendedAllowed: recheck.previousUnattendedAllowed === true,
    becameUnattendedAllowed: recheck.becameUnattendedAllowed === true,
    lostUnattendedAllowed: recheck.lostUnattendedAllowed === true,
    previousSupervisedReady: recheck.previousSupervisedReady === true,
    becameSupervisedReady: recheck.becameSupervisedReady === true,
    lostSupervisedReady: recheck.lostSupervisedReady === true,
    invalidated,
    changed,
  };
}

/**
 * Build the persisted entry for one evaluator snapshot. Exported so tests can
 * prove the field whitelist independently of the SQLite store.
 */
export function buildReadinessHistoryEntry(snapshot, { kind, checkNumber } = {}) {
  if (!isRecord(snapshot)) throw new TypeError('buildReadinessHistoryEntry requires a readiness snapshot');
  if (kind !== 'check' && kind !== 'recheck') throw new TypeError('readiness history kind must be check or recheck');
  if (!Number.isSafeInteger(checkNumber) || checkNumber < 1) throw new TypeError('readiness history checkNumber must be a positive integer');
  if (!isReadinessHistoryIso(snapshot.evaluatedAt)) throw new TypeError('readiness snapshot evaluatedAt must be a valid ISO timestamp');

  const checkedAt = snapshot.evaluatedAt;
  const results = summaryResults(snapshot);
  const enabledCount = results.filter((result) => result.status === 'Enabled').length;
  const summary = {
    status: safeText(snapshot.overall?.status),
    supervisedReady: snapshot.supervisedReady === true,
    unattendedAllowed: snapshot.unattendedAllowed === true,
    unattendedReasonCode: safeText(snapshot.unattendedReasonCode),
    needsRecheck: snapshot.needsRecheck === true,
    checkCount: results.length,
    enabledCount,
    notEnabledCount: results.length - enabledCount,
  };
  return {
    checkNumber,
    kind,
    checkedAt,
    summary,
    results,
    recheck: summaryRecheck(snapshot, checkedAt),
  };
}

// ---------------------------------------------------------------------------
// Persisted-document validators (a tampered or malformed row is NEVER trusted)
// ---------------------------------------------------------------------------

function validResult(result) {
  return keysExactly(result, RESULT_KEYS)
    && safeText(result.id) !== null && safeText(result.status) !== null
    && (result.reasonCode === null || safeText(result.reasonCode) !== null);
}

function validChange(change) {
  return keysExactly(change, CHANGE_KEYS)
    && safeText(change.id) !== null && safeText(change.to) !== null
    && (change.from === null || safeText(change.from) !== null)
    && (change.fromReasonCode === null || safeText(change.fromReasonCode) !== null)
    && (change.toReasonCode === null || safeText(change.toReasonCode) !== null);
}

function validRecheck(recheck) {
  if (recheck === null) return true;
  if (!keysExactly(recheck, RECHECK_KEYS)) return false;
  if (!(recheck.previousEvaluatedAt === null || isReadinessHistoryIso(recheck.previousEvaluatedAt))) return false;
  if (!isReadinessHistoryIso(recheck.checkedAt)) return false;
  for (const key of ['changedCount', 'unchangedCount', 'invalidatedCount']) if (!isCount(recheck[key])) return false;
  for (const key of ['previousUnattendedAllowed', 'becameUnattendedAllowed', 'lostUnattendedAllowed', 'previousSupervisedReady', 'becameSupervisedReady', 'lostSupervisedReady']) {
    if (typeof recheck[key] !== 'boolean') return false;
  }
  if (!Array.isArray(recheck.invalidated) || !Array.isArray(recheck.changed)) return false;
  if (recheck.changedCount !== recheck.changed.length) return false;
  if (recheck.invalidatedCount !== recheck.invalidated.length) return false;
  if (recheck.invalidated.some((id) => safeText(id) === null)) return false;
  return recheck.changed.every(validChange);
}

function validSummary(summary) {
  if (!keysExactly(summary, SUMMARY_KEYS)) return false;
  if (!(summary.status === null || safeText(summary.status) !== null)) return false;
  if (!(summary.unattendedReasonCode === null || safeText(summary.unattendedReasonCode) !== null)) return false;
  for (const key of ['supervisedReady', 'unattendedAllowed', 'needsRecheck']) if (typeof summary[key] !== 'boolean') return false;
  for (const key of ['checkCount', 'enabledCount', 'notEnabledCount']) if (!isCount(summary[key])) return false;
  return summary.checkCount === summary.enabledCount + summary.notEnabledCount;
}

function validEntryShapes(entry) {
  if (!keysExactly(entry, ENTRY_KEYS)) return false;
  if (!Number.isSafeInteger(entry.checkNumber) || entry.checkNumber < 1) return false;
  if (entry.kind !== 'check' && entry.kind !== 'recheck') return false;
  if (!isReadinessHistoryIso(entry.checkedAt)) return false;
  if (!validSummary(entry.summary)) return false;
  if (!Array.isArray(entry.results) || entry.results.length !== entry.summary.checkCount) return false;
  if (!entry.results.every(validResult)) return false;
  const enabled = entry.results.filter((result) => result.status === 'Enabled').length;
  if (entry.summary.enabledCount !== enabled) return false;
  if (!validRecheck(entry.recheck)) return false;
  // A 'check' never carries a recheck diff; a 'recheck' only from a snapshot
  // that actually returned one (the first check after a restart has none).
  if (entry.kind === 'check' && entry.recheck !== null) return false;
  return true;
}

function validLastRecheck(value) {
  if (value === null) return true;
  if (!keysExactly(value, LAST_RECHECK_KEYS)) return false;
  if (!Number.isSafeInteger(value.checkNumber) || value.checkNumber < 1) return false;
  if (!isReadinessHistoryIso(value.checkedAt)) return false;
  return validRecheck(value.recheck);
}

/**
 * Validate a parsed state body. Returns null when valid, else a stable reason
 * code (`state-schema`, `state-entries`, `state-sequence`, `state-lastrecheck`,
 * `state-bounds`, `state-updated`). The integrity digest is checked separately.
 */
export function validateReadinessHistoryState(state, { limit = V7_READINESS_HISTORY_DEFAULT_LIMIT } = {}) {
  if (!isRecord(state) || state.schema !== V7_READINESS_HISTORY_SCHEMA || state.version !== V7_READINESS_HISTORY_VERSION) return 'state-schema';
  if (!keysExactly(state, STATE_KEYS)) return 'state-schema';
  if (!Number.isSafeInteger(state.checkNumber) || state.checkNumber < 0) return 'state-sequence';
  if (!Array.isArray(state.entries)) return 'state-entries';
  if (state.entries.length > limit) return 'state-bounds';
  if (!isReadinessHistoryIso(state.updatedAt)) return 'state-updated';
  if (!validLastRecheck(state.lastRecheck)) return 'state-lastrecheck';
  if (state.entries.length !== Math.min(state.checkNumber, limit)) return 'state-sequence';
  let previousCheckNumber = null;
  for (const entry of state.entries) {
    if (!validEntryShapes(entry)) return 'state-entries';
    if (previousCheckNumber !== null && entry.checkNumber !== previousCheckNumber + 1) return 'state-sequence';
    previousCheckNumber = entry.checkNumber;
  }
  if (state.entries.length > 0) {
    if (state.entries[state.entries.length - 1].checkNumber !== state.checkNumber) return 'state-sequence';
  } else if (state.checkNumber !== 0 || state.lastRecheck !== null) {
    return 'state-sequence';
  }
  if (state.lastRecheck !== null) {
    if (state.lastRecheck.checkNumber > state.checkNumber) return 'state-sequence';
    const newestRecheck = [...state.entries].reverse().find((entry) => entry.kind === 'recheck') ?? null;
    if (newestRecheck && (state.lastRecheck === null || newestRecheck.checkNumber !== state.lastRecheck.checkNumber)) return 'state-lastrecheck';
    if (newestRecheck && newestRecheck.recheck !== null
      && JSON.stringify(newestRecheck.recheck) !== JSON.stringify(state.lastRecheck.recheck)) return 'state-lastrecheck';
  }
  return null;
}

/** sha256 digest of the state body (everything except `integrity`). */
export function readinessHistoryStateDigest(state) {
  const body = { ...state };
  delete body.integrity;
  return sha256Hex(canonicalJson(body));
}

// ---------------------------------------------------------------------------
// Durable store (ONE workforce_settings row; no migration)
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {object} options.db  SQLite handle with the existing workforce_settings table
 * @param {number} [options.limit]  bounded history size (default 50)
 */
export function createV7ReadinessHistory({ db, limit = V7_READINESS_HISTORY_DEFAULT_LIMIT } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('createV7ReadinessHistory requires a SQLite handle');
  const maxEntries = Number.isSafeInteger(limit) && limit > 0 ? limit : V7_READINESS_HISTORY_DEFAULT_LIMIT;

  const corruptError = (reason) => new V7ReadinessHistoryError(
    V7_READINESS_HISTORY_ERROR_CODE,
    `the persisted readiness history failed integrity validation (${reason}); refusing to serve or modify it`,
    503,
    { reason },
  );

  /** Read + verify the row. Never mutates, never resets a corrupt row. */
  function readState() {
    let row;
    try {
      row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_READINESS_HISTORY_KEY) ?? null;
    } catch {
      return { present: false, corrupt: true, error: 'state-unavailable', state: null };
    }
    if (!row) return { present: false, corrupt: false, error: null, state: null };
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch { return { present: true, corrupt: true, error: 'state-parse', state: null }; }
    if (!isRecord(parsed) || parsed.schema !== V7_READINESS_HISTORY_SCHEMA || parsed.version !== V7_READINESS_HISTORY_VERSION) {
      return { present: true, corrupt: true, error: 'state-schema', state: null };
    }
    if (!keysExactly(parsed, STATE_KEYS)) return { present: true, corrupt: true, error: 'state-schema', state: null };
    if (typeof parsed.integrity !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.integrity)) {
      return { present: true, corrupt: true, error: 'state-integrity', state: null };
    }
    if (readinessHistoryStateDigest(parsed) !== parsed.integrity) return { present: true, corrupt: true, error: 'state-integrity', state: null };
    const reason = validateReadinessHistoryState(parsed, { limit: maxEntries });
    if (reason) return { present: true, corrupt: true, error: reason, state: null };
    return { present: true, corrupt: false, error: null, state: parsed };
  }

  /**
   * Append one content-free result summary. Returns the durable checkNumber
   * and entry. A corrupt/unreadable row throws V7ReadinessHistoryError (503)
   * and is left exactly as found.
   */
  function record(snapshot, { kind = 'check' } = {}) {
    const read = readState();
    if (read.corrupt) throw corruptError(read.error);
    const current = read.state;
    const previousCheckNumber = current ? current.checkNumber : 0;
    if (!Number.isSafeInteger(previousCheckNumber) || previousCheckNumber >= Number.MAX_SAFE_INTEGER) {
      throw new V7ReadinessHistoryError('v7/readiness-history-sequence-exhausted', 'the readiness history check counter is exhausted', 503);
    }
    const checkNumber = previousCheckNumber + 1;
    const entry = buildReadinessHistoryEntry(snapshot, { kind, checkNumber });
    const entries = [...(current?.entries ?? []), entry].slice(-maxEntries);
    const lastRecheck = kind === 'recheck'
      ? { checkNumber, checkedAt: entry.checkedAt, recheck: entry.recheck }
      : (current?.lastRecheck ?? null);
    const body = {
      schema: V7_READINESS_HISTORY_SCHEMA,
      version: V7_READINESS_HISTORY_VERSION,
      checkNumber,
      entries,
      lastRecheck,
      updatedAt: entry.checkedAt,
    };
    const sealed = { ...body, integrity: sha256Hex(canonicalJson(body)) };
    try {
      db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                  ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
        .run(V7_READINESS_HISTORY_KEY, JSON.stringify(sealed), entry.checkedAt);
    } catch {
      throw new V7ReadinessHistoryError('v7/readiness-history-unavailable', 'the readiness history could not be persisted', 503);
    }
    return { checkNumber, entry, state: sealed };
  }

  /**
   * Explicit status/history view. A corrupt row is reported with
   * `corrupt: true` + `corruption.code`; it is never presented as an empty
   * fresh history (checkNumber is null, entries are empty).
   */
  function view() {
    const read = readState();
    if (read.corrupt) {
      return {
        schema: V7_READINESS_HISTORY_VIEW_SCHEMA,
        key: V7_READINESS_HISTORY_KEY,
        corrupt: true,
        corruption: { code: read.error },
        checkNumber: null,
        entryCount: 0,
        limit: maxEntries,
        entries: [],
        range: null,
        latest: null,
        lastCheckedAt: null,
        lastRecheckAt: null,
        lastRecheck: null,
      };
    }
    const state = read.state;
    const entries = state ? state.entries : [];
    const latest = entries.length > 0 ? entries[entries.length - 1] : null;
    return {
      schema: V7_READINESS_HISTORY_VIEW_SCHEMA,
      key: V7_READINESS_HISTORY_KEY,
      corrupt: false,
      corruption: null,
      checkNumber: state ? state.checkNumber : 0,
      entryCount: entries.length,
      limit: maxEntries,
      entries,
      range: entries.length > 0
        ? { fromCheckNumber: entries[0].checkNumber, toCheckNumber: entries[entries.length - 1].checkNumber }
        : null,
      latest,
      lastCheckedAt: latest ? latest.checkedAt : null,
      lastRecheckAt: state?.lastRecheck?.checkedAt ?? null,
      lastRecheck: state?.lastRecheck ?? null,
    };
  }

  /** Throw the same fail-closed error `record` would, before evaluating. */
  function assertHealthy() {
    const read = readState();
    if (read.corrupt) throw corruptError(read.error);
  }

  return { key: V7_READINESS_HISTORY_KEY, limit: maxEntries, record, view, readState, assertHealthy };
}

/**
 * Wrap a createExecutionReadinessRuntime() instance with the durable history.
 * The readiness snapshot is returned byte-for-byte as before except that its
 * `checkNumber` is the durable, monotonic sequence assigned by the store.
 * A corrupt history store throws (fail closed) before a readiness snapshot is
 * handed to a caller.
 */
export function createV7ReadinessHistoryRuntime({ runtime, history } = {}) {
  if (!runtime || typeof runtime.check !== 'function') throw new TypeError('createV7ReadinessHistoryRuntime requires a readiness runtime');
  if (!history || typeof history.record !== 'function') throw new TypeError('createV7ReadinessHistoryRuntime requires a readiness history store');
  return {
    check(options = {}) {
      if (typeof history.assertHealthy === 'function') history.assertHealthy();
      const snapshot = runtime.check(options);
      const recorded = history.record(snapshot, { kind: options.recheck === true ? 'recheck' : 'check' });
      return { ...snapshot, checkNumber: recorded.checkNumber };
    },
    latest() {
      return typeof runtime.latest === 'function' ? runtime.latest() : null;
    },
    reset() {
      if (typeof runtime.reset === 'function') runtime.reset();
    },
  };
}
