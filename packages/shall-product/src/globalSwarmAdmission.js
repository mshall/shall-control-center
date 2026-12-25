// P0-GLOBAL-SWARM-ADMISSION — authoritative global admission + concurrency
// control for Vanthor agents across devices (follow-through for capability
// gap register Cap 8 / Cap 9 / Cap 34: agent-level leases + fencing, a central
// admission budget, and one reusable credential for the scheduler boundary).
//
// One durable, centralised budget: at most `maxGlobal` (default 8, founder
// ceiling 8 unless hardMaxGlobal is deliberately raised) Vanthor agents may be
// active at once — Lead Orchestrator, cloud, local, remote, specialist,
// reviewer and nested subagents all count. Depth is derived from the parent
// lease on the server; a caller-supplied depth is rejected. A child admission
// needs an active parent lease AND its own capacity.
//
// Scope and non-claims:
//   - Only Vanthor agents are governed. Products in `ungovernedProducts`
//     (default ['kiorly']) are never counted, throttled, revoked or expired by
//     this module: acquire returns { admitted: true, governed: false,
//     reasonCode: 'out-of-scope', lease: null } and writes one audit event.
//     Nothing in this module reads or writes Kiorly settings.
//   - This is an admission/lease component, not a distributed scheduler. It
//     does not start, stop or migrate agents, does not talk to the network,
//     and only works on one shared SQLite database (same-DB, single-writer
//     BEGIN IMMEDIATE). Cross-machine scheduling is explicitly NOT claimed.
//   - The caller (the scheduler/agent dispatch seam) supplies identity fields
//     (`agentId`, `deviceId`, `role`, `priority`, `product`). This module does
//     not authenticate callers. Treat `revoke()` and the policy as admin-only
//     operations; pass the role assigned by the scheduler, never a child's
//     self-asserted role.
//
// Persistence: additive lazy tables created with CREATE TABLE IF NOT EXISTS in
// the caller's existing SQLite database (no migration file, no change to
// schema_migrations, no destructive change, no new database):
//   global_swarm_admission_state   one row: monotonic fencing-token counter
//   global_swarm_admission_leases  durable leases (active/released/expired/revoked)
//   global_swarm_admission_events  bounded audit log (retains last auditLimit)
// When the existing `audit_events` table is present, a small mirror row with
// action `swarm.admission.<type>` is appended inside the same transaction.
// Optional policy defaults are read (never written) from the existing
// `workforce_settings` KV row `global_swarm_admission.policy.v1`.
//
// Security model:
//   - acquire() returns a lease handle including `fencingToken`. The token is
//     a capability: renew/release/verify need leaseId + fencingToken (and must
//     match agentId when supplied). Read-only status/inventory views NEVER
//     include the fencing token or the idempotency key.
//   - fencing tokens come from one monotonic counter, never reused. A token
//     from an older lease is rejected (`stale-fencing-token`).
//   - Expired/revoked/released leases can never be renewed; their state stays
//     terminal. Revoking or releasing a parent cascades to active descendants.
//   - Audit events are metadata only (no tokens, no idempotency keys), bounded
//     in content and retention.
//   - priority 'lead' requires a role listed in `leadRoles`; other roles get
//     `forbidden`. 'critical' is a scheduler-asserted priority class.
//   - A lease is valid only while the whole parent chain is active. Timed-out
//     leases are swept inside every write transaction before any count; a new
//     lease gets a fresh token, so an old holder can never be double-active.

import { createHash, randomUUID } from 'node:crypto';

export const GLOBAL_SWARM_ADMISSION_SCHEMA = 'shall.globalSwarmAdmission.v1';
export const GLOBAL_SWARM_ADMISSION_VERSION = 1;
export const GLOBAL_SWARM_ADMISSION_POLICY_KEY = 'global_swarm_admission.policy.v1';
export const GLOBAL_SWARM_ADMISSION_AUDIT_ACTION_PREFIX = 'swarm.admission.';

export const GLOBAL_SWARM_ADMISSION_LEASE_STATES = Object.freeze(['active', 'released', 'expired', 'revoked']);
export const GLOBAL_SWARM_ADMISSION_PRIORITIES = Object.freeze(['lead', 'critical', 'normal']);

export const GLOBAL_SWARM_ADMISSION_REASONS = Object.freeze({
  ADMITTED: 'admitted',
  OUT_OF_SCOPE: 'out-of-scope',
  CAPACITY: 'capacity',
  PRIORITY_RESERVE: 'priority-reserve',
  DEVICE_LIMIT: 'device-limit',
  DUPLICATE: 'duplicate',
  PARENT_INVALID: 'parent-invalid',
  MAX_DEPTH: 'max-depth',
  EXPIRED: 'expired',
  REVOKED: 'revoked',
  RELEASED: 'released',
  STALE_FENCING_TOKEN: 'stale-fencing-token',
  FORBIDDEN: 'forbidden',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  NOT_FOUND: 'not-found',
  RENEWED: 'renewed',
  ACTIVE: 'active',
});

export const GLOBAL_SWARM_ADMISSION_DEFAULTS = Object.freeze({
  maxGlobal: 8,
  hardMaxGlobal: 8,
  defaultTtlMs: 120_000,
  maxTtlMs: 1_800_000,
  maxDepth: 4,
  leadReserve: 0,
  auditLimit: 500,
});

const MAX_ID_LENGTH = 200;
const MAX_ROLE_LENGTH = 100;
const MAX_PRODUCT_LENGTH = 64;
const MAX_REASON_LENGTH = 200;
const MAX_IDEMPOTENCY_LENGTH = 200;
const MAX_DETAIL_JSON_LENGTH = 1000;
const MAX_AUDIT_LIMIT = 100_000;

const REASON = GLOBAL_SWARM_ADMISSION_REASONS;
const PRIORITIES = GLOBAL_SWARM_ADMISSION_PRIORITIES;

export class GlobalSwarmAdmissionError extends Error {
  constructor(code, message, details = null) {
    const fullCode = `global-swarm-admission/${code}`;
    super(`${fullCode}: ${message}`);
    this.name = 'GlobalSwarmAdmissionError';
    this.code = fullCode;
    this.message = `${fullCode}: ${message}`;
    this.details = details;
  }
}

function inputError(message, details = null) {
  return new GlobalSwarmAdmissionError('invalid-input', message, details);
}

function optionError(message, details = null) {
  return new GlobalSwarmAdmissionError('invalid-option', message, details);
}

function policyError(message, details = null) {
  return new GlobalSwarmAdmissionError('invalid-policy', message, details);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value, name, { required = false, max = MAX_ID_LENGTH } = {}) {
  if (value === undefined || value === null) {
    if (required) throw inputError(`${name} is required`);
    return null;
  }
  if (typeof value !== 'string') throw inputError(`${name} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw inputError(`${name} must be a non-empty string`);
    return null;
  }
  if (trimmed.length > max) throw inputError(`${name} must be at most ${max} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw inputError(`${name} must not contain control characters`);
  return trimmed;
}

function normalizeTtl(value, fallback, maxTtlMs) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1) throw inputError('ttlMs must be a positive integer');
  if (value > maxTtlMs) throw inputError(`ttlMs must be <= maxTtlMs (${maxTtlMs})`);
  return value;
}

function normalizeFence(value, name = 'fencingToken') {
  if (!Number.isSafeInteger(value) || value < 1) throw inputError(`${name} must be a positive safe integer`);
  return value;
}

function nowValue(now) {
  const value = now();
  if (!Number.isFinite(value) || value < 0) throw new GlobalSwarmAdmissionError('invalid-clock', 'now() must return a finite non-negative epoch millisecond value');
  return Math.floor(value);
}

/**
 * Read the optional policy JSON from the existing workforce_settings KV table.
 * Missing table / missing row => null. Malformed JSON or a non-object => throw.
 * The module never writes this table.
 */
export function readGlobalSwarmAdmissionPolicy(db) {
  if (!db || typeof db.prepare !== 'function') throw new GlobalSwarmAdmissionError('invalid-db', 'readGlobalSwarmAdmissionPolicy requires a SQLite database handle');
  const table = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'workforce_settings'").get();
  if (!table) return null;
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(GLOBAL_SWARM_ADMISSION_POLICY_KEY);
  if (!row) return null;
  let parsed;
  try {
    parsed = JSON.parse(row.value_json);
  } catch {
    throw policyError(`workforce_settings row "${GLOBAL_SWARM_ADMISSION_POLICY_KEY}" is not valid JSON`);
  }
  if (!isPlainObject(parsed)) throw policyError(`workforce_settings row "${GLOBAL_SWARM_ADMISSION_POLICY_KEY}" must contain a JSON object`);
  return parsed;
}

const POLICY_KEYS = Object.freeze([
  'maxGlobal', 'hardMaxGlobal', 'defaultTtlMs', 'maxTtlMs', 'maxDepth', 'perDeviceLimits',
  'leadReserve', 'reserveEligiblePriorities', 'leadRoles', 'ungovernedProducts', 'auditLimit',
]);

const DEFAULT_LEAD_ROLES = Object.freeze([
  'lead', 'lead-orchestrator', 'lead_orchestrator', 'lead orchestrator', 'orchestrator', 'chief-orchestrator',
]);
const DEFAULT_RESERVE_ELIGIBLE = Object.freeze(['lead', 'critical']);
const DEFAULT_UNGOVERNED_PRODUCTS = Object.freeze(['kiorly']);

function normalizePolicy(rawOptions, storedPolicy) {
  if (!isPlainObject(rawOptions)) throw optionError('options must be an object');
  const merged = {
    maxGlobal: GLOBAL_SWARM_ADMISSION_DEFAULTS.maxGlobal,
    hardMaxGlobal: GLOBAL_SWARM_ADMISSION_DEFAULTS.hardMaxGlobal,
    defaultTtlMs: GLOBAL_SWARM_ADMISSION_DEFAULTS.defaultTtlMs,
    maxTtlMs: GLOBAL_SWARM_ADMISSION_DEFAULTS.maxTtlMs,
    maxDepth: GLOBAL_SWARM_ADMISSION_DEFAULTS.maxDepth,
    leadReserve: GLOBAL_SWARM_ADMISSION_DEFAULTS.leadReserve,
    auditLimit: GLOBAL_SWARM_ADMISSION_DEFAULTS.auditLimit,
    perDeviceLimits: {},
    reserveEligiblePriorities: [...DEFAULT_RESERVE_ELIGIBLE],
    leadRoles: [...DEFAULT_LEAD_ROLES],
    ungovernedProducts: [...DEFAULT_UNGOVERNED_PRODUCTS],
  };
  const apply = (source, errorFactory) => {
    if (!source) return;
    if (!isPlainObject(source)) throw errorFactory('policy must be a JSON object');
    for (const key of POLICY_KEYS) {
      if (source[key] === undefined) continue;
      merged[key] = source[key];
    }
  };
  apply(storedPolicy, policyError);
  apply(rawOptions, optionError);

  const { maxGlobal, hardMaxGlobal } = merged;
  if (!Number.isInteger(hardMaxGlobal) || hardMaxGlobal < 1) throw optionError('hardMaxGlobal must be a positive integer');
  if (!Number.isInteger(maxGlobal) || maxGlobal < 1) throw optionError('maxGlobal must be a positive integer');
  if (maxGlobal > hardMaxGlobal) throw optionError(`maxGlobal (${maxGlobal}) cannot exceed hardMaxGlobal (${hardMaxGlobal})`);
  const { defaultTtlMs, maxTtlMs } = merged;
  if (!Number.isInteger(maxTtlMs) || maxTtlMs < 1) throw optionError('maxTtlMs must be a positive integer');
  if (!Number.isInteger(defaultTtlMs) || defaultTtlMs < 1) throw optionError('defaultTtlMs must be a positive integer');
  if (defaultTtlMs > maxTtlMs) throw optionError('defaultTtlMs must be <= maxTtlMs');
  if (merged.maxDepth !== null && (!Number.isInteger(merged.maxDepth) || merged.maxDepth < 0 || merged.maxDepth > 64)) {
    throw optionError('maxDepth must be a non-negative integer (0..64) or null for no explicit depth limit');
  }
  if (!Number.isInteger(merged.leadReserve) || merged.leadReserve < 0 || merged.leadReserve > maxGlobal) {
    throw optionError('leadReserve must be an integer between 0 and maxGlobal');
  }
  if (!Number.isInteger(merged.auditLimit) || merged.auditLimit < 1 || merged.auditLimit > MAX_AUDIT_LIMIT) {
    throw optionError(`auditLimit must be an integer between 1 and ${MAX_AUDIT_LIMIT}`);
  }

  if (!isPlainObject(merged.perDeviceLimits)) throw optionError('perDeviceLimits must be an object of deviceId -> non-negative integer');
  const perDeviceLimits = Object.create(null);
  for (const [deviceId, limit] of Object.entries(merged.perDeviceLimits)) {
    const key = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!key || key.length > MAX_ID_LENGTH) throw optionError('perDeviceLimits keys must be non-empty device ids (max 200)');
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw optionError('perDeviceLimits keys must not be prototype-polluting names');
    if (!Number.isInteger(limit) || limit < 0) throw optionError(`perDeviceLimits["${key}"] must be a non-negative integer`);
    perDeviceLimits[key] = limit;
  }

  if (!Array.isArray(merged.reserveEligiblePriorities)) throw optionError('reserveEligiblePriorities must be an array');
  const reserveEligible = [];
  for (const value of merged.reserveEligiblePriorities) {
    if (typeof value !== 'string' || !PRIORITIES.includes(value.toLowerCase())) throw optionError(`reserveEligiblePriorities entries must be one of ${PRIORITIES.join(', ')}`);
    const lower = value.toLowerCase();
    if (!reserveEligible.includes(lower)) reserveEligible.push(lower);
  }

  if (!Array.isArray(merged.leadRoles)) throw optionError('leadRoles must be an array of role names');
  const leadRoles = [];
  for (const value of merged.leadRoles) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_ROLE_LENGTH) throw optionError('leadRoles entries must be non-empty strings (max 100)');
    const lower = value.trim().toLowerCase();
    if (!leadRoles.includes(lower)) leadRoles.push(lower);
  }

  if (!Array.isArray(merged.ungovernedProducts)) throw optionError('ungovernedProducts must be an array of product slugs');
  const ungoverned = [];
  for (const value of merged.ungovernedProducts) {
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(value.trim()) || value.trim().length > MAX_PRODUCT_LENGTH) {
      throw optionError('ungovernedProducts entries must be simple product slugs');
    }
    const lower = value.trim().toLowerCase();
    if (!ungoverned.includes(lower)) ungoverned.push(lower);
  }

  return {
    maxGlobal,
    hardMaxGlobal,
    defaultTtlMs,
    maxTtlMs,
    maxDepth: merged.maxDepth,
    leadReserve: merged.leadReserve,
    auditLimit: merged.auditLimit,
    perDeviceLimits,
    reserveEligiblePriorities: reserveEligible,
    leadRoles,
    ungovernedProducts: ungoverned,
    leadRoleSet: new Set(leadRoles),
    ungovernedSet: new Set(ungoverned),
  };
}

function policySnapshot(policy, mirrorAuditEvents) {
  return Object.freeze({
    maxGlobal: policy.maxGlobal,
    hardMaxGlobal: policy.hardMaxGlobal,
    defaultTtlMs: policy.defaultTtlMs,
    maxTtlMs: policy.maxTtlMs,
    maxDepth: policy.maxDepth,
    perDeviceLimits: Object.freeze({ ...policy.perDeviceLimits }),
    leadReserve: policy.leadReserve,
    reserveEligiblePriorities: Object.freeze([...policy.reserveEligiblePriorities]),
    leadRoles: Object.freeze([...policy.leadRoles]),
    ungovernedProducts: Object.freeze([...policy.ungovernedProducts]),
    auditLimit: policy.auditLimit,
    mirrorAuditEvents,
  });
}

/**
 * Create the authoritative global swarm admission service over an existing
 * node:sqlite DatabaseSync handle. All state lives in the caller's DB.
 *
 * Options (explicit options override an optional stored policy):
 *   db                       existing SQLite handle (required)
 *   maxGlobal=8              hard active Vanthor-agent cap (Lead included)
 *   hardMaxGlobal=8          absolute ceiling for maxGlobal (founder ceiling 8)
 *   defaultTtlMs=120000      default lease TTL
 *   maxTtlMs=1800000         max TTL accepted for any single acquire/renew
 *   maxDepth=4               max nesting depth (root = 0) or null
 *   perDeviceLimits={}       e.g. { 'device-a': 4, 'device-b': 4 }
 *   leadReserve=0            seats at the top of the cap usable only by
 *                            reserve-eligible priority classes / lead roles
 *   reserveEligiblePriorities=['lead','critical']
 *   leadRoles=[...]          roles allowed to use priority 'lead'
 *   ungovernedProducts=['kiorly']
 *   auditLimit=500           retained rows in the bounded audit ring
 *   mirrorAuditEvents=true   mirror small events into existing audit_events
 *   useStoredPolicy=true     read defaults from workforce_settings KV
 *   now=() => Date.now(), leaseIdGenerator=() => `gsa_${randomUUID()}`,
 *   busyTimeoutMs=5000
 */
export function createGlobalSwarmAdmission(options = {}) {
  if (!isPlainObject(options)) throw optionError('createGlobalSwarmAdmission requires an options object');
  const { db } = options;
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new GlobalSwarmAdmissionError('invalid-db', 'createGlobalSwarmAdmission requires a SQLite database handle with prepare() and exec()');
  }
  const now = options.now === undefined ? () => Date.now() : options.now;
  if (typeof now !== 'function') throw optionError('now must be a function');
  const leaseIdGenerator = options.leaseIdGenerator === undefined ? () => `gsa_${randomUUID()}` : options.leaseIdGenerator;
  if (typeof leaseIdGenerator !== 'function') throw optionError('leaseIdGenerator must be a function');
  const mirrorAuditEvents = options.mirrorAuditEvents === undefined ? true : Boolean(options.mirrorAuditEvents);
  const useStoredPolicy = options.useStoredPolicy === undefined ? true : Boolean(options.useStoredPolicy);
  const busyTimeoutMs = options.busyTimeoutMs === undefined ? 5000 : options.busyTimeoutMs;
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0) throw optionError('busyTimeoutMs must be a non-negative integer');

  const storedPolicy = useStoredPolicy ? readGlobalSwarmAdmissionPolicy(db) : null;
  const policy = normalizePolicy(options, storedPolicy);
  const {
    maxGlobal, defaultTtlMs, maxTtlMs, maxDepth, leadReserve, auditLimit,
    perDeviceLimits, reserveEligiblePriorities, leadRoleSet: leadRoles, ungovernedSet: ungovernedProducts,
  } = policy;

  try { db.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeoutMs)}`); } catch { /* a non-standard handle may reject pragmas; BEGIN IMMEDIATE still guards */ }

  db.exec(`
    CREATE TABLE IF NOT EXISTS global_swarm_admission_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_fencing_token INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS global_swarm_admission_leases (
      lease_id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE,
      request_fingerprint TEXT,
      agent_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      role TEXT NOT NULL,
      priority TEXT NOT NULL,
      product TEXT NOT NULL,
      parent_lease_id TEXT,
      parent_agent_id TEXT,
      task_id TEXT,
      depth INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('active','released','expired','revoked')),
      fencing_token INTEGER NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER,
      end_reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_global_swarm_admission_active_agent
      ON global_swarm_admission_leases(agent_id) WHERE state = 'active';
    CREATE INDEX IF NOT EXISTS ix_global_swarm_admission_leases_state_expiry
      ON global_swarm_admission_leases(state, expires_at);
    CREATE INDEX IF NOT EXISTS ix_global_swarm_admission_leases_device
      ON global_swarm_admission_leases(device_id, state);
    CREATE INDEX IF NOT EXISTS ix_global_swarm_admission_leases_parent
      ON global_swarm_admission_leases(parent_lease_id);
    CREATE TABLE IF NOT EXISTS global_swarm_admission_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      operation TEXT NOT NULL,
      lease_id TEXT,
      agent_id TEXT,
      device_id TEXT,
      role TEXT,
      priority TEXT,
      product TEXT,
      depth INTEGER,
      task_id TEXT,
      reason_code TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS ix_global_swarm_admission_events_type
      ON global_swarm_admission_events(type);
  `);

  const initAt = nowValue(now);
  db.prepare('INSERT OR IGNORE INTO global_swarm_admission_state (id, last_fencing_token, updated_at) VALUES (1, 0, ?)').run(initAt);
  // Self-heal a state row that is somehow behind the highest persisted token.
  db.prepare(`UPDATE global_swarm_admission_state
      SET last_fencing_token = (SELECT COALESCE(MAX(fencing_token), 0) FROM global_swarm_admission_leases)
      WHERE id = 1 AND last_fencing_token < (SELECT COALESCE(MAX(fencing_token), 0) FROM global_swarm_admission_leases)`).run();

  const stmt = {
    all: db.prepare('SELECT * FROM global_swarm_admission_leases ORDER BY created_at ASC, lease_id ASC'),
    byId: db.prepare('SELECT * FROM global_swarm_admission_leases WHERE lease_id = ?'),
    byKey: db.prepare('SELECT * FROM global_swarm_admission_leases WHERE idempotency_key = ?'),
    activeByAgent: db.prepare("SELECT * FROM global_swarm_admission_leases WHERE agent_id = ? AND state = 'active'"),
    activeCount: db.prepare("SELECT COUNT(*) AS c FROM global_swarm_admission_leases WHERE state = 'active'"),
    deviceCount: db.prepare("SELECT COUNT(*) AS c FROM global_swarm_admission_leases WHERE device_id = ? AND state = 'active'"),
    stateRow: db.prepare('SELECT * FROM global_swarm_admission_state WHERE id = 1'),
    setToken: db.prepare('UPDATE global_swarm_admission_state SET last_fencing_token = ?, updated_at = ? WHERE id = 1'),
    insertLease: db.prepare(`INSERT INTO global_swarm_admission_leases
      (lease_id, idempotency_key, request_fingerprint, agent_id, device_id, role, priority, product,
       parent_lease_id, parent_agent_id, task_id, depth, state, fencing_token, created_at, heartbeat_at,
       expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`),
    updateLeaseExpiry: db.prepare(`UPDATE global_swarm_admission_leases
      SET expires_at = ?, heartbeat_at = ?, updated_at = ? WHERE lease_id = ? AND fencing_token = ? AND state = 'active'`),
    endLease: db.prepare(`UPDATE global_swarm_admission_leases
      SET state = ?, ended_at = ?, updated_at = ?, end_reason = ? WHERE lease_id = ? AND state = 'active'`),
    insertEvent: db.prepare(`INSERT INTO global_swarm_admission_events
      (at, type, operation, lease_id, agent_id, device_id, role, priority, product, depth, task_id, reason_code, detail_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    maxSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM global_swarm_admission_events'),
    pruneEvents: db.prepare('DELETE FROM global_swarm_admission_events WHERE seq <= ?'),
    eventCounts: db.prepare('SELECT type, COUNT(*) AS n FROM global_swarm_admission_events GROUP BY type'),
  };
  let stmtMirrorInsert = null;

  let savepointCounter = 0;
  let auditTableKnownPresent = false;

  function withTransaction(fn) {
    if (db.isTransaction) {
      const name = `gsa_sp_${++savepointCounter}`;
      db.exec(`SAVEPOINT ${name}`);
      try {
        const result = fn();
        db.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        try { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); } catch { /* the original error wins */ }
        throw error;
      }
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the original error wins */ }
      throw error;
    }
  }

  function auditEventsTablePresent() {
    if (auditTableKnownPresent) return true;
    const row = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'").get();
    if (row) auditTableKnownPresent = true;
    return Boolean(row);
  }

  function boundedDetailJson(details) {
    if (!details) return '{}';
    const clean = {};
    for (const [key, value] of Object.entries(details)) {
      if (value === null || typeof value === 'number' || typeof value === 'boolean') clean[key] = value;
      else if (typeof value === 'string') clean[key] = value.slice(0, MAX_REASON_LENGTH);
    }
    const json = JSON.stringify(clean);
    return json.length > MAX_DETAIL_JSON_LENGTH ? JSON.stringify({ truncated: true }) : json;
  }

  function recordEvent(at, event) {
    const {
      type, operation, leaseId = null, agentId = null, deviceId = null, role = null,
      priority = null, product = null, depth = null, taskId = null, reasonCode, details = null,
    } = event;
    const detailJson = boundedDetailJson(details);
    const result = stmt.insertEvent.run(
      at, type, operation, leaseId, agentId, deviceId, role, priority, product, depth, taskId, reasonCode, detailJson,
    );
    const seq = Number(result.lastInsertRowid);
    const maxSeq = Number(stmt.maxSeq.get().m ?? 0);
    if (maxSeq > auditLimit) stmt.pruneEvents.run(maxSeq - auditLimit);
    if (mirrorAuditEvents && auditEventsTablePresent()) {
      const payload = JSON.stringify({
        schema: GLOBAL_SWARM_ADMISSION_SCHEMA, seq, type, operation, leaseId, agentId, deviceId,
        role, priority, product, depth, taskId, reasonCode,
        details: detailJson === '{}' ? {} : JSON.parse(detailJson),
      });
      if (!stmtMirrorInsert) stmtMirrorInsert = db.prepare('INSERT INTO audit_events (id, ts, device_id, action, payload_json) VALUES (?, ?, ?, ?, ?)');
      stmtMirrorInsert.run(`gsa_${seq}_${type}`, new Date(at).toISOString(), deviceId, `${GLOBAL_SWARM_ADMISSION_AUDIT_ACTION_PREFIX}${type}`, payload);
    }
    return seq;
  }

  function eventFromRow(row, type, operation, reasonCode, details = null) {
    return {
      type, operation, leaseId: row?.lease_id ?? null, agentId: row?.agent_id ?? null,
      deviceId: row?.device_id ?? null, role: row?.role ?? null, priority: row?.priority ?? null,
      product: row?.product ?? null, depth: row?.depth ?? null, taskId: row?.task_id ?? null,
      reasonCode, details,
    };
  }

  function leaseView(row, state = row.state) {
    return {
      leaseId: row.lease_id,
      agentId: row.agent_id,
      ownerId: row.agent_id,
      deviceId: row.device_id,
      role: row.role,
      priority: row.priority,
      product: row.product,
      project: row.product,
      parentLeaseId: row.parent_lease_id ?? null,
      parentId: row.parent_agent_id ?? null,
      taskId: row.task_id ?? null,
      depth: row.depth,
      state,
      createdAt: row.created_at,
      heartbeatAt: row.heartbeat_at,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
      endedAt: row.ended_at ?? null,
      endReason: row.end_reason ?? null,
    };
  }

  /** Full lease handle — includes the fencing capability. Only mutation results return this. */
  function leaseHandle(row, state = row.state) {
    return { ...leaseView(row, state), fencingToken: row.fencing_token };
  }

  function effectiveStateOf(row, at, rowsById, memo) {
    if (!row) return 'expired';
    if (row.state !== 'active') return row.state;
    if (memo.has(row.lease_id)) return memo.get(row.lease_id);
    memo.set(row.lease_id, 'expired'); // provisional: breaks corrupt/cyclic parent chains
    let result = 'active';
    if (row.expires_at <= at) result = 'expired';
    else if (row.parent_lease_id) {
      const parent = rowsById.get(row.parent_lease_id);
      const parentState = parent ? effectiveStateOf(parent, at, rowsById, memo) : 'expired';
      if (parentState !== 'active') result = parentState;
    }
    memo.set(row.lease_id, result);
    return result;
  }

  function loadAllMaps() {
    const rows = stmt.all.all();
    return { rows, byId: new Map(rows.map((r) => [r.lease_id, r])) };
  }

  function effectiveFor(row, at) {
    const { byId } = loadAllMaps();
    return effectiveStateOf(row, at, byId, new Map());
  }

  function isReserveEligible(role, priority) {
    if (reserveEligiblePriorities.includes(priority)) return true;
    return leadRoles.has(String(role).toLowerCase());
  }

  function activeDescendantRows(rows, rootLeaseId) {
    const childrenByParent = new Map();
    for (const row of rows) {
      if (!row.parent_lease_id) continue;
      if (!childrenByParent.has(row.parent_lease_id)) childrenByParent.set(row.parent_lease_id, []);
      childrenByParent.get(row.parent_lease_id).push(row);
    }
    const out = [];
    const seen = new Set([rootLeaseId]);
    const queue = [rootLeaseId];
    while (queue.length) {
      const id = queue.shift();
      for (const child of childrenByParent.get(id) ?? []) {
        if (child.state !== 'active' || seen.has(child.lease_id)) continue;
        seen.add(child.lease_id);
        out.push(child);
        queue.push(child.lease_id);
      }
    }
    return out;
  }

  /**
   * Expire every lease whose TTL elapsed and cascade invalidation to active
   * descendants of an invalid parent. Caller must hold a transaction.
   */
  function sweepExpiredTx(at) {
    const rows = stmt.all.all();
    const byId = new Map(rows.map((r) => [r.lease_id, r]));
    const memo = new Map();
    let count = 0;
    const expired = [];
    for (const row of rows) {
      if (row.state !== 'active') continue;
      const effective = effectiveStateOf(row, at, byId, memo);
      if (effective === 'active') continue;
      let endReason = 'ttl-elapsed';
      let cascade = false;
      if (row.expires_at > at) {
        cascade = true;
        endReason = effective === 'revoked' ? 'parent-revoked' : effective === 'released' ? 'parent-released' : 'parent-expired';
      }
      const changed = stmt.endLease.run(effective, at, at, endReason, row.lease_id);
      if (!changed.changes) continue;
      const endedRow = { ...row, state: effective, ended_at: at, updated_at: at, end_reason: endReason };
      count += 1;
      expired.push(leaseView(endedRow, effective));
      const eventType = effective === 'expired' ? 'expire' : effective;
      recordEvent(at, eventFromRow(row, eventType, eventType === 'expire' ? 'expire' : effective, effective, { endReason, cascade }));
    }
    return { at, count, expired };
  }

  function nextLeaseId() {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = leaseIdGenerator();
      if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > MAX_ID_LENGTH) {
        throw new GlobalSwarmAdmissionError('invalid-lease-id', 'leaseIdGenerator must return a non-empty string (max 200)');
      }
      if (!stmt.byId.get(candidate)) return candidate;
    }
    throw new GlobalSwarmAdmissionError('lease-id-collision', 'leaseIdGenerator did not produce a unique lease id');
  }

  function normalizeAcquire(input) {
    if (!isPlainObject(input)) throw inputError('acquire request must be an object');
    if (Object.prototype.hasOwnProperty.call(input, 'depth')) throw inputError('depth is server-derived and cannot be supplied');
    if (input.parentId !== undefined && input.parentId !== null) throw inputError('use parentLeaseId to link a child lease (parentId is the read-only parent agent id)');
    // Lenient field aliases; an explicit disagreement is a malformed request.
    const pick = (primary, alias) => {
      const a = input[primary];
      const b = input[alias];
      const hasA = a !== undefined && a !== null;
      const hasB = b !== undefined && b !== null;
      if (hasA && hasB && a !== b) throw inputError(`${primary} and ${alias} disagree`);
      return hasA ? a : (hasB ? b : undefined);
    };
    const agentId = normalizeString(pick('agentId', 'ownerId'), 'agentId', { required: true });
    const deviceId = normalizeString(pick('deviceId', 'device'), 'deviceId', { required: true });
    const role = normalizeString(input.role, 'role', { max: MAX_ROLE_LENGTH }) ?? 'worker';
    const roleKey = role.toLowerCase();
    let priority = null;
    if (input.priority !== undefined && input.priority !== null) {
      priority = normalizeString(input.priority, 'priority', { max: 32, required: true }).toLowerCase();
    } else {
      priority = leadRoles.has(roleKey) ? 'lead' : 'normal';
    }
    if (!PRIORITIES.includes(priority)) throw inputError(`priority must be one of ${PRIORITIES.join(', ')}`);
    let product = 'vanthor';
    const productRaw = pick('product', 'project');
    if (productRaw !== undefined) {
      product = normalizeString(productRaw, 'product', { max: MAX_PRODUCT_LENGTH, required: true }).toLowerCase();
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(product)) throw inputError('product must be a simple slug');
    const parentLeaseId = normalizeString(input.parentLeaseId, 'parentLeaseId');
    const taskId = normalizeString(input.taskId, 'taskId');
    const idempotencyKey = normalizeString(input.idempotencyKey, 'idempotencyKey', { max: MAX_IDEMPOTENCY_LENGTH });
    const ttlMs = normalizeTtl(input.ttlMs, defaultTtlMs, maxTtlMs);
    const fingerprint = createHash('sha256').update(JSON.stringify([
      'gsa-req-v1', agentId, deviceId, role, priority, product, parentLeaseId, taskId,
      input.ttlMs === undefined || input.ttlMs === null ? null : ttlMs,
    ])).digest('hex');
    return { agentId, deviceId, role, roleKey, priority, product, parentLeaseId, taskId, idempotencyKey, ttlMs, fingerprint };
  }

  function normalizeFenceRequest(input, { requireTtl = false } = {}) {
    if (!isPlainObject(input)) throw inputError('request must be an object');
    const leaseId = normalizeString(input.leaseId, 'leaseId', { required: true });
    const fencingToken = normalizeFence(input.fencingToken, 'fencingToken');
    const hasAgent = input.agentId !== undefined && input.agentId !== null;
    const agentId = hasAgent ? normalizeString(input.agentId, 'agentId', { required: true }) : null;
    let ttlMs = null;
    if (requireTtl) ttlMs = normalizeTtl(input.ttlMs, defaultTtlMs, maxTtlMs);
    return { leaseId, fencingToken, agentId, ttlMs };
  }

  function denied(reasonCode, details, at, extra = {}) {
    return {
      schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
      ok: false,
      decision: 'denied',
      admitted: false,
      governed: true,
      reasonCode,
      details: details ?? {},
      at,
      lease: null,
      ...extra,
    };
  }

  function admittedDecision(row, replayed, at) {
    return {
      schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
      ok: true,
      decision: 'admitted',
      admitted: true,
      governed: true,
      reasonCode: REASON.ADMITTED,
      replayed,
      at,
      lease: leaseHandle(row, 'active'),
    };
  }

  function rejectAcquire(at, req, reasonCode, details, existingLeaseId = null) {
    recordEvent(at, {
      type: 'reject', operation: 'acquire', leaseId: existingLeaseId,
      agentId: req.agentId, deviceId: req.deviceId, role: req.role, priority: req.priority,
      product: req.product, taskId: req.taskId, reasonCode, details,
    });
    return denied(reasonCode, details, at);
  }

  /**
   * Acquire one admission lease.
   * Request: { agentId, deviceId, role?, priority?, product?, parentLeaseId?,
   *            taskId?, idempotencyKey?, ttlMs? }
   * Returns a decision object; throws GlobalSwarmAdmissionError only for
   * malformed input or invalid configuration.
   */
  function acquire(input) {
    const req = normalizeAcquire(input);
    const at = nowValue(now);
    return withTransaction(() => {
      sweepExpiredTx(at);

      if (ungovernedProducts.has(req.product)) {
        recordEvent(at, {
          type: 'out-of-scope', operation: 'acquire', agentId: req.agentId, deviceId: req.deviceId,
          role: req.role, priority: req.priority, product: req.product, taskId: req.taskId,
          reasonCode: REASON.OUT_OF_SCOPE, details: { governed: false },
        });
        return {
          schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
          ok: true,
          decision: 'not-governed',
          admitted: true,
          governed: false,
          reasonCode: REASON.OUT_OF_SCOPE,
          product: req.product,
          at,
          lease: null,
        };
      }

      if (req.idempotencyKey) {
        const existing = stmt.byKey.get(req.idempotencyKey);
        if (existing) {
          if (existing.request_fingerprint !== req.fingerprint) {
            return rejectAcquire(at, req, REASON.IDEMPOTENCY_CONFLICT, {
              existingLeaseId: existing.lease_id,
            }, existing.lease_id);
          }
          const effective = effectiveFor(existing, at);
          if (effective === 'active') {
            recordEvent(at, {
              ...eventFromRow(existing, 'acquire', 'acquire', REASON.ADMITTED, { replayed: true }),
            });
            return admittedDecision(existing, true, at);
          }
          recordEvent(at, eventFromRow(existing, 'reject', 'acquire', effective, { replayed: true }));
          return denied(effective, { replayed: true }, at, { replayed: true, lease: leaseView(existing, effective) });
        }
      }

      if (req.priority === 'lead' && !leadRoles.has(req.roleKey)) {
        return rejectAcquire(at, req, REASON.FORBIDDEN, { detail: 'lead-priority-requires-configured-lead-role' });
      }

      const activeForAgent = stmt.activeByAgent.get(req.agentId);
      if (activeForAgent) {
        return rejectAcquire(at, req, REASON.DUPLICATE, { activeLeaseId: activeForAgent.lease_id }, activeForAgent.lease_id);
      }

      let parent = null;
      if (req.parentLeaseId) {
        parent = stmt.byId.get(req.parentLeaseId);
        const parentState = parent ? effectiveFor(parent, at) : 'missing';
        if (!parent || parentState !== 'active') {
          return rejectAcquire(at, req, REASON.PARENT_INVALID, {
            parentLeaseId: req.parentLeaseId, parentState: parent ? parentState : 'missing',
          });
        }
      }
      const depth = parent ? parent.depth + 1 : 0;
      if (maxDepth !== null && depth > maxDepth) {
        return rejectAcquire(at, req, REASON.MAX_DEPTH, { depth, maxDepth });
      }

      const deviceActive = stmt.deviceCount.get(req.deviceId).c;
      const deviceLimit = Object.prototype.hasOwnProperty.call(perDeviceLimits, req.deviceId)
        ? perDeviceLimits[req.deviceId] : null;
      if (deviceLimit !== null && deviceActive >= deviceLimit) {
        return rejectAcquire(at, req, REASON.DEVICE_LIMIT, { deviceId: req.deviceId, deviceActive, deviceLimit });
      }

      const activeCount = stmt.activeCount.get().c;
      if (activeCount >= maxGlobal) {
        return rejectAcquire(at, req, REASON.CAPACITY, { activeCount, maxGlobal });
      }
      if (leadReserve > 0 && activeCount >= maxGlobal - leadReserve && !isReserveEligible(req.roleKey, req.priority)) {
        return rejectAcquire(at, req, REASON.PRIORITY_RESERVE, {
          activeCount, maxGlobal, leadReserve,
          reservedFor: reserveEligiblePriorities,
        });
      }

      const leaseId = nextLeaseId();
      const stateRow = stmt.stateRow.get();
      const fencingToken = Number(stateRow.last_fencing_token) + 1;
      stmt.setToken.run(fencingToken, at);
      stmt.insertLease.run(
        leaseId, req.idempotencyKey, req.fingerprint, req.agentId, req.deviceId, req.role, req.priority,
        req.product, req.parentLeaseId, parent ? parent.agent_id : null, req.taskId, depth,
        fencingToken, at, at, at + req.ttlMs, at,
      );
      const created = stmt.byId.get(leaseId);
      recordEvent(at, eventFromRow(created, 'acquire', 'acquire', REASON.ADMITTED, {
        ttlMs: req.ttlMs, expiresAt: created.expires_at, replayed: false,
      }));
      return admittedDecision(created, false, at);
    });
  }

  function deniedWithLease(reasonCode, details, at, row, effective) {
    return { ...denied(reasonCode, details, at), lease: row ? leaseView(row, effective) : null };
  }

  /**
   * Renew an active lease. Requires leaseId + fencingToken (+ agentId match
   * when supplied). Extends expiresAt to now + ttlMs (default defaultTtlMs).
   */
  function renew(input) {
    const req = normalizeFenceRequest(input, { requireTtl: true });
    const at = nowValue(now);
    return withTransaction(() => {
      sweepExpiredTx(at);
      const row = stmt.byId.get(req.leaseId);
      if (!row) {
        recordEvent(at, { type: 'reject', operation: 'renew', leaseId: req.leaseId, agentId: req.agentId, reasonCode: REASON.NOT_FOUND });
        return denied(REASON.NOT_FOUND, { leaseId: req.leaseId }, at);
      }
      if (row.state !== 'active') {
        recordEvent(at, eventFromRow(row, 'reject', 'renew', row.state, { holderAgentId: req.agentId ?? null }));
        return deniedWithLease(row.state, { leaseId: req.leaseId }, at, row, row.state);
      }
      if (req.agentId && row.agent_id !== req.agentId) {
        recordEvent(at, eventFromRow(row, 'reject', 'renew', REASON.FORBIDDEN, { holderAgentId: req.agentId }));
        return deniedWithLease(REASON.FORBIDDEN, { leaseId: req.leaseId }, at, row, 'active');
      }
      if (row.fencing_token !== req.fencingToken) {
        recordEvent(at, eventFromRow(row, 'reject', 'renew', REASON.STALE_FENCING_TOKEN));
        return deniedWithLease(REASON.STALE_FENCING_TOKEN, { leaseId: req.leaseId }, at, row, 'active');
      }
      const expiresAt = at + req.ttlMs;
      const changed = stmt.updateLeaseExpiry.run(expiresAt, at, at, req.leaseId, req.fencingToken);
      if (!changed.changes) {
        return deniedWithLease(REASON.STALE_FENCING_TOKEN, { leaseId: req.leaseId }, at, row, row.state);
      }
      const updated = stmt.byId.get(req.leaseId);
      recordEvent(at, eventFromRow(updated, 'renew', 'renew', REASON.RENEWED, {
        ttlMs: req.ttlMs, expiresAt, previousExpiresAt: row.expires_at,
      }));
      return {
        schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
        ok: true,
        decision: 'renewed',
        renewed: true,
        governed: true,
        reasonCode: REASON.RENEWED,
        at,
        lease: leaseHandle(updated, 'active'),
      };
    });
  }

  /**
   * Release (complete) an active lease. Requires leaseId + fencingToken
   * (+ agentId match when supplied). Active descendants are released too.
   */
  function release(input) {
    const req = normalizeFenceRequest(input);
    const at = nowValue(now);
    let reason = null;
    if (isPlainObject(input) && input.reason !== undefined && input.reason !== null) {
      reason = normalizeString(input.reason, 'reason', { max: MAX_REASON_LENGTH });
    } else if (arguments.length > 1 && isPlainObject(arguments[1]) && arguments[1].reason !== undefined && arguments[1].reason !== null) {
      reason = normalizeString(arguments[1].reason, 'reason', { max: MAX_REASON_LENGTH });
    }
    return withTransaction(() => {
      sweepExpiredTx(at);
      const row = stmt.byId.get(req.leaseId);
      if (!row) {
        recordEvent(at, { type: 'reject', operation: 'release', leaseId: req.leaseId, agentId: req.agentId, reasonCode: REASON.NOT_FOUND });
        return denied(REASON.NOT_FOUND, { leaseId: req.leaseId }, at);
      }
      if (req.agentId && row.agent_id !== req.agentId) {
        recordEvent(at, eventFromRow(row, 'reject', 'release', REASON.FORBIDDEN, { holderAgentId: req.agentId }));
        return deniedWithLease(REASON.FORBIDDEN, { leaseId: req.leaseId }, at, row, row.state);
      }
      if (row.fencing_token !== req.fencingToken) {
        recordEvent(at, eventFromRow(row, 'reject', 'release', REASON.STALE_FENCING_TOKEN));
        return deniedWithLease(REASON.STALE_FENCING_TOKEN, { leaseId: req.leaseId }, at, row, row.state);
      }
      if (row.state !== 'active') {
        recordEvent(at, eventFromRow(row, 'reject', 'release', row.state));
        return deniedWithLease(row.state, { leaseId: req.leaseId }, at, row, row.state);
      }
      const descendants = activeDescendantRows(stmt.all.all(), row.lease_id);
      const cascaded = [];
      for (const child of descendants) {
        const changed = stmt.endLease.run('released', at, at, 'parent-released', child.lease_id);
        if (!changed.changes) continue;
        const endedChild = { ...child, state: 'released', ended_at: at, updated_at: at, end_reason: 'parent-released' };
        cascaded.push(leaseView(endedChild, 'released'));
        recordEvent(at, eventFromRow(child, 'release', 'release', REASON.RELEASED, { cascade: true, ancestorLeaseId: row.lease_id }));
      }
      stmt.endLease.run('released', at, at, reason ?? 'released', row.lease_id);
      const ended = stmt.byId.get(row.lease_id);
      recordEvent(at, eventFromRow(ended, 'release', 'release', REASON.RELEASED, { cascade: false, cascadedCount: cascaded.length }));
      return {
        schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
        ok: true,
        decision: 'released',
        released: true,
        governed: true,
        reasonCode: REASON.RELEASED,
        at,
        lease: leaseHandle(ended, 'released'),
        cascaded,
      };
    });
  }

  /**
   * Admin-only revocation. Does not need a fencing token (it removes a
   * holder's authority). Active descendants are revoked in the same
   * transaction. Idempotent for an already-revoked lease.
   */
  function revoke(leaseIdOrRequest, optionsOrUndefined) {
    let leaseId;
    let reason = null;
    if (typeof leaseIdOrRequest === 'string') {
      leaseId = normalizeString(leaseIdOrRequest, 'leaseId', { required: true });
      if (optionsOrUndefined && typeof optionsOrUndefined.reason === 'string') {
        reason = normalizeString(optionsOrUndefined.reason, 'reason', { max: MAX_REASON_LENGTH });
      }
    } else if (isPlainObject(leaseIdOrRequest)) {
      leaseId = normalizeString(leaseIdOrRequest.leaseId, 'leaseId', { required: true });
      if (leaseIdOrRequest.reason !== undefined && leaseIdOrRequest.reason !== null) {
        reason = normalizeString(leaseIdOrRequest.reason, 'reason', { max: MAX_REASON_LENGTH });
      }
    } else {
      throw inputError('revoke requires a leaseId string or a { leaseId, reason? } object');
    }
    const at = nowValue(now);
    return withTransaction(() => {
      sweepExpiredTx(at);
      const row = stmt.byId.get(leaseId);
      if (!row) return denied(REASON.NOT_FOUND, { leaseId }, at);
      if (row.state === 'revoked') {
        return {
          schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
          ok: true,
          decision: 'revoked',
          revoked: true,
          governed: true,
          reasonCode: REASON.REVOKED,
          idempotent: true,
          at,
          lease: leaseHandle(row, 'revoked'),
          cascaded: [],
        };
      }
      if (row.state !== 'active') return deniedWithLease(row.state, { leaseId }, at, row, row.state);
      const descendants = activeDescendantRows(stmt.all.all(), row.lease_id);
      const cascaded = [];
      for (const child of descendants) {
        const changed = stmt.endLease.run('revoked', at, at, 'parent-revoked', child.lease_id);
        if (!changed.changes) continue;
        const endedChild = { ...child, state: 'revoked', ended_at: at, updated_at: at, end_reason: 'parent-revoked' };
        cascaded.push(leaseView(endedChild, 'revoked'));
        recordEvent(at, eventFromRow(child, 'revoke', 'revoke', REASON.REVOKED, { cascade: true, ancestorLeaseId: row.lease_id, reason: reason ?? 'revoked' }));
      }
      stmt.endLease.run('revoked', at, at, reason ?? 'revoked', row.lease_id);
      const ended = stmt.byId.get(row.lease_id);
      recordEvent(at, eventFromRow(ended, 'revoke', 'revoke', REASON.REVOKED, { cascade: false, cascadedCount: cascaded.length, reason: reason ?? 'revoked' }));
      return {
        schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
        ok: true,
        decision: 'revoked',
        revoked: true,
        governed: true,
        reasonCode: REASON.REVOKED,
        idempotent: false,
        at,
        lease: leaseHandle(ended, 'revoked'),
        cascaded,
      };
    });
  }

  /**
   * Read-only fence check a dispatcher can call immediately before a commit or
   * external side effect. Does not sweep or write. Returns { valid, reasonCode }.
   */
  function verifyLease(input) {
    if (!isPlainObject(input)) throw inputError('verifyLease request must be an object');
    const leaseId = normalizeString(input.leaseId, 'leaseId', { required: true });
    const fencingToken = normalizeFence(input.fencingToken, 'fencingToken');
    const agentId = input.agentId === undefined || input.agentId === null
      ? null : normalizeString(input.agentId, 'agentId', { required: true });
    const at = nowValue(now);
    const row = stmt.byId.get(leaseId);
    if (!row) return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, valid: false, reasonCode: REASON.NOT_FOUND, at, lease: null };
    const effective = effectiveFor(row, at);
    const lease = leaseView(row, effective);
    if (effective !== 'active') return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, valid: false, reasonCode: effective, at, lease };
    if (row.fencing_token !== fencingToken) return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, valid: false, reasonCode: REASON.STALE_FENCING_TOKEN, at, lease };
    if (agentId && row.agent_id !== agentId) return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, valid: false, reasonCode: REASON.FORBIDDEN, at, lease };
    return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, valid: true, reasonCode: REASON.ACTIVE, at, lease };
  }

  /** Sweep expired leases (and orphaned descendants) explicitly. */
  function sweepExpired() {
    const at = nowValue(now);
    return withTransaction(() => {
      const result = sweepExpiredTx(at);
      return { schema: GLOBAL_SWARM_ADMISSION_SCHEMA, ok: true, at, ...result };
    });
  }

  /** Read-only global admission status for scheduler / Mission Control use. */
  function status() {
    const at = nowValue(now);
    const rows = stmt.all.all();
    const byId = new Map(rows.map((r) => [r.lease_id, r]));
    const memo = new Map();
    const active = rows.filter((r) => effectiveStateOf(r, at, byId, memo) === 'active');
    // Aggregate via Map first so an arbitrary agent-supplied device/role string
    // (including "__proto__") can never touch an object prototype.
    const deviceCounts = new Map();
    const priorityCounts = new Map();
    const roleCounts = new Map();
    for (const row of active) {
      deviceCounts.set(row.device_id, (deviceCounts.get(row.device_id) ?? 0) + 1);
      priorityCounts.set(row.priority, (priorityCounts.get(row.priority) ?? 0) + 1);
      roleCounts.set(row.role, (roleCounts.get(row.role) ?? 0) + 1);
    }
    const byDevice = Object.fromEntries(deviceCounts);
    const byPriority = Object.fromEntries(priorityCounts);
    const byRole = Object.fromEntries(roleCounts);
    const perDevice = Object.fromEntries(Object.entries(perDeviceLimits).map(([deviceId, limit]) => {
      const effectiveLimit = Math.min(limit, maxGlobal);
      const activeOnDevice = deviceCounts.get(deviceId) ?? 0;
      return [deviceId, {
        limit: effectiveLimit,
        active: activeOnDevice,
        remaining: Math.max(0, effectiveLimit - activeOnDevice),
      }];
    }));
    return {
      schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
      version: GLOBAL_SWARM_ADMISSION_VERSION,
      readOnly: true,
      at,
      iso: new Date(at).toISOString(),
      policy: policySnapshot(policy, mirrorAuditEvents),
      activeCount: active.length,
      byDevice,
      active: {
        total: active.length,
        governed: active.length,
        byDevice,
        byPriority,
        byRole,
      },
      capacity: {
        maxGlobal,
        leadReserve,
        normalCapacity: Math.max(0, maxGlobal - leadReserve),
        reserveEligibleActive: active.filter((row) => isReserveEligible(row.role.toLowerCase(), row.priority)).length,
        reservedSeatsInUse: Math.min(leadReserve, Math.max(0, active.length - Math.max(0, maxGlobal - leadReserve))),
        remaining: Math.max(0, maxGlobal - active.length),
      },
      perDevice,
      leases: active.map((row) => leaseView(row, 'active')),
      audit: auditCounts(),
    };
  }

  /**
   * Read-only bounded lease inventory. No fencing tokens are included.
   * options: { states?: string|string[], includeEnded?: boolean, limit?: number }
   */
  function inventory(options = {}) {
    if (!isPlainObject(options)) throw inputError('inventory options must be an object');
    const at = nowValue(now);
    const limit = options.limit === undefined ? 200 : options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw inputError('inventory limit must be an integer 1..1000');
    let wanted = null;
    const rawStates = options.states ?? (options.includeEnded ? null : ['active']);
    if (rawStates !== null && rawStates !== undefined) {
      const list = Array.isArray(rawStates) ? rawStates : [rawStates];
      if (!list.length) throw inputError('states must be a non-empty array of lease states');
      wanted = new Set();
      for (const state of list) {
        if (!GLOBAL_SWARM_ADMISSION_LEASE_STATES.includes(state)) throw inputError(`states entries must be one of ${GLOBAL_SWARM_ADMISSION_LEASE_STATES.join(', ')}`);
        wanted.add(state);
      }
    }
    const rows = stmt.all.all();
    const byId = new Map(rows.map((r) => [r.lease_id, r]));
    const memo = new Map();
    const leases = [];
    for (const row of rows) {
      const effective = effectiveStateOf(row, at, byId, memo);
      if (wanted && !wanted.has(effective)) continue;
      leases.push(leaseView(row, effective));
    }
    leases.sort((a, b) => (b.createdAt - a.createdAt) || (a.leaseId < b.leaseId ? -1 : 1));
    return {
      schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
      at,
      iso: new Date(at).toISOString(),
      readOnly: true,
      total: leases.length,
      activeCount: leases.filter((lease) => lease.state === 'active').length,
      leases: leases.slice(0, limit),
    };
  }

  /** Read-only single lease view (effective state; no fencing token). */
  function getLease(leaseId) {
    const id = normalizeString(leaseId, 'leaseId', { required: true });
    const at = nowValue(now);
    const row = stmt.byId.get(id);
    if (!row) return null;
    return leaseView(row, effectiveFor(row, at));
  }

  /** Read-only, newest-first bounded audit feed. */
  function listAuditEvents(options = {}) {
    if (!isPlainObject(options)) throw inputError('listAuditEvents options must be an object');
    let limit = options.limit === undefined ? 50 : options.limit;
    if (!Number.isInteger(limit) || limit < 1) throw inputError('audit limit must be a positive integer');
    limit = Math.min(limit, auditLimit, 1000);
    const type = options.type === undefined || options.type === null ? null : normalizeString(options.type, 'type', { max: 40 });
    const rows = type
      ? db.prepare('SELECT * FROM global_swarm_admission_events WHERE type = ? ORDER BY seq DESC LIMIT ?').all(type, limit)
      : db.prepare('SELECT * FROM global_swarm_admission_events ORDER BY seq DESC LIMIT ?').all(limit);
    return rows.map((row) => ({
      seq: Number(row.seq),
      at: row.at,
      iso: new Date(row.at).toISOString(),
      type: row.type,
      operation: row.operation,
      leaseId: row.lease_id ?? null,
      agentId: row.agent_id ?? null,
      deviceId: row.device_id ?? null,
      role: row.role ?? null,
      priority: row.priority ?? null,
      product: row.product ?? null,
      depth: row.depth ?? null,
      taskId: row.task_id ?? null,
      reasonCode: row.reason_code,
      details: JSON.parse(row.detail_json || '{}'),
    }));
  }

  /** Retained-event counters (bounded window). */
  function auditCounts() {
    const counts = { acquire: 0, reject: 0, renew: 0, release: 0, expire: 0, revoke: 0, 'out-of-scope': 0, total: 0 };
    for (const row of stmt.eventCounts.all()) {
      counts[row.type] = Number(row.n);
      counts.total += Number(row.n);
    }
    return counts;
  }

  const snapshot = policySnapshot(policy, mirrorAuditEvents);
  return Object.freeze({
    schema: GLOBAL_SWARM_ADMISSION_SCHEMA,
    policy: snapshot,
    getPolicy: () => snapshot,
    acquire,
    renew,
    release,
    revoke,
    verifyLease,
    sweepExpired,
    status,
    inventory,
    getLease,
    listAuditEvents,
    auditCounts,
  });
}

/**
 * Dispatch-seam helper: acquire BEFORE running the agent spawn/step and
 * release in a finally-equivalent path after completion. If admission is
 * denied the callback is not called. Ungoverned products (e.g. Kiorly) run
 * without a lease and nothing is counted. Re-throws the callback error after
 * releasing the lease.
 */
export async function withAdmittedSwarmLease(admission, request, run) {
  if (!admission || typeof admission.acquire !== 'function' || typeof admission.release !== 'function') {
    throw new GlobalSwarmAdmissionError('invalid-admission', 'withAdmittedSwarmLease requires a global swarm admission service');
  }
  if (typeof run !== 'function') throw inputError('run must be a function');
  const decision = admission.acquire(request);
  if (!decision.admitted) return { admitted: false, ran: false, decision, release: null, result: undefined };
  const lease = decision.lease ?? null;
  if (!lease) {
    const result = await run(null);
    return { admitted: true, ran: true, decision, release: null, result };
  }
  let result;
  let runError = null;
  try {
    result = await run(lease);
  } catch (error) {
    runError = error;
  }
  const release = admission.release({
    leaseId: lease.leaseId,
    fencingToken: lease.fencingToken,
    agentId: lease.agentId,
  });
  if (runError) throw runError;
  return { admitted: true, ran: true, decision, release, result };
}
