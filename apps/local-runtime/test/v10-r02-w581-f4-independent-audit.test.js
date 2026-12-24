// V10 R02 / W581-F4 — independent audit of w659's preview_sessions hardening.
//
// Independent, targeted, keychain-free. Synthetic temp SQLite fixtures only; no
// Keychain/SecureStore/credential module, real account/device, network,
// deployment or full suite is used.
//
// The audited commit is 03c7fb8856066bf62e4e47fec333b5cc29fd9780 (w659) on
// base a8d7409463345b05e2c06aa75b7eeaae94ac356f. This file does not import or
// extend the worker's test; it builds its own fixtures and assertions for:
//   - both 26-table registries and the restoreDrill evaluator;
//   - every non-terminal preview state, COALESCE edge cases and terminal-history
//     byte preservation; preview child evidence preservation;
//   - real PreviewService denial on restored rows (including click), with
//     read-only DB and zero runner invocation;
//   - honest report/receipt/manifest counts and row-digest binding, zero
//     blockers from verifyServiceRestoreHardening and the full drill evaluator;
//   - no changed table outside preview_sessions, apart from sanctioned excluded
//     rows; residual out-of-policy rows copied verbatim;
//   - post-seal reactivation, report tamper, unavailable-vs-missing table
//     counts, SQL abort and invariant failure all fail closed.

import test from 'node:test';
import assert from 'node:assert/strict';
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
import { PreviewService } from '../../../packages/shall-product/src/previews.js';
import { OUTBOX_SCHEMA_SQL } from '../../../packages/shall-product/src/offlineOutbox.js';
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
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
import { createWatchdogRecoveryStore } from '../src/watchdogRecovery.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w661-independent-audit-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const PRIOR_ENDED_REASON = 'SYNTHETIC_W661_PRIOR_ENDED_REASON';
const ENDED_REASON = 'SYNTHETIC_W661_ENDED_REASON';
const REVOKED_REASON = 'SYNTHETIC_W661_REVOKED_REASON';

const PREVIEW_TABLES = Object.freeze([
  'preview_sessions',
  'preview_events',
  'preview_captures',
  'preview_annotations',
  'preview_actions',
  'preview_script_runs',
]);
const PREVIEW_CHILD_TABLES = PREVIEW_TABLES.filter((name) => name !== 'preview_sessions');
const PREVIEW_CHANGED_COLUMNS = Object.freeze([
  'status', 'control_owner', 'current_operation', 'ended_at', 'ended_reason', 'updated_at',
]);
// w680 added device_policies and project_devices to the policy; goal_approvals
// remains outside it because it is append-only immutable decision history.
const RESIDUAL_OUT_OF_POLICY_TABLES = Object.freeze(['goal_approvals']);

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W661 Audit Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w661 audit attachment\n') },
]);

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

// Canonical, key-sorted row JSON used only for order-independent table
// snapshots. Values are not interpreted.
function stableRowJson(row) {
  return JSON.stringify(Object.keys(row).sort().map((key) => [key, row[key]]));
}

function userTableNames(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
}

function snapshotAllTables(db) {
  const out = {};
  for (const name of userTableNames(db)) {
    if (name === 'schema_migrations') continue;
    out[name] = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all()
      .map((row) => stableRowJson(row)).sort();
  }
  return out;
}

function snapshotAllTablesFromPath(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return snapshotAllTables(db);
  } finally {
    db.close();
  }
}

function snapshotPreviewTables(db) {
  const out = {};
  for (const name of PREVIEW_TABLES) {
    out[name] = db.prepare(`SELECT * FROM ${quoteIdent(name)} ORDER BY rowid`).all().map((row) => ({ ...row }));
  }
  return out;
}

function snapshotPreviewTablesFromPath(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return snapshotPreviewTables(db);
  } finally {
    db.close();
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
    migrations: MIGRATIONS.slice(),
  };
}

function createFixture(t, { withWatchdog = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w661-f4-independent-audit-'));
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
  // createApp installs this additive runtime table on the canonical store; it
  // is one of the 26 policy tables and would otherwise be honestly reported as
  // absent. Install the real schema so the fixture exercises the full policy.
  db.exec(OUTBOX_SCHEMA_SQL);
  assert.equal(db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'watchdog_recovery_checkpoints'").get(), undefined,
    'watchdog_recovery_checkpoints is not created by migrate alone');
  assert.deepEqual(
    ISOLATED_RESTORE_HARDENING_TABLES.filter((name) => !db.prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(name)),
    ['watchdog_recovery_checkpoints'],
    'all policy tables except the lazy watchdog table exist before optional watchdog setup',
  );

  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)')
      .run('t_audit', 'synthetic-w661-audit', 'Synthetic W661 Audit Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_audit', 't_audit', 'Synthetic W661 Audit Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_audit', 'o_audit', 'Synthetic W661 Audit Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_audit', 't_audit', 'audit@example.invalid', 'Synthetic Audit Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)')
      .run('o_audit', 'u_audit', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p_audit', 'w_audit', 'Synthetic Preview Project', 'existing', 'active');
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)')
      .run('s_audit', 'u_audit', '2030-01-01T00:00:00.000Z');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w661', 'u_audit', 'active', AT, AT);
    // An out-of-policy, revoked device and its two policy rows. The device
    // itself is already in its hardening terminal form, so no hardening rule
    // changes it; its child policy rows must be copied verbatim.
    db.prepare('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)')
      .run('dev_w661', 'u_audit', 'Synthetic Revoked Device', 'revoked', AT);
    db.prepare('INSERT INTO device_policies(device_id,allowed_paths_json,allowed_providers_json,exec_limits_json) VALUES (?,?,?,?)')
      .run('dev_w661', '["/synthetic/path"]', '["provider-a"]', '{"maxConcurrent":1}');
    db.prepare('INSERT INTO project_devices(project_id,device_id,permissions_json) VALUES (?,?,?)')
      .run('p_audit', 'dev_w661', '{"preview":true}');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  ensureAccountSecurityState(db, { accountId: 'acc_w661', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w661', actor: 'owner:u_audit', at: T_GRANT });

  const svc = new PreviewService(db);
  const base = {
    projectId: 'p_audit', previewKind: 'browser', environment: 'synthetic',
    authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
    dataClassification: 'project_confidential', agentName: 'agent-w661',
  };
  const sessions = {
    activeAgent: svc.createSession({ ...base, title: 'Synthetic active agent preview', currentOperation: 'SYNTH_ACTIVE_AGENT_OP' }),
    activeOwner: svc.createSession({ ...base, title: 'Synthetic active owner preview', currentOperation: 'SYNTH_ACTIVE_OWNER_OP' }),
    ownerControl: svc.createSession({ ...base, title: 'Synthetic owner-control preview', currentOperation: 'SYNTH_OWNER_CONTROL_INITIAL' }),
    pausedBoth: svc.createSession({ ...base, title: 'Synthetic paused preview with both fields', currentOperation: 'SYNTH_PAUSED_BOTH_OP' }),
    pausedAtOnly: svc.createSession({ ...base, title: 'Synthetic paused preview with ended_at only', currentOperation: 'SYNTH_PAUSED_AT_ONLY_OP' }),
    pausedReasonOnly: svc.createSession({ ...base, title: 'Synthetic paused preview with ended_reason only', currentOperation: 'SYNTH_PAUSED_REASON_ONLY_OP' }),
    ended: svc.createSession({ ...base, title: 'Synthetic ended preview', currentOperation: 'SYNTH_ENDED_INITIAL' }),
    revoked: svc.createSession({ ...base, title: 'Synthetic revoked preview', currentOperation: 'SYNTH_REVOKED_INITIAL' }),
  };
  const openIds = [
    sessions.activeAgent.id, sessions.activeOwner.id, sessions.ownerControl.id,
    sessions.pausedBoth.id, sessions.pausedAtOnly.id, sessions.pausedReasonOnly.id,
  ];

  // active + control_owner=owner and owner_control with leftover operation
  // text are still non-terminal and must be revoked/cleared.
  db.prepare("UPDATE preview_sessions SET control_owner = 'owner' WHERE id = ?").run(sessions.activeOwner.id);
  svc.takeover(sessions.ownerControl.id);
  db.prepare('UPDATE preview_sessions SET current_operation = ? WHERE id = ?')
    .run('SYNTH_OWNER_CONTROL_CURRENT', sessions.ownerControl.id);

  svc.pause(sessions.pausedBoth.id);
  db.prepare('UPDATE preview_sessions SET ended_at = ?, ended_reason = ? WHERE id = ?')
    .run(AT, PRIOR_ENDED_REASON, sessions.pausedBoth.id);
  svc.pause(sessions.pausedAtOnly.id);
  db.prepare('UPDATE preview_sessions SET ended_at = ?, ended_reason = NULL WHERE id = ?')
    .run(AT, sessions.pausedAtOnly.id);
  svc.pause(sessions.pausedReasonOnly.id);
  db.prepare('UPDATE preview_sessions SET ended_at = NULL, ended_reason = ? WHERE id = ?')
    .run(PRIOR_ENDED_REASON, sessions.pausedReasonOnly.id);

  svc.end(sessions.ended.id, { reason: ENDED_REASON });
  db.prepare('UPDATE preview_sessions SET current_operation = ? WHERE id = ?')
    .run('SYNTH_ENDED_LEFTOVER_OP', sessions.ended.id);
  svc.revoke(sessions.revoked.id, { reason: REVOKED_REASON });
  db.prepare('UPDATE preview_sessions SET current_operation = ? WHERE id = ?')
    .run('SYNTH_REVOKED_LEFTOVER_OP', sessions.revoked.id);

  // Child evidence: two captures, open+resolved owner annotations, completed
  // and failed actions, completed and failed script runs.
  db.prepare(`INSERT INTO preview_captures
    (id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    'cap_w661_a', sessions.activeAgent.id, 'p_audit', 'https://synthetic.example.invalid/a',
    `previews/${sessions.activeAgent.id}/cap_w661_a.png`, 1280, 720, 21, AT, 'owner', AT,
  );
  db.prepare(`INSERT INTO preview_captures
    (id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    'cap_w661_b', sessions.pausedBoth.id, 'p_audit', 'https://synthetic.example.invalid/b',
    `previews/${sessions.pausedBoth.id}/cap_w661_b.png`, 390, 844, 22, AT, 'owner', AT,
  );
  db.prepare(`INSERT INTO preview_annotations
    (id,capture_id,session_id,project_id,x_percent,y_percent,comment,severity,status,author,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'ann_w661_open', 'cap_w661_a', sessions.activeAgent.id, 'p_audit', 10.5, 20,
    'Synthetic unresolved review note', 'high', 'open', 'owner', AT, AT,
  );
  db.prepare(`INSERT INTO preview_annotations
    (id,capture_id,session_id,project_id,x_percent,y_percent,comment,severity,status,author,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'ann_w661_resolved', 'cap_w661_b', sessions.pausedBoth.id, 'p_audit', null, null,
    'Synthetic resolved review note', 'low', 'resolved', 'owner', AT, AT,
  );
  db.prepare(`INSERT INTO preview_actions
    (id,session_id,project_id,action_type,target,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'act_w661_completed', sessions.activeAgent.id, 'p_audit', 'navigate',
    'https://synthetic.example.invalid/', 'completed', 'https://synthetic.example.invalid/',
    'Synthetic page', 'Synthetic text', null, 'owner', AT, '[]',
  );
  db.prepare(`INSERT INTO preview_actions
    (id,session_id,project_id,action_type,target,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'act_w661_failed', sessions.ended.id, 'p_audit', 'click', '#synthetic',
    'failed', null, null, null, 'SYNTHETIC_ACTION_FAILURE', 'owner', AT,
    '["https://blocked.synthetic.example.invalid/"]',
  );
  db.prepare(`INSERT INTO preview_script_runs
    (id,session_id,project_id,steps_json,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'run_w661_completed', sessions.activeAgent.id, 'p_audit', '[{"type":"wait","ms":1}]',
    'completed', 'https://synthetic.example.invalid/', 'Synthetic page', 'Synthetic text',
    null, 'owner', AT, '[]',
  );
  db.prepare(`INSERT INTO preview_script_runs
    (id,session_id,project_id,steps_json,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'run_w661_failed', sessions.ended.id, 'p_audit', '[{"type":"click","selector":"#synthetic"}]',
    'failed', null, null, null, 'SYNTHETIC_SCRIPT_FAILURE', 'owner', AT,
    '["https://blocked.synthetic.example.invalid/"]',
  );

  if (withWatchdog) {
    // Runtime-created tables plus one open checkpoint: proves a fully present
    // 26-table policy checks all 26 invariants and reports the watchdog row.
    const watchdog = createWatchdogRecoveryStore(db, { now: () => Date.parse(AT) });
    watchdog.recordCheckpoint({
      runId: 'wd_w661_audit_open', cursor: 2, state: { phase: 'dispatching', attempt: 1 },
      workerId: 'synthetic-w661-worker',
    });
  }

  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  const sourcePreview = snapshotPreviewTablesFromPath(dbPath);
  const sourceAll = snapshotAllTablesFromPath(dbPath);
  return {
    root, live, outDir, dbPath, sessions, openIds, sourcePreview, sourceAll,
  };
}

function prepareManifest(fixture, { profileId, path, dbPath, isolated }) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath: path,
    dbPath,
    rootDir: path,
    filePaths: PROFILE.map((file) => file.path),
    isolated,
  });
}

function createArchive(fixture, now = BACKUP_ISO) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir: fixture.outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(now),
  });
}

test('W581-F4 independent audit: 26-table policy binds preview_sessions end to end; restored operations are denied; counts and history are honest', {
  timeout: 300_000,
}, async (t) => {
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 26);
  assert.equal(new Set(ISOLATED_RESTORE_HARDENING_TABLES).size, 26);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 26);
  assert.deepEqual(
    [...RESTORE_DRILL_HARDENING_TABLES].slice().sort(),
    [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort(),
    'the evaluator hardening allow-list equals the runtime policy',
  );
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('preview_sessions'), true);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes('preview_sessions'), true);
  assert.equal(EXCLUDED_TABLE_ROWS.includes('preview_sessions'), false);
  for (const added of ['device_policies', 'project_devices', 'permission_proposals',
    'proactive_scan_settings', 'agent_handoffs', 'plugins']) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(added), true, `${added} is hardened`);
    assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes(added), true, `${added} is allowed by the evaluator`);
  }
  for (const residual of RESIDUAL_OUT_OF_POLICY_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(residual), false,
      `${residual} must remain outside the hardening policy`);
  }
  for (const child of PREVIEW_CHILD_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(child), false,
      `${child} is evidence, not rewritten session control state`);
    assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes(child), false);
  }

  const fixture = createFixture(t);
  const { sessions, openIds } = fixture;
  assert.equal(openIds.length, 6);
  assert.equal(fixture.sourcePreview.preview_sessions.length, 8);
  assert.deepEqual(
    fixture.sourcePreview.preview_sessions.map((row) => row.status).sort(),
    ['active', 'active', 'ended', 'owner_control', 'paused', 'paused', 'paused', 'revoked'],
    'fixture covers every non-terminal state and both terminal states',
  );
  assert.ok(fixture.sourcePreview.preview_events.length >= 8, 'real PreviewService events exist');
  assert.equal(fixture.sourceAll.device_policies.length, 1);
  assert.equal(fixture.sourceAll.project_devices.length, 1);
  assert.equal(fixture.sourceAll.goal_approvals.length, 0, 'goal_approvals exists and stays out of policy');

  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w661-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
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

  // Policy/report counts must describe all 26 policy tables, including an
  // absent runtime-created watchdog table, without silently dropping it.
  assert.equal(hardening.totals.tablesInPolicy, 26);
  assert.equal(hardening.transformations.length, 26);
  assert.equal(new Set(hardening.transformations.map((entry) => entry.table)).size, 26);
  assert.deepEqual(
    hardening.transformations.map((entry) => entry.table).slice().sort(),
    [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort(),
  );
  const present = Object.fromEntries(hardening.transformations.map((entry) => [entry.table, entry.present]));
  assert.equal(present.preview_sessions, true);
  assert.equal(present.shall_offline_outbox, true, 'real outbox schema is installed and present');
  assert.equal(present.watchdog_recovery_checkpoints, false,
    'migrate-only fixture has no lazy watchdog table; report must disclose that honestly');
  for (const added of ['device_policies', 'project_devices', 'permission_proposals',
    'proactive_scan_settings', 'agent_handoffs', 'plugins']) assert.equal(present[added], true);
  assert.equal(hardening.totals.invariantsChecked, 25);
  assert.equal(hardening.totals.tablesChanged, 3);
  assert.equal(hardening.totals.rowsChanged, 8);
  assert.equal(report.dataComparison.hardening.tablesChanged, 3);
  assert.equal(report.dataComparison.hardening.rowsChanged, 8);
  assert.equal(hardening.transformations.filter((entry) => entry.changedCount > 0).length, 3);
  const w680ChangedTables = new Set(['preview_sessions', 'device_policies', 'project_devices']);
  let summedChangedRows = 0;
  for (const entry of hardening.transformations) {
    assert.equal(entry.changedCount, entry.changedRows.length, `${entry.table} changedCount equals listed rows`);
    assert.equal(entry.changedRowDigests.length, entry.changedRows.length, `${entry.table} digest count equals listed rows`);
    summedChangedRows += entry.changedCount;
    if (!w680ChangedTables.has(entry.table)) assert.deepEqual(entry.changedRows, [], `${entry.table} has no changed rows in this fixture`);
  }
  assert.equal(summedChangedRows, hardening.totals.rowsChanged);
  const previewTransform = hardening.transformations.find((entry) => entry.table === 'preview_sessions');
  assert.ok(previewTransform);
  assert.equal(previewTransform.changedCount, 6);
  assert.deepEqual(previewTransform.changedRows.slice().sort(), openIds.slice().sort());
  assert.deepEqual(previewTransform.columns.slice().sort(), PREVIEW_CHANGED_COLUMNS.slice().sort());
  assert.match(hardening.schemaNotes.previewSessions, /revoked/);
  assert.match(hardening.schemaNotes.previewSessions, /COALESCE/);
  assert.match(hardening.schemaNotes.previewSessions, /preview_events/);
  const devicePolicyTransform = hardening.transformations.find((entry) => entry.table === 'device_policies');
  assert.equal(devicePolicyTransform.changedCount, 1);
  assert.deepEqual(devicePolicyTransform.changedRows, ['dev_w661']);
  assert.deepEqual(devicePolicyTransform.columns.slice().sort(), ['allowed_paths_json', 'allowed_providers_json']);
  const projectDevicesTransform = hardening.transformations.find((entry) => entry.table === 'project_devices');
  assert.equal(projectDevicesTransform.changedCount, 1);
  assert.deepEqual(projectDevicesTransform.changedRows, ['row:0'],
    'the composite-PK row uses the manifest-compatible synthetic row id');
  assert.deepEqual(projectDevicesTransform.columns, ['permissions_json']);
  assert.equal(hardening.credentialScan.valueScan.ok, true);
  assert.equal(hardening.credentialScan.valueScan.findingCount, 0);

  // The receipt chain mirrors the same totals and the changed-row claims.
  assert.equal(receipts.length, 2);
  const receiptHardening = receipts[1].hardening;
  assert.deepEqual(receiptHardening.totals, hardening.totals);
  assert.equal(receiptHardening.transformations.length, 26);
  const receiptPreview = receiptHardening.transformations.find((entry) => entry.table === 'preview_sessions');
  assert.equal(receiptPreview.changedCount, 6);
  assert.deepEqual(receiptPreview.changedRows.slice().sort(), openIds.slice().sort());
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  const sealedPreviewTable = report.runtimeManifest.restoredState.tables.find((entry) => entry.name === 'preview_sessions');
  assert.ok(sealedPreviewTable);
  assert.equal(sealedPreviewTable.rows, 8);
  assert.equal(report.runtimeManifest.seal.algorithm, 'sha256');
  assert.equal(report.runtimeManifest.seal.canonicalization, 'canonicalJson');
  // W581-F2 (unkeyed SHA-256 seals) is untouched by this commit.
  assert.equal(Object.hasOwn(report.runtimeManifest.seal, 'signature'), false);

  const sourceById = Object.fromEntries(fixture.sourcePreview.preview_sessions.map((row) => [row.id, row]));
  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  let restoredPreview;
  let targetAll;
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);
    restoredPreview = snapshotPreviewTables(targetDb);
    targetAll = snapshotAllTables(targetDb);
    assert.equal(restoredPreview.preview_sessions.length, 8);

    const restoredById = Object.fromEntries(restoredPreview.preview_sessions.map((row) => [row.id, row]));
    const expectedEnded = new Map([
      [sessions.activeAgent.id, [RESTORE_ISO, HARDENING_REASON]],
      [sessions.activeOwner.id, [RESTORE_ISO, HARDENING_REASON]],
      [sessions.ownerControl.id, [RESTORE_ISO, HARDENING_REASON]],
      [sessions.pausedBoth.id, [AT, PRIOR_ENDED_REASON]],
      [sessions.pausedAtOnly.id, [AT, HARDENING_REASON]],
      [sessions.pausedReasonOnly.id, [RESTORE_ISO, PRIOR_ENDED_REASON]],
    ]);
    for (const id of openIds) {
      const before = sourceById[id];
      const after = restoredById[id];
      assert.ok(before && after);
      assert.equal(after.status, 'revoked', `${id} status`);
      assert.equal(after.control_owner, 'owner', `${id} control owner`);
      assert.equal(after.current_operation, null, `${id} current operation`);
      assert.equal(after.updated_at, RESTORE_ISO, `${id} updated_at`);
      assert.deepEqual([after.ended_at, after.ended_reason], expectedEnded.get(id), `${id} COALESCE ended fields`);
      // Only the six documented columns may change for an open row.
      for (const key of Object.keys(before)) {
        if (PREVIEW_CHANGED_COLUMNS.includes(key)) continue;
        assert.deepEqual(after[key], before[key], `${id}.${key} must be preserved`);
      }
    }
    assert.equal(
      targetDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active','owner_control','paused')").get().c,
      0,
    );

    // Terminal history is byte-for-byte the source row, including leftover
    // current_operation text and the ended row's control_owner.
    for (const id of [sessions.ended.id, sessions.revoked.id]) {
      assert.deepEqual(restoredById[id], sourceById[id], `${id} terminal history is byte-identical`);
    }
    assert.equal(restoredById[sessions.ended.id].status, 'ended');
    assert.equal(restoredById[sessions.ended.id].ended_reason, ENDED_REASON);
    assert.equal(restoredById[sessions.ended.id].current_operation, 'SYNTH_ENDED_LEFTOVER_OP');
    assert.equal(restoredById[sessions.ended.id].control_owner, 'agent');
    assert.equal(restoredById[sessions.revoked.id].status, 'revoked');
    assert.equal(restoredById[sessions.revoked.id].ended_reason, REVOKED_REASON);
    assert.equal(restoredById[sessions.revoked.id].current_operation, 'SYNTH_REVOKED_LEFTOVER_OP');

    // Every preview child table is preserved exactly; open annotation status is
    // owner review state, not session operability.
    for (const child of PREVIEW_CHILD_TABLES) {
      assert.deepEqual(restoredPreview[child], fixture.sourcePreview[child], `${child} is preserved unchanged`);
    }
    assert.equal(restoredPreview.preview_captures.length, 2);
    assert.equal(restoredPreview.preview_annotations.length, 2);
    assert.deepEqual(restoredPreview.preview_annotations.map((row) => row.status).sort(), ['open', 'resolved']);
    assert.equal(restoredPreview.preview_actions.length, 2);
    assert.equal(restoredPreview.preview_script_runs.length, 2);
    assert.deepEqual(restoredPreview.preview_actions.map((row) => row.status).sort(), ['completed', 'failed']);
    assert.deepEqual(restoredPreview.preview_script_runs.map((row) => row.status).sort(), ['completed', 'failed']);
    assert.ok(restoredPreview.preview_events.length > 0);

    // Across all tables, only preview_sessions and the two w680 device-authority
    // tables changed (after excluding the documented excluded-row tables, which
    // are intentionally emptied). All other hardening tables and every
    // out-of-policy table are unchanged.
    assert.deepEqual(Object.keys(targetAll).sort(), Object.keys(fixture.sourceAll).sort());
    const hardeningSet = new Set(ISOLATED_RESTORE_HARDENING_TABLES);
    const excludedSet = new Set(EXCLUDED_TABLE_ROWS);
    const changedComparable = [];
    for (const name of Object.keys(targetAll).sort()) {
      if (excludedSet.has(name)) continue;
      if (JSON.stringify(targetAll[name]) !== JSON.stringify(fixture.sourceAll[name])) changedComparable.push(name);
    }
    assert.deepEqual(changedComparable, ['device_policies', 'preview_sessions', 'project_devices'],
      'only the documented hardening tables may change outside sanctioned excluded-row tables');
    assert.equal(targetAll.device_policies.length, 1);
    const targetPolicy = Object.fromEntries(JSON.parse(targetAll.device_policies[0]));
    assert.equal(targetPolicy.device_id, 'dev_w661');
    assert.equal(targetPolicy.allowed_paths_json, '["/__shall-isolated-restore-denied__"]');
    assert.equal(targetPolicy.allowed_providers_json, '["shall-isolated-restore-denied-provider"]');
    assert.equal(targetAll.project_devices.length, 1);
    const targetProjectDevice = Object.fromEntries(JSON.parse(targetAll.project_devices[0]));
    assert.equal(targetProjectDevice.project_id, 'p_audit');
    assert.equal(targetProjectDevice.device_id, 'dev_w661');
    assert.equal(targetProjectDevice.permissions_json, '{}');
    for (const name of ISOLATED_RESTORE_HARDENING_TABLES) {
      if (['preview_sessions', 'device_policies', 'project_devices'].includes(name)
        || !Object.hasOwn(fixture.sourceAll, name)) continue;
      assert.deepEqual(targetAll[name], fixture.sourceAll[name], `other hardening table ${name} is unchanged in this fixture`);
    }
    assert.ok(hardeningSet.has('preview_sessions'));
  } finally {
    targetDb.close();
  }

  // Real PreviewService gates on a read-only connection: every listed
  // operation is denied, revoke is idempotent, and no runner is called.
  const denyDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const runnerCalls = { action: 0, capture: 0, script: 0 };
    const denySvc = new PreviewService(denyDb, {
      chromePath: '/nonexistent/synthetic-w661-chrome',
      dataDir: join(fixture.root, 'unused-preview-data'),
      actionRunner: async () => { runnerCalls.action += 1; throw new Error('synthetic action runner must not be called'); },
      captureRunner: async () => { runnerCalls.capture += 1; throw new Error('synthetic capture runner must not be called'); },
      scriptRunner: async () => { runnerCalls.script += 1; throw new Error('synthetic script runner must not be called'); },
    });
    for (const id of openIds) {
      assert.throws(() => denySvc.assertAgentCanOperate(id, { agent: 'agent-w661' }), /agent cannot operate/);
      assert.throws(() => denySvc.assertAgentCanOperate(id, { agent: 'different-agent' }), /agent cannot operate/);
      for (const method of ['takeover', 'returnControl', 'pause', 'resume']) {
        assert.throws(() => denySvc[method](id), /control state cannot change/, `${method} on ${id}`);
      }
      assert.throws(() => denySvc.addInstruction(id, { instruction: 'late synthetic instruction' }),
        /control state cannot change/);
      assert.throws(() => denySvc.end(id), /revoked preview session cannot be ended/);
      assert.equal(denySvc.revoke(id, { reason: 'late synthetic revoke' }).status, 'revoked');
      await assert.rejects(() => denySvc.navigate(id, { url: 'https://synthetic.example.invalid/' }),
        /action requires an active session/);
      await assert.rejects(() => denySvc.click(id, { selector: '#late' }),
        /action requires an active session/);
      await assert.rejects(() => denySvc.runSteps(id, { steps: [{ type: 'wait', ms: 1 }] }),
        /action requires an active session/);
      await assert.rejects(() => denySvc.capture(id, { url: 'https://synthetic.example.invalid/' }),
        /capture requires an active session/);
    }
    assert.deepEqual(runnerCalls, { action: 0, capture: 0, script: 0 });
    assert.deepEqual(snapshotPreviewTables(denyDb), restoredPreview,
      'denied operations and idempotent revoke did not mutate any preview table');
  } finally {
    denyDb.close();
  }
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);

  // Collect the target-after manifest from the actual hardened DB and compare
  // every changed-row digest with the source/target manifests.
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w661-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w661-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  assert.deepEqual(sourceAfter.data.tables, sourceBefore.data.tables, 'the live source rows remained unchanged');
  const sourcePreviewRows = new Map(
    sourceBefore.data.tables.find((entry) => entry.name === 'preview_sessions').rows.map((row) => [row.id, row]),
  );
  const targetPreviewRows = new Map(
    targetAfter.data.tables.find((entry) => entry.name === 'preview_sessions').rows.map((row) => [row.id, row]),
  );
  const manifestChanged = [...sourcePreviewRows.keys()].filter((id) => {
    const before = sourcePreviewRows.get(id);
    const after = targetPreviewRows.get(id);
    return !before || !after || before.sha256 !== after.sha256 || before.bytes !== after.bytes;
  }).sort();
  assert.deepEqual(manifestChanged, openIds.slice().sort(), 'manifest diff lists exactly the open preview rows');
  for (const digest of previewTransform.changedRowDigests) {
    const before = sourcePreviewRows.get(digest.id);
    const after = targetPreviewRows.get(digest.id);
    assert.ok(before && after, `changed-row digest refers to existing manifest rows: ${digest.id}`);
    assert.equal(digest.beforeSha256, before.sha256);
    assert.equal(digest.beforeBytes, before.bytes);
    assert.equal(digest.afterSha256, after.sha256);
    assert.equal(digest.afterBytes, after.bytes);
  }
  for (const id of [sessions.ended.id, sessions.revoked.id]) {
    assert.deepEqual(targetPreviewRows.get(id), sourcePreviewRows.get(id), `${id} manifest row is unchanged`);
  }
  assert.equal(previewTransform.before.rows, 8);
  assert.equal(previewTransform.after.rows, 8);
  assert.notEqual(previewTransform.before.sha256, previewTransform.after.sha256);
  assert.equal(targetAfter.data.tables.find((entry) => entry.name === 'preview_sessions').rows.length, 8);
  assert.equal(sealedPreviewTable.rows, targetAfter.data.tables.find((entry) => entry.name === 'preview_sessions').rows.length);
  assert.equal(report.runtimeManifest.restoredState.tables.length, targetAfter.data.tables.length);

  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  assert.deepEqual(hardeningCheck.problems, []);
  assert.equal(hardeningCheck.hardening.rowsChanged, 8);
  assert.deepEqual(hardeningCheck.hardening.transformations.map((entry) => entry.table),
    ['preview_sessions', 'device_policies', 'project_devices']);
  assert.equal(hardeningCheck.hardening.transformations[0].changedRows.length, 6);

  const sourceProfileId = 'w661-source';
  const targetProfileId = 'w661-target';
  const targetBefore = {
    profile: { profileId: targetProfileId, path: realpathSync(targetDir) },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  const evaluation = evaluateServiceRestoreEvidence({
    report,
    receipts,
    verifiedBackup,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId,
    targetProfileId,
    planId: 'w661-v10-r02-w581-f4-independent-audit-preview-hardening',
    expectedSchema: expectedSchema(),
    targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'pass', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, true);
  assert.deepEqual(evaluation.report.blockers, []);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, 8);
  assert.deepEqual(evaluation.input.hardening.transformations.map((entry) => entry.table),
    ['preview_sessions', 'device_policies', 'project_devices']);

  // A report that hides the preview change must be rejected by the hardening
  // verifier even if its totals otherwise look self-consistent.
  const forgedReport = structuredClone(report);
  forgedReport.hardening.transformations = forgedReport.hardening.transformations
    .filter((entry) => entry.table !== 'preview_sessions');
  forgedReport.hardening.totals.tablesInPolicy = 25;
  forgedReport.hardening.totals.tablesChanged = 0;
  forgedReport.hardening.totals.rowsChanged = 0;
  const forgedCheck = verifyServiceRestoreHardening(forgedReport, { sourceBefore, targetAfter });
  assert.equal(forgedCheck.ok, false);
  assert.ok(forgedCheck.problems.includes('restore_hardening_changed_rows_mismatch:preview_sessions'),
    JSON.stringify(forgedCheck.problems));

  // Report counts are hash-bound: editing the totals breaks the audit chain.
  const reportTamperDir = join(fixture.root, 'target-report-tampered');
  cpSync(targetDir, reportTamperDir, { recursive: true });
  const reportPath = join(reportTamperDir, 'restore-audit', 'recovery-report.json');
  const editedReport = JSON.parse(readFileSync(reportPath, 'utf8'));
  editedReport.hardening.totals.tablesInPolicy = 25;
  writeFileSync(reportPath, JSON.stringify(editedReport, null, 2));
  let reportTamperError = null;
  try {
    verifyRestoreRuntimeManifest({ targetDir: reportTamperDir });
  } catch (error) {
    reportTamperError = error;
  }
  assert.ok(reportTamperError, 'editing report counts must be detected');
  assert.equal(reportTamperError.code, E.AUDIT_TAMPERED);
  let reportChainError = null;
  try {
    verifyRestoreAuditChain({ targetDir: reportTamperDir });
  } catch (error) {
    reportChainError = error;
  }
  assert.ok(reportChainError, 'editing report counts must also break verifyRestoreAuditChain');
  assert.equal(reportChainError.code, E.AUDIT_TAMPERED);

  // Post-seal re-activation through the DB is detected by the authoritative
  // runtime-manifest verifier even though the audit chain itself is untouched.
  const tamperDir = join(fixture.root, 'target-reactivated');
  cpSync(targetDir, tamperDir, { recursive: true });
  const tamperDb = new DatabaseSync(join(tamperDir, 'shall-control-center.db'));
  try {
    tamperDb.prepare("UPDATE preview_sessions SET status = 'active', control_owner = 'agent' WHERE id = ?")
      .run(sessions.activeAgent.id);
  } finally {
    tamperDb.close();
  }
  let tamperError = null;
  try {
    verifyRestoreRuntimeManifest({ targetDir: tamperDir });
  } catch (error) {
    tamperError = error;
  }
  assert.ok(tamperError, 'a post-seal reactivation must be detected');
  assert.equal(tamperError.code, E.RUNTIME_MANIFEST_TAMPERED);
  assert.equal(verifyRestoreAuditChain({ targetDir: tamperDir }).ok, true);
  assert.equal(existsSync(join(tamperDir, 'restore-audit', 'recovery-report.json')), true);
});

test('W581-F4 independent audit: hardening SQL abort and invariant failure roll back and publish no target; a fully present policy checks all 26 invariants', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, { withWatchdog: true });
  assert.ok(fixture.sourceAll.watchdog_recovery_checkpoints.length === 1, 'watchdog table is present with one open checkpoint');
  const cleanArchive = createArchive(fixture);
  const cleanVerified = verifyFullDatabaseBackup({ archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE });
  assert.equal(cleanVerified.ok, true);

  // Clean baseline: all 26 tables are present, so all 26 invariants run.
  const cleanTarget = join(fixture.root, 'clean-target');
  const cleanRestore = restoreFullDatabaseBackup({
    archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE, targetDir: cleanTarget,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(cleanRestore.ok, true);
  const cleanReport = readReport(cleanTarget);
  assert.equal(cleanReport.hardening.totals.tablesInPolicy, 26);
  assert.equal(cleanReport.hardening.totals.invariantsChecked, 26);
  assert.equal(cleanReport.hardening.transformations.length, 26);
  assert.ok(cleanReport.hardening.transformations.every((entry) => entry.present === true));
  assert.equal(cleanReport.hardening.totals.tablesChanged, 4);
  assert.equal(cleanReport.hardening.totals.rowsChanged, 9);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'preview_sessions').changedCount, 6);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'watchdog_recovery_checkpoints').changedCount, 1);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'device_policies').changedCount, 1);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'project_devices').changedCount, 1);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'watchdog_recovery_checkpoints').present, true);
  assert.equal(cleanReport.hardening.transformations.find((entry) => entry.table === 'watchdog_recovery_checkpoints').columns.includes('result_digest'), true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: cleanTarget, passphrase: PASSPHRASE }).ok, true);

  const cleanDb = new DatabaseSync(join(cleanTarget, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(cleanDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active','owner_control','paused')").get().c, 0);
    assert.equal(cleanDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status = 'revoked'").get().c, 7);
    assert.equal(cleanDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status = 'ended'").get().c, 1);
    assert.equal(cleanDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('ended','revoked')").get().c, 8);
    assert.equal(cleanDb.prepare("SELECT status FROM watchdog_recovery_checkpoints WHERE run_id = 'wd_w661_audit_open'").get().status, 'lost');
  } finally {
    cleanDb.close();
  }

  function withLiveDb(fn) {
    const db = new DatabaseSync(fixture.dbPath);
    try { fn(db); } finally { db.close(); }
  }

  function attemptRestore(archiveToRestore, targetName) {
    const targetDir = join(fixture.root, targetName);
    let error = null;
    try {
      restoreFullDatabaseBackup({
        archivePath: archiveToRestore.archivePath, passphrase: PASSPHRASE, targetDir,
        liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
      });
    } catch (caught) {
      error = caught;
    }
    return { targetDir, error };
  }

  // 1) SQL failure: a BEFORE UPDATE trigger aborts the preview_sessions UPDATE.
  withLiveDb((db) => {
    db.exec("CREATE TRIGGER w661_abort_preview_hardening BEFORE UPDATE ON preview_sessions " +
      "WHEN NEW.status = 'revoked' AND OLD.status IN ('active','owner_control','paused') " +
      "BEGIN SELECT RAISE(ABORT, 'W661 synthetic SQL refusal'); END;");
  });
  const failArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: failArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const sqlFailure = attemptRestore(failArchive, 'sql-failure-target');
  assert.ok(sqlFailure.error, 'the SQL abort must make the restore throw');
  assert.equal(sqlFailure.error.code, E.HARDENING_FAILED);
  assert.match(sqlFailure.error.message, /restored target hardening failed and was rolled back/);
  assert.match(sqlFailure.error.message, /W661 synthetic SQL refusal/);
  assert.equal(existsSync(sqlFailure.targetDir), false, 'the failed restore target must be removed');

  // 2) Invariant failure: an AFTER UPDATE trigger reopens the row, so the
  // post-UPDATE invariant (count of open rows) is non-zero and must roll back.
  withLiveDb((db) => {
    db.exec('DROP TRIGGER w661_abort_preview_hardening;');
    db.exec("CREATE TRIGGER w661_reopen_preview_hardening AFTER UPDATE OF status ON preview_sessions " +
      "WHEN NEW.status = 'revoked' " +
      "BEGIN UPDATE preview_sessions SET status = 'active' WHERE id = NEW.id; END;");
  });
  const invariantArchive = createArchive(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: invariantArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const invariantFailure = attemptRestore(invariantArchive, 'invariant-failure-target');
  assert.ok(invariantFailure.error, 'a non-zero invariant must make the restore throw');
  assert.equal(invariantFailure.error.code, E.HARDENING_FAILED);
  assert.match(invariantFailure.error.message, /preview_sessions left 6 active\/unsafe row\(s\)/);
  assert.equal(existsSync(invariantFailure.targetDir), false, 'the rolled-back restore target must be removed');

  // Both triggers are gone afterward in the live fixture. A fresh clean
  // archive still restores, proving failure is confined to the bad attempt.
  withLiveDb((db) => { db.exec('DROP TRIGGER w661_reopen_preview_hardening;'); });
  const retryTarget = join(fixture.root, 'clean-retry-target');
  const retry = restoreFullDatabaseBackup({
    archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE, targetDir: retryTarget,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(retry.ok, true);
  const retryReport = readReport(retryTarget);
  assert.equal(retryReport.hardening.totals.tablesInPolicy, 26);
  assert.equal(retryReport.hardening.totals.invariantsChecked, 26);
  assert.equal(retryReport.hardening.totals.rowsChanged, 9);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: retryTarget, passphrase: PASSPHRASE }).ok, true);
  const retryDb = new DatabaseSync(join(retryTarget, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(retryDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active','owner_control','paused')").get().c, 0);
  } finally {
    retryDb.close();
  }
});
