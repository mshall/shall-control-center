// V10 R02 / W581-F4 — independent audit of w680's six remaining hardening rules.
//
// Independent, targeted, keychain-free. Synthetic temp SQLite fixtures only; no
// Keychain/SecureStore/credential module, real account/device, network,
// deployment or full suite is used.
//
// Audited commit: cd2a2214cbafd86343b6961a101d24a160959668 (w680) on base
// fe752de864b30dff008ce35901b0619ecadb8e49. This file does not import or extend
// the worker's remaining-hardening test; it builds its own fixture with:
//   - four device policies (old grants, empty arrays that mean unrestricted,
//     an already-revoked device's old grants, and an already-hardened row);
//   - five project_devices rows (three non-empty permissions, two already '{}');
//   - pending/expired/approved-unconsumed/consumed/rejected proposals;
//   - enabled/installed/disabled/suspended plugins (plus enabled=1/installed);
//   - enabled proactive settings, ready/imported/cancelled handoffs, a paused
//     goal with a resume approval, and a fully populated account-security ledger.
//
// It independently checks: 39-table policy equality; the 120-table
// classification; exact per-table changed rows/counts/digests; manifest-bound
// source/target diff; no collateral change; real service denial on a read-only
// restored target; owner re-enable on a copy; tamper/post-seal detection; SQL
// abort, invariant and row-count fail-closed; W581-F2 unkeyed seal shape; and
// W581-F3 credential-value refusal in a newly hardened table.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { migrate, openStore } from '../../../packages/shall-store/src/index.js';
import { RESTORE_DRILL_HARDENING_TABLES } from '../../../packages/shall-product/src/restoreDrill.js';
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
import { GoalService } from '../../../packages/shall-product/src/goals.js';
import { PermissionService } from '../../../packages/shall-product/src/permissions.js';
import { PluginService } from '../../../packages/shall-plugins/src/index.js';
import { HandoffService } from '../../../packages/shall-providers/src/discovery.js';
import { DeviceService } from '../../../packages/shall-device/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_HARDENING_TABLES,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRestoreHardening,
} from '../src/restoreEvidenceAdapter.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w683-remain-independent-audit-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const DENY_PATHS = '["/__shall-isolated-restore-denied__"]';
const DENY_PROVIDERS = '["shall-isolated-restore-denied-provider"]';

const ADDED_TABLES = Object.freeze([
  'device_policies', 'project_devices', 'permission_proposals',
  'proactive_scan_settings', 'agent_handoffs', 'plugins',
]);
const CHANGED_TABLES = Object.freeze([
  'devices', 'device_policies', 'project_devices', 'permission_proposals',
  'proactive_scan_settings', 'agent_handoffs', 'plugins',
]);
// Expected row counts for the independent fixture (see createAuditFixture).
const EXPECTED_ROWS_CHANGED = Object.freeze({
  devices: 2,
  device_policies: 3,
  project_devices: 3,
  permission_proposals: 3,
  proactive_scan_settings: 1,
  agent_handoffs: 1,
  plugins: 3,
});
const EXPECTED_TOTAL_CHANGED = Object.values(EXPECTED_ROWS_CHANGED).reduce((sum, n) => sum + n, 0);

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});
const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W683 Audit Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w683 audit attachment\n') },
]);

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function userTableNames(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name).filter((name) => name !== 'schema_migrations');
}

function rowsFrom(db, tableName) {
  return db.prepare(`SELECT * FROM ${quoteIdent(tableName)}`).all().map((row) => ({ ...row }));
}

function rowsFromPath(dbPath, tableName) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return rowsFrom(db, tableName); } finally { db.close(); }
}

// Order-independent snapshot for "did any other table change" comparisons.
function stableSnapshot(db) {
  const out = {};
  for (const name of userTableNames(db)) {
    out[name] = rowsFrom(db, name).map((row) => JSON.stringify({ ...row })).sort();
  }
  return out;
}

function stableSnapshotFromPath(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return stableSnapshot(db); } finally { db.close(); }
}

function sortById(rows) {
  return rows.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function byKey(rows, keyName) {
  return Object.fromEntries(rows.map((row) => [String(row[keyName]), row]));
}

// Manifest-compatible synthetic identity: sorted full-row JSON -> row:0..N.
function syntheticRowIds(rows) {
  return rows.map((row) => JSON.stringify({ ...row })).sort();
}

function assertOnlyColumnsChanged(before, after, allowedColumns, label) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (allowedColumns.includes(key)) continue;
    assert.deepEqual(after[key], before[key], `${label}.${key} must be preserved`);
  }
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function prepareManifest(fixture, { profileId, path, dbPath, isolated }) {
  return collectRestoreDrillManifest({
    profileId, profilePath: path, dbPath, rootDir: path,
    filePaths: PROFILE.map((file) => file.path), isolated,
  });
}

function createArchive(fixture) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
}

function goalInput(title) {
  return {
    actorId: 'u1', workspaceId: 'w1', projectId: 'p1',
    title, objective: 'Synthetic W683 remaining independent audit objective',
    acceptanceCriteria: [{ id: 'crit_1', text: 'approval is re-required after restore', weight: 1 }],
    scope: ['synthetic scope'], exclusions: ['synthetic exclusions'], priority: 'high',
    budget: { limitUsd: 10 }, deadlineAt: '2026-12-31T00:00:00.000Z',
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['resume'] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
  };
}

function pluginManifest(id) {
  return {
    id, name: `Synthetic ${id}`, description: 'Synthetic W683 audit plugin',
    version: '1.0.0', type: 'tool', permissions: ['project:read'],
  };
}

function createAuditFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w683-f4-remain-independent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  const outDir = join(root, 'archives');
  mkdirSync(live, { mode: 0o700 });
  mkdirSync(outDir, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(live, file.path, file.bytes, file.mode);
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  assert.equal(migrate(db).length, EXPECTED_SCHEMA_VERSION);

  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w683', 'Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p1', 'w1', 'Synthetic W683 Project One', 'existing', 'active');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p2', 'w1', 'Synthetic W683 Project Two', 'existing', 'active');
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)').run('s1', 'u1', '2030-01-01T00:00:00.000Z');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w683', 'u1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('mem_w683', 'acc_w683', 'o1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)')
      .run('mem_w683', 'org_owner', AT);

    // Devices: dev_a old grants; dev_b empty arrays (unrestricted to
    // DeviceService); dev_c already revoked but still carrying old grants;
    // dev_d already revoked and already at the deny sentinel (unchanged).
    for (const [id, state, revokedAt] of [
      ['dev_a', 'online', null], ['dev_b', 'online', null],
      ['dev_c', 'revoked', AT], ['dev_d', 'revoked', AT],
    ]) {
      db.prepare('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)')
        .run(id, 'u1', `Synthetic ${id}`, state, revokedAt);
    }
    const policyRows = [
      ['dev_a', JSON.stringify(['/synthetic/old/a', '/synthetic/old/a-child']), JSON.stringify(['provider-a']), '{"maxConcurrent":3}'],
      ['dev_b', '[]', '[]', '{}'],
      ['dev_c', JSON.stringify(['/synthetic/old/c']), JSON.stringify(['provider-c']), '{"maxConcurrent":1}'],
      ['dev_d', DENY_PATHS, DENY_PROVIDERS, '{"maxConcurrent":4}'],
    ];
    for (const [deviceId, paths, providers, limits] of policyRows) {
      db.prepare('INSERT INTO device_policies(device_id,allowed_paths_json,allowed_providers_json,exec_limits_json) VALUES (?,?,?,?)')
        .run(deviceId, paths, providers, limits);
    }
    for (const [projectId, deviceId, permissions] of [
      ['p1', 'dev_a', JSON.stringify({ execute: true, paths: ['/synthetic/old/a'] })],
      ['p1', 'dev_b', '{}'],
      ['p2', 'dev_a', JSON.stringify({ read: true, preview: true })],
      ['p2', 'dev_c', JSON.stringify({ execute: true })],
      ['p2', 'dev_d', '{}'],
    ]) {
      db.prepare('INSERT INTO project_devices(project_id,device_id,permissions_json) VALUES (?,?,?)')
        .run(projectId, deviceId, permissions);
    }

    // Handoffs: ready (to be cancelled), imported history, cancelled history.
    for (const [id, status, resultText, importedAt] of [
      ['ho_ready', 'ready', null, null],
      ['ho_imported', 'imported', 'synthetic imported result text', AT],
      ['ho_cancelled', 'cancelled', null, null],
    ]) {
      db.prepare(`INSERT INTO agent_handoffs(id,project_id,agent_key,status,task_package_json,result_text,created_at,updated_at,imported_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(id, 'p1', 'synthetic-provider', status,
          JSON.stringify({ format: 'shall-handoff-v1', task: `synthetic ${id} task package`, mode: 'ask' }),
          resultText, AT, AT, importedAt);
    }
    db.prepare("INSERT INTO proactive_scan_settings(id,enabled,interval_ms,updated_at) VALUES ('default',1,45000,?)").run(AT);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  ensureAccountSecurityState(db, { accountId: 'acc_w683', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w683', actor: 'owner:u1', at: T_GRANT });

  // Plugin lifecycle through the real service, then two synthetic legacy
  // state/enablement combinations the service would not normally leave.
  const pluginService = new PluginService(db);
  for (const id of ['audit-enabled', 'audit-suspended', 'audit-disabled', 'audit-installed', 'audit-weird']) {
    pluginService.install(pluginManifest(id));
  }
  pluginService.enable('audit-enabled', { acknowledgePermissions: true });
  pluginService.enable('audit-suspended', { acknowledgePermissions: true });
  pluginService.suspend('audit-suspended');
  db.prepare("UPDATE plugins SET enabled=1 WHERE id='audit-suspended'").run();
  pluginService.enable('audit-disabled', { acknowledgePermissions: true });
  pluginService.disable('audit-disabled');
  // installed + enabled=1: the rule must flip enabled only and keep state=installed.
  db.prepare("UPDATE plugins SET enabled=1, state='installed' WHERE id='audit-weird'").run();

  // Permission proposals: valid pending, expired pending (storedState still
  // pending), approved-unconsumed, consumed, rejected.
  const permissions = new PermissionService(db, { now: () => new Date(AT) });
  const pendingValid = permissions.createProposal({
    userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'pending-valid' }, ttlSeconds: 86400,
  });
  const pendingExpired = permissions.createProposal({
    userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'pending-expired' }, ttlSeconds: 60,
  });
  const approved = permissions.createProposal({
    userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'approved' }, ttlSeconds: 86400,
  });
  permissions.decideProposal(approved.id, { userId: 'u1', decision: 'approve_once', note: 'SYNTHETIC_W683_APPROVED_NOTE' });
  const consumed = permissions.createProposal({
    userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'consumed' }, ttlSeconds: 86400,
  });
  permissions.decideProposal(consumed.id, { userId: 'u1', decision: 'approve_once', note: 'SYNTHETIC_W683_CONSUMED_NOTE' });
  permissions.claimManualProposal({ id: consumed.id, promptId: null, userId: 'u1', projectId: 'p1' });
  const rejected = permissions.createProposal({
    userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'rejected' }, ttlSeconds: 86400,
  });
  permissions.decideProposal(rejected.id, { userId: 'u1', decision: 'reject', note: 'SYNTHETIC_W683_REJECTED_NOTE' });

  // One paused goal with a current-revision approved resume decision in the
  // append-only goal_approvals history.
  const goals = new GoalService(db, { now: () => AT });
  const gated = goals.create(goalInput('Synthetic W683 gated goal'));
  goals.activate({ goalId: gated.id, actorId: 'u1' });
  goals.pause({ goalId: gated.id, actorId: 'u1' });
  goals.approve({ goalId: gated.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTHETIC_W683_PRIOR_APPROVAL_NOTE' });

  // Prove the hazard this slice addresses: on the SOURCE db, empty arrays let
  // DeviceService.checkLocalPolicy allow any path/provider for dev_b.
  const sourceDeviceService = new DeviceService(db);
  const preHardeningUnrestricted = sourceDeviceService.checkLocalPolicy({
    deviceId: 'dev_b', repoPath: '/synthetic/unrestricted/anything', provider: 'unrestricted-provider',
  });
  assert.equal(preHardeningUnrestricted.allowed, true,
    'SOURCE: [] allowed_paths/allowed_providers is unrestricted in DeviceService.checkLocalPolicy');

  const sourceRows = {
    devices: rowsFrom(db, 'devices'),
    device_policies: rowsFrom(db, 'device_policies'),
    project_devices: rowsFrom(db, 'project_devices'),
    permission_proposals: rowsFrom(db, 'permission_proposals'),
    permission_events: rowsFrom(db, 'permission_events'),
    proactive_scan_settings: rowsFrom(db, 'proactive_scan_settings'),
    agent_handoffs: rowsFrom(db, 'agent_handoffs'),
    plugins: rowsFrom(db, 'plugins'),
    plugin_events: rowsFrom(db, 'plugin_events'),
    plugin_versions: rowsFrom(db, 'plugin_versions'),
    goal_approvals: rowsFrom(db, 'goal_approvals'),
    goals: rowsFrom(db, 'goals'),
  };
  const sourceAll = stableSnapshot(db);
  const sourceGoalApprovals = sortById(sourceRows.goal_approvals);
  assert.equal(sourceGoalApprovals.length, 1);
  assert.equal(sourceGoalApprovals[0].decision, 'approved');

  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return {
    root, live, outDir, dbPath, sourceRows, sourceAll,
    pendingValid, pendingExpired, approved, consumed, rejected,
    goalId: gated.id, sourceGoalApprovals,
    pluginIds: ['audit-enabled', 'audit-suspended', 'audit-disabled', 'audit-installed', 'audit-weird'],
  };
}

function normalizeTransformationCounts(hardening) {
  return Object.fromEntries(hardening.transformations
    .filter((entry) => entry.changedCount > 0)
    .map((entry) => [entry.table, entry.changedCount]));
}

test('W581-F4 remainder independent audit: 39-table policy; 124 classified remainders; exact counts, digests and no collateral change; real services deny on the restored target', {
  timeout: 300_000,
}, async (t) => {
  // --- Static policy/classification claims, WITHOUT trusting the worker doc ---
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 39);
  assert.equal(new Set(ISOLATED_RESTORE_HARDENING_TABLES).size, 39);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 39);
  assert.equal(new Set(RESTORE_DRILL_HARDENING_TABLES).size, 39);
  assert.deepEqual([...RESTORE_DRILL_HARDENING_TABLES].slice().sort(), [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort());
  for (const name of ADDED_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(name), true, `${name} is in the runtime policy`);
    assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes(name), true, `${name} is in the evaluator allow-list`);
    assert.equal(EXCLUDED_TABLE_ROWS.includes(name), false, `${name} is hardened, not row-excluded`);
  }
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('goal_approvals'), false,
    'append-only goal_approvals must stay outside the hardening list');
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes('goal_approvals'), false);
  for (const child of ['preview_events', 'preview_captures', 'preview_annotations', 'preview_actions', 'preview_script_runs']) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(child), false, `${child} stays evidence`);
  }

  {
    const scratch = mkdtempSync(join(tmpdir(), 'shall-w683-schema-audit-'));
    let schemaDb;
    try {
      schemaDb = openStore(join(scratch, 'schema.sqlite'));
      migrate(schemaDb);
      const names = schemaDb.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all().map((row) => row.name);
      assert.equal(names.length, 176, 'fresh migrate: schema_migrations + 175 data tables');
      assert.equal(names.includes('schema_migrations'), true);
      const dataNames = names.filter((name) => name !== 'schema_migrations');
      assert.equal(dataNames.length, 175);
      const policy = new Set(ISOLATED_RESTORE_HARDENING_TABLES);
      const excluded = new Set(EXCLUDED_TABLE_ROWS);
      assert.equal(EXCLUDED_TABLE_ROWS.length, 14);
      assert.equal(new Set(EXCLUDED_TABLE_ROWS).size, 14);
      assert.deepEqual(ISOLATED_RESTORE_HARDENING_TABLES.filter((name) => excluded.has(name)), []);
      assert.deepEqual(ISOLATED_RESTORE_HARDENING_TABLES.filter((name) => !names.includes(name)).sort(),
        ['shall_offline_outbox', 'watchdog_recovery_checkpoints']);
      const remaining = dataNames.filter((name) => !policy.has(name) && !excluded.has(name));
      assert.equal(remaining.length, 124, 'every migration table not in policy/excluded is classified');

      const doc = readFileSync(new URL(
        '../../../docs/implementation/workstreams/v10-r02-w581-f4-remaining.md', import.meta.url), 'utf8');
      const classified = [...doc.matchAll(/^\| `([^`]+)` \| ([HPCRIAF]) \|/gm)].map((m) => ({ name: m[1], cls: m[2] }));
      assert.equal(classified.length, 124, 'classification appendix has exactly 124 rows');
      assert.equal(new Set(classified.map((row) => row.name)).size, 124, 'no table appears twice');
      assert.deepEqual(classified.map((row) => row.name).sort(), remaining.slice().sort(),
        'classification names equal the fresh-schema remainder exactly');
      const counts = {};
      for (const row of classified) counts[row.cls] = (counts[row.cls] ?? 0) + 1;
      assert.deepEqual(counts, { H: 51, P: 42, C: 22, I: 5, A: 3, F: 1 });
      assert.deepEqual(classified.filter((row) => row.cls === 'R').map((row) => row.name).sort(), [],
        'no residual live-ish authority table is left unclassified');
      for (const name of [...ADDED_TABLES, 'agent_definitions', 'agent_integrations', 'feature_overrides',
        'game_budgets', 'game_monetization_policies', 'game_sandbox_entitlements', 'game_sandbox_wallets',
        'model_champions', 'model_installations', 'objectives', 'project_agent_availability', 'providers',
        'tenant_plans']) {
        assert.equal(policy.has(name), true, `${name} is hardened`);
        assert.equal(classified.some((row) => row.name === name), false, `${name} is not in the remaining classification`);
      }
    } finally {
      schemaDb?.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const fixture = createAuditFixture(t);
  assert.equal(Object.keys(EXPECTED_ROWS_CHANGED).length, 7);
  assert.equal(EXPECTED_TOTAL_CHANGED, 16);

  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w683-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const archive = createArchive(fixture);
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  assert.equal(verifiedBackup.ok, true);

  const targetDir = join(fixture.root, 'restore-target');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.hardening.at, RESTORE_ISO);

  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  const receipts = readReceipts(targetDir);
  const hardening = report.hardening;

  assert.equal(hardening.applied, true);
  assert.equal(hardening.transactional, true);
  assert.equal(hardening.at, RESTORE_ISO);
  assert.equal(hardening.totals.tablesInPolicy, 39);
  assert.equal(hardening.transformations.length, 39);
  assert.equal(new Set(hardening.transformations.map((entry) => entry.table)).size, 39);
  assert.deepEqual(
    hardening.transformations.map((entry) => entry.table).slice().sort(),
    [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort(),
  );
  // migrate-only fixture: outbox + watchdog are runtime-created and absent.
  const present = Object.fromEntries(hardening.transformations.map((entry) => [entry.table, entry.present]));
  assert.equal(present.shall_offline_outbox, false);
  assert.equal(present.watchdog_recovery_checkpoints, false);
  for (const name of ISOLATED_RESTORE_HARDENING_TABLES) {
    if (name === 'shall_offline_outbox' || name === 'watchdog_recovery_checkpoints') continue;
    assert.equal(present[name], true, `${name} should be present in the migrate-only fixture`);
  }
  assert.equal(hardening.totals.invariantsChecked, 37);
  assert.equal(hardening.totals.tablesChanged, 7);
  assert.equal(hardening.totals.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.deepEqual(normalizeTransformationCounts(hardening), EXPECTED_ROWS_CHANGED);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1].hardening.totals, hardening.totals);
  assert.equal(receipts[1].hardening.transformations.length, 39);
  assert.equal(report.dataComparison.hardening.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.equal(report.dataComparison.hardening.tablesChanged, 7);

  for (const entry of hardening.transformations) {
    assert.equal(entry.changedCount, entry.changedRows.length, `${entry.table} changedCount = changedRows.length`);
    assert.equal(entry.changedRowDigests.length, entry.changedRows.length, `${entry.table} digest count = changedRows.length`);
    assert.equal(new Set(entry.changedRows).size, entry.changedRows.length, `${entry.table} changed ids unique`);
    assert.equal(new Set(entry.changedRowDigests.map((row) => row.id)).size, entry.changedRowDigests.length);
    if (entry.present) {
      assert.equal(entry.before.rows, entry.after.rows, `${entry.table} row count unchanged`);
      if (entry.changedCount === 0) assert.equal(entry.before.sha256, entry.after.sha256, `${entry.table} sha unchanged with no rows`);
      else assert.notEqual(entry.before.sha256, entry.after.sha256, `${entry.table} table sha must change when rows change`);
    }
  }
  assert.equal(hardening.transformations.find((entry) => entry.table === 'goal_approvals'), undefined,
    'goal_approvals is not a hardening transformation');
  for (const note of ['devicePolicies', 'projectDevices', 'permissionProposals', 'proactiveScanSettings', 'agentHandoffs', 'plugins']) {
    assert.equal(typeof hardening.schemaNotes[note], 'string', `schemaNotes.${note}`);
    assert.ok(hardening.schemaNotes[note].length > 20);
  }

  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);

    const target = {
      devices: rowsFrom(targetDb, 'devices'),
      device_policies: rowsFrom(targetDb, 'device_policies'),
      project_devices: rowsFrom(targetDb, 'project_devices'),
      permission_proposals: rowsFrom(targetDb, 'permission_proposals'),
      proactive_scan_settings: rowsFrom(targetDb, 'proactive_scan_settings'),
      agent_handoffs: rowsFrom(targetDb, 'agent_handoffs'),
      plugins: rowsFrom(targetDb, 'plugins'),
      goal_approvals: rowsFrom(targetDb, 'goal_approvals'),
    };
    const source = fixture.sourceRows;

    // ---- devices (pre-existing rule) ----
    const sourceDevices = byKey(source.devices, 'id');
    const targetDevices = byKey(target.devices, 'id');
    assert.equal(target.devices.length, 4);
    for (const row of target.devices) assert.equal(row.state, 'revoked', `${row.id} revoked`);
    for (const id of ['dev_a', 'dev_b']) {
      assert.equal(targetDevices[id].revoked_at, RESTORE_ISO);
      assertOnlyColumnsChanged(sourceDevices[id], targetDevices[id], ['state', 'revoked_at'], `devices.${id}`);
    }
    for (const id of ['dev_c', 'dev_d']) assert.deepEqual(targetDevices[id], sourceDevices[id]);

    // ---- device_policies: deny sentinels, never [], exec_limits preserved ----
    const sourcePolicies = byKey(source.device_policies, 'device_id');
    const targetPolicies = byKey(target.device_policies, 'device_id');
    assert.equal(target.device_policies.length, 4);
    for (const row of target.device_policies) {
      assert.equal(row.allowed_paths_json, DENY_PATHS, `${row.device_id} deny paths sentinel`);
      assert.equal(row.allowed_providers_json, DENY_PROVIDERS, `${row.device_id} deny providers sentinel`);
      assert.notEqual(row.allowed_paths_json, '[]');
      assert.notEqual(row.allowed_providers_json, '[]');
      assert.equal(row.exec_limits_json, sourcePolicies[row.device_id].exec_limits_json, `${row.device_id} exec limits preserved`);
      assertOnlyColumnsChanged(sourcePolicies[row.device_id], row, ['allowed_paths_json', 'allowed_providers_json'], `device_policies.${row.device_id}`);
    }
    assert.deepEqual(targetPolicies.dev_d, sourcePolicies.dev_d, 'already-hardened row must be unchanged');
    // dev_b previously had [] (unrestricted on source) and MUST now be changed.
    assert.deepEqual(JSON.parse(sourcePolicies.dev_b.allowed_paths_json), []);
    const deviceReport = hardening.transformations.find((entry) => entry.table === 'device_policies');
    assert.deepEqual(deviceReport.changedRows.slice().sort(), ['dev_a', 'dev_b', 'dev_c']);

    // ---- project_devices: permissions '{}' and composite manifest identity ----
    assert.equal(target.project_devices.length, 5);
    for (const row of target.project_devices) assert.equal(row.permissions_json, '{}');
    const sourcePairList = source.project_devices.map((row) => `${row.project_id}\u0000${row.device_id}`).sort();
    const targetPairList = target.project_devices.map((row) => `${row.project_id}\u0000${row.device_id}`).sort();
    assert.deepEqual(targetPairList, sourcePairList, 'project<->device mapping is preserved');
    const sourcePair = Object.fromEntries(source.project_devices.map((row) => [`${row.project_id}\u0000${row.device_id}`, row]));
    const targetPair = Object.fromEntries(target.project_devices.map((row) => [`${row.project_id}\u0000${row.device_id}`, row]));
    for (const key of sourcePairList) {
      assertOnlyColumnsChanged(sourcePair[key], targetPair[key], ['permissions_json'], `project_devices.${key}`);
    }
    const sourceSortedProjectDevices = syntheticRowIds(source.project_devices);
    const expectedProjectDeviceChangedIds = sourceSortedProjectDevices
      .map((json, index) => ({ id: `row:${index}`, row: JSON.parse(json) }))
      .filter((entry) => entry.row.permissions_json !== '{}')
      .map((entry) => entry.id).sort();
    const targetSortedProjectDevices = syntheticRowIds(target.project_devices);
    const targetChangedIds = targetSortedProjectDevices
      .map((json, index) => ({ id: `row:${index}`, row: JSON.parse(json) }))
      .filter((entry) => sourceSortedProjectDevices[Number(entry.id.slice(4))]
        && JSON.parse(sourceSortedProjectDevices[Number(entry.id.slice(4))]).permissions_json !== '{}')
      .map((entry) => entry.id).sort();
    assert.deepEqual(expectedProjectDeviceChangedIds, ['row:0', 'row:2', 'row:3']);
    assert.deepEqual(targetChangedIds, ['row:0', 'row:2', 'row:3']);
    const projectDeviceReport = hardening.transformations.find((entry) => entry.table === 'project_devices');
    assert.deepEqual(projectDeviceReport.changedRows.slice().sort(), ['row:0', 'row:2', 'row:3']);
    assert.deepEqual(projectDeviceReport.columns, ['permissions_json']);

    // ---- permission_proposals ----
    const sourceProposals = byKey(source.permission_proposals, 'id');
    const targetProposals = byKey(target.permission_proposals, 'id');
    assert.equal(target.permission_proposals.length, 5);
    for (const id of [fixture.pendingValid.id, fixture.pendingExpired.id, fixture.approved.id]) {
      const before = sourceProposals[id];
      const after = targetProposals[id];
      assert.equal(after.state, 'rejected', `${id} -> rejected`);
      assert.equal(after.consumed_at, null, `${id} stays unconsumed`);
      assertOnlyColumnsChanged(before, after, ['state', 'decided_at', 'decided_by', 'decision_note'], `permission_proposals.${id}`);
      assert.match(after.decision_note, /pending owner reconciliation/, `${id} note records reason`);
    }
    for (const id of [fixture.pendingValid.id, fixture.pendingExpired.id]) {
      assert.equal(targetProposals[id].decided_at, RESTORE_ISO);
      assert.equal(targetProposals[id].decided_by, 'isolated-restore');
      assert.equal(targetProposals[id].decision_note, HARDENING_REASON);
    }
    assert.equal(targetProposals[fixture.approved.id].decided_at, sourceProposals[fixture.approved.id].decided_at);
    assert.equal(targetProposals[fixture.approved.id].decided_by, 'u1', 'existing decision actor survives via COALESCE');
    assert.match(targetProposals[fixture.approved.id].decision_note, /SYNTHETIC_W683_APPROVED_NOTE/);
    assert.match(targetProposals[fixture.approved.id].decision_note, /pending owner reconciliation$/);
    assert.deepEqual(targetProposals[fixture.consumed.id], sourceProposals[fixture.consumed.id], 'consumed history byte-identical');
    assert.deepEqual(targetProposals[fixture.rejected.id], sourceProposals[fixture.rejected.id], 'rejected history byte-identical');
    assert.ok(targetProposals[fixture.consumed.id].consumed_at);
    assert.equal(targetProposals[fixture.consumed.id].state, 'approved');
    const proposalReport = hardening.transformations.find((entry) => entry.table === 'permission_proposals');
    assert.deepEqual(proposalReport.changedRows.slice().sort(),
      [fixture.pendingValid.id, fixture.pendingExpired.id, fixture.approved.id].sort());
    const permissionEventsBefore = stableSnapshotFromPath(fixture.dbPath).permission_events;
    const permissionEventsAfter = rowsFrom(targetDb, 'permission_events').map((row) => JSON.stringify({ ...row })).sort();
    assert.deepEqual(permissionEventsAfter, permissionEventsBefore, 'manual-proposal history/event evidence preserved');

    // ---- proactive_scan_settings ----
    assert.equal(target.proactive_scan_settings.length, 1);
    assert.equal(target.proactive_scan_settings[0].enabled, 0);
    assert.equal(target.proactive_scan_settings[0].interval_ms, 45000);
    assert.equal(target.proactive_scan_settings[0].updated_at, RESTORE_ISO);
    assertOnlyColumnsChanged(source.proactive_scan_settings[0], target.proactive_scan_settings[0],
      ['enabled', 'updated_at'], 'proactive_scan_settings.default');

    // ---- agent_handoffs ----
    const sourceHandoffs = byKey(source.agent_handoffs, 'id');
    const targetHandoffs = byKey(target.agent_handoffs, 'id');
    assert.equal(target.agent_handoffs.length, 3);
    assert.equal(targetHandoffs.ho_ready.status, 'cancelled');
    assert.equal(targetHandoffs.ho_ready.updated_at, RESTORE_ISO);
    assert.match(targetHandoffs.ho_ready.task_package_json, /ho_ready/);
    assertOnlyColumnsChanged(sourceHandoffs.ho_ready, targetHandoffs.ho_ready, ['status', 'updated_at'], 'agent_handoffs.ho_ready');
    assert.deepEqual(targetHandoffs.ho_imported, sourceHandoffs.ho_imported, 'imported result history preserved');
    assert.deepEqual(targetHandoffs.ho_cancelled, sourceHandoffs.ho_cancelled);
    assert.equal(targetHandoffs.ho_imported.result_text, 'synthetic imported result text');
    assert.equal(hardening.transformations.find((entry) => entry.table === 'agent_handoffs').changedCount, 1);

    // ---- plugins ----
    const sourcePlugins = byKey(source.plugins, 'id');
    const targetPlugins = byKey(target.plugins, 'id');
    assert.equal(target.plugins.length, 5);
    for (const id of ['audit-enabled', 'audit-suspended', 'audit-weird']) {
      assert.equal(targetPlugins[id].enabled, 0, `${id} enabled=0`);
      assert.equal(targetPlugins[id].updated_at, RESTORE_ISO, `${id} updated_at`);
      assertOnlyColumnsChanged(sourcePlugins[id], targetPlugins[id], ['enabled', 'state', 'updated_at'], `plugins.${id}`);
    }
    assert.equal(targetPlugins['audit-enabled'].state, 'disabled');
    assert.equal(targetPlugins['audit-suspended'].state, 'suspended', 'suspended state preserved');
    assert.equal(targetPlugins['audit-weird'].state, 'installed', 'installed state preserved when only enabled=1');
    for (const id of ['audit-disabled', 'audit-installed']) {
      assert.deepEqual(targetPlugins[id], sourcePlugins[id], `${id} row untouched`);
    }
    for (const id of fixture.pluginIds) {
      assert.equal(targetPlugins[id].manifest_json, sourcePlugins[id].manifest_json, `${id} manifest preserved`);
      assert.equal(targetPlugins[id].config_json, sourcePlugins[id].config_json, `${id} config preserved`);
      assert.equal(targetPlugins[id].permissions_json, sourcePlugins[id].permissions_json, `${id} permissions preserved`);
    }
    assert.equal(targetPlugins['audit-enabled'].state === 'disabled' && targetPlugins['audit-enabled'].enabled === 0, true);
    assert.deepEqual(hardening.transformations.find((entry) => entry.table === 'plugins').changedRows.slice().sort(),
      ['audit-enabled', 'audit-suspended', 'audit-weird']);
    assert.deepEqual(
      rowsFrom(targetDb, 'plugin_versions').map((row) => JSON.stringify({ ...row })).sort(),
      rowsFromPath(fixture.dbPath, 'plugin_versions').map((row) => JSON.stringify({ ...row })).sort(),
      'plugin_versions history preserved',
    );
    assert.deepEqual(
      rowsFrom(targetDb, 'plugin_events').map((row) => JSON.stringify({ ...row })).sort(),
      rowsFromPath(fixture.dbPath, 'plugin_events').map((row) => JSON.stringify({ ...row })).sort(),
      'plugin_events history preserved',
    );

    // ---- goal_approvals append-only, untouched ----
    assert.deepEqual(sortById(target.goal_approvals), fixture.sourceGoalApprovals);
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals'",
    ).get().c, 2, 'append-only triggers remain installed');

    // ---- all-table collateral check ----
    const targetAll = stableSnapshot(targetDb);
    assert.deepEqual(Object.keys(targetAll).sort(), Object.keys(fixture.sourceAll).sort(), 'table set unchanged');
    const hardeningSet = new Set(ISOLATED_RESTORE_HARDENING_TABLES);
    const excludedSet = new Set(EXCLUDED_TABLE_ROWS);
    const changedComparable = [];
    for (const name of Object.keys(fixture.sourceAll).sort()) {
      if (excludedSet.has(name)) continue;
      if (JSON.stringify(targetAll[name]) !== JSON.stringify(fixture.sourceAll[name])) changedComparable.push(name);
    }
    assert.deepEqual(changedComparable, CHANGED_TABLES.slice().sort(),
      'only the documented hardening tables differ after excluding row-excluded tables');
    for (const name of ISOLATED_RESTORE_HARDENING_TABLES) {
      if (CHANGED_TABLES.includes(name)) continue;
      if (!fixture.sourceAll[name]) continue;
      assert.deepEqual(targetAll[name], fixture.sourceAll[name], `hardening table ${name} has no changes in this fixture`);
    }
    for (const name of changedComparable) assert.equal(hardeningSet.has(name), true, `${name} is in the policy`);

    // ---- real services on the READ-ONLY restored target ----
    const permissions = new PermissionService(targetDb, { now: () => new Date(EVAL_NOW) });
    for (const id of [fixture.pendingValid.id, fixture.pendingExpired.id, fixture.approved.id]) {
      assert.equal(permissions.getProposal(id).state, 'rejected', `PermissionService sees ${id} rejected`);
      assert.equal(permissions.getProposal(id).active, false);
    }
    assert.equal(permissions.getProposal(fixture.consumed.id).state, 'consumed');
    assert.equal(permissions.getProposal(fixture.rejected.id).state, 'rejected');
    assert.equal(permissions.listProposals({ projectId: 'p1', state: 'pending' }).length, 0,
      'no pending proposal is returned after restore');
    assert.throws(
      () => permissions.claimManualProposal({
        id: fixture.approved.id, promptId: null, userId: 'u1', projectId: 'p1',
      }), /Manual approval is rejected/);
    assert.throws(
      () => permissions.decideProposal(fixture.approved.id, { userId: 'u1', decision: 'approve_once' }),
      /proposal is rejected/);

    const deviceService = new DeviceService(targetDb);
    for (const id of ['dev_a', 'dev_b', 'dev_c', 'dev_d']) {
      const denied = deviceService.checkLocalPolicy({ deviceId: id, repoPath: '/synthetic/anything', provider: 'any-provider' });
      assert.equal(denied.allowed, false, `${id} denied on restored target`);
      assert.match(denied.reason, /revoked/);
    }

    const pluginService = new PluginService(targetDb);
    const restoredPlugins = pluginService.list();
    assert.equal(restoredPlugins.length, 5);
    for (const id of ['audit-enabled', 'audit-suspended', 'audit-weird']) {
      assert.equal(pluginService.get(id).enabled, false);
      assert.throws(
        () => pluginService.assertPermission(id, 'project:read', { projectId: 'p1' }),
        /plugin is not enabled/, `${id} permission denied after restore`);
    }

    const handoffs = new HandoffService(targetDb);
    assert.equal(handoffs.list('p1').length, 3);
    const handoffSummary = handoffs.summary('p1');
    assert.equal(handoffSummary.total, 3);
    assert.deepEqual(handoffSummary.counts, { ready: 0, imported: 1, cancelled: 2 });
    assert.equal(handoffs.get('ho_ready', 'p1').status, 'cancelled');
    assert.throws(
      () => handoffs.importResult('ho_ready', { projectId: 'p1', resultText: 'late synthetic result' }),
      /cannot import a cancelled handoff/);
    assert.throws(
      () => handoffs.cancel('ho_ready', 'p1'),
      /cannot cancel a handoff in status cancelled/);

    const goals = new GoalService(targetDb, { now: () => new Date(RESTORE_ISO) });
    assert.equal(goals.get({ goalId: fixture.goalId, actorId: 'u1' }).state, 'paused',
      'restored approved goal stays paused (goal rule) despite the immutable approval row');

    // The app boot predicate (app.js: saved row ? Boolean(saved.enabled) :
    // default interval > 0) evaluates to false for the restored, hardened row.
    const savedSchedule = targetDb.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get();
    assert.equal(Boolean(savedSchedule.enabled), false);
    const effectiveInterval = savedSchedule?.interval_ms ?? 300000;
    assert.equal(savedSchedule ? Boolean(savedSchedule.enabled) : Number(effectiveInterval) > 0, false);

    assert.deepEqual(stableSnapshot(targetDb), targetAll, 'read-only service probes mutated nothing');
  } finally {
    targetDb.close();
  }

  // ---- writable COPY: after owner un-revokes the device, the deny sentinels
  // STILL refuse the old (and arbitrary) path/provider; [] would have allowed.
  const probePath = join(fixture.root, 'authority-probe.sqlite');
  cpSync(targetDbPath, probePath);
  const probeDb = new DatabaseSync(probePath);
  try {
    assert.throws(
      () => probeDb.prepare("UPDATE goal_approvals SET decision = 'approved' WHERE goal_id = ?").run(fixture.goalId),
      /append-only/, 'goal_approvals schema trigger still aborts mutation on a writable copy',
    );
    probeDb.prepare("UPDATE devices SET state='online', revoked_at=NULL WHERE id IN ('dev_a','dev_b')").run();
    const probeDevices = new DeviceService(probeDb);
    for (const [deviceId, repoPath, provider] of [
      ['dev_a', '/synthetic/old/a', null],
      ['dev_a', '/synthetic/old/a-child/file.txt', null],
      ['dev_a', '/synthetic/old/a', 'provider-a'],
      ['dev_a', '/synthetic/anywhere/else', 'provider-any'],
      ['dev_b', '/synthetic/unrestricted/anything', 'unrestricted-provider'],
    ]) {
      const decision = probeDevices.checkLocalPolicy({ deviceId, repoPath, provider });
      assert.equal(decision.allowed, false, `${deviceId} must deny ${repoPath ?? '-'} / ${provider ?? '-'}`);
    }
    const devAPath = probeDevices.checkLocalPolicy({ deviceId: 'dev_a', repoPath: '/synthetic/old/a' });
    assert.match(devAPath.reason, /path outside authorized scope/);
    const devAProvider = probeDevices.checkLocalPolicy({ deviceId: 'dev_a', provider: 'provider-a' });
    assert.match(devAProvider.reason, /provider not permitted/);
    const devBPath = probeDevices.checkLocalPolicy({ deviceId: 'dev_b', repoPath: '/synthetic/unrestricted/anything' });
    assert.match(devBPath.reason, /path outside authorized scope/);

    // Owner explicitly re-enables a restored disabled plugin: possible, with
    // acknowledgement, and only then does the capability pass.
    const probePlugins = new PluginService(probeDb);
    assert.throws(() => probePlugins.enable('audit-enabled'), /acknowledgement/);
    const reenabled = probePlugins.enable('audit-enabled', { acknowledgePermissions: true });
    assert.equal(reenabled.enabled, true);
    assert.equal(reenabled.state, 'enabled');
    assert.equal(probePlugins.assertPermission('audit-enabled', 'project:read', { projectId: 'p1' }), true);
  } finally {
    probeDb.close();
  }

  // ---- audit chain, manifests and report bindings ----
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w683-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w683-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  assert.deepEqual(sourceAfter.data.tables, sourceBefore.data.tables, 'live source rows unchanged by restore');
  const sourceTables = new Map(sourceBefore.data.tables.map((table) => [table.name, table]));
  const targetTables = new Map(targetAfter.data.tables.map((table) => [table.name, table]));

  // Independently recompute EVERY changed row from the manifests and compare
  // to the hardening report (ids + before/after sha256/bytes).
  for (const entry of hardening.transformations) {
    const sourceRowMap = new Map((sourceTables.get(entry.table)?.rows ?? []).map((row) => [row.id, row]));
    const targetRowMap = new Map((targetTables.get(entry.table)?.rows ?? []).map((row) => [row.id, row]));
    const recomputed = [];
    for (const id of new Set([...sourceRowMap.keys(), ...targetRowMap.keys()])) {
      const a = sourceRowMap.get(id);
      const b = targetRowMap.get(id);
      if (a && b && a.sha256 === b.sha256 && a.bytes === b.bytes) continue;
      recomputed.push(id);
    }
    recomputed.sort();
    assert.deepEqual(recomputed, entry.changedRows.slice().sort(), `${entry.table} manifest-diff = report changedRows`);
    const digestById = new Map(entry.changedRowDigests.map((row) => [row.id, row]));
    for (const id of recomputed) {
      const claim = digestById.get(id);
      const a = sourceRowMap.get(id);
      const b = targetRowMap.get(id);
      assert.ok(claim && a && b, `${entry.table} ${id} claim exists in both manifests`);
      assert.equal(claim.beforeSha256, a.sha256, `${entry.table} ${id} beforeSha256`);
      assert.equal(claim.beforeBytes, a.bytes, `${entry.table} ${id} beforeBytes`);
      assert.equal(claim.afterSha256, b.sha256, `${entry.table} ${id} afterSha256`);
      assert.equal(claim.afterBytes, b.bytes, `${entry.table} ${id} afterBytes`);
    }
  }
  // Composite-ID digest claims point at the right source/target rows.
  const projectDeviceReport = hardening.transformations.find((entry) => entry.table === 'project_devices');
  for (const claim of projectDeviceReport.changedRowDigests) {
    const index = Number(claim.id.slice('row:'.length));
    const sourceJson = syntheticRowIds(fixture.sourceRows.project_devices)[index];
    const targetJson = syntheticRowIds(rowsFromPath(targetDbPath, 'project_devices'))[index];
    assert.equal(claim.beforeSha256, createHash('sha256').update(sourceJson).digest('hex'), `${claim.id} source JSON sha`);
    assert.equal(claim.afterSha256, createHash('sha256').update(targetJson).digest('hex'), `${claim.id} target JSON sha`);
    assert.equal(claim.beforeBytes, Buffer.byteLength(sourceJson, 'utf8'));
    assert.equal(claim.afterBytes, Buffer.byteLength(targetJson, 'utf8'));
  }

  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  assert.deepEqual(hardeningCheck.problems, []);
  assert.equal(hardeningCheck.hardening.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.deepEqual(hardeningCheck.hardening.transformations.map((entry) => entry.table).sort(), CHANGED_TABLES.slice().sort());

  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter,
    targetBefore: {
      profile: { profileId: 'w683-target', path: realpathSync(targetDir) }, isolated: true,
      files: [], data: { tables: [] },
    },
    targetAfter,
    sourceProfileId: 'w683-source', targetProfileId: 'w683-target',
    planId: 'w683-v10-r02-w581-f4-remain-independent-audit',
    expectedSchema: expectedSchema(), targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approvals_pending_owner_reconciliation']);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 1);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, [fixture.goalId]);
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.runtimeManifest.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.deepEqual(evaluation.input.hardening.transformations.map((entry) => entry.table).sort(), CHANGED_TABLES.slice().sort());

  // W581-F2 boundary untouched: report runtime seal is still unkeyed sha256
  // canonical-json and has no signature field.
  assert.ok(report.runtimeManifest?.seal, 'runtime manifest seal exists');
  assert.equal(report.runtimeManifest.seal.algorithm, 'sha256');
  assert.equal(report.runtimeManifest.seal.canonicalization, 'canonicalJson');
  assert.equal(Object.hasOwn(report.runtimeManifest.seal, 'signature'), false);
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
});

test('W581-F4 remainder independent audit: new rules fail closed on SQL abort, invariant re-open and row-count change; post-seal and report tamper are detected; W581-F3 value refusal still applies in a new table', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createAuditFixture(t);
  const cleanArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE }).ok, true);

  function withLiveDb(fn) {
    const db = new DatabaseSync(fixture.dbPath);
    try { fn(db); } finally { db.close(); }
  }
  function attemptRestore(archivePath, targetName) {
    const targetDir = join(fixture.root, targetName);
    let error = null;
    try {
      restoreFullDatabaseBackup({
        archivePath, passphrase: PASSPHRASE, targetDir,
        liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
      });
    } catch (caught) { error = caught; }
    return { targetDir, error };
  }

  // 1) SQL abort on a NEW rule (permission_proposals hardening UPDATE).
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w683_abort_proposal_hardening
      BEFORE UPDATE ON permission_proposals
      WHEN NEW.state = 'rejected' AND OLD.state IN ('pending','approved') AND OLD.consumed_at IS NULL
      BEGIN SELECT RAISE(ABORT, 'W683 synthetic proposal refusal'); END;`);
  });
  const abortArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: abortArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const sqlFailure = attemptRestore(abortArchive.archivePath, 'sql-abort-target');
  assert.ok(sqlFailure.error, 'SQL abort must throw');
  assert.equal(sqlFailure.error.code, E.HARDENING_FAILED);
  assert.match(sqlFailure.error.message, /restored target hardening failed and was rolled back/);
  assert.match(sqlFailure.error.message, /W683 synthetic proposal refusal/);
  assert.equal(existsSync(sqlFailure.targetDir), false, 'aborted target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w683_abort_proposal_hardening;'); });

  // 2) Invariant failure: AFTER UPDATE re-enables/re-enables state on plugins.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w683_reopen_plugins
      AFTER UPDATE OF enabled ON plugins
      WHEN NEW.enabled = 0
      BEGIN UPDATE plugins SET enabled = 1, state = 'enabled' WHERE id = NEW.id; END;`);
  });
  const invariantArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: invariantArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const invariantFailure = attemptRestore(invariantArchive.archivePath, 'invariant-failure-target');
  assert.ok(invariantFailure.error, 'non-zero invariant must throw');
  assert.equal(invariantFailure.error.code, E.HARDENING_FAILED);
  assert.match(invariantFailure.error.message, /plugins left \d+ active\/unsafe row\(s\)/);
  assert.equal(existsSync(invariantFailure.targetDir), false, 'invariant-failed target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w683_reopen_plugins;'); });

  // 3) Row-count change: an AFTER UPDATE trigger adds a row during hardening.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w683_clone_handoff
      AFTER UPDATE OF status ON agent_handoffs
      WHEN NEW.status = 'cancelled' AND OLD.status = 'ready'
      BEGIN INSERT INTO agent_handoffs(id, project_id, agent_key, status, task_package_json, created_at, updated_at)
        VALUES ('ho_w683_cloned', OLD.project_id, OLD.agent_key, 'ready', OLD.task_package_json, OLD.created_at, OLD.updated_at); END;`);
  });
  const countArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: countArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const countFailure = attemptRestore(countArchive.archivePath, 'row-count-failure-target');
  assert.ok(countFailure.error, 'row-count change must throw');
  assert.equal(countFailure.error.code, E.HARDENING_FAILED);
  assert.match(countFailure.error.message, /agent_handoffs changed the row count/);
  assert.equal(existsSync(countFailure.targetDir), false, 'row-count-failed target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w683_clone_handoff;'); });

  // 4) Clean restore after the triggers are gone.
  const targetDir = join(fixture.root, 'clean-target');
  const restored = restoreFullDatabaseBackup({
    archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  const report = readReport(targetDir);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.equal(report.hardening.totals.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(Object.hasOwn(report.runtimeManifest.seal, 'signature'), false, 'W581-F2 seal remains unkeyed');

  // 5) Post-seal DB tamper: re-grant a path in device_policies / re-enable a
  // plugin. The audit chain is untouched (it hashes the report, not the DB) but
  // the authoritative runtime manifest must detect the DB change.
  for (const [name, dbName, sql] of [
    ['tamper-device-policy', 'tamper-device-policy.sqlite',
      "UPDATE device_policies SET allowed_paths_json='[\"/synthetic/old/a\"]', allowed_providers_json='[\"provider-a\"]' WHERE device_id='dev_a'"],
    ['tamper-plugin', 'tamper-plugin.sqlite',
      "UPDATE plugins SET enabled=1, state='enabled' WHERE id='audit-enabled'"],
  ]) {
    const tamperDir = join(fixture.root, name);
    cpSync(targetDir, tamperDir, { recursive: true });
    const tamperDb = new DatabaseSync(join(tamperDir, 'shall-control-center.db'));
    try { tamperDb.exec(sql); } finally { tamperDb.close(); }
    assert.throws(() => verifyRestoreRuntimeManifest({ targetDir: tamperDir }),
      (error) => error.code === E.RUNTIME_MANIFEST_TAMPERED, `${name} must be detected as runtime-manifest tamper`);
    assert.equal(verifyRestoreAuditChain({ targetDir: tamperDir }).ok, true);
    assert.ok(existsSync(join(tamperDir, 'restore-audit', 'recovery-report.json')));
  }

  // 6) Report tamper: changing the new rowsChanged total breaks the hash-bound
  // report seal and audit chain.
  const reportTamperDir = join(fixture.root, 'tamper-report');
  cpSync(targetDir, reportTamperDir, { recursive: true });
  const reportPath = join(reportTamperDir, 'restore-audit', 'recovery-report.json');
  const edited = JSON.parse(readFileSync(reportPath, 'utf8'));
  edited.hardening.totals.rowsChanged -= 1;
  writeFileSync(reportPath, JSON.stringify(edited, null, 2));
  assert.throws(() => verifyRestoreRuntimeManifest({ targetDir: reportTamperDir }),
    (error) => error.code === E.AUDIT_TAMPERED, 'edited report totals break runtime manifest');
  assert.throws(() => verifyRestoreAuditChain({ targetDir: reportTamperDir }),
    (error) => error.code === E.AUDIT_TAMPERED, 'edited report totals break audit chain');

  // 7) Hidden-change forgery: drop the project_devices transformation from a
  // copy of the report and adjust its total. The independent hardening verifier
  // must still reject the unreported manifest diff.
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w683-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w683-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const forged = structuredClone(report);
  const dropped = forged.hardening.transformations.find((entry) => entry.table === 'project_devices');
  assert.ok(dropped && dropped.changedCount === 3);
  forged.hardening.transformations = forged.hardening.transformations.filter((entry) => entry.table !== 'project_devices');
  forged.hardening.totals.rowsChanged -= dropped.changedCount;
  forged.hardening.totals.tablesChanged -= 1;
  const forgedCheck = verifyServiceRestoreHardening(forged, { sourceBefore, targetAfter });
  assert.equal(forgedCheck.ok, false, 'a report hiding project_devices changes must be rejected');
  assert.ok(forgedCheck.problems.includes('restore_hardening_changed_rows_mismatch:project_devices'),
    JSON.stringify(forgedCheck.problems));

  // 8) W581-F3 boundary: a credential-shaped JSON value in a newly hardened
  // table (plugins.config_json) is refused fail-closed before any target is
  // published; the matched value is not echoed.
  const secretValue = ['W683', '_JSON_VALUE_SCAN_', '0'.repeat(30)].join('');
  let previousConfig = null;
  withLiveDb((db) => {
    previousConfig = db.prepare("SELECT config_json FROM plugins WHERE id='audit-enabled'").get().config_json;
    db.prepare("UPDATE plugins SET config_json = ? WHERE id = 'audit-enabled'")
      .run(JSON.stringify({ api_key: secretValue }));
  });
  const secretArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: secretArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const secretTarget = join(fixture.root, 'secret-refused-target');
  let secretError = null;
  try {
    restoreFullDatabaseBackup({
      archivePath: secretArchive.archivePath, passphrase: PASSPHRASE, targetDir: secretTarget,
      liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
    });
  } catch (error) { secretError = error; }
  assert.ok(secretError, 'credential-shaped value in plugins.config_json must refuse the restore');
  assert.equal(secretError.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(secretError.message, /plugins\.config_json/);
  assert.match(secretError.message, /\$\.api_key/);
  assert.equal(secretError.message.includes(secretValue), false, 'refusal does not echo the matched value');
  assert.equal(JSON.stringify(secretError.details ?? {}).includes(secretValue), false,
    'structured refusal details do not echo the matched value');
  assert.equal(existsSync(secretTarget), false, 'credential refusal publishes no target');

  // Remove only the probe; the same fixture must restore again cleanly.
  withLiveDb((db) => {
    db.prepare("UPDATE plugins SET config_json = ? WHERE id = 'audit-enabled'").run(previousConfig ?? '{}');
  });
  const retryTarget = join(fixture.root, 'clean-retry-target');
  const retry = restoreFullDatabaseBackup({
    archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE, targetDir: retryTarget,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(retry.ok, true);
  assert.equal(readReport(retryTarget).hardening.totals.rowsChanged, EXPECTED_TOTAL_CHANGED);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: retryTarget, passphrase: PASSPHRASE }).ok, true);
});
