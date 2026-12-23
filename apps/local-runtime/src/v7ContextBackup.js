// V7 C3 (Context Manager) + C4 (encrypted backup / staged restore) runtime
// wiring over the canonical SQLite store and the profile data directory.
//
// Everything here is additive to the already-merged pure modules:
//   packages/shall-product/src/contextManager.js
//   packages/shall-backup/src/encryptedBackup.js
//
// Durable state lives in two versioned rows of the existing workforce_settings
// KV table (no migration):
//   key 'v7.context.state.v1'  -> { schema, version, savedAt, digest, managerState }
//   key 'v7.backup.state.v1'   -> { schema, version, savedAt, digest, backups,
//                                    staging, security, retention }
//
// The digest is an unkeyed SHA-256 over canonical JSON. It detects accidental
// corruption/edits of the stored JSON; it is NOT a cryptographic MAC (an
// attacker with DB write access can recompute it). A corrupt/mismatched state
// fails closed with HTTP 503 instead of silently resetting.
//
// Hard limits of this slice (documented in the handoff doc):
//   - No scheduler/background backups, no UI, no key management/escrow, no
//     cross-process locking.
//   - Encrypted backups contain real allow-listed profile files plus an
//     explicitly generated redacted JSON snapshot; they never read arbitrary
//     caller paths, and the live SQLite database file is never overwritten by
//     a staged restore. DB restore stays the existing offline backup flow.
//   - Restore writes into a controlled restore directory by default. Writing
//     to live profile files requires target:'live' + confirm:true, refuses
//     virtual snapshot entries, and refuses any database path.

import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync, renameSync, rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  ContextManager, ContextManagerError, createContextManager, redactSensitive,
  contextStableStringify, CONTEXT_LAYERS, CONTEXT_STATUSES,
} from '../../../packages/shall-product/src/contextManager.js';
import {
  createEncryptedBackup, verifyEncryptedBackup, previewRestore, stageRestore, commitRestore,
  planRetention, evaluateRestoreSecurityGate, normalizeSecurityMetadata,
  EncryptedBackupError, ENCRYPTED_BACKUP_ERROR_CODES as E, isSecretLikeFieldName, canonicalJson,
} from '../../../packages/shall-backup/src/encryptedBackup.js';

export const V7_CONTEXT_STATE_KEY = 'v7.context.state.v1';
export const V7_CONTEXT_STATE_SCHEMA = 'shall.v7Context.state.v1';
export const V7_CONTEXT_STATE_VERSION = 1;
export const V7_BACKUP_STATE_KEY = 'v7.backup.state.v1';
export const V7_BACKUP_STATE_SCHEMA = 'shall.v7Backup.state.v1';
export const V7_BACKUP_STATE_VERSION = 1;
export const V7_BACKUP_STAGING_SCHEMA = 'shall.v7Backup.staging.v1';
export const V7_BACKUP_STAGING_VERSION = 1;
export const V7_BACKUP_ARCHIVE_DIR = 'v7-backups';
export const V7_BACKUP_STAGING_DIR = 'v7-backup-staging';
export const V7_BACKUP_RESTORE_DIR = 'v7-backup-restore';
export const V7_CONTEXT_ACTOR = 'owner';
export const V7_BACKUP_APP = Object.freeze({ name: 'Shall Control Center', version: '7.0.0' });
export const V7_BACKUP_STAGING_ID_RE = /^stg_[a-f0-9]{20}$/;

export const V7_BACKUP_SOURCE_DEFS = Object.freeze([
  Object.freeze({ id: 'settings', kind: 'settings', label: 'Profile branding and capture-settings JSON files (brand.json, capture-settings.json)' }),
  Object.freeze({ id: 'attachments', kind: 'directory', dir: 'attachments', label: 'Attachment files under <dataDir>/attachments (symlinks skipped; default secret-name denylist applies)' }),
  Object.freeze({ id: 'previews', kind: 'directory', dir: 'previews', label: 'Preview capture files under <dataDir>/previews (symlinks skipped; default secret-name denylist applies)' }),
  Object.freeze({ id: 'game-projects', kind: 'directory', dir: 'game-projects', label: 'Game project files under <dataDir>/game-projects (symlinks skipped; default secret-name denylist applies)' }),
  Object.freeze({ id: 'safe-snapshot', kind: 'snapshot', label: 'Explicit redacted JSON snapshot of allow-listed SQLite application data (no credential/session tables or columns)' }),
]);
const V7_BACKUP_SOURCE_IDS = new Set(V7_BACKUP_SOURCE_DEFS.map((def) => def.id));

const SETTINGS_FILES = Object.freeze([
  Object.freeze({ name: 'brand.json', logical: 'profile/settings/brand.json' }),
  Object.freeze({ name: 'capture-settings.json', logical: 'profile/settings/capture-settings.json' }),
]);
const DIRECTORY_SOURCE_IDS = ['attachments', 'previews', 'game-projects'];

const LAYER_SCOPE_KEYS = Object.freeze({
  personal_preference: Object.freeze(['ownerId']),
  workspace_rule: Object.freeze(['workspaceId']),
  project_knowledge: Object.freeze(['projectId']),
  run_state: Object.freeze(['projectId', 'runId']),
  shared_knowledge: Object.freeze(['shareId']),
});
const ENVELOPE_SCOPE_KEYS = new Set(['ownerId', 'workspaceId', 'projectId', 'runId', 'shareIds']);

const CONTEXT_PATCH_KEYS = new Set(['title', 'content', 'category', 'topic', 'tags', 'reviewAt', 'reviewIntervalDays', 'expiresAt', 'providerDestination']);

const CONTEXT_ERROR_STATUS = Object.freeze({
  'context/not-found': 404,
  'context/actor-not-authorized': 403,
  'context/invalid-transition': 409,
  'context/invalid-state': 503,
});
const BACKUP_ERROR_STATUS = Object.freeze({
  [E.INVALID_INPUT]: 400,
  [E.WEAK_KEY]: 400,
  [E.KEY_LEAK]: 400,
  [E.TOO_LARGE]: 400,
  [E.MALFORMED]: 400,
  [E.TRUNCATED]: 400,
  [E.AUTH_FAILED]: 400,
  [E.INTEGRITY_FAILED]: 400,
  [E.UNSAFE_PATH]: 400,
  [E.DUPLICATE_PATH]: 400,
  [E.ACCOUNT_UNVERIFIED]: 409,
  [E.ACCOUNT_MISMATCH]: 409,
  [E.SCHEMA_UNVERIFIED]: 409,
  [E.SCHEMA_INCOMPATIBLE]: 409,
  [E.INSUFFICIENT_SPACE]: 409,
  [E.EPOCH_STALE]: 409,
  [E.REVOCATION_STALE]: 409,
  [E.SELECTION_UNKNOWN]: 409,
  [E.STAGING_INVALID]: 409,
  [E.STAGING_STALE]: 409,
});

// Tables that store session / token / credential material are never exported
// into the safe JSON snapshot. Per-column filtering below additionally drops
// any column whose name looks secret-like (e.g. token_hash, worker_token_hash).
const SNAPSHOT_EXCLUDED_TABLES = new Set([
  'pairing_tokens', 'sessions', 'shall_account_sessions', 'shall_account_owner_proofs', 'remote_sessions', 'invites',
]);
const SNAPSHOT_MAX_ROWS_PER_TABLE = 5000;
const SNAPSHOT_MAX_CHARS = 16 * 1024 * 1024;

export class V7ContextBackupError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'V7ContextBackupError';
    this.code = code;
    this.status = status;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const fail = (code, message, status = 400) => { throw new V7ContextBackupError(code, message, status); };

function rethrowModuleError(error) {
  if (error instanceof V7ContextBackupError) throw error;
  const name = error?.name;
  const code = typeof error?.code === 'string' ? error.code : null;
  if (name === 'ContextManagerError') {
    throw new V7ContextBackupError(code ?? 'context/error', error.message, CONTEXT_ERROR_STATUS[code] ?? 400);
  }
  if (name === 'EncryptedBackupError') {
    throw new V7ContextBackupError(code ?? 'ERR_BACKUP_ERROR', error.message, BACKUP_ERROR_STATUS[code] ?? 400);
  }
  throw error;
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/')) return false;
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false;
  return !/^[A-Za-z]:/.test(value);
}

function isInsideDirectory(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function toClockMs(now) {
  const raw = typeof now === 'function' ? now() : now;
  const ms = raw instanceof Date ? raw.getTime() : Number(raw);
  if (!Number.isFinite(ms) || ms < 0) throw new V7ContextBackupError('v7/invalid-clock', 'clock must return a non-negative epoch-millisecond value', 500);
  return Math.floor(ms);
}

// ---------------------------------------------------------------------------
// Safe JSON snapshot (explicit, redacted, allow-listed application data)
// ---------------------------------------------------------------------------

function sanitizeSnapshotValue(value, depth = 0) {
  if (depth > 10) return null;
  if (Array.isArray(value)) return value.map((item) => sanitizeSnapshotValue(item, depth + 1));
  if (isRecord(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (isSecretLikeFieldName(key)) continue;
      out[key] = sanitizeSnapshotValue(child, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // Structured text (JSON) is sanitized recursively by key, then every
    // remaining free-text string goes through the deterministic redactor.
    let text = value;
    if ((value.startsWith('{') || value.startsWith('[')) && value.length <= 2_000_000) {
      try {
        const parsed = JSON.parse(value);
        if (parsed !== null && typeof parsed === 'object') {
          return sanitizeSnapshotValue(parsed, depth + 1);
        }
      } catch { /* plain text */ }
    }
    try { text = redactSensitive(value).text; } catch { /* keep text */ }
    return text;
  }
  return value;
}

/**
 * Build the explicit safe JSON snapshot of application SQLite data:
 *  - credential/session tables are excluded whole,
 *  - secret-like columns are excluded by name,
 *  - JSON cells have secret-looking keys stripped; remaining strings are run
 *    through the deterministic redactor,
 *  - per-table row and total size caps mark the snapshot truncated.
 * It is a portable, human-readable backup artifact - NOT a lossless SQLite
 * restore source (DB restore stays the existing offline VACUUM-INTO flow).
 */
export function buildSafeProfileSnapshot(db, { now = () => Date.now(), maxRowsPerTable = SNAPSHOT_MAX_ROWS_PER_TABLE, maxSerializedChars = SNAPSHOT_MAX_CHARS } = {}) {
  if (!db || typeof db.prepare !== 'function') fail('v7/backup/invalid-db', 'a SQLite store is required for a safe snapshot', 500);
  const atMs = toClockMs(now);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .map((row) => row.name).filter((name) => typeof name === 'string');
  const data = {};
  const tableCounts = {};
  const excludedTables = [];
  const excludedColumns = [];
  const omittedTables = [];
  let truncated = false;
  let totalChars = 0;
  for (const table of tables) {
    if (table === 'schema_migrations' || SNAPSHOT_EXCLUDED_TABLES.has(table)) { excludedTables.push(table); continue; }
    let columns;
    try { columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all(); } catch { omittedTables.push(table); continue; }
    const safeColumns = [];
    for (const column of columns) {
      if (isSecretLikeFieldName(column.name)) excludedColumns.push({ table, column: column.name });
      else safeColumns.push(column.name);
    }
    if (safeColumns.length === 0) { excludedTables.push(table); continue; }
    let rows;
    try {
      rows = db.prepare(`SELECT ${safeColumns.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)} LIMIT ?`)
        .all(Math.max(1, Math.min(Number(maxRowsPerTable) || SNAPSHOT_MAX_ROWS_PER_TABLE, 50000)))
        .map((row) => sanitizeSnapshotValue(row));
    } catch { omittedTables.push(table); continue; }
    const chunkChars = JSON.stringify(rows).length;
    if (totalChars + chunkChars > maxSerializedChars) { truncated = true; omittedTables.push(table); continue; }
    data[table] = rows;
    tableCounts[table] = rows.length;
    totalChars += chunkChars;
  }
  let migrationCount = null;
  try { migrationCount = db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get()?.c ?? null; } catch { /* optional */ }
  return {
    format: 'shall.v7.safeProfileSnapshot.v1',
    version: 1,
    generatedAt: new Date(atMs).toISOString(),
    migrationCount,
    tables: data,
    tableCounts,
    excludedTables,
    excludedColumns,
    truncated,
    omittedTables,
  };
}

// ---------------------------------------------------------------------------
// Runtime factory
// ---------------------------------------------------------------------------

export function createV7ContextBackup({
  db,
  dataDir = null,
  databasePath = null,
  ownerUserId = null,
  now = () => Date.now(),
  passphrase = null,
  security = null,
  safeSnapshot = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7ContextBackupError('v7/invalid-db', 'createV7ContextBackup requires the canonical SQLite store', 500);
  }
  const clock = () => toClockMs(now);
  const nowIso = () => new Date(clock()).toISOString();
  const profileDir = typeof dataDir === 'string' && dataDir ? resolve(dataDir) : null;
  const ownerTenantId = ownerUserId
    ? (db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerUserId)?.tenant_id ?? null)
    : null;
  const serverOwner = ownerUserId ?? V7_CONTEXT_ACTOR;
  const archiveDir = profileDir ? join(profileDir, V7_BACKUP_ARCHIVE_DIR, 'archives') : null;
  const stagingRoot = profileDir ? join(profileDir, V7_BACKUP_STAGING_DIR) : null;
  const restoreRoot = profileDir ? join(profileDir, V7_BACKUP_RESTORE_DIR) : null;
  const upsertSetting = db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);

  // ---- context state load --------------------------------------------------
  let context = null;
  let contextError = null;
  let contextSavedAt = null;
  let lastContextDigest = null;
  {
    let row = null;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY) ?? null; }
    catch (error) { contextError = `persisted context state is unreadable: ${error?.message ?? error}`; }
    if (!contextError && row) {
      try {
        const doc = JSON.parse(row.value_json);
        if (!isRecord(doc) || doc.schema !== V7_CONTEXT_STATE_SCHEMA || doc.version !== V7_CONTEXT_STATE_VERSION) {
          throw new Error('unsupported context state schema version');
        }
        if (!isRecord(doc.managerState)) throw new Error('context state has no manager state');
        const digest = sha256Hex(contextStableStringify(doc.managerState));
        if (typeof doc.digest !== 'string' || doc.digest !== digest) throw new Error('context state digest mismatch');
        context = ContextManager.restore(doc.managerState, { clock, authorizedActors: [V7_CONTEXT_ACTOR] });
        contextSavedAt = typeof doc.savedAt === 'string' ? doc.savedAt : null;
        lastContextDigest = digest;
      } catch (error) {
        context = null;
        contextError = `persisted context state is invalid: ${error?.message ?? error}`;
      }
    }
  }
  if (!contextError && !context) {
    try {
      context = createContextManager({ clock, authorizedActors: [V7_CONTEXT_ACTOR] });
    } catch (error) { contextError = `context manager could not be created: ${error?.message ?? error}`; }
  }

  function assertContextHealthy() {
    if (contextError || !context) {
      throw new V7ContextBackupError('v7/context-state-unreadable', contextError ?? 'context state is unavailable', 503);
    }
  }

  function persistContext(force = false) {
    if (contextError || !context) return false;
    let managerState;
    try { managerState = context.exportState(); } catch (error) { contextError = `context state could not be exported: ${error?.message ?? error}`; return false; }
    const digest = sha256Hex(contextStableStringify(managerState));
    if (!force && digest === lastContextDigest) return false;
    const savedAt = nowIso();
    const doc = { schema: V7_CONTEXT_STATE_SCHEMA, version: V7_CONTEXT_STATE_VERSION, savedAt, digest, managerState };
    upsertSetting.run(V7_CONTEXT_STATE_KEY, JSON.stringify(doc), savedAt);
    lastContextDigest = digest;
    contextSavedAt = savedAt;
    return true;
  }

  // Ensure the durable seam exists from boot (idempotent for an existing row).
  if (!contextError) {
    try { persistContext(true); } catch (error) { contextError = `context state could not be persisted: ${error?.message ?? error}`; }
  }

  // ---- owner / tenant reference validation ---------------------------------
  function validateOwnerId(value) {
    if (value === undefined) return;
    if (typeof value !== 'string') return; // module reports the shape error
    if (value !== V7_CONTEXT_ACTOR && value !== ownerUserId) {
      fail('context/invalid-scope', 'scope.ownerId must identify the instance owner', 400);
    }
  }

  function ownerWorkspaceExists(workspaceId) {
    let row = null;
    try {
      row = db.prepare(`SELECT w.id, o.tenant_id FROM workspaces w JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(workspaceId) ?? null;
    } catch { row = null; }
    return Boolean(row) && (!ownerTenantId || row.tenant_id === ownerTenantId);
  }

  function ownerProjectRow(projectId) {
    let row = null;
    try {
      row = db.prepare(`SELECT p.id, p.workspace_id, o.tenant_id FROM projects p
        JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id WHERE p.id = ?`).get(projectId) ?? null;
    } catch { row = null; }
    if (!row) return null;
    if (ownerTenantId && row.tenant_id !== ownerTenantId) return null;
    return row;
  }

  function validateScopeReferences(scope) {
    if (!isRecord(scope)) return;
    if (scope.ownerId !== undefined && typeof scope.ownerId === 'string') validateOwnerId(scope.ownerId);
    if (scope.workspaceId !== undefined && typeof scope.workspaceId === 'string' && scope.workspaceId) {
      if (!ownerWorkspaceExists(scope.workspaceId)) fail('context/invalid-scope', `workspaceId "${scope.workspaceId}" does not exist in the owner tenant`, 400);
    }
    if (scope.projectId !== undefined && typeof scope.projectId === 'string' && scope.projectId) {
      const project = ownerProjectRow(scope.projectId);
      if (!project) fail('context/invalid-scope', `projectId "${scope.projectId}" does not exist in the owner tenant`, 400);
      if (typeof scope.workspaceId === 'string' && scope.workspaceId && project.workspace_id !== scope.workspaceId) {
        fail('context/invalid-scope', `projectId "${scope.projectId}" does not belong to workspaceId "${scope.workspaceId}"`, 400);
      }
    }
  }

  function validateEntryScope(layer, scope) {
    if (!isRecord(scope)) return; // the module reports the structured shape error
    const keys = LAYER_SCOPE_KEYS[layer];
    if (!keys) return; // unknown layer is rejected by the module
    const present = Object.keys(scope);
    if (present.length !== keys.length || keys.some((key) => !(key in scope))) return; // module reports invalid-scope
    if (keys.some((key) => typeof scope[key] !== 'string' || !scope[key])) return;
    validateScopeReferences(scope);
  }

  function validateEnvelopeScope(scope) {
    if (!isRecord(scope)) return;
    if (Object.keys(scope).some((key) => !ENVELOPE_SCOPE_KEYS.has(key))) return; // module reports invalid-scope
    validateScopeReferences(scope);
  }

  // ---- context API ---------------------------------------------------------
  const contextApi = {
    status() {
      if (contextError || !context) {
        return {
          ok: false, code: 'v7/context-state-unreadable', error: contextError ?? 'context state is unavailable',
          stateKey: V7_CONTEXT_STATE_KEY, schema: V7_CONTEXT_STATE_SCHEMA, version: V7_CONTEXT_STATE_VERSION,
        };
      }
      let diagnostics;
      try { diagnostics = context.diagnostics(); } catch (error) { rethrowModuleError(error); }
      return {
        ok: true, stateKey: V7_CONTEXT_STATE_KEY, schema: V7_CONTEXT_STATE_SCHEMA, version: V7_CONTEXT_STATE_VERSION,
        savedAt: contextSavedAt,
        revision: context.revision, indexGeneration: context.indexGeneration,
        counts: diagnostics.counts, cache: context.cacheStats(),
        policyCount: context.listProjectPolicies().length,
      };
    },

    list(query = {}) {
      assertContextHealthy();
      const filters = {};
      if (query.layer !== undefined && query.layer !== '') filters.layer = query.layer;
      if (query.status !== undefined && query.status !== '') filters.status = query.status;
      if (query.includeDeleted !== undefined) {
        const value = typeof query.includeDeleted === 'boolean' ? query.includeDeleted : ['1', 'true'].includes(String(query.includeDeleted));
        filters.includeDeleted = value;
      }
      if (query.limit !== undefined && query.limit !== '') {
        const limit = Number(query.limit);
        if (!Number.isInteger(limit)) fail('v7/context/invalid-query', 'limit must be an integer', 400);
        filters.limit = limit;
      }
      try {
        const entries = context.list(filters);
        persistContext();
        return { entries, count: entries.length, revision: context.revision, indexGeneration: context.indexGeneration };
      } catch (error) { rethrowModuleError(error); }
    },

    create(body) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      const input = { ...body };
      // Identity/provenance claims are server-derived; a body can never grant
      // itself an actor, another owner or approval provenance.
      delete input.actor;
      delete input.owner;
      input.owner = serverOwner;
      validateEntryScope(input.layer, input.scope);
      try {
        const entry = context.createEntry({ ...input, actor: V7_CONTEXT_ACTOR, owner: serverOwner });
        persistContext();
        return { entry };
      } catch (error) { rethrowModuleError(error); }
    },

    get(id) {
      assertContextHealthy();
      try {
        const entry = context.get(id);
        persistContext();
        if (!entry) fail('context/not-found', `context entry not found: ${id}`, 404);
        return { entry };
      } catch (error) { rethrowModuleError(error); }
    },

    approve(id, body = {}) {
      assertContextHealthy();
      const options = { actor: V7_CONTEXT_ACTOR };
      if (isRecord(body) && body.trustLevel !== undefined) options.trustLevel = body.trustLevel;
      try { const entry = context.approve(id, options); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); }
    },

    edit(id, body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      const patch = {};
      for (const key of Object.keys(body)) {
        if (key === 'actor' || key === 'owner' || key === 'ownerId') continue; // server-derived identity is never a patch field
        if (!CONTEXT_PATCH_KEYS.has(key)) fail('context/invalid-patch', `edit field is not allowed: ${key}`, 400);
        patch[key] = body[key];
      }
      try { const entry = context.edit(id, patch, { actor: V7_CONTEXT_ACTOR }); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); }
    },

    pin(id, body = {}) {
      assertContextHealthy();
      const options = { actor: V7_CONTEXT_ACTOR };
      if (isRecord(body) && body.pinned !== undefined) options.pinned = body.pinned;
      try { const entry = context.pin(id, options); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); }
    },

    exclude(id) { assertContextHealthy(); try { const entry = context.exclude(id, { actor: V7_CONTEXT_ACTOR }); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); } },
    expire(id) { assertContextHealthy(); try { const entry = context.expire(id, { actor: V7_CONTEXT_ACTOR }); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); } },
    revoke(id) { assertContextHealthy(); try { const entry = context.revoke(id, { actor: V7_CONTEXT_ACTOR }); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); } },
    remove(id) { assertContextHealthy(); try { const entry = context.delete(id, { actor: V7_CONTEXT_ACTOR }); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); } },

    review(id, body = {}) {
      assertContextHealthy();
      const options = { actor: V7_CONTEXT_ACTOR };
      if (isRecord(body) && body.intervalDays !== undefined) options.intervalDays = body.intervalDays;
      try { const entry = context.review(id, options); persistContext(); return { entry }; } catch (error) { rethrowModuleError(error); }
    },

    transfer(id, body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      const toProjectId = body.toProjectId;
      if (typeof toProjectId !== 'string' || !toProjectId) fail('context/invalid-transfer', 'toProjectId is required', 400);
      if (!ownerProjectRow(toProjectId)) fail('context/invalid-transfer', `toProjectId "${toProjectId}" does not exist in the owner tenant`, 400);
      try {
        const result = context.transfer(id, { toProjectId, explicit: true, actor: V7_CONTEXT_ACTOR });
        persistContext();
        return result;
      } catch (error) { rethrowModuleError(error); }
    },

    rebuild() {
      assertContextHealthy();
      try { const result = context.rebuild({ actor: V7_CONTEXT_ACTOR }); persistContext(); return { rebuild: result }; } catch (error) { rethrowModuleError(error); }
    },

    retrieve(body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      if (Object.prototype.hasOwnProperty.call(body, 'currentRequirements')) {
        // A request body may never mint an authorized current requirement.
        fail('v7/context/current-requirements-not-accepted', 'currentRequirements is server-authoritative and cannot be supplied by a request body', 400);
      }
      validateEnvelopeScope(body.scope);
      const input = {};
      for (const key of ['scope', 'query', 'limit', 'providerDestination', 'includeOverridden', 'maxContentChars']) {
        if (body[key] !== undefined) input[key] = body[key];
      }
      try { const result = context.retrieve(input); persistContext(); return result; } catch (error) { rethrowModuleError(error); }
    },

    summarize(body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      validateEnvelopeScope(body.scope);
      const input = {};
      for (const key of ['scope', 'providerDestination']) if (body[key] !== undefined) input[key] = body[key];
      try { const result = context.summarize(input); persistContext(); return result; } catch (error) { rethrowModuleError(error); }
    },

    setPolicy(body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      const projectId = body.projectId;
      if (typeof projectId !== 'string' || !projectId) fail('context/invalid-policy', 'projectId is required', 400);
      if (!ownerProjectRow(projectId)) fail('context/invalid-policy', `projectId "${projectId}" does not exist in the owner tenant`, 400);
      try {
        const policy = context.setProjectPolicy({
          projectId,
          approvedProviderDestinations: body.approvedProviderDestinations,
          sensitivity: body.sensitivity,
          actor: V7_CONTEXT_ACTOR,
        });
        persistContext();
        return { policy };
      } catch (error) { rethrowModuleError(error); }
    },

    getPolicy(projectId) {
      assertContextHealthy();
      try {
        if (typeof projectId !== 'string' || !projectId) fail('context/invalid-policy', 'projectId is required', 400);
        return { policy: context.getProjectPolicy(projectId) ?? null };
      } catch (error) { rethrowModuleError(error); }
    },

    listPolicies() {
      assertContextHealthy();
      try { return { policies: context.listProjectPolicies() }; } catch (error) { rethrowModuleError(error); }
    },

    exportBundle(body = {}) {
      assertContextHealthy();
      if (!isRecord(body)) fail('v7/context/invalid-body', 'a JSON object body is required', 400);
      validateEnvelopeScope(body.scope);
      const input = {};
      for (const key of ['scope', 'providerDestination', 'includeProposed']) if (body[key] !== undefined) input[key] = body[key];
      try { const bundle = context.exportBundle({ ...input, actor: V7_CONTEXT_ACTOR }); persistContext(); return bundle; } catch (error) { rethrowModuleError(error); }
    },

    audit(query = {}) {
      assertContextHealthy();
      let limit;
      if (query.limit !== undefined && query.limit !== '') {
        limit = Number(query.limit);
        if (!Number.isInteger(limit) || limit < 1) fail('v7/context/invalid-query', 'limit must be a positive integer', 400);
      }
      try {
        return { audit: limit === undefined ? context.auditLog() : context.auditLog({ limit }) };
      } catch (error) { rethrowModuleError(error); }
    },

    diagnostics() {
      assertContextHealthy();
      try { return { diagnostics: context.diagnostics() }; } catch (error) { rethrowModuleError(error); }
    },
  };

  // ---- backup state load ---------------------------------------------------
  let backupState = {
    backups: [], staging: [], security: normalizeSecurityMetadata({}), retention: null,
  };
  let backupError = null;
  let backupSavedAt = null;
  let lastBackupDigest = null;
  {
    let row = null;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_BACKUP_STATE_KEY) ?? null; }
    catch (error) { backupError = `persisted backup state is unreadable: ${error?.message ?? error}`; }
    if (!backupError && row) {
      try {
        const doc = JSON.parse(row.value_json);
        if (!isRecord(doc) || doc.schema !== V7_BACKUP_STATE_SCHEMA || doc.version !== V7_BACKUP_STATE_VERSION) {
          throw new Error('unsupported backup state schema version');
        }
        if (!Array.isArray(doc.backups) || !Array.isArray(doc.staging)) throw new Error('backup state collections are invalid');
        const content = {
          backups: doc.backups, staging: doc.staging,
          security: doc.security ?? normalizeSecurityMetadata({}), retention: doc.retention ?? null,
        };
        const digest = sha256Hex(canonicalJson(content));
        if (typeof doc.digest !== 'string' || doc.digest !== digest) throw new Error('backup state digest mismatch');
        backupState = { ...content, security: normalizeSecurityMetadata(content.security) };
        backupSavedAt = typeof doc.savedAt === 'string' ? doc.savedAt : null;
        lastBackupDigest = digest;
      } catch (error) {
        backupError = `persisted backup state is invalid: ${error?.message ?? error}`;
      }
    }
  }

  function assertBackupHealthy() {
    if (backupError) throw new V7ContextBackupError('v7/backup-state-unreadable', backupError, 503);
    if (!profileDir) throw new V7ContextBackupError('v7/backup/unavailable', 'the runtime was created without a profile data directory', 503);
  }

  function backupContent() {
    return {
      backups: backupState.backups, staging: backupState.staging,
      security: backupState.security, retention: backupState.retention,
    };
  }

  function persistBackup(force = false) {
    if (backupError) return false;
    const content = backupContent();
    let digest;
    try { digest = sha256Hex(canonicalJson(content)); } catch { return false; }
    if (!force && digest === lastBackupDigest) return false;
    const savedAt = nowIso();
    const doc = {
      schema: V7_BACKUP_STATE_SCHEMA, version: V7_BACKUP_STATE_VERSION, savedAt, digest, ...content,
    };
    upsertSetting.run(V7_BACKUP_STATE_KEY, JSON.stringify(doc), savedAt);
    lastBackupDigest = digest;
    backupSavedAt = savedAt;
    return true;
  }

  if (!backupError) {
    try { persistBackup(true); } catch (error) { backupError = `backup state could not be persisted: ${error?.message ?? error}`; }
  }

  // ---- security metadata ---------------------------------------------------
  function resolveSecurity() {
    let raw;
    if (typeof security === 'function') raw = security({ now: clock(), db, ownerUserId });
    else if (security !== null && security !== undefined) raw = security;
    else raw = backupState.security;
    let normalized;
    try { normalized = normalizeSecurityMetadata(raw ?? {}); } catch (error) { rethrowModuleError(error); }
    // Real, durable local revocation evidence: any revoked device is a current
    // revocation subject; a backup that predates it cannot be restored.
    try {
      const rows = db.prepare("SELECT id, revoked_at FROM devices WHERE state = 'revoked' OR revoked_at IS NOT NULL").all();
      if (rows.length > 0) {
        const known = new Set(normalized.revoked.map((entry) => entry.id));
        const revoked = normalized.revoked.map((entry) => ({ ...entry }));
        for (const row of rows) {
          const id = `device:${row.id}`;
          if (known.has(id)) continue;
          known.add(id);
          revoked.push({ id, subject: row.id, ...(typeof row.revoked_at === 'string' && row.revoked_at ? { revokedAt: row.revoked_at } : {}) });
        }
        normalized = normalizeSecurityMetadata({ epochs: normalized.epochs, revoked, published: normalized.published });
      }
    } catch (error) {
      if (error?.name === 'EncryptedBackupError') rethrowModuleError(error);
    }
    return normalized;
  }

  function securityStatus() {
    assertBackupHealthy();
    return {
      ok: true,
      security: resolveSecurity(),
      source: (typeof security === 'function' || (security !== null && security !== undefined)) ? 'injected-seam' : 'persisted-ledger',
      stateKey: V7_BACKUP_STATE_KEY,
    };
  }

  function setSecurity(body = {}) {
    assertBackupHealthy();
    if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
    let normalized;
    try { normalized = normalizeSecurityMetadata(body); } catch (error) { rethrowModuleError(error); }
    backupState.security = normalized;
    persistBackup(true);
    return {
      security: resolveSecurity(),
      stored: normalized,
      source: (typeof security === 'function' || (security !== null && security !== undefined)) ? 'injected-seam-overrides-ledger' : 'persisted-ledger',
    };
  }

  // ---- safe profile file catalog ------------------------------------------
  function profilePathIsSafe(abs, root) {
    return typeof abs === 'string' && isInsideDirectory(root, abs) && abs !== root;
  }

  function livePathForLogical(logical) {
    if (!profileDir || typeof logical !== 'string' || !isSafeRelativePath(logical)) return null;
    if (logical === 'profile/settings/brand.json') return join(profileDir, 'brand.json');
    if (logical === 'profile/settings/capture-settings.json') return join(profileDir, 'capture-settings.json');
    for (const sourceId of DIRECTORY_SOURCE_IDS) {
      const prefix = `profile/${sourceId}/`;
      if (logical.startsWith(prefix)) {
        const rel = logical.slice(prefix.length);
        if (!isSafeRelativePath(rel)) return null;
        const root = join(profileDir, sourceId);
        const abs = resolve(root, rel);
        return profilePathIsSafe(abs, root) ? abs : null;
      }
    }
    return null;
  }

  function listSettingsFiles() {
    const out = [];
    for (const file of SETTINGS_FILES) {
      const abs = join(profileDir, file.name);
      let stat;
      try { stat = lstatSync(abs); } catch { continue; }
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      out.push({ path: file.logical, abs, size: stat.size, mode: stat.mode & 0o777, mtimeMs: Math.floor(stat.mtimeMs) });
    }
    return out;
  }

  function walkProfileDirectory(sourceId, dirName, { maxFiles = 4000, maxDepth = 16 } = {}) {
    const root = join(profileDir, dirName);
    const out = [];
    let rootStat;
    try { rootStat = lstatSync(root); } catch { return out; }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return out;
    const stack = [{ rel: '', depth: 0 }];
    while (stack.length > 0) {
      const current = stack.pop();
      const absDir = current.rel ? join(root, current.rel) : root;
      let entries;
      try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
        const abs = join(absDir, entry.name);
        let stat;
        try { stat = lstatSync(abs); } catch { continue; }
        if (stat.isSymbolicLink()) continue; // never follow symlinks
        if (stat.isDirectory()) {
          if (current.depth < maxDepth) stack.push({ rel, depth: current.depth + 1 });
          continue;
        }
        if (!stat.isFile()) continue;
        const logical = `profile/${sourceId}/${rel}`;
        if (!isSafeRelativePath(logical)) continue;
        out.push({ path: logical, abs, size: stat.size, mode: stat.mode & 0o777, mtimeMs: Math.floor(stat.mtimeMs) });
        if (out.length > maxFiles) {
          fail('v7/backup/source-too-large', `source "${sourceId}" has more than ${maxFiles} files; choose a narrower source set`, 400);
        }
      }
    }
    out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return out;
  }

  function listSourceEntries(sourceId) {
    const def = V7_BACKUP_SOURCE_DEFS.find((item) => item.id === sourceId);
    if (!def) fail('v7/backup/unknown-source', `unknown backup source: ${String(sourceId)}`, 400);
    if (def.kind === 'settings') return listSettingsFiles();
    if (def.kind === 'directory') return walkProfileDirectory(def.id, def.dir);
    return []; // snapshot is virtual
  }

  function takeSafeSnapshotText() {
    let snapshot;
    if (typeof safeSnapshot === 'function') snapshot = safeSnapshot({ db, now: clock, dataDir: profileDir, ownerUserId });
    else if (safeSnapshot !== null && safeSnapshot !== undefined) snapshot = safeSnapshot;
    else snapshot = buildSafeProfileSnapshot(db, { now: clock });
    if (typeof snapshot === 'string') return snapshot;
    if (snapshot === null || snapshot === undefined) fail('v7/backup/snapshot-invalid', 'the safe snapshot adapter returned no data', 500);
    try {
      const text = JSON.stringify(snapshot);
      if (typeof text !== 'string') throw new Error('not JSON-serialisable');
      return text;
    } catch { fail('v7/backup/snapshot-invalid', 'the safe snapshot adapter must return JSON-serialisable data', 500); }
  }

  function collectBackupFiles(sourceIds) {
    const files = [];
    const groups = [];
    const losses = [];
    for (const sourceId of sourceIds) {
      const def = V7_BACKUP_SOURCE_DEFS.find((item) => item.id === sourceId);
      if (!def) fail('v7/backup/unknown-source', `unknown backup source: ${String(sourceId)}`, 400);
      if (def.kind === 'snapshot') {
        const text = takeSafeSnapshotText();
        files.push({ path: 'snapshot/safe-profile.json', bytes: Buffer.from(text, 'utf8'), mode: 0o600, mtimeMs: clock() });
        groups.push({ id: sourceId, files: 1, bytes: Buffer.byteLength(text) });
        continue;
      }
      const entries = listSourceEntries(sourceId);
      let bytes = 0;
      for (const entry of entries) {
        let data;
        try {
          data = readFileSync(entry.abs);
        } catch (error) {
          // A file that was enumerable but could not be read must never be
          // dropped silently: record the logical path and the OS error code so
          // the backup receipt can report exactly what is missing.
          losses.push({
            path: entry.path,
            reason: 'unreadable',
            code: typeof error?.code === 'string' ? error.code : 'READ_FAILED',
          });
          continue;
        }
        files.push({ path: entry.path, bytes: data, mode: entry.mode, mtimeMs: entry.mtimeMs });
        bytes += data.length;
      }
      groups.push({ id: sourceId, files: entries.length, bytes });
    }
    losses.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { files, groups, losses };
  }

  function collectCurrentProfileFiles() {
    const files = [];
    if (!profileDir) return files;
    const collect = (entries) => {
      for (const entry of entries) {
        let bytes;
        try { bytes = readFileSync(entry.abs); } catch { continue; }
        files.push({ path: entry.path, bytes, mode: entry.mode, mtimeMs: entry.mtimeMs });
      }
    };
    collect(listSettingsFiles());
    for (const sourceId of DIRECTORY_SOURCE_IDS) collect(walkProfileDirectory(sourceId, sourceId));
    return files;
  }

  // ---- backup helpers ------------------------------------------------------
  function schemaInfo() {
    let versions = [];
    try { versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version); } catch { versions = []; }
    return { version: versions.length, migrations: versions };
  }

  function resolvePassphrase(body) {
    const supplied = isRecord(body) && Object.prototype.hasOwnProperty.call(body, 'passphrase') ? body.passphrase : undefined;
    const chosen = supplied !== undefined ? supplied : passphrase;
    if (chosen === undefined || chosen === null) {
      fail('ERR_BACKUP_WEAK_KEY', 'a backup passphrase is required (request body passphrase or the server-side SHALL_V7_BACKUP_PASSPHRASE seam)', 400);
    }
    return chosen;
  }

  function normalizeId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id) ? id : null;
  }

  function getBackupRecord(id) {
    assertBackupHealthy();
    const safeId = normalizeId(id);
    const record = safeId ? backupState.backups.find((item) => item.id === safeId) : null;
    if (!record) fail('v7/backup/not-found', 'backup not found', 404);
    return record;
  }

  function archivePathFor(record) {
    if (typeof record.archiveFile !== 'string' || !/^[A-Za-z0-9._-]+\.shallenc$/.test(record.archiveFile)) {
      fail('v7/backup-state-invalid', 'stored backup archive reference is invalid', 503);
    }
    const abs = resolve(archiveDir, record.archiveFile);
    if (!isInsideDirectory(archiveDir, abs)) fail('v7/backup-state-invalid', 'stored backup archive escapes the archive directory', 503);
    return abs;
  }

  function readVerifiedArchiveBytes(record) {
    const abs = archivePathFor(record);
    if (!existsSync(abs)) fail('v7/backup/archive-missing', 'backup archive file is missing', 409);
    const bytes = readFileSync(abs);
    const sha = sha256Hex(bytes);
    if (typeof record.archiveSha256 === 'string' && record.archiveSha256 !== sha) {
      fail('v7/backup/archive-integrity-failed', 'backup archive bytes no longer match the stored sha256', 409);
    }
    return bytes;
  }

  function backupView(record) {
    return {
      id: record.id, createdAt: record.createdAt, bytes: record.bytes, archiveSha256: record.archiveSha256,
      archiveFile: record.archiveFile, sources: Array.isArray(record.sources) ? [...record.sources] : [],
      manifest: record.manifest,
      losses: Array.isArray(record.losses) ? record.losses.map((loss) => ({ ...loss })) : [],
    };
  }

  function safeViewStaging(staging) {
    return {
      stagingId: staging.stagingId,
      archiveId: staging.archiveId,
      baseFingerprint: staging.baseFingerprint,
      runtimeInactive: staging.runtimeInactive === true,
      requiresReconciliation: staging.requiresReconciliation === true,
      stagedFiles: (staging.stagedFiles ?? []).map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, mode: f.mode, mtimeMs: f.mtimeMs })),
      preservedFiles: (staging.preservedFiles ?? []).map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, mode: f.mode, mtimeMs: f.mtimeMs })),
      preview: staging.preview,
    };
  }

  function serializeStaging(staging) {
    const enc = (file) => ({ ...file, bytes: Buffer.from(file.bytes).toString('base64') });
    return {
      stagingId: staging.stagingId, archiveId: staging.archiveId, archiveCreatedAt: staging.archiveCreatedAt,
      baseFingerprint: staging.baseFingerprint,
      stagedFiles: staging.stagedFiles.map(enc), targetFiles: staging.targetFiles.map(enc),
      preservedFiles: staging.preservedFiles.map(enc),
      runtime: staging.runtime, preview: staging.preview,
      runtimeInactive: staging.runtimeInactive, requiresReconciliation: staging.requiresReconciliation,
    };
  }

  function deserializeStaging(raw) {
    const dec = (file) => ({ ...file, bytes: Buffer.from(file.bytes, 'base64') });
    return {
      ...raw,
      stagedFiles: raw.stagedFiles.map(dec), targetFiles: raw.targetFiles.map(dec), preservedFiles: raw.preservedFiles.map(dec),
    };
  }

  function stagingDocPath(stagingId) {
    if (typeof stagingId !== 'string' || !V7_BACKUP_STAGING_ID_RE.test(stagingId)) return null;
    const dir = join(stagingRoot, stagingId);
    if (!isInsideDirectory(stagingRoot, dir)) return null;
    return join(dir, 'staging.json');
  }

  function readStagingDoc(stagingId) {
    const path = stagingDocPath(stagingId);
    if (!path || !existsSync(path)) fail('v7/backup/staging-not-found', 'restore staging not found', 404);
    let doc;
    try { doc = JSON.parse(readFileSync(path, 'utf8')); } catch { fail('v7/backup/staging-invalid', 'restore staging is unreadable', 409); }
    if (!isRecord(doc) || doc.schema !== V7_BACKUP_STAGING_SCHEMA || doc.version !== V7_BACKUP_STAGING_VERSION
        || doc.stagingId !== stagingId || !isRecord(doc.staging)) {
      fail('v7/backup/staging-invalid', 'restore staging has an unexpected schema', 409);
    }
    return doc;
  }

  function availableDiskBytes() {
    try {
      const stats = statfsSync(profileDir);
      const bytes = Number(stats.bavail) * Number(stats.bsize);
      return Number.isFinite(bytes) && bytes >= 0 ? bytes : undefined;
    } catch { return undefined; }
  }

  function buildRestoreInput(record, body) {
    const pass = resolvePassphrase(body);
    const archive = readVerifiedArchiveBytes(record);
    const selection = isRecord(body) && body.selection !== undefined ? body.selection : undefined;
    const replacePaths = isRecord(body) && body.replacePaths !== undefined ? body.replacePaths : undefined;
    let overwriteExisting = false;
    if (isRecord(body) && body.overwriteExisting !== undefined) {
      if (typeof body.overwriteExisting !== 'boolean') fail('v7/backup/invalid-body', 'overwriteExisting must be boolean', 400);
      overwriteExisting = body.overwriteExisting;
    }
    return {
      archive, passphrase: pass,
      current: collectCurrentProfileFiles(),
      ...(selection !== undefined ? { selection } : {}),
      ...(replacePaths !== undefined ? { replacePaths } : {}),
      overwriteExisting,
      expectedAccountId: ownerUserId ?? undefined,
      currentSchema: { version: schemaInfo().version },
      availableBytes: availableDiskBytes(),
      currentSecurity: resolveSecurity(),
    };
  }

  function parseSourceIds(body) {
    const raw = isRecord(body) ? body.sources : undefined;
    if (!Array.isArray(raw) || raw.length === 0) fail('v7/backup/invalid-body', 'sources must be a non-empty array of known source ids', 400);
    const out = [];
    for (const sourceId of raw) {
      if (typeof sourceId !== 'string' || !V7_BACKUP_SOURCE_IDS.has(sourceId)) {
        fail('v7/backup/unknown-source', `unknown backup source: ${String(sourceId)}`, 400);
      }
      if (!out.includes(sourceId)) out.push(sourceId);
    }
    return out;
  }

  // ---- backup API ----------------------------------------------------------
  const backupsApi = {
    status() {
      if (backupError) {
        return { ok: false, code: 'v7/backup-state-unreadable', error: backupError, stateKey: V7_BACKUP_STATE_KEY, schema: V7_BACKUP_STATE_SCHEMA };
      }
      return {
        ok: true, stateKey: V7_BACKUP_STATE_KEY, schema: V7_BACKUP_STATE_SCHEMA, version: V7_BACKUP_STATE_VERSION,
        savedAt: backupSavedAt,
        backupCount: backupState.backups.length,
        stagingCount: backupState.staging.filter((item) => !item.committedAt).length,
        sourceIds: [...V7_BACKUP_SOURCE_IDS],
        retention: backupState.retention,
        securitySource: (typeof security === 'function' || (security !== null && security !== undefined)) ? 'injected-seam' : 'persisted-ledger',
        archiveDir: `${V7_BACKUP_ARCHIVE_DIR}/archives`,
        stagingDir: V7_BACKUP_STAGING_DIR,
        restoreDir: V7_BACKUP_RESTORE_DIR,
        profileDirConfigured: Boolean(profileDir),
        passphraseSeamConfigured: typeof passphrase === 'string' && passphrase.length > 0,
        requiresReconciliation: true,
        runtimeInactive: true,
      };
    },

    sources() {
      assertBackupHealthy();
      const sources = [];
      for (const def of V7_BACKUP_SOURCE_DEFS) {
        if (def.kind === 'snapshot') {
          sources.push({ id: def.id, label: def.label, kind: def.kind, available: true, fileCount: 1 });
          continue;
        }
        let entries = [];
        try { entries = listSourceEntries(def.id); } catch { entries = []; }
        sources.push({
          id: def.id, label: def.label, kind: def.kind, available: entries.length > 0,
          fileCount: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
        });
      }
      return { sources, defaultExclusions: 'encryptedBackup default secret path denylist + caller excludeGlobs' };
    },

    list() {
      assertBackupHealthy();
      return {
        backups: backupState.backups.map(backupView),
        count: backupState.backups.length,
        revisionSavedAt: backupSavedAt,
      };
    },

    get(id) {
      assertBackupHealthy();
      return { backup: backupView(getBackupRecord(id)) };
    },

    security() { return securityStatus(); },
    setSecurity(body) { return setSecurity(body); },

    create(body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      const sourceIds = parseSourceIds(body);
      let excludeGlobs = [];
      if (body.excludeGlobs !== undefined) {
        if (!Array.isArray(body.excludeGlobs) || body.excludeGlobs.some((glob) => typeof glob !== 'string' || !glob)) {
          fail('ERR_BACKUP_INVALID_INPUT', 'excludeGlobs must be an array of non-empty strings', 400);
        }
        excludeGlobs = [...body.excludeGlobs];
      }
      if (body.includeSecretPaths !== undefined) {
        // Never allow an owner request to bypass the default secret denylist
        // through this API.
        fail('v7/backup/secret-paths-not-included', 'includeSecretPaths is not supported by this API; secret-named files are always excluded', 400);
      }
      let idempotencyKey = null;
      if (body.idempotencyKey !== undefined && body.idempotencyKey !== null) {
        if (typeof body.idempotencyKey !== 'string' || !body.idempotencyKey.trim()
          || body.idempotencyKey.length > 160) {
          fail('v7/backup/invalid-body', 'idempotencyKey must be a non-empty string of at most 160 characters', 400);
        }
        idempotencyKey = body.idempotencyKey.trim();
        const replay = backupState.backups.find((item) => item.idempotencyKey === idempotencyKey);
        if (replay) {
          const fingerprint = sha256Hex(canonicalJson({
            sourceIds: [...sourceIds].sort(), excludeGlobs: [...excludeGlobs].sort(),
          }));
          if (replay.requestFingerprint !== fingerprint) {
            fail('v7/backup/idempotency-conflict',
              'idempotencyKey was already used for a different backup request', 409);
          }
          // Replaying the same operation identity returns the identical
          // receipt and writes no new archive/state.
          return { backup: backupView(replay), idempotent: true };
        }
      }
      const pass = resolvePassphrase(body);
      const { files, losses } = collectBackupFiles(sourceIds);
      if (files.length === 0) fail('v7/backup/no-files-selected', 'the selected sources contain no profile files to back up', 400);
      const backupId = `v7b_${randomUUID()}`;
      const createdAtMs = clock();
      const schema = schemaInfo();
      let created;
      try {
        created = createEncryptedBackup({
          files, passphrase: pass, now: createdAtMs, backupId,
          security: resolveSecurity(), accountId: ownerUserId ?? undefined,
          schema: { version: schema.version }, app: V7_BACKUP_APP,
          excludeGlobs,
        });
      } catch (error) { rethrowModuleError(error); }

      mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
      const archiveFile = `${created.id}.shallenc`;
      const archivePath = join(archiveDir, archiveFile);
      if (!isInsideDirectory(archiveDir, archivePath)) fail('v7/backup-state-invalid', 'archive path escapes the archive directory', 503);
      const tmpPath = join(archiveDir, `.${archiveFile}.${randomUUID()}.tmp`);
      writeFileSync(tmpPath, created.archive, { mode: 0o600 });
      renameSync(tmpPath, archivePath);

      // Honest per-source counts come from the manifest that was actually
      // encrypted (after secret/exclude filtering), never from pre-filter bytes.
      const groupOf = (path) => {
        if (path.startsWith('snapshot/')) return 'safe-snapshot';
        if (path.startsWith('profile/settings/')) return 'settings';
        for (const id of DIRECTORY_SOURCE_IDS) if (path.startsWith(`profile/${id}/`)) return id;
        return 'other';
      };
      const includedGroups = sourceIds.map((id) => ({ id, files: 0, bytes: 0 }));
      for (const file of created.manifest.files) {
        let group = includedGroups.find((g) => g.id === groupOf(file.path));
        if (!group) { group = { id: 'other', files: 0, bytes: 0 }; includedGroups.push(group); }
        group.files += 1; group.bytes += file.size;
      }
      const record = {
        id: created.id, createdAt: created.createdAt, archiveFile, archiveSha256: created.archiveSha256,
        bytes: created.bytes, manifest: created.manifest, sources: sourceIds, groups: includedGroups,
        losses,
        idempotencyKey,
        requestFingerprint: idempotencyKey
          ? sha256Hex(canonicalJson({
            sourceIds: [...sourceIds].sort(), excludeGlobs: [...excludeGlobs].sort(),
          }))
          : null,
      };
      backupState.backups.push(record);
      persistBackup(true);
      // Absolute safety net: the typed passphrase must never appear in the
      // persisted state row. (The state builder never receives it.)
      try {
        const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_BACKUP_STATE_KEY);
        if (typeof pass === 'string' && typeof row?.value_json === 'string' && row.value_json.includes(pass)) {
          backupState.backups = backupState.backups.filter((item) => item.id !== record.id);
          persistBackup(true);
          try { rmSync(archivePath, { force: true }); } catch { /* best effort */ }
          fail('v7/backup/passphrase-persisted', 'refusing to keep a backup whose passphrase appears in persisted state', 500);
        }
      } catch (error) {
        if (error instanceof V7ContextBackupError) throw error;
      }
      return { backup: backupView(record) };
    },

    verify(id, body = {}) {
      assertBackupHealthy();
      const record = getBackupRecord(id);
      const pass = resolvePassphrase(body);
      const archive = readVerifiedArchiveBytes(record);
      let verification;
      try { verification = verifyEncryptedBackup(archive, pass); } catch (error) { rethrowModuleError(error); }
      return { verified: verification };
    },

    preview(id, body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      const record = getBackupRecord(id);
      let input;
      try { input = buildRestoreInput(record, body); } catch (error) { rethrowModuleError(error); }
      let preview;
      try { preview = previewRestore(input); } catch (error) { rethrowModuleError(error); }
      return { preview };
    },

    stage(id, body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      const record = getBackupRecord(id);
      let input;
      try { input = buildRestoreInput(record, body); } catch (error) { rethrowModuleError(error); }
      let staging;
      try { staging = stageRestore(input); } catch (error) { rethrowModuleError(error); }
      if (typeof staging.stagingId !== 'string' || !V7_BACKUP_STAGING_ID_RE.test(staging.stagingId)) {
        fail('v7/backup/staging-invalid', 'the backup module produced an unexpected staging id', 500);
      }
      const dir = join(stagingRoot, staging.stagingId);
      const docPath = join(dir, 'staging.json');
      if (!isInsideDirectory(stagingRoot, dir)) fail('v7/backup-state-invalid', 'staging path escapes the staging directory', 503);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Write the staged plaintext bytes into the controlled staging directory
      // (0600), then the serialized staging plan (also contains the base64
      // file bytes) with the same protection.
      for (const file of staging.stagedFiles) {
        const target = join(dir, 'files', file.path);
        if (!isSafeRelativePath(file.path) || !isInsideDirectory(join(dir, 'files'), target)) {
          fail('ERR_BACKUP_UNSAFE_PATH', `refusing to stage an unsafe path: ${file.path}`, 400);
        }
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, file.bytes, { mode: 0o600 });
      }
      const doc = {
        schema: V7_BACKUP_STAGING_SCHEMA, version: V7_BACKUP_STAGING_VERSION,
        createdAt: nowIso(), stagingId: staging.stagingId, archiveId: record.id,
        archiveSha256: record.archiveSha256,
        baseFingerprint: staging.baseFingerprint,
        backupSecurity: record.manifest.security,
        selection: input.selection ?? null, replacePaths: input.replacePaths ?? [],
        overwriteExisting: input.overwriteExisting === true,
        staging: serializeStaging(staging),
      };
      writeFileSync(docPath, JSON.stringify(doc), { mode: 0o600 });
      const existing = backupState.staging.findIndex((item) => item.stagingId === staging.stagingId);
      const meta = {
        stagingId: staging.stagingId, archiveId: record.id, createdAt: doc.createdAt,
        baseFingerprint: staging.baseFingerprint, selection: doc.selection, replacePaths: doc.replacePaths,
        overwriteExisting: doc.overwriteExisting, stagedFileCount: staging.stagedFiles.length,
        preservedFileCount: staging.preservedFiles.length,
        committedAt: null,
      };
      if (existing >= 0) backupState.staging[existing] = meta; else backupState.staging.push(meta);
      persistBackup(true);
      return {
        staging: {
          ...meta,
          runtimeInactive: true,
          requiresReconciliation: true,
          preview: staging.preview,
          files: safeViewStaging(staging).stagedFiles,
        },
      };
    },

    listStaging() {
      assertBackupHealthy();
      return { staging: backupState.staging.map((item) => ({ ...item })) };
    },

    getStaging(stagingId) {
      assertBackupHealthy();
      const meta = backupState.staging.find((item) => item.stagingId === stagingId);
      if (!meta) fail('v7/backup/staging-not-found', 'restore staging not found', 404);
      const doc = readStagingDoc(stagingId);
      return { staging: { ...meta, ...safeViewStaging(doc.staging) } };
    },

    discardStaging(stagingId) {
      assertBackupHealthy();
      const path = stagingDocPath(stagingId);
      if (!path) fail('v7/backup/staging-not-found', 'restore staging not found', 404);
      const index = backupState.staging.findIndex((item) => item.stagingId === stagingId);
      if (index < 0) fail('v7/backup/staging-not-found', 'restore staging not found', 404);
      const dir = join(stagingRoot, stagingId);
      if (isInsideDirectory(stagingRoot, dir)) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
      backupState.staging.splice(index, 1);
      persistBackup(true);
      return { discarded: true, stagingId };
    },

    commit(stagingId, body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      const meta = backupState.staging.find((item) => item.stagingId === stagingId);
      if (!meta) fail('v7/backup/staging-not-found', 'restore staging not found', 404);
      if (meta.committedAt) fail('v7/backup/staging-already-committed', 'restore staging was already committed', 409);
      const doc = readStagingDoc(stagingId);
      const target = body.target === undefined ? 'restore-dir' : body.target;
      if (target !== 'restore-dir' && target !== 'live') fail('v7/backup/invalid-target', "target must be 'restore-dir' or 'live'", 400);
      const confirm = body.confirm === true;
      if (body.confirm !== undefined && typeof body.confirm !== 'boolean') fail('v7/backup/invalid-body', 'confirm must be boolean', 400);
      const staging = deserializeStaging(doc.staging);
      if (target === 'live') {
        if (!confirm) fail('v7/backup/confirm-required', "writing restore files to the live profile requires target:'live' and confirm:true", 409);
        if (staging.stagedFiles.some((file) => livePathForLogical(file.path) === null)) {
          fail('v7/backup/virtual-file-not-live', 'this staging contains virtual snapshot entries; use target restore-dir instead of live', 409);
        }
      }
      // Re-evaluate the security gate at commit time: a staging created before
      // a revocation/epoch advance must not commit.
      const gate = evaluateRestoreSecurityGate({ backupSecurity: doc.backupSecurity, currentSecurity: resolveSecurity() });
      if (!gate.ok) {
        const issue = gate.issues[0];
        throw new V7ContextBackupError(issue.code, issue.message, 409);
      }
      let committed;
      try { committed = commitRestore(staging, collectCurrentProfileFiles()); } catch (error) { rethrowModuleError(error); }

      const commitDir = join(restoreRoot, stagingId);
      if (!isInsideDirectory(restoreRoot, commitDir)) fail('v7/backup-state-invalid', 'restore path escapes the restore directory', 503);
      const writeCommittedFile = (root, file) => {
        if (!isSafeRelativePath(file.path)) fail('ERR_BACKUP_UNSAFE_PATH', `unsafe restore path: ${file.path}`, 400);
        const abs = join(root, file.path);
        if (!isInsideDirectory(root, abs)) fail('ERR_BACKUP_UNSAFE_PATH', `unsafe restore path: ${file.path}`, 400);
        mkdirSync(dirname(abs), { recursive: true, mode: 0o700 });
        writeFileSync(abs, file.bytes, { mode: file.mode ?? 0o600 });
        return abs;
      };
      const preserved = [];
      for (const file of committed.preservedFiles) {
        writeCommittedFile(join(commitDir, 'preserved'), file);
        preserved.push({ path: file.path, size: file.size ?? file.bytes.length, sha256: file.sha256 ?? null });
      }
      let liveAppliedPaths = [];
      if (target === 'live') {
        for (const file of staging.stagedFiles) {
          if (!committed.restoredPaths.includes(file.path)) continue;
          const abs = livePathForLogical(file.path);
          if (!abs) fail('v7/backup/virtual-file-not-live', `refusing to write a non-profile path live: ${file.path}`, 409);
          if (databasePath && resolve(databasePath) === abs) {
            fail('v7/backup/live-database-refused', 'this runtime never overwrites the live SQLite database file; use the existing offline restore flow', 409);
          }
          if (!isInsideDirectory(profileDir, abs)) fail('ERR_BACKUP_UNSAFE_PATH', `live path escapes the profile: ${file.path}`, 400);
          mkdirSync(dirname(abs), { recursive: true, mode: 0o700 });
          const tmp = join(dirname(abs), `.${randomUUID()}.restore.tmp`);
          writeFileSync(tmp, file.bytes, { mode: file.mode ?? 0o600 });
          renameSync(tmp, abs);
          liveAppliedPaths.push(file.path);
        }
      } else {
        for (const file of staging.stagedFiles) {
          if (!committed.restoredPaths.includes(file.path)) continue;
          writeCommittedFile(join(commitDir, 'files'), file);
        }
      }
      const committedAt = nowIso();
      meta.committedAt = committedAt;
      meta.commitTarget = target;
      persistBackup(true);

      return {
        committed: true,
        stagingId,
        archiveId: doc.archiveId,
        target,
        committedAt,
        restoreDir: relative(profileDir, commitDir).split('\\').join('/'),
        restoredPaths: committed.restoredPaths,
        unchangedPaths: committed.unchangedPaths,
        keptCurrentPaths: committed.keptCurrentPaths,
        preservedFiles: preserved,
        liveAppliedPaths: target === 'live' ? liveAppliedPaths : [],
        runtimeInactive: committed.runtimeInactive === true,
        requiresReconciliation: committed.requiresReconciliation === true,
        runtime: committed.runtime ? {
          counts: committed.runtime.counts, suppressed: committed.runtime.suppressed,
        } : null,
        preview: {
          ok: committed.preview?.ok === true, checks: committed.preview?.checks ?? null,
          summary: committed.preview?.summary ?? null,
        },
      };
    },

    retentionPlan(body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      for (const key of Object.keys(body)) {
        if (key !== 'keepLast' && key !== 'keepDays') fail('ERR_BACKUP_INVALID_INPUT', `unknown retention policy field: ${key}`, 400);
      }
      const policy = {};
      if (body.keepLast !== undefined) policy.keepLast = body.keepLast;
      if (body.keepDays !== undefined) policy.keepDays = body.keepDays;
      if (policy.keepLast === undefined && policy.keepDays === undefined) fail('v7/backup/invalid-retention', 'keepLast and/or keepDays is required', 400);
      let plan;
      try {
        plan = planRetention(
          backupState.backups.map((record) => ({ id: record.id, createdAt: record.createdAt, bytes: record.bytes })),
          { ...policy, now: nowIso() },
        );
      } catch (error) { rethrowModuleError(error); }
      return {
        plan: {
          keptIds: plan.keptIds, removedIds: plan.removedIds, nowMs: plan.nowMs,
          kept: plan.kept, removed: plan.removed,
        },
      };
    },

    applyRetention(body = {}) {
      assertBackupHealthy();
      if (!isRecord(body)) fail('v7/backup/invalid-body', 'a JSON object body is required', 400);
      if (body.confirm !== true) fail('v7/backup/confirm-required', 'applying retention deletes archived backups; explicit confirm:true is required', 409);
      const { plan } = backupsApi.retentionPlan({ keepLast: body.keepLast, keepDays: body.keepDays });
      const removedIds = plan.removedIds;
      for (const id of removedIds) {
        const record = backupState.backups.find((item) => item.id === id);
        if (!record) continue;
        try {
          const abs = archivePathFor(record);
          if (existsSync(abs)) rmSync(abs, { force: true });
        } catch (error) { if (error instanceof V7ContextBackupError) throw error; }
      }
      backupState.backups = backupState.backups.filter((record) => !removedIds.includes(record.id));
      backupState.staging = backupState.staging.filter((item) => !removedIds.includes(item.archiveId) || item.committedAt);
      backupState.retention = {
        keepLast: body.keepLast ?? null, keepDays: body.keepDays ?? null, appliedAt: nowIso(), removedCount: removedIds.length,
      };
      persistBackup(true);
      return { applied: true, removedIds, keptIds: plan.keptIds, retention: backupState.retention };
    },
  };

  return {
    context: contextApi,
    backups: backupsApi,
    stateKeys: Object.freeze({ context: V7_CONTEXT_STATE_KEY, backup: V7_BACKUP_STATE_KEY }),
    get contextError() { return contextError; },
    get backupError() { return backupError; },
    persistContext,
    persistBackup,
  };
}

export { ContextManagerError, EncryptedBackupError };
