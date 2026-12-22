// Shall Control Center — V6.4 O03: safe repair collector + executor for the
// pure repair planner (repairPlanner.js).
//
// The planner proposes; this module is the host that:
//   1. collects read-only observations from the approved profile roots
//      (run/log/cache/temp/backup directories, PID metadata, lock, bounded
//      tail of allow-listed startup logs, diagnostics DB schema + port);
//   2. builds the deterministic plan (preview / ready / blocked / refused);
//   3. on apply, requires the owner's fingerprint-bound confirmation, collects
//      fresh observations, and refuses when the plan fingerprint no longer
//      matches (preview → apply TOCTOU on plan inputs);
//   4. re-checks every target (lstat, no symlink, realpath inside the approved
//      root, inode/size/mtime identity) before touching it;
//   5. for every destructive action, creates an exclusive backup copy inside
//      the approved backup root, verifies its SHA-256 + byte size, and only
//      then lets the planner promote the action to `ready`;
//   6. applies only allow-listed `ready` mutation actions, verifies the
//      expected post-condition, and records an append-only audit trail +
//      idempotency ledger in a dedicated `repair-audit.sqlite` database.
//
// The owner database is never opened, copied, rotated or deleted here: audit
// and ledger rows live in their own database file under the profile data dir
// (which is intentionally NOT an approved mutation root for the planner).
//
// No arbitrary shell, process signalling, file-content editing, recursive
// delete, permission/ownership change or network access exists in this module.

import {
  accessSync, closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  planRepairs, validateRepairPlan, DEFAULT_REPAIR_POLICY, REPAIR_ISSUE_CODES,
} from './repairPlanner.js';
// Only the read-only PID metadata validator is reused; importing shall.mjs has
// no side effects (its CLI entry point is guarded).
import { readPidFile as readRuntimePidFile } from '../../../scripts/shall.mjs';

export const REPAIR_API_LIMITS = Object.freeze({
  maxJsonBodyBytes: 64 * 1024,
  maxInventoryEntries: 513,
  maxLogEntries: 257,
  maxStartupLogFiles: 8,
  maxStartupLogBytesPerFile: 64 * 1024,
  maxStartupLogBytesTotal: 256 * 1024,
  maxApplyActions: 16,
  maxBackupBytesPerFile: 64 * 1024 * 1024,
  maxBackupBytesTotal: 64 * 1024 * 1024,
  maxAuditRecords: 500,
  maxAuditQuery: 200,
});

const ROOT_KEYS = Object.freeze(['dataDir', 'backupDir', 'runDir', 'logDir', 'cacheDir', 'tempDir']);
const APPROVED_ROOT_KEYS = Object.freeze(['backupDir', 'runDir', 'logDir', 'cacheDir', 'tempDir']);
const MUTATION_TARGET_ROOTS = Object.freeze(['runDir', 'logDir', 'cacheDir', 'tempDir']);
const MUTATION_KINDS = Object.freeze([
  'remove-stale-pid', 'remove-stale-lock', 'rotate-log', 'prune-cache', 'prune-temp', 'create-directory',
]);
const DELETE_KINDS = Object.freeze(['remove-stale-pid', 'remove-stale-lock', 'prune-cache', 'prune-temp']);
const LOG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.log$/;
const LOG_ARCHIVE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.log\.\d+$/;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const SAFE_CONFIRMED_BY_RE = /^[A-Za-z0-9][A-Za-z0-9 ._@-]{0,63}$/;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NOFOLLOW_ERRORS = new Set(['ELOOP', 'ENOTDIR']);

// Fixed, read-only startup-log signals. Log text is untrusted: it is read in a
// bounded tail window and only these static issue codes are ever derived from
// it — no log line, message, path or token is copied into the plan/audit.
const STARTUP_LOG_SIGNALS = Object.freeze([
  Object.freeze({ code: 'port-conflict', re: /EADDRINUSE|address already in use/i }),
  Object.freeze({ code: 'crash-loop', re: /Uncaught Exception|uncaughtException|unhandledRejection|FATAL ERROR/i }),
  Object.freeze({ code: 'database-integrity', re: /SQLITE_CORRUPT|database disk image is malformed|Integrity check failed/i }),
  Object.freeze({ code: 'dependency-missing', re: /ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module/i }),
  Object.freeze({ code: 'restart-required', re: /restart required/i }),
]);
// A failed diagnostic check that has no allow-listed repair code is passed as
// an unknown issue code (never echoed by the planner) so the plan is refused
// instead of silently ignoring a failure.
const DIAGNOSTIC_UNMAPPED_FAILURE = 'diagnostics-unmapped-failure';
const KNOWN_ISSUE_CODE_SET = new Set(REPAIR_ISSUE_CODES);

const AUDIT_EVENT = 'repair.apply';
const AUDIT_DB_FILENAME = 'repair-audit.sqlite';

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isInside(child, root) {
  if (typeof child !== 'string' || typeof root !== 'string') return false;
  if (child === root) return true;
  return child.startsWith(root === '/' ? '/' : `${root}/`);
}

function isSafeRelativePath(relativePath, { maxLength = 600 } = {}) {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > maxLength) return false;
  if (/[\u0000-\u001F\u007F\\]/.test(relativePath)) return false;
  for (const part of relativePath.split('/')) {
    if (part === '' || part === '.' || part === '..' || part.length > 200) return false;
  }
  return true;
}

function isSafeConfirmedBy(value) {
  return typeof value === 'string' && value.length > 0 && SAFE_CONFIRMED_BY_RE.test(value) && !/ {2,}/.test(value);
}

function normalizeRootPaths(rawRoots) {
  if (!isPlainObject(rawRoots)) throw new Error('repair roots must be an object');
  const out = {};
  for (const key of ROOT_KEYS) {
    const value = rawRoots[key];
    if (typeof value !== 'string' || value.length === 0 || value.length > 1024 || value.includes('\0') || value.includes('\\') || !isAbsolute(value)) {
      throw new Error(`repair root ${key} must be an absolute POSIX path`);
    }
    out[key] = resolve(value);
  }
  return out;
}

function normalizePolicy(rawPolicy) {
  const policy = { ...DEFAULT_REPAIR_POLICY };
  if (rawPolicy === undefined || rawPolicy === null) return policy;
  if (!isPlainObject(rawPolicy)) throw new Error('repair policy must be an object');
  for (const key of Object.keys(policy)) {
    if (rawPolicy[key] === undefined) continue;
    if (typeof rawPolicy[key] !== 'number' || !Number.isFinite(rawPolicy[key]) || rawPolicy[key] < 1) {
      throw new Error(`repair policy ${key} must be a positive finite number`);
    }
    policy[key] = rawPolicy[key];
  }
  return policy;
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error && error.code === 'EPERM'; }
}

function errorCode(error) {
  return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : null;
}

function safeLstat(path) {
  try {
    const stat = lstatSync(path);
    return { stat };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { stat: null };
    return { stat: null, error: errorCode(error) ?? 'error' };
  }
}

function canonicalRoot(absPath) {
  const looked = safeLstat(absPath);
  if (looked.stat) {
    let realPath = absPath;
    try { realPath = realpathSync(absPath); } catch { realPath = absPath; }
    return { path: absPath, realPath, lstat: looked.stat };
  }
  let realPath = absPath;
  try { realPath = join(realpathSync(dirname(absPath)), basename(absPath)); } catch { realPath = absPath; }
  return { path: absPath, realPath, lstat: null };
}

function canWrite(path) {
  try { accessSync(path, constants.W_OK); return true; } catch { return false; }
}

function observeEntry(absPath, { mtime = false } = {}) {
  const looked = safeLstat(absPath);
  if (!looked.stat) {
    return {
      observation: { path: absPath, realPath: absPath, exists: false, isSymlink: false, isFile: false },
      state: null,
    };
  }
  const stat = looked.stat;
  let realPath = absPath;
  try { realPath = realpathSync(absPath); } catch { realPath = absPath; }
  const observation = {
    path: absPath,
    realPath,
    exists: true,
    isSymlink: stat.isSymbolicLink(),
    isFile: stat.isFile(),
    bytes: stat.size,
  };
  if (mtime) observation.mtimeMs = stat.mtimeMs;
  return {
    observation,
    state: {
      dev: Number(stat.dev), ino: Number(stat.ino), size: stat.size, mtimeMs: stat.mtimeMs,
      isFile: stat.isFile(), isSymlink: stat.isSymbolicLink(),
    },
    error: looked.error ?? null,
  };
}

function readJsonFileBounded(absPath, maxBytes) {
  let fd;
  try {
    fd = openSync(absPath, constants.O_RDONLY | O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, read);
      if (n <= 0) break;
      read += n;
    }
    if (read !== buffer.length) return null;
    return JSON.parse(buffer.toString('utf8'));
  } catch { return null; } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function readTailBounded(absPath, maxBytes) {
  let fd;
  try {
    fd = openSync(absPath, constants.O_RDONLY | O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, maxBytes);
    if (length <= 0) return '';
    const start = stat.size - length;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buffer, read, length - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    return buffer.subarray(0, read).toString('utf8');
  } catch { return null; } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function sha256FileNoFollow(absPath, maxBytes) {
  let fd;
  try {
    fd = openSync(absPath, constants.O_RDONLY | O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return null;
      hash.update(buffer.subarray(0, n));
    }
    return { sha256: hash.digest('hex'), bytes: total };
  } catch { return null; } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function writeAllSync(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset, null);
    if (written <= 0) throw new Error('short write');
    offset += written;
  }
}

function safeDiagnosticCodes(report) {
  const result = {
    available: false,
    overall: null,
    counts: null,
    knownCodes: [],
    unmappedFailure: false,
    database: { migrations: null, ready: null, integrityOk: null },
    port: { port: null, availability: null, conflict: null },
  };
  if (!report || typeof report !== 'object') return result;
  result.available = true;
  if (typeof report.overall?.status === 'string' && /^[a-z-]{1,32}$/.test(report.overall.status)) result.overall = report.overall.status;
  if (report.counts && typeof report.counts === 'object') {
    const counts = {};
    for (const key of ['pass', 'warn', 'fail', 'untested', 'total']) {
      if (typeof report.counts[key] === 'number' && Number.isFinite(report.counts[key])) counts[key] = report.counts[key];
    }
    result.counts = counts;
  }
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const known = new Set();
  for (const check of checks) {
    if (!isPlainObject(check)) continue;
    const codes = Array.isArray(check.details?.codes)
      ? check.details.codes.filter((code) => typeof code === 'string')
      : [];
    let knownForCheck = false;
    for (const code of codes) {
      if (KNOWN_ISSUE_CODE_SET.has(code)) { known.add(code); knownForCheck = true; }
      else if (check.status === 'fail') result.unmappedFailure = true;
    }
    if (check.status === 'fail' && codes.length === 0) result.unmappedFailure = true;
    if (check.id === 'database' && isPlainObject(check.details)) {
      const details = check.details;
      if (typeof details.migrations === 'number' && Number.isFinite(details.migrations)) result.database.migrations = details.migrations;
      if (typeof details.ready === 'boolean') result.database.ready = details.ready;
      if (typeof details.integrityOk === 'boolean') result.database.integrityOk = details.integrityOk;
    }
    if (check.id === 'port' && isPlainObject(check.details)) {
      const details = check.details;
      if (Number.isInteger(details.port) && details.port >= 0 && details.port <= 65535) result.port.port = details.port;
      if (['available', 'in_use', 'denied', 'error', 'unknown'].includes(details.availability)) result.port.availability = details.availability;
      if (typeof details.conflict === 'boolean') result.port.conflict = details.conflict;
    }
  }
  result.knownCodes = [...known].sort();
  return result;
}

function isPreviewableAction(action) {
  return Boolean(
    action && action.mutation === true
      && (action.state === 'needs-confirmation' || action.state === 'ready')
      && MUTATION_KINDS.includes(action.kind),
  );
}

function sanitizeDiagnosticCounts(counts) {
  return counts ?? null;
}

export function createRepairService(options = {}) {
  if (!isPlainObject(options)) throw new Error('repair service options must be an object');
  const roots = normalizeRootPaths(options.roots);
  const policy = normalizePolicy(options.policy);
  const nowMsProvider = typeof options.now === 'function' ? options.now : () => Date.now();
  const isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive : defaultIsPidAlive;
  const diagnosticsProvider = typeof options.diagnostics === 'function' ? options.diagnostics : null;
  const auditDbPath = options.auditDbPath === undefined ? join(roots.dataDir, AUDIT_DB_FILENAME) : options.auditDbPath;
  if (typeof auditDbPath !== 'string' || !isAbsolute(auditDbPath)) throw new Error('repair audit database path must be absolute');
  let applyInFlight = false;

  const nowMs = () => {
    const value = nowMsProvider();
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) throw new Error('repair clock returned an invalid time');
    return ms;
  };
  const iso = (ms) => new Date(ms).toISOString();

  // -----------------------------------------------------------------------
  // Dedicated audit + ledger database (never the owner database)
  // -----------------------------------------------------------------------

  function ensureAuditSchema(db) {
    db.exec(`
      PRAGMA busy_timeout = 1000;
      CREATE TABLE IF NOT EXISTS repair_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        plan_fingerprint TEXT,
        status TEXT NOT NULL,
        code TEXT,
        record_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS repair_ledger (
        idempotency_key TEXT PRIMARY KEY,
        plan_fingerprint TEXT NOT NULL,
        action_kind TEXT NOT NULL,
        target_root TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        backup_relative_path TEXT,
        applied_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS repair_audit_fingerprint ON repair_audit(plan_fingerprint);
    `);
  }

  function readLedgerKeys() {
    if (!existsSync(auditDbPath)) return [];
    let db;
    try {
      db = new DatabaseSync(auditDbPath, { readOnly: true });
      // rotate-log keys are intentionally not fed back to the planner: its key
      // is only the log name, so a ledger hit would block every future rotation
      // of a recreated log. Natural observations handle rotation idempotency.
      const rows = db.prepare(
        "SELECT idempotency_key AS key FROM repair_ledger WHERE action_kind <> 'rotate-log' ORDER BY rowid DESC LIMIT 256",
      ).all();
      return rows.map((row) => row.key).filter((key) => typeof key === 'string' && key.length > 0);
    } catch { return []; } finally {
      if (db) { try { db.close(); } catch { /* ignore */ } }
    }
  }

  function insertLedgerRow(db, { key, planFingerprint, actionKind, targetRoot, relativePath, backupRelativePath, appliedAt }) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 128) return false;
    db.prepare(`INSERT OR IGNORE INTO repair_ledger
      (idempotency_key, plan_fingerprint, action_kind, target_root, relative_path, backup_relative_path, applied_at)
      VALUES (?,?,?,?,?,?,?)`).run(
      key, planFingerprint, actionKind, targetRoot, relativePath, backupRelativePath ?? null, appliedAt,
    );
    return true;
  }

  function insertAuditRecord(record) {
    let db;
    try {
      if (!existsSync(auditDbPath)) mkdirSync(dirname(auditDbPath), { recursive: true });
      db = new DatabaseSync(auditDbPath);
      ensureAuditSchema(db);
      const json = JSON.stringify(record);
      const info = db.prepare(
        'INSERT INTO repair_audit (at, plan_fingerprint, status, code, record_json) VALUES (?,?,?,?,?)',
      ).run(record.at, record.planFingerprint ?? null, record.status, record.code ?? null, json);
      const id = Number(info.lastInsertRowid);
      db.prepare(
        'DELETE FROM repair_audit WHERE id NOT IN (SELECT id FROM repair_audit ORDER BY id DESC LIMIT ?)',
      ).run(REPAIR_API_LIMITS.maxAuditRecords);
      return { ...record, id };
    } finally {
      if (db) { try { db.close(); } catch { /* ignore */ } }
    }
  }

  function auditRecords({ limit, planFingerprint } = {}) {
    let safeLimit = 50;
    if (limit !== undefined && limit !== null && limit !== '') {
      const parsed = Number(limit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > REPAIR_API_LIMITS.maxAuditQuery) {
        return { status: 400, body: { ok: false, error: `limit must be an integer from 1 to ${REPAIR_API_LIMITS.maxAuditQuery}`, code: 'repair/invalid-query' } };
      }
      safeLimit = parsed;
    }
    let filter = null;
    if (planFingerprint !== undefined && planFingerprint !== null && planFingerprint !== '') {
      if (typeof planFingerprint !== 'string' || !FINGERPRINT_RE.test(planFingerprint)) {
        return { status: 400, body: { ok: false, error: 'planFingerprint must be 64 lowercase hex characters', code: 'repair/invalid-query' } };
      }
      filter = planFingerprint;
    }
    if (!existsSync(auditDbPath)) {
      return { status: 200, body: { records: [], count: 0, total: 0, limit: safeLimit, planFingerprint: filter } };
    }
    let db;
    try {
      db = new DatabaseSync(auditDbPath, { readOnly: true });
      let rows;
      let totalRow;
      try {
        if (filter) {
          rows = db.prepare('SELECT id, record_json FROM repair_audit WHERE plan_fingerprint = ? ORDER BY id DESC LIMIT ?').all(filter, safeLimit);
          totalRow = db.prepare('SELECT COUNT(*) AS c FROM repair_audit WHERE plan_fingerprint = ?').get(filter);
        } else {
          rows = db.prepare('SELECT id, record_json FROM repair_audit ORDER BY id DESC LIMIT ?').all(safeLimit);
          totalRow = db.prepare('SELECT COUNT(*) AS c FROM repair_audit').get();
        }
      } catch {
        // No audit table yet (file exists but was never used for apply).
        return { status: 200, body: { records: [], count: 0, total: 0, limit: safeLimit, planFingerprint: filter } };
      }
      const records = [];
      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.record_json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) records.push({ ...parsed, id: row.id });
        } catch { /* skip corrupt row */ }
      }
      return { status: 200, body: { records, count: records.length, total: Number(totalRow?.c ?? records.length), limit: safeLimit, planFingerprint: filter } };
    } finally {
      if (db) { try { db.close(); } catch { /* ignore */ } }
    }
  }

  // -----------------------------------------------------------------------
  // Read-only observation collection
  // -----------------------------------------------------------------------

  async function collectSnapshot(requestUrl) {
    const generatedAtMs = nowMs();
    const generatedAt = iso(generatedAtMs);
    const rootInfo = {};
    for (const key of ROOT_KEYS) rootInfo[key] = canonicalRoot(roots[key]);

    const approvedRoots = {};
    for (const key of APPROVED_ROOT_KEYS) {
      approvedRoots[key] = { path: rootInfo[key].path, realPath: rootInfo[key].realPath };
    }
    const rootPaths = {};
    for (const key of ROOT_KEYS) rootPaths[key] = rootInfo[key].path;

    const observations = {};
    const stateByPath = Object.create(null);
    const realPathByPath = Object.create(null);
    const filesystemCodes = new Set();
    const tracked = (obsPath, observed) => {
      if (observed.observation.exists) {
        realPathByPath[obsPath] = observed.observation.realPath;
        if (observed.state) stateByPath[obsPath] = observed.state;
      }
      return observed.observation;
    };

    // --- PID metadata (read-only) ---------------------------------------
    // A symlinked run root is never traversed to read metadata: the missing-
    // directory observation below already refuses the symlinked root.
    const runRootIsDir = Boolean(rootInfo.runDir.lstat && rootInfo.runDir.lstat.isDirectory() && !rootInfo.runDir.lstat.isSymbolicLink());
    const pidPath = join(rootInfo.runDir.path, 'local-runtime.json');
    const pidObserved = observeEntry(pidPath);
    const pidObservation = tracked(pidPath, pidObserved);
    if (runRootIsDir && pidObservation.exists && pidObservation.isFile && !pidObservation.isSymlink && pidObservation.bytes <= 64 * 1024) {
      let info = null;
      try { info = readRuntimePidFile(pidPath); } catch { info = null; }
      if (info && info.exists && info.metadata) {
        const metadata = info.metadata;
        pidObservation.schemaVersion = metadata.schema;
        pidObservation.pid = metadata.pid;
        pidObservation.state = metadata.state;
        let alive;
        try { alive = isPidAlive(metadata.pid); } catch { alive = undefined; }
        if (typeof alive === 'boolean') pidObservation.pidAlive = alive;
        if (alive === false) filesystemCodes.add('stale-pid');
      }
    }
    observations.pidMetadata = pidObservation;

    // --- Operations lock (read-only) ------------------------------------
    const lockPath = join(rootInfo.runDir.path, 'local-runtime.lock');
    const lockObserved = observeEntry(lockPath);
    const lockObservation = tracked(lockPath, lockObserved);
    if (runRootIsDir && lockObservation.exists && lockObservation.isFile && !lockObservation.isSymlink && lockObservation.bytes <= 64 * 1024) {
      const data = readJsonFileBounded(lockPath, 64 * 1024);
      if (data && Number.isInteger(data.pid) && data.pid > 0) {
        lockObservation.ownerPid = data.pid;
        let alive;
        try { alive = isPidAlive(data.pid); } catch { alive = undefined; }
        if (typeof alive === 'boolean') lockObservation.ownerAlive = alive;
        if (alive === false) filesystemCodes.add('stale-lock');
      }
    }
    observations.lockFile = lockObservation;

    // --- Log directory inventory + bounded startup-log signal scan -------
    const logRootIsDir = Boolean(rootInfo.logDir.lstat && rootInfo.logDir.lstat.isDirectory() && !rootInfo.logDir.lstat.isSymbolicLink());
    if (logRootIsDir) {
      let names = [];
      try { names = readdirSync(rootInfo.logDir.path, { withFileTypes: true }).map((entry) => entry.name).sort(); }
      catch { names = null; }
      if (Array.isArray(names)) {
        const selected = names.slice(0, REPAIR_API_LIMITS.maxLogEntries);
        const logObservations = [];
        let oversized = false;
        let startupBytes = 0;
        let startupFiles = 0;
        for (const name of selected) {
          const absPath = join(rootInfo.logDir.path, name);
          const observed = observeEntry(absPath);
          const observation = tracked(absPath, observed);
          logObservations.push(observation);
          if (observation.exists && observation.isFile && !observation.isSymlink) {
            if (typeof observation.bytes === 'number' && observation.bytes > policy.logMaxBytes) oversized = true;
            // Startup/agent logs: only direct-child allow-listed `.log` names,
            // inside the approved root realpath, read as a bounded tail.
            if ((LOG_NAME_RE.test(name) || LOG_ARCHIVE_RE.test(name)) === false) continue;
            if (!LOG_NAME_RE.test(name)) continue;
            if (startupFiles >= REPAIR_API_LIMITS.maxStartupLogFiles) continue;
            if (!isInside(observation.realPath, rootInfo.logDir.realPath)) continue;
            const budget = Math.min(
              REPAIR_API_LIMITS.maxStartupLogBytesPerFile,
              REPAIR_API_LIMITS.maxStartupLogBytesTotal - startupBytes,
            );
            if (budget <= 0) continue;
            const tail = readTailBounded(absPath, budget);
            if (tail === null) continue;
            startupFiles += 1;
            startupBytes += Buffer.byteLength(tail, 'utf8');
            for (const signal of STARTUP_LOG_SIGNALS) {
              if (signal.re.test(tail)) filesystemCodes.add(signal.code);
            }
          }
        }
        observations.logs = logObservations;
        if (oversized) filesystemCodes.add('log-oversized');
      }
    }

    // --- Cache / temp inventories ---------------------------------------
    const scanCleanupDir = (rootKey, observationKey, issueCode, maxAgeMs) => {
      const root = rootInfo[rootKey];
      if (!root.lstat || !root.lstat.isDirectory() || root.lstat.isSymbolicLink()) return;
      let names = [];
      try { names = readdirSync(root.path, { withFileTypes: true }).map((entry) => entry.name).sort(); }
      catch { return; }
      const selected = names.slice(0, REPAIR_API_LIMITS.maxInventoryEntries);
      const entries = [];
      let expired = false;
      for (const name of selected) {
        const absPath = join(root.path, name);
        const observed = observeEntry(absPath, { mtime: true });
        const observation = tracked(absPath, observed);
        entries.push(observation);
        if (observation.exists && observation.isFile && !observation.isSymlink
          && Number.isFinite(observation.mtimeMs) && observation.mtimeMs <= generatedAtMs - maxAgeMs) {
          expired = true;
        }
      }
      observations[observationKey] = entries;
      if (expired) filesystemCodes.add(issueCode);
    };
    scanCleanupDir('cacheDir', 'cacheEntries', 'cache-expired', policy.cacheMaxAgeMs);
    scanCleanupDir('tempDir', 'tempEntries', 'temp-expired', policy.tempMaxAgeMs);

    // --- Directory observations (approved roots only; dataDir is never a target)
    const directories = [];
    for (const key of APPROVED_ROOT_KEYS) {
      const root = rootInfo[key];
      const exists = Boolean(root.lstat);
      const isDirectory = Boolean(root.lstat && root.lstat.isDirectory());
      const isSymlink = Boolean(root.lstat && root.lstat.isSymbolicLink());
      const parentPath = dirname(root.path);
      const parentLooked = safeLstat(parentPath);
      const parentExists = Boolean(parentLooked.stat);
      const parentIsSymlink = Boolean(parentLooked.stat && parentLooked.stat.isSymbolicLink());
      let parentRealPath = null;
      let writable = false;
      if (parentExists) {
        try { parentRealPath = realpathSync(parentPath); } catch { parentRealPath = null; }
        writable = Boolean(parentLooked.stat.isDirectory() && canWrite(parentPath));
      }
      directories.push({
        root: key, exists, isDirectory, isSymlink,
        parentExists, parentIsSymlink, ...(parentRealPath ? { parentRealPath } : {}), writable,
      });
      if (!exists || !isDirectory || isSymlink) filesystemCodes.add('missing-directory');
    }
    observations.directories = directories;

    // --- Shared backup root observation ---------------------------------
    const backupRoot = rootInfo.backupDir;
    const backupExists = Boolean(backupRoot.lstat);
    observations.backupDir = {
      path: backupRoot.path,
      realPath: backupRoot.realPath,
      exists: backupExists,
      isDirectory: Boolean(backupRoot.lstat && backupRoot.lstat.isDirectory()),
      isSymlink: Boolean(backupRoot.lstat && backupRoot.lstat.isSymbolicLink()),
      writable: Boolean(backupRoot.lstat && backupRoot.lstat.isDirectory() && !backupRoot.lstat.isSymbolicLink() && canWrite(backupRoot.path)),
    };

    // --- Diagnostics report mapping (DB schema, port and known repair codes)
    let diagnostic = safeDiagnosticCodes(null);
    if (diagnosticsProvider) {
      try {
        const report = await diagnosticsProvider(requestUrl);
        diagnostic = safeDiagnosticCodes(report);
      } catch { diagnostic = safeDiagnosticCodes(null); }
    }
    const diagnosticKnown = new Set(diagnostic.knownCodes);
    const diagnosticCodes = [...diagnosticKnown];
    if (diagnostic.unmappedFailure) diagnosticCodes.push(DIAGNOSTIC_UNMAPPED_FAILURE);

    const issues = [...new Set([...filesystemCodes, ...diagnosticCodes])].sort();

    return {
      generatedAt,
      generatedAtMs,
      issues,
      approvedRoots,
      observations,
      stateByPath,
      realPathByPath,
      rootInfo,
      rootPaths,
      diagnostic: {
        available: diagnostic.available,
        overall: diagnostic.overall,
        counts: sanitizeDiagnosticCounts(diagnostic.counts),
        mappedIssues: [...diagnosticKnown].sort(),
        unmappedFailure: diagnostic.unmappedFailure,
      },
      filesystemIssues: [...filesystemCodes].sort(),
      profileFacts: { database: diagnostic.database, port: diagnostic.port },
    };
  }

  function planForSnapshot(snapshot, approval) {
    const input = {
      generatedAt: snapshot.generatedAt,
      issues: snapshot.issues,
      approvedRoots: snapshot.approvedRoots,
      policy: { ...policy },
      observations: snapshot.observations,
      appliedActionKeys: readLedgerKeys(),
    };
    if (approval !== undefined) input.approval = approval;
    const plan = planRepairs(input);
    const validation = validateRepairPlan(plan);
    if (!validation.valid) throw new Error('repair planner produced an invalid plan');
    return plan;
  }

  function previewBody(snapshot, plan) {
    return {
      ok: true,
      plan,
      fingerprint: plan.fingerprint,
      status: plan.status,
      diagnostics: snapshot.diagnostic,
      sources: {
        filesystemIssues: snapshot.filesystemIssues,
        diagnosticsIssues: snapshot.diagnostic.mappedIssues,
        diagnosticUnmappedFailure: snapshot.diagnostic.unmappedFailure,
      },
      profile: snapshot.profileFacts,
      executionLimits: {
        maxApplyActions: REPAIR_API_LIMITS.maxApplyActions,
        maxBackupBytesPerFile: REPAIR_API_LIMITS.maxBackupBytesPerFile,
        maxBackupBytesTotal: REPAIR_API_LIMITS.maxBackupBytesTotal,
        maxAuditQuery: REPAIR_API_LIMITS.maxAuditQuery,
      },
    };
  }

  async function preview({ requestUrl } = {}) {
    try {
      const snapshot = await collectSnapshot(requestUrl);
      const plan = planForSnapshot(snapshot);
      return { status: 200, body: previewBody(snapshot, plan) };
    } catch {
      return { status: 500, body: { ok: false, error: 'repair preview unavailable', code: 'repair/preview-failed' } };
    }
  }

  // -----------------------------------------------------------------------
  // Apply-time preflight + filesystem mutation helpers
  // -----------------------------------------------------------------------

  function approvedRootFor(snapshot, rootKey) {
    if (!APPROVED_ROOT_KEYS.includes(rootKey)) return null;
    return snapshot.approvedRoots[rootKey] ?? null;
  }

  function actionTargetCheck(snapshot, action) {
    if (!action || action.mutation !== true || !MUTATION_KINDS.includes(action.kind)) return { ok: false, code: 'repair/action-not-allowed' };
    if (!action.target || typeof action.target !== 'object') return { ok: false, code: 'repair/action-not-allowed' };
    const { root: rootKey, relativePath } = action.target;
    if (!MUTATION_TARGET_ROOTS.includes(rootKey)) return { ok: false, code: 'repair/action-not-allowed' };
    const root = approvedRootFor(snapshot, rootKey);
    if (!root) return { ok: false, code: 'repair/action-not-allowed' };
    if (typeof relativePath !== 'string') return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'create-directory') {
      if (relativePath !== '' || action.requires?.backup === true) return { ok: false, code: 'repair/action-not-allowed' };
      return { ok: true, rootKey, relativePath, rootPath: root.path, absPath: root.path };
    }
    if (!isSafeRelativePath(relativePath) || relativePath.includes('/')) return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'remove-stale-pid' && !(rootKey === 'runDir' && relativePath === 'local-runtime.json')) return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'remove-stale-lock' && !(rootKey === 'runDir' && relativePath === 'local-runtime.lock')) return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'rotate-log' && !(rootKey === 'logDir' && LOG_NAME_RE.test(relativePath))) return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'prune-cache' && rootKey !== 'cacheDir') return { ok: false, code: 'repair/action-not-allowed' };
    if (action.kind === 'prune-temp' && rootKey !== 'tempDir') return { ok: false, code: 'repair/action-not-allowed' };
    // Every destructuring path here is a single direct child under its approved root.
    const absPath = join(root.path, relativePath);
    if (!isInside(absPath, root.path)) return { ok: false, code: 'repair/action-not-allowed' };
    if (DELETE_KINDS.includes(action.kind)) {
      if (action.requires?.backup !== true || !action.backup || action.backup.required !== true || action.backup.root !== 'backupDir'
        || !isSafeRelativePath(action.backup.relativePath)) return { ok: false, code: 'repair/action-not-allowed' };
      const backupParts = action.backup.relativePath.split('/');
      if (backupParts[0] !== 'repairs' || backupParts.length < 2 || !backupParts[backupParts.length - 1].endsWith('.bak')) {
        return { ok: false, code: 'repair/action-not-allowed' };
      }
      const backupRoot = approvedRootFor(snapshot, 'backupDir');
      if (!backupRoot) return { ok: false, code: 'repair/action-not-allowed' };
      const backupAbsPath = join(backupRoot.path, ...backupParts);
      if (!isInside(backupAbsPath, backupRoot.path)) return { ok: false, code: 'repair/action-not-allowed' };
      return { ok: true, rootKey, relativePath, rootPath: root.path, absPath, backupRootPath: backupRoot.path, backupRootReal: backupRoot.realPath, backupAbsPath };
    }
    if (action.requires?.backup === true) return { ok: false, code: 'repair/action-not-allowed' };
    return { ok: true, rootKey, relativePath, rootPath: root.path, absPath };
  }

  function stateMatches(snapshot, absPath) {
    const expected = snapshot.stateByPath[absPath];
    if (!expected) return false;
    const looked = safeLstat(absPath);
    if (looked.error || !looked.stat) return false;
    const stat = looked.stat;
    if (stat.isSymbolicLink() || !stat.isFile() || expected.isSymlink || !expected.isFile) return false;
    if (Number(stat.dev) !== expected.dev || Number(stat.ino) !== expected.ino) return false;
    if (stat.size !== expected.size) return false;
    if (Math.abs(stat.mtimeMs - expected.mtimeMs) > 0.001) return false;
    let realPath;
    try { realPath = realpathSync(absPath); } catch { return false; }
    if (snapshot.realPathByPath[absPath] !== undefined && realPath !== snapshot.realPathByPath[absPath]) return false;
    return true;
  }

  function preflightAction(snapshot, action) {
    const target = actionTargetCheck(snapshot, action);
    if (!target.ok) return target;
    if (action.kind === 'create-directory') {
      const root = approvedRootFor(snapshot, target.rootKey);
      if (!root) return { ok: false, code: 'repair/action-not-allowed' };
      if (safeLstat(target.absPath).stat) return { ok: false, code: 'repair/precondition-changed' };
      const parent = dirname(target.absPath);
      const parentLooked = safeLstat(parent);
      if (parentLooked.error || !parentLooked.stat || !parentLooked.stat.isDirectory() || parentLooked.stat.isSymbolicLink()) {
        return { ok: false, code: 'repair/precondition-changed' };
      }
      let parentReal;
      try { parentReal = realpathSync(parent); } catch { return { ok: false, code: 'repair/precondition-changed' }; }
      if (parentReal !== dirname(root.realPath)) return { ok: false, code: 'repair/precondition-changed' };
      if (!canWrite(parent)) return { ok: false, code: 'repair/precondition-changed' };
      return { ...target, mode: 'create-directory' };
    }
    if (!stateMatches(snapshot, target.absPath)) return { ok: false, code: 'repair/precondition-changed' };
    if (action.kind === 'rotate-log') {
      const archiveLooked = safeLstat(`${target.absPath}.1`);
      if (archiveLooked.error || archiveLooked.stat !== null) return { ok: false, code: 'repair/precondition-changed' };
    }
    if (DELETE_KINDS.includes(action.kind)) {
      const backupRootLooked = safeLstat(target.backupRootPath);
      if (backupRootLooked.error || !backupRootLooked.stat || backupRootLooked.stat.isSymbolicLink() || !backupRootLooked.stat.isDirectory()) {
        return { ok: false, code: 'repair/backup-unavailable' };
      }
      let realBackupRoot;
      try { realBackupRoot = realpathSync(target.backupRootPath); } catch { return { ok: false, code: 'repair/backup-unavailable' }; }
      if (realBackupRoot !== target.backupRootReal) return { ok: false, code: 'repair/backup-unavailable' };
      if (!canWrite(target.backupRootPath)) return { ok: false, code: 'repair/backup-unavailable' };
    }
    return { ...target, mode: action.kind };
  }

  function prepareBackupDirectory(entry) {
    if (!entry.backupRootPath || !entry.backupAbsPath || !entry.backupRootReal) {
      const error = new Error('backup unavailable');
      error.code = 'repair/backup-unavailable';
      throw error;
    }
    const rootLooked = safeLstat(entry.backupRootPath);
    if (rootLooked.error || !rootLooked.stat || rootLooked.stat.isSymbolicLink() || !rootLooked.stat.isDirectory()) {
      const error = new Error('backup unavailable'); error.code = 'repair/backup-unavailable'; throw error;
    }
    let realRoot;
    try { realRoot = realpathSync(entry.backupRootPath); } catch { realRoot = null; }
    if (realRoot !== entry.backupRootReal) { const error = new Error('backup changed'); error.code = 'repair/precondition-changed'; throw error; }
    const parts = entry.backupAbsPath.slice(entry.backupRootPath.length + 1).split('/');
    let current = entry.backupRootPath;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i];
      if (!part || part === '.' || part === '..' || part.includes('\\')) {
        const error = new Error('unsafe backup path'); error.code = 'repair/action-not-allowed'; throw error;
      }
      const next = join(current, part);
      if (!isInside(next, entry.backupRootPath)) { const error = new Error('unsafe backup path'); error.code = 'repair/action-not-allowed'; throw error; }
      const looked = safeLstat(next);
      if (looked.error) { const error = new Error('backup unavailable'); error.code = 'repair/backup-unavailable'; throw error; }
      if (!looked.stat) {
        try { mkdirSync(next, { mode: 0o700 }); } catch (error) { error.code = 'repair/backup-failed'; throw error; }
      } else if (looked.stat.isSymbolicLink() || !looked.stat.isDirectory()) {
        const error = new Error('unsafe backup path'); error.code = 'repair/action-not-allowed'; throw error;
      }
      let realNext;
      try { realNext = realpathSync(next); } catch { const error = new Error('backup unavailable'); error.code = 'repair/backup-unavailable'; throw error; }
      if (!isInside(realNext, realRoot)) { const error = new Error('unsafe backup path'); error.code = 'repair/action-not-allowed'; throw error; }
      current = next;
    }
  }

  function createVerifiedBackup(entry, usedBytes) {
    prepareBackupDirectory(entry);
    const backupAbsPath = entry.backupAbsPath;
    const existing = safeLstat(backupAbsPath);
    if (existing.error || existing.stat) { const error = new Error('backup already exists'); error.code = 'repair/backup-conflict'; throw error; }
    let srcFd;
    let destFd = null;
    let created = false;
    try {
      try { srcFd = openSync(entry.absPath, constants.O_RDONLY | O_NOFOLLOW); }
      catch (error) { error.code = 'repair/source-unreadable'; throw error; }
      const before = fstatSync(srcFd);
      const expected = entry.state;
      if (!before.isFile() || !expected || Number(before.dev) !== expected.dev || Number(before.ino) !== expected.ino
        || before.size !== expected.size || Math.abs(before.mtimeMs - expected.mtimeMs) > 0.001) {
        const error = new Error('source changed'); error.code = 'repair/precondition-changed'; throw error;
      }
      if (before.size > REPAIR_API_LIMITS.maxBackupBytesPerFile || usedBytes + before.size > REPAIR_API_LIMITS.maxBackupBytesTotal) {
        const error = new Error('backup too large'); error.code = 'repair/backup-too-large'; throw error;
      }
      try { destFd = openSync(backupAbsPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW, 0o600); }
      catch (error) {
        if (error && error.code === 'EEXIST') error.code = 'repair/backup-conflict';
        else if (error && O_NOFOLLOW_ERRORS.has(error.code)) error.code = 'repair/action-not-allowed';
        else error.code = 'repair/backup-failed';
        throw error;
      }
      created = true;
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let total = 0;
      for (;;) {
        const n = readSync(srcFd, buffer, 0, buffer.length, null);
        if (n === 0) break;
        total += n;
        if (total > REPAIR_API_LIMITS.maxBackupBytesPerFile || usedBytes + total > REPAIR_API_LIMITS.maxBackupBytesTotal) {
          const error = new Error('backup too large'); error.code = 'repair/backup-too-large'; throw error;
        }
        hash.update(buffer.subarray(0, n));
        writeAllSync(destFd, buffer.subarray(0, n));
      }
      fsyncSync(destFd);
      const after = fstatSync(srcFd);
      if (total !== before.size || after.size !== before.size || Number(after.ino) !== Number(before.ino)
        || Math.abs(after.mtimeMs - before.mtimeMs) > 0.001) {
        const error = new Error('source changed during backup'); error.code = 'repair/precondition-changed'; throw error;
      }
      try { closeSync(destFd); } catch { /* ignore */ }
      destFd = null;
      const expectedSha = hash.digest('hex');
      const written = safeLstat(backupAbsPath);
      if (written.error || !written.stat || written.stat.isSymbolicLink() || !written.stat.isFile() || written.stat.size !== total) {
        const error = new Error('backup verification failed'); error.code = 'repair/backup-failed'; throw error;
      }
      let realBackup;
      try { realBackup = realpathSync(backupAbsPath); } catch { realBackup = null; }
      if (!realBackup || !isInside(realBackup, entry.backupRootReal)) {
        const error = new Error('backup escaped root'); error.code = 'repair/action-not-allowed'; throw error;
      }
      const digest = sha256FileNoFollow(backupAbsPath, REPAIR_API_LIMITS.maxBackupBytesPerFile);
      if (!digest || digest.bytes !== total || digest.sha256 !== expectedSha) {
        const error = new Error('backup verification failed'); error.code = 'repair/backup-failed'; throw error;
      }
      return {
        root: 'backupDir', relativePath: entry.action.backup.relativePath,
        bytes: total, sha256: expectedSha, verified: true,
      };
    } catch (error) {
      if (destFd !== null) { try { closeSync(destFd); } catch { /* ignore */ } }
      if (created) { try { unlinkSync(backupAbsPath); } catch { /* ignore */ } }
      throw error;
    } finally {
      if (srcFd !== undefined) { try { closeSync(srcFd); } catch { /* ignore */ } }
    }
  }

  function verifyActionOutcome(entry, backupCopy) {
    const checks = [];
    const action = entry.action;
    const verification = Array.isArray(action.verification) ? action.verification : [];
    if (verification.length === 0) return { passed: false, checks: [] };
    for (const item of verification) {
      let passed = false;
      const expect = item && typeof item.expect === 'string' ? item.expect : null;
      if (expect === 'no-process-signal') passed = true;
      else if (expect === 'file-absent' || expect === 'cache-entry-absent') {
        const looked = safeLstat(entry.absPath);
        passed = !looked.error && looked.stat === null;
      } else if (expect === 'file-exists') {
        if (entry.backupAbsPath && backupCopy) {
          const looked = safeLstat(entry.backupAbsPath);
          if (!looked.error && looked.stat && looked.stat.isFile() && !looked.stat.isSymbolicLink() && looked.stat.size === backupCopy.bytes) {
            const digest = sha256FileNoFollow(entry.backupAbsPath, REPAIR_API_LIMITS.maxBackupBytesPerFile);
            passed = Boolean(digest && digest.sha256 === backupCopy.sha256 && digest.bytes === backupCopy.bytes);
          }
        }
      } else if (expect === 'log-archive-exists') {
        const looked = safeLstat(`${entry.absPath}.1`);
        passed = Boolean(!looked.error && looked.stat && looked.stat.isFile() && !looked.stat.isSymbolicLink() && looked.stat.size === entry.state.size);
      } else if (expect === 'directory-exists') {
        const looked = safeLstat(entry.absPath);
        passed = Boolean(!looked.error && looked.stat && looked.stat.isDirectory() && !looked.stat.isSymbolicLink());
      } else if (expect === 'directory-empty') {
        try {
          const names = readdirSync(entry.absPath);
          passed = names.length === 0;
        } catch { passed = false; }
      }
      checks.push({ id: typeof item?.id === 'string' ? item.id : 'unknown', expect: expect ?? 'unknown', passed });
    }
    return { passed: checks.length > 0 && checks.every((item) => item.passed === true), checks };
  }

  function executeEntry(entry, backupCopy) {
    const { action, absPath } = entry;
    // Re-check target identity immediately before the mutation (second guard
    // after the preflight pass; the gap is bounded to this synchronous block).
    if (action.kind === 'create-directory') {
      if (safeLstat(absPath).stat) return { ok: false, code: 'repair/precondition-changed' };
      const parent = dirname(absPath);
      const parentLooked = safeLstat(parent);
      if (parentLooked.error || !parentLooked.stat || parentLooked.stat.isSymbolicLink() || !parentLooked.stat.isDirectory()) {
        return { ok: false, code: 'repair/precondition-changed' };
      }
      let parentReal;
      try { parentReal = realpathSync(parent); } catch { return { ok: false, code: 'repair/precondition-changed' }; }
      if (parentReal !== dirname(entry.rootReal)) return { ok: false, code: 'repair/precondition-changed' };
    } else {
      const looked = safeLstat(absPath);
      if (looked.error || !looked.stat || looked.stat.isSymbolicLink() || !looked.stat.isFile()) return { ok: false, code: 'repair/precondition-changed' };
      const expected = entry.state;
      if (!expected || Number(looked.stat.dev) !== expected.dev || Number(looked.stat.ino) !== expected.ino
        || looked.stat.size !== expected.size || Math.abs(looked.stat.mtimeMs - expected.mtimeMs) > 0.001) {
        return { ok: false, code: 'repair/precondition-changed' };
      }
      let realPath;
      try { realPath = realpathSync(absPath); } catch { return { ok: false, code: 'repair/precondition-changed' }; }
      if (!isInside(realPath, entry.rootReal)) return { ok: false, code: 'repair/precondition-changed' };
    }
    try {
      if (DELETE_KINDS.includes(action.kind)) {
        try { unlinkSync(absPath); } catch { return { ok: false, code: 'repair/apply-failed' }; }
      } else if (action.kind === 'rotate-log') {
        const archiveAbs = `${absPath}.1`;
        if (safeLstat(archiveAbs).stat) return { ok: false, code: 'repair/precondition-changed' };
        try { renameSync(absPath, archiveAbs); } catch { return { ok: false, code: 'repair/apply-failed' }; }
      } else if (action.kind === 'create-directory') {
        if (safeLstat(absPath).stat) return { ok: false, code: 'repair/precondition-changed' };
        try { mkdirSync(absPath, { mode: 0o700 }); } catch { return { ok: false, code: 'repair/apply-failed' }; }
      } else {
        return { ok: false, code: 'repair/action-not-allowed' };
      }
    } catch { return { ok: false, code: 'repair/apply-failed' }; }
    const verification = verifyActionOutcome(entry, backupCopy);
    if (!verification.passed) return { ok: false, code: 'repair/verification-failed', verification };
    return { ok: true, verification };
  }

  // -----------------------------------------------------------------------
  // Apply
  // -----------------------------------------------------------------------

  function auditBase(at, fingerprint, confirmedBy, currentPlan) {
    return {
      at,
      event: AUDIT_EVENT,
      planFingerprint: fingerprint ?? null,
      confirmedBy: confirmedBy ?? null,
      currentFingerprint: currentPlan ? currentPlan.fingerprint : null,
      currentStatus: currentPlan ? currentPlan.status : null,
      reasons: currentPlan ? [...new Set([...(currentPlan.blockedReasons ?? []), ...(currentPlan.refusalReasons ?? [])])] : [],
      actions: [],
      backupAttestation: null,
      verified: false,
    };
  }

  async function apply(input, { requestUrl } = {}) {
    if (applyInFlight) return { status: 409, body: { ok: false, error: 'another repair apply is in progress', code: 'repair/busy' } };
    if (!isPlainObject(input)) return { status: 400, body: { ok: false, error: 'repair apply body must be a JSON object', code: 'repair/invalid-input' } };
    const fingerprint = input.planFingerprint;
    if (typeof fingerprint !== 'string' || !FINGERPRINT_RE.test(fingerprint)) {
      return { status: 400, body: { ok: false, error: 'planFingerprint from the latest preview is required', code: 'repair/fingerprint-required' } };
    }
    if (input.confirm !== true) {
      return { status: 400, body: { ok: false, error: 'explicit confirmation (confirm: true) is required', code: 'repair/confirmation-required' } };
    }
    if (input.confirmedBy !== undefined && !isSafeConfirmedBy(input.confirmedBy)) {
      return { status: 400, body: { ok: false, error: 'confirmedBy must be a short safe label', code: 'repair/invalid-confirmation' } };
    }
    const confirmedBy = input.confirmedBy === undefined ? 'owner' : input.confirmedBy;
    applyInFlight = true;
    try {
      const attemptAt = iso(nowMs());
      let snapshot;
      let currentPlan;
      try {
        snapshot = await collectSnapshot(requestUrl);
        currentPlan = planForSnapshot(snapshot);
      } catch {
        return { status: 500, body: { ok: false, error: 'repair apply could not observe the profile', code: 'repair/apply-failed' } };
      }
      const refuse = (code, httpStatus = 409, extra = {}) => {
        const record = {
          ...auditBase(iso(nowMs()), fingerprint, confirmedBy, currentPlan),
          status: 'refused',
          code,
          counts: { planned: currentPlan ? currentPlan.actions.filter((a) => a.mutation).length : 0, applied: 0, failed: 0, skipped: 0 },
          ...extra,
        };
        let audit;
        try { audit = insertAuditRecord(record); } catch { audit = record; }
        return { status: httpStatus, body: { ok: false, code, error: 'repair was not applied', plan: currentPlan, audit, ...extra } };
      };

      // Plan must be identical to the owner's confirmed preview. Any change to
      // observations (liveness, size, mtime, bytes, symlink, new fault) changes
      // the fingerprint or the plan state, so the stale plan is refused.
      if (currentPlan.fingerprint !== fingerprint) {
        return refuse('repair/plan-stale', 409);
      }
      if (currentPlan.status === 'no-op' || currentPlan.status === 'manual') {
        return refuse('repair/nothing-to-apply', 409);
      }
      if (currentPlan.status !== 'preview') {
        return refuse('repair/plan-not-ready', 409);
      }
      const previewActions = currentPlan.actions.filter(isPreviewableAction);
      if (previewActions.length === 0) return refuse('repair/nothing-to-apply', 409);
      if (previewActions.length > REPAIR_API_LIMITS.maxApplyActions) return refuse('repair/action-not-allowed', 409);

      // Full preflight before ANY backup or mutation. Unknown/unsupported
      // actions, unsafe paths, symlinks and changed files abort the whole plan.
      const entries = [];
      let backupBytes = 0;
      for (const action of previewActions) {
        const checkResult = preflightAction(snapshot, action);
        if (!checkResult.ok) return refuse(checkResult.code, 409);
        const entry = { ...checkResult, action, state: checkResult.mode === 'create-directory' ? null : snapshot.stateByPath[checkResult.absPath] };
        entry.rootReal = approvedRootFor(snapshot, checkResult.rootKey)?.realPath ?? '';
        if (DELETE_KINDS.includes(action.kind)) {
          if (!entry.state) return refuse('repair/precondition-changed', 409);
          backupBytes += entry.state.size;
          if (entry.state.size > REPAIR_API_LIMITS.maxBackupBytesPerFile || backupBytes > REPAIR_API_LIMITS.maxBackupBytesTotal) {
            return refuse('repair/backup-too-large', 409);
          }
        }
        entries.push(entry);
      }
      // The preview plan states are needs-confirmation; ready actions are only
      // produced after a valid approval. Consistency check keeps only planner
      // allow-listed mutations in the execution path.
      for (const entry of entries) {
        if (!entry.action || entry.action.mutation !== true || !MUTATION_KINDS.includes(entry.action.kind)) {
          return refuse('repair/action-not-allowed', 409);
        }
      }

      // Create + verify every backup BEFORE the planner is given a backup
      // attestation. A client cannot supply this attestation; it is derived
      // from real, verified copies made here.
      const backupCopies = [];
      const usedByAction = new Map();
      let usedBackupBytes = 0;
      try {
        for (const entry of entries) {
          if (!DELETE_KINDS.includes(entry.action.kind)) continue;
          const copy = createVerifiedBackup(entry, usedBackupBytes);
          usedBackupBytes += copy.bytes;
          usedByAction.set(entry.action.id, copy);
          backupCopies.push({ actionId: entry.action.id, kind: entry.action.kind, target: entry.action.target, backup: copy });
        }
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code.startsWith('repair/') ? error.code : 'repair/backup-failed';
        // Expected backup-precondition refusals (the deterministic backup path
        // already exists, or the verified copy would exceed the backup byte
        // cap) are client-visible conflicts, not internal failures: the repair
        // API contract documents 409 for both. Every one of these paths has
        // already refused the apply before any target mutation.
        const conflictRefusal = code === 'repair/precondition-changed'
          || code === 'repair/action-not-allowed'
          || code === 'repair/backup-conflict' || code === 'repair/backup-too-large';
        return refuse(code, conflictRefusal ? 409 : 500);
      }
      const verifiedAt = Math.max(snapshot.generatedAtMs, nowMs());
      const verifiedIso = iso(verifiedAt);
      const approval = {
        planFingerprint: fingerprint,
        confirmedAt: verifiedIso,
        confirmedBy,
        ...(backupCopies.length > 0 ? { backup: { planFingerprint: fingerprint, verifiedAt: verifiedIso, verified: true } } : {}),
      };
      let readyPlan;
      try {
        readyPlan = planForSnapshot(snapshot, approval);
      } catch {
        return refuse('repair/confirmation-rejected', 500, { verifiedAt: verifiedIso });
      }
      if (readyPlan.status !== 'ready' || readyPlan.canApply !== true || readyPlan.fingerprint !== fingerprint) {
        const blockedRecord = { ...auditBase(iso(nowMs()), fingerprint, confirmedBy, readyPlan), status: 'refused', code: 'repair/confirmation-rejected',
          counts: { planned: entries.length, applied: 0, failed: 0, skipped: 0 } };
        let audit;
        try { audit = insertAuditRecord(blockedRecord); } catch { audit = blockedRecord; }
        return { status: 409, body: { ok: false, code: 'repair/confirmation-rejected', error: 'the prepared plan did not become ready', plan: readyPlan, audit } };
      }
      const readyActions = readyPlan.actions.filter((action) => action.state === 'ready');
      const readyIds = readyActions.map((action) => action.id).sort();
      const expectedIds = entries.map((entry) => entry.action.id).sort();
      if (readyIds.length !== expectedIds.length || readyIds.some((id, index) => id !== expectedIds[index])) {
        return refuse('repair/confirmation-rejected', 409);
      }

      // Execute sequentially; stop at the first failure. Each success is
      // recorded in the ledger only after its post-condition verifies.
      const resultActions = [];
      let appliedCount = 0;
      let failedCount = 0;
      let firstFailure = null;
      const readyById = new Map(readyActions.map((action) => [action.id, action]));
      let ledgerDb = null;
      try {
        if (!existsSync(auditDbPath)) mkdirSync(dirname(auditDbPath), { recursive: true });
        ledgerDb = new DatabaseSync(auditDbPath);
        ensureAuditSchema(ledgerDb);
        for (const entry of entries) {
          if (firstFailure) {
            resultActions.push({ actionId: entry.action.id, kind: entry.action.kind, target: entry.action.target, state: 'skipped' });
            continue;
          }
          // Restore state if an earlier loop mutated it (this is the same
          // snapshot object; each entry has its own path).
          const liveAction = readyById.get(entry.action.id) ?? entry.action;
          entry.action = liveAction;
          const backupCopy = usedByAction.get(entry.action.id) ?? null;
          const executed = executeEntry(entry, backupCopy);
          const result = {
            actionId: entry.action.id, kind: entry.action.kind, target: entry.action.target,
            state: executed.ok ? 'applied' : 'failed',
            backup: backupCopy,
            verification: executed.verification?.checks ?? [],
          };
          if (executed.ok) {
            appliedCount += 1;
            if (entry.action.idempotencyKey) {
              insertLedgerRow(ledgerDb, {
                key: entry.action.idempotencyKey,
                planFingerprint: fingerprint,
                actionKind: entry.action.kind,
                targetRoot: entry.action.target.root,
                relativePath: entry.action.target.relativePath,
                backupRelativePath: backupCopy ? backupCopy.relativePath : null,
                appliedAt: iso(nowMs()),
              });
            }
            resultActions.push(result);
          } else {
            failedCount += 1;
            firstFailure = executed.code ?? 'repair/apply-failed';
            resultActions.push({ ...result, errorCode: firstFailure });
          }
        }
      } catch {
        if (!firstFailure) firstFailure = 'repair/apply-failed';
        failedCount += 1;
      } finally {
        if (ledgerDb) { try { ledgerDb.close(); } catch { /* ignore */ } }
      }
      const skipped = entries.length - appliedCount - failedCount;
      const outcomeStatus = firstFailure ? (appliedCount > 0 ? 'partial' : 'failed') : 'applied';
      const attestation = backupCopies.length > 0 ? {
        planFingerprint: fingerprint,
        verifiedAt: verifiedIso,
        verified: true,
        copies: backupCopies.map((copy) => ({
          actionId: copy.actionId, kind: copy.kind, target: copy.target,
          backup: { root: copy.backup.root, relativePath: copy.backup.relativePath },
          bytes: copy.backup.bytes, sha256: copy.backup.sha256, verified: true,
        })),
      } : null;
      const record = {
        ...auditBase(iso(nowMs()), fingerprint, confirmedBy, readyPlan),
        status: outcomeStatus === 'applied' ? 'applied' : outcomeStatus,
        code: firstFailure ?? null,
        verified: !firstFailure,
        counts: { planned: entries.length, applied: appliedCount, failed: failedCount, skipped },
        actions: resultActions,
        backupAttestation: attestation,
      };
      let audit;
      try { audit = insertAuditRecord(record); } catch { audit = record; }
      if (firstFailure) {
        return {
          status: appliedCount > 0 ? 409 : 500,
          body: {
            ok: false, code: firstFailure, error: 'repair application did not complete',
            outcome: outcomeStatus, planFingerprint: fingerprint, plan: readyPlan,
            verified: false, actions: resultActions, backupAttestation: attestation, audit,
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true, outcome: 'applied', verified: true,
          planFingerprint: fingerprint, confirmedBy, verifiedAt: verifiedIso,
          plan: readyPlan, actions: resultActions, backupAttestation: attestation, audit,
        },
      };
    } finally {
      applyInFlight = false;
    }
  }

  return {
    roots: Object.freeze({ ...roots }),
    auditDbPath,
    preview,
    apply,
    audit: function audit(query) { return auditRecords(query ?? {}); },
    // Exposed for read-only status/diagnostics; never contains raw observations.
    limits: REPAIR_API_LIMITS,
  };
}
