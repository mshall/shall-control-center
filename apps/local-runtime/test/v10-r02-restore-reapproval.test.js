// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V10 R02 / W581-F4 follow-up — R02-RESTORE-REAPPROVAL.
//
// A restored goal whose append-only goal_approvals row approved its current
// revision BEFORE the restore must not be able to reuse that decision after
// restore (draft activation + claimDispatch, paused resume, archive/restore,
// completed/cancelled/deleted history, verifying complete). The isolated
// restore hardening pass raises a persistent approval watermark in SQLite's
// application metadata (PRAGMA user_version) to the highest goal_approvals
// rowid present at restore time; GoalService accepts only approvals with a
// later rowid. goal_approvals rows stay byte-identical and append-only.
//
// Targeted, keychain-free, synthetic temp SQLite fixtures only: no Keychain /
// SecureStore / credential module, no real account/device/network/deployment,
// no browser and no full test suite.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA,
  ISOLATED_RESTORE_ERROR_CODES,
  createFullDatabaseBackup,
  readRestoredGoalApprovalReconciliation,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
import { GoalService } from '../../../packages/shall-product/src/goals.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w696-restore-reapproval-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W696 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w696 attachment\n') },
]);

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function rowsFrom(db, table) {
  return db.prepare(`SELECT * FROM "${table}" ORDER BY rowid ASC`).all().map((row) => ({ ...row }));
}

function goalInput(title, overrides = {}) {
  return {
    actorId: 'u1', workspaceId: 'w1', projectId: 'p1',
    title, objective: 'Synthetic R02 restore reapproval objective',
    acceptanceCriteria: [{ id: 'crit_1', text: 'fresh owner approval is required after restore', weight: 1 }],
    scope: ['synthetic scope'], exclusions: ['synthetic exclusions'], priority: 'high',
    budget: { limitUsd: 10 }, deadlineAt: '2026-12-31T00:00:00.000Z',
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['dispatch', 'resume', 'complete'] },
    checkpoints: [], requiredCredentials: [], maxRounds: 10,
    ...overrides,
  };
}

function goalError(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.stack}`);
    return error;
  }
  assert.fail(`expected ${code} but no error was thrown`);
}

function seedWorkspace(db) {
  db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w696', 'Synthetic Tenant');
  db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
  db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
  db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
    .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
  db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
  db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
    .run('p1', 'w1', 'Synthetic W696 Project', 'existing', 'active');
  db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run('acc_w696', 'u1', 'active', AT, AT);
  db.prepare('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run('mem_w696', 'acc_w696', 'o1', 'active', AT, AT);
  db.prepare('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)')
    .run('mem_w696', 'org_owner', AT);
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w696-reapproval-'));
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
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0, 'a never-restored DB has epoch 0');
  db.exec('BEGIN');
  try {
    seedWorkspace(db);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
  ensureAccountSecurityState(db, { accountId: 'acc_w696', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w696', actor: 'owner:u1', at: T_GRANT });

  const goals = new GoalService(db, { now: () => AT, maxOngoingGoals: 100 });
  const ids = {};
  const approve = (goalId, scope, note) => goals.approve({ goalId, actorId: 'u1', scope, decision: 'approved', note });

  // 1. draft goal with an approved current-revision dispatch decision.
  ids.draftDispatch = goals.create(goalInput('Synthetic draft dispatch reapproval')).id;
  approve(ids.draftDispatch, 'dispatch', 'SYNTH_W696_DRAFT_PRE');

  // 2. paused goal with an approved resume decision.
  ids.pausedResume = goals.create(goalInput('Synthetic paused resume reapproval')).id;
  goals.activate({ goalId: ids.pausedResume, actorId: 'u1' });
  goals.pause({ goalId: ids.pausedResume, actorId: 'u1' });
  approve(ids.pausedResume, 'resume', 'SYNTH_W696_PAUSED_RESUME_PRE');

  // 3. paused goal with BOTH resume and dispatch approved: after a fresh resume
  //    approval the OLD dispatch decision must still not dispatch.
  ids.pausedResumeDispatch = goals.create(goalInput('Synthetic paused resume+dispatch reapproval')).id;
  goals.activate({ goalId: ids.pausedResumeDispatch, actorId: 'u1' });
  goals.pause({ goalId: ids.pausedResumeDispatch, actorId: 'u1' });
  approve(ids.pausedResumeDispatch, 'resume', 'SYNTH_W696_PAUSED_BOTH_RESUME_PRE');
  approve(ids.pausedResumeDispatch, 'dispatch', 'SYNTH_W696_PAUSED_BOTH_DISPATCH_PRE');

  // 4. archived goal with an approved resume decision (restore() -> paused).
  ids.archivedResume = goals.create(goalInput('Synthetic archived resume reapproval')).id;
  goals.activate({ goalId: ids.archivedResume, actorId: 'u1' });
  goals.pause({ goalId: ids.archivedResume, actorId: 'u1' });
  approve(ids.archivedResume, 'resume', 'SYNTH_W696_ARCHIVED_PRE');
  goals.archive({ goalId: ids.archivedResume, actorId: 'u1' });

  // 5. deleted goal with an approved resume decision.
  ids.deletedResume = goals.create(goalInput('Synthetic deleted resume reapproval')).id;
  goals.activate({ goalId: ids.deletedResume, actorId: 'u1' });
  goals.pause({ goalId: ids.deletedResume, actorId: 'u1' });
  approve(ids.deletedResume, 'resume', 'SYNTH_W696_DELETED_PRE');
  goals.delete({ goalId: ids.deletedResume, actorId: 'u1', reason: 'synthetic delete' });

  // 6. completed goal with an approved resume decision (archive/restore reachable).
  ids.completedResume = goals.create(goalInput('Synthetic completed resume reapproval')).id;
  goals.activate({ goalId: ids.completedResume, actorId: 'u1' });
  goals.pause({ goalId: ids.completedResume, actorId: 'u1' });
  approve(ids.completedResume, 'resume', 'SYNTH_W696_COMPLETED_PRE');
  db.prepare("UPDATE goals SET state = 'completed' WHERE id = ?").run(ids.completedResume);

  // 7. cancelled goal with an approved resume decision.
  ids.cancelledResume = goals.create(goalInput('Synthetic cancelled resume reapproval')).id;
  goals.activate({ goalId: ids.cancelledResume, actorId: 'u1' });
  goals.pause({ goalId: ids.cancelledResume, actorId: 'u1' });
  approve(ids.cancelledResume, 'resume', 'SYNTH_W696_CANCELLED_PRE');
  goals.transition({ goalId: ids.cancelledResume, actorId: 'u1', to: 'cancelled', reason: 'synthetic cancel' });

  // 8. verifying goal (criteria verified) with approved resume + complete decisions.
  ids.verifyingComplete = goals.create(goalInput('Synthetic verifying complete reapproval')).id;
  goals.activate({ goalId: ids.verifyingComplete, actorId: 'u1' });
  const evidence = goals.addEvidence({
    goalId: ids.verifyingComplete, actorId: 'u1', criterionId: 'crit_1', kind: 'test', title: 'synthetic criterion evidence',
  });
  goals.verifyCriterion({ goalId: ids.verifyingComplete, actorId: 'u1', criterionId: 'crit_1', evidenceId: evidence.id });
  approve(ids.verifyingComplete, 'resume', 'SYNTH_W696_VERIFYING_RESUME_PRE');
  approve(ids.verifyingComplete, 'complete', 'SYNTH_W696_VERIFYING_COMPLETE_PRE');
  goals.transition({ goalId: ids.verifyingComplete, actorId: 'u1', to: 'waiting' });
  goals.transition({ goalId: ids.verifyingComplete, actorId: 'u1', to: 'verifying' });

  // 9. active goal with an approved dispatch decision: hardening pauses it.
  ids.activeDispatch = goals.create(goalInput('Synthetic active dispatch reapproval')).id;
  goals.activate({ goalId: ids.activeDispatch, actorId: 'u1' });
  approve(ids.activeDispatch, 'dispatch', 'SYNTH_W696_ACTIVE_DISPATCH_PRE');

  assert.equal(goals.get({ goalId: ids.draftDispatch, actorId: 'u1' }).state, 'draft');
  assert.equal(goals.get({ goalId: ids.activeDispatch, actorId: 'u1' }).state, 'active');
  assert.equal(goals.get({ goalId: ids.verifyingComplete, actorId: 'u1' }).state, 'verifying');

  const sourceApprovals = rowsFrom(db, 'goal_approvals');
  const sourceApprovalTriggerNames = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'goal_approvals' ORDER BY name",
  ).all().map((row) => row.name);
  const sourceMaxRowid = Number(db.prepare('SELECT MAX(rowid) AS m FROM goal_approvals').get().m);
  assert.equal(sourceApprovals.length, 11);
  assert.equal(sourceMaxRowid, 11);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, live, outDir, dbPath, ids, sourceApprovals, sourceMaxRowid, sourceApprovalTriggerNames };
}

test('R02-RESTORE-REAPPROVAL: restore raises the approval watermark; pre-restore approvals are inert for every goal state until the owner records a fresh explicit approval', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t);
  const { ids } = fixture;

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
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));

  // --- the restore epoch is the highest pre-restore goal_approvals rowid ---
  assert.equal(report.goalApprovalReconciliation.restoreEpoch, fixture.sourceMaxRowid);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 11);
  assert.equal(report.goalApprovalReconciliation.pendingGoals.length, 9);
  assert.equal(report.runtimeManifest.goalApprovalReconciliation.restoreEpoch, fixture.sourceMaxRowid);
  assert.deepEqual(report.runtimeManifest.goalApprovalReconciliation, report.goalApprovalReconciliation);
  assert.equal(report.hardening.goalApprovalEpoch.schema, ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA);
  assert.equal(report.hardening.goalApprovalEpoch.previousEpoch, 0);
  assert.equal(report.hardening.goalApprovalEpoch.epoch, fixture.sourceMaxRowid);
  assert.equal(report.hardening.goalApprovalEpoch.changed, true);
  assert.equal(report.hardening.goalApprovalEpoch.approvalRows, fixture.sourceApprovals.length);
  assert.equal(report.hardening.goalApprovalEpoch.invalidatedApprovals, fixture.sourceApprovals.length);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.equal(report.hardening.totals.tablesChanged, 1, 'only the goals row-hardening rule changed rows; the epoch is not a row');
  assert.equal(report.hardening.totals.rowsChanged, 2, 'only the active and verifying goals were paused');
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  const manifestCheck = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(manifestCheck.ok, true, JSON.stringify(manifestCheck.problems));
  assert.deepEqual(manifestCheck.goalApprovalReconciliation, report.goalApprovalReconciliation);

  // --- the immutable ledger is untouched and the epoch is persisted ---
  const targetRead = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(rowsFrom(targetRead, 'goal_approvals'), fixture.sourceApprovals, 'goal_approvals is byte-identical');
    assert.deepEqual(rowsFrom(targetRead, 'goal_approvals').map((row) => row.id).sort(),
      fixture.sourceApprovals.map((row) => row.id).sort());
    assert.equal(targetRead.prepare('PRAGMA user_version').get().user_version, fixture.sourceMaxRowid);
    assert.deepEqual(targetRead.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'goal_approvals' ORDER BY name",
    ).all().map((row) => row.name), fixture.sourceApprovalTriggerNames);
    assert.equal(targetRead.prepare('SELECT COUNT(*) AS c FROM goals').get().c, 9);
    assert.equal(targetRead.prepare('SELECT COUNT(*) AS c FROM goal_revisions').get().c, 9, 'no silent revision is created');
  } finally {
    targetRead.close();
  }
  // Hardening still pauses the ongoing states and stamping the reason is unchanged.
  const targetState = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    for (const goalId of [ids.activeDispatch, ids.verifyingComplete]) {
      const row = targetState.prepare('SELECT state, dispatch_frozen, state_reason FROM goals WHERE id = ?').get(goalId);
      assert.equal(row.state, 'paused');
      assert.equal(row.dispatch_frozen, 1);
      assert.equal(row.state_reason, 'isolated restore: pending owner reconciliation');
    }
    for (const [goalId, expected] of [
      [ids.draftDispatch, 'draft'], [ids.archivedResume, 'archived'], [ids.deletedResume, 'deleted'],
      [ids.completedResume, 'completed'], [ids.cancelledResume, 'cancelled'], [ids.pausedResume, 'paused'],
    ]) {
      assert.equal(targetState.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, expected);
    }
  } finally {
    targetState.close();
  }

  // --- writable probe copy: old approvals cannot claim/resume/dispatch/complete ---
  const probePath = join(fixture.root, 'reapproval-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  let probeFinalMaxRowid = 0;
  const probe = new DatabaseSync(probePath);
  try {
    const goals = new GoalService(probe, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
    const approvalCount = () => Number(probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals').get().c);
    const approvalsAtRestore = approvalCount();
    assert.equal(approvalsAtRestore, fixture.sourceApprovals.length);

    // (1) draft: activate is allowed but the old dispatch approval no longer dispatches.
    assert.equal(goals.get({ goalId: ids.draftDispatch, actorId: 'u1' }).approvals.length, 0,
      'the view exposes only approvals still eligible for the current revision');
    assert.equal(goals.activate({ goalId: ids.draftDispatch, actorId: 'u1' }).state, 'active');
    const draftCheck = goals.checkDispatch({ goalId: ids.draftDispatch, actorId: 'u1' });
    assert.equal(draftCheck.allowed, false);
    assert.ok(draftCheck.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    const draftBlocked = goalError(() => goals.claimDispatch({ goalId: ids.draftDispatch, actorId: 'u1' }), 'goals/dispatch-blocked');
    assert.ok(draftBlocked.details.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));

    // (2) paused: resume preflight rejects the old approved resume decision.
    assert.equal(goals.get({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'paused');
    let dry = goals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    let resumeBlocked = goalError(() => goals.resume({ goalId: ids.pausedResume, actorId: 'u1' }), 'goals/resume-blocked');
    assert.ok(resumeBlocked.details.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));

    // (3) paused with both scopes: after a fresh resume approval the old dispatch approval stays inert.
    dry = goals.dryRunResume({ goalId: ids.pausedResumeDispatch, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));

    // (4) archived/deleted/completed/cancelled stay in their state until an explicit restore.
    assert.equal(goals.get({ goalId: ids.archivedResume, actorId: 'u1' }).state, 'archived');
    assert.equal(goals.get({ goalId: ids.deletedResume, actorId: 'u1' }).state, 'deleted');
    assert.equal(goals.get({ goalId: ids.completedResume, actorId: 'u1' }).state, 'completed');
    assert.equal(goals.get({ goalId: ids.cancelledResume, actorId: 'u1' }).state, 'cancelled');

    // (8) verifying was hardened to paused; resume is blocked before any transition.
    assert.equal(goals.get({ goalId: ids.verifyingComplete, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.verifyingComplete, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));

    // (9) active was hardened to paused; its old dispatch approval is inert too.
    assert.equal(goals.get({ goalId: ids.activeDispatch, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.activeDispatch, actorId: 'u1' });
    assert.equal(dry.eligible, false);

    // Blocked attempts/free activation never create an approval row.
    assert.equal(approvalCount(), approvalsAtRestore, 'no silent approval is created while gates are blocked');

    // --- fresh explicit owner approvals now work, and only those are eligible ---
    // (1) draft: fresh dispatch approval.
    assert.equal(approvalCount(), approvalsAtRestore);
    let view = goals.approve({
      goalId: ids.draftDispatch, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W696_DRAFT_FRESH',
    });
    assert.equal(view.approvals.length, 1, 'the view shows the fresh eligible approval only');
    assert.equal(view.approvals[0].note, 'SYNTH_W696_DRAFT_FRESH');
    assert.equal(approvalCount(), approvalsAtRestore + 1);
    assert.equal(goals.checkDispatch({ goalId: ids.draftDispatch, actorId: 'u1' }).allowed, true);
    assert.equal(goals.claimDispatch({ goalId: ids.draftDispatch, actorId: 'u1', resultKey: 'w696-draft' }).claimed, true);

    // (2) paused: fresh resume approval.
    goals.approve({ goalId: ids.pausedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_PAUSED_RESUME_FRESH' });
    dry = goals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' });
    assert.equal(dry.eligible, true, JSON.stringify(dry.blockers));
    assert.equal(goals.resume({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'active');

    // (3) paused with both scopes: fresh resume works, old dispatch is still inert, fresh dispatch works.
    goals.approve({ goalId: ids.pausedResumeDispatch, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_PAUSED_BOTH_RESUME_FRESH' });
    assert.equal(goals.resume({ goalId: ids.pausedResumeDispatch, actorId: 'u1' }).state, 'active');
    let check = goals.checkDispatch({ goalId: ids.pausedResumeDispatch, actorId: 'u1' });
    assert.equal(check.allowed, false, 'the fresh resume approval must not unlock the pre-restore dispatch approval');
    assert.ok(check.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    const beforeFreshDispatch = approvalCount();
    goalError(() => goals.claimDispatch({ goalId: ids.pausedResumeDispatch, actorId: 'u1', resultKey: 'w696-both-blocked' }), 'goals/dispatch-blocked');
    assert.equal(approvalCount(), beforeFreshDispatch);
    goals.approve({ goalId: ids.pausedResumeDispatch, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W696_PAUSED_BOTH_DISPATCH_FRESH' });
    assert.equal(goals.checkDispatch({ goalId: ids.pausedResumeDispatch, actorId: 'u1' }).allowed, true);
    assert.equal(goals.claimDispatch({ goalId: ids.pausedResumeDispatch, actorId: 'u1', resultKey: 'w696-both' }).claimed, true);

    // (4) archived -> restore -> paused -> fresh resume approval.
    assert.equal(goals.restore({ goalId: ids.archivedResume, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.archivedResume, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    goalError(() => goals.resume({ goalId: ids.archivedResume, actorId: 'u1' }), 'goals/resume-blocked');
    goals.approve({ goalId: ids.archivedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_ARCHIVED_FRESH' });
    assert.equal(goals.resume({ goalId: ids.archivedResume, actorId: 'u1' }).state, 'active');

    // (5) deleted -> restore -> paused -> fresh resume approval.
    assert.equal(goals.restore({ goalId: ids.deletedResume, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.deletedResume, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    goalError(() => goals.resume({ goalId: ids.deletedResume, actorId: 'u1' }), 'goals/resume-blocked');
    goals.approve({ goalId: ids.deletedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_DELETED_FRESH' });
    assert.equal(goals.resume({ goalId: ids.deletedResume, actorId: 'u1' }).state, 'active');

    // (6) completed -> archive -> restore -> paused -> fresh resume approval.
    assert.equal(goals.archive({ goalId: ids.completedResume, actorId: 'u1' }).state, 'archived');
    assert.equal(goals.restore({ goalId: ids.completedResume, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.completedResume, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    goalError(() => goals.resume({ goalId: ids.completedResume, actorId: 'u1' }), 'goals/resume-blocked');
    goals.approve({ goalId: ids.completedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_COMPLETED_FRESH' });
    assert.equal(goals.resume({ goalId: ids.completedResume, actorId: 'u1' }).state, 'active');

    // (7) cancelled -> archive -> restore -> paused -> fresh resume approval.
    assert.equal(goals.archive({ goalId: ids.cancelledResume, actorId: 'u1' }).state, 'archived');
    assert.equal(goals.restore({ goalId: ids.cancelledResume, actorId: 'u1' }).state, 'paused');
    dry = goals.dryRunResume({ goalId: ids.cancelledResume, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    goalError(() => goals.resume({ goalId: ids.cancelledResume, actorId: 'u1' }), 'goals/resume-blocked');
    goals.approve({ goalId: ids.cancelledResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_CANCELLED_FRESH' });
    assert.equal(goals.resume({ goalId: ids.cancelledResume, actorId: 'u1' }).state, 'active');

    // (8) verifying goal: fresh resume approval, then the OLD complete approval is inert;
    //     a fresh complete approval completes the goal.
    goals.approve({ goalId: ids.verifyingComplete, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_VERIFYING_RESUME_FRESH' });
    assert.equal(goals.resume({ goalId: ids.verifyingComplete, actorId: 'u1' }).state, 'active');
    goals.transition({ goalId: ids.verifyingComplete, actorId: 'u1', to: 'waiting' });
    goals.transition({ goalId: ids.verifyingComplete, actorId: 'u1', to: 'verifying' });
    const completeBlocked = goalError(() => goals.complete({ goalId: ids.verifyingComplete, actorId: 'u1' }), 'goals/approval-required');
    assert.ok(completeBlocked.details.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'complete'));
    goals.approve({ goalId: ids.verifyingComplete, actorId: 'u1', scope: 'complete', decision: 'approved', note: 'SYNTH_W696_VERIFYING_COMPLETE_FRESH' });
    assert.equal(goals.complete({ goalId: ids.verifyingComplete, actorId: 'u1', note: 'synthetic complete after fresh approval' }).state, 'completed');

    // (9) active -> hardened paused -> fresh resume approval -> old dispatch is inert -> fresh dispatch.
    goals.approve({ goalId: ids.activeDispatch, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_ACTIVE_RESUME_FRESH' });
    assert.equal(goals.resume({ goalId: ids.activeDispatch, actorId: 'u1' }).state, 'active');
    check = goals.checkDispatch({ goalId: ids.activeDispatch, actorId: 'u1' });
    assert.equal(check.allowed, false);
    assert.ok(check.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    goals.approve({ goalId: ids.activeDispatch, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W696_ACTIVE_DISPATCH_FRESH' });
    assert.equal(goals.checkDispatch({ goalId: ids.activeDispatch, actorId: 'u1' }).allowed, true);

    // --- history/eligibility/proof anchors are truthful ---
    assert.equal(approvalCount(), fixture.sourceApprovals.length + 12,
      'exactly one new row per explicit fresh approval call, none silently created');
    const probeApprovals = rowsFrom(probe, 'goal_approvals');
    assert.deepEqual(probeApprovals.slice(0, fixture.sourceApprovals.length), fixture.sourceApprovals,
      'pre-restore goal_approvals rows stay byte-identical after fresh approvals were appended');
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, fixture.sourceMaxRowid,
      'fresh approvals never move the restore epoch');
    const proof = goals.proof({ goalId: ids.draftDispatch, actorId: 'u1' });
    assert.equal(proof.approvalEpoch, fixture.sourceMaxRowid);
    assert.equal(proof.approvals.length, 2);
    assert.equal(proof.approvals.find((row) => row.note === 'SYNTH_W696_DRAFT_PRE').eligible, false);
    assert.equal(proof.approvals.find((row) => row.note === 'SYNTH_W696_DRAFT_FRESH').eligible, true);
    const proofComplete = goals.proof({ goalId: ids.verifyingComplete, actorId: 'u1' });
    assert.equal(proofComplete.approvals.find((row) => row.note === 'SYNTH_W696_VERIFYING_COMPLETE_PRE').eligible, false);
    assert.equal(proofComplete.approvals.find((row) => row.note === 'SYNTH_W696_VERIFYING_COMPLETE_FRESH').eligible, true);
    for (const goalId of [ids.draftDispatch, ids.verifyingComplete, ids.pausedResumeDispatch]) {
      assert.equal(goals.verifyIntegrity({ goalId, actorId: 'u1' }).ok, true, `goal ${goalId} hash chain still verifies`);
    }

    // Append-only enforcement is intact on the restored target.
    const firstApproval = fixture.sourceApprovals[0];
    assert.throws(() => probe.prepare("UPDATE goal_approvals SET note = 'tampered' WHERE id = ?").run(firstApproval.id),
      /goal_approvals is append-only/);
    assert.throws(() => probe.prepare('DELETE FROM goal_approvals WHERE id = ?').run(firstApproval.id),
      /goal_approvals is append-only/);

    // Fresh approvals supersede the stale decisions: the derived reconciliation
    // no longer reports pending owner reconciliation (the epoch itself is kept).
    const afterFresh = readRestoredGoalApprovalReconciliation(probe);
    assert.equal(afterFresh.restoreEpoch, fixture.sourceMaxRowid);
    assert.equal(afterFresh.pendingOwnerReconciliation, false);
    assert.equal(afterFresh.pendingDecisions, 0);
    assert.deepEqual(afterFresh.pendingGoals, []);
    probeFinalMaxRowid = Number(probe.prepare('SELECT MAX(rowid) AS m FROM goal_approvals').get().m);
    assert.equal(probeFinalMaxRowid, fixture.sourceApprovals.length + 12);
  } finally {
    probe.close();
  }

  // The sealed target itself was never mutated by the probe.
  const finalRead = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(rowsFrom(finalRead, 'goal_approvals'), fixture.sourceApprovals);
    assert.equal(finalRead.prepare('PRAGMA user_version').get().user_version, fixture.sourceMaxRowid);
  } finally {
    finalRead.close();
  }

  // --- second generation: another restore raises the epoch again, so the
  //     approvals that were fresh after the FIRST restore become stale too ---
  const secondLive = join(fixture.root, 'second-live');
  mkdirSync(secondLive, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(secondLive, file.path, file.bytes, file.mode);
  const secondLiveDbPath = join(secondLive, 'shall-control-center.db');
  copyFileSync(probePath, secondLiveDbPath);
  const secondArchive = createFullDatabaseBackup({
    dbPath: secondLiveDbPath, dataDir: secondLive, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date('2026-12-23T11:00:00.000Z'),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: secondArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const secondTargetDir = join(fixture.root, 'restore-target-2');
  const secondRestored = restoreFullDatabaseBackup({
    archivePath: secondArchive.archivePath, passphrase: PASSPHRASE, targetDir: secondTargetDir,
    liveDataDir: secondLive, confirm: true, currentSecurity: SECURITY, now: new Date('2026-12-23T11:30:00.000Z'),
  });
  assert.equal(secondRestored.ok, true);
  const secondReport = JSON.parse(readFileSync(join(secondTargetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
  assert.equal(secondReport.goalApprovalReconciliation.restoreEpoch, probeFinalMaxRowid);
  assert.equal(secondReport.hardening.goalApprovalEpoch.previousEpoch, fixture.sourceMaxRowid,
    'the previous restore epoch is carried in PRAGMA user_version and never lowered');
  assert.equal(secondReport.hardening.goalApprovalEpoch.epoch, probeFinalMaxRowid);
  assert.equal(secondReport.hardening.goalApprovalEpoch.changed, true);
  assert.equal(secondReport.hardening.goalApprovalEpoch.invalidatedApprovals, 12,
    'the twelve approvals that were fresh after the first restore are stale after the second');
  assert.equal(secondReport.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  const secondProbePath = join(fixture.root, 'reapproval-probe-2.sqlite');
  copyFileSync(join(secondTargetDir, 'shall-control-center.db'), secondProbePath);
  const secondProbe = new DatabaseSync(secondProbePath);
  try {
    assert.equal(secondProbe.prepare('PRAGMA user_version').get().user_version, probeFinalMaxRowid);
    const secondGoals = new GoalService(secondProbe, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
    // This goal was active with a fresh (post-first-restore) resume approval before
    // the second restore; hardening paused it and that approval is now stale.
    assert.equal(secondGoals.get({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'paused');
    const dryAgain = secondGoals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' });
    assert.equal(dryAgain.eligible, false);
    assert.ok(dryAgain.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    goalError(() => secondGoals.resume({ goalId: ids.pausedResume, actorId: 'u1' }), 'goals/resume-blocked');
    secondGoals.approve({ goalId: ids.pausedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_SECOND_FRESH' });
    assert.equal(secondGoals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' }).eligible, true);
    assert.equal(secondGoals.resume({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'active');
  } finally {
    secondProbe.close();
  }
});

test('R02-RESTORE-REAPPROVAL: non-restored GoalService approval behavior is unchanged (epoch 0) and a later restore epoch only invalidates approvals that existed at restore time', {
  timeout: 60_000,
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shall-w696-normal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = openStore(join(root, 'normal.sqlite'));
  migrate(db);
  db.exec('BEGIN');
  try {
    seedWorkspace(db);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  const goals = new GoalService(db, { now: () => AT, maxOngoingGoals: 100 });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  const goal = goals.create(goalInput('Synthetic non-restored normal goal'));
  assert.equal(goal.state, 'draft');
  goals.activate({ goalId: goal.id, actorId: 'u1' });
  goals.approve({ goalId: goal.id, actorId: 'u1', scope: 'dispatch', decision: 'approved' });
  goals.approve({ goalId: goal.id, actorId: 'u1', scope: 'resume', decision: 'approved' });
  // Normal behavior: one current-revision approval gates every dispatch/claim and
  // every resume until the revision content changes (the hash-bound contract).
  assert.equal(goals.checkDispatch({ goalId: goal.id, actorId: 'u1' }).allowed, true);
  assert.equal(goals.claimDispatch({ goalId: goal.id, actorId: 'u1', resultKey: 'normal-1' }).claimed, true);
  assert.equal(goals.checkDispatch({ goalId: goal.id, actorId: 'u1' }).allowed, true, 'the same approval still covers the next dispatch');
  assert.equal(goals.claimDispatch({ goalId: goal.id, actorId: 'u1', resultKey: 'normal-2' }).claimed, true);
  goals.pause({ goalId: goal.id, actorId: 'u1' });
  assert.equal(goals.dryRunResume({ goalId: goal.id, actorId: 'u1' }).eligible, true);
  assert.equal(goals.resume({ goalId: goal.id, actorId: 'u1' }).state, 'active');
  assert.equal(goals.checkDispatch({ goalId: goal.id, actorId: 'u1' }).allowed, true,
    'approvals written on a never-restored DB stay eligible across transitions (user_version is 0)');
  const view = goals.get({ goalId: goal.id, actorId: 'u1' });
  assert.equal(view.approvals.length, 2);
  assert.equal(view.approvals.every((item) => item.decision === 'approved'), true);

  // Simulate only the watermark an isolated restore writes: approvals at or below
  // the epoch become inert, while an approval appended after it is eligible.
  const maxRowid = Number(db.prepare('SELECT MAX(rowid) AS m FROM goal_approvals').get().m);
  db.exec(`PRAGMA user_version = ${maxRowid}`);
  const blocked = goals.checkDispatch({ goalId: goal.id, actorId: 'u1' });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
  assert.equal(goals.get({ goalId: goal.id, actorId: 'u1' }).approvals.length, 0);
  goals.approve({ goalId: goal.id, actorId: 'u1', scope: 'dispatch', decision: 'approved' });
  assert.equal(goals.checkDispatch({ goalId: goal.id, actorId: 'u1' }).allowed, true);
  db.close();
});

// W697-F1 (Low, defense-in-depth): a negative/out-of-range PRAGMA user_version
// is corrupt metadata, never "never restored". Both readers used to coerce it
// to 0, which re-enabled every pre-restore approval. They now fail closed; the
// restore writer already rejects the value and the sealed manifest rejects a
// tampered target. Fresh-approval semantics are untouched.
test('R02-RESTORE-REAPPROVAL W697-F1: negative/out-of-range PRAGMA user_version is corrupt — both epoch readers fail closed, no old approval is eligible, writer and sealed manifest reject', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t);
  const { ids } = fixture;

  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const targetDir = join(fixture.root, 'w697-f1-target');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

  // --- real negative user_version on a probe copy: both readers fail closed ---
  const probePath = join(fixture.root, 'w697-f1-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  try {
    // Sanity with the valid restoreEpoch: the pre-restore approval is stale.
    const healthy = new GoalService(probe, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
    assert.equal(healthy.get({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'paused');
    assert.equal(healthy.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' }).eligible, false);

    probe.exec('PRAGMA user_version = -1');
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, -1);
    const goals = new GoalService(probe, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
    const attempts = [
      () => goals.get({ goalId: ids.pausedResume, actorId: 'u1' }),
      () => goals.get({ goalId: ids.draftDispatch, actorId: 'u1' }),
      () => goals.dryRunResume({ goalId: ids.draftDispatch, actorId: 'u1' }),
      () => goals.resume({ goalId: ids.pausedResume, actorId: 'u1' }),
      () => goals.checkDispatch({ goalId: ids.draftDispatch, actorId: 'u1' }),
      () => goals.claimDispatch({ goalId: ids.draftDispatch, actorId: 'u1' }),
      () => goals.approve({ goalId: ids.pausedResume, actorId: 'u1', scope: 'resume', decision: 'approved' }),
    ];
    for (const attempt of attempts) {
      assert.throws(attempt, (error) => error?.code === 'goals/integrity'
        && /goal approval restore epoch \(PRAGMA user_version\) is corrupt/.test(error.message));
    }
    assert.equal(Number(probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals').get().c), fixture.sourceApprovals.length,
      'the failed approve() transaction rolled back: no approval row was appended');

    // ReadRestoredGoalApprovalReconciliation (the other reader) rejects too.
    assert.throws(() => readRestoredGoalApprovalReconciliation(probe),
      /goal approval restore epoch \(PRAGMA user_version\) is corrupt/);

    // Out-of-range/non-integer values the signed 32-bit column cannot express
    // (or a mocked driver could return) are also rejected by both readers.
    for (const bad of [2147483648, Number.MAX_SAFE_INTEGER, 1.5, Number.NaN]) {
      const wrapped = {
        prepare(sql) {
          if (String(sql).trim() === 'PRAGMA user_version') return { get: () => ({ user_version: bad }) };
          return probe.prepare(sql);
        },
        exec(sql) { return probe.exec(sql); },
        get isTransaction() { return probe.isTransaction; },
      };
      const wrappedGoals = new GoalService(wrapped, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
      assert.throws(() => wrappedGoals.get({ goalId: ids.pausedResume, actorId: 'u1' }),
        (error) => error?.code === 'goals/integrity', `GoalService must reject corrupt epoch ${String(bad)}`);
      assert.throws(() => readRestoredGoalApprovalReconciliation(wrapped),
        /goal approval restore epoch \(PRAGMA user_version\) is corrupt/, `reader must reject corrupt epoch ${String(bad)}`);
    }
  } finally {
    probe.close();
  }

  // --- the sealed runtime manifest still rejects a corrupt target epoch ---
  const tamperDb = new DatabaseSync(targetDbPath);
  try {
    tamperDb.exec('PRAGMA user_version = -1');
  } finally {
    tamperDb.close();
  }
  assert.throws(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    (error) => error?.code === ISOLATED_RESTORE_ERROR_CODES.RUNTIME_MANIFEST_TAMPERED
      && /goal approval restore epoch \(PRAGMA user_version\) is corrupt/.test(error.message));

  // --- the restore writer rejects a source with a corrupt epoch, with no target ---
  const badLive = join(fixture.root, 'w697-f1-bad-epoch-live');
  mkdirSync(badLive, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(badLive, file.path, file.bytes, file.mode);
  const badDbPath = join(badLive, 'shall-control-center.db');
  copyFileSync(fixture.dbPath, badDbPath);
  const badDb = new DatabaseSync(badDbPath);
  try {
    badDb.exec('PRAGMA user_version = -1');
  } finally {
    badDb.close();
  }
  const badArchive = createFullDatabaseBackup({
    dbPath: badDbPath, dataDir: badLive, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: badArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const badTargetDir = join(fixture.root, 'w697-f1-bad-epoch-target');
  let writerError = null;
  try {
    restoreFullDatabaseBackup({
      archivePath: badArchive.archivePath, passphrase: PASSPHRASE, targetDir: badTargetDir,
      liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
    });
  } catch (error) {
    writerError = error;
  }
  assert.equal(writerError?.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(writerError.message, /goal approval restore epoch/);
  assert.equal(existsSync(badTargetDir), false, 'the writer rejects before publishing a target');

  // Fresh-approval semantics on a healthy target are unchanged by this hardening:
  // re-verify the original restored target's fresh approval path on a clean copy.
  const freshProbePath = join(fixture.root, 'w697-f1-fresh-probe.sqlite');
  copyFileSync(targetDbPath, freshProbePath);
  const freshProbe = new DatabaseSync(freshProbePath);
  try {
    // Undo only the tamper on this separate copy to prove a valid epoch still permits fresh approvals.
    freshProbe.exec(`PRAGMA user_version = ${fixture.sourceMaxRowid}`);
    const freshGoals = new GoalService(freshProbe, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
    assert.equal(freshGoals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' }).eligible, false);
    freshGoals.approve({ goalId: ids.pausedResume, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_FRESH' });
    assert.equal(freshGoals.dryRunResume({ goalId: ids.pausedResume, actorId: 'u1' }).eligible, true);
    assert.equal(freshGoals.resume({ goalId: ids.pausedResume, actorId: 'u1' }).state, 'active');
  } finally {
    freshProbe.close();
  }
});
