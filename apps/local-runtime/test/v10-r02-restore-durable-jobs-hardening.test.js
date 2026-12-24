// V10 R02 / SW-582 — isolated restore hardening for every durable job, lease,
// claim and dispatch table (W563-G5 follow-up).
//
// Synthetic temp dirs only; no Keychain/SecureStore/credential tests are
// imported or exercised and no live dataDir is touched. These tests drive the
// real isolated restore service against a real migrated SQLite database with
// real rows in prompt_runs, goals, compute_leases, task_leases,
// game_build_jobs, autopilot_runs, agent_assignments, handoff_packages,
// worktrees, watchdog_recovery_checkpoints, and the createApp-created
// emergency stop / gate tables.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_HARDENING_SCHEMA,
  ISOLATED_RESTORE_HARDENING_TABLES,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRestoreHardening,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import {
  ensureAccountSecurityState,
  grantAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { ensureEmergencySchema } from '../../../packages/shall-product/src/emergencyControl.js';
import { V7_STOP_CONTROL_RUNTIME_SQL } from '../src/stopControlRuntime.js';
import { createWatchdogRecoveryStore } from '../src/watchdogRecovery.js';
import { DurablePromptScheduler } from '../../../packages/shall-execute/src/scheduler.js';
import { DeviceService } from '../../../packages/shall-device/src/index.js';
import { ComputeNetworkService } from '../../../packages/shall-product/src/computeNetwork.js';
import { GameBuildService } from '../../../packages/shall-product/src/gameBuilds.js';
import { AutopilotService } from '../../../packages/shall-product/src/autopilot.js';
import { SessionHandoffService } from '../../../packages/shall-product/src/handoff.js';

const HERE = dirname(fileURLToPath(import.meta.url));
void HERE;
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w582-durable-jobs-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const RESTORE_ISO_2 = '2026-12-23T10:30:00.000Z';
const BACKUP_ISO_2 = '2026-12-23T11:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const LEASE_OWNER_MARKER = 'W582_LEASE_OWNER_MARKER_TO_CLEAR';
const STALE_LEASE_OWNER_MARKER = 'W582_STALE_LEASE_OWNER_MARKER_TO_CLEAR';
const WATCHDOG_OWNER_MARKER = 'W582_WATCHDOG_OWNER_MARKER';
const WATCHDOG_RESULT_JSON = canonicalJson({ reason: HARDENING_REASON });
const WATCHDOG_RESULT_DIGEST = `sha256:${createHash('sha256').update(WATCHDOG_RESULT_JSON, 'utf8').digest('hex')}`;

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W582 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w582 attachment\n') },
]);

const EXPECTED_DURABLE_JOB_COUNTS = Object.freeze({
  schedule_runs: 0,
  schedule_occurrences: 0,
  prompt_runs: 5,
  goals: 5,
  compute_leases: 2,
  task_leases: 2,
  game_build_jobs: 4,
  autopilot_runs: 4,
  agent_assignments: 2,
  handoff_packages: 3,
  worktrees: 2,
  watchdog_recovery_checkpoints: 2,
});

const EXPECTED_TRANSFORMATION_COUNTS = Object.freeze([
  ['schedules', 0],
  ['schedule_runs', 0],
  ['schedule_occurrences', 0],
  ['devices', 1],
  ['approvals', 0],
  ['permission_grants', 0],
  ['spending_authorizations', 0],
  ['compute_nodes', 0],
  ['shall_offline_outbox', 0],
  ['prompt_runs', 4],
  ['goals', 3],
  ['compute_leases', 1],
  ['task_leases', 1],
  ['game_build_jobs', 2],
  ['autopilot_runs', 2],
  ['agent_assignments', 1],
  ['handoff_packages', 2],
  ['worktrees', 1],
  ['watchdog_recovery_checkpoints', 1],
  ['preview_sessions', 0],
  ['device_policies', 0],
  ['project_devices', 0],
  ['permission_proposals', 0],
  ['proactive_scan_settings', 0],
  ['agent_handoffs', 0],
  ['plugins', 0],
  ['agent_definitions', 1],
  ['agent_integrations', 0],
  ['feature_overrides', 0],
  ['game_budgets', 0],
  ['game_monetization_policies', 0],
  ['game_sandbox_entitlements', 0],
  ['game_sandbox_wallets', 0],
  ['model_champions', 0],
  ['model_installations', 0],
  ['objectives', 0],
  ['project_agent_availability', 0],
  ['providers', 0],
  ['tenant_plans', 0],
]);

const EXPECTED_BLOCKING_CONTROL_COUNTS = Object.freeze({
  emergencyStops: 3,
  emergencyStopsRequested: 1,
  emergencyStopsConfirmed: 1,
  emergencyStopsResumed: 1,
  emergencyStopsActive: 2,
  emergencyFreezeScopes: 1,
  emergencyStopTargets: 1,
  emergencyStopEvents: 1,
  stopControlGates: 1,
});

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function captureThrow(fn) {
  try {
    fn();
    return { threw: false, code: null, message: null };
  } catch (error) {
    return { threw: true, code: error?.code ?? null, message: String(error?.message ?? error) };
  }
}

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function rowById(db, table, id) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  return row ? { ...row } : null;
}

/**
 * Seed real rows in every table that can represent executable work, a lease,
 * a fence or a claim, plus the createApp-created emergency stop/gate tables.
 */
function seedDatabase(db) {
  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't1', 'synthetic-w582', 'Synthetic Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o1', 't1', 'Synthetic Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w1', 'o1', 'Synthetic Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    insert('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)', 'o1', 'u1', 'org_owner');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)',
      'p1', 'w1', 'Synthetic Project', 'existing', 'active');
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)',
      'd1', 'u1', 'Synthetic Lease Device', 'online');
    insert('INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at) VALUES (?,?,?,?,?,?,?)',
      'cn1', 'u1', 'Synthetic W582 Node', 'macos', 'arm64', 'enrolled', AT);
    insert('INSERT INTO work_items(id,project_id,kind,title) VALUES (?,?,?,?)',
      'wi1', 'p1', 'task', 'Synthetic work item');
    insert('INSERT INTO fencing_counters(work_item_id,next_token) VALUES (?,?)', 'wi1', 8);
    insert('INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'gp1', 'p1', 'Synthetic Game', 'Synthetic game concept', AT, AT);
    insert('INSERT INTO agent_definitions(id,org_id,name,role) VALUES (?,?,?,?)',
      'ag1', 'o1', 'Synthetic Agent', 'worker');
    insert('INSERT INTO repositories(id,project_id,name,url) VALUES (?,?,?,?)',
      'repo1', 'p1', 'synthetic-repo', 'https://example.invalid/repo.git');

    // Active, queued, waiting and already-terminal prompt runs. One terminal
    // row carries stale lease columns to prove those columns are cleared while
    // its terminal status/history is preserved.
    const promptInsert = `INSERT INTO prompt_runs
      (id,project_id,prompt_text,status,lease_owner,lease_expires_at,heartbeat_at,attempts,cancel_requested,updated_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
    insert(promptInsert, 'pr_queued', 'p1', 'synthetic queued prompt', 'queued',
      null, null, null, 0, 0, AT, null);
    insert(promptInsert, 'pr_running', 'p1', 'synthetic running prompt', 'running',
      LEASE_OWNER_MARKER, '2026-12-23T11:00:00.000Z', AT, 1, 0, AT, null);
    insert(promptInsert, 'pr_waiting', 'p1', 'synthetic waiting prompt', 'waiting',
      null, null, null, 0, 0, AT, null);
    insert(promptInsert, 'pr_completed_lease', 'p1', 'synthetic completed prompt', 'completed',
      STALE_LEASE_OWNER_MARKER, AT, AT, 2, 0, AT, AT);
    insert(promptInsert, 'pr_failed', 'p1', 'synthetic failed prompt', 'failed',
      null, null, null, 0, 0, AT, AT);

    // Goals: active/waiting/paused/completed and a paused-but-unfrozen legacy
    // row that the hardening pass must freeze without inventing history.
    const goalInsert = `INSERT INTO goals
      (id,owner_user_id,tenant_id,workspace_id,project_id,state,dispatch_frozen,title,created_by,created_at,updated_at,paused_at,state_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    insert(goalInsert, 'g_active', 'u1', 't1', 'w1', 'p1', 'active', 0, 'Synthetic Active Goal', 'u1', AT, AT, null, null);
    insert(goalInsert, 'g_waiting', 'u1', 't1', 'w1', 'p1', 'waiting', 0, 'Synthetic Waiting Goal', 'u1', AT, AT, null, null);
    insert(goalInsert, 'g_paused_ok', 'u1', 't1', 'w1', 'p1', 'paused', 1, 'Synthetic Paused Goal', 'u1', AT, AT, AT, 'owner_pause');
    insert(goalInsert, 'g_completed', 'u1', 't1', 'w1', 'p1', 'completed', 1, 'Synthetic Completed Goal', 'u1', AT, AT, AT, null);
    insert(goalInsert, 'g_paused_unfrozen', 'u1', 't1', 'w1', 'p1', 'paused', 0, 'Synthetic Unfrozen Paused Goal', 'u1', AT, AT, null, 'legacy_unfrozen');

    const computeLeaseInsert = `INSERT INTO compute_leases
      (id,node_id,project_id,worker_id,task_ref,classification,status,lease_expires_at,last_heartbeat_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
    insert(computeLeaseInsert, 'cl_active', 'cn1', 'p1', 'worker-1', 'pr_running', 'project_internal',
      'active', '2026-12-23T11:00:00.000Z', AT, AT, AT);
    insert(computeLeaseInsert, 'cl_released', 'cn1', 'p1', 'worker-2', 'pr_failed', 'project_internal',
      'released', AT, AT, AT, AT);

    const taskLeaseInsert = `INSERT INTO task_leases
      (id,work_item_id,device_id,fencing_token,operation_id,state,acquired_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?)`;
    insert(taskLeaseInsert, 'tl_held', 'wi1', 'd1', 7, 'w582-op-held', 'held', AT, '2026-12-23T11:00:00.000Z');
    insert(taskLeaseInsert, 'tl_released', 'wi1', 'd1', 6, 'w582-op-released', 'released', AT, AT);

    const buildInsert = `INSERT INTO game_build_jobs
      (id,game_id,target,status,error,attempt_count,created_at,updated_at,started_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`;
    insert(buildInsert, 'jb_queued', 'gp1', 'web_reference', 'queued', null, 0, AT, AT, null, null);
    insert(buildInsert, 'jb_running', 'gp1', 'web_reference', 'running', null, 1, AT, AT, AT, null);
    insert(buildInsert, 'jb_completed', 'gp1', 'web_reference', 'completed', null, 1, AT, AT, AT, AT);
    insert(buildInsert, 'jb_interrupted', 'gp1', 'web_reference', 'interrupted',
      'synthetic prior interrupted build', 1, AT, AT, AT, null);

    const autopilotInsert = `INSERT INTO autopilot_runs
      (id,project_id,scope,status,cycle,stopped_reason,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`;
    insert(autopilotInsert, 'ap_open', 'p1', 'project', 'open', 1, null, AT, AT);
    insert(autopilotInsert, 'ap_verifying', 'p1', 'project', 'verifying', 1, null, AT, AT);
    insert(autopilotInsert, 'ap_verified', 'p1', 'project', 'verified', 1, null, AT, AT);
    insert(autopilotInsert, 'ap_stopped', 'p1', 'project', 'stopped', 1, 'owner_stop', AT, AT);
    insert(`INSERT INTO autopilot_gaps
      (id,run_id,project_id,source_type,source_id,gap_type,severity,description,status)
      VALUES (?,?,?,?,?,?,?,?,?)`,
    'agap1', 'ap_open', 'p1', 'prompt', 'pr_queued', 'prompt_waiting', 'medium',
    'Synthetic autopilot gap for the stopped-run guard', 'open');

    insert('INSERT INTO agent_assignments(id,agent_id,task_ref,status) VALUES (?,?,?,?)',
      'aa_assigned', 'ag1', 'wi1', 'assigned');
    insert('INSERT INTO agent_assignments(id,agent_id,task_ref,status) VALUES (?,?,?,?)',
      'aa_released', 'ag1', 'wi1', 'released');

    const handoffInsert = `INSERT INTO handoff_packages
      (id,project_id,version,status,objective,package_json,package_hash,created_at,updated_at,revoked_at,revoked_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
    insert(handoffInsert, 'hp_ready', 'p1', 1, 'ready', 'Synthetic ready handoff',
      '{"v":1}', 'synthetic-hash-ready', AT, AT, null, null);
    insert(handoffInsert, 'hp_claimed', 'p1', 2, 'claimed', 'Synthetic claimed handoff',
      '{"v":2}', 'synthetic-hash-claimed', AT, AT, null, null);
    insert(handoffInsert, 'hp_revoked', 'p1', 3, 'revoked', 'Synthetic revoked handoff',
      '{"v":3}', 'synthetic-hash-revoked', AT, AT, AT, 'W582_PRIOR_REVOKE');

    const worktreeInsert = `INSERT INTO worktrees
      (id,repository_id,path,branch,state,created_at,released_at)
      VALUES (?,?,?,?,?,?,?)`;
    insert(worktreeInsert, 'wt_active', 'repo1', '/synthetic/w582/active', 'swarm/synthetic-active', 'active', AT, null);
    insert(worktreeInsert, 'wt_released', 'repo1', '/synthetic/w582/released', 'swarm/synthetic-released', 'released', AT, AT);

    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
      'acc_u1', 'u1', 'active', AT, AT);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  // createApp creates the emergency-stop and stop-control gate tables (they
  // are NOT migrations); the same additive DDL is used here so the fixture has
  // the real createApp schema. Prompt rows are inserted before active gates so
  // the DB triggers do not reject fixture setup.
  ensureEmergencySchema(db);
  db.exec(V7_STOP_CONTROL_RUNTIME_SQL);
  insert(`INSERT INTO emergency_stops
    (id,control,scope_type,scope_id,tenant_id,actor_account_id,actor_user_id,reason,status,requested_at,confirmed_at,resumed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  'es_requested', 'pause_all_authorized_jobs', 'account', 'acc_u1', 't1', 'acc_u1', 'u1',
  'synthetic requested stop', 'requested', AT, null, null);
  insert(`INSERT INTO emergency_stops
    (id,control,scope_type,scope_id,tenant_id,actor_account_id,actor_user_id,reason,status,requested_at,confirmed_at,resumed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  'es_confirmed', 'pause_workspace', 'workspace', 'w1', 't1', 'acc_u1', 'u1',
  'synthetic confirmed stop', 'confirmed', AT, AT, null);
  insert(`INSERT INTO emergency_stops
    (id,control,scope_type,scope_id,tenant_id,actor_account_id,actor_user_id,reason,status,requested_at,confirmed_at,resumed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  'es_resumed', 'stop_current_task', 'task', 'wi1', 't1', 'acc_u1', 'u1',
  'synthetic resumed stop', 'resumed', AT, AT, AT);
  insert('INSERT INTO emergency_freeze_scopes(stop_id,scope_kind,scope_id) VALUES (?,?,?)',
    'es_confirmed', 'workspace', 'w1');
  insert(`INSERT INTO emergency_stop_targets(stop_id,kind,target_id,effect,irreversible,detail_json,created_at)
    VALUES (?,?,?,?,?,?,?)`, 'es_confirmed', 'prompt_run', 'pr_queued', 'cancelled_queued', 1, '{}', AT);
  insert(`INSERT INTO emergency_stop_events(id,stop_id,seq,at,event,actor_account_id,actor_user_id,detail_json)
    VALUES (?,?,?,?,?,?,?,?)`, 'ese1', 'es_requested', 1, AT, 'requested', 'acc_u1', 'u1', '{}');
  insert('INSERT INTO stop_control_gates(barrier_id,kind,scope_type,scope_id) VALUES (?,?,?,?)',
    'barrier-1', 'stop', 'global', '');

  // Runtime-created watchdog recovery tables (lazily created on first prompt
  // dispatch) via the real store API: one open checkpoint with a receipt, one
  // completed checkpoint.
  const watchdog = createWatchdogRecoveryStore(db, { now: () => Date.parse(AT) });
  watchdog.recordCheckpoint({
    runId: 'wd_open', cursor: 3, state: { phase: 'dispatching', attempt: 2 }, workerId: WATCHDOG_OWNER_MARKER,
  });
  const openFence = watchdog.resumeCheckpoint({ runId: 'wd_open', workerId: WATCHDOG_OWNER_MARKER });
  watchdog.commitFencedEffect({
    runId: 'wd_open', effectId: 'effect-1', epoch: openFence.fence.epoch, workerId: WATCHDOG_OWNER_MARKER,
    apply: () => ({ applied: true, marker: 'synthetic' }),
  });
  watchdog.recordCheckpoint({
    runId: 'wd_done', cursor: 1, state: { phase: 'done' }, workerId: 'w582-done-old',
  });
  const doneFence = watchdog.resumeCheckpoint({ runId: 'wd_done', workerId: 'w582-done-new' });
  watchdog.completeCheckpoint({
    runId: 'wd_done', epoch: doneFence.fence.epoch, workerId: 'w582-done-new', result: { ok: true },
  });
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w582-durable-jobs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  const outDir = join(root, 'archives');
  mkdirSync(live, { mode: 0o700 });
  mkdirSync(outDir, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(live, file.path, file.bytes, file.mode);
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrate(db);
  assert.equal(ran.length, EXPECTED_SCHEMA_VERSION);
  seedDatabase(db);
  ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
  grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, live, outDir, dbPath };
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function manifestFor({ profileId, profilePath, dbPath, rootDir, isolated }) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath,
    dbPath,
    rootDir,
    filePaths: PROFILE.map((file) => file.path),
    isolated,
  });
}

function backup(fixture, now = BACKUP_ISO, outDir = fixture.outDir) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(now),
  });
}

function restore(fixture, archivePath, targetDir, now = RESTORE_ISO, extra = {}) {
  return restoreFullDatabaseBackup({
    archivePath,
    passphrase: PASSPHRASE,
    targetDir,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(now),
    ...extra,
  });
}

function resealManifest(manifest) {
  const { seal: ignoredSeal, ...unsigned } = structuredClone(manifest);
  void ignoredSeal;
  return {
    ...unsigned,
    seal: {
      algorithm: 'sha256',
      canonicalization: 'canonicalJson',
      digest: sha256Hex(canonicalJson(unsigned)),
    },
  };
}

test('SW-582/R02: restore neutralises every durable job/lease/claim table, clears lease columns, seals new collections and preserved blocking controls', {
  timeout: 300_000,
}, async (t) => {
  assert.deepEqual(
    ISOLATED_RESTORE_HARDENING_TABLES.slice(9),
    [
      'prompt_runs', 'goals', 'compute_leases', 'task_leases', 'game_build_jobs',
      'autopilot_runs', 'agent_assignments', 'handoff_packages', 'worktrees',
      'watchdog_recovery_checkpoints', 'preview_sessions',
      'device_policies', 'project_devices', 'permission_proposals',
      'proactive_scan_settings', 'agent_handoffs', 'plugins',
      'agent_definitions', 'agent_integrations', 'feature_overrides',
      'game_budgets', 'game_monetization_policies', 'game_sandbox_entitlements',
      'game_sandbox_wallets', 'model_champions', 'model_installations',
      'objectives', 'project_agent_availability', 'providers', 'tenant_plans',
    ],
  );
  assert.equal(ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS.length, 12);

  const fixture = createFixture(t);
  const sourceWatchdogDone = new DatabaseSync(fixture.dbPath, { readOnly: true });
  let watchdogDoneBefore;
  let watchdogReceiptBefore;
  try {
    watchdogDoneBefore = { ...sourceWatchdogDone.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get('wd_done') };
    watchdogReceiptBefore = { ...sourceWatchdogDone.prepare('SELECT * FROM watchdog_recovery_receipts ORDER BY run_id, effect_id LIMIT 1').get() };
  } finally {
    sourceWatchdogDone.close();
  }

  const created = backup(fixture);
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  const sourceBefore = manifestFor({
    profileId: 'w582-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
    rootDir: fixture.live, isolated: false,
  });
  const targetDir = join(fixture.root, 'restore-target');
  const restored = restore(fixture, created.archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');

  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  assert.equal(report.hardening.schema, ISOLATED_RESTORE_HARDENING_SCHEMA);
  assert.equal(report.hardening.applied, true);
  assert.equal(report.hardening.transactional, true);
  assert.equal(report.hardening.totals.rowsChanged, 20);
  assert.deepEqual(
    report.hardening.transformations.map((entry) => [entry.table, entry.changedCount]),
    EXPECTED_TRANSFORMATION_COUNTS,
  );
  assert.equal(
    report.hardening.transformations.find((entry) => entry.table === 'watchdog_recovery_checkpoints').changedRows[0],
    'wd_open',
  );
  assert.match(report.hardening.schemaNotes.promptRuns, /lease_owner/);
  assert.match(report.hardening.schemaNotes.leases, /fencing_token/);
  assert.match(report.hardening.schemaNotes.blockingControls, /preserved fail-closed/);

  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].hardening.totals.rowsChanged, 20);
  assert.deepEqual(receipts[1].runtime.durableJobCounts, EXPECTED_DURABLE_JOB_COUNTS);
  assert.deepEqual(receipts[1].runtime.blockingControlCounts, EXPECTED_BLOCKING_CONTROL_COUNTS);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);

  const db = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    // prompt_runs: active states cancelled; lease columns cleared on every row;
    // terminal history keeps its status.
    const prompts = Object.fromEntries(db.prepare('SELECT * FROM prompt_runs ORDER BY id').all().map((row) => [row.id, { ...row }]));
    for (const id of ['pr_queued', 'pr_running', 'pr_waiting']) {
      assert.equal(prompts[id].status, 'cancelled');
      assert.equal(prompts[id].cancel_requested, 1);
      assert.equal(prompts[id].cancel_reason, HARDENING_REASON);
      assert.equal(prompts[id].completed_at, RESTORE_ISO);
      assert.equal(prompts[id].updated_at, RESTORE_ISO);
      assert.equal(prompts[id].lease_owner, null);
      assert.equal(prompts[id].lease_expires_at, null);
      assert.equal(prompts[id].heartbeat_at, null);
    }
    assert.equal(prompts.pr_completed_lease.status, 'completed');
    assert.equal(prompts.pr_completed_lease.completed_at, AT);
    assert.equal(prompts.pr_completed_lease.cancel_requested, 0);
    assert.equal(prompts.pr_completed_lease.lease_owner, null);
    assert.equal(prompts.pr_completed_lease.lease_expires_at, null);
    assert.equal(prompts.pr_completed_lease.heartbeat_at, null);
    assert.equal(prompts.pr_completed_lease.updated_at, RESTORE_ISO);
    assert.equal(prompts.pr_failed.status, 'failed');
    assert.equal(prompts.pr_failed.updated_at, AT);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('queued','running','waiting')").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL').get().c, 0);

    // goals: active-ish states paused + frozen; draft/terminal history intact.
    const goals = Object.fromEntries(db.prepare('SELECT * FROM goals ORDER BY id').all().map((row) => [row.id, { ...row }]));
    for (const id of ['g_active', 'g_waiting']) {
      assert.equal(goals[id].state, 'paused');
      assert.equal(goals[id].dispatch_frozen, 1);
      assert.equal(goals[id].paused_at, RESTORE_ISO);
      assert.equal(goals[id].state_reason, HARDENING_REASON);
      assert.equal(goals[id].updated_at, RESTORE_ISO);
    }
    assert.equal(goals.g_paused_ok.state, 'paused');
    assert.equal(goals.g_paused_ok.dispatch_frozen, 1);
    assert.equal(goals.g_paused_ok.paused_at, AT);
    assert.equal(goals.g_paused_ok.state_reason, 'owner_pause');
    assert.equal(goals.g_paused_ok.updated_at, AT);
    assert.equal(goals.g_completed.state, 'completed');
    assert.equal(goals.g_completed.dispatch_frozen, 1);
    assert.equal(goals.g_paused_unfrozen.state, 'paused');
    assert.equal(goals.g_paused_unfrozen.dispatch_frozen, 1);
    assert.equal(goals.g_paused_unfrozen.paused_at, null);
    assert.equal(goals.g_paused_unfrozen.state_reason, 'legacy_unfrozen');
    assert.equal(goals.g_paused_unfrozen.updated_at, RESTORE_ISO);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM goals WHERE state IN ('active','pausing','waiting','blocked','needs_action','verifying')").get().c, 0);

    // compute leases: active released; released history preserved.
    const computeLeases = Object.fromEntries(db.prepare('SELECT * FROM compute_leases ORDER BY id').all().map((row) => [row.id, { ...row }]));
    assert.equal(computeLeases.cl_active.status, 'released');
    assert.equal(computeLeases.cl_active.updated_at, RESTORE_ISO);
    assert.equal(computeLeases.cl_released.status, 'released');
    assert.equal(computeLeases.cl_released.updated_at, AT);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM compute_leases WHERE status = 'active'").get().c, 0);

    // task leases: held fenced; monotonic fencing token/counter history kept.
    const taskLeases = Object.fromEntries(db.prepare('SELECT * FROM task_leases ORDER BY id').all().map((row) => [row.id, { ...row }]));
    assert.equal(taskLeases.tl_held.state, 'fenced');
    assert.equal(taskLeases.tl_held.fencing_token, 7);
    assert.equal(taskLeases.tl_held.expires_at, '2026-12-23T11:00:00.000Z');
    assert.equal(taskLeases.tl_released.state, 'released');
    assert.equal(taskLeases.tl_released.fencing_token, 6);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM task_leases WHERE state = 'held'").get().c, 0);
    assert.equal(db.prepare('SELECT next_token FROM fencing_counters WHERE work_item_id = ?').get('wi1').next_token, 8);

    // game build jobs: queued/running cancelled; interrupted/completed history kept.
    const builds = Object.fromEntries(db.prepare('SELECT * FROM game_build_jobs ORDER BY id').all().map((row) => [row.id, { ...row }]));
    for (const id of ['jb_queued', 'jb_running']) {
      assert.equal(builds[id].status, 'cancelled');
      assert.equal(builds[id].error, HARDENING_REASON);
      assert.equal(builds[id].completed_at, RESTORE_ISO);
      assert.equal(builds[id].updated_at, RESTORE_ISO);
    }
    assert.equal(builds.jb_interrupted.status, 'interrupted');
    assert.equal(builds.jb_interrupted.error, 'synthetic prior interrupted build');
    assert.equal(builds.jb_completed.status, 'completed');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM game_build_jobs WHERE status IN ('queued','running')").get().c, 0);

    // autopilot runs: active states stopped; verified/stopped history preserved.
    const autopilot = Object.fromEntries(db.prepare('SELECT * FROM autopilot_runs ORDER BY id').all().map((row) => [row.id, { ...row }]));
    for (const id of ['ap_open', 'ap_verifying']) {
      assert.equal(autopilot[id].status, 'stopped');
      assert.equal(autopilot[id].stopped_reason, HARDENING_REASON);
      assert.equal(autopilot[id].updated_at, RESTORE_ISO);
    }
    assert.equal(autopilot.ap_verified.status, 'verified');
    assert.equal(autopilot.ap_stopped.status, 'stopped');
    assert.equal(autopilot.ap_stopped.stopped_reason, 'owner_stop');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM autopilot_runs WHERE status IN ('open','drafted','correcting','verifying')").get().c, 0);

    // agent assignments released; handoff packages revoked; worktrees abandoned.
    assert.equal(rowById(db, 'agent_assignments', 'aa_assigned').status, 'released');
    assert.equal(rowById(db, 'agent_assignments', 'aa_released').status, 'released');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM agent_assignments WHERE status = 'assigned'").get().c, 0);

    const handoffs = Object.fromEntries(db.prepare('SELECT * FROM handoff_packages ORDER BY id').all().map((row) => [row.id, { ...row }]));
    for (const id of ['hp_ready', 'hp_claimed']) {
      assert.equal(handoffs[id].status, 'revoked');
      assert.equal(handoffs[id].revoked_at, RESTORE_ISO);
      assert.equal(handoffs[id].revoked_reason, HARDENING_REASON);
      assert.equal(handoffs[id].updated_at, RESTORE_ISO);
    }
    assert.equal(handoffs.hp_revoked.status, 'revoked');
    assert.equal(handoffs.hp_revoked.revoked_at, AT);
    assert.equal(handoffs.hp_revoked.revoked_reason, 'W582_PRIOR_REVOKE');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM handoff_packages WHERE status IN ('ready','claimed')").get().c, 0);

    const worktrees = Object.fromEntries(db.prepare('SELECT * FROM worktrees ORDER BY id').all().map((row) => [row.id, { ...row }]));
    assert.equal(worktrees.wt_active.state, 'abandoned');
    assert.equal(worktrees.wt_active.released_at, RESTORE_ISO);
    assert.equal(worktrees.wt_released.state, 'released');
    assert.equal(worktrees.wt_released.released_at, AT);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM worktrees WHERE state = 'active'").get().c, 0);

    // watchdog recovery checkpoints (runtime-created): open -> lost with a
    // canonical result digest, owner cleared, fence epoch bumped; completed
    // checkpoint + receipt history untouched.
    const openCheckpoint = { ...db.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get('wd_open') };
    assert.equal(openCheckpoint.status, 'lost');
    assert.equal(openCheckpoint.result_json, WATCHDOG_RESULT_JSON);
    assert.equal(openCheckpoint.result_digest, WATCHDOG_RESULT_DIGEST);
    assert.equal(openCheckpoint.completed_at, Date.parse(RESTORE_ISO));
    assert.equal(openCheckpoint.updated_at, Date.parse(RESTORE_ISO));
    assert.equal(openCheckpoint.owner_worker, null);
    assert.equal(openCheckpoint.fence_epoch, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM watchdog_recovery_checkpoints WHERE status = 'open'").get().c, 0);
    assert.deepEqual(
      { ...db.prepare('SELECT * FROM watchdog_recovery_checkpoints WHERE run_id = ?').get('wd_done') },
      watchdogDoneBefore,
    );
    assert.deepEqual(
      { ...db.prepare('SELECT * FROM watchdog_recovery_receipts ORDER BY run_id, effect_id LIMIT 1').get() },
      watchdogReceiptBefore,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM watchdog_recovery_receipts').get().c, 1);

    // emergency stop / gate rows are preserved fail-closed, never cleared.
    assert.deepEqual(
      db.prepare('SELECT id, status FROM emergency_stops ORDER BY id').all().map((row) => [row.id, row.status]),
      [['es_confirmed', 'confirmed'], ['es_requested', 'requested'], ['es_resumed', 'resumed']],
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_freeze_scopes').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stop_targets').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stop_events').get().c, 1);
    assert.deepEqual(
      db.prepare('SELECT barrier_id, kind, scope_type, scope_id FROM stop_control_gates ORDER BY barrier_id').all()
        .map((row) => ({ ...row })),
      [{ barrier_id: 'barrier-1', kind: 'stop', scope_type: 'global', scope_id: '' }],
    );
  } finally {
    db.close();
  }

  // Lease-owner markers are gone from DB bytes (revealed by VACUUM after
  // hardening); no restored prompt can be claimed by the old worker.
  const targetBytes = readFileSync(targetDbPath);
  assert.equal(targetBytes.includes(Buffer.from(LEASE_OWNER_MARKER)), false);
  assert.equal(targetBytes.includes(Buffer.from(STALE_LEASE_OWNER_MARKER)), false);

  const manifest = report.runtimeManifest;
  assert.deepEqual(manifest.runtime.durableJobs.counts, EXPECTED_DURABLE_JOB_COUNTS);
  for (const collection of ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS) {
    const rows = manifest.runtime.durableJobs.collections[collection];
    assert.equal(Array.isArray(rows), true, `${collection} collection exists`);
    for (const record of rows) {
      assert.equal(record.state, 'pending_reconciliation');
      assert.equal(record.active, false);
      assert.equal(record.pendingReconciliation, true);
      assert.equal(record.inFlight, false);
      assert.equal(record.replayable, false);
    }
  }
  assert.deepEqual(
    manifest.runtime.durableJobs.collections.prompt_runs.map((record) => [record.id, record.status, record.hasLease]).sort(),
    [
      ['pr_completed_lease', 'completed', false],
      ['pr_failed', 'failed', false],
      ['pr_queued', 'cancelled', false],
      ['pr_running', 'cancelled', false],
      ['pr_waiting', 'cancelled', false],
    ],
  );
  assert.equal(manifest.runtime.blockingControls.sealed, true);
  assert.equal(manifest.runtime.blockingControls.preserved, true);
  assert.equal(manifest.runtime.blockingControls.present, true);
  assert.deepEqual(manifest.runtime.blockingControls.counts, EXPECTED_BLOCKING_CONTROL_COUNTS);
  assert.deepEqual(report.runtimeSnapshot.blockingControlCounts, EXPECTED_BLOCKING_CONTROL_COUNTS);
  const verifiedManifest = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.deepEqual(verifiedManifest.durableJobCounts, EXPECTED_DURABLE_JOB_COUNTS);
  assert.deepEqual(verifiedManifest.blockingControlCounts, EXPECTED_BLOCKING_CONTROL_COUNTS);
  assert.equal(verifiedManifest.blockingControls.preserved, true);

  // Full adapter -> restoreDrill path: the new changed rows are accepted only
  // with exact digest-bound hardening evidence and pass with 0 blockers.
  const sourceAfter = manifestFor({
    profileId: 'w582-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
    rootDir: fixture.live, isolated: false,
  });
  const canonicalTargetDir = restored.targetDir;
  const targetAfter = manifestFor({
    profileId: 'w582-target', profilePath: canonicalTargetDir, dbPath: targetDbPath,
    rootDir: canonicalTargetDir, isolated: true,
  });
  const targetBefore = {
    profile: { profileId: 'w582-target', path: canonicalTargetDir }, isolated: true,
    files: [], data: { tables: [] },
  };
  const evaluationArgs = {
    report,
    receipts,
    verifiedBackup,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: 'w582-source',
    targetProfileId: 'w582-target',
    planId: 'w582-v10-r02-restore-durable-jobs-hardening',
    expectedSchema: expectedSchema(),
    targetDir,
    passphrase: PASSPHRASE,
  };
  const evaluation = evaluateServiceRestoreEvidence(evaluationArgs, { now: EVAL_NOW });
  const drill = evaluation.report;
  assert.equal(drill.verdict, 'pass');
  assert.equal(drill.ok, true);
  assert.deepEqual(drill.blockers, []);
  assert.equal(drill.checks.data.ok, true);
  assert.equal(drill.checks.data.hardening.applied, true);
  assert.equal(drill.checks.data.hardening.rowsChanged, 20);
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.checks.runtime.allInactive, true);
  assert.deepEqual(drill.checks.runtime.durableJobCounts, EXPECTED_DURABLE_JOB_COUNTS);
  assert.deepEqual(drill.checks.runtime.blockingControlCounts, EXPECTED_BLOCKING_CONTROL_COUNTS);
  assert.equal(evaluation.input.hardening.transformations.length, 12);
  assert.deepEqual(evaluation.input.targetAfter.blockingControls.counts, EXPECTED_BLOCKING_CONTROL_COUNTS);

  // Dispatch / claim attempts: the real DurablePromptScheduler finds no work
  // and the real device/compute/build/autopilot/handoff/watchdog services
  // cannot reuse the restored claims.
  const claimDb = new DatabaseSync(targetDbPath);
  try {
    let workerCalls = 0;
    const scheduler = new DurablePromptScheduler({
      db: claimDb,
      worker: async () => { workerCalls += 1; return { status: 'completed' }; },
      pollMs: 5,
      leaseMs: 60_000,
      now: () => EVAL_NOW,
      ownerId: 'w582-claim-probe',
    });
    scheduler.start();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 80));
    await scheduler.stop({ timeoutMs: 4000 });
    assert.equal(workerCalls, 0);
    assert.equal(claimDb.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'running'").get().c, 0);
    assert.equal(claimDb.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'queued' AND lease_owner IS NULL").get().c, 0);

    // The preserved emergency stop / global gate rows still block admission
    // and claim through the restored DB triggers.
    const insertAttempt = captureThrow(() => claimDb.prepare(
      'INSERT INTO prompt_runs (id, project_id, prompt_text, status) VALUES (?,?,?,?)',
    ).run('pr_w582_insert_attempt', 'p1', 'synthetic blocked insert', 'queued'));
    assert.equal(insertAttempt.threw, true);
    assert.match(insertAttempt.message, /stop control barrier active/);
    assert.equal(claimDb.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE id = ?').get('pr_w582_insert_attempt').c, 0);
    const claimReactivation = captureThrow(() => claimDb.prepare(
      "UPDATE prompt_runs SET status = 'running' WHERE id = ?",
    ).run('pr_failed'));
    assert.equal(claimReactivation.threw, true);
    assert.match(claimReactivation.message, /emergency dispatch frozen|stop control barrier active/);

    const devices = new DeviceService(claimDb);
    assert.equal(devices.checkFence({ workItemId: 'wi1', fencingToken: 7 }).valid, false);
    assert.equal(devices.checkFence({ workItemId: 'wi1', fencingToken: 6 }).valid, false);

    const compute = new ComputeNetworkService(claimDb);
    assert.equal(compute.getLease('cl_active').status, 'released');
    assert.throws(() => compute.renewLease('cl_active'), /lease is released/);

    const builds = new GameBuildService(claimDb);
    await assert.rejects(() => builds.runJob('jb_queued'), /cancelled build job cannot run/);

    const autopilot = new AutopilotService(claimDb);
    assert.throws(() => autopilot.updateGap('agap1', { status: 'drafted' }), /autopilot run is stopped/);

    const handoff = new SessionHandoffService(claimDb);
    assert.throws(() => handoff.claim('hp_ready', { agent: 'agent-x' }), /handoff is revoked/);

    const watchdog = createWatchdogRecoveryStore(claimDb, { now: () => EVAL_NOW });
    const watchdogAttempt = captureThrow(() => watchdog.resumeCheckpoint({ runId: 'wd_open', workerId: 'new-worker' }));
    assert.equal(watchdogAttempt.threw, true);
    assert.equal(watchdogAttempt.code, 'watchdog-recovery/checkpoint-closed');
  } finally {
    claimDb.close();
  }

  // Negative control: a tampered hardening claim for a NEW table is refused by
  // the adapter and the evaluator blocks with the ordinary data blocker.
  const tamperedReport = structuredClone(report);
  const promptTransform = tamperedReport.hardening.transformations.find((entry) => entry.table === 'prompt_runs');
  promptTransform.changedRowDigests[0].afterSha256 = '0'.repeat(64);
  const tamperedVerify = verifyServiceRestoreHardening(tamperedReport, { sourceBefore, targetAfter });
  assert.equal(tamperedVerify.ok, false);
  assert.ok(tamperedVerify.problems.includes('restore_hardening_row_digest_mismatch:prompt_runs'));
  const tamperedEval = evaluateServiceRestoreEvidence({
    ...evaluationArgs, report: tamperedReport, planId: 'w582-tampered-hardening-claim',
  }, { now: EVAL_NOW });
  assert.equal(tamperedEval.report.verdict, 'blocked');
  assert.equal(tamperedEval.report.checks.data.ok, false);
  assert.equal(tamperedEval.input.hardening, undefined);

  // Negative control: missing hardening evidence fails closed for the new tables.
  const missingHardening = structuredClone(report);
  delete missingHardening.hardening;
  const missingEval = evaluateServiceRestoreEvidence({
    ...evaluationArgs, report: missingHardening, planId: 'w582-missing-hardening-claim',
  }, { now: EVAL_NOW });
  assert.equal(missingEval.report.verdict, 'blocked');
  assert.equal(missingEval.report.checks.data.ok, false);

  // Negative control: re-activating a restored prompt row after sealing is
  // caught by the authoritative re-derivation.
  const tamperDir = join(fixture.root, 'restore-target-tampered');
  cpSync(targetDir, tamperDir, { recursive: true });
  const tamperedDb = new DatabaseSync(join(tamperDir, 'shall-control-center.db'));
  try {
    tamperedDb.prepare("UPDATE prompt_runs SET status = 'queued', cancel_requested = 0 WHERE id = ?").run('pr_queued');
  } finally {
    tamperedDb.close();
  }
  const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: tamperDir }));
  assert.equal(caught.threw, true);
  assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);

  // Negative control: dropping the new sealed blockingControls section (with a
  // recomputed unkeyed seal) is rejected by the adapter.
  const manifestMissingControls = structuredClone(manifest);
  delete manifestMissingControls.runtime.blockingControls;
  const resealedMissing = resealManifest(manifestMissingControls);
  const missingControlsVerify = verifyServiceRuntimeManifest(resealedMissing, { targetAfter, targetDir, passphrase: PASSPHRASE });
  assert.equal(missingControlsVerify.ok, false);
  assert.ok(missingControlsVerify.problems.includes('runtime_manifest_blocking_controls_missing'));

  // Negative control: a resealed manifest with an active prompt_runs record is
  // rejected by the adapter's new active-status check.
  const manifestActive = structuredClone(manifest);
  const promptRecord = manifestActive.runtime.durableJobs.collections.prompt_runs
    .find((record) => record.id === 'pr_queued');
  promptRecord.status = 'queued';
  const activeVerify = verifyServiceRuntimeManifest(resealManifest(manifestActive), { targetAfter, targetDir, passphrase: PASSPHRASE });
  assert.equal(activeVerify.ok, false);
  assert.ok(activeVerify.problems.includes('runtime_manifest_durable_jobs_active'));
});

test('SW-582/R02: a second-generation backup/restore is idempotent and keeps every new job/lease/claim neutralised', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const created = backup(fixture);
  const target1 = join(fixture.root, 'restore-generation-1');
  const first = restore(fixture, created.archivePath, target1);
  assert.equal(first.ok, true);
  assert.equal(first.hardening.totals.rowsChanged, 20);

  const outDir2 = join(fixture.root, 'archives-generation-2');
  mkdirSync(outDir2, { mode: 0o700 });
  const created2 = createFullDatabaseBackup({
    dbPath: join(target1, 'shall-control-center.db'),
    dataDir: target1,
    outDir: outDir2,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO_2),
  });
  const target2 = join(fixture.root, 'restore-generation-2');
  const second = restoreFullDatabaseBackup({
    archivePath: created2.archivePath,
    passphrase: PASSPHRASE,
    targetDir: target2,
    liveDataDir: target1,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO_2),
  });
  assert.equal(second.ok, true);
  assert.equal(second.complete, true);
  assert.equal(second.hardening.applied, true);
  assert.equal(second.hardening.totals.rowsChanged, 0);
  for (const entry of second.hardening.transformations) assert.equal(entry.changedCount, 0);
  assert.equal(second.hardening.byteDelta, 0);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: target2, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir: target2, passphrase: PASSPHRASE }).ok, true);

  const db = new DatabaseSync(join(target2, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('queued','running','waiting')").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL').get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM goals WHERE state IN ('active','pausing','waiting','blocked','needs_action','verifying')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM compute_leases WHERE status = 'active'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM task_leases WHERE state = 'held'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM game_build_jobs WHERE status IN ('queued','running')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM autopilot_runs WHERE status IN ('open','drafted','correcting','verifying')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM agent_assignments WHERE status = 'assigned'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM handoff_packages WHERE status IN ('ready','claimed')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM worktrees WHERE state = 'active'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM watchdog_recovery_checkpoints WHERE status = 'open'").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM stop_control_gates').get().c, 1);
    assert.equal(db.prepare('SELECT state FROM devices WHERE id = ?').get('d1').state, 'revoked');
  } finally {
    db.close();
  }
});

test('SW-582/R02 negative controls: a failing hardening UPDATE on a new table rolls back the whole transaction and fails closed', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const created = backup(fixture);
  const targetFail = join(fixture.root, 'restore-hardening-fails-new-rule');
  const failMigrations = (db) => {
    const applied = migrate(db);
    db.exec("CREATE TRIGGER w582_fail_prompt_hardening BEFORE UPDATE ON prompt_runs BEGIN SELECT RAISE(ABORT, 'w582 injected prompt_runs hardening failure'); END;");
    return applied;
  };
  const failure = captureThrow(() => restore(fixture, created.archivePath, targetFail, RESTORE_ISO, { migrations: failMigrations }));
  assert.equal(failure.threw, true);
  assert.equal(failure.code, E.HARDENING_FAILED);
  assert.match(String(failure.message), /rolled back/);
  assert.equal(existsSync(targetFail), false, 'failed hardening leaves no partially hardened target');
  assert.equal(sha256Hex(readFileSync(created.archivePath)), created.archiveSha256);
});
