/**
 * V10 R02 / V7 C4 — pure deterministic backup-restore rehearsal evaluator.
 *
 * The evaluator is a pure data-in/data-out core. It never performs a restore,
 * never reads or writes a filesystem, never opens a network connection, never
 * reads a wall clock and never touches randomness. The only import is the
 * SHA-256 helper from `node:crypto`.
 *
 * A host performs the real rehearsal against its own throwaway target profile
 * and hands this module caller-supplied evidence:
 *
 *   - a sealed plan (target is an empty, isolated profile; never the source);
 *   - manifests for the source before and after the rehearsal, the target
 *     before the rehearsal and the restored target after it;
 *   - the backup verification receipt (wrong key / corruption outcomes);
 *   - the ordered restore execution receipt (verify, decrypt, schema, space,
 *     migrate, write, verify_restored) including the space observation;
 *   - optional caller receipts for measured recovery time and measured data
 *     loss. Absent receipts produce `status: "unknown"` with null values —
 *     this module never substitutes the evaluation clock for measured time
 *     and never invents a number.
 *
 * The evaluator compares source against restored for exact data rows
 * (count, bytes, SHA-256), file hashes/sizes/modes/ownership, schema version
 * and migration chain, audit history IDs + sequence + hashes, account consent
 * and revocation epochs, restored runtime inactivity (schedules, devices,
 * approvals, in-flight writes), and exclusions for external projects,
 * binaries, tokens and device secrets. It also binds the plan to the target
 * and requires evidence that the original profile is unchanged, so an
 * abandoned partial target stays isolated and the original is untouched.
 *
 * There is no runtime wiring, HTTP route, persistence, UI, scheduler or
 * actual backup/restore implementation here. This core evaluates evidence; it
 * does not authenticate the caller's receipts or re-run cryptography.
 */

import { createHash } from 'node:crypto';

export const RESTORE_DRILL_VERSION = 1;
export const RESTORE_DRILL_PLAN_SCHEMA = 'shall.restoreDrill.plan.v1';
export const RESTORE_DRILL_REPORT_SCHEMA = 'shall.restoreDrill.report.v1';
export const RESTORE_DRILL_VERDICTS = Object.freeze(['pass', 'blocked']);
export const RESTORE_DRILL_RUNTIME_COLLECTIONS = Object.freeze([
  'schedules',
  'devices',
  'approvals',
  'inFlightWrites',
]);
export const RESTORE_DRILL_RUNTIME_STATES = Object.freeze([
  'pending_reconciliation',
  'revoked',
  'dropped_replay',
]);
export const RESTORE_DRILL_HARDENING_SCHEMA = 'shall.isolated-full-restore.hardening.v1';
export const RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA = 'shall.isolated-full-restore.goal-approval-reconciliation.v1';
export const RESTORE_DRILL_HARDENING_TABLES = Object.freeze([
  'schedules',
  'schedule_runs',
  'schedule_occurrences',
  'devices',
  'approvals',
  'permission_grants',
  'spending_authorizations',
  'compute_nodes',
  'shall_offline_outbox',
  'prompt_runs',
  'goals',
  'compute_leases',
  'task_leases',
  'game_build_jobs',
  'autopilot_runs',
  'agent_assignments',
  'handoff_packages',
  'worktrees',
  'watchdog_recovery_checkpoints',
  'preview_sessions',
  'device_policies',
  'project_devices',
  'permission_proposals',
  'proactive_scan_settings',
  'agent_handoffs',
  'plugins',
  'agent_definitions',
  'agent_integrations',
  'feature_overrides',
  'game_budgets',
  'game_monetization_policies',
  'game_sandbox_entitlements',
  'game_sandbox_wallets',
  'model_champions',
  'model_installations',
  'objectives',
  'project_agent_availability',
  'providers',
  'tenant_plans',
]);
export const RESTORE_DRILL_DURABLE_JOB_COLLECTIONS = Object.freeze([
  'schedule_runs',
  'schedule_occurrences',
  'prompt_runs',
  'goals',
  'compute_leases',
  'task_leases',
  'game_build_jobs',
  'autopilot_runs',
  'agent_assignments',
  'handoff_packages',
  'worktrees',
  'watchdog_recovery_checkpoints',
]);
// Physical status values that still mean executable/claimed work. Every
// collection in the sealed durableJobs manifest must be free of these.
export const RESTORE_DRILL_ACTIVE_JOB_STATUSES = Object.freeze({
  schedule_runs: Object.freeze(['queued', 'running']),
  schedule_occurrences: Object.freeze(['queued', 'running']),
  prompt_runs: Object.freeze(['queued', 'running', 'waiting']),
  goals: Object.freeze(['active', 'pausing', 'waiting', 'blocked', 'needs_action', 'verifying']),
  compute_leases: Object.freeze(['active']),
  task_leases: Object.freeze(['held']),
  game_build_jobs: Object.freeze(['queued', 'running']),
  autopilot_runs: Object.freeze(['open', 'drafted', 'correcting', 'verifying']),
  agent_assignments: Object.freeze(['assigned']),
  handoff_packages: Object.freeze(['ready', 'claimed']),
  worktrees: Object.freeze(['active']),
  watchdog_recovery_checkpoints: Object.freeze(['open']),
});
export const RESTORE_DRILL_INERT_GOAL_STATES = Object.freeze([
  'draft',
  'completed',
  'cancelled',
  'archived',
  'deleted',
]);
export const RESTORE_DRILL_EXCLUSION_CATEGORIES = Object.freeze([
  'externalProjects',
  'binaries',
  'tokens',
  'deviceSecrets',
]);
// Sanctioned data-row exclusion categories. A plan must name the categories it
// sanctions; sourceBefore.excludedData / backup.excludedData then list the
// exact tables covered by that policy. Rows in any other table remain normal
// missing-row blockers, and a sanctioned table must be empty after restore.
export const RESTORE_DRILL_ROW_EXCLUSION_CATEGORIES = Object.freeze([
  'identityAndSession',
  'accountDependent',
]);
export const RESTORE_DRILL_REQUIRED_STEPS = Object.freeze([
  'verify_archive',
  'decrypt',
  'check_schema',
  'check_space',
  'migrate',
  'write',
  'verify_restored',
]);
export const RESTORE_DRILL_STEP_SUCCESS_OUTCOMES = Object.freeze(['ok', 'passed']);

// ---------------------------------------------------------------------------
// Typed errors and blocker codes
// ---------------------------------------------------------------------------

export const RESTORE_DRILL_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'restoreDrill/invalid_input',
  CLOCK_REQUIRED: 'restoreDrill/clock_required',
  INVALID_CLOCK: 'restoreDrill/invalid_clock',
  INVALID_PLAN: 'restoreDrill/invalid_plan',
  PLAN_DIGEST_MISMATCH: 'restoreDrill/plan_digest_mismatch',
  INVALID_SCHEMA_PLAN: 'restoreDrill/invalid_schema_plan',
  INVALID_MIGRATIONS: 'restoreDrill/invalid_migrations',
  INVALID_LIMIT: 'restoreDrill/invalid_limit',
  INVALID_BACKUP_BINDING: 'restoreDrill/invalid_backup_binding',
  UNSAFE_PATH: 'restoreDrill/unsafe_path',
  TARGET_NOT_ISOLATED: 'restoreDrill/target_not_isolated',
  TARGET_MATCHES_SOURCE: 'restoreDrill/target_matches_source',
});

export class RestoreDrillError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'RestoreDrillError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const ERROR = RESTORE_DRILL_ERROR_CODES;

const ISSUE_SUFFIXES = Object.freeze({
  TARGET_NOT_ISOLATED: 'target_not_isolated',
  TARGET_MATCHES_SOURCE: 'target_matches_source',
  TARGET_PROFILE_MISMATCH: 'target_profile_mismatch',
  TARGET_MANIFEST_MISSING: 'target_manifest_missing',
  TARGET_NOT_EMPTY: 'target_not_empty',
  SILENT_OVERWRITE: 'silent_overwrite',
  TARGET_PROMOTED: 'target_promoted',
  ORIGINAL_CHANGED: 'original_changed',
  ORIGINAL_UNCHANGED_UNKNOWN: 'original_unchanged_unknown',
  SOURCE_PROFILE_MISMATCH: 'source_profile_mismatch',
  BACKUP_UNVERIFIED: 'backup_unverified',
  BACKUP_WRONG_KEY: 'backup_wrong_key',
  BACKUP_CORRUPT: 'backup_corrupt',
  BACKUP_MISMATCH: 'backup_mismatch',
  RESTORE_RECEIPT_MISSING: 'restore_receipt_missing',
  RESTORE_STEPS_MISSING: 'restore_steps_missing',
  RESTORE_STEP_DUPLICATE: 'restore_step_duplicate',
  RESTORE_STEP_INVALID: 'restore_step_invalid',
  RESTORE_STEP_MISSING: 'restore_step_missing',
  RESTORE_STEP_FAILED: 'restore_step_failed',
  RESTORE_STEP_BLOCKED: 'restore_step_blocked',
  RESTORE_STEP_SKIPPED: 'restore_step_skipped',
  RESTORE_STEP_INTERRUPTED: 'restore_step_interrupted',
  RESTORE_INCOMPLETE: 'restore_incomplete',
  PARTIAL_REPORTED_COMPLETE: 'partial_reported_complete',
  SPACE_UNKNOWN: 'space_unknown',
  SPACE_INVALID: 'space_invalid',
  INSUFFICIENT_SPACE: 'insufficient_space',
  SCHEMA_MANIFEST_MISSING: 'schema_manifest_missing',
  SCHEMA_MANIFEST_INVALID: 'schema_manifest_invalid',
  SCHEMA_INCOMPATIBLE: 'schema_incompatible',
  SCHEMA_DOWNGRADE: 'schema_downgrade',
  MIGRATION_PATH_INCOMPATIBLE: 'migration_path_incompatible',
  MIGRATION_MISSING: 'migration_missing',
  MIGRATION_UNEXPECTED: 'migration_unexpected',
  MIGRATION_ORDER_MISMATCH: 'migration_order_mismatch',
  MIGRATION_INTERRUPTED: 'migration_interrupted',
  DATA_MANIFEST_MISSING: 'data_manifest_missing',
  DATA_MANIFEST_INVALID: 'data_manifest_invalid',
  DATA_TABLE_DUPLICATE: 'data_table_duplicate',
  DATA_TABLE_MISSING: 'data_table_missing',
  DATA_TABLE_UNEXPECTED: 'data_table_unexpected',
  DATA_ROW_DUPLICATE: 'data_row_duplicate',
  DATA_ROW_MISSING: 'data_row_missing',
  DATA_ROW_UNEXPECTED: 'data_row_unexpected',
  DATA_ROW_HASH_MISMATCH: 'data_row_hash_mismatch',
  DATA_ROW_SIZE_MISMATCH: 'data_row_size_mismatch',
  FILE_MANIFEST_MISSING: 'file_manifest_missing',
  FILE_MANIFEST_INVALID: 'file_manifest_invalid',
  FILE_DUPLICATE: 'file_duplicate',
  FILE_MISSING: 'file_missing',
  FILE_UNEXPECTED: 'file_unexpected',
  FILE_HASH_MISMATCH: 'file_hash_mismatch',
  FILE_SIZE_MISMATCH: 'file_size_mismatch',
  FILE_MODE_MISMATCH: 'file_mode_mismatch',
  FILE_OWNER_MISMATCH: 'file_owner_mismatch',
  FILE_GROUP_MISMATCH: 'file_group_mismatch',
  AUDIT_MANIFEST_MISSING: 'audit_manifest_missing',
  AUDIT_MANIFEST_INVALID: 'audit_manifest_invalid',
  AUDIT_DUPLICATE_ID: 'audit_duplicate_id',
  AUDIT_SOURCE_CHAIN_BROKEN: 'audit_source_chain_broken',
  AUDIT_CHAIN_BROKEN: 'audit_chain_broken',
  AUDIT_MISSING: 'audit_missing',
  AUDIT_UNEXPECTED: 'audit_unexpected',
  AUDIT_ORDER_MISMATCH: 'audit_order_mismatch',
  AUDIT_SEQUENCE_MISMATCH: 'audit_sequence_mismatch',
  AUDIT_HASH_MISMATCH: 'audit_hash_mismatch',
  ACCOUNT_MANIFEST_MISSING: 'account_manifest_missing',
  ACCOUNT_MANIFEST_INVALID: 'account_manifest_invalid',
  ACCOUNT_MISMATCH: 'account_mismatch',
  CONSENT_EPOCH_UNKNOWN: 'consent_epoch_unknown',
  REVOCATION_EPOCH_UNKNOWN: 'revocation_epoch_unknown',
  CONSENT_EPOCH_REGRESSED: 'consent_epoch_regressed',
  REVOCATION_EPOCH_REGRESSED: 'revocation_epoch_regressed',
  REVOCATION_LOST: 'revocation_lost',
  RUNTIME_MANIFEST_MISSING: 'runtime_manifest_missing',
  RUNTIME_RECORD_INVALID: 'runtime_record_invalid',
  RUNTIME_ACTIVE: 'runtime_active',
  RUNTIME_PENDING_RECONCILIATION_MISSING: 'runtime_pending_reconciliation_missing',
  RUNTIME_STATE_INVALID: 'runtime_state_invalid',
  HARDENING_EVIDENCE_INVALID: 'hardening_evidence_invalid',
  GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION: 'goal_approvals_pending_owner_reconciliation',
  GOAL_APPROVAL_RECONCILIATION_MISSING: 'goal_approval_reconciliation_missing',
  GOAL_APPROVAL_RECONCILIATION_INVALID: 'goal_approval_reconciliation_invalid',
  SCHEDULE_ENABLED: 'schedule_enabled',
  SCHEDULE_NEXT_RUN: 'schedule_next_run',
  DEVICE_TRUSTED: 'device_trusted',
  DEVICE_ENABLED: 'device_enabled',
  APPROVAL_EFFECTIVE: 'approval_effective',
  APPROVAL_EFFECTIVE_AT: 'approval_effective_at',
  APPROVAL_REQUIRES_REAPPROVAL: 'approval_requires_reapproval',
  APPROVAL_VALID: 'approval_valid',
  INFLIGHT_ACTIVE: 'inflight_active',
  INFLIGHT_REPLAYABLE: 'inflight_replayable',
  EXCLUDED_MANIFEST_MISSING: 'excluded_manifest_missing',
  EXCLUDED_MANIFEST_INVALID: 'excluded_manifest_invalid',
  EXCLUDED_NOT_COVERED: 'excluded_not_covered',
  EXCLUDED_CONTENT_RESTORED: 'excluded_content_restored',
  ROW_EXCLUSION_MANIFEST_MISSING: 'row_exclusion_manifest_missing',
  ROW_EXCLUSION_MANIFEST_INVALID: 'row_exclusion_manifest_invalid',
  ROW_EXCLUSION_NOT_COVERED: 'row_exclusion_not_covered',
  ROW_EXCLUSION_CONTENT_RESTORED: 'row_exclusion_content_restored',
  RECOVERY_TIME_UNKNOWN: 'recovery_time_unknown',
  RECOVERY_TIME_INVALID: 'recovery_time_invalid',
  RECOVERY_TIME_EXCEEDED: 'recovery_time_exceeded',
  DATA_LOSS_UNKNOWN: 'data_loss_unknown',
  DATA_LOSS_INVALID: 'data_loss_invalid',
  DATA_LOSS_EXCEEDED: 'data_loss_exceeded',
  DATA_LOSS_UNDERSTATED: 'data_loss_understated',
  DATA_LOSS_INTENTIONAL_UNKNOWN: 'data_loss_intentional_unknown',
});

export const RESTORE_DRILL_ISSUES = Object.freeze(
  Object.fromEntries(
    Object.entries(ISSUE_SUFFIXES).map(([key, suffix]) => [key, `restoreDrill/${suffix}`]),
  ),
);

const I = RESTORE_DRILL_ISSUES;

const ALL_EXCLUSION_CATEGORIES = RESTORE_DRILL_EXCLUSION_CATEGORIES;
const ALL_ROW_EXCLUSION_CATEGORIES = RESTORE_DRILL_ROW_EXCLUSION_CATEGORIES;
const SHA256_RE = /^[0-9a-f]{64}$/i;

// ---------------------------------------------------------------------------
// Pure helpers (no wall clock, no randomness, no I/O)
// ---------------------------------------------------------------------------

function fail(code, message, details) {
  throw new RestoreDrillError(code, message, details);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/**
 * Canonical JSON used for digests: object keys sorted, undefined fields omitted.
 * JSON values only (string, finite number, boolean, null, array, plain object).
 */
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(ERROR.INVALID_INPUT, 'canonicalJson only accepts finite numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail(ERROR.INVALID_INPUT, 'canonicalJson only accepts JSON values');
  return 'null';
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function epochMs(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > 8_640_000_000_000_000) return null;
    return value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string' && value.length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isoOrNull(ms) {
  if (ms === null) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function resolveNow(options) {
  if (!isPlainObject(options)) {
    fail(ERROR.CLOCK_REQUIRED, 'an injected clock is required (second argument: { now } or { clock })');
  }
  let value;
  if (options.now !== undefined) value = options.now;
  else if (typeof options.clock === 'function') {
    try {
      value = options.clock();
    } catch {
      fail(ERROR.INVALID_CLOCK, 'the injected clock threw');
    }
  } else {
    fail(ERROR.CLOCK_REQUIRED, 'an injected clock is required (second argument: { now } or { clock })');
  }
  const ms = epochMs(value);
  if (ms === null) fail(ERROR.INVALID_CLOCK, 'the injected clock must return a finite epoch-ms, ISO or Date value');
  return ms;
}

function normalizeProfilePath(value, label) {
  if (!isNonEmptyString(value)) fail(ERROR.INVALID_INPUT, `${label} must be a non-empty absolute POSIX path`);
  if (value.includes('\0')) fail(ERROR.UNSAFE_PATH, `${label} must not contain NUL`);
  const replaced = value.replace(/\\/g, '/');
  if (!replaced.startsWith('/')) fail(ERROR.UNSAFE_PATH, `${label} must be an absolute POSIX path`);
  const parts = replaced.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) fail(ERROR.UNSAFE_PATH, `${label} must name a profile directory, not the filesystem root`);
  if (parts.some((part) => part === '.' || part === '..')) fail(ERROR.UNSAFE_PATH, `${label} must not contain . or ..`);
  return `/${parts.join('/')}`;
}

function tryNormalizeProfilePath(value) {
  try {
    return normalizeProfilePath(value, 'profile path');
  } catch {
    return null;
  }
}

function normalizeRelativePath(value, label = 'path') {
  if (!isNonEmptyString(value)) fail(ERROR.UNSAFE_PATH, `${label} must be a non-empty relative path`);
  if (value.includes('\0')) fail(ERROR.UNSAFE_PATH, `${label} must not contain NUL`);
  let p = value.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  if (p.startsWith('/')) fail(ERROR.UNSAFE_PATH, `${label} must be relative`);
  const parts = p.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) fail(ERROR.UNSAFE_PATH, `${label} must not be empty`);
  if (parts.some((part) => part === '.' || part === '..')) fail(ERROR.UNSAFE_PATH, `${label} must not contain . or ..`);
  return parts.join('/');
}

function tryNormalizeRelativePath(value) {
  try {
    return normalizeRelativePath(value);
  } catch {
    return null;
  }
}

function pathEqualsOrInside(child, parent) {
  return child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);
}

function normalizeMode(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0o7777) return null;
    return value;
  }
  if (typeof value === 'string') {
    let text = value.trim().toLowerCase();
    if (text.startsWith('0o')) text = text.slice(2);
    if (!/^[0-7]{3,4}$/.test(text)) return null;
    const parsed = Number.parseInt(text, 8);
    return parsed >= 0 && parsed <= 0o7777 ? parsed : null;
  }
  return null;
}

function digestManifest(manifest) {
  if (!isPlainObject(manifest)) return null;
  try {
    return sha256Hex(canonicalJson(manifest));
  } catch {
    return null;
  }
}

function createIssueSet() {
  const items = [];
  const seen = new Set();
  function add(code, message, details) {
    let detailsKey = '';
    if (details !== undefined) {
      try {
        detailsKey = canonicalJson(details);
      } catch {
        detailsKey = String(details);
      }
    }
    const key = `${code}|${detailsKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    const issue = { code, message };
    if (details !== undefined) issue.details = details;
    items.push(issue);
  }
  return { items, add };
}

function requirePlanString(value, label) {
  if (!isNonEmptyString(value)) fail(ERROR.INVALID_PLAN, `plan ${label} must be a non-empty string`);
  return value;
}

function normalizeProfileRef(ref, label) {
  if (!isPlainObject(ref)) fail(ERROR.INVALID_PLAN, `plan ${label} must be an object with profileId and path`);
  return {
    profileId: requirePlanString(ref.profileId, `${label}.profileId`),
    path: normalizeProfilePath(ref.path, `${label}.path`),
  };
}

function coerceMigrationIds(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    let id = null;
    if (typeof entry === 'string') id = entry;
    else if (isPlainObject(entry) && typeof entry.id === 'string') id = entry.id;
    if (!isNonEmptyString(id) || id.trim().length === 0) return null;
    if (seen.has(id)) return null;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeExpectedSchema(raw) {
  if (!isPlainObject(raw)) {
    fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema must be an object with version and migrations');
  }
  const version = raw.version;
  if (!isSafeNonNegativeInteger(version)) {
    fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema.version must be a non-negative safe integer');
  }
  let supported = raw.supportedBackupVersions;
  if (supported === undefined) supported = [version];
  if (!Array.isArray(supported) || supported.length === 0) {
    fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema.supportedBackupVersions must be a non-empty integer array');
  }
  const supportedSet = new Set();
  for (const item of supported) {
    if (!isSafeNonNegativeInteger(item)) {
      fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema.supportedBackupVersions must contain non-negative integers');
    }
    supportedSet.add(item);
  }
  if (!supportedSet.has(version)) {
    fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema.supportedBackupVersions must include expectedSchema.version');
  }
  if ([...supportedSet].some((item) => item > version)) {
    fail(ERROR.INVALID_SCHEMA_PLAN, 'plan expectedSchema.supportedBackupVersions cannot exceed expectedSchema.version');
  }
  const migrations = coerceMigrationIds(raw.migrations);
  if (migrations === null) {
    fail(ERROR.INVALID_MIGRATIONS, 'plan expectedSchema.migrations must be a unique ordered array of migration ids');
  }
  return {
    version,
    supportedBackupVersions: [...supportedSet].sort((a, b) => a - b),
    migrations,
  };
}

function normalizeBackupBinding(raw) {
  if (!isPlainObject(raw)) {
    fail(ERROR.INVALID_BACKUP_BINDING, 'plan backup must be an object with id and archiveSha256');
  }
  const id = requirePlanString(raw.id, 'backup.id');
  if (typeof raw.archiveSha256 !== 'string' || !SHA256_RE.test(raw.archiveSha256)) {
    fail(ERROR.INVALID_BACKUP_BINDING, 'plan backup.archiveSha256 must be a 64-hex SHA-256');
  }
  return { id, archiveSha256: raw.archiveSha256.toLowerCase() };
}

function normalizeLimit(raw, label, { positive = false } = {}) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < (positive ? 1 : 0)) {
    fail(ERROR.INVALID_LIMIT, `plan ${label} must be a ${positive ? 'positive' : 'non-negative'} safe integer or null`);
  }
  return raw;
}

function normalizeRequiredExclusionCategories(raw) {
  if (raw === undefined) return [...ALL_EXCLUSION_CATEGORIES];
  if (!Array.isArray(raw)) {
    fail(ERROR.INVALID_PLAN, 'plan requiredExclusionCategories must be an array');
  }
  const seen = new Set();
  for (const category of raw) {
    if (typeof category !== 'string' || !ALL_EXCLUSION_CATEGORIES.includes(category)) {
      fail(ERROR.INVALID_PLAN, `plan requiredExclusionCategories contains unknown category: ${String(category)}`);
    }
    if (seen.has(category)) fail(ERROR.INVALID_PLAN, `plan requiredExclusionCategories duplicates ${category}`);
    seen.add(category);
  }
  return [...raw];
}

function normalizeRequiredRowExclusionCategories(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    fail(ERROR.INVALID_PLAN, 'plan requiredRowExclusionCategories must be an array');
  }
  const seen = new Set();
  for (const category of raw) {
    if (typeof category !== 'string' || !ALL_ROW_EXCLUSION_CATEGORIES.includes(category)) {
      fail(ERROR.INVALID_PLAN, `plan requiredRowExclusionCategories contains unknown category: ${String(category)}`);
    }
    if (seen.has(category)) fail(ERROR.INVALID_PLAN, `plan requiredRowExclusionCategories duplicates ${category}`);
    seen.add(category);
  }
  return [...raw];
}

// ---------------------------------------------------------------------------
// Plan — sealed, immutable intent
// ---------------------------------------------------------------------------

/**
 * Create the sealed rehearsal plan. Throws when the target is not explicitly
 * an empty isolated profile distinct from the source.
 *
 * @param {object} input
 * @param {{ planId: string, source: { profileId: string, path: string },
 *           target: { profileId: string, path: string, isolated: true },
 *           backup: { id: string, archiveSha256: string },
 *           expectedSchema: { version: number, supportedBackupVersions?: number[], migrations: Array<string|{id:string}> },
 *           requireMeasuredRecovery?: boolean, requireMeasuredDataLoss?: boolean,
 *           maxRecoveryMs?: number|null, maxDataLossRows?: number|null, maxDataLossBytes?: number|null,
 *           requiredExclusionCategories?: string[] }} input
 * @param {{ now?: number|string|Date, clock?: () => number|string|Date }} options
 */
export function createRestoreDrillPlan(input, options) {
  const createdAt = resolveNow(options);
  if (!isPlainObject(input)) fail(ERROR.INVALID_INPUT, 'plan input must be an object');

  const planId = requirePlanString(input.planId, 'planId');
  const source = normalizeProfileRef(input.source, 'source');

  if (!isPlainObject(input.target)) fail(ERROR.INVALID_PLAN, 'plan target must be an object');
  const target = normalizeProfileRef(input.target, 'target');
  if (input.target.isolated !== true) {
    fail(ERROR.TARGET_NOT_ISOLATED, 'plan target.isolated must be true: a rehearsal only restores into an isolated profile');
  }
  if (target.profileId === source.profileId || target.path === source.path) {
    fail(ERROR.TARGET_MATCHES_SOURCE, 'a rehearsal target must not be the source profile');
  }
  if (pathEqualsOrInside(target.path, source.path) || pathEqualsOrInside(source.path, target.path)) {
    fail(ERROR.TARGET_NOT_ISOLATED, 'the target profile path must not be inside, or contain, the source profile path');
  }

  const backup = normalizeBackupBinding(input.backup);
  const expectedSchema = normalizeExpectedSchema(input.expectedSchema);

  if (input.requireMeasuredRecovery !== undefined && typeof input.requireMeasuredRecovery !== 'boolean') {
    fail(ERROR.INVALID_PLAN, 'plan requireMeasuredRecovery must be a boolean');
  }
  if (input.requireMeasuredDataLoss !== undefined && typeof input.requireMeasuredDataLoss !== 'boolean') {
    fail(ERROR.INVALID_PLAN, 'plan requireMeasuredDataLoss must be a boolean');
  }

  const body = {
    schema: RESTORE_DRILL_PLAN_SCHEMA,
    version: RESTORE_DRILL_VERSION,
    planId,
    createdAt,
    source,
    target: { profileId: target.profileId, path: target.path, isolated: true },
    backup,
    expectedSchema,
    requireMeasuredRecovery: input.requireMeasuredRecovery === undefined ? true : input.requireMeasuredRecovery,
    requireMeasuredDataLoss: input.requireMeasuredDataLoss === undefined ? true : input.requireMeasuredDataLoss,
    maxRecoveryMs: normalizeLimit(input.maxRecoveryMs, 'maxRecoveryMs', { positive: true }),
    maxDataLossRows: normalizeLimit(input.maxDataLossRows, 'maxDataLossRows'),
    maxDataLossBytes: normalizeLimit(input.maxDataLossBytes, 'maxDataLossBytes'),
    requiredExclusionCategories: normalizeRequiredExclusionCategories(input.requiredExclusionCategories),
    requiredRowExclusionCategories: normalizeRequiredRowExclusionCategories(input.requiredRowExclusionCategories),
  };

  const planDigest = sha256Hex(canonicalJson(body));
  return deepFreeze({ ...body, planDigest });
}

function assertSealedPlan(plan) {
  if (!isPlainObject(plan) || plan.schema !== RESTORE_DRILL_PLAN_SCHEMA || plan.version !== RESTORE_DRILL_VERSION) {
    fail(ERROR.INVALID_PLAN, 'plan is missing the restoreDrill plan schema/version');
  }
  if (typeof plan.planDigest !== 'string' || !SHA256_RE.test(plan.planDigest)) {
    fail(ERROR.INVALID_PLAN, 'plan.planDigest must be a SHA-256 hex digest');
  }
  const { planDigest, ...body } = plan;
  if (sha256Hex(canonicalJson(body)) !== planDigest) {
    fail(ERROR.PLAN_DIGEST_MISMATCH, 'plan digest does not match its sealed contents');
  }
  if (!isNonEmptyString(plan.planId)
    || !isPlainObject(plan.source) || !isNonEmptyString(plan.source.profileId) || !isNonEmptyString(plan.source.path)
    || !isPlainObject(plan.target) || !isNonEmptyString(plan.target.profileId) || !isNonEmptyString(plan.target.path)
    || plan.target.isolated !== true
    || !isPlainObject(plan.backup) || !isNonEmptyString(plan.backup.id) || !isNonEmptyString(plan.backup.archiveSha256)
    || !isPlainObject(plan.expectedSchema) || !isSafeNonNegativeInteger(plan.expectedSchema.version)
    || !Array.isArray(plan.expectedSchema.supportedBackupVersions)
    || !Array.isArray(plan.expectedSchema.migrations)
    || !Array.isArray(plan.requiredExclusionCategories)
    || !Array.isArray(plan.requiredRowExclusionCategories)) {
    fail(ERROR.INVALID_PLAN, 'plan is missing required fields');
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Section checks. Each returns report fields; blockers are added via `add`.
// ---------------------------------------------------------------------------

function checkIsolation(input, plan, add) {
  const sourceBefore = isPlainObject(input.sourceBefore) ? input.sourceBefore : null;
  const sourceAfter = isPlainObject(input.sourceAfter) ? input.sourceAfter : null;
  const targetBefore = isPlainObject(input.targetBefore) ? input.targetBefore : null;
  const targetAfter = isPlainObject(input.targetAfter) ? input.targetAfter : null;
  const restore = isPlainObject(input.restore) ? input.restore : null;

  const sourceBeforeDigest = digestManifest(sourceBefore);
  const sourceAfterDigest = digestManifest(sourceAfter);
  const targetAfterDigest = digestManifest(targetAfter);

  const sourceProfile = isPlainObject(sourceBefore?.profile) ? sourceBefore.profile : null;
  const sourceProfileId = typeof sourceProfile?.profileId === 'string' ? sourceProfile.profileId : null;
  const sourcePath = tryNormalizeProfilePath(sourceProfile?.path);

  if (!sourceProfile || sourceProfileId === null || sourcePath === null) {
    add(I.SOURCE_PROFILE_MISMATCH, 'sourceBefore.profile evidence is missing or invalid');
  } else if (sourceProfileId !== plan.source.profileId || sourcePath !== plan.source.path) {
    add(I.SOURCE_PROFILE_MISMATCH, 'sourceBefore.profile does not match the sealed plan source', {
      expected: plan.source,
      actual: { profileId: sourceProfileId, path: sourcePath },
    });
  }

  let targetBeforeProfile = null;
  let targetAfterProfile = null;
  let targetBeforeMatchesPlan = false;
  let targetAfterMatchesPlan = false;
  let targetWasEmpty = null;
  let isolated = null;
  let promoted = restore?.promoted === true || targetAfter?.promotedToOriginal === true;
  let originalUnchanged = null;

  if (!targetBefore || !isPlainObject(targetBefore.profile)) {
    add(I.TARGET_MANIFEST_MISSING, 'targetBefore profile evidence is required', { side: 'targetBefore' });
  } else {
    const p = targetBefore.profile;
    const pid = typeof p.profileId === 'string' ? p.profileId : null;
    const ppath = tryNormalizeProfilePath(p.path);
    targetBeforeProfile = { profileId: pid, path: ppath };
    targetBeforeMatchesPlan = pid === plan.target.profileId && ppath === plan.target.path;
    if (!targetBeforeMatchesPlan) {
      add(I.TARGET_PROFILE_MISMATCH, 'targetBefore.profile does not match the sealed plan target', {
        side: 'targetBefore',
        expected: plan.target,
        actual: targetBeforeProfile,
      });
    }
    if (pid === plan.source.profileId || ppath === plan.source.path) {
      add(I.TARGET_MATCHES_SOURCE, 'targetBefore is the source profile; a rehearsal must never restore into the original', {
        side: 'targetBefore', profile: targetBeforeProfile,
      });
    }
    if (targetBefore.isolated !== true) {
      add(I.TARGET_NOT_ISOLATED, 'targetBefore.isolated evidence must be true', { side: 'targetBefore' });
    }

    targetWasEmpty = true;
    if (!Array.isArray(targetBefore.files)) {
      add(I.TARGET_MANIFEST_MISSING, 'targetBefore.files must be an array (empty for an empty profile)', {
        side: 'targetBefore', field: 'files',
      });
      targetWasEmpty = false;
    } else if (targetBefore.files.length > 0) {
      add(I.TARGET_NOT_EMPTY, 'target profile was not empty before restore: files are present', {
        side: 'targetBefore', fileCount: targetBefore.files.length,
      });
      targetWasEmpty = false;
    }
    const beforeTables = targetBefore.data?.tables;
    if (Array.isArray(beforeTables)) {
      let beforeRows = 0;
      for (const table of beforeTables) {
        if (isPlainObject(table) && Array.isArray(table.rows)) beforeRows += table.rows.length;
      }
      if (beforeRows > 0) {
        add(I.TARGET_NOT_EMPTY, 'target profile was not empty before restore: data rows are present', {
          side: 'targetBefore', rowCount: beforeRows,
        });
        targetWasEmpty = false;
      }
    }
  }

  if (!targetAfter || !isPlainObject(targetAfter.profile)) {
    add(I.TARGET_MANIFEST_MISSING, 'targetAfter profile evidence is required', { side: 'targetAfter' });
  } else {
    const p = targetAfter.profile;
    const pid = typeof p.profileId === 'string' ? p.profileId : null;
    const ppath = tryNormalizeProfilePath(p.path);
    targetAfterProfile = { profileId: pid, path: ppath };
    targetAfterMatchesPlan = pid === plan.target.profileId && ppath === plan.target.path;
    if (!targetAfterMatchesPlan) {
      add(I.TARGET_PROFILE_MISMATCH, 'targetAfter.profile does not match the sealed plan target', {
        side: 'targetAfter',
        expected: plan.target,
        actual: targetAfterProfile,
      });
    }
    const sourceIds = new Set([plan.source.profileId, sourceProfileId].filter((v) => v !== null));
    const sourcePaths = new Set([plan.source.path, sourcePath].filter((v) => v !== null));
    if (sourceIds.has(pid) || sourcePaths.has(ppath)) {
      add(I.TARGET_MATCHES_SOURCE, 'targetAfter is the source profile; a rehearsal must never write to the original', {
        side: 'targetAfter', profile: targetAfterProfile,
      });
    }
    if (targetAfter.isolated === false) {
      add(I.TARGET_NOT_ISOLATED, 'targetAfter.isolated evidence reports false', { side: 'targetAfter' });
    }
  }

  if (targetAfter?.promotedToOriginal === true) {
    add(I.TARGET_PROMOTED, 'the rehearsal target was promoted to the original profile; a drill must stay isolated');
  }
  if (restore?.promoted === true) {
    add(I.TARGET_PROMOTED, 'the restore receipt reports promotion of the target; a drill must stay isolated');
  }
  if (restore?.overwroteExisting === true) {
    add(I.SILENT_OVERWRITE, 'the restore receipt reports overwriting existing data; rehearsals must not silently overwrite');
  }

  isolated = targetBefore?.isolated === true && targetBeforeMatchesPlan && targetAfterMatchesPlan
    && targetAfter?.isolated !== false;

  if (!sourceAfter) {
    add(I.ORIGINAL_UNCHANGED_UNKNOWN, 'sourceAfter evidence is required to prove the original profile stayed unchanged');
  } else if (sourceBeforeDigest === null || sourceAfterDigest === null) {
    add(I.ORIGINAL_UNCHANGED_UNKNOWN, 'source manifests could not be digested to compare before and after');
  } else if (sourceBeforeDigest !== sourceAfterDigest) {
    add(I.ORIGINAL_CHANGED, 'the original profile changed during the rehearsal (sourceBefore digest differs from sourceAfter)', {
      sourceBeforeDigest, sourceAfterDigest,
    });
    originalUnchanged = false;
  } else {
    originalUnchanged = true;
  }

  return {
    isolated,
    targetWasEmpty,
    originalUnchanged,
    promoted,
    sourceBeforeDigest,
    sourceAfterDigest,
    targetAfterDigest,
    targetBeforeProfile,
    targetAfterProfile,
  };
}

function checkBackup(input, plan, add) {
  const backup = isPlainObject(input.backup) ? input.backup : null;
  if (!backup) {
    add(I.BACKUP_UNVERIFIED, 'backup verification receipt is required');
    return { verified: false, outcome: null, id: null, archiveSha256: null, idMatches: false, archiveMatches: false };
  }
  const outcome = isNonEmptyString(backup.outcome) ? backup.outcome : null;

  if (outcome === 'ok') {
    // verified below, after the binding comparison
  } else if (outcome === 'wrong_key' || outcome === 'auth_failed') {
    add(I.BACKUP_WRONG_KEY, 'backup verification failed: wrong recovery key / authentication failure', { outcome });
  } else if (outcome === 'corrupt' || outcome === 'integrity_failed' || outcome === 'tampered') {
    add(I.BACKUP_CORRUPT, 'backup verification failed: corrupt or tampered archive', { outcome });
  } else {
    add(I.BACKUP_UNVERIFIED, 'backup verification receipt must report outcome ok', { outcome });
  }

  const idMatches = backup.id === plan.backup.id;
  const archiveMatches = typeof backup.archiveSha256 === 'string'
    && backup.archiveSha256.toLowerCase() === plan.backup.archiveSha256;
  if (!idMatches || !archiveMatches) {
    add(I.BACKUP_MISMATCH, 'the verified backup does not match the backup bound in the sealed plan', {
      idMatches, archiveMatches, expectedId: plan.backup.id, expectedArchiveSha256: plan.backup.archiveSha256,
    });
  }

  return {
    verified: outcome === 'ok' && idMatches && archiveMatches,
    outcome,
    id: typeof backup.id === 'string' ? backup.id : null,
    archiveSha256: typeof backup.archiveSha256 === 'string' ? backup.archiveSha256.toLowerCase() : null,
    idMatches,
    archiveMatches,
  };
}

function checkRestoreReceipt(input, plan, add) {
  const restore = isPlainObject(input.restore) ? input.restore : null;
  if (!restore) {
    add(I.RESTORE_RECEIPT_MISSING, 'restore execution receipt is required');
    return {
      outcome: null,
      attemptId: null,
      steps: [],
      missingSteps: [...RESTORE_DRILL_REQUIRED_STEPS],
      allRequiredStepsOk: false,
    };
  }

  const attemptId = isNonEmptyString(restore.attemptId) ? restore.attemptId : null;
  const outcome = isNonEmptyString(restore.outcome) ? restore.outcome : null;
  if (outcome !== 'completed') {
    add(I.RESTORE_INCOMPLETE, 'the restore did not complete; a partial restore must never be accepted', { outcome });
  }
  if (outcome !== 'completed' && (restore.reportedComplete === true || input.targetAfter?.reportedComplete === true)) {
    add(I.PARTIAL_REPORTED_COMPLETE, 'a partial/aborted restore is reported as complete', { outcome });
  }

  if (restore.target !== undefined) {
    const t = restore.target;
    const pid = isPlainObject(t) && typeof t.profileId === 'string' ? t.profileId : null;
    const ppath = isPlainObject(t) && typeof t.path === 'string' ? tryNormalizeProfilePath(t.path) : null;
    if (pid !== plan.target.profileId || ppath !== plan.target.path) {
      add(I.TARGET_PROFILE_MISMATCH, 'restore receipt target does not match the sealed plan target', {
        side: 'restore', expected: plan.target, actual: { profileId: pid, path: ppath },
      });
    }
  }

  const stepMap = new Map();
  const normalizedSteps = [];
  const missingSteps = [];
  const stepsRaw = restore.steps;
  if (!Array.isArray(stepsRaw)) {
    add(I.RESTORE_STEPS_MISSING, 'restore receipt must include its ordered execution steps');
  } else {
    for (let i = 0; i < stepsRaw.length; i += 1) {
      const step = stepsRaw[i];
      if (!isPlainObject(step) || !isNonEmptyString(step.name)) {
        add(I.RESTORE_STEP_INVALID, 'restore step record is missing a name', { index: i });
        continue;
      }
      const stepOutcome = isNonEmptyString(step.outcome) ? step.outcome : null;
      normalizedSteps.push({ name: step.name, outcome: stepOutcome });
      if (stepMap.has(step.name)) {
        add(I.RESTORE_STEP_DUPLICATE, 'restore receipt repeats an execution step', { step: step.name });
        continue;
      }
      stepMap.set(step.name, stepOutcome);
    }
  }

  function recordStepFailure(name, stepOutcome) {
    if (stepOutcome === null) {
      add(I.RESTORE_STEP_FAILED, `restore step ${name} has no outcome`, { step: name, outcome: null });
      return;
    }
    if (RESTORE_DRILL_STEP_SUCCESS_OUTCOMES.includes(stepOutcome)) return;
    if (stepOutcome === 'wrong_key' || stepOutcome === 'auth_failed') {
      add(I.BACKUP_WRONG_KEY, `restore step ${name} failed: wrong recovery key / authentication failure`, { step: name, outcome: stepOutcome });
    } else if (stepOutcome === 'corrupt' || stepOutcome === 'integrity_failed' || stepOutcome === 'checksum_failed') {
      add(I.BACKUP_CORRUPT, `restore step ${name} failed: corrupt archive or checksum mismatch`, { step: name, outcome: stepOutcome });
    } else if (stepOutcome === 'interrupted') {
      if (name === 'migrate' || name === 'migration') {
        add(I.MIGRATION_INTERRUPTED, 'schema migration was interrupted; the restore is partial', { step: name });
      } else {
        add(I.RESTORE_STEP_INTERRUPTED, `restore step ${name} was interrupted`, { step: name });
      }
    } else if (stepOutcome === 'blocked') {
      if (name === 'check_schema') add(I.SCHEMA_INCOMPATIBLE, 'restore was blocked by schema compatibility', { step: name });
      else if (name === 'check_space') add(I.INSUFFICIENT_SPACE, 'restore was blocked by insufficient available space', { step: name });
      else add(I.RESTORE_STEP_BLOCKED, `restore step ${name} was blocked`, { step: name });
    } else if (stepOutcome === 'skipped') {
      add(I.RESTORE_STEP_SKIPPED, `required restore step ${name} was skipped`, { step: name });
    } else {
      add(I.RESTORE_STEP_FAILED, `restore step ${name} failed`, { step: name, outcome: stepOutcome });
    }
  }

  for (const required of RESTORE_DRILL_REQUIRED_STEPS) {
    if (!stepMap.has(required)) {
      missingSteps.push(required);
      add(I.RESTORE_STEP_MISSING, `restore receipt is missing required step ${required}`, { step: required });
    }
  }
  for (const [name, stepOutcome] of stepMap.entries()) {
    recordStepFailure(name, stepOutcome);
  }

  let allRequiredStepsOk = outcome === 'completed' && missingSteps.length === 0;
  for (const required of RESTORE_DRILL_REQUIRED_STEPS) {
    if (!stepMap.has(required)) {
      allRequiredStepsOk = false;
      continue;
    }
    if (!RESTORE_DRILL_STEP_SUCCESS_OUTCOMES.includes(stepMap.get(required))) allRequiredStepsOk = false;
  }

  return {
    attemptId,
    outcome,
    steps: normalizedSteps,
    missingSteps,
    allRequiredStepsOk,
  };
}

function computeSourceTotalBytes(sourceBefore) {
  if (!isPlainObject(sourceBefore)) return null;
  let total = 0;
  let sawAny = false;
  const tables = sourceBefore.data?.tables;
  if (Array.isArray(tables)) {
    for (const table of tables) {
      if (!isPlainObject(table) || !Array.isArray(table.rows)) continue;
      for (const row of table.rows) {
        if (isPlainObject(row) && isSafeNonNegativeInteger(row.bytes)) total += row.bytes;
        else return null;
        sawAny = true;
      }
    }
  } else if (sourceBefore.data !== undefined) {
    return null;
  }
  const files = sourceBefore.files;
  if (Array.isArray(files)) {
    for (const file of files) {
      if (isPlainObject(file) && isSafeNonNegativeInteger(file.bytes)) total += file.bytes;
      else return null;
      sawAny = true;
    }
  } else if (files !== undefined) {
    return null;
  }
  if (!sawAny && tables === undefined && files === undefined) return null;
  return total;
}

function checkSpace(input, plan, add) {
  const restore = isPlainObject(input.restore) ? input.restore : null;
  const space = restore && isPlainObject(restore.space) ? restore.space : null;
  const sourceTotalBytes = computeSourceTotalBytes(input.sourceBefore);
  let available = null;
  let required = null;

  if (!space) {
    add(I.SPACE_UNKNOWN, 'restore receipt must include the space observation { availableBytes, requiredBytes }');
  } else {
    if (space.availableBytes !== undefined) {
      if (isSafeNonNegativeInteger(space.availableBytes)) available = space.availableBytes;
      else add(I.SPACE_INVALID, 'restore.space.availableBytes must be a non-negative safe integer');
    }
    if (space.requiredBytes !== undefined) {
      if (isSafeNonNegativeInteger(space.requiredBytes)) required = space.requiredBytes;
      else add(I.SPACE_INVALID, 'restore.space.requiredBytes must be a non-negative safe integer');
    } else if (sourceTotalBytes !== null) {
      required = sourceTotalBytes;
    }
    if (available === null || required === null) {
      add(I.SPACE_UNKNOWN, 'available/required space evidence is incomplete');
    } else if (available < required) {
      add(I.INSUFFICIENT_SPACE, 'available space is smaller than the space required by the restore', {
        availableBytes: available, requiredBytes: required,
      });
    }
  }

  const status = available === null || required === null
    ? 'unknown'
    : available < required ? 'insufficient' : 'sufficient';
  return {
    status,
    availableBytes: available,
    requiredBytes: required,
    headroomBytes: available !== null && required !== null ? available - required : null,
    sourceTotalBytes,
  };
}

function checkSchema(input, plan, add) {
  const expected = plan.expectedSchema;
  const expectedVersion = expected.version;
  const expectedMigrations = expected.migrations;
  const sourceSchema = isPlainObject(input.sourceBefore?.schema) ? input.sourceBefore.schema : null;
  const restoredSchema = isPlainObject(input.targetAfter?.schema) ? input.targetAfter.schema : null;

  let sourceVersion = null;
  let restoredVersion = null;

  if (!sourceSchema) {
    add(I.SCHEMA_MANIFEST_MISSING, 'sourceBefore.schema evidence is required', { side: 'sourceBefore' });
  } else if (!isSafeNonNegativeInteger(sourceSchema.version)) {
    add(I.SCHEMA_MANIFEST_INVALID, 'sourceBefore.schema.version is invalid', { side: 'sourceBefore' });
  } else {
    sourceVersion = sourceSchema.version;
  }
  if (!restoredSchema) {
    add(I.SCHEMA_MANIFEST_MISSING, 'targetAfter.schema evidence is required', { side: 'targetAfter' });
  } else if (!isSafeNonNegativeInteger(restoredSchema.version)) {
    add(I.SCHEMA_MANIFEST_INVALID, 'targetAfter.schema.version is invalid', { side: 'targetAfter' });
  } else {
    restoredVersion = restoredSchema.version;
  }

  let downgrade = false;
  if (sourceVersion !== null) {
    if (sourceVersion > expectedVersion) {
      downgrade = true;
      add(I.SCHEMA_DOWNGRADE, 'the source schema is newer than the expected target schema; downgrade is blocked', {
        side: 'sourceBefore', sourceVersion, expectedVersion,
      });
    }
    if (!expected.supportedBackupVersions.includes(sourceVersion)) {
      add(I.SCHEMA_INCOMPATIBLE, 'source schema version is not supported by the sealed plan', {
        side: 'sourceBefore', sourceVersion, supportedBackupVersions: expected.supportedBackupVersions,
      });
    }
  }
  if (restoredVersion !== null) {
    if (restoredVersion < expectedVersion) {
      downgrade = true;
      add(I.SCHEMA_DOWNGRADE, 'restored schema version is lower than expected; downgrade/incomplete migration is blocked', {
        side: 'targetAfter', restoredVersion, expectedVersion,
      });
    } else if (restoredVersion > expectedVersion) {
      add(I.SCHEMA_INCOMPATIBLE, 'restored schema version is higher than expected', {
        side: 'targetAfter', restoredVersion, expectedVersion,
      });
    }
  }

  const sourceMigrations = sourceSchema ? coerceMigrationIds(sourceSchema.migrations) : null;
  const restoredMigrations = restoredSchema ? coerceMigrationIds(restoredSchema.migrations) : null;
  if (sourceSchema && sourceMigrations === null) {
    add(I.SCHEMA_MANIFEST_INVALID, 'sourceBefore.schema.migrations is invalid', { side: 'sourceBefore' });
  }
  if (restoredSchema && restoredMigrations === null) {
    add(I.SCHEMA_MANIFEST_INVALID, 'targetAfter.schema.migrations is invalid', { side: 'targetAfter' });
  }

  if (sourceMigrations !== null) {
    let compatiblePrefix = sourceMigrations.length <= expectedMigrations.length;
    for (let i = 0; compatiblePrefix && i < sourceMigrations.length; i += 1) {
      if (sourceMigrations[i] !== expectedMigrations[i]) compatiblePrefix = false;
    }
    if (!compatiblePrefix) {
      add(I.MIGRATION_PATH_INCOMPATIBLE, 'source migrations are not a prefix of the expected target migration chain', {
        sourceMigrations, expectedMigrations,
      });
    }
  }

  const missingMigrations = [];
  const unexpectedMigrations = [];
  let orderMismatch = false;
  if (restoredMigrations !== null) {
    const restoredSet = new Set(restoredMigrations);
    const expectedSet = new Set(expectedMigrations);
    for (const id of expectedMigrations) {
      if (!restoredSet.has(id)) {
        missingMigrations.push(id);
        add(I.MIGRATION_MISSING, `restored schema is missing migration ${id}`, { id });
      }
    }
    for (const id of restoredMigrations) {
      if (!expectedSet.has(id)) {
        unexpectedMigrations.push(id);
        add(I.MIGRATION_UNEXPECTED, `restored schema contains unexpected migration ${id}`, { id });
      }
    }
    if (missingMigrations.length === 0 && unexpectedMigrations.length === 0) {
      orderMismatch = restoredMigrations.some((id, index) => id !== expectedMigrations[index]);
      if (orderMismatch) {
        add(I.MIGRATION_ORDER_MISMATCH, 'restored migrations are not applied in the expected order', {
          restoredMigrations, expectedMigrations,
        });
      }
    }
  }

  return {
    expectedVersion,
    supportedBackupVersions: [...expected.supportedBackupVersions],
    sourceVersion,
    restoredVersion,
    expectedMigrations: [...expectedMigrations],
    sourceMigrations: sourceMigrations === null ? null : [...sourceMigrations],
    restoredMigrations: restoredMigrations === null ? null : [...restoredMigrations],
    downgrade,
    diff: {
      sourceVersion,
      restoredVersion,
      expectedVersion,
      missingMigrations,
      unexpectedMigrations,
      orderMismatch,
    },
  };
}

function normalizeDataManifest(container, side, add) {
  const tables = container && isPlainObject(container.data) ? container.data.tables : undefined;
  if (!Array.isArray(tables)) {
    add(I.DATA_MANIFEST_MISSING, `${side} data.tables manifest is required`, { side });
    return null;
  }
  const map = new Map();
  for (let i = 0; i < tables.length; i += 1) {
    const table = tables[i];
    if (!isPlainObject(table) || !isNonEmptyString(table.name)) {
      add(I.DATA_MANIFEST_INVALID, `${side} data table record is invalid`, { side, index: i });
      continue;
    }
    if (map.has(table.name)) {
      add(I.DATA_TABLE_DUPLICATE, `${side} data manifest repeats table ${table.name}`, { side, table: table.name });
      continue;
    }
    if (!Array.isArray(table.rows)) {
      add(I.DATA_MANIFEST_INVALID, `${side} data table ${table.name} has no rows array`, {
        side, table: table.name, field: 'rows',
      });
      map.set(table.name, new Map());
      continue;
    }
    const rows = new Map();
    for (let j = 0; j < table.rows.length; j += 1) {
      const row = table.rows[j];
      if (!isPlainObject(row) || !isNonEmptyString(row.id)
        || typeof row.sha256 !== 'string' || !SHA256_RE.test(row.sha256)
        || !isSafeNonNegativeInteger(row.bytes)) {
        add(I.DATA_MANIFEST_INVALID, `${side} data row record is invalid`, {
          side, table: table.name, index: j,
        });
        continue;
      }
      if (rows.has(row.id)) {
        add(I.DATA_ROW_DUPLICATE, `${side} data table ${table.name} repeats row ${row.id}`, {
          side, table: table.name, rowId: row.id,
        });
        continue;
      }
      rows.set(row.id, { sha256: row.sha256.toLowerCase(), bytes: row.bytes });
    }
    map.set(table.name, rows);
  }
  return map;
}

function sumRows(rows) {
  let bytes = 0;
  for (const row of rows.values()) bytes += row.bytes;
  return bytes;
}

function tableDigest(rows, tableName) {
  const list = [...rows.entries()]
    .map(([id, row]) => ({ id, sha256: row.sha256, bytes: row.bytes }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sha256Hex(canonicalJson({ table: tableName, rows: list }));
}

function compareSortedStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRowExclusions(container, side, add) {
  const raw = container ? container.excludedData : undefined;
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    add(I.ROW_EXCLUSION_MANIFEST_INVALID, `${side} excludedData must be an object keyed by sanctioned row-exclusion category`, { side });
    return null;
  }
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!ALL_ROW_EXCLUSION_CATEGORIES.includes(key)) {
      add(I.ROW_EXCLUSION_MANIFEST_INVALID, `${side} excludedData contains unknown category ${key}`, { side, category: key });
    }
  }
  for (const category of ALL_ROW_EXCLUSION_CATEGORIES) {
    if (raw[category] === undefined) continue;
    if (!Array.isArray(raw[category])) {
      add(I.ROW_EXCLUSION_MANIFEST_INVALID, `${side} excludedData.${category} must be an array of table names`, { side, category });
      continue;
    }
    const tables = [];
    for (const item of raw[category]) {
      if (!isNonEmptyString(item)) {
        add(I.ROW_EXCLUSION_MANIFEST_INVALID, `${side} excludedData.${category} contains an invalid table name`, { side, category });
        continue;
      }
      if (!tables.includes(item)) tables.push(item);
    }
    out[category] = tables.sort(compareSortedStrings);
  }
  return out;
}

function normalizeHardeningEvidence(input, add) {
  const raw = input ? input.hardening : undefined;
  if (raw === undefined || raw === null) return null;
  const invalid = (message) => add(I.HARDENING_EVIDENCE_INVALID, message, {});
  if (!isPlainObject(raw) || raw.schema !== RESTORE_DRILL_HARDENING_SCHEMA
    || raw.applied !== true || raw.transactional !== true) {
    invalid('input.hardening has an unexpected schema/applied/transactional value');
    return null;
  }
  if (!Array.isArray(raw.transformations)) {
    invalid('input.hardening.transformations must be an array');
    return null;
  }
  const byTable = new Map();
  let declared = 0;
  for (const entry of raw.transformations) {
    if (!isPlainObject(entry) || typeof entry.table !== 'string'
      || !RESTORE_DRILL_HARDENING_TABLES.includes(entry.table) || !Array.isArray(entry.changedRows)) {
      invalid('input.hardening contains an invalid transformation entry');
      continue;
    }
    if (byTable.has(entry.table)) {
      invalid(`input.hardening repeats table ${entry.table}`);
      continue;
    }
    const claims = new Map();
    for (const claim of entry.changedRows) {
      if (!isPlainObject(claim) || typeof claim.id !== 'string' || claim.id.length === 0
        || claims.has(claim.id)
        || typeof claim.beforeSha256 !== 'string' || typeof claim.afterSha256 !== 'string'
        || !Number.isSafeInteger(claim.beforeBytes) || !Number.isSafeInteger(claim.afterBytes)) {
        invalid(`input.hardening has an invalid/duplicate row claim in ${entry.table}`);
        continue;
      }
      claims.set(claim.id, {
        beforeSha256: claim.beforeSha256,
        afterSha256: claim.afterSha256,
        beforeBytes: claim.beforeBytes,
        afterBytes: claim.afterBytes,
      });
    }
    byTable.set(entry.table, claims);
    declared += claims.size;
  }
  if (raw.rowsChanged !== undefined && raw.rowsChanged !== declared) {
    invalid('input.hardening.rowsChanged does not match the listed changed rows');
  }
  return byTable;
}

function checkData(input, plan, add) {
  const source = normalizeDataManifest(input.sourceBefore, 'sourceBefore', add);
  const restored = normalizeDataManifest(input.targetAfter, 'targetAfter', add);
  const hardening = normalizeHardeningEvidence(input, add);
  const usedHardening = new Set();
  let hardenedRows = 0;
  const diff = {
    missingTables: [],
    unexpectedTables: [],
    missingRows: [],
    unexpectedRows: [],
    changedRows: [],
    hardenedRows: [],
    excludedRowsRestored: [],
  };
  const tables = [];
  const summary = {
    tables: { source: null, restored: null },
    rows: { source: null, restored: null, missing: null, unexpected: null, changed: null, intentional: null, hardened: null },
    bytes: { source: null, restored: null, missing: null, unexpected: null, intentional: null },
  };
  const digests = { source: null, restored: null };
  let missingBytes = 0;
  let unexpectedBytes = 0;
  let intentionalRows = 0;
  let intentionalBytes = 0;
  const intentionalTables = [];
  const requiredRowCategories = plan.requiredRowExclusionCategories || [];
  const sanctionedByTable = new Map();
  if (requiredRowCategories.length > 0) {
    const sourceExclusions = normalizeRowExclusions(input.sourceBefore, 'sourceBefore', add);
    const backupExclusions = normalizeRowExclusions(input.backup, 'backup', add);
    for (const category of requiredRowCategories) {
      const sourceList = sourceExclusions && Array.isArray(sourceExclusions[category]) ? sourceExclusions[category] : null;
      if (sourceList === null) {
        add(I.ROW_EXCLUSION_MANIFEST_MISSING, `sourceBefore.excludedData.${category} must be an array for a sanctioned row-exclusion category`, { side: 'sourceBefore', category });
      }
      const backupList = backupExclusions && Array.isArray(backupExclusions[category]) ? backupExclusions[category] : null;
      if (backupList === null) {
        add(I.ROW_EXCLUSION_MANIFEST_MISSING, `backup.excludedData.${category} must be an array to prove the sanctioned row exclusion was applied`, { side: 'backup', category });
      }
      if (sourceList !== null) {
        for (const table of sourceList) {
          if (backupList !== null && !backupList.includes(table)) {
            add(I.ROW_EXCLUSION_NOT_COVERED, `backup excludedData.${category} does not cover table ${table}`, { category, table });
          }
          if (!sanctionedByTable.has(table)) sanctionedByTable.set(table, category);
        }
      }
    }
  }

  if (source && restored) {
    const names = [...new Set([...source.keys(), ...restored.keys()])].sort(compareSortedStrings);
    let sourceRows = 0;
    let sourceBytes = 0;
    let restoredRows = 0;
    let restoredBytes = 0;
    let missingRows = 0;
    let unexpectedRows = 0;
    let changedRows = 0;
    const sourceDigestList = [];
    const restoredDigestList = [];

    for (const name of names) {
      const s = source.get(name);
      const r = restored.get(name);
      const sCount = s ? s.size : 0;
      const rCount = r ? r.size : 0;
      const sBytes = s ? sumRows(s) : 0;
      const rBytes = r ? sumRows(r) : 0;
      const sDigest = s ? tableDigest(s, name) : null;
      const rDigest = r ? tableDigest(r, name) : null;
      sourceRows += sCount;
      sourceBytes += sBytes;
      restoredRows += rCount;
      restoredBytes += rBytes;
      sourceDigestList.push({ table: name, digest: sDigest });
      restoredDigestList.push({ table: name, digest: rDigest });
      const sanctionedCategory = sanctionedByTable.get(name) ?? null;
      if (sanctionedCategory !== null) {
        intentionalRows += sCount;
        intentionalBytes += sBytes;
        intentionalTables.push({ name, category: sanctionedCategory, rows: sCount, bytes: sBytes });
      }

      if (s && !r) {
        diff.missingTables.push(name);
        add(I.DATA_TABLE_MISSING, `restored data is missing table ${name}`, { table: name, rows: sCount });
        if (sanctionedCategory === null) {
          for (const [id, row] of s.entries()) {
            diff.missingRows.push({ table: name, id, bytes: row.bytes });
            missingRows += 1;
            missingBytes += row.bytes;
          }
        }
      } else if (!s && r) {
        diff.unexpectedTables.push(name);
        add(I.DATA_TABLE_UNEXPECTED, `restored data contains unexpected table ${name}`, { table: name, rows: rCount });
        for (const [id, row] of r.entries()) {
          diff.unexpectedRows.push({ table: name, id, bytes: row.bytes });
          unexpectedRows += 1;
          unexpectedBytes += row.bytes;
        }
      } else if (s && r) {
        if (sanctionedCategory !== null) {
          if (rCount > 0) {
            diff.excludedRowsRestored.push({ table: name, category: sanctionedCategory, rows: rCount });
            add(I.ROW_EXCLUSION_CONTENT_RESTORED, `sanctioned row-excluded table ${name} contains ${rCount} restored row(s)`, {
              table: name, category: sanctionedCategory, restoredRows: rCount,
            });
          }
          tables.push({
            name,
            rows: { source: sCount, restored: rCount },
            bytes: { source: sBytes, restored: rBytes },
            digest: { source: sDigest, restored: rDigest },
            identical: sCount === rCount && sBytes === rBytes && sDigest === rDigest,
            sanctionedExclusionCategory: sanctionedCategory,
          });
          continue;
        }
        const ids = [...new Set([...s.keys(), ...r.keys()])].sort(compareSortedStrings);
        for (const id of ids) {
          const a = s.get(id);
          const b = r.get(id);
          if (a && !b) {
            missingRows += 1;
            missingBytes += a.bytes;
            diff.missingRows.push({ table: name, id, bytes: a.bytes });
            add(I.DATA_ROW_MISSING, `restored data is missing row ${name}/${id}`, { table: name, rowId: id });
            continue;
          }
          if (!a && b) {
            unexpectedRows += 1;
            unexpectedBytes += b.bytes;
            diff.unexpectedRows.push({ table: name, id, bytes: b.bytes });
            add(I.DATA_ROW_UNEXPECTED, `restored data contains unexpected row ${name}/${id}`, {
              table: name, rowId: id,
            });
            continue;
          }
          const fields = [];
          const hardeningClaim = hardening?.get(name)?.get(id);
          if (hardeningClaim && (a.sha256 !== b.sha256 || a.bytes !== b.bytes)
            && a.sha256 === hardeningClaim.beforeSha256 && a.bytes === hardeningClaim.beforeBytes
            && b.sha256 === hardeningClaim.afterSha256 && b.bytes === hardeningClaim.afterBytes) {
            usedHardening.add(`${name}\u0000${id}`);
            hardenedRows += 1;
            diff.hardenedRows.push({ table: name, id });
            continue;
          }
          if (a.sha256 !== b.sha256) {
            fields.push('sha256');
            add(I.DATA_ROW_HASH_MISMATCH, `restored row ${name}/${id} has a different SHA-256`, {
              table: name, rowId: id, expected: a.sha256, actual: b.sha256,
            });
          }
          if (a.bytes !== b.bytes) {
            fields.push('bytes');
            add(I.DATA_ROW_SIZE_MISMATCH, `restored row ${name}/${id} has a different byte length`, {
              table: name, rowId: id, expected: a.bytes, actual: b.bytes,
            });
          }
          if (fields.length > 0) {
            changedRows += 1;
            diff.changedRows.push({ table: name, id, fields });
          }
        }
      }

      tables.push({
        name,
        rows: { source: sCount, restored: rCount },
        bytes: { source: sBytes, restored: rBytes },
        digest: { source: sDigest, restored: rDigest },
        identical: sCount === rCount && sBytes === rBytes && sDigest === rDigest,
      });
    }

    summary.tables = { source: source.size, restored: restored.size };
    summary.rows = {
      source: sourceRows, restored: restoredRows, missing: missingRows,
      unexpected: unexpectedRows, changed: changedRows, intentional: intentionalRows, hardened: hardenedRows,
    };
    summary.bytes = {
      source: sourceBytes, restored: restoredBytes, missing: missingBytes,
      unexpected: unexpectedBytes, intentional: intentionalBytes,
    };
    digests.source = sha256Hex(canonicalJson(sourceDigestList));
    digests.restored = sha256Hex(canonicalJson(restoredDigestList));
  }

  if (hardening) {
    for (const [table, ids] of hardening) {
      for (const id of ids.keys()) {
        if (!usedHardening.has(`${table}\u0000${id}`)) {
          add(I.HARDENING_EVIDENCE_INVALID, `input.hardening claims a row change that is not exactly present: ${table}/${id}`, {
            table, rowId: id,
          });
        }
      }
    }
  }

  return {
    summary,
    tables,
    digests,
    diff,
    hardening: hardening === null ? null : {
      applied: true,
      tables: [...hardening.keys()].sort(compareSortedStrings),
      rowsChanged: hardenedRows,
      declaredRows: [...hardening.values()].reduce((sum, ids) => sum + ids.size, 0),
    },
    intentionalExclusions: {
      categories: [...requiredRowCategories],
      tables: intentionalTables,
      rows: intentionalRows,
      bytes: intentionalBytes,
    },
  };
}

function normalizeFileManifest(container, side, add) {
  const files = container ? container.files : undefined;
  if (!Array.isArray(files)) {
    add(I.FILE_MANIFEST_MISSING, `${side} files manifest is required`, { side });
    return null;
  }
  const map = new Map();
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    if (!isPlainObject(file)) {
      add(I.FILE_MANIFEST_INVALID, `${side} file record is invalid`, { side, index: i });
      continue;
    }
    const path = tryNormalizeRelativePath(file.path);
    const mode = normalizeMode(file.mode);
    const sha = typeof file.sha256 === 'string' && SHA256_RE.test(file.sha256) ? file.sha256.toLowerCase() : null;
    const bytes = isSafeNonNegativeInteger(file.bytes) ? file.bytes : null;
    const owner = isNonEmptyString(file.owner) ? file.owner : null;
    const groupOk = file.group === undefined || isNonEmptyString(file.group);
    if (path === null || mode === null || sha === null || bytes === null || owner === null || !groupOk) {
      add(I.FILE_MANIFEST_INVALID, `${side} file record is invalid`, { side, index: i, path });
      continue;
    }
    if (map.has(path)) {
      add(I.FILE_DUPLICATE, `${side} files manifest repeats path ${path}`, { side, path });
      continue;
    }
    map.set(path, { path, sha256: sha, bytes, mode, owner, group: file.group ?? null });
  }
  return map;
}

function filesDigest(map) {
  const list = [...map.values()].sort((a, b) => compareSortedStrings(a.path, b.path));
  return sha256Hex(canonicalJson(list));
}

function checkFiles(input, add) {
  const source = normalizeFileManifest(input.sourceBefore, 'sourceBefore', add);
  const restored = normalizeFileManifest(input.targetAfter, 'targetAfter', add);
  const diff = { added: [], removed: [], changed: [] };
  let sourceCount = null;
  let restoredCount = null;
  let sourceBytes = null;
  let restoredBytes = null;
  let sourceDigest = null;
  let restoredDigest = null;

  if (source) {
    sourceCount = source.size;
    sourceBytes = [...source.values()].reduce((sum, file) => sum + file.bytes, 0);
    sourceDigest = filesDigest(source);
  }
  if (restored) {
    restoredCount = restored.size;
    restoredBytes = [...restored.values()].reduce((sum, file) => sum + file.bytes, 0);
    restoredDigest = filesDigest(restored);
  }

  if (source && restored) {
    const paths = [...new Set([...source.keys(), ...restored.keys()])].sort(compareSortedStrings);
    for (const path of paths) {
      const a = source.get(path);
      const b = restored.get(path);
      if (a && !b) {
        diff.removed.push(path);
        add(I.FILE_MISSING, `restored files are missing ${path}`, { path });
        continue;
      }
      if (!a && b) {
        diff.added.push(path);
        add(I.FILE_UNEXPECTED, `restored files contain unexpected file ${path}`, { path });
        continue;
      }
      const fields = [];
      if (a.sha256 !== b.sha256) {
        fields.push('sha256');
        add(I.FILE_HASH_MISMATCH, `restored file ${path} has a different SHA-256`, {
          path, expected: a.sha256, actual: b.sha256,
        });
      }
      if (a.bytes !== b.bytes) {
        fields.push('bytes');
        add(I.FILE_SIZE_MISMATCH, `restored file ${path} has a different byte length`, {
          path, expected: a.bytes, actual: b.bytes,
        });
      }
      if (a.mode !== b.mode) {
        fields.push('mode');
        add(I.FILE_MODE_MISMATCH, `restored file ${path} has a different mode`, {
          path, expected: a.mode, actual: b.mode,
        });
      }
      if (a.owner !== b.owner) {
        fields.push('owner');
        add(I.FILE_OWNER_MISMATCH, `restored file ${path} has a different owner`, {
          path, expected: a.owner, actual: b.owner,
        });
      }
      if (a.group !== null && a.group !== b.group) {
        fields.push('group');
        add(I.FILE_GROUP_MISMATCH, `restored file ${path} has a different group`, {
          path, expected: a.group, actual: b.group,
        });
      }
      if (fields.length > 0) diff.changed.push({ path, fields });
    }
  }

  return {
    counts: { source: sourceCount, restored: restoredCount },
    bytes: { source: sourceBytes, restored: restoredBytes },
    digests: { source: sourceDigest, restored: restoredDigest },
    diff,
  };
}

function normalizeAuditManifest(container, side, add) {
  const audit = container ? container.audit : undefined;
  if (!Array.isArray(audit)) {
    add(I.AUDIT_MANIFEST_MISSING, `${side} audit history manifest is required`, { side });
    return null;
  }
  const entries = [];
  const ids = new Set();
  let structurallyValid = true;
  for (let i = 0; i < audit.length; i += 1) {
    const entry = audit[i];
    if (!isPlainObject(entry) || !isNonEmptyString(entry.id) || !isSafeNonNegativeInteger(entry.sequence)
      || !isNonEmptyString(entry.hash)
      || (entry.prevHash !== undefined && entry.prevHash !== null && !isNonEmptyString(entry.prevHash))) {
      add(I.AUDIT_MANIFEST_INVALID, `${side} audit entry is invalid`, { side, index: i });
      structurallyValid = false;
      continue;
    }
    if (ids.has(entry.id)) {
      add(I.AUDIT_DUPLICATE_ID, `${side} audit history repeats id ${entry.id}`, { side, id: entry.id });
      structurallyValid = false;
      continue;
    }
    ids.add(entry.id);
    entries.push({
      id: entry.id,
      sequence: entry.sequence,
      hash: entry.hash,
      prevHash: entry.prevHash === undefined ? null : entry.prevHash,
    });
  }

  let chainOk = true;
  let previousSequence = null;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (previousSequence !== null && entry.sequence <= previousSequence) {
      chainOk = false;
      add(
        side === 'sourceBefore' ? I.AUDIT_SOURCE_CHAIN_BROKEN : I.AUDIT_CHAIN_BROKEN,
        `${side} audit sequence is not strictly increasing at ${entry.id}`,
        { side, id: entry.id, sequence: entry.sequence, previousSequence },
      );
    }
    if (i > 0 && entry.prevHash !== null && entry.prevHash !== entries[i - 1].hash) {
      chainOk = false;
      add(
        side === 'sourceBefore' ? I.AUDIT_SOURCE_CHAIN_BROKEN : I.AUDIT_CHAIN_BROKEN,
        `${side} audit hash chain is broken at ${entry.id}`,
        { side, id: entry.id },
      );
    }
    previousSequence = entry.sequence;
  }

  return {
    entries,
    structurallyValid,
    chainOk,
    digest: sha256Hex(canonicalJson(entries)),
  };
}

function firstLast(entries) {
  if (!entries || entries.length === 0) return { firstSequence: null, lastSequence: null };
  return { firstSequence: entries[0].sequence, lastSequence: entries[entries.length - 1].sequence };
}

function checkAudit(input, add) {
  const source = normalizeAuditManifest(input.sourceBefore, 'sourceBefore', add);
  const restored = normalizeAuditManifest(input.targetAfter, 'targetAfter', add);
  const diff = {
    missing: [],
    unexpected: [],
    orderMismatch: false,
    sequenceChanges: [],
    hashChanges: [],
  };

  if (source && restored) {
    const sourceMap = new Map(source.entries.map((entry) => [entry.id, entry]));
    const restoredMap = new Map(restored.entries.map((entry) => [entry.id, entry]));

    for (const entry of source.entries) {
      if (!restoredMap.has(entry.id)) {
        diff.missing.push(entry.id);
        add(I.AUDIT_MISSING, `restored audit history is missing entry ${entry.id}`, { id: entry.id });
      }
    }
    for (const entry of restored.entries) {
      if (!sourceMap.has(entry.id)) {
        diff.unexpected.push(entry.id);
        add(I.AUDIT_UNEXPECTED, `restored audit history contains unexpected entry ${entry.id}`, { id: entry.id });
      }
    }
    const sourceCommonIds = source.entries.filter((entry) => restoredMap.has(entry.id)).map((entry) => entry.id);
    const restoredCommonIds = restored.entries.filter((entry) => sourceMap.has(entry.id)).map((entry) => entry.id);
    if (sourceCommonIds.length === restoredCommonIds.length
      && sourceCommonIds.some((id, index) => id !== restoredCommonIds[index])) {
      diff.orderMismatch = true;
      add(I.AUDIT_ORDER_MISMATCH, 'restored audit history entry order differs from the source', {
        sourceCommonIds, restoredCommonIds,
      });
    }
    for (const entry of source.entries) {
      const other = restoredMap.get(entry.id);
      if (!other) continue;
      if (entry.sequence !== other.sequence) {
        diff.sequenceChanges.push({ id: entry.id, expected: entry.sequence, actual: other.sequence });
        add(I.AUDIT_SEQUENCE_MISMATCH, `restored audit entry ${entry.id} has a different sequence`, {
          id: entry.id, expected: entry.sequence, actual: other.sequence,
        });
      }
      if (entry.hash !== other.hash) {
        diff.hashChanges.push({ id: entry.id, expected: entry.hash, actual: other.hash });
        add(I.AUDIT_HASH_MISMATCH, `restored audit entry ${entry.id} has a different hash`, {
          id: entry.id, expected: entry.hash, actual: other.hash,
        });
      }
    }
  }

  const restoredFirstLast = firstLast(restored?.entries);
  return {
    counts: { source: source?.entries.length ?? null, restored: restored?.entries.length ?? null },
    digests: { source: source?.digest ?? null, restored: restored?.digest ?? null },
    firstSequence: restoredFirstLast.firstSequence,
    lastSequence: restoredFirstLast.lastSequence,
    chainVerified: Boolean(source?.chainOk && restored?.chainOk),
    diff,
  };
}

function normalizeAccount(container, side, add) {
  const account = container && isPlainObject(container.account) ? container.account : null;
  if (!account) {
    add(I.ACCOUNT_MANIFEST_MISSING, `${side} account evidence is required`, { side });
    return null;
  }
  let valid = true;
  const accountId = isNonEmptyString(account.accountId) ? account.accountId : null;
  if (accountId === null) {
    add(I.ACCOUNT_MANIFEST_INVALID, `${side} account.accountId is invalid`, { side });
    valid = false;
  }
  let consentEpoch = account.consentEpoch;
  if (!isSafeNonNegativeInteger(consentEpoch)) {
    add(I.CONSENT_EPOCH_UNKNOWN, `${side} account.consentEpoch is missing or invalid`, { side });
    consentEpoch = null;
    valid = false;
  }
  let revocationEpoch = account.revocationEpoch;
  if (!isSafeNonNegativeInteger(revocationEpoch)) {
    add(I.REVOCATION_EPOCH_UNKNOWN, `${side} account.revocationEpoch is missing or invalid`, { side });
    revocationEpoch = null;
    valid = false;
  }
  const revoked = [];
  if (account.revoked !== undefined) {
    if (!Array.isArray(account.revoked)) {
      add(I.ACCOUNT_MANIFEST_INVALID, `${side} account.revoked must be an array`, { side, field: 'revoked' });
      valid = false;
    } else {
      for (const item of account.revoked) {
        let id = null;
        if (typeof item === 'string') id = item;
        else if (isPlainObject(item)) {
          if (typeof item.id === 'string' && item.id.length > 0) id = item.id;
          else if (typeof item.subject === 'string' && item.subject.length > 0) id = item.subject;
        }
        if (id === null) {
          add(I.ACCOUNT_MANIFEST_INVALID, `${side} account.revoked contains an invalid entry`, { side, field: 'revoked' });
          valid = false;
          continue;
        }
        if (!revoked.includes(id)) revoked.push(id);
      }
    }
  }
  if (!valid) return null;
  return { accountId, consentEpoch, revocationEpoch, revoked: revoked.sort(compareSortedStrings) };
}

function checkSecurity(input, add) {
  const source = normalizeAccount(input.sourceBefore, 'sourceBefore', add);
  const restored = normalizeAccount(input.targetAfter, 'targetAfter', add);
  const diff = { accountChanged: null, revokedLost: [] };
  let consentDelta = null;
  let revocationDelta = null;

  if (source && restored) {
    if (source.accountId !== restored.accountId) {
      diff.accountChanged = true;
      add(I.ACCOUNT_MISMATCH, 'restored accountId differs from the source account', {
        expected: source.accountId, actual: restored.accountId,
      });
    } else {
      diff.accountChanged = false;
    }
    consentDelta = restored.consentEpoch - source.consentEpoch;
    if (consentDelta < 0) {
      add(I.CONSENT_EPOCH_REGRESSED, 'restored consent epoch went backwards', {
        expected: source.consentEpoch, actual: restored.consentEpoch,
      });
    }
    revocationDelta = restored.revocationEpoch - source.revocationEpoch;
    if (revocationDelta < 0) {
      add(I.REVOCATION_EPOCH_REGRESSED, 'restored revocation epoch went backwards', {
        expected: source.revocationEpoch, actual: restored.revocationEpoch,
      });
    }
    for (const id of source.revoked) {
      if (!restored.revoked.includes(id)) {
        diff.revokedLost.push(id);
        add(I.REVOCATION_LOST, `restored security state lost revocation ${id}`, { id });
      }
    }
  }

  return {
    accountId: restored?.accountId ?? source?.accountId ?? null,
    source: source === null ? null : {
      accountId: source.accountId,
      consentEpoch: source.consentEpoch,
      revocationEpoch: source.revocationEpoch,
      revokedCount: source.revoked.length,
    },
    restored: restored === null ? null : {
      accountId: restored.accountId,
      consentEpoch: restored.consentEpoch,
      revocationEpoch: restored.revocationEpoch,
      revokedCount: restored.revoked.length,
    },
    consentEpochDelta: consentDelta,
    revocationEpochDelta: revocationDelta,
    diff,
  };
}

function runtimeCounts(runtime) {
  const counts = {};
  for (const collection of RESTORE_DRILL_RUNTIME_COLLECTIONS) {
    counts[collection] = runtime && Array.isArray(runtime[collection]) ? runtime[collection].length : null;
  }
  return counts;
}

function checkRuntime(input, add) {
  const runtime = isPlainObject(input.targetAfter?.runtime) ? input.targetAfter.runtime : null;
  const sourceRuntime = isPlainObject(input.sourceBefore?.runtime) ? input.sourceBefore.runtime : null;
  const counts = { source: runtimeCounts(sourceRuntime), restored: runtimeCounts(runtime) };
  const violations = [];
  let structural = true;

  if (!runtime) {
    add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.runtime manifest is required');
    structural = false;
  }

  for (const collection of RESTORE_DRILL_RUNTIME_COLLECTIONS) {
    if (!runtime) {
      counts.restored[collection] = null;
      continue;
    }
    if (!Array.isArray(runtime[collection])) {
      add(I.RUNTIME_MANIFEST_MISSING, `targetAfter.runtime.${collection} must be an array`, { collection });
      counts.restored[collection] = null;
      structural = false;
      continue;
    }
    runtime[collection].forEach((record, index) => {
      const id = isPlainObject(record) && typeof record.id === 'string' ? record.id : null;
      function violation(code, field, expected, actual) {
        const value = {
          code,
          collection,
          index,
          id,
          field,
          expected,
          actual,
        };
        violations.push(value);
        add(code, `restored ${collection}[${index}] failed ${field} check`, value);
      }
      if (!isPlainObject(record)) {
        violation(I.RUNTIME_RECORD_INVALID, 'record', 'object', null);
        return;
      }
      if (!RESTORE_DRILL_RUNTIME_STATES.includes(record.state)) {
        violation(I.RUNTIME_STATE_INVALID, 'state', RESTORE_DRILL_RUNTIME_STATES.join(' | '), record.state ?? null);
      }
      if (record.active !== false) violation(I.RUNTIME_ACTIVE, 'active', false, record.active ?? null);
      if (record.pendingReconciliation !== true) {
        violation(I.RUNTIME_PENDING_RECONCILIATION_MISSING, 'pendingReconciliation', true, record.pendingReconciliation ?? null);
      }
      if (collection === 'schedules') {
        if (record.enabled !== false) violation(I.SCHEDULE_ENABLED, 'enabled', false, record.enabled ?? null);
        if (record.nextRunAt !== null) violation(I.SCHEDULE_NEXT_RUN, 'nextRunAt', null, record.nextRunAt ?? null);
      } else if (collection === 'devices') {
        if (record.trusted !== false) violation(I.DEVICE_TRUSTED, 'trusted', false, record.trusted ?? null);
        if (record.enabled !== false) violation(I.DEVICE_ENABLED, 'enabled', false, record.enabled ?? null);
      } else if (collection === 'approvals') {
        if (record.effective !== false) violation(I.APPROVAL_EFFECTIVE, 'effective', false, record.effective ?? null);
        if (record.effectiveAt !== null) violation(I.APPROVAL_EFFECTIVE_AT, 'effectiveAt', null, record.effectiveAt ?? null);
        if (record.state === 'pending_reconciliation' && record.requiresReapproval !== true) {
          violation(I.APPROVAL_REQUIRES_REAPPROVAL, 'requiresReapproval', true, record.requiresReapproval ?? null);
        }
        if (record.valid === true) violation(I.APPROVAL_VALID, 'valid', false, true);
      } else if (collection === 'inFlightWrites') {
        if (record.inFlight !== false) violation(I.INFLIGHT_ACTIVE, 'inFlight', false, record.inFlight ?? null);
        if (record.replayable !== false) violation(I.INFLIGHT_REPLAYABLE, 'replayable', false, record.replayable ?? null);
      }
    });
  }

  // Durable schedule job rows (runs + occurrences) are a separate sealed
  // collection from the runtime manifest's legacy four-collection contract.
  // When present they must be inactive, pending reconciliation, and replay-safe.
  const durable = isPlainObject(input.targetAfter?.durableJobs) ? input.targetAfter.durableJobs : null;
  let durableJobCounts = null;
  if (durable) {
    if (!isPlainObject(durable.collections) || !isPlainObject(durable.counts)) {
      add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.durableJobs collections/counts must be objects');
      structural = false;
    } else {
      durableJobCounts = {};
      for (const collection of RESTORE_DRILL_DURABLE_JOB_COLLECTIONS) {
        const rows = durable.collections[collection];
        if (!Array.isArray(rows)) {
          add(I.RUNTIME_MANIFEST_MISSING, `targetAfter.durableJobs.collections.${collection} must be an array`, { collection });
          durableJobCounts[collection] = null;
          structural = false;
          continue;
        }
        durableJobCounts[collection] = rows.length;
        if (durable.counts[collection] !== rows.length) {
          add(I.RUNTIME_MANIFEST_MISSING, `targetAfter.durableJobs.counts.${collection} does not match its rows`, { collection });
          structural = false;
        }
        rows.forEach((record, index) => {
          const id = isPlainObject(record) && typeof record.id === 'string' ? record.id : null;
          function violation(code, field, expected, actual) {
            const value = {
              code,
              collection,
              index,
              id,
              field,
              expected,
              actual,
            };
            violations.push(value);
            add(code, `restored durable job ${collection}[${index}] failed ${field} check`, value);
          }
          if (!isPlainObject(record)) {
            violation(I.RUNTIME_RECORD_INVALID, 'record', 'object', null);
            return;
          }
          if (record.state !== 'pending_reconciliation') {
            violation(I.RUNTIME_STATE_INVALID, 'state', 'pending_reconciliation', record.state ?? null);
          }
          if (record.active !== false) violation(I.RUNTIME_ACTIVE, 'active', false, record.active ?? null);
          if (record.pendingReconciliation !== true) {
            violation(I.RUNTIME_PENDING_RECONCILIATION_MISSING, 'pendingReconciliation', true, record.pendingReconciliation ?? null);
          }
          if (record.inFlight !== false) violation(I.INFLIGHT_ACTIVE, 'inFlight', false, record.inFlight ?? null);
          if (record.replayable !== false) violation(I.INFLIGHT_REPLAYABLE, 'replayable', false, record.replayable ?? null);
          const activeStatuses = RESTORE_DRILL_ACTIVE_JOB_STATUSES[collection] ?? ['queued', 'running'];
          if (activeStatuses.includes(record.status)) {
            violation(I.RUNTIME_ACTIVE, 'status', 'terminal/sealed', record.status);
          }
          if (collection === 'prompt_runs' && record.hasLease !== false) {
            violation(I.INFLIGHT_ACTIVE, 'hasLease', false, record.hasLease ?? null);
          }
          if (collection === 'goals' && record.dispatchFrozen !== true
            && !RESTORE_DRILL_INERT_GOAL_STATES.includes(record.status)) {
            violation(I.RUNTIME_ACTIVE, 'dispatchFrozen', true, record.dispatchFrozen ?? null);
          }
        });
      }
    }
  }

  // Optional sealed outbox facts emitted for targets that contain the
  // createApp-created shall_offline_outbox tables. A present outbox must have
  // zero inflight/leased/dispatchable rows and stay explicitly sealed.
  const outbox = isPlainObject(input.targetAfter?.outbox) ? input.targetAfter.outbox : null;
  let outboxCounts = null;
  if (outbox) {
    if (!isPlainObject(outbox.counts)) {
      add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.outbox counts must be an object');
      structural = false;
    } else {
      outboxCounts = outbox.counts;
      if (outbox.sealed !== true || outbox.pendingReconciliation !== true) {
        add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.outbox must be sealed and pending reconciliation');
        structural = false;
      }
      for (const field of ['inflight', 'leased', 'dispatchable']) {
        if (outbox.counts[field] !== 0) {
          const value = {
            code: I.RUNTIME_ACTIVE,
            collection: 'outbox',
            index: null,
            id: null,
            field,
            expected: 0,
            actual: outbox.counts[field] ?? null,
          };
          violations.push(value);
          add(I.RUNTIME_ACTIVE, `restored outbox ${field} count must be 0`, value);
        }
      }
    }
  }

  // Preserved fail-closed blocking controls: emergency stops / freeze scopes /
  // stop targets / stop events and stop-control gates must be sealed as
  // preserved. Their counts come from the restored tables; the internal
  // consistency check makes the active/resumed split add up.
  const blockingControls = isPlainObject(input.targetAfter?.blockingControls)
    ? input.targetAfter.blockingControls
    : null;
  let blockingControlCounts = null;
  if (blockingControls) {
    if (!isPlainObject(blockingControls.counts)) {
      add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.blockingControls counts must be an object');
      structural = false;
    } else {
      blockingControlCounts = blockingControls.counts;
      if (blockingControls.sealed !== true || blockingControls.preserved !== true) {
        add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.blockingControls must be sealed and preserved');
        structural = false;
      }
      const c = blockingControls.counts;
      if (c.emergencyStopsActive !== c.emergencyStopsRequested + c.emergencyStopsConfirmed
        || c.emergencyStopsActive > c.emergencyStops
        || c.emergencyStopsActive + c.emergencyStopsResumed > c.emergencyStops) {
        add(I.RUNTIME_MANIFEST_MISSING, 'targetAfter.blockingControls active/resumed counts are inconsistent');
        structural = false;
      }
    }
  }

  return {
    allInactive: structural && violations.length === 0,
    counts,
    durableJobCounts,
    outboxCounts,
    blockingControlCounts,
    violations,
  };
}

/**
 * goal_approvals is append-only by schema triggers (no restore mutation).
 * The service verifier re-derives this reconciliation fact from the restored
 * DB and seals it in the runtime manifest. The fact is REQUIRED evidence:
 * omitting or malforming it adds an explicit blocker (fail closed). When the
 * latest decision for any (goal, revision_hash, scope) of ANY goal's CURRENT
 * revision is 'approved', it is a pre-restore decision: the restore hardening
 * pass records the highest goal_approvals rowid in PRAGMA user_version (sealed
 * as `restoreEpoch`) and GoalService accepts only approvals with a later rowid,
 * so an explicit owner transition can no longer satisfy the gate with it. The
 * drill still blocks pending fresh explicit owner approval instead of claiming
 * pass.
 */
function checkGoalApprovalReconciliation(input, add) {
  const facts = isPlainObject(input) ? input.goalApprovalReconciliation : undefined;
  if (facts === undefined || facts === null) {
    add(I.GOAL_APPROVAL_RECONCILIATION_MISSING,
      'goalApprovalReconciliation evidence is required; a restore without the verified goal-approval reconciliation fact cannot pass', {});
    return {
      evaluated: false,
      pendingOwnerReconciliation: null,
      pendingDecisions: null,
      pendingGoalIds: [],
      restoreEpoch: null,
    };
  }
  const validPendingGoals = Array.isArray(facts?.pendingGoals)
    && facts.pendingGoals.every((entry) => isPlainObject(entry)
      && isNonEmptyString(entry.goalId)
      && (entry.scopes === undefined
        || (Array.isArray(entry.scopes) && entry.scopes.every((scope) => isNonEmptyString(scope)))))
  if (!isPlainObject(facts)
    || facts.schema !== RESTORE_DRILL_GOAL_APPROVAL_RECONCILIATION_SCHEMA
    || typeof facts.pendingOwnerReconciliation !== 'boolean'
    || !isSafeNonNegativeInteger(facts.pendingDecisions)
    || !Array.isArray(facts.pendingGoals)
    || !validPendingGoals
    || (facts.restoreEpoch !== undefined && !isSafeNonNegativeInteger(facts.restoreEpoch))) {
    add(I.GOAL_APPROVAL_RECONCILIATION_INVALID,
      'goal-approval reconciliation facts are malformed; no pass is claimed', {});
    return {
      evaluated: false,
      pendingOwnerReconciliation: null,
      pendingDecisions: null,
      pendingGoalIds: [],
      restoreEpoch: null,
    };
  }
  const pendingGoalIds = [];
  for (const entry of facts.pendingGoals) {
    if (isPlainObject(entry) && isNonEmptyString(entry.goalId) && !pendingGoalIds.includes(entry.goalId)) {
      pendingGoalIds.push(entry.goalId);
    }
  }
  pendingGoalIds.sort(compareSortedStrings);
  const pending = facts.pendingOwnerReconciliation === true
    || facts.pendingDecisions > 0 || pendingGoalIds.length > 0;
  if (pending) {
    add(I.GOAL_APPROVALS_PENDING_OWNER_RECONCILIATION,
      `restored append-only goal_approvals still hold approved pre-restore decision(s) for the current revision of ${pendingGoalIds.length} goal(s); they are outside the restore epoch (${facts.restoreEpoch ?? 'not supplied'}) and no longer satisfy a GoalService approval gate — fresh explicit owner approval is required before this restore can pass`, {
        pendingDecisions: facts.pendingDecisions,
        pendingGoalIds,
      });
  }
  return {
    evaluated: true,
    pendingOwnerReconciliation: pending,
    pendingDecisions: facts.pendingDecisions,
    pendingGoalIds,
    restoreEpoch: facts.restoreEpoch ?? null,
  };
}

function checkExclusions(input, plan, add) {
  const source = isPlainObject(input.sourceBefore) ? input.sourceBefore : null;
  const sourceExcluded = source && isPlainObject(source.excluded) ? source.excluded : null;
  const categories = {};
  for (const category of ALL_EXCLUSION_CATEGORIES) categories[category] = [];
  let sourceManifestOk = true;

  if (!sourceExcluded) {
    add(I.EXCLUDED_MANIFEST_MISSING, 'sourceBefore.excluded manifest is required', { side: 'sourceBefore' });
    sourceManifestOk = false;
  } else {
    for (const category of ALL_EXCLUSION_CATEGORIES) {
      const required = plan.requiredExclusionCategories.includes(category);
      if (!Array.isArray(sourceExcluded[category])) {
        if (required) {
          add(I.EXCLUDED_MANIFEST_MISSING, `sourceBefore.excluded.${category} must be an array`, {
            side: 'sourceBefore', category,
          });
          sourceManifestOk = false;
        }
        continue;
      }
      for (const rawPath of sourceExcluded[category]) {
        const path = tryNormalizeRelativePath(rawPath);
        if (path === null) {
          add(I.EXCLUDED_MANIFEST_INVALID, `sourceBefore.excluded.${category} contains an invalid path`, {
            side: 'sourceBefore', category,
          });
          sourceManifestOk = false;
          continue;
        }
        if (!categories[category].includes(path)) categories[category].push(path);
      }
      categories[category].sort(compareSortedStrings);
    }
  }

  const backup = isPlainObject(input.backup) ? input.backup : null;
  const backupExcluded = backup && isPlainObject(backup.excluded) ? backup.excluded : null;
  let backupCovered = null;
  if (sourceManifestOk) {
    backupCovered = true;
    if (!backupExcluded) {
      add(I.EXCLUDED_MANIFEST_MISSING, 'backup.excluded manifest is required to prove exclusions were applied', {
        side: 'backup',
      });
      backupCovered = false;
    } else {
      for (const category of plan.requiredExclusionCategories) {
        if (!Array.isArray(backupExcluded[category])) {
          add(I.EXCLUDED_MANIFEST_MISSING, `backup.excluded.${category} must be an array`, {
            side: 'backup', category,
          });
          backupCovered = false;
          continue;
        }
        const covered = new Set();
        for (const rawPath of backupExcluded[category]) {
          const path = tryNormalizeRelativePath(rawPath);
          if (path !== null) covered.add(path);
        }
        for (const path of categories[category]) {
          if (!covered.has(path)) {
            add(I.EXCLUDED_NOT_COVERED, `backup excluded list does not cover ${category} path ${path}`, {
              category, path,
            });
            backupCovered = false;
          }
        }
      }
    }
  }

  const targetFiles = input.targetAfter?.files;
  let restoredAny = null;
  if (Array.isArray(targetFiles)) {
    restoredAny = false;
    for (const file of targetFiles) {
      if (!isPlainObject(file)) continue;
      const path = tryNormalizeRelativePath(file.path);
      if (path === null) continue;
      for (const category of ALL_EXCLUSION_CATEGORIES) {
        for (const excludedPath of categories[category]) {
          if (path === excludedPath || path.startsWith(`${excludedPath}/`)) {
            restoredAny = true;
            add(I.EXCLUDED_CONTENT_RESTORED, `excluded ${category} content was restored at ${path}`, {
              category, path, excludedPath,
            });
          }
        }
      }
    }
  }

  const counts = {};
  for (const category of ALL_EXCLUSION_CATEGORIES) counts[category] = categories[category].length;

  return {
    categories,
    counts,
    backupCovered,
    restoredAny: restoredAny === true,
  };
}

function checkReceipts(input, plan, add, dataSummary) {
  const receipts = isPlainObject(input.receipts) ? input.receipts : null;
  const maxRecoveryMs = plan.maxRecoveryMs;
  let recoveryTime = {
    status: 'unknown',
    elapsedMs: null,
    startedAt: null,
    finishedAt: null,
    startedAtIso: null,
    finishedAtIso: null,
    source: null,
    maxMs: maxRecoveryMs,
    withinLimit: null,
  };

  const recoveryReceipt = receipts && receipts.recovery !== undefined && receipts.recovery !== null
    ? receipts.recovery
    : null;
  if (recoveryReceipt !== null) {
    if (!isPlainObject(recoveryReceipt)) {
      add(I.RECOVERY_TIME_INVALID, 'receipts.recovery must be an object with startedAt and finishedAt');
    } else {
      const startedAt = epochMs(recoveryReceipt.startedAt);
      const finishedAt = epochMs(recoveryReceipt.finishedAt);
      if (startedAt === null || finishedAt === null) {
        add(I.RECOVERY_TIME_INVALID, 'receipts.recovery must carry valid startedAt and finishedAt timestamps');
      } else if (finishedAt < startedAt) {
        add(I.RECOVERY_TIME_INVALID, 'receipts.recovery.finishedAt precedes startedAt');
      } else {
        const elapsedMs = finishedAt - startedAt;
        recoveryTime = {
          status: 'measured',
          elapsedMs,
          startedAt,
          finishedAt,
          startedAtIso: isoOrNull(startedAt),
          finishedAtIso: isoOrNull(finishedAt),
          source: 'caller_receipt',
          maxMs: maxRecoveryMs,
          withinLimit: maxRecoveryMs === null ? null : elapsedMs <= maxRecoveryMs,
        };
        if (maxRecoveryMs !== null && elapsedMs > maxRecoveryMs) {
          add(I.RECOVERY_TIME_EXCEEDED, 'measured recovery time exceeds the sealed plan limit', {
            elapsedMs, maxRecoveryMs,
          });
        }
      }
    }
  }
  if (recoveryTime.status === 'unknown' && plan.requireMeasuredRecovery) {
    add(I.RECOVERY_TIME_UNKNOWN, 'recovery time is unknown: no caller recovery receipt was supplied');
  }

  const maxDataLossRows = plan.maxDataLossRows;
  const maxDataLossBytes = plan.maxDataLossBytes;
  let dataLoss = {
    status: 'unknown',
    rows: null,
    bytes: null,
    intentionalRows: null,
    intentionalBytes: null,
    unintendedRows: null,
    unintendedBytes: null,
    source: null,
    maxRows: maxDataLossRows,
    maxBytes: maxDataLossBytes,
    withinLimits: null,
  };
  const lossReceipt = receipts && receipts.dataLoss !== undefined && receipts.dataLoss !== null
    ? receipts.dataLoss
    : null;
  if (lossReceipt !== null) {
    if (!isPlainObject(lossReceipt)
      || !isSafeNonNegativeInteger(lossReceipt.rows)
      || !isSafeNonNegativeInteger(lossReceipt.bytes)) {
      add(I.DATA_LOSS_INVALID, 'receipts.dataLoss must carry non-negative integer rows and bytes');
    } else {
      const withinRows = maxDataLossRows === null || lossReceipt.rows <= maxDataLossRows;
      const withinBytes = maxDataLossBytes === null || lossReceipt.bytes <= maxDataLossBytes;
      dataLoss = {
        status: 'measured',
        rows: lossReceipt.rows,
        bytes: lossReceipt.bytes,
        intentionalRows: null,
        intentionalBytes: null,
        unintendedRows: null,
        unintendedBytes: null,
        source: 'caller_receipt',
        maxRows: maxDataLossRows,
        maxBytes: maxDataLossBytes,
        withinLimits: withinRows && withinBytes,
      };
      // Optional intentional/unintended breakdown of the measured total. When
      // supplied it must be complete and add up to the total; the evaluator
      // never derives the split itself.
      const breakdownKeys = ['intentionalRows', 'intentionalBytes', 'unintendedRows', 'unintendedBytes'];
      const suppliedBreakdown = breakdownKeys.filter((key) => lossReceipt[key] !== undefined);
      let breakdownValid = false;
      if (suppliedBreakdown.length > 0) {
        if (suppliedBreakdown.length !== breakdownKeys.length
          || !breakdownKeys.every((key) => isSafeNonNegativeInteger(lossReceipt[key]))) {
          add(I.DATA_LOSS_INVALID, 'receipts.dataLoss breakdown must carry non-negative integer intentionalRows/intentionalBytes/unintendedRows/unintendedBytes');
        } else if (lossReceipt.intentionalRows + lossReceipt.unintendedRows !== lossReceipt.rows
          || lossReceipt.intentionalBytes + lossReceipt.unintendedBytes !== lossReceipt.bytes) {
          add(I.DATA_LOSS_INVALID, 'receipts.dataLoss intentional + unintended breakdown does not add up to the measured total');
        } else {
          breakdownValid = true;
          dataLoss.intentionalRows = lossReceipt.intentionalRows;
          dataLoss.intentionalBytes = lossReceipt.intentionalBytes;
          dataLoss.unintendedRows = lossReceipt.unintendedRows;
          dataLoss.unintendedBytes = lossReceipt.unintendedBytes;
        }
      }
      if (!withinRows) {
        add(I.DATA_LOSS_EXCEEDED, 'measured data-loss rows exceed the sealed plan limit', {
          metric: 'rows', value: lossReceipt.rows, limit: maxDataLossRows,
        });
      }
      if (!withinBytes) {
        add(I.DATA_LOSS_EXCEEDED, 'measured data-loss bytes exceed the sealed plan limit', {
          metric: 'bytes', value: lossReceipt.bytes, limit: maxDataLossBytes,
        });
      }
      const observedMissingRows = dataSummary?.rows?.missing ?? 0;
      const observedMissingBytes = dataSummary?.bytes?.missing ?? 0;
      if (lossReceipt.rows < observedMissingRows || lossReceipt.bytes < observedMissingBytes) {
        add(I.DATA_LOSS_UNDERSTATED, 'measured data-loss receipt understates the source-vs-restored difference', {
          measuredRows: lossReceipt.rows,
          observedMissingRows,
          measuredBytes: lossReceipt.bytes,
          observedMissingBytes,
        });
      }
      if (breakdownValid
        && (dataLoss.unintendedRows < observedMissingRows || dataLoss.unintendedBytes < observedMissingBytes)) {
        add(I.DATA_LOSS_UNDERSTATED, 'measured unintended data-loss breakdown understates the source-vs-restored difference', {
          basis: 'unintended',
          measuredUnintendedRows: dataLoss.unintendedRows,
          observedMissingRows,
          measuredUnintendedBytes: dataLoss.unintendedBytes,
          observedMissingBytes,
        });
      }
      const observedIntentionalRows = dataSummary?.rows?.intentional ?? 0;
      const observedIntentionalBytes = dataSummary?.bytes?.intentional ?? 0;
      if (observedIntentionalRows > 0 && !breakdownValid) {
        add(I.DATA_LOSS_INTENTIONAL_UNKNOWN, 'measured data-loss receipt must carry the intentional/unintended breakdown when sanctioned row exclusions removed source rows', {
          observedIntentionalRows, observedIntentionalBytes,
        });
      }
      if (breakdownValid
        && (dataLoss.intentionalRows < observedIntentionalRows || dataLoss.intentionalBytes < observedIntentionalBytes)) {
        add(I.DATA_LOSS_INVALID, 'measured data-loss intentional breakdown is smaller than the sanctioned row exclusions observed in the source manifest', {
          measuredIntentionalRows: dataLoss.intentionalRows,
          observedIntentionalRows,
          measuredIntentionalBytes: dataLoss.intentionalBytes,
          observedIntentionalBytes,
        });
      }
    }
  }
  if (dataLoss.status === 'unknown' && plan.requireMeasuredDataLoss) {
    add(I.DATA_LOSS_UNKNOWN, 'data loss is unknown: no caller data-loss receipt was supplied');
  }

  return { recoveryTime, dataLoss };
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluate a completed backup-restore rehearsal from caller-supplied evidence.
 * Never mutates inputs; the returned report is deeply frozen.
 *
 * @param {object} input
 * @param {{ now?: number|string|Date, clock?: () => number|string|Date }} options
 * @returns {object} sealed, deeply frozen report
 */
export function evaluateRestoreRehearsal(input, options) {
  const checkedAt = resolveNow(options);
  if (!isPlainObject(input)) fail(ERROR.INVALID_INPUT, 'evaluation input must be an object');
  const plan = assertSealedPlan(input.plan);
  const checks = {};
  const blockers = [];

  function collect(name, build) {
    const issues = createIssueSet();
    const fields = build(issues.add) || {};
    checks[name] = { ok: issues.items.length === 0, ...fields };
    blockers.push(...issues.items);
    return checks[name];
  }

  collect('isolation', (add) => checkIsolation(input, plan, add));
  collect('backup', (add) => checkBackup(input, plan, add));
  collect('restore', (add) => checkRestoreReceipt(input, plan, add));
  collect('space', (add) => checkSpace(input, plan, add));
  collect('schema', (add) => checkSchema(input, plan, add));
  collect('data', (add) => checkData(input, plan, add));
  collect('files', (add) => checkFiles(input, add));
  collect('audit', (add) => checkAudit(input, add));
  collect('security', (add) => checkSecurity(input, add));
  collect('runtime', (add) => checkRuntime(input, add));
  collect('goalApprovals', (add) => checkGoalApprovalReconciliation(input, add));
  collect('exclusions', (add) => checkExclusions(input, plan, add));
  collect('measured', (add) => checkReceipts(input, plan, add, checks.data.summary));

  const data = checks.data;
  const files = checks.files;
  const schema = checks.schema;
  const audit = checks.audit;
  const security = checks.security;
  const runtime = checks.runtime;
  const goalApprovals = checks.goalApprovals;
  const isolation = checks.isolation;
  const exclusions = checks.exclusions;
  const measured = checks.measured;

  const diffIdentical = data.ok && files.ok && schema.ok && audit.ok && security.ok && runtime.ok && goalApprovals.ok;

  const recoveryEvidence = {
    planDigest: plan.planDigest,
    sourceBeforeDigest: isolation.sourceBeforeDigest,
    sourceAfterDigest: isolation.sourceAfterDigest,
    targetAfterDigest: isolation.targetAfterDigest,
    backupArchiveSha256: plan.backup.archiveSha256,
    backupOutcome: checks.backup.outcome,
    backupVerified: checks.backup.verified,
    restoreAttemptId: checks.restore.attemptId,
    restoreOutcome: checks.restore.outcome,
    restoreSteps: checks.restore.steps.map((step) => ({ name: step.name, outcome: step.outcome })),
    auditDigest: audit.digests.restored,
    dataDigests: { source: data.digests.source, restored: data.digests.restored },
    fileDigests: { source: files.digests.source, restored: files.digests.restored },
    measuredEvidence: {
      recoveryTime: measured.recoveryTime.status,
      dataLoss: measured.dataLoss.status,
    },
  };

  const report = {
    schema: RESTORE_DRILL_REPORT_SCHEMA,
    version: RESTORE_DRILL_VERSION,
    planId: plan.planId,
    planDigest: plan.planDigest,
    checkedAt,
    checkedAtIso: isoOrNull(checkedAt),
    verdict: blockers.length === 0 ? 'pass' : 'blocked',
    ok: blockers.length === 0,
    blockers,
    checks,
    diff: {
      identical: diffIdentical,
      data: data.diff,
      files: files.diff,
      schema: schema.diff,
      audit: audit.diff,
      security: security.diff,
      runtime: { violations: runtime.violations },
    },
    excluded: exclusions.categories,
    intentionalExclusions: data.intentionalExclusions,
    recoveryEvidence,
    recoveryTime: measured.recoveryTime,
    dataLoss: measured.dataLoss,
  };

  return deepFreeze(report);
}

// ---------------------------------------------------------------------------
// Configured convenience wrapper — stateless, requires an injected clock
// ---------------------------------------------------------------------------

/**
 * Bind an injected clock once for repeated plan/evaluate calls.
 * @param {{ clock?: () => number|string|Date, now?: number|string|Date }} options
 */
export function createRestoreDrill(options) {
  if (!isPlainObject(options) || (options.now === undefined && typeof options.clock !== 'function')) {
    fail(ERROR.CLOCK_REQUIRED, 'createRestoreDrill requires an injected clock ({ clock } or fixed { now })');
  }
  const bound = Object.freeze({ ...options });
  return Object.freeze({
    plan(input) {
      return createRestoreDrillPlan(input, bound);
    },
    evaluate(input) {
      return evaluateRestoreRehearsal(input, bound);
    },
  });
}
