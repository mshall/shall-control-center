// V10 R02 / W581-F4 — remaining authority/claim/automation state hardening.
//
// Targeted, keychain-free only. Synthetic temp SQLite fixtures and synthetic
// values only; no Keychain/SecureStore/credential module, real account/device,
// network, deployment or full test suite is used.
//
// Coverage added on top of the w659 preview_sessions slice:
//   - device_policies: old path/provider grants -> never-matching deny sentinels
//     (NOT [] — DeviceService treats an empty list as unrestricted);
//   - project_devices: permissions_json cleared while the row mapping stays;
//     composite-PK manifest-compatible synthetic changed-row ids are used;
//   - goal_approvals: NOT policy — it is append-only by schema triggers
//     (BEFORE UPDATE/DELETE abort), so it is immutable decision history. The
//     test proves the triggers survive and every approval row (approved,
//     rejected, terminal-goal, old-revision) is unchanged by restore;
//   - permission_proposals: pending + approved-unconsumed become rejected;
//     consumed/rejected history stays;
//   - proactive_scan_settings: a PRESENT restored scheduler flag is disabled;
//     the ABSENT-row case is closed at boot (W683-F1 follow-up: app.js arms
//     only for an explicit enabled=1 row, never for an absent row);
//   - agent_handoffs: ready manual handoffs cancelled, terminal history stays;
//   - plugins: enabled plugins disabled, installed/disabled/suspended untouched.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { RESTORE_DRILL_HARDENING_TABLES } from '../../../packages/shall-product/src/restoreDrill.js';
import {
  EXCLUDED_TABLE_ROWS,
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
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
import { GoalService } from '../../../packages/shall-product/src/goals.js';
import { PermissionService } from '../../../packages/shall-product/src/permissions.js';
import { DeviceService } from '../../../packages/shall-device/src/index.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w680-remaining-hardening-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const DENY_PATHS = '["/__shall-isolated-restore-denied__"]';
const DENY_PROVIDERS = '["shall-isolated-restore-denied-provider"]';

const NEW_POLICY_TABLES = Object.freeze([
  'device_policies', 'project_devices', 'permission_proposals',
  'proactive_scan_settings', 'agent_handoffs', 'plugins',
]);
const ROW_TABLES = Object.freeze([
  'devices', 'device_policies', 'project_devices', 'goal_approvals', 'permission_proposals',
  'proactive_scan_settings', 'agent_handoffs', 'plugins', 'goals', 'goal_revisions',
]);

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W680 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w680 attachment\n') },
]);

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function snapshotTables(db, tables = ROW_TABLES) {
  const out = {};
  for (const table of tables) {
    out[table] = db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }))
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0));
  }
  return out;
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function goalInput(title, overrides = {}) {
  return {
    actorId: 'u1', workspaceId: 'w1', projectId: 'p1',
    title, objective: 'Synthetic W581-F4 remaining hardening objective',
    acceptanceCriteria: [{ id: 'crit_1', text: 'approval is re-required after restore', weight: 1 }],
    scope: ['synthetic scope'], exclusions: ['synthetic exclusions'], priority: 'high',
    budget: { limitUsd: 10 }, deadlineAt: '2026-12-31T00:00:00.000Z',
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['resume'] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
    ...overrides,
  };
}

function createFixture(t, { withProactiveScanSettings = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w680-f4-remaining-hardening-'));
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

  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w680', 'Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p1', 'w1', 'Synthetic W680 Project', 'existing', 'active');
    // Excluded identity/session rows: confirms the existing exclusion boundary.
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)').run('s1', 'u1', '2030-01-01T00:00:00.000Z');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w680', 'u1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('mem_w680', 'acc_w680', 'o1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)')
      .run('mem_w680', 'org_owner', AT);

    // Two live devices + their old policy grants and project-device permissions.
    for (const [id, name] of [['dev_w680_a', 'Synthetic Device A'], ['dev_w680_b', 'Synthetic Device B']]) {
      db.prepare('INSERT INTO devices(id,user_id,name,state,enrolled_at) VALUES (?,?,?,?,?)')
        .run(id, 'u1', name, 'online', AT);
      db.prepare('INSERT INTO device_policies(device_id,allowed_paths_json,allowed_providers_json,exec_limits_json) VALUES (?,?,?,?)')
        .run(id, JSON.stringify([`/synthetic/old-path-${id}`]), JSON.stringify([`provider-${id}`]), '{"maxConcurrent":2}');
      db.prepare('INSERT INTO project_devices(project_id,device_id,permissions_json) VALUES (?,?,?)')
        .run('p1', id, JSON.stringify({ preview: true, execute: true, device: id }));
    }

    // Plugin rows: enabled / installed / disabled / suspended, plus an
    // enabled+suspended row to exercise the state CASE branch.
    const pluginRows = [
      ['plg_enabled', 1, 'enabled'],
      ['plg_installed', 0, 'installed'],
      ['plg_disabled', 0, 'disabled'],
      ['plg_suspended', 0, 'suspended'],
      ['plg_suspended_enabled', 1, 'suspended'],
    ];
    for (const [id, enabled, state] of pluginRows) {
      db.prepare(`INSERT INTO plugins(id,name,type,installed_version,enabled,state,manifest_json,config_json,permissions_json)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(id, `Synthetic ${id}`, 'synthetic', '1.0.0', enabled, state,
          JSON.stringify({ id, synthetic: true }), JSON.stringify({ marker: id }), '["synthetic:read"]');
    }

    // Proactive scanner preference: restored enabled=1 would re-arm at boot.
    // The absent-row fixture (W683-F1 follow-up test) skips this insert entirely.
    if (withProactiveScanSettings) {
      db.prepare("INSERT INTO proactive_scan_settings(id,enabled,interval_ms,updated_at) VALUES ('default',1,60000,?)").run(AT);
    }

    // Manual agent handoff rows: ready (cancelled by hardening), imported and
    // cancelled (history preserved).
    for (const [id, status, resultText, importedAt] of [
      ['ah_ready', 'ready', null, null],
      ['ah_imported', 'imported', 'synthetic prior result text', AT],
      ['ah_cancelled', 'cancelled', null, null],
    ]) {
      db.prepare(`INSERT INTO agent_handoffs(id,project_id,agent_key,status,task_package_json,result_text,created_at,updated_at,imported_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(id, 'p1', 'synthetic-provider', status, JSON.stringify({ format: 'shall-handoff-v1', task: `synthetic ${id}` }),
          resultText, AT, AT, importedAt);
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  ensureAccountSecurityState(db, { accountId: 'acc_w680', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w680', actor: 'owner:u1', at: T_GRANT });

  // Goals: one live goal with an approved current-revision resume approval,
  // one rejected approval, one terminal-goal approval, and one old-revision
  // approval. Only the first may be invalidated by restore.
  const goals = new GoalService(db, { now: () => AT });
  const gated = goals.create(goalInput('Synthetic gated goal'));
  goals.activate({ goalId: gated.id, actorId: 'u1' });
  goals.pause({ goalId: gated.id, actorId: 'u1' });
  goals.approve({ goalId: gated.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W680_PRIOR_APPROVAL_NOTE' });

  const rejectedGoal = goals.create(goalInput('Synthetic rejected-approval goal'));
  goals.activate({ goalId: rejectedGoal.id, actorId: 'u1' });
  goals.pause({ goalId: rejectedGoal.id, actorId: 'u1' });
  goals.approve({ goalId: rejectedGoal.id, actorId: 'u1', scope: 'resume', decision: 'rejected', note: 'SYNTH_W680_REJECTED' });

  const terminalGoal = goals.create(goalInput('Synthetic terminal-goal approval'));
  goals.activate({ goalId: terminalGoal.id, actorId: 'u1' });
  goals.pause({ goalId: terminalGoal.id, actorId: 'u1' });
  goals.approve({ goalId: terminalGoal.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W680_TERMINAL' });
  // Mimic a completed goal without driving all completion gates; its approval
  // is terminal history and must not be detached.
  db.prepare("UPDATE goals SET state = 'completed' WHERE id = ?").run(terminalGoal.id);

  const oldRevisionGoal = goals.create(goalInput('Synthetic old-revision approval'));
  goals.activate({ goalId: oldRevisionGoal.id, actorId: 'u1' });
  goals.pause({ goalId: oldRevisionGoal.id, actorId: 'u1' });
  goals.approve({ goalId: oldRevisionGoal.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W680_OLD_REVISION' });
  goals.revise({ goalId: oldRevisionGoal.id, actorId: 'u1', expectedRevision: 1, changes: { title: 'Synthetic old-revision approval (revised)' } });

  // Permission proposals: pending, approved unconsumed, approved consumed, rejected.
  const permissions = new PermissionService(db, { now: () => new Date(AT) });
  const pending = permissions.createProposal({ userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'pending' } });
  const approved = permissions.createProposal({ userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'approved' } });
  permissions.decideProposal(approved.id, { userId: 'u1', decision: 'approve_once', note: 'synthetic owner approve once' });
  const consumed = permissions.createProposal({ userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'consumed' } });
  permissions.decideProposal(consumed.id, { userId: 'u1', decision: 'approve_once', note: 'synthetic consumed' });
  permissions.claimManualProposal({ id: consumed.id, promptId: null, userId: 'u1', projectId: 'p1' });
  const rejected = permissions.createProposal({ userId: 'u1', projectId: 'p1', requestedMode: 'execute', payload: { synthetic: 'rejected' } });
  permissions.decideProposal(rejected.id, { userId: 'u1', decision: 'reject', note: 'synthetic rejected' });

  const approvalRows = db.prepare('SELECT id, goal_id, decision, revision_hash FROM goal_approvals ORDER BY rowid').all();
  const approvalByGoal = new Map(approvalRows.map((row) => [row.goal_id, row]));
  assert.equal(approvalByGoal.get(gated.id).decision, 'approved');
  assert.equal(approvalByGoal.get(rejectedGoal.id).decision, 'rejected');
  assert.equal(approvalByGoal.get(terminalGoal.id).decision, 'approved');
  assert.equal(approvalByGoal.get(oldRevisionGoal.id).decision, 'approved');

  const sourceRows = snapshotTables(db);
  const sourceAllTables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name).filter((name) => name !== 'schema_migrations');
  const sourceAll = {};
  for (const name of sourceAllTables) sourceAll[name] = db.prepare(`SELECT * FROM "${name}"`).all().map((row) => ({ ...row }));
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return {
    root, live, outDir, dbPath, sourceRows, sourceAll, sourceAllTables,
    gated, rejectedGoal, terminalGoal, oldRevisionGoal, approvalByGoal,
    pending, approved, consumed, rejected,
  };
}

function prepareManifest(fixture, { profileId, path, dbPath, isolated }) {
  return collectRestoreDrillManifest({
    profileId, profilePath: path, dbPath, rootDir: path,
    filePaths: PROFILE.map((file) => file.path), isolated,
  });
}

test('W581-F4 remaining hardening: 39-table policy neutralises device/project authority, permission proposals, scan schedule, ready handoffs and enabled plugins; append-only goal approvals stay immutable history', {
  timeout: 300_000,
}, async (t) => {
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 39);
  assert.equal(new Set(ISOLATED_RESTORE_HARDENING_TABLES).size, 39);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 39);
  assert.deepEqual([...RESTORE_DRILL_HARDENING_TABLES].slice().sort(), [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort());
  for (const name of NEW_POLICY_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(name), true, `${name} is in the hardening policy`);
    assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes(name), true, `${name} is in the evaluator allow-list`);
    assert.equal(EXCLUDED_TABLE_ROWS.includes(name), false, `${name} is hardened, not row-excluded`);
  }
  // goal_approvals is append-only history (BEFORE UPDATE/DELETE triggers), so
  // it cannot be rewritten; it must NOT be in the policy allow-list.
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('goal_approvals'), false);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes('goal_approvals'), false);
  // Evidence-only preview children stay outside the policy.
  for (const child of ['preview_events', 'preview_captures', 'preview_annotations', 'preview_actions', 'preview_script_runs']) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(child), false);
  }

  const fixture = createFixture(t);
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w680-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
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
  assert.equal(hardening.totals.tablesInPolicy, 39);
  assert.equal(hardening.transformations.length, 39);
  assert.equal(new Set(hardening.transformations.map((entry) => entry.table)).size, 39);
  assert.deepEqual(
    hardening.transformations.map((entry) => entry.table).slice().sort(),
    [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort(),
  );
  // outbox + watchdog are runtime-created and absent from this migrate-only fixture.
  assert.equal(hardening.totals.invariantsChecked, 37);
  assert.equal(hardening.totals.tablesChanged, 7, JSON.stringify(
    hardening.transformations.filter((entry) => entry.changedCount > 0).map((entry) => [entry.table, entry.changedCount])));
  assert.equal(hardening.totals.rowsChanged, 12);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1].hardening.totals, hardening.totals);
  assert.equal(receipts[1].hardening.transformations.length, 39);

  const transform = (table) => hardening.transformations.find((entry) => entry.table === table);
  assert.equal(transform('device_policies').changedCount, 2);
  assert.deepEqual(transform('device_policies').changedRows.slice().sort(), ['dev_w680_a', 'dev_w680_b']);
  assert.deepEqual(transform('device_policies').columns.slice().sort(), ['allowed_paths_json', 'allowed_providers_json']);
  assert.equal(transform('project_devices').changedCount, 2);
  assert.deepEqual(transform('project_devices').changedRows.slice().sort(), ['row:0', 'row:1'],
    'composite-PK changed rows use the manifest-compatible synthetic ids');
  assert.equal(transform('goal_approvals'), undefined, 'goal_approvals is immutable and cannot be in the hardening report');
  assert.equal(transform('permission_proposals').changedCount, 2);
  assert.deepEqual(transform('permission_proposals').changedRows.slice().sort(),
    [fixture.pending.id, fixture.approved.id].sort());
  assert.equal(transform('proactive_scan_settings').changedCount, 1);
  assert.deepEqual(transform('proactive_scan_settings').changedRows, ['default']);
  assert.equal(transform('agent_handoffs').changedCount, 1);
  assert.deepEqual(transform('agent_handoffs').changedRows, ['ah_ready']);
  assert.equal(transform('plugins').changedCount, 2);
  assert.deepEqual(transform('plugins').changedRows.slice().sort(), ['plg_enabled', 'plg_suspended_enabled']);
  assert.equal(transform('devices').changedCount, 2);
  for (const note of ['devicePolicies', 'projectDevices', 'permissionProposals',
    'proactiveScanSettings', 'agentHandoffs', 'plugins']) {
    assert.equal(typeof hardening.schemaNotes[note], 'string', `schemaNotes.${note} exists`);
    assert.ok(hardening.schemaNotes[note].length > 20);
  }
  for (const entry of hardening.transformations) {
    assert.equal(entry.changedCount, entry.changedRows.length, `${entry.table} changedCount = listed rows`);
    assert.equal(entry.changedRowDigests.length, entry.changedRows.length, `${entry.table} digest count = listed rows`);
  }

  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  let targetRows;
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);
    targetRows = snapshotTables(targetDb);
    const target = Object.fromEntries(ROW_TABLES.map((name) => [name, targetRows[name]]));
    const source = fixture.sourceRows;
    const byId = (rows) => Object.fromEntries(rows.map((row) => [row.id, row]));

    // device_policies: never-matching sentinels; exec limits retained.
    const policySource = byId(source.device_policies.map((row) => ({ ...row, id: row.device_id })));
    for (const row of target.device_policies) {
      assert.equal(row.allowed_paths_json, DENY_PATHS);
      assert.equal(row.allowed_providers_json, DENY_PROVIDERS);
      assert.equal(row.exec_limits_json, policySource[row.device_id].exec_limits_json);
      assert.notEqual(row.allowed_paths_json, '[]', 'empty arrays would mean unrestricted');
    }
    assert.equal(target.device_policies.length, 2);
    assert.equal(target.device_policies.every((row) => row.allowed_paths_json.includes('denied')), true);

    // project_devices: permission payload cleared, row mapping stable.
    for (const row of target.project_devices) {
      assert.equal(row.permissions_json, '{}');
      assert.equal(row.project_id, 'p1');
      assert.ok(['dev_w680_a', 'dev_w680_b'].includes(row.device_id));
    }
    assert.equal(target.project_devices.length, 2);

    // goal_approvals is append-only by trigger: every decision row is
    // byte-identical to the source (approved, rejected, terminal and old
    // revision). Restore cannot and must not rewrite this history.
    const approvals = byId(target.goal_approvals);
    const sourceApprovals = byId(source.goal_approvals);
    assert.deepEqual(target.goal_approvals, source.goal_approvals, 'append-only goal approval history is untouched');
    assert.equal(approvals[fixture.approvalByGoal.get(fixture.gated.id).id].decision, 'approved');
    assert.equal(approvals[fixture.approvalByGoal.get(fixture.rejectedGoal.id).id].decision, 'rejected');
    assert.equal(sourceApprovals[fixture.approvalByGoal.get(fixture.terminalGoal.id).id].decision, 'approved');
    assert.equal(sourceApprovals[fixture.approvalByGoal.get(fixture.oldRevisionGoal.id).id].decision, 'approved');
    assert.equal(targetDb.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals'").get().c, 2);

    // permission_proposals: pending + approved-unconsumed rejected, history kept.
    const proposals = byId(target.permission_proposals);
    const sourceProposals = byId(source.permission_proposals);
    for (const proposal of [fixture.pending, fixture.approved]) {
      const row = proposals[proposal.id];
      assert.equal(row.state, 'rejected');
      assert.match(row.decision_note, /pending owner reconciliation/);
    }
    assert.equal(proposals[fixture.pending.id].decided_at, RESTORE_ISO);
    assert.equal(proposals[fixture.approved.id].decided_at, sourceProposals[fixture.approved.id].decided_at);
    assert.equal(proposals[fixture.pending.id].decided_by, 'isolated-restore');
    assert.equal(proposals[fixture.approved.id].decided_by, 'u1', 'an existing decision actor is preserved via COALESCE');
    assert.equal(proposals[fixture.pending.id].decision_note, HARDENING_REASON);
    assert.match(proposals[fixture.approved.id].decision_note, /synthetic owner approve once/);
    assert.deepEqual(proposals[fixture.consumed.id], sourceProposals[fixture.consumed.id]);
    assert.deepEqual(proposals[fixture.rejected.id], sourceProposals[fixture.rejected.id]);
    assert.ok(proposals[fixture.consumed.id].consumed_at);
    assert.equal(proposals[fixture.rejected.id].state, 'rejected');

    // proactive_scan_settings: enabled off, interval retained.
    assert.equal(target.proactive_scan_settings.length, 1);
    assert.equal(target.proactive_scan_settings[0].enabled, 0);
    assert.equal(target.proactive_scan_settings[0].interval_ms, 60000);
    assert.equal(target.proactive_scan_settings[0].updated_at, RESTORE_ISO);
    // app.js line 969 formula for a PRESENT row: enabled=false -> no auto-arm.
    assert.equal(Boolean(target.proactive_scan_settings[0].enabled), false);

    // agent_handoffs: ready cancelled, imported/cancelled unchanged. F2:
    // cancellation is not an access control — the cancelled row is still
    // owner-readable/exportable (exportMarkdown has no status gate); only
    // importResult refuses a cancelled row.
    const handoffs = byId(target.agent_handoffs);
    assert.equal(handoffs.ah_ready.status, 'cancelled');
    assert.equal(handoffs.ah_ready.updated_at, RESTORE_ISO);
    assert.match(handoffs.ah_ready.task_package_json, /ah_ready/);
    const sourceHandoffs = byId(source.agent_handoffs);
    assert.deepEqual(handoffs.ah_imported, sourceHandoffs.ah_imported);
    assert.deepEqual(handoffs.ah_cancelled, sourceHandoffs.ah_cancelled);
    assert.equal(handoffs.ah_imported.result_text, 'synthetic prior result text');

    // plugins: enabled -> disabled; other lifecycle rows unchanged.
    const plugins = byId(target.plugins);
    const sourcePlugins = byId(source.plugins);
    for (const id of ['plg_enabled', 'plg_suspended_enabled']) {
      assert.equal(plugins[id].enabled, 0);
      assert.equal(plugins[id].updated_at, RESTORE_ISO);
    }
    assert.equal(plugins.plg_enabled.state, 'disabled');
    assert.equal(plugins.plg_suspended_enabled.state, 'suspended');
    for (const id of ['plg_installed', 'plg_disabled', 'plg_suspended']) {
      assert.deepEqual(plugins[id], sourcePlugins[id], `${id} plugin row untouched`);
    }
    assert.equal(plugins.plg_enabled.manifest_json, sourcePlugins.plg_enabled.manifest_json);
    assert.equal(plugins.plg_enabled.permissions_json, sourcePlugins.plg_enabled.permissions_json);
    assert.equal(plugins.plg_enabled.config_json, sourcePlugins.plg_enabled.config_json);

    // devices revoked (existing rule) and the restored policy can no longer grant
    // the old path/provider even if a future reconciliation un-revokes the device.
    assert.equal(target.devices.every((row) => row.state === 'revoked' && row.revoked_at), true);
  } finally {
    targetDb.close();
  }

  // Real services on the restored target: the proposal cannot be claimed, the
  // restored goal stays paused, and the old device policy no longer matches.
  const denyDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const goals = new GoalService(denyDb, { now: () => new Date(RESTORE_ISO) });
    assert.equal(goals.get({ goalId: fixture.gated.id, actorId: 'u1' }).state, 'paused', 'restored goal is paused, not dispatchable');
    const permissions = new PermissionService(denyDb, { now: () => new Date(RESTORE_ISO) });
    assert.equal(permissions.getProposal(fixture.approved.id).state, 'rejected');
    assert.equal(permissions.getProposal(fixture.pending.id).state, 'rejected');
    assert.throws(
      () => permissions.claimManualProposal({ id: fixture.approved.id, promptId: null, userId: 'u1', projectId: 'p1' }),
      /Manual approval/,
    );
    // checkLocalPolicy refuses a revoked device before reading the policy row.
    const devices = new DeviceService(denyDb);
    const denied = devices.checkLocalPolicy({ deviceId: 'dev_w680_a', repoPath: '/synthetic/old-path-dev_w680_a', provider: 'provider-dev_w680_a' });
    assert.equal(denied.allowed, false);
    assert.match(denied.reason, /revoked/);
    assert.equal(denyDb.prepare("SELECT COUNT(*) AS c FROM proactive_scan_settings WHERE enabled <> 0").get().c, 0);
  } finally {
    denyDb.close();
  }

  // The restored DB's policy rows still deny the old grants if the device gate
  // is bypassed (simulate a future owner reconciliation in a copy).
  const probePath = join(fixture.root, 'policy-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  let probeCopy;
  try {
    // Reopen read/write on a copied file so the manifest-bound target stays untouched.
    probeCopy = new DatabaseSync(probePath);
    probeCopy.prepare("UPDATE devices SET state = 'online', revoked_at = NULL WHERE id = 'dev_w680_a'").run();
    const probeDevices = new DeviceService(probeCopy);
    const oldPath = probeDevices.checkLocalPolicy({ deviceId: 'dev_w680_a', repoPath: '/synthetic/old-path-dev_w680_a', provider: 'provider-dev_w680_a' });
    assert.equal(oldPath.allowed, false);
    assert.match(oldPath.reason, /path outside authorized scope/);
    const oldProvider = probeDevices.checkLocalPolicy({ deviceId: 'dev_w680_a', provider: 'provider-dev_w680_a' });
    assert.equal(oldProvider.allowed, false);
    assert.match(oldProvider.reason, /provider not permitted/);
  } finally {
    if (probeCopy) probeCopy.close();
  }

  // Report/manifest/audit verification still passes on the hardened target.
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

  // No table outside the hardening allow-list (and the documented excluded row
  // set) changed between the source snapshot and the restored target.
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w680-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const hardeningSet = new Set(ISOLATED_RESTORE_HARDENING_TABLES);
  const excludedSet = new Set(EXCLUDED_TABLE_ROWS);
  const sourceTables = new Map(sourceBefore.data.tables.map((table) => [table.name, table]));
  let unchangedTables = 0;
  for (const targetTable of targetAfter.data.tables) {
    if (hardeningSet.has(targetTable.name) || excludedSet.has(targetTable.name)) continue;
    assert.deepEqual(targetTable, sourceTables.get(targetTable.name), `non-hardening table ${targetTable.name} is unchanged`);
    unchangedTables += 1;
  }
  assert.ok(unchangedTables > 0);
  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  assert.equal(hardeningCheck.hardening.rowsChanged, 12);

  // Full adapter -> restoreDrill evaluator accepts the new digest-bound changes.
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w680-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetBefore = { profile: { profileId: 'w680-target', path: realpathSync(targetDir) }, isolated: true, files: [], data: { tables: [] } };
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w680-source', targetProfileId: 'w680-target',
    planId: 'w680-v10-r02-w581-f4-remaining-hardening',
    expectedSchema: expectedSchema(), targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approvals_pending_owner_reconciliation']);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 2,
    'paused gated goal + the completed goal whose approved decision is still reachable via archive/restore');
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds,
    [fixture.gated.id, fixture.terminalGoal.id].sort());
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.runtimeManifest.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, 12);
  assert.equal(evaluation.input.hardening.transformations.length, 7);
  assert.deepEqual(
    evaluation.input.hardening.transformations.map((entry) => entry.table).slice().sort(),
    ['agent_handoffs', 'device_policies', 'devices', 'permission_proposals',
      'plugins', 'proactive_scan_settings', 'project_devices'],
  );
});

test('W581-F4 F1 follow-up (W683-F1): restore never inserts a proactive_scan_settings row, and an absent row no longer arms the scheduler from the interval>0 fallback', {
  timeout: 300_000,
}, async (t) => {
  // The hardening engine requires unchanged row counts and restoreDrill treats
  // an added row as an unexpected-row blocker, so a missing default row cannot
  // be synthesised by this rule. The absent-row case is closed at runtime boot
  // instead: app.js arms the scheduler only for a present enabled=1 row.
  const fixture = createFixture(t, { withProactiveScanSettings: false });
  const sourceDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(sourceDb.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get(), undefined,
      'the source fixture intentionally has no proactive_scan_settings row');
  } finally {
    sourceDb.close();
  }

  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const targetDir = join(fixture.root, 'restore-target-f1-absent');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);

  const report = readReport(targetDir);
  const transform = report.hardening.transformations.find((entry) => entry.table === 'proactive_scan_settings');
  assert.ok(transform, 'the policy table is still reported');
  assert.equal(transform.present, true, 'the table exists (created by migration 0044)');
  assert.equal(transform.changedCount, 0);
  assert.deepEqual(transform.changedRows, []);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /absent/i);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /disabled/i);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /explicit/i);
  assert.match(transform.rule, /ABSENT/);

  const targetDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    const saved = targetDb.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get();
    assert.equal(saved, undefined, 'restore did not insert a disabled row (row-count invariant stays enforced)');
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM proactive_scan_settings').get().c, 0);
  } finally {
    targetDb.close();
  }

  // Reproduce the exact app.js boot predicate. The source text is asserted too
  // so a future revert to the interval>0 fallback makes this test fail.
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(appSource,
    /const savedProactiveSchedule = db\.prepare\("SELECT \* FROM proactive_scan_settings WHERE id = 'default'"\)\.get\(\);/);
  assert.match(appSource,
    /proactiveScheduleInitiallyEnabled = Boolean\(savedProactiveSchedule\?\.enabled\);/);
  assert.match(appSource, /proactiveScanIntervalMs = Number\(process\.env\.SHALL_PROACTIVE_SCAN_MS \?\? 300000\)/);
  const saved = undefined; // just confirmed in the restored DB above
  const effectiveProactiveInterval = saved?.interval_ms ?? Number(300000);
  const proactiveScheduleInitiallyEnabled = Boolean(saved?.enabled);
  assert.equal(effectiveProactiveInterval, 300000, 'the default interval is still the scheduler interval');
  assert.equal(proactiveScheduleInitiallyEnabled, false,
    'absent row + default interval>0 no longer enables the restored proactive scheduler; only enabled=1 arms it');
});
