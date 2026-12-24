// V10 R02 / W581-F4 — preview_sessions hardening for the isolated restore target.
//
// Targeted, keychain-free only. Synthetic temp SQLite fixtures and synthetic
// markers only; no Keychain/SecureStore/credential module, real account/device,
// network, deployment or full test suite is used.
//
// Coverage:
//   - active / owner_control / paused preview sessions become non-operable on
//     the restored target: status=revoked, control_owner=owner,
//     current_operation=NULL, ended_at/ended_reason filled via COALESCE,
//     updated_at stamped; existing ended_at/ended_reason are preserved;
//   - terminal ended / revoked rows (and preview_events, preview_captures,
//     preview_annotations, preview_actions, preview_script_runs) are preserved
//     byte-for-byte and are not rewritten by the hardening pass;
//   - the preview service denies agent/owner operations on restored rows, and
//     the restored manifest/audit chain still verify before and after;
//   - no table outside the hardening allow-list (and the documented excluded
//     row set) changes between the source snapshot and the restored target.

import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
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
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
import { PreviewService } from '../../../packages/shall-product/src/previews.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w659-preview-hardening-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const PRIOR_OPEN_REASON = 'SYNTHETIC_W581_F4_PRIOR_OPEN_REASON';
const ENDED_REASON = 'SYNTHETIC_W581_F4_ENDED_REASON';
const REVOKED_REASON = 'SYNTHETIC_W581_F4_REVOKED_REASON';
const PREVIEW_TABLES = ['preview_sessions', 'preview_events', 'preview_captures', 'preview_annotations', 'preview_actions', 'preview_script_runs'];

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W659 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w659 attachment\n') },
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

function snapshotTables(db, tables = PREVIEW_TABLES) {
  const out = {};
  for (const table of tables) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map((row) => ({ ...row }));
  return out;
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w659-preview-hardening-'));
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
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w659', 'Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p1', 'w1', 'Synthetic Preview Project', 'existing', 'active');
    // The excluded identity/session pair; account ledger is retained.
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)').run('s1', 'u1', '2030-01-01T00:00:00.000Z');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w659', 'u1', 'active', AT, AT);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
  ensureAccountSecurityState(db, { accountId: 'acc_w659', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w659', actor: 'owner:u1', at: T_GRANT });

  const svc = new PreviewService(db);
  const base = {
    projectId: 'p1', previewKind: 'browser', environment: 'synthetic',
    authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
    dataClassification: 'project_confidential', agentName: 'agent-a',
  };
  const sessions = {};
  sessions.active = svc.createSession({ ...base, title: 'Synthetic active preview', currentOperation: 'Synthetic active operation' });
  sessions.ownerControl = svc.createSession({ ...base, title: 'Synthetic owner-control preview', currentOperation: 'Synthetic owner initial operation' });
  svc.takeover(sessions.ownerControl.id);
  sessions.paused = svc.createSession({ ...base, title: 'Synthetic paused preview', currentOperation: 'Synthetic paused operation' });
  svc.pause(sessions.paused.id);
  // Pre-existing open-state end fields must survive via COALESCE.
  db.prepare('UPDATE preview_sessions SET ended_at = ?, ended_reason = ? WHERE id = ?')
    .run(AT, PRIOR_OPEN_REASON, sessions.paused.id);
  sessions.ended = svc.createSession({ ...base, title: 'Synthetic ended preview', currentOperation: 'Synthetic ended operation' });
  svc.end(sessions.ended.id, { reason: ENDED_REASON });
  sessions.revoked = svc.createSession({ ...base, title: 'Synthetic revoked preview', currentOperation: 'Synthetic revoked operation' });
  svc.revoke(sessions.revoked.id, { reason: REVOKED_REASON });

  // Preview child rows: append-only events (already created by the service),
  // a capture with an owner "open" review annotation, a completed action and a
  // completed script run. None is an operable state and all must be preserved.
  db.prepare(`INSERT INTO preview_captures(id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('cap_w659', sessions.active.id, 'p1', 'https://synthetic.example.invalid/shot',
    `previews/${sessions.active.id}/cap_w659.png`, 1280, 900, 17, AT, 'owner', AT);
  db.prepare(`INSERT INTO preview_annotations(id,capture_id,session_id,project_id,x_percent,y_percent,comment,severity,status,author,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('ann_w659', 'cap_w659', sessions.active.id, 'p1', 10.5, 20, 'Synthetic review note',
    'medium', 'open', 'owner', AT, AT);
  db.prepare(`INSERT INTO preview_actions(id,session_id,project_id,action_type,target,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('act_w659', sessions.active.id, 'p1', 'navigate',
    'https://synthetic.example.invalid/', 'completed', 'https://synthetic.example.invalid/', 'Synthetic page',
    'Synthetic text', null, 'owner', AT, '[]');
  db.prepare(`INSERT INTO preview_script_runs(id,session_id,project_id,steps_json,status,final_url,title,text_snippet,error,actor,created_at,blocked_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('run_w659', sessions.active.id, 'p1', '[{"type":"wait","ms":1}]',
    'completed', 'https://synthetic.example.invalid/', 'Synthetic page', 'Synthetic text', null, 'owner', AT, '[]');

  const previewSnapshot = snapshotTables(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, live, outDir, dbPath, sessions, previewSnapshot };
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

test('W581-F4: isolated restore revokes open preview_sessions (active/owner_control/paused), preserves terminal preview history and child evidence, and denies restored operations', {
  timeout: 300_000,
}, async (t) => {
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('preview_sessions'), true);
  const fixture = createFixture(t);
  const { sessions } = fixture;
  const openIds = [sessions.active.id, sessions.ownerControl.id, sessions.paused.id];
  const sourceRead = new DatabaseSync(fixture.dbPath, { readOnly: true });
  let sourceRows;
  try {
    sourceRows = snapshotTables(sourceRead);
  } finally {
    sourceRead.close();
  }
  assert.deepEqual(sourceRows.preview_sessions.map((row) => row.status).sort(), ['active', 'ended', 'owner_control', 'paused', 'revoked']);
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w659-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });

  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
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
  assert.equal(report.hardening.applied, true);
  assert.equal(report.hardening.transactional, true);
  assert.equal(report.hardening.at, RESTORE_ISO);
  assert.equal(report.hardening.totals.tablesInPolicy, 26);
  assert.equal(report.hardening.totals.tablesChanged, 1);
  assert.equal(report.hardening.totals.rowsChanged, 3);
  const previewTransform = report.hardening.transformations.find((entry) => entry.table === 'preview_sessions');
  assert.ok(previewTransform, 'preview_sessions is in the hardening policy report');
  assert.equal(previewTransform.present, true);
  assert.equal(previewTransform.changedCount, 3);
  assert.deepEqual(previewTransform.changedRows.slice().sort(), openIds.slice().sort());
  assert.deepEqual(previewTransform.columns.slice().sort(), ['control_owner', 'current_operation', 'ended_at', 'ended_reason', 'status', 'updated_at']);
  assert.equal(previewTransform.changedRowDigests.length, 3);
  assert.match(report.hardening.schemaNotes.previewSessions, /revoked/);
  assert.match(report.hardening.schemaNotes.previewSessions, /preview_events/);
  // No child preview_* table is part of the hardening allow-list; only the
  // session control row is rewritten.
  for (const child of PREVIEW_TABLES.filter((name) => name !== 'preview_sessions')) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(child), false);
    assert.equal(report.hardening.transformations.some((entry) => entry.table === child), false);
  }
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].hardening.totals.rowsChanged, 3);
  assert.deepEqual(receipts[1].hardening.transformations.find((entry) => entry.table === 'preview_sessions').changedRows.slice().sort(), openIds.slice().sort());

  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  let restoredRows;
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);
    restoredRows = snapshotTables(targetDb);
    assert.equal(restoredRows.preview_sessions.length, 5);
    const byId = Object.fromEntries(restoredRows.preview_sessions.map((row) => [row.id, row]));
    // active / owner_control / paused are all revoked and owner-controlled.
    for (const id of openIds) {
      const row = byId[id];
      assert.equal(row.status, 'revoked');
      assert.equal(row.control_owner, 'owner');
      assert.equal(row.current_operation, null);
      assert.equal(row.updated_at, RESTORE_ISO);
      assert.ok(row.ended_at);
      assert.ok(row.ended_reason);
    }
    assert.equal(byId[sessions.active.id].ended_at, RESTORE_ISO);
    assert.equal(byId[sessions.active.id].ended_reason, HARDENING_REASON);
    assert.equal(byId[sessions.ownerControl.id].ended_at, RESTORE_ISO);
    assert.equal(byId[sessions.ownerControl.id].ended_reason, HARDENING_REASON);
    // Pre-existing open-state ended fields survive COALESCE.
    assert.equal(byId[sessions.paused.id].ended_at, AT);
    assert.equal(byId[sessions.paused.id].ended_reason, PRIOR_OPEN_REASON);
    assert.equal(targetDb.prepare("SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active','owner_control','paused')").get().c, 0);

    // Terminal ended/revoked rows keep their complete history (including
    // control_owner and any leftover current_operation text).
    const sourceById = Object.fromEntries(sourceRows.preview_sessions.map((row) => [row.id, row]));
    assert.deepEqual(byId[sessions.ended.id], sourceById[sessions.ended.id]);
    assert.deepEqual(byId[sessions.revoked.id], sourceById[sessions.revoked.id]);
    assert.equal(byId[sessions.ended.id].status, 'ended');
    assert.equal(byId[sessions.ended.id].ended_reason, ENDED_REASON);
    assert.equal(byId[sessions.revoked.id].status, 'revoked');
    assert.equal(byId[sessions.revoked.id].ended_reason, REVOKED_REASON);

    // Every preview_* child table is preserved row-for-row (events are
    // append-only; capture/annotation/action/script evidence is untouched;
    // open annotations are review state, not operability).
    for (const child of PREVIEW_TABLES.filter((name) => name !== 'preview_sessions')) {
      assert.deepEqual(restoredRows[child], sourceRows[child], `${child} is preserved unchanged`);
    }
    assert.ok(restoredRows.preview_events.length > 0, 'fixture has preview events');
    assert.equal(restoredRows.preview_annotations[0].status, 'open');
  } finally {
    targetDb.close();
  }

  // Report/manifest/audit verification still passes on the hardened target.
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

  // No table outside the hardening allow-list (and the documented excluded row
  // set) changed between the source snapshot and the restored target.
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w659-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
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
  assert.ok(unchangedTables > 0, 'fixture has non-hardening tables compared');
  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  assert.equal(hardeningCheck.hardening.rowsChanged, 3);

  // The full adapter -> restoreDrill evidence path accepts the preview
  // hardening as digest-bound sanctioned change and still passes with 0 blockers.
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w659-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetBefore = { profile: { profileId: 'w659-target', path: realpathSync(targetDir) }, isolated: true, files: [], data: { tables: [] } };
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w659-source', targetProfileId: 'w659-target',
    planId: 'w659-v10-r02-w581-f4-preview-hardening',
    expectedSchema: expectedSchema(), targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'pass', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, true);
  assert.deepEqual(evaluation.report.blockers, []);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, 3);
  assert.equal(evaluation.input.hardening.transformations.length, 1);
  assert.equal(evaluation.input.hardening.transformations[0].table, 'preview_sessions');

  // Deny agent/owner operations on the restored rows through the real preview
  // service, using a read-only DB so a missing gate would surface as an error.
  const denyDb = new DatabaseSync(targetDbPath, { readOnly: true });
  const runnerCalls = { action: 0, capture: 0, script: 0 };
  try {
    const svc = new PreviewService(denyDb, {
      chromePath: '/nonexistent/synthetic-chrome',
      actionRunner: async () => { runnerCalls.action += 1; return { url: 'https://synthetic.example.invalid/', title: 'should not run' }; },
      captureRunner: async () => { runnerCalls.capture += 1; },
      scriptRunner: async () => { runnerCalls.script += 1; return { url: 'https://synthetic.example.invalid/', title: 'should not run' }; },
    });
    for (const id of openIds) {
      assert.throws(() => svc.assertAgentCanOperate(id, { agent: 'agent-a' }), /agent cannot operate/);
      assert.throws(() => svc.assertAgentCanOperate(id, { agent: 'agent-b' }), /agent cannot operate/);
      assert.throws(() => svc.takeover(id), /control state cannot change/);
      assert.throws(() => svc.returnControl(id), /control state cannot change/);
      assert.throws(() => svc.pause(id), /control state cannot change/);
      assert.throws(() => svc.resume(id), /control state cannot change/);
      assert.throws(() => svc.addInstruction(id, { instruction: 'late instruction' }), /control state cannot change/);
      assert.throws(() => svc.end(id), /revoked preview session cannot be ended/);
      assert.equal(svc.revoke(id, { reason: 'late revoke' }).status, 'revoked');
      await assert.rejects(() => svc.navigate(id, { url: 'https://synthetic.example.invalid/' }), /action requires an active session/);
      await assert.rejects(() => svc.runSteps(id, { steps: [{ type: 'wait', ms: 1 }] }), /action requires an active session/);
      await assert.rejects(() => svc.capture(id, { url: 'https://synthetic.example.invalid/' }), /capture requires an active session/);
    }
    assert.deepEqual(runnerCalls, { action: 0, capture: 0, script: 0 }, 'no browser/capture runner was invoked on restored rows');
    assert.deepEqual(snapshotTables(denyDb), restoredRows, 'denied operations did not mutate any preview table');
  } finally {
    denyDb.close();
  }
  // Still verifiable after the denied-operation attempts.
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);

  // Post-seal re-activation is refused by the authoritative manifest verifier.
  const tamperDir = join(fixture.root, 'restore-target-tampered');
  cpSync(targetDir, tamperDir, { recursive: true });
  const tamperDb = new DatabaseSync(join(tamperDir, 'shall-control-center.db'));
  try {
    tamperDb.prepare("UPDATE preview_sessions SET status = 'active', control_owner = 'agent' WHERE id = ?").run(sessions.active.id);
  } finally {
    tamperDb.close();
  }
  let tampered = null;
  try {
    verifyRestoreRuntimeManifest({ targetDir: tamperDir });
  } catch (error) {
    tampered = error;
  }
  assert.ok(tampered, 're-activated preview session is detected as manifest tampering');
  assert.equal(tampered.code, E.RUNTIME_MANIFEST_TAMPERED);
  assert.equal(existsSync(join(fixture.root, 'restore-target-tampered', 'restore-audit', 'recovery-report.json')), true);
});
