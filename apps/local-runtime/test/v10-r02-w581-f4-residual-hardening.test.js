// V10 R02 / W581-F4 residual follow-up (R02-W581-F4-RESIDUAL).
//
// Targeted, keychain-free only: synthetic temp SQLite fixtures, no Keychain /
// SecureStore / credential module, no real account/device/network/deployment,
// no browser and no full test suite.
//
// Advances the w680 26-table policy to 39 tables by hardening the 13 residual
// live-ish authority/claim tables with UPDATE-only rules (row counts and SQLite
// invariants preserved), and adds an explicit restore-drill BLOCKER for the
// immutable, append-only goal_approvals history: the restore drill must block
// until fresh explicit owner approval. R02-RESTORE-REAPPROVAL (W696) additionally
// makes the runtime enforce it: restore hardening records the highest
// goal_approvals.rowid in PRAGMA user_version and GoalService accepts only
// approvals appended after that restore epoch, so pre-restore decisions can no
// longer satisfy a gate after an explicit owner transition.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { RESTORE_DRILL_HARDENING_TABLES } from '../../../packages/shall-product/src/restoreDrill.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA,
  ISOLATED_RESTORE_HARDENING_TABLES,
  createFullDatabaseBackup,
  readRestoredGoalApprovalReconciliation,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRestoreHardening,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';
import { GoalService } from '../../../packages/shall-product/src/goals.js';
import { CommercialReadinessService } from '../../../packages/shall-product/src/commercialReadiness.js';
import { GameStudioService } from '../../../packages/shall-product/src/gameStudio.js';
import { MissionService } from '../../../packages/shall-product/src/missions.js';
import { AgentOrg } from '../../../packages/shall-agents/src/index.js';
import { listAgentInventory, setAgentEnabled } from '../../../packages/shall-providers/src/discovery.js';
import { gatherCandidates } from '../../../packages/shall-router/src/index.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w693-residual-hardening-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');

const CHAMPION_SENTINEL = '__shall-isolated-restore-revoked-champion__';
const ENTITLEMENT_PREFIX = '__shall-isolated-restore-revoked-entitlement__:';
const PENDING_BLOCKER_CODE = 'restoreDrill/goal_approvals_pending_owner_reconciliation';

const NEW_POLICY_TABLES = Object.freeze([
  'agent_definitions', 'agent_integrations', 'feature_overrides', 'game_budgets',
  'game_monetization_policies', 'game_sandbox_entitlements', 'game_sandbox_wallets',
  'model_champions', 'model_installations', 'objectives', 'project_agent_availability',
  'providers', 'tenant_plans',
]);

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W693 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w693 attachment\n') },
]);

function sha256Hex(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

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
    title, objective: 'Synthetic W581-F4 residual hardening objective',
    acceptanceCriteria: [{ id: 'crit_1', text: 'approval is re-required after restore', weight: 1 }],
    scope: ['synthetic scope'], exclusions: ['synthetic exclusions'], priority: 'high',
    budget: { limitUsd: 10 }, deadlineAt: '2026-12-31T00:00:00.000Z',
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['resume'] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
    ...overrides,
  };
}

function rowsFrom(db, table) {
  return db.prepare(`SELECT * FROM "${table}"`).all().map((row) => ({ ...row }));
}

function createFixture(t, {
  withPendingApproval = true,
  withDraftDispatchApproval = false,
  terminalApprovalDecision = 'approved',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w693-f4-residual-'));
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
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w693', 'Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p1', 'w1', 'Synthetic W693 Project', 'existing', 'active');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w693', 'u1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('mem_w693', 'acc_w693', 'o1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)')
      .run('mem_w693', 'org_owner', AT);
    db.prepare('INSERT INTO devices(id,user_id,name,state,enrolled_at) VALUES (?,?,?,?,?)')
      .run('d1', 'u1', 'Synthetic W693 Device', 'online', AT);
    db.prepare('INSERT INTO work_items(id,project_id,kind,title) VALUES (?,?,?,?)')
      .run('wi1', 'p1', 'task', 'Synthetic work item');
    db.prepare('INSERT INTO models(id,source,identifier,publisher,lifecycle) VALUES (?,?,?,?,?)')
      .run('m1', 'ollama', 'llama-synthetic', 'Synthetic', 'active');
    db.prepare('INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('gp1', 'p1', 'Synthetic Game One', 'Synthetic game concept', AT, AT);
    db.prepare('INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('gp2', 'p1', 'Synthetic Game Two', 'Synthetic game concept', AT, AT);

    // agent_definitions: active -> paused; an already-paused row is history.
    db.prepare('INSERT INTO agent_definitions(id,org_id,name,role,lifecycle_status) VALUES (?,?,?,?,?)')
      .run('ag_active', 'o1', 'Synthetic Active Agent', 'backend_engineer', 'active');
    db.prepare('INSERT INTO agent_definitions(id,org_id,name,role,lifecycle_status) VALUES (?,?,?,?,?)')
      .run('ag_paused', 'o1', 'Synthetic Paused Agent', 'reviewer', 'paused');

    // agent_integrations: enabled+selected, selected-only, and clean (untouched).
    const insertIntegration = db.prepare(`INSERT INTO agent_integrations(
      agent_key, display_name, vendor, category, cost_category, local_or_remote, installed,
      health_status, compatibility, metadata_json, enabled, selected, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    insertIntegration.run('ai_enabled', 'Synthetic Enabled Agent', 'synthetic', 'cli', 'free', 'local', 1,
      'available', 'compatible', '{"synthetic":"ai_enabled"}', 1, 1, AT);
    insertIntegration.run('ai_selected_only', 'Synthetic Selected Agent', 'synthetic', 'cli', 'free', 'local', 1,
      'available', 'compatible', '{"synthetic":"ai_selected_only"}', 0, 1, AT);
    insertIntegration.run('ai_off', 'Synthetic Off Agent', 'synthetic', 'cli', 'free', 'local', 1,
      'available', 'compatible', '{"synthetic":"ai_off"}', 0, 0, AT);

    // feature_overrides: enabled override + disabled override (history).
    db.prepare(`INSERT INTO feature_overrides(id,tenant_id,feature_key,enabled,limit_value,source,expires_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run('fo_on', 't1', 'proactive_intelligence', 1, 3, 'contract', '2030-01-01T00:00:00.000Z', 'owner', AT, AT);
    db.prepare(`INSERT INTO feature_overrides(id,tenant_id,feature_key,enabled,limit_value,source,expires_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run('fo_off', 't1', 'missions', 0, null, 'manual_override', null, 'owner', AT, AT);

    // Economic/game state: one live family for gp1, one already-zero family for gp2.
    db.prepare('INSERT INTO game_budgets(game_id,monthly_limit_cents,spent_cents,currency,updated_at) VALUES (?,?,?,?,?)')
      .run('gp1', 5000, 125, 'USD', AT);
    db.prepare('INSERT INTO game_budgets(game_id,monthly_limit_cents,spent_cents,currency,updated_at) VALUES (?,?,?,?,?)')
      .run('gp2', 0, 0, 'USD', AT);
    db.prepare(`INSERT INTO game_monetization_policies(game_id,sandbox_enabled,currency,real_payments_enabled,ads_enabled,updated_at)
      VALUES (?,?,?,?,?,?)`).run('gp1', 1, 'sparks', 0, 0, AT);
    db.prepare(`INSERT INTO game_monetization_policies(game_id,sandbox_enabled,currency,real_payments_enabled,ads_enabled,updated_at)
      VALUES (?,?,?,?,?,?)`).run('gp2', 0, 'sparks', 0, 0, AT);
    db.prepare('INSERT INTO game_sandbox_entitlements(game_id,product_id,source,granted_at) VALUES (?,?,?,?)')
      .run('gp1', 'twilight_frame', 'sandbox_purchase', AT);
    db.prepare('INSERT INTO game_sandbox_entitlements(game_id,product_id,source,granted_at) VALUES (?,?,?,?)')
      .run('gp1', 'lantern_trail', 'sandbox_purchase', AT);
    db.prepare('INSERT INTO game_sandbox_entitlements(game_id,product_id,source,granted_at) VALUES (?,?,?,?)')
      .run('gp2', 'twilight_frame', 'trial', AT);
    db.prepare('INSERT INTO game_sandbox_wallets(game_id,balance_sparks,updated_at) VALUES (?,?,?)')
      .run('gp1', 42, AT);
    db.prepare('INSERT INTO game_sandbox_wallets(game_id,balance_sparks,updated_at) VALUES (?,?,?)')
      .run('gp2', 0, AT);

    // model_champions (routing preference) and model_installations (availability claim).
    db.prepare(`INSERT INTO model_champions(task_category,model_identifier,model_version,promoted_at,updated_at)
      VALUES (?,?,?,?,?)`).run('code_generation', 'llama-synthetic', '1.0', AT, AT);
    db.prepare(`INSERT INTO model_champions(task_category,model_identifier,model_version,promoted_at,updated_at)
      VALUES (?,?,?,?,?)`).run('general', 'other-model', '2.0', AT, AT);
    db.prepare(`INSERT INTO model_installations(model_id,device_id,engine,path,disk_bytes,measured_mem_bytes,state,installed_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run('m1', 'd1', 'ollama', '/synthetic/models/llama', 1234, 5678, 'installed', AT);
    db.prepare(`INSERT INTO model_installations(model_id,device_id,engine,path,disk_bytes,measured_mem_bytes,state,installed_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run('m1', 'd1', 'llama.cpp', '/synthetic/models/llama-cpp', 2345, 6789, 'pending_reconciliation', AT);

    // objectives: active/blocked mission statuses can execute; draft/suspended/
    // completed are already inert history.
    const insertObjective = db.prepare(`INSERT INTO objectives(id,project_id,title,status,mission_status,updated_at)
      VALUES (?,?,?,?,?,?)`);
    insertObjective.run('obj_active', 'p1', 'Synthetic active mission', 'active', 'active', AT);
    insertObjective.run('obj_blocked', 'p1', 'Synthetic blocked mission', 'blocked', 'blocked', AT);
    insertObjective.run('obj_draft', 'p1', 'Synthetic draft mission', 'draft', 'draft', AT);
    insertObjective.run('obj_suspended', 'p1', 'Synthetic suspended mission', 'blocked', 'suspended', AT);
    insertObjective.run('obj_completed', 'p1', 'Synthetic completed mission', 'completed', 'completed', AT);

    // project_agent_availability: enabled row + disabled row (mapping stays).
    db.prepare('INSERT INTO project_agent_availability(project_id,agent_key,enabled,updated_at) VALUES (?,?,?,?)')
      .run('p1', 'ai_enabled', 1, AT);
    db.prepare('INSERT INTO project_agent_availability(project_id,agent_key,enabled,updated_at) VALUES (?,?,?,?)')
      .run('p1', 'ai_off', 0, AT);

    // providers: authenticated + unattended-eligible, NULL auth_status, and an
    // already-clean row. auth_status/eligibility_json are the two live gates.
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_authenticated', 'u1', 'synthetic-cli', 'Synthetic Authenticated', 'authenticated',
        '{"unattendedEligible":true,"method":"cli"}', AT);
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_nullstatus', 'u1', 'synthetic-null', 'Synthetic Null', null, '{}', AT);
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_clean', 'u1', 'synthetic-clean', 'Synthetic Clean', 'not_authenticated', '{}', AT);

    // tenant plan + edition: source grants proactive_intelligence through the
    // contract override even though the edition includes nothing.
    db.prepare(`INSERT INTO commercial_editions(id,tenant_id,key,name,included_features_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('ce1', 't1', 'synthetic', 'Synthetic Edition', '[]', AT, AT);
    db.prepare(`INSERT INTO tenant_plans(tenant_id,edition_id,status,assigned_by,assigned_at,note,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('t1', 'ce1', 'active', 'owner', AT, 'Synthetic active plan', AT);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  ensureAccountSecurityState(db, { accountId: 'acc_w693', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w693', actor: 'owner:u1', at: T_GRANT });

  // Source sanity: the restored-state gates really are live before the backup.
  const commercialBefore = new CommercialReadinessService(db);
  const sourceFeature = commercialBefore.getPlanFeature('t1', 'proactive_intelligence');
  assert.equal(sourceFeature.allowed, true, 'source override grants the feature');
  assert.equal(new GameStudioService(db).getMonetization('gp1').sandboxEnabled, true, 'source sandbox is enabled');
  assert.equal(gatherCandidates(db).providers.length, 1, 'source has one authenticated provider candidate');

  // Goals: paused approved resume (blocker), draft approved dispatch
  // (W694-F1: GoalService.activate() skips the approval preflight), a terminal
  // goal with an approved decision reachable via archive()/restore()/resume(),
  // a rejected decision, and an approved decision on an OLD revision (hash
  // mismatch — still inert).
  const goals = new GoalService(db, { now: () => AT });
  let gated = null;
  if (withPendingApproval) {
    gated = goals.create(goalInput('Synthetic gated goal'));
    goals.activate({ goalId: gated.id, actorId: 'u1' });
    goals.pause({ goalId: gated.id, actorId: 'u1' });
    goals.approve({ goalId: gated.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W693_PRIOR_APPROVAL_NOTE' });
  }
  let draftGoal = null;
  if (withDraftDispatchApproval) {
    draftGoal = goals.create(goalInput('Synthetic draft dispatch-gated goal', {
      approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['dispatch'] },
    }));
    goals.approve({
      goalId: draftGoal.id, actorId: 'u1', scope: 'dispatch', decision: 'approved',
      note: 'SYNTH_W694_DRAFT_DISPATCH',
    });
  }
  const rejectedGoal = goals.create(goalInput('Synthetic rejected-approval goal'));
  goals.activate({ goalId: rejectedGoal.id, actorId: 'u1' });
  goals.pause({ goalId: rejectedGoal.id, actorId: 'u1' });
  goals.approve({ goalId: rejectedGoal.id, actorId: 'u1', scope: 'resume', decision: 'rejected', note: 'SYNTH_W693_REJECTED' });

  const terminalGoal = goals.create(goalInput('Synthetic terminal-goal approval'));
  goals.activate({ goalId: terminalGoal.id, actorId: 'u1' });
  goals.pause({ goalId: terminalGoal.id, actorId: 'u1' });
  goals.approve({ goalId: terminalGoal.id, actorId: 'u1', scope: 'resume', decision: terminalApprovalDecision, note: 'SYNTH_W693_TERMINAL' });
  db.prepare("UPDATE goals SET state = 'completed' WHERE id = ?").run(terminalGoal.id);

  const oldRevisionGoal = goals.create(goalInput('Synthetic old-revision approval'));
  goals.activate({ goalId: oldRevisionGoal.id, actorId: 'u1' });
  goals.pause({ goalId: oldRevisionGoal.id, actorId: 'u1' });
  goals.approve({ goalId: oldRevisionGoal.id, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W693_OLD_REVISION' });
  goals.revise({ goalId: oldRevisionGoal.id, actorId: 'u1', expectedRevision: 1, changes: { title: 'Synthetic old-revision approval (revised)' } });

  const sourceAll = {};
  for (const table of ['goal_approvals', 'goal_events', 'goal_revisions', 'goals', 'work_items',
    'game_sandbox_ledger', 'audit_events']) {
    sourceAll[table] = rowsFrom(db, table);
  }
  const sourceApprovalsBefore = db.prepare('SELECT COUNT(*) AS c FROM goal_approvals').get().c;
  const sourceTriggers = db.prepare(
    "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals'",
  ).get().c;
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return {
    root, live, outDir, dbPath, sourceAll, sourceApprovalsBefore, sourceTriggers,
    gated: gated ? gated.id : null, draftGoal: draftGoal ? draftGoal.id : null,
    rejectedGoal: rejectedGoal.id, terminalGoal: terminalGoal.id,
    oldRevisionGoal: oldRevisionGoal.id,
  };
}

function prepareManifest(fixture, { profileId, path, dbPath, isolated }) {
  return collectRestoreDrillManifest({
    profileId, profilePath: path, dbPath, rootDir: path,
    filePaths: PROFILE.map((file) => file.path), isolated,
  });
}

function resealManifest(manifest) {
  const { seal: ignored, ...unsigned } = manifest;
  void ignored;
  return {
    ...unsigned,
    seal: { algorithm: 'sha256', canonicalization: 'canonicalJson', digest: sha256Hex(canonicalJson(unsigned)) },
  };
}

test('R02-W581-F4-RESIDUAL: 39-table policy hardens the 13 residual authority/claim tables; immutable approved goal_approvals block the restore drill', {
  timeout: 300_000,
}, async (t) => {
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 39);
  assert.equal(new Set(ISOLATED_RESTORE_HARDENING_TABLES).size, 39);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 39);
  assert.deepEqual([...RESTORE_DRILL_HARDENING_TABLES].sort(), [...ISOLATED_RESTORE_HARDENING_TABLES].sort());
  for (const name of NEW_POLICY_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(name), true, `${name} is in the hardening policy`);
    assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes(name), true, `${name} is in the evaluator allow-list`);
    assert.equal(EXCLUDED_TABLE_ROWS.includes(name), false, `${name} is hardened, not row-excluded`);
  }
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('goal_approvals'), false,
    'append-only goal_approvals must never be in the hardening policy');
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes('goal_approvals'), false);

  const fixture = createFixture(t, { withDraftDispatchApproval: true });
  const expectedPendingIds = [fixture.gated, fixture.draftGoal, fixture.terminalGoal].sort();
  const expectedPendingGoals = [
    { goalId: fixture.gated, scopes: ['resume'] },
    { goalId: fixture.draftGoal, scopes: ['dispatch'] },
    { goalId: fixture.terminalGoal, scopes: ['resume'] },
  ].sort((a, b) => (a.goalId < b.goalId ? -1 : a.goalId > b.goalId ? 1 : 0));
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w693-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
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
  assert.equal(hardening.totals.tablesChanged, 14, JSON.stringify(
    hardening.transformations.filter((entry) => entry.changedCount > 0).map((entry) => [entry.table, entry.changedCount])));
  assert.equal(hardening.totals.rowsChanged, 20);
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1].hardening.totals, hardening.totals);
  assert.equal(receipts[1].hardening.transformations.length, 39);
  for (const entry of hardening.transformations) {
    assert.equal(entry.changedCount, entry.changedRows.length, `${entry.table} changedCount = listed rows`);
    assert.equal(entry.changedRowDigests.length, entry.changedRows.length, `${entry.table} digest count = listed rows`);
  }
  const transform = (table) => hardening.transformations.find((entry) => entry.table === table);
  assert.equal(transform('goal_approvals'), undefined, 'goal_approvals is immutable and cannot be in the hardening report');

  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  let after;
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);
    after = {};
    for (const table of ['agent_definitions', 'agent_integrations', 'feature_overrides', 'game_budgets',
      'game_monetization_policies', 'game_sandbox_entitlements', 'game_sandbox_wallets', 'model_champions',
      'model_installations', 'objectives', 'project_agent_availability', 'providers', 'tenant_plans',
      'goal_approvals', 'goals', 'goal_revisions', 'goal_events', 'work_items']) {
      after[table] = rowsFrom(targetDb, table);
    }

    const byId = (rows, key = 'id') => Object.fromEntries(rows.map((row) => [row[key], row]));

    // --- 13 hardened tables: exact transitions + preserved history ----------------
    const agents = byId(after.agent_definitions);
    assert.equal(agents.ag_active.lifecycle_status, 'paused');
    assert.equal(agents.ag_paused.lifecycle_status, 'paused');
    assert.equal(agents.ag_paused.name, 'Synthetic Paused Agent');
    assert.deepEqual(transform('agent_definitions').changedRows, ['ag_active']);

    const integrations = byId(after.agent_integrations, 'agent_key');
    for (const key of ['ai_enabled', 'ai_selected_only', 'ai_off']) {
      assert.equal(integrations[key].enabled, 0, `${key} enabled cleared`);
      assert.equal(integrations[key].selected, 0, `${key} selected cleared`);
    }
    assert.equal(integrations.ai_enabled.display_name, 'Synthetic Enabled Agent');
    assert.equal(integrations.ai_enabled.health_status, 'available');
    assert.equal(integrations.ai_off.updated_at, AT, 'already-clean integration is untouched');
    assert.deepEqual(transform('agent_integrations').changedRows.slice().sort(), ['ai_enabled', 'ai_selected_only']);

    const overrides = byId(after.feature_overrides);
    assert.equal(overrides.fo_on.enabled, 0);
    assert.equal(overrides.fo_on.limit_value, 3);
    assert.equal(overrides.fo_on.source, 'contract');
    assert.equal(overrides.fo_on.expires_at, '2030-01-01T00:00:00.000Z');
    assert.equal(overrides.fo_on.updated_at, RESTORE_ISO);
    assert.equal(overrides.fo_off.enabled, 0);
    assert.equal(overrides.fo_off.updated_at, AT);
    assert.deepEqual(transform('feature_overrides').changedRows, ['fo_on']);

    const budgets = byId(after.game_budgets, 'game_id');
    assert.equal(budgets.gp1.monthly_limit_cents, 0);
    assert.equal(budgets.gp1.spent_cents, 125, 'spent history is preserved');
    assert.equal(budgets.gp1.currency, 'USD');
    assert.equal(budgets.gp1.updated_at, RESTORE_ISO);
    assert.equal(budgets.gp2.monthly_limit_cents, 0);
    assert.equal(budgets.gp2.updated_at, AT);
    assert.deepEqual(transform('game_budgets').changedRows, ['gp1']);

    const monetization = byId(after.game_monetization_policies, 'game_id');
    assert.equal(monetization.gp1.sandbox_enabled, 0);
    assert.equal(monetization.gp1.real_payments_enabled, 0);
    assert.equal(monetization.gp1.ads_enabled, 0);
    assert.equal(monetization.gp1.updated_at, RESTORE_ISO);
    assert.equal(monetization.gp2.updated_at, AT);
    assert.deepEqual(transform('game_monetization_policies').changedRows, ['gp1']);

    assert.equal(after.game_sandbox_entitlements.length, 3, 'entitlement row count is unchanged');
    for (const row of after.game_sandbox_entitlements) {
      assert.equal(row.product_id.startsWith(ENTITLEMENT_PREFIX), true, 'ownership claim is revoked by prefix');
      assert.ok(['twilight_frame', 'lantern_trail'].includes(row.product_id.slice(ENTITLEMENT_PREFIX.length)));
      assert.equal(row.source === 'sandbox_purchase' || row.source === 'trial', true);
      assert.equal(row.granted_at, AT);
    }
    assert.equal(new Set(after.game_sandbox_entitlements.map((row) => `${row.game_id}|${row.product_id}`)).size, 3);
    assert.deepEqual(transform('game_sandbox_entitlements').changedRows.slice().sort(),
      ['row:0', 'row:1', 'row:2'],
      'composite-PK synthetic ids stay aligned because a common prefix preserves sorted-JSON order');

    const wallets = byId(after.game_sandbox_wallets, 'game_id');
    assert.equal(wallets.gp1.balance_sparks, 0);
    assert.equal(wallets.gp1.updated_at, RESTORE_ISO);
    assert.equal(wallets.gp2.updated_at, AT);
    assert.deepEqual(transform('game_sandbox_wallets').changedRows, ['gp1']);

    const champions = byId(after.model_champions, 'task_category');
    for (const category of ['code_generation', 'general']) {
      assert.equal(champions[category].model_identifier, CHAMPION_SENTINEL);
      assert.equal(champions[category].model_version, category === 'code_generation' ? '1.0' : '2.0');
      assert.equal(champions[category].promoted_at, AT);
    }
    assert.deepEqual(transform('model_champions').changedRows.slice().sort(), ['code_generation', 'general']);

    assert.equal(after.model_installations.length, 2);
    const installed = after.model_installations.find((row) => row.engine === 'ollama');
    const alreadyPending = after.model_installations.find((row) => row.engine === 'llama.cpp');
    assert.equal(installed.state, 'pending_reconciliation');
    assert.equal(installed.path, '/synthetic/models/llama');
    assert.equal(installed.disk_bytes, 1234);
    assert.equal(installed.measured_mem_bytes, 5678);
    assert.equal(installed.installed_at, AT);
    assert.equal(alreadyPending.state, 'pending_reconciliation');
    assert.equal(transform('model_installations').changedRows.length, 1);

    const objectives = byId(after.objectives);
    for (const id of ['obj_active', 'obj_blocked']) {
      assert.equal(objectives[id].mission_status, 'suspended', `${id} mission is suspended`);
      assert.equal(objectives[id].status, 'blocked', `${id} objective status is blocked`);
      assert.equal(objectives[id].updated_at, RESTORE_ISO);
    }
    for (const id of ['obj_draft', 'obj_suspended', 'obj_completed']) {
      assert.equal(objectives[id].updated_at, AT, `${id} is untouched`);
      assert.equal(objectives[id].mission_status, id === 'obj_draft' ? 'draft' : id === 'obj_suspended' ? 'suspended' : 'completed');
    }
    assert.deepEqual(transform('objectives').changedRows.slice().sort(), ['obj_active', 'obj_blocked']);

    assert.equal(after.project_agent_availability.length, 2);
    assert.deepEqual(after.project_agent_availability.map((row) => row.enabled), [0, 0]);
    assert.deepEqual(after.project_agent_availability.map((row) => row.agent_key).sort(), ['ai_enabled', 'ai_off']);
    assert.equal(transform('project_agent_availability').changedRows.length, 1);

    const providers = byId(after.providers);
    for (const id of ['prv_authenticated', 'prv_nullstatus', 'prv_clean']) {
      assert.equal(providers[id].auth_status, 'not_authenticated');
      assert.equal(providers[id].eligibility_json, '{}');
      assert.equal(providers[id].kind.startsWith('synthetic-'), true);
    }
    assert.equal(providers.prv_clean.created_at, AT);
    assert.deepEqual(transform('providers').changedRows.slice().sort(), ['prv_authenticated', 'prv_nullstatus']);

    assert.equal(after.tenant_plans.length, 1);
    assert.equal(after.tenant_plans[0].status, 'suspended');
    assert.equal(after.tenant_plans[0].edition_id, 'ce1');
    assert.equal(after.tenant_plans[0].assigned_by, 'owner');
    assert.equal(after.tenant_plans[0].note, 'Synthetic active plan');
    assert.equal(after.tenant_plans[0].updated_at, RESTORE_ISO);
    assert.deepEqual(transform('tenant_plans').changedRows, ['t1']);

    // --- goal_approvals is append-only and byte-identical -------------------------
    assert.deepEqual(after.goal_approvals, fixture.sourceAll.goal_approvals);
    assert.equal(after.goal_approvals.length, fixture.sourceApprovalsBefore);
    assert.equal(after.goal_approvals.length, 5);
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals'",
    ).get().c, fixture.sourceTriggers);
    assert.equal(fixture.sourceTriggers, 2);
    assert.deepEqual(after.goal_events, fixture.sourceAll.goal_events);
    assert.deepEqual(after.goal_revisions, fixture.sourceAll.goal_revisions);
    assert.deepEqual(after.work_items, fixture.sourceAll.work_items, 'work_items planning rows are preserved (P)');

    // The restored goal is paused and the approved resume decision is still current.
    const gatedGoal = after.goals.find((row) => row.id === fixture.gated);
    assert.equal(gatedGoal.state, 'paused');
    const gatedRevision = after.goal_revisions.find((row) =>
      row.goal_id === fixture.gated && row.version === gatedGoal.current_revision);
    assert.equal(gatedRevision.content_hash,
      after.goal_approvals.find((row) => row.goal_id === fixture.gated).revision_hash);
    // W694-F1: the draft goal stays draft after restore and its approved
    // dispatch decision is current for the draft's current revision.
    const draftGoal = after.goals.find((row) => row.id === fixture.draftGoal);
    assert.equal(draftGoal.state, 'draft');
    const draftRevision = after.goal_revisions.find((row) =>
      row.goal_id === fixture.draftGoal && row.version === draftGoal.current_revision);
    assert.equal(draftRevision.content_hash,
      after.goal_approvals.find((row) => row.goal_id === fixture.draftGoal).revision_hash);
    assert.equal(after.goals.find((row) => row.id === fixture.terminalGoal).state, 'completed');
  } finally {
    targetDb.close();
  }

  // --- Reconciliation facts are sealed and re-derived from the actual target --------
  const reconciliation = report.goalApprovalReconciliation;
  assert.equal(reconciliation.schema, ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA);
  assert.equal(reconciliation.pendingOwnerReconciliation, true);
  assert.equal(reconciliation.pendingDecisions, 3);
  assert.deepEqual(reconciliation.pendingGoals, expectedPendingGoals);
  assert.equal(report.runtimeManifest.goalApprovalReconciliation.pendingDecisions, 3);
  const readOnlyDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const derived = readRestoredGoalApprovalReconciliation(readOnlyDb);
    assert.deepEqual(derived, reconciliation, 'facts re-derive exactly from the restored DB');
  } finally {
    readOnlyDb.close();
  }
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

  // --- Real services deny on a writable COPY (the sealed target stays untouched) ---
  const probePath = join(fixture.root, 'policy-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  try {
    const agentOrg = new AgentOrg(probe);
    assert.throws(() => agentOrg.assign({ agentId: 'ag_active', taskRef: 'wi1' }), /paused/);
    const inventory = new Map(listAgentInventory(probe).map((row) => [row.key, row]));
    assert.equal(inventory.get('ai_enabled').enabled, false);
    assert.equal(inventory.get('ai_enabled').selected, false);
    assert.throws(() => setAgentEnabled(probe, 'ai_enabled', true), /select and save|not ready/);

    const commercial = new CommercialReadinessService(probe);
    assert.equal(commercial.getPlan('t1').status, 'suspended');
    const feature = commercial.getPlanFeature('t1', 'proactive_intelligence');
    assert.equal(feature.allowed, false);
    assert.equal(feature.planStatus, 'suspended');
    // Even after the owner re-activates the plan in this probe copy, the
    // disabled override no longer grants the feature.
    probe.prepare("UPDATE tenant_plans SET status = 'active' WHERE tenant_id = 't1'").run();
    const featureAfterPlan = commercial.getPlanFeature('t1', 'proactive_intelligence');
    assert.equal(featureAfterPlan.allowed, false, 'the disabled override no longer grants the feature');
    assert.equal(featureAfterPlan.planStatus, 'active');

    const studio = new GameStudioService(probe);
    assert.equal(studio.checkCostIntent('gp1', { amountCents: 1 }).allowed, false,
      'a zero monthly limit denies every positive amount');
    assert.throws(() => studio.earnSandboxSparks('gp1', { sparks: 1 }), /sandbox/);
    assert.throws(() => studio.purchaseSandboxProduct('gp1', { productId: 'twilight_frame' }), /sandbox/);
    const monetizationAfter = studio.getMonetization('gp1');
    assert.equal(monetizationAfter.sandboxEnabled, false);
    assert.equal(monetizationAfter.wallet.balanceSparks, 0);
    assert.equal(monetizationAfter.products.some((product) => product.owned), false);
    assert.equal(monetizationAfter.entitlements.length, 2, 'the gp1 entitlement rows are still readable as revoked history');

    const missions = new MissionService(probe);
    assert.throws(() => missions.authorizeExecution('obj_active', { actor: 'owner' }), /suspended/);
    assert.deepEqual(gatherCandidates(probe).providers, [], 'no restored provider is an authenticated candidate');
    assert.equal(probe.prepare("SELECT COUNT(*) AS c FROM providers WHERE auth_status = 'authenticated'").get().c, 0);

    // R02-RESTORE-REAPPROVAL: the restore epoch (PRAGMA user_version, the highest
    // pre-restore goal_approvals rowid) makes every pre-restore approved decision
    // inert. Only a fresh explicit owner approval can satisfy a gate now.
    assert.ok(Number(probe.prepare('PRAGMA user_version').get().user_version) > 0);
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, report.hardening.goalApprovalEpoch.epoch);
    const restoredGoals = new GoalService(probe, { now: () => new Date(EVAL_NOW) });
    // W694-F1 draft path: activate() does not run the approval preflight, but
    // claimDispatch() now rejects the stale pre-restore dispatch approval.
    assert.equal(restoredGoals.get({ goalId: fixture.draftGoal, actorId: 'u1' }).state, 'draft');
    assert.equal(restoredGoals.activate({ goalId: fixture.draftGoal, actorId: 'u1' }).state, 'active');
    const draftCheck = restoredGoals.checkDispatch({ goalId: fixture.draftGoal, actorId: 'u1' });
    assert.equal(draftCheck.allowed, false);
    assert.ok(draftCheck.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    assert.throws(() => restoredGoals.claimDispatch({ goalId: fixture.draftGoal, actorId: 'u1' }),
      (error) => error.code === 'goals/dispatch-blocked');
    restoredGoals.approve({
      goalId: fixture.draftGoal, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W696_FRESH_DRAFT',
    });
    assert.equal(restoredGoals.claimDispatch({ goalId: fixture.draftGoal, actorId: 'u1' }).claimed, true);
    // Paused path.
    assert.equal(restoredGoals.get({ goalId: fixture.gated, actorId: 'u1' }).state, 'paused');
    const dry = restoredGoals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' });
    assert.equal(dry.eligible, false);
    assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    assert.throws(() => restoredGoals.resume({ goalId: fixture.gated, actorId: 'u1' }),
      (error) => error.code === 'goals/resume-blocked');
    restoredGoals.approve({
      goalId: fixture.gated, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_FRESH_PAUSED',
    });
    assert.equal(restoredGoals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
    assert.equal(restoredGoals.resume({ goalId: fixture.gated, actorId: 'u1' }).state, 'active');
    // Completed path: archive() accepts any non-deleted state, restore() lands
    // in paused, but the old approved resume decision is stale.
    assert.equal(restoredGoals.get({ goalId: fixture.terminalGoal, actorId: 'u1' }).state, 'completed');
    restoredGoals.archive({ goalId: fixture.terminalGoal, actorId: 'u1' });
    restoredGoals.restore({ goalId: fixture.terminalGoal, actorId: 'u1' });
    assert.equal(restoredGoals.get({ goalId: fixture.terminalGoal, actorId: 'u1' }).state, 'paused');
    const terminalDry = restoredGoals.dryRunResume({ goalId: fixture.terminalGoal, actorId: 'u1' });
    assert.equal(terminalDry.eligible, false);
    assert.ok(terminalDry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    assert.throws(() => restoredGoals.resume({ goalId: fixture.terminalGoal, actorId: 'u1' }),
      (error) => error.code === 'goals/resume-blocked');
    restoredGoals.approve({
      goalId: fixture.terminalGoal, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W696_FRESH_TERMINAL',
    });
    assert.equal(restoredGoals.resume({ goalId: fixture.terminalGoal, actorId: 'u1' }).state, 'active');
  } finally {
    probe.close();
  }

  // --- Full adapter -> restoreDrill evaluator: BLOCKED, not a silent pass ----------
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w693-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w693-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const targetBefore = {
    profile: { profileId: 'w693-target', path: realpathSync(targetDir) },
    isolated: true, files: [], data: { tables: [] },
  };
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w693-source', targetProfileId: 'w693-target',
    planId: 'w693-v10-r02-w581-f4-residual',
    expectedSchema: expectedSchema(), targetDir, passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked');
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code), [PENDING_BLOCKER_CODE]);
  assert.equal(evaluation.report.blockers[0].details.pendingDecisions, 3);
  assert.deepEqual(evaluation.report.blockers[0].details.pendingGoalIds, expectedPendingIds);
  assert.equal(evaluation.report.checks.goalApprovals.ok, false);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 3);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, expectedPendingIds);
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, 20);
  assert.equal(evaluation.input.hardening.transformations.length, 14);
  assert.deepEqual(evaluation.input.hardening.transformations.map((entry) => entry.table).sort(),
    [...NEW_POLICY_TABLES, 'devices'].sort());
  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  const runtimeCheck = verifyServiceRuntimeManifest(report.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(runtimeCheck.ok, true, JSON.stringify(runtimeCheck.problems));
  assert.deepEqual(runtimeCheck.goalApprovalReconciliation, reconciliation);

  // Post-seal / adapter tamper: claiming zero pending approvals no longer matches
  // the re-derived DB and is rejected (it cannot be resealed away).
  const forged = structuredClone(report.runtimeManifest);
  forged.goalApprovalReconciliation.pendingOwnerReconciliation = false;
  forged.goalApprovalReconciliation.pendingDecisions = 0;
  forged.goalApprovalReconciliation.pendingGoals = [];
  const resealed = resealManifest(forged);
  const tamperCheck = verifyServiceRuntimeManifest(resealed, { targetAfter, targetDir, passphrase: PASSPHRASE });
  assert.equal(tamperCheck.ok, false);
  assert.ok(tamperCheck.problems.includes('runtime_manifest_goal_approval_reconciliation_mismatch'));
  assert.equal(tamperCheck.goalApprovalReconciliation, null);
});

test('R02-W581-F4-RESIDUAL: rejected and old-revision goal approvals do not block; a clean drill passes with goalApprovals evaluated and zero pending', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, { withPendingApproval: false, terminalApprovalDecision: 'rejected' });
  assert.equal(fixture.gated, null);
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w693-passer-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'restore-target-pass');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  const report = readReport(targetDir);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, false);
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 0);
  assert.deepEqual(report.goalApprovalReconciliation.pendingGoals, []);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  // The rejected (paused + terminal) and old-revision approval rows still exist untouched.
  assert.equal(fixture.sourceApprovalsBefore, 3);

  const receipts = readReceipts(targetDir);
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w693-passer-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w693-passer-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter,
    targetBefore: {
      profile: { profileId: 'w693-passer-target', path: realpathSync(targetDir) },
      isolated: true, files: [], data: { tables: [] },
    },
    targetAfter,
    sourceProfileId: 'w693-passer-source', targetProfileId: 'w693-passer-target',
    planId: 'w693-v10-r02-w581-f4-residual-pass',
    expectedSchema: expectedSchema(), targetDir, passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'pass', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, true);
  assert.deepEqual(evaluation.report.blockers, []);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.ok, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingOwnerReconciliation, false);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 0);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, []);

  // Second-generation backup/restore: every hardening rule is a no-op on the
  // already-hardened target (including the entitlement prefix rule).
  const outDir2 = join(fixture.root, 'archives-generation-2');
  mkdirSync(outDir2, { mode: 0o700 });
  const created2 = createFullDatabaseBackup({
    dbPath: targetDbPath, dataDir: targetDir, outDir: outDir2,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date('2026-12-23T11:00:00.000Z'),
  });
  const targetDir2 = join(fixture.root, 'restore-target-pass-gen2');
  const second = restoreFullDatabaseBackup({
    archivePath: created2.archivePath, passphrase: PASSPHRASE, targetDir: targetDir2,
    liveDataDir: targetDir, confirm: true, currentSecurity: SECURITY,
    now: new Date('2026-12-23T12:00:00.000Z'),
  });
  assert.equal(second.ok, true);
  assert.equal(second.hardening.totals.tablesInPolicy, 39);
  assert.equal(second.hardening.totals.rowsChanged, 0, JSON.stringify(
    second.hardening.transformations.filter((entry) => entry.changedCount > 0)
      .map((entry) => [entry.table, entry.changedCount])));
  for (const entry of second.hardening.transformations) {
    assert.equal(entry.changedCount, 0, `${entry.table} is idempotent on the second generation`);
  }
  assert.equal(second.hardening.byteDelta, 0);
});

test('W694-F1: a draft goal with an approved current-revision dispatch decision blocks the restore drill; activate + claimDispatch would otherwise succeed', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, {
    withPendingApproval: false, withDraftDispatchApproval: true, terminalApprovalDecision: 'rejected',
  });
  assert.equal(fixture.gated, null);
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w694-draft-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  assert.equal(verifiedBackup.ok, true);
  const targetDir = join(fixture.root, 'restore-target-draft');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  const report = readReport(targetDir);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 1);
  assert.deepEqual(report.goalApprovalReconciliation.pendingGoals,
    [{ goalId: fixture.draftGoal, scopes: ['dispatch'] }]);
  assert.deepEqual(report.runtimeManifest.goalApprovalReconciliation, report.goalApprovalReconciliation);

  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const readOnly = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const draft = readOnly.prepare('SELECT state FROM goals WHERE id = ?').get(fixture.draftGoal);
    assert.equal(draft.state, 'draft', 'the goals hardening rule leaves draft goals untouched');
    const approval = readOnly.prepare(
      "SELECT decision, scope, revision_hash FROM goal_approvals WHERE goal_id = ? ORDER BY rowid DESC LIMIT 1",
    ).get(fixture.draftGoal);
    assert.equal(approval.decision, 'approved');
    assert.equal(approval.scope, 'dispatch');
    const revision = readOnly.prepare(
      `SELECT r.content_hash FROM goal_revisions r JOIN goals g ON g.id = r.goal_id
       WHERE g.id = ? AND r.version = g.current_revision`,
    ).get(fixture.draftGoal);
    assert.equal(approval.revision_hash, revision.content_hash, 'the approved decision is current for the draft');
  } finally {
    readOnly.close();
  }

  const receipts = readReceipts(targetDir);
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w694-draft-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w694-draft-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup, sourceBefore, sourceAfter,
    targetBefore: {
      profile: { profileId: 'w694-draft-target', path: realpathSync(targetDir) },
      isolated: true, files: [], data: { tables: [] },
    },
    targetAfter,
    sourceProfileId: 'w694-draft-source', targetProfileId: 'w694-draft-target',
    planId: 'w694-v10-r02-w581-f4-draft-approval',
    expectedSchema: expectedSchema(), targetDir, passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code), [PENDING_BLOCKER_CODE]);
  assert.equal(evaluation.report.blockers[0].details.pendingDecisions, 1);
  assert.deepEqual(evaluation.report.blockers[0].details.pendingGoalIds, [fixture.draftGoal]);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.ok, false);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 1);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, [fixture.draftGoal]);
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingOwnerReconciliation, true);

  // On a writable copy (never the sealed target): activate() does not run the
  // approval preflight, but claimDispatch() rejects the stale pre-restore
  // dispatch approval until the owner explicitly records a fresh one.
  const probePath = join(fixture.root, 'draft-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  try {
    const goals = new GoalService(probe, { now: () => new Date(EVAL_NOW) });
    assert.equal(goals.get({ goalId: fixture.draftGoal, actorId: 'u1' }).state, 'draft');
    assert.equal(goals.activate({ goalId: fixture.draftGoal, actorId: 'u1' }).state, 'active');
    const blocked = goals.checkDispatch({ goalId: fixture.draftGoal, actorId: 'u1' });
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    assert.throws(() => goals.claimDispatch({ goalId: fixture.draftGoal, actorId: 'u1' }),
      (error) => error.code === 'goals/dispatch-blocked');
    const approvalsBefore = probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals WHERE goal_id = ?').get(fixture.draftGoal).c;
    goals.approve({ goalId: fixture.draftGoal, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W696_FRESH_DRAFT' });
    const claim = goals.claimDispatch({ goalId: fixture.draftGoal, actorId: 'u1' });
    assert.equal(claim.claimed, true, 'a fresh explicit approval after restore unlocks the dispatch');
    assert.equal(claim.round, 1);
    assert.equal(probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals WHERE goal_id = ?').get(fixture.draftGoal).c,
      approvalsBefore + 1, 'only the explicit approve() call appended an approval row');
  } finally {
    probe.close();
  }
});

test('R02-W581-F4-RESIDUAL: a new-rule SQL abort and an invariant re-open both fail closed, roll back and publish no target', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const withLiveDb = (fn) => {
    const db = new DatabaseSync(fixture.dbPath);
    try { fn(db); } finally { db.close(); }
  };
  const archive = (name) => createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  const attemptRestore = (archivePath, name) => {
    const targetDir = join(fixture.root, name);
    let error = null;
    try {
      restoreFullDatabaseBackup({
        archivePath, passphrase: PASSPHRASE, targetDir,
        liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
      });
    } catch (caught) { error = caught; }
    return { targetDir, error };
  };

  // 1) BEFORE UPDATE abort on a NEW rule: agent_definitions hardening UPDATE.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w693_abort_agent_definitions
      BEFORE UPDATE ON agent_definitions
      WHEN OLD.lifecycle_status = 'active' AND NEW.lifecycle_status = 'paused'
      BEGIN SELECT RAISE(ABORT, 'W693 synthetic agent refusal'); END;`);
  });
  const abortArchive = archive('abort');
  assert.equal(verifyFullDatabaseBackup({ archivePath: abortArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const aborted = attemptRestore(abortArchive.archivePath, 'abort-target');
  assert.ok(aborted.error, 'SQL abort must throw');
  assert.equal(aborted.error.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(aborted.error.message, /restored target hardening failed and was rolled back/);
  assert.match(aborted.error.message, /W693 synthetic agent refusal/);
  assert.equal(existsSync(aborted.targetDir), false, 'aborted target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w693_abort_agent_definitions;'); });

  // 2) Invariant failure: AFTER UPDATE re-opens tenant_plans.status on a new rule.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w693_reopen_tenant_plan
      AFTER UPDATE OF status ON tenant_plans
      WHEN NEW.status = 'suspended'
      BEGIN UPDATE tenant_plans SET status = 'active' WHERE tenant_id = NEW.tenant_id; END;`);
  });
  const invariantArchive = archive('invariant');
  assert.equal(verifyFullDatabaseBackup({ archivePath: invariantArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const invariant = attemptRestore(invariantArchive.archivePath, 'invariant-target');
  assert.ok(invariant.error, 'a non-zero invariant must throw');
  assert.equal(invariant.error.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(invariant.error.message, /tenant_plans left \d+ active\/unsafe row\(s\)/);
  assert.equal(existsSync(invariant.targetDir), false, 'invariant-failed target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w693_reopen_tenant_plan;'); });

  // 3) Clean retry still restores and blocks only on the immutable goal approvals.
  const cleanArchive = archive('clean');
  const clean = attemptRestore(cleanArchive.archivePath, 'clean-target');
  assert.equal(clean.error, null);
  const report = readReport(clean.targetDir);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.equal(report.hardening.totals.rowsChanged, 20);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: clean.targetDir, passphrase: PASSPHRASE }).ok, true);
});
