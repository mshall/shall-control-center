// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V10 R02 / W581-F4 residual hardening — INDEPENDENT audit (w694) of w693 R02-W581-F4-RESIDUAL,
// re-audited after the W694-F1/F2 fix commit a726ad21cfa72340e4664d3567426e44ab0c71ca and
// re-audited (w697) after the R02-RESTORE-REAPPROVAL fix 41501928 (on base 1b20f10f).
//
// First audited commit: 8093483971b254a3d48a6d77e2b9ca4815f54bac on base
// c55aa2f493db8e9d8ea074167ade044482f08704. Fix commit a726ad21 (on top of 80934839)
// addresses both audit findings. This file does NOT import or extend the worker's test; it builds its own
// synthetic temp SQLite fixtures and its own assertions for:
//   - the 39-table registries (ISOLATED / RESTORE_DRILL equal, unique) and the
//     UPDATE-only shape of the 39 hardening SQL declarations;
//   - the 13 new rules' exact transitions, preserved history and unchanged row
//     counts; digest/row-id agreement with the source/target manifests;
//   - the append-only goal_approvals rows (byte-identical; triggers intact) and
//     the re-derived sealed reconciliation fact (latest approved current-revision
//     decision of ANY goal state: paused, draft, completed, archived; latest
//     rejection and old-revision approvals stay clean);
//   - real service denial on a writable copy of the restored target;
//   - blocker tamper detection through the adapter and the drill;
//   - new-rule abort / invariant rollback;
//   - the two previously reported findings now FIXED:
//       (a) W694-F1: a DRAFT goal with an approved current-revision decision is
//           flagged (no goal-state filter) and blocks the drill. W697 update: the
//           old approval NO LONGER satisfies claimDispatch after owner activate —
//           the restore epoch (PRAGMA user_version = highest pre-restore
//           goal_approvals.rowid) makes it inert until a fresh explicit approve();
//       (b) W694-F2: a bare evaluateRestoreRehearsal input with the
//           goalApprovalReconciliation fact omitted/malformed is blocked
//           (missing/invalid) while a clean explicit-zero fact passes.
//   - W697 R02-RESTORE-REAPPROVAL independent checks: epoch in user_version == MAX
//     rowid, strict `rowid > epoch` boundary, never-restored epoch 0 unchanged,
//     old approvals inert in every goal state, fresh approvals for dispatch /
//     resume / complete, second restore invalidates post-first-restore approvals,
//     lowered / raised / negative epoch detected by the sealed re-derivation, and
//     a COMMIT failure after the epoch write rolls the transaction back.
//   - W697-F1 fixed in 39aa3a09 (re-audited here): negative / out-of-range /
//     non-integer `PRAGMA user_version` is corrupt metadata — both epoch readers
//     fail closed (`goals/integrity`, corrupt-epoch error), the restore writer
//     rejects such a source and the sealed manifest reports RUNTIME_MANIFEST_TAMPERED.
//
// Targeted, keychain-free only: synthetic temp SQLite fixtures; no Keychain /
// SecureStore / credential module; no real account/device/network/deployment;
// no browser and no full test suite.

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
import {
  RESTORE_DRILL_HARDENING_TABLES, evaluateRestoreRehearsal,
} from '../../../packages/shall-product/src/restoreDrill.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA,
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
import { evaluateAdapter, getAdapter } from '../../../packages/shall-providers/src/index.js';
import { gatherCandidates } from '../../../packages/shall-router/src/index.js';
import { selectRoleForTask } from '../../../packages/shall-router/src/roleSelection.js';
import { ExecutionService } from '../../../packages/shall-execute/src/index.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w694-independent-audit-passphrase';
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
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W694 Audit Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w694 audit attachment\n') },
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
    title, objective: 'Synthetic W581-F4 residual independent audit objective',
    acceptanceCriteria: [{ id: 'crit_1', text: 'approval is re-required after restore', weight: 1 }],
    scope: ['synthetic scope'], exclusions: ['synthetic exclusions'], priority: 'high',
    budget: { limitUsd: 10 }, deadlineAt: '2026-12-31T00:00:00.000Z',
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['dispatch', 'resume', 'complete'] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
    ...overrides,
  };
}

function rowsFrom(db, table) {
  return db.prepare(`SELECT * FROM "${table}"`).all().map((row) => ({ ...row }));
}

function createFixture(t, {
  withPausedPending = true,
  withDraftDispatchApproval = true,
  terminalApprovalDecision = 'approved',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w694-f4-residual-audit-'));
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
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)').run('t1', 'synthetic-w694', 'Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)').run('o1', 't1', 'Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)').run('w1', 'o1', 'Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run('o1', 'u1', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p1', 'w1', 'Synthetic W694 Project', 'existing', 'active');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run('acc_w694', 'u1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('mem_w694', 'acc_w694', 'o1', 'active', AT, AT);
    db.prepare('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)')
      .run('mem_w694', 'org_owner', AT);
    db.prepare('INSERT INTO devices(id,user_id,name,state,enrolled_at) VALUES (?,?,?,?,?)')
      .run('d1', 'u1', 'Synthetic W694 Device', 'online', AT);
    db.prepare('INSERT INTO work_items(id,project_id,kind,title) VALUES (?,?,?,?)')
      .run('wi1', 'p1', 'task', 'Synthetic work item');
    db.prepare('INSERT INTO models(id,source,identifier,publisher,lifecycle) VALUES (?,?,?,?,?)')
      .run('m1', 'ollama', 'llama-synthetic', 'Synthetic', 'active');
    db.prepare('INSERT INTO models(id,source,identifier,publisher,lifecycle) VALUES (?,?,?,?,?)')
      .run('m2', 'ollama', 'other-synthetic', 'Synthetic', 'qualified');
    db.prepare('INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('gp1', 'p1', 'Synthetic Game One', 'Synthetic game concept', AT, AT);
    db.prepare('INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('gp2', 'p1', 'Synthetic Game Two', 'Synthetic game concept', AT, AT);

    // agent_definitions: active -> paused; already-paused history stays.
    db.prepare('INSERT INTO agent_definitions(id,org_id,name,role,lifecycle_status) VALUES (?,?,?,?,?)')
      .run('ag_active', 'o1', 'Synthetic Active Agent', 'backend_engineer', 'active');
    db.prepare('INSERT INTO agent_definitions(id,org_id,name,role,lifecycle_status) VALUES (?,?,?,?,?)')
      .run('ag_paused', 'o1', 'Synthetic Paused Agent', 'reviewer', 'paused');

    // agent_integrations: enabled+selected, selected-only, and clean.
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

    // feature_overrides: enabled + disabled history.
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
    db.prepare(`INSERT INTO game_sandbox_ledger(id,game_id,kind,sparks,product_id,note,created_at)
      VALUES (?,?,?,?,?,?,?)`).run('gsl_history', 'gp1', 'earn', 42, null, 'synthetic history', AT);

    // model_champions (routing preference) and model_installations (availability claim).
    db.prepare(`INSERT INTO model_champions(task_category,model_identifier,model_version,promoted_at,updated_at)
      VALUES (?,?,?,?,?)`).run('code_generation', 'llama-synthetic', '1.0', AT, AT);
    db.prepare(`INSERT INTO model_champions(task_category,model_identifier,model_version,promoted_at,updated_at)
      VALUES (?,?,?,?,?)`).run('general', 'other-synthetic', '2.0', AT, AT);
    db.prepare(`INSERT INTO model_installations(model_id,device_id,engine,path,disk_bytes,measured_mem_bytes,state,installed_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run('m1', 'd1', 'ollama', '/synthetic/models/llama', 1234, 5678, 'installed', AT);
    db.prepare(`INSERT INTO model_installations(model_id,device_id,engine,path,disk_bytes,measured_mem_bytes,state,installed_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run('m1', 'd1', 'llama.cpp', '/synthetic/models/llama-cpp', 2345, 6789, 'pending_reconciliation', AT);

    // objectives: active/blocked mission statuses can execute; draft/suspended/completed are inert.
    const insertObjective = db.prepare(`INSERT INTO objectives(id,project_id,title,status,mission_status,updated_at)
      VALUES (?,?,?,?,?,?)`);
    insertObjective.run('obj_active', 'p1', 'Synthetic active mission', 'active', 'active', AT);
    insertObjective.run('obj_blocked', 'p1', 'Synthetic blocked mission', 'blocked', 'blocked', AT);
    insertObjective.run('obj_draft', 'p1', 'Synthetic draft mission', 'draft', 'draft', AT);
    insertObjective.run('obj_suspended', 'p1', 'Synthetic suspended mission', 'blocked', 'suspended', AT);
    insertObjective.run('obj_completed', 'p1', 'Synthetic completed mission', 'completed', 'completed', AT);

    // project_agent_availability: enabled mapping + disabled mapping (mapping stays).
    db.prepare('INSERT INTO project_agent_availability(project_id,agent_key,enabled,updated_at) VALUES (?,?,?,?)')
      .run('p1', 'ai_enabled', 1, AT);
    db.prepare('INSERT INTO project_agent_availability(project_id,agent_key,enabled,updated_at) VALUES (?,?,?,?)')
      .run('p1', 'ai_off', 0, AT);

    // providers with REAL adapter kinds so evaluateAdapter/providerEligibility are meaningful.
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_authenticated', 'u1', 'claude', 'Synthetic Claude', 'authenticated',
        '{"unattendedEligible":true,"method":"cli"}', AT);
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_nullstatus', 'u1', 'codex', 'Synthetic Codex', null, '{}', AT);
    db.prepare(`INSERT INTO providers(id,user_id,kind,display_name,auth_status,eligibility_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run('prv_clean', 'u1', 'cursor-agent', 'Synthetic Cursor', 'not_authenticated', '{}', AT);

    // tenant plan + edition: source grants proactive_intelligence through the enabled override.
    db.prepare(`INSERT INTO commercial_editions(id,tenant_id,key,name,included_features_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('ce1', 't1', 'synthetic', 'Synthetic Edition', '[]', AT, AT);
    db.prepare(`INSERT INTO tenant_plans(tenant_id,edition_id,status,assigned_by,assigned_at,note,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run('t1', 'ce1', 'active', 'owner', AT, 'Synthetic active plan', AT);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');

  ensureAccountSecurityState(db, { accountId: 'acc_w694', at: AT });
  grantAccountConsent(db, { accountId: 'acc_w694', actor: 'owner:u1', at: T_GRANT });

  // Source sanity: the restored-state gates really are live before the backup.
  assert.equal(new CommercialReadinessService(db).getPlanFeature('t1', 'proactive_intelligence').allowed, true);
  assert.equal(new GameStudioService(db).getMonetization('gp1').sandboxEnabled, true);
  assert.equal(gatherCandidates(db).providers.length, 1);

  // ------------------------- goals / goal_approvals -------------------------
  const goals = new GoalService(db, { now: () => AT });
  const goalIds = {};
  const pause = (title) => {
    const created = goals.create(goalInput(title));
    goals.activate({ goalId: created.id, actorId: 'u1' });
    goals.pause({ goalId: created.id, actorId: 'u1' });
    return created.id;
  };
  const draftWithDispatchApproval = () => {
    const created = goals.create(goalInput('Synthetic DRAFT goal with dispatch approval'));
    // Approval rows can legitimately be appended while the goal is still draft
    // (GoalService.#assertWorkOpen only rejects terminal states).
    goals.approve({ goalId: created.id, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W694_DRAFT_DISPATCH' });
    return created.id;
  };

  if (withPausedPending) {
    // 1) paused, latest resume decision APPROVED -> pending (the blocker case).
    goalIds.gated = pause('Synthetic gated goal');
    goals.approve({ goalId: goalIds.gated, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W694_PRIOR_APPROVAL_NOTE' });

    // 2) paused, only a rejected decision -> clean.
    goalIds.rejected = pause('Synthetic rejected-only goal');
    goals.approve({ goalId: goalIds.rejected, actorId: 'u1', scope: 'resume', decision: 'rejected', note: 'SYNTH_W694_REJECTED' });

    // 3) approved then a LATER rejection for the same scope -> latest is rejected -> clean.
    goalIds.rejectedAfterApproved = pause('Synthetic rejected-after-approved goal');
    goals.approve({ goalId: goalIds.rejectedAfterApproved, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W694_RAA_APPROVED' });
    goals.approve({ goalId: goalIds.rejectedAfterApproved, actorId: 'u1', scope: 'resume', decision: 'rejected', note: 'SYNTH_W694_RAA_REJECTED' });

    // 4) rejected then a LATER approval for the same scope -> latest is approved -> pending.
    goalIds.approvedAfterRejected = pause('Synthetic approved-after-rejected goal');
    goals.approve({ goalId: goalIds.approvedAfterRejected, actorId: 'u1', scope: 'resume', decision: 'rejected', note: 'SYNTH_W694_AAR_REJECTED' });
    goals.approve({ goalId: goalIds.approvedAfterRejected, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W694_AAR_APPROVED' });

    // 5) active goal approved for two scopes -> pending 2 decisions, sorted scopes.
    goalIds.multiScope = pause('Synthetic multi-scope approved goal');
    goals.approve({ goalId: goalIds.multiScope, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W694_MS_DISPATCH' });
    goals.approve({ goalId: goalIds.multiScope, actorId: 'u1', scope: 'complete', decision: 'approved', note: 'SYNTH_W694_MS_COMPLETE' });

    // 5b) archived goal with an approved current-revision decision -> pending after the
    //     W694-F1 fix removed the state filter (archive/restore() returns to paused).
    goalIds.archived = pause('Synthetic archived-goal approval');
    goals.approve({ goalId: goalIds.archived, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W694_ARCHIVED' });
    goals.archive({ goalId: goalIds.archived, actorId: 'u1' });
  }

  // 6) completed goal with an approved/rejected current-revision decision. W694-F1 fix:
  //    the approved case is now pending (archive() -> restore() -> resume() can reuse it).
  goalIds.terminal = pause('Synthetic terminal-goal approval');
  goals.approve({ goalId: goalIds.terminal, actorId: 'u1', scope: 'resume', decision: terminalApprovalDecision, note: 'SYNTH_W694_TERMINAL' });
  db.prepare("UPDATE goals SET state = 'completed' WHERE id = ?").run(goalIds.terminal);

  // 7) old-revision approval only -> clean.
  goalIds.oldRevision = pause('Synthetic old-revision approval');
  goals.approve({ goalId: goalIds.oldRevision, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W694_OLD_REVISION' });
  goals.revise({ goalId: goalIds.oldRevision, actorId: 'u1', expectedRevision: 1, changes: { title: 'Synthetic old-revision approval (revised)' } });

  // 8) DRAFT goal with an approved current-revision dispatch decision (W694-F1: pending now;
  //    GoalService.activate() skips the approval preflight and claimDispatch() would accept it).
  if (withDraftDispatchApproval) goalIds.draftDispatch = draftWithDispatchApproval();

  const sourceAll = {};
  for (const table of ['goal_approvals', 'goal_events', 'goal_revisions', 'goals', 'work_items',
    'game_sandbox_ledger', 'models']) {
    sourceAll[table] = rowsFrom(db, table);
  }
  const sourceTriggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals' ORDER BY name",
  ).all().map((row) => row.name);
  const sourceMaxApprovalRowid = Number(db.prepare('SELECT COALESCE(MAX(rowid), 0) AS m FROM goal_approvals').get().m);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return {
    root, live, outDir, dbPath, sourceAll, sourceTriggers, sourceMaxApprovalRowid, ...goalIds,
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

function backupAndRestore(t, fixture, name) {
  const sourceBefore = prepareManifest(fixture, {
    profileId: 'w694-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const archive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  assert.equal(verifiedBackup.ok, true);
  const targetDir = join(fixture.root, name);
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  const receipts = readReceipts(targetDir);
  const sourceAfter = prepareManifest(fixture, {
    profileId: 'w694-source', path: realpathSync(fixture.live), dbPath: fixture.dbPath, isolated: false,
  });
  const targetAfter = prepareManifest(fixture, {
    profileId: 'w694-target', path: realpathSync(targetDir), dbPath: targetDbPath, isolated: true,
  });
  return { sourceBefore, sourceAfter, targetBefore: {
    profile: { profileId: 'w694-target', path: realpathSync(targetDir) },
    isolated: true, files: [], data: { tables: [] },
  }, targetAfter, verifiedBackup, restore: restored, report, receipts, targetDir, targetDbPath };
}

// ===========================================================================
// 1. Static policy/diff checks (no fixture)
// ===========================================================================
test('R02-W581-F4-RESIDUAL independent audit: registries are the same 39 unique tables; all 39 hardening SQL declarations are UPDATE-only; class R is empty', () => {
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 39);
  assert.equal(new Set(ISOLATED_RESTORE_HARDENING_TABLES).size, 39);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 39);
  assert.equal(new Set(RESTORE_DRILL_HARDENING_TABLES).size, 39);
  assert.deepEqual([...RESTORE_DRILL_HARDENING_TABLES].sort(), [...ISOLATED_RESTORE_HARDENING_TABLES].sort(),
    'ISOLATED and RESTORE_DRILL classify exactly the same tables');
  for (const table of NEW_POLICY_TABLES) {
    assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(table), true, `${table} is in the isolated hardening policy`);
    assert.equal(EXCLUDED_TABLE_ROWS.includes(table), false, `${table} is hardened, not row-excluded`);
  }
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('goal_approvals'), false,
    'append-only goal_approvals must never be in the hardening policy');
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.includes('goal_approvals'), false);
  for (const table of ISOLATED_RESTORE_HARDENING_TABLES) {
    assert.equal(EXCLUDED_TABLE_ROWS.includes(table), false, `${table} must not also be a row-excluded table`);
  }

  // The worker doc's classification claim: 124 remaining, class R empty, 39 policy.
  const doc = readFileSync(new URL('../../../docs/implementation/workstreams/v10-r02-w581-f4-remaining.md', import.meta.url), 'utf8');
  const classified = [...doc.matchAll(/^\| `([^`]+)` \| ([HPCRIAF]) \|/gm)].map((m) => ({ name: m[1], cls: m[2] }));
  assert.equal(classified.length, 124, 'classification appendix lists the 124 remaining tables');
  assert.equal(new Set(classified.map((row) => row.name)).size, 124);
  assert.deepEqual(classified.filter((row) => row.cls === 'R').map((row) => row.name), [], 'class R is empty');
  const counts = {};
  for (const row of classified) counts[row.cls] = (counts[row.cls] ?? 0) + 1;
  assert.deepEqual(counts, { H: 51, P: 42, C: 22, I: 5, A: 3, F: 1 });
  assert.equal(classified.some((row) => NEW_POLICY_TABLES.includes(row.name)), false,
    'the 13 hardened tables are not also classified as remaining');
  for (const name of NEW_POLICY_TABLES) assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes(name), true);
  assert.equal(classified.find((row) => row.name === 'benchmark_runs')?.cls, 'H',
    'benchmark_runs is reclassified H (write-only outcome evidence; no reader/dispatcher)');
  assert.equal(classified.find((row) => row.name === 'work_items')?.cls, 'P',
    'work_items is reclassified P (planning/workflow state; no execution gate reads it)');
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('benchmark_runs'), false);
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.includes('work_items'), false);

  // Every hardening SQL declaration starts with UPDATE (no INSERT/DELETE in the rule SQL).
  const source = readFileSync(new URL('../src/isolatedRestoreService.js', import.meta.url), 'utf8');
  const sqlDecls = [...source.matchAll(/^ {4}sql: (.+)$/gm)].map((m) => m[1]);
  assert.equal(sqlDecls.length, 39, 'one sql declaration per hardening rule');
  for (const decl of sqlDecls) assert.match(decl, /^[`'"]UPDATE /, `UPDATE-only rule declaration: ${decl.slice(0, 80)}`);
});

// ===========================================================================
// 2. End-to-end independent restore: 13 rules, digests, goal_approvals, services
// ===========================================================================
test('R02-W581-F4-RESIDUAL independent audit: 13 new UPDATE rules restore into deny; goal_approvals stays byte-identical and latest-approved current-revision decisions block in any goal state (paused/draft/completed/archived); real services refuse', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, { withPausedPending: true });
  const flow = backupAndRestore(t, fixture, 'restore-target');
  const { report, receipts, targetDbPath, targetDir, sourceBefore, targetAfter } = flow;
  assert.equal(fixture.sourceMaxApprovalRowid, 12, 'the main fixture carries 12 immutable approval rows');

  // --- reports / receipts / policy shape ---------------------------------
  const hardening = report.hardening;
  assert.equal(hardening.totals.tablesInPolicy, 39);
  assert.equal(hardening.transformations.length, 39);
  assert.equal(new Set(hardening.transformations.map((entry) => entry.table)).size, 39);
  assert.deepEqual(hardening.transformations.map((entry) => entry.table).slice().sort(),
    [...ISOLATED_RESTORE_HARDENING_TABLES].slice().sort());
  assert.equal(hardening.totals.invariantsChecked, 37, 'outbox + watchdog are absent from a migrate-only fixture');
  assert.equal(hardening.totals.tablesChanged, 14, JSON.stringify(
    hardening.transformations.filter((entry) => entry.changedCount > 0).map((entry) => [entry.table, entry.changedCount])));
  assert.equal(hardening.totals.rowsChanged, 20, JSON.stringify(
    hardening.transformations.filter((entry) => entry.changedCount > 0).map((entry) => [entry.table, entry.changedCount])));
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[1].hardening.totals, hardening.totals);
  assert.equal(receipts[1].hardening.transformations.length, 39);
  for (const entry of hardening.transformations) {
    assert.equal(entry.changedCount, entry.changedRows.length, `${entry.table} changedCount = listed rows`);
    assert.equal(entry.changedRowDigests.length, entry.changedRows.length, `${entry.table} digest count = listed rows`);
  }
  const transform = (table) => hardening.transformations.find((entry) => entry.table === table);
  assert.equal(transform('goal_approvals'), undefined, 'goal_approvals is never transformed');

  // Every charged row matches the manifests and the digest binding (independent adapter check).
  const hardeningCheck = verifyServiceRestoreHardening(report, { sourceBefore, targetAfter });
  assert.equal(hardeningCheck.ok, true, JSON.stringify(hardeningCheck.problems));
  assert.deepEqual(hardeningCheck.hardening.transformations.map((entry) => entry.table).slice().sort(),
    [...NEW_POLICY_TABLES, 'devices'].sort());

  // Expectation per new rule (exact changed ids where the id is a real column).
  const expectedChanged = {
    agent_definitions: ['ag_active'],
    agent_integrations: ['ai_enabled', 'ai_selected_only'],
    feature_overrides: ['fo_on'],
    game_budgets: ['gp1'],
    game_monetization_policies: ['gp1'],
    game_sandbox_wallets: ['gp1'],
    model_champions: ['code_generation', 'general'],
    objectives: ['obj_active', 'obj_blocked'],
    project_agent_availability: ['row:0'],
    providers: ['prv_authenticated', 'prv_nullstatus'],
    tenant_plans: ['t1'],
  };
  for (const [table, ids] of Object.entries(expectedChanged)) {
    assert.deepEqual(transform(table).changedRows.slice().sort(), ids.slice().sort(), `${table} changed ids`);
  }
  assert.equal(transform('model_installations').changedCount, 1);
  assert.deepEqual(transform('game_sandbox_entitlements').changedRows.slice().sort(), ['row:0', 'row:1', 'row:2']);
  assert.equal(transform('game_sandbox_entitlements').changedCount, 3);

  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(targetDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(targetDb.prepare('PRAGMA foreign_key_check').all(), []);
    const after = {};
    for (const table of ['agent_definitions', 'agent_integrations', 'feature_overrides', 'game_budgets',
      'game_monetization_policies', 'game_sandbox_entitlements', 'game_sandbox_wallets', 'model_champions',
      'model_installations', 'objectives', 'project_agent_availability', 'providers', 'tenant_plans',
      'goal_approvals', 'goals', 'goal_revisions', 'goal_events', 'work_items', 'game_sandbox_ledger', 'models']) {
      after[table] = rowsFrom(targetDb, table);
    }
    const byId = (rows, key = 'id') => Object.fromEntries(rows.map((row) => [row[key], row]));

    // --- 13 tables: exact restored values + preserved history ---------------
    assert.equal(byId(after.agent_definitions).ag_active.lifecycle_status, 'paused');
    assert.equal(byId(after.agent_definitions).ag_paused.name, 'Synthetic Paused Agent');
    const integrations = byId(after.agent_integrations, 'agent_key');
    assert.deepEqual([integrations.ai_enabled.enabled, integrations.ai_enabled.selected], [0, 0]);
    assert.deepEqual([integrations.ai_selected_only.enabled, integrations.ai_selected_only.selected], [0, 0]);
    assert.equal(integrations.ai_enabled.health_status, 'available');
    assert.equal(integrations.ai_off.updated_at, AT);

    const overrides = byId(after.feature_overrides);
    assert.equal(overrides.fo_on.enabled, 0);
    assert.equal(overrides.fo_on.limit_value, 3);
    assert.equal(overrides.fo_on.source, 'contract');
    assert.equal(overrides.fo_on.expires_at, '2030-01-01T00:00:00.000Z');
    assert.equal(overrides.fo_on.updated_at, RESTORE_ISO);

    const budgets = byId(after.game_budgets, 'game_id');
    assert.equal(budgets.gp1.monthly_limit_cents, 0);
    assert.equal(budgets.gp1.spent_cents, 125);
    assert.equal(budgets.gp1.currency, 'USD');
    assert.equal(budgets.gp2.updated_at, AT);

    const monetization = byId(after.game_monetization_policies, 'game_id');
    assert.equal(monetization.gp1.sandbox_enabled, 0);
    assert.equal(monetization.gp1.real_payments_enabled, 0);
    assert.equal(monetization.gp1.ads_enabled, 0);

    assert.equal(after.game_sandbox_entitlements.length, 3);
    for (const row of after.game_sandbox_entitlements) {
      assert.equal(row.product_id.startsWith(ENTITLEMENT_PREFIX), true);
      assert.ok(['twilight_frame', 'lantern_trail'].includes(row.product_id.slice(ENTITLEMENT_PREFIX.length)));
      assert.equal(row.granted_at, AT);
    }
    assert.equal(new Set(after.game_sandbox_entitlements.map((row) => `${row.game_id}|${row.product_id}`)).size, 3);

    const wallets = byId(after.game_sandbox_wallets, 'game_id');
    assert.equal(wallets.gp1.balance_sparks, 0);
    assert.equal(wallets.gp1.updated_at, RESTORE_ISO);
    assert.equal(wallets.gp2.updated_at, AT);

    for (const champion of after.model_champions) {
      assert.equal(champion.model_identifier, CHAMPION_SENTINEL);
      assert.equal(champion.promoted_at, AT);
      assert.equal(champion.updated_at, RESTORE_ISO);
    }
    assert.equal(after.model_installations.length, 2);
    for (const installation of after.model_installations) assert.equal(installation.state, 'pending_reconciliation');
    const installed = after.model_installations.find((row) => row.engine === 'ollama');
    assert.equal(installed.path, '/synthetic/models/llama');
    assert.equal(installed.disk_bytes, 1234);
    assert.equal(installed.measured_mem_bytes, 5678);
    assert.equal(installed.installed_at, AT);

    const objectives = byId(after.objectives);
    for (const id of ['obj_active', 'obj_blocked']) {
      assert.equal(objectives[id].mission_status, 'suspended');
      assert.equal(objectives[id].status, 'blocked');
      assert.equal(objectives[id].updated_at, RESTORE_ISO);
    }
    for (const [id, mission, updated] of [['obj_draft', 'draft', AT], ['obj_suspended', 'suspended', AT], ['obj_completed', 'completed', AT]]) {
      assert.equal(objectives[id].mission_status, mission);
      assert.equal(objectives[id].updated_at, updated, `${id} untouched`);
    }

    assert.equal(after.project_agent_availability.length, 2);
    assert.deepEqual(after.project_agent_availability.map((row) => row.enabled), [0, 0]);
    assert.deepEqual(after.project_agent_availability.map((row) => row.agent_key).sort(), ['ai_enabled', 'ai_off']);

    for (const provider of after.providers) {
      assert.equal(provider.auth_status, 'not_authenticated');
      assert.equal(provider.eligibility_json, '{}');
    }
    assert.equal(new Set(after.providers.map((row) => row.kind)).size, 3);

    assert.equal(after.tenant_plans.length, 1);
    assert.equal(after.tenant_plans[0].status, 'suspended');
    assert.equal(after.tenant_plans[0].edition_id, 'ce1');
    assert.equal(after.tenant_plans[0].assigned_by, 'owner');
    assert.equal(after.tenant_plans[0].note, 'Synthetic active plan');
    assert.equal(after.tenant_plans[0].updated_at, RESTORE_ISO);

    // --- goal_approvals append-only, untouched; history intact --------------
    assert.deepEqual(after.goal_approvals, fixture.sourceAll.goal_approvals);
    assert.deepEqual(after.goal_revisions, fixture.sourceAll.goal_revisions);
    assert.deepEqual(after.goal_events, fixture.sourceAll.goal_events);
    assert.deepEqual(after.work_items, fixture.sourceAll.work_items, 'reclassified work_items planning rows preserved');
    assert.deepEqual(after.game_sandbox_ledger, fixture.sourceAll.game_sandbox_ledger, 'economic history preserved');
    assert.deepEqual(after.models, fixture.sourceAll.models);
    const targetTriggers = targetDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='goal_approvals' ORDER BY name",
    ).all().map((row) => row.name);
    assert.deepEqual(targetTriggers, fixture.sourceTriggers);
    assert.equal(targetTriggers.length, 2);
    assert.equal(targetDb.prepare('PRAGMA user_version').get().user_version, fixture.sourceMaxApprovalRowid,
      'W697: user_version is the highest pre-restore goal_approvals.rowid');
  } finally {
    targetDb.close();
  }

  // --- sealed reconciliation fact re-derives from the restored DB ----------
  const reconciliation = report.goalApprovalReconciliation;
  assert.equal(reconciliation.schema, ISOLATED_RESTORE_GOAL_APPROVAL_RECONCILIATION_SCHEMA);
  assert.equal(reconciliation.restoreEpoch, fixture.sourceMaxApprovalRowid);
  assert.equal(report.hardening.goalApprovalEpoch.schema, ISOLATED_RESTORE_GOAL_APPROVAL_EPOCH_SCHEMA);
  assert.equal(report.hardening.goalApprovalEpoch.epoch, fixture.sourceMaxApprovalRowid);
  assert.equal(report.hardening.goalApprovalEpoch.previousEpoch, 0);
  assert.equal(report.hardening.goalApprovalEpoch.changed, true);
  assert.equal(report.hardening.goalApprovalEpoch.approvalRows, fixture.sourceAll.goal_approvals.length);
  assert.equal(report.hardening.goalApprovalEpoch.invalidatedApprovals, fixture.sourceAll.goal_approvals.length);
  assert.equal(reconciliation.pendingOwnerReconciliation, true);
  assert.equal(reconciliation.pendingDecisions, 7, JSON.stringify(reconciliation));
  // W694-F1 fixed: no goal-state filter. paused + approvedAfterRejected + multiScope(2) +
  // completed/terminal + archived + draft(dispatch) = 7 latest-approved decisions on 6 goals.
  const expectedScopes = new Map([
    [fixture.gated, ['resume']],
    [fixture.approvedAfterRejected, ['resume']],
    [fixture.multiScope, ['complete', 'dispatch']],
    [fixture.terminal, ['resume']],
    [fixture.archived, ['resume']],
    [fixture.draftDispatch, ['dispatch']],
  ]);
  const expectedPendingIds = [...expectedScopes.keys()].sort();
  const expectedPendingGoals = expectedPendingIds.map((goalId) => ({ goalId, scopes: expectedScopes.get(goalId) }));
  assert.deepEqual(reconciliation.pendingGoals, expectedPendingGoals);
  assert.equal(reconciliation.pendingGoals.some((entry) => entry.goalId === fixture.terminal), true,
    'W694-F1: a terminal (completed) goal with an approved current-revision resume decision is now pending');
  assert.equal(reconciliation.pendingGoals.some((entry) => entry.goalId === fixture.archived), true,
    'W694-F1: an archived goal with an approved current-revision resume decision is now pending');
  assert.equal(reconciliation.pendingGoals.some((entry) => entry.goalId === fixture.draftDispatch), true,
    'W694-F1: a draft goal with an approved current-revision dispatch decision is now pending');
  for (const clean of [fixture.rejected, fixture.rejectedAfterApproved, fixture.oldRevision]) {
    assert.equal(reconciliation.pendingGoals.some((entry) => entry.goalId === clean), false,
      `${clean} must not be in pendingGoals`);
  }
  assert.deepEqual(report.runtimeManifest.goalApprovalReconciliation, reconciliation);
  const readOnly = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(readRestoredGoalApprovalReconciliation(readOnly), reconciliation,
      'the sealed fact equals a fresh re-derivation from the restored DB');
  } finally {
    readOnly.close();
  }
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  const runtimeVerified = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(runtimeVerified.ok, true);
  assert.deepEqual(runtimeVerified.goalApprovalReconciliation, reconciliation);

  // --- real services deny on a writable COPY (the sealed target stays untouched) ---
  const probePath = join(fixture.root, 'independent-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  try {
    const agentOrg = new AgentOrg(probe);
    assert.throws(() => agentOrg.assign({ agentId: 'ag_active', taskRef: 'wi1' }), /paused/);
    assert.throws(() => selectRoleForTask(probe, 'wi1', { agentId: 'ag_active' }), /paused/);

    const inventory = new Map(listAgentInventory(probe).map((row) => [row.key, row]));
    assert.equal(inventory.get('ai_enabled').enabled, false);
    assert.equal(inventory.get('ai_enabled').selected, false);
    assert.throws(() => setAgentEnabled(probe, 'ai_enabled', true), /select and save|not ready/);

    const commercial = new CommercialReadinessService(probe);
    assert.equal(commercial.getPlan('t1').status, 'suspended');
    const feature = commercial.getPlanFeature('t1', 'proactive_intelligence');
    assert.equal(feature.allowed, false);
    assert.equal(feature.planStatus, 'suspended');
    probe.prepare("UPDATE tenant_plans SET status = 'active' WHERE tenant_id = 't1'").run();
    const featureAfterPlan = commercial.getPlanFeature('t1', 'proactive_intelligence');
    assert.equal(featureAfterPlan.allowed, false, 'the disabled override still denies after the owner re-activates the plan');
    assert.equal(featureAfterPlan.planStatus, 'active');

    const studio = new GameStudioService(probe);
    assert.equal(studio.checkCostIntent('gp1', { amountCents: 1 }).allowed, false);
    assert.throws(() => studio.earnSandboxSparks('gp1', { sparks: 1 }), /sandbox/);
    assert.throws(() => studio.purchaseSandboxProduct('gp1', { productId: 'twilight_frame' }), /sandbox/);
    const money = studio.getMonetization('gp1');
    assert.equal(money.sandboxEnabled, false);
    assert.equal(money.wallet.balanceSparks, 0);
    assert.equal(money.products.some((product) => product.owned), false);
    assert.equal(money.entitlements.length, 2);

    const missions = new MissionService(probe);
    assert.throws(() => missions.authorizeExecution('obj_active', { actor: 'owner' }), /suspended/);
    assert.throws(() => missions.authorizeExecution('obj_blocked', { actor: 'owner' }), /suspended/);

    const execution = new ExecutionService(probe, null);
    assert.equal(execution.providerEligibility('claude').eligible, false);
    const providerRow = probe.prepare("SELECT * FROM providers WHERE kind = 'claude'").get();
    assert.equal(evaluateAdapter(getAdapter('claude'), providerRow).status, 'unauthenticated');
    assert.deepEqual(gatherCandidates(probe).providers, [], 'no restored provider is an authenticated candidate');

    // No restored champion can match a live model identifier.
    const modelIdentifiers = new Set(probe.prepare('SELECT identifier FROM models').all().map((row) => row.identifier));
    const championIdentifiers = probe.prepare('SELECT model_identifier FROM model_champions').all().map((row) => row.model_identifier);
    assert.equal(championIdentifiers.every((identifier) => modelIdentifiers.has(identifier)), false);
    assert.equal(championIdentifiers.every((identifier) => identifier === CHAMPION_SENTINEL), true);

    // W697 R02-RESTORE-REAPPROVAL (probe copy only): PRAGMA user_version is the restore
    // epoch and GoalService accepts only goal_approvals.rowid > epoch. Every pre-restore
    // decision is inert for gates, while proof() still shows the immutable history and
    // marks it eligible:false. A fresh explicit owner approve() unlocks the gate.
    const restoredGoals = new GoalService(probe, { now: () => new Date(EVAL_NOW) });
    const restoredEpoch = reconciliation.restoreEpoch;
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, restoredEpoch);
    const assertResumeBlockedByStaleApproval = (goalId) => {
      const dry = restoredGoals.dryRunResume({ goalId, actorId: 'u1' });
      assert.equal(dry.eligible, false, `${goalId}: stale pre-restore approval must not satisfy resume`);
      assert.ok(dry.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
      assert.throws(() => restoredGoals.resume({ goalId, actorId: 'u1' }),
        (error) => error?.code === 'goals/resume-blocked');
      const view = restoredGoals.get({ goalId, actorId: 'u1' });
      assert.equal(view.approvals.length, 0, 'the view hides pre-epoch approvals');
      const proof = restoredGoals.proof({ goalId, actorId: 'u1' });
      assert.equal(proof.approvalEpoch, restoredEpoch);
      assert.ok(proof.approvals.length >= 1, 'the immutable approval history is still complete in proof()');
      assert.ok(proof.approvals.every((approval) => approval.eligible === false));
    };

    // paused: the old resume approval is stale; a fresh owner approval resumes.
    assert.equal(restoredGoals.get({ goalId: fixture.gated, actorId: 'u1' }).state, 'paused');
    assertResumeBlockedByStaleApproval(fixture.gated);
    restoredGoals.approve({
      goalId: fixture.gated, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_GATED_FRESH',
    });
    assert.equal(restoredGoals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
    assert.equal(restoredGoals.resume({ goalId: fixture.gated, actorId: 'u1' }).state, 'active');

    // completed -> archive -> restore -> paused: the old approved resume is stale.
    assert.equal(restoredGoals.get({ goalId: fixture.terminal, actorId: 'u1' }).state, 'completed');
    restoredGoals.archive({ goalId: fixture.terminal, actorId: 'u1' });
    restoredGoals.restore({ goalId: fixture.terminal, actorId: 'u1' });
    assert.equal(restoredGoals.get({ goalId: fixture.terminal, actorId: 'u1' }).state, 'paused');
    assertResumeBlockedByStaleApproval(fixture.terminal);
    restoredGoals.approve({
      goalId: fixture.terminal, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_TERMINAL_FRESH',
    });
    assert.equal(restoredGoals.resume({ goalId: fixture.terminal, actorId: 'u1' }).state, 'active');

    // archived -> restore -> paused: the old approved resume is stale.
    assert.equal(restoredGoals.get({ goalId: fixture.archived, actorId: 'u1' }).state, 'archived');
    restoredGoals.restore({ goalId: fixture.archived, actorId: 'u1' });
    assert.equal(restoredGoals.get({ goalId: fixture.archived, actorId: 'u1' }).state, 'paused');
    assertResumeBlockedByStaleApproval(fixture.archived);
    restoredGoals.approve({
      goalId: fixture.archived, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_ARCHIVED_FRESH',
    });
    assert.equal(restoredGoals.resume({ goalId: fixture.archived, actorId: 'u1' }).state, 'active');

    // draft: activate() still skips the approval preflight, but the old dispatch approval
    // no longer satisfies checkDispatch/claimDispatch until a fresh explicit approval.
    restoredGoals.activate({ goalId: fixture.draftDispatch, actorId: 'u1' });
    let draftCheck = restoredGoals.checkDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' });
    assert.equal(draftCheck.allowed, false);
    assert.ok(draftCheck.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    assert.throws(() => restoredGoals.claimDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' }),
      (error) => error?.code === 'goals/dispatch-blocked');
    restoredGoals.approve({
      goalId: fixture.draftDispatch, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W697_DRAFT_FRESH',
    });
    assert.equal(restoredGoals.checkDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' }).allowed, true);
    assert.equal(restoredGoals.claimDispatch({ goalId: fixture.draftDispatch, actorId: 'u1', resultKey: 'w697-draft' }).claimed, true);

    // multiScope: a fresh resume approval must not unlock a stale dispatch approval,
    // and a fresh complete approval is required after restore.
    restoredGoals.approve({
      goalId: fixture.multiScope, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_MS_RESUME_FRESH',
    });
    assert.equal(restoredGoals.resume({ goalId: fixture.multiScope, actorId: 'u1' }).state, 'active');
    const msCheck = restoredGoals.checkDispatch({ goalId: fixture.multiScope, actorId: 'u1' });
    assert.equal(msCheck.allowed, false, 'a fresh resume approval must not unlock a stale dispatch approval');
    assert.ok(msCheck.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    const msEvidence = restoredGoals.addEvidence({
      goalId: fixture.multiScope, actorId: 'u1', criterionId: 'crit_1', kind: 'test',
      title: 'synthetic w697 criterion evidence',
    });
    restoredGoals.verifyCriterion({
      goalId: fixture.multiScope, actorId: 'u1', criterionId: 'crit_1', evidenceId: msEvidence.id,
    });
    restoredGoals.transition({ goalId: fixture.multiScope, actorId: 'u1', to: 'waiting' });
    restoredGoals.transition({ goalId: fixture.multiScope, actorId: 'u1', to: 'verifying' });
    assert.throws(() => restoredGoals.complete({ goalId: fixture.multiScope, actorId: 'u1' }),
      (error) => error?.code === 'goals/approval-required');
    restoredGoals.approve({
      goalId: fixture.multiScope, actorId: 'u1', scope: 'complete', decision: 'approved', note: 'SYNTH_W697_MS_COMPLETE_FRESH',
    });
    assert.equal(restoredGoals.complete({
      goalId: fixture.multiScope, actorId: 'u1', note: 'synthetic w697 complete after fresh approval',
    }).state, 'completed');
  } finally {
    probe.close();
  }

  // --- adapter -> restoreDrill: BLOCKED, not a silent pass ------------------
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup: flow.verifiedBackup,
    sourceBefore, sourceAfter: flow.sourceAfter, targetBefore: flow.targetBefore, targetAfter,
    sourceProfileId: 'w694-source', targetProfileId: 'w694-target',
    planId: 'w694-v10-r02-w581-f4-residual-independent',
    expectedSchema: expectedSchema(), targetDir, passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked');
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code), [PENDING_BLOCKER_CODE]);
  assert.equal(evaluation.report.blockers[0].details.pendingDecisions, 7);
  assert.deepEqual(evaluation.report.blockers[0].details.pendingGoalIds, expectedPendingIds);
  assert.equal(evaluation.report.checks.goalApprovals.ok, false);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 7);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, expectedPendingIds);
  assert.deepEqual(evaluation.input.goalApprovalReconciliation, reconciliation);
  assert.equal(evaluation.report.checks.data.ok, true);
  assert.equal(evaluation.report.checks.data.hardening.rowsChanged, 20);

  const runtimeCheck = verifyServiceRuntimeManifest(report.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(runtimeCheck.ok, true, JSON.stringify(runtimeCheck.problems));
  assert.deepEqual(runtimeCheck.goalApprovalReconciliation, reconciliation);

  // --- resealed forged manifest claiming zero pending is rejected ----------
  const forged = structuredClone(report.runtimeManifest);
  forged.goalApprovalReconciliation.pendingOwnerReconciliation = false;
  forged.goalApprovalReconciliation.pendingDecisions = 0;
  forged.goalApprovalReconciliation.pendingGoals = [];
  const resealed = resealManifest(forged);
  const tamperCheck = verifyServiceRuntimeManifest(resealed, { targetAfter, targetDir, passphrase: PASSPHRASE });
  assert.equal(tamperCheck.ok, false);
  assert.ok(tamperCheck.problems.includes('runtime_manifest_goal_approval_reconciliation_mismatch'));
  assert.equal(tamperCheck.goalApprovalReconciliation, null);

  // --- W694-F2 fixed: reconciliation facts are required evidence ------------
  const omittedInput = structuredClone(evaluation.input);
  delete omittedInput.goalApprovalReconciliation;
  const omitted = evaluateRestoreRehearsal(omittedInput, { now: EVAL_NOW });
  assert.equal(omitted.checks.goalApprovals.evaluated, false);
  assert.equal(omitted.checks.goalApprovals.ok, false);
  assert.equal(omitted.verdict, 'blocked');
  assert.deepEqual(omitted.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approval_reconciliation_missing']);
  const nullInput = structuredClone(evaluation.input);
  nullInput.goalApprovalReconciliation = null;
  const nullFacts = evaluateRestoreRehearsal(nullInput, { now: EVAL_NOW });
  assert.equal(nullFacts.verdict, 'blocked');
  assert.deepEqual(nullFacts.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approval_reconciliation_missing']);

  // Wrong schema / malformed pendingGoals are invalid evidence, not a pass.
  const wrongSchemaInput = structuredClone(evaluation.input);
  wrongSchemaInput.goalApprovalReconciliation = {
    ...evaluation.input.goalApprovalReconciliation, schema: 'shall.wrong.schema',
  };
  const wrongSchema = evaluateRestoreRehearsal(wrongSchemaInput, { now: EVAL_NOW });
  assert.equal(wrongSchema.checks.goalApprovals.ok, false);
  assert.equal(wrongSchema.verdict, 'blocked');
  assert.deepEqual(wrongSchema.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approval_reconciliation_invalid']);
  const malformedInput = structuredClone(evaluation.input);
  malformedInput.goalApprovalReconciliation = {
    ...evaluation.input.goalApprovalReconciliation,
    pendingGoals: [{ goalId: 'not-empty', scopes: 'not-an-array' }, { goalId: '' }],
  };
  const malformed = evaluateRestoreRehearsal(malformedInput, { now: EVAL_NOW });
  assert.equal(malformed.checks.goalApprovals.ok, false);
  assert.equal(malformed.verdict, 'blocked');
  assert.deepEqual(malformed.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approval_reconciliation_invalid']);

  // --- W697: the sealed epoch anchors PRAGMA user_version. Lowering it (old
  //     approvals would become eligible again), raising it, or a negative value
  //     is rejected by the authoritative runtime-manifest re-derivation. --------
  const sealedEpoch = reconciliation.restoreEpoch;
  const setUserVersion = (value) => {
    const raw = new DatabaseSync(targetDbPath);
    try { raw.exec(`PRAGMA user_version = ${value}`); } finally { raw.close(); }
  };
  setUserVersion(0);
  let loweredError = null;
  try { verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }); } catch (error) { loweredError = error; }
  assert.equal(loweredError?.code, 'ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED');
  assert.match(String(loweredError?.message), /goal-approval reconciliation facts do not match/);
  const loweredRead = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const loweredFacts = readRestoredGoalApprovalReconciliation(loweredRead);
    assert.equal(loweredFacts.restoreEpoch, 0);
    assert.equal(loweredFacts.pendingOwnerReconciliation, false,
      'the derived fact alone trusts the lowered header; only the sealed manifest anchors the epoch');
  } finally {
    loweredRead.close();
  }
  const tamperedService = verifyServiceRuntimeManifest(report.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(tamperedService.ok, false);
  assert.ok(tamperedService.problems.includes('runtime_manifest_authoritative_verification_failed'));
  assert.equal(tamperedService.goalApprovalReconciliation, null);
  let raisedError = null;
  for (const value of [sealedEpoch + 7, -1]) {
    setUserVersion(value);
    try { verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }); } catch (error) { raisedError = error; }
    assert.equal(raisedError?.code, 'ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED',
      `user_version=${value} must be detected as tampered`);
  }
  assert.match(String(raisedError?.message), /goal approval restore epoch \(PRAGMA user_version\) is corrupt/,
    'W697-F1 fix: a negative user_version is corrupt metadata, not a clean re-derivation');
});

// ===========================================================================
// 3. W694-F1 fixed: a DRAFT goal with an approved dispatch decision is now
//    pending reconciliation. W697: the old approval no longer satisfies
//    claimDispatch after owner activate; a fresh explicit approve() does.
// ===========================================================================
test('R02-W581-F4-RESIDUAL independent audit W694-F1 fixed: a DRAFT goal carrying an approved current-revision dispatch decision blocks the restore drill; W697: the restored approval is stale and a fresh approval unlocks claimDispatch', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, {
    withPausedPending: false, withDraftDispatchApproval: true, terminalApprovalDecision: 'rejected',
  });
  const flow = backupAndRestore(t, fixture, 'restore-target-draft-gap');
  const { report, receipts, targetDir, targetDbPath, targetAfter, sourceBefore } = flow;

  // The draft goal was NOT paused by the goals rule (draft is exempt) and its approval survives.
  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const draftRow = targetDb.prepare('SELECT id,state,dispatch_frozen,current_revision FROM goals WHERE id = ?').get(fixture.draftDispatch);
    assert.equal(draftRow.state, 'draft');
    assert.equal(draftRow.dispatch_frozen, 0);
    const approval = targetDb.prepare(
      "SELECT * FROM goal_approvals WHERE goal_id = ? AND scope = 'dispatch' AND decision = 'approved' ORDER BY rowid DESC LIMIT 1",
    ).get(fixture.draftDispatch);
    assert.ok(approval);
    const rev = targetDb.prepare('SELECT content_hash FROM goal_revisions WHERE goal_id = ? AND version = ?')
      .get(fixture.draftDispatch, draftRow.current_revision);
    assert.equal(approval.revision_hash, rev.content_hash);
  } finally {
    targetDb.close();
  }

  // W694-F1 fixed: the state-independent reconciliation now flags the draft goal, and
  // the full adapter evaluation is BLOCKED on it.
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true, JSON.stringify(report.goalApprovalReconciliation));
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 1);
  assert.deepEqual(report.goalApprovalReconciliation.pendingGoals,
    [{ goalId: fixture.draftDispatch, scopes: ['dispatch'] }]);
  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup: flow.verifiedBackup,
    sourceBefore, sourceAfter: flow.sourceAfter, targetBefore: flow.targetBefore, targetAfter,
    sourceProfileId: 'w694-source', targetProfileId: 'w694-target',
    planId: 'w694-v10-r02-w581-f4-residual-draft-gap',
    expectedSchema: expectedSchema(), targetDir, passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluation.report.verdict, 'blocked', JSON.stringify(evaluation.report.blockers));
  assert.equal(evaluation.report.ok, false);
  assert.deepEqual(evaluation.report.blockers.map((blocker) => blocker.code), [PENDING_BLOCKER_CODE]);
  assert.equal(evaluation.report.blockers[0].details.pendingDecisions, 1);
  assert.deepEqual(evaluation.report.blockers[0].details.pendingGoalIds, [fixture.draftDispatch]);
  assert.equal(evaluation.report.checks.goalApprovals.evaluated, true);
  assert.equal(evaluation.report.checks.goalApprovals.ok, false);
  assert.equal(evaluation.report.checks.goalApprovals.pendingOwnerReconciliation, true);
  assert.equal(evaluation.report.checks.goalApprovals.pendingDecisions, 1);
  assert.deepEqual(evaluation.report.checks.goalApprovals.pendingGoalIds, [fixture.draftDispatch]);
  assert.deepEqual(evaluation.input.goalApprovalReconciliation, report.goalApprovalReconciliation);

  // W697: on a writable copy of this drill-blocked target, the restored owner can
  // still activate the draft, but the pre-restore dispatch approval is stale
  // (rowid <= PRAGMA user_version) and checkDispatch/claimDispatch reject it. A
  // fresh explicit approve() is the only thing that unlocks the dispatch.
  const probePath = join(fixture.root, 'draft-gap-probe.sqlite');
  copyFileSync(targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  try {
    const goals = new GoalService(probe, { now: () => new Date(EVAL_NOW) });
    const before = goals.get({ goalId: fixture.draftDispatch, actorId: 'u1' });
    assert.equal(before.state, 'draft');
    const approvalsBefore = probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals WHERE goal_id = ?').get(fixture.draftDispatch).c;
    const activated = goals.activate({ goalId: fixture.draftDispatch, actorId: 'u1' });
    assert.equal(activated.state, 'active');
    const dispatchBlocked = goals.checkDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' });
    assert.equal(dispatchBlocked.allowed, false, JSON.stringify(dispatchBlocked.reasons));
    assert.ok(dispatchBlocked.reasons.some((reason) => reason.code === 'approval_required' && reason.scope === 'dispatch'));
    assert.throws(() => goals.claimDispatch({ goalId: fixture.draftDispatch, actorId: 'u1', resultKey: 'w697-draft-gap' }),
      (error) => error?.code === 'goals/dispatch-blocked');
    assert.equal(probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals WHERE goal_id = ?').get(fixture.draftDispatch).c, approvalsBefore,
      'blocked claimDispatch never appends an approval');
    assert.equal(goals.proof({ goalId: fixture.draftDispatch, actorId: 'u1' }).approvals.every((approval) => approval.eligible === false), true);
    goals.approve({
      goalId: fixture.draftDispatch, actorId: 'u1', scope: 'dispatch', decision: 'approved', note: 'SYNTH_W697_DRAFT_GAP_FRESH',
    });
    const dispatch = goals.checkDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' });
    assert.equal(dispatch.allowed, true, JSON.stringify(dispatch.reasons));
    const claim = goals.claimDispatch({ goalId: fixture.draftDispatch, actorId: 'u1', resultKey: 'w697-draft-gap' });
    assert.equal(claim.claimed, true);
    assert.equal(probe.prepare('SELECT COUNT(*) AS c FROM goal_approvals WHERE goal_id = ?').get(fixture.draftDispatch).c,
      approvalsBefore + 1, 'exactly one explicit approval row was appended');

    // Control: the same draft goal shape WITHOUT an approval cannot dispatch after activation.
    const blocked = goals.create(goalInput('Synthetic no-approval draft control'));
    goals.activate({ goalId: blocked.id, actorId: 'u1' });
    const blockedDispatch = goals.checkDispatch({ goalId: blocked.id, actorId: 'u1' });
    assert.equal(blockedDispatch.allowed, false);
    assert.ok(blockedDispatch.reasons.some((reason) => reason.code === 'approval_required'));
  } finally {
    probe.close();
  }
});

// ===========================================================================
// 4. W694-F2 fixed: clean explicit zero reconciliation passes the drill; the
//    same clean input without the fact is blocked by the missing-fact issue.
// ===========================================================================
test('R02-W581-F4-RESIDUAL independent audit W694-F2 fixed: clean explicit-zero reconciliation passes; the same clean input with the fact omitted is blocked (missing), not a silent pass', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, {
    withPausedPending: false, withDraftDispatchApproval: false, terminalApprovalDecision: 'rejected',
  });
  assert.equal(fixture.draftDispatch, undefined);
  const flow = backupAndRestore(t, fixture, 'restore-target-clean-zero');
  const { report, receipts, targetDir, targetDbPath, targetAfter, sourceBefore } = flow;

  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, false,
    JSON.stringify(report.goalApprovalReconciliation));
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 0);
  assert.deepEqual(report.goalApprovalReconciliation.pendingGoals, []);
  assert.deepEqual(report.runtimeManifest.goalApprovalReconciliation, report.goalApprovalReconciliation);

  const evaluation = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup: flow.verifiedBackup,
    sourceBefore, sourceAfter: flow.sourceAfter, targetBefore: flow.targetBefore, targetAfter,
    sourceProfileId: 'w694-source', targetProfileId: 'w694-target',
    planId: 'w694-v10-r02-w581-f4-clean-zero',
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
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingOwnerReconciliation, false);
  assert.equal(evaluation.input.goalApprovalReconciliation.pendingDecisions, 0);
  assert.deepEqual(evaluation.input.goalApprovalReconciliation.pendingGoals, []);

  // The same otherwise-clean input is blocked if the explicit zero fact is omitted.
  const omittedInput = structuredClone(evaluation.input);
  delete omittedInput.goalApprovalReconciliation;
  const omitted = evaluateRestoreRehearsal(omittedInput, { now: EVAL_NOW });
  assert.equal(omitted.verdict, 'blocked');
  assert.deepEqual(omitted.blockers.map((blocker) => blocker.code),
    ['restoreDrill/goal_approval_reconciliation_missing']);
  assert.equal(omitted.checks.goalApprovals.evaluated, false);
  assert.equal(omitted.checks.goalApprovals.ok, false);

  // W697: this clean fixture keeps pendingOwnerReconciliation=false both before
  // and after lowering user_version, so the seal failure below isolates the
  // restoreEpoch anchor itself (not the pending flag) as the detected change.
  assert.ok(report.goalApprovalReconciliation.restoreEpoch > 0);
  const raw = new DatabaseSync(targetDbPath);
  try { raw.exec('PRAGMA user_version = 0'); } finally { raw.close(); }
  let epochTamper = null;
  try { verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }); } catch (error) { epochTamper = error; }
  assert.equal(epochTamper?.code, 'ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED');
  assert.match(String(epochTamper?.message), /goal-approval reconciliation facts do not match/);
  const loweredDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const loweredFacts = readRestoredGoalApprovalReconciliation(loweredDb);
    assert.equal(loweredFacts.restoreEpoch, 0);
    assert.equal(loweredFacts.pendingOwnerReconciliation, false,
      'pending stays false after lowering (clean fixture): only restoreEpoch identifies the tamper');
  } finally {
    loweredDb.close();
  }
});

// ===========================================================================
// 5. New-rule abort & invariant failure rollback; clean retry
// ===========================================================================
test('R02-W581-F4-RESIDUAL independent audit: a new-rule SQL abort (providers) and invariant re-open (feature_overrides) both fail closed, roll back, remove the target; a clean retry restores', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { withPausedPending: true });
  const withLiveDb = (fn) => {
    const db = new DatabaseSync(fixture.dbPath);
    try { fn(db); } finally { db.close(); }
  };
  const archive = () => createFullDatabaseBackup({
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

  // 1) BEFORE UPDATE abort on a NEW rule: the providers hardening UPDATE.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w694_abort_providers
      BEFORE UPDATE ON providers
      WHEN OLD.auth_status = 'authenticated' AND NEW.auth_status = 'not_authenticated'
      BEGIN SELECT RAISE(ABORT, 'W694 synthetic provider refusal'); END;`);
  });
  const abortArchive = archive();
  assert.equal(verifyFullDatabaseBackup({ archivePath: abortArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const aborted = attemptRestore(abortArchive.archivePath, 'abort-target');
  assert.ok(aborted.error, 'SQL abort must throw');
  assert.equal(aborted.error.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(aborted.error.message, /restored target hardening failed and was rolled back/);
  assert.match(aborted.error.message, /W694 synthetic provider refusal/);
  assert.equal(existsSync(aborted.targetDir), false, 'aborted target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w694_abort_providers;'); });

  // 2) Invariant failure: AFTER UPDATE on feature_overrides re-enables the disabled override.
  withLiveDb((db) => {
    db.exec(`CREATE TRIGGER w694_reopen_feature_override
      AFTER UPDATE OF enabled ON feature_overrides
      WHEN NEW.enabled = 0
      BEGIN UPDATE feature_overrides SET enabled = 1 WHERE id = NEW.id; END;`);
  });
  const invariantArchive = archive();
  assert.equal(verifyFullDatabaseBackup({ archivePath: invariantArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const invariant = attemptRestore(invariantArchive.archivePath, 'invariant-target');
  assert.ok(invariant.error, 'a non-zero invariant must throw');
  assert.equal(invariant.error.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(invariant.error.message, /feature_overrides left \d+ active\/unsafe row\(s\)/);
  assert.equal(existsSync(invariant.targetDir), false, 'invariant-failed target is removed');
  withLiveDb((db) => { db.exec('DROP TRIGGER w694_reopen_feature_override;'); });

  // 3) Clean retry still restores and reports the pending goal-approval blocker fact.
  const cleanArchive = archive();
  const clean = attemptRestore(cleanArchive.archivePath, 'clean-target');
  assert.equal(clean.error, null);
  const report = readReport(clean.targetDir);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.equal(report.hardening.transformations.length, 39);
  assert.equal(report.hardening.totals.rowsChanged, 20);
  assert.equal(report.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.equal(report.goalApprovalReconciliation.pendingDecisions, 7);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: clean.targetDir, passphrase: PASSPHRASE }).ok, true);
});

// ===========================================================================
// 6. W697 R02-RESTORE-REAPPROVAL: never-restored epoch 0, strict rowid > epoch
//    boundary, and W697-F1 fixed (39aa3a09): corrupt user_version fails closed.
// ===========================================================================
test('R02-RESTORE-REAPPROVAL independent audit W697: never-restored epoch 0 unchanged; boundary is strictly rowid > epoch; W697-F1 fixed: negative/out-of-range/non-integer user_version throws goals/integrity and a corrupt-epoch error', {
  timeout: 180_000,
}, (t) => {
  const fixture = createFixture(t, { withPausedPending: true, withDraftDispatchApproval: true });
  const db = new DatabaseSync(fixture.dbPath);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
    const goals = new GoalService(db, { now: () => new Date(EVAL_NOW) });
    const approvalRowid = Number(db.prepare(
      "SELECT rowid AS r FROM goal_approvals WHERE goal_id = ? ORDER BY rowid DESC LIMIT 1",
    ).get(fixture.gated).r);
    assert.ok(approvalRowid > 0);

    // Never restored: epoch 0 means every positive rowid is eligible (unchanged).
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0,
      'reading the epoch never writes it');

    // Boundary: an approval at rowid == epoch is NOT eligible (strict >).
    db.exec(`PRAGMA user_version = ${approvalRowid}`);
    const boundary = goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' });
    assert.equal(boundary.eligible, false);
    assert.ok(boundary.blockers.some((blocker) => blocker.code === 'approval_required' && blocker.scope === 'resume'));
    let facts = readRestoredGoalApprovalReconciliation(db);
    assert.equal(facts.restoreEpoch, approvalRowid);
    assert.ok(facts.pendingDecisions > 0);
    // One below the approval rowid: rowid > epoch, so it is eligible again.
    db.exec(`PRAGMA user_version = ${approvalRowid - 1}`);
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);

    // The maximum valid non-negative 32-bit value is accepted (and makes all
    // normal rowids stale), i.e. the boundary is inclusive at 0x7fffffff.
    db.exec('PRAGMA user_version = 2147483647');
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, false);
    facts = readRestoredGoalApprovalReconciliation(db);
    assert.equal(facts.restoreEpoch, 2147483647);
    assert.equal(facts.pendingOwnerReconciliation, true);
    db.exec('PRAGMA user_version = 0');
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);

    // W697-F1 fixed: SQLite accepts a negative user_version; it is corrupt
    // metadata, never "never restored". Both readers now fail closed; no approval
    // becomes eligible and no approval row is appended by the failed attempt.
    db.exec('PRAGMA user_version = -1');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, -1);
    const corruptAttempts = [
      () => goals.get({ goalId: fixture.gated, actorId: 'u1' }),
      () => goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }),
      () => goals.checkDispatch({ goalId: fixture.draftDispatch, actorId: 'u1' }),
      () => goals.resume({ goalId: fixture.gated, actorId: 'u1' }),
      () => goals.approve({ goalId: fixture.gated, actorId: 'u1', scope: 'resume', decision: 'approved' }),
    ];
    for (const attempt of corruptAttempts) {
      assert.throws(attempt, (error) => error?.code === 'goals/integrity'
        && /goal approval restore epoch \(PRAGMA user_version\) is corrupt/.test(error.message),
      'GoalService must fail closed on a negative user_version');
    }
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM goal_approvals').get().c),
      fixture.sourceAll.goal_approvals.length, 'no approval row is appended while the epoch is corrupt');
    assert.throws(() => readRestoredGoalApprovalReconciliation(db),
      /goal approval restore epoch \(PRAGMA user_version\) is corrupt/,
      'the reconciliation reader must fail closed on a negative user_version');

    // Out-of-range / non-integer values the signed 32-bit column cannot hold (or
    // a mocked SQLite driver could return) are rejected by both readers too.
    for (const bad of [2147483648, Number.MAX_SAFE_INTEGER, 1.5, Number.NaN, undefined]) {
      const wrapped = {
        prepare(sql) {
          if (String(sql).trim() === 'PRAGMA user_version') return { get: () => ({ user_version: bad }) };
          return db.prepare(sql);
        },
        exec(sql) { return db.exec(sql); },
        get isTransaction() { return db.isTransaction; },
      };
      const wrappedGoals = new GoalService(wrapped, { now: () => new Date(EVAL_NOW), maxOngoingGoals: 100 });
      assert.throws(() => wrappedGoals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }),
        (error) => error?.code === 'goals/integrity', `GoalService must reject corrupt epoch ${String(bad)}`);
      assert.throws(() => readRestoredGoalApprovalReconciliation(wrapped),
        /goal approval restore epoch \(PRAGMA user_version\) is corrupt/,
        `reader must reject corrupt epoch ${String(bad)}`);
    }

    db.exec('PRAGMA user_version = 0');
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
  } finally {
    db.close();
  }

  // Writer: a negative source epoch is rejected at hardening, with no target
  // published (it was already rejected before W697-F1; re-checked for regression).
  const corruptSource = new DatabaseSync(fixture.dbPath);
  try { corruptSource.exec('PRAGMA user_version = -1'); } finally { corruptSource.close(); }
  const badArchive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: badArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const badTarget = join(fixture.root, 'w697-f1-corrupt-source-target');
  let writerError = null;
  try {
    restoreFullDatabaseBackup({
      archivePath: badArchive.archivePath, passphrase: PASSPHRASE, targetDir: badTarget,
      liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
    });
  } catch (error) { writerError = error; }
  assert.equal(writerError?.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(String(writerError?.message), /goal approval restore epoch/);
  assert.equal(existsSync(badTarget), false, 'a corrupt-epoch source publishes no target');
});

// ===========================================================================
// 7. W697 R02-RESTORE-REAPPROVAL: a second restore is monotonic and
//    invalidates the approvals that were fresh after the first restore.
// ===========================================================================
test('R02-RESTORE-REAPPROVAL independent audit W697: a second restore raises the epoch monotonically and invalidates approvals that were fresh after the first restore; a second fresh approval is required', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { withPausedPending: true, withDraftDispatchApproval: true });
  const flow = backupAndRestore(t, fixture, 'w697-second-restore-target-1');
  const epoch1 = flow.report.goalApprovalReconciliation.restoreEpoch;
  assert.equal(epoch1, fixture.sourceMaxApprovalRowid);
  assert.equal(epoch1, 12);

  // One fresh approval after the first restore: it is eligible now and resumes.
  const probePath = join(fixture.root, 'w697-second-restore-probe.sqlite');
  copyFileSync(flow.targetDbPath, probePath);
  const probe = new DatabaseSync(probePath);
  let freshRowid;
  try {
    const goals = new GoalService(probe, { now: () => new Date(EVAL_NOW) });
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, false,
      'the pre-restore approval is stale after restore 1');
    goals.approve({
      goalId: fixture.gated, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_BETWEEN_RESTORES',
    });
    freshRowid = Number(probe.prepare('SELECT MAX(rowid) AS m FROM goal_approvals').get().m);
    assert.ok(freshRowid > epoch1);
    assert.equal(freshRowid, 13);
    assert.equal(probe.prepare('PRAGMA user_version').get().user_version, epoch1,
      'appending an approval never moves the epoch');
    assert.equal(goals.get({ goalId: fixture.gated, actorId: 'u1' }).approvals.length, 1);
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
    assert.equal(goals.resume({ goalId: fixture.gated, actorId: 'u1' }).state, 'active');
  } finally {
    probe.close();
  }

  // Back up and restore that post-restore state a second time.
  const secondLive = join(fixture.root, 'w697-second-live');
  mkdirSync(secondLive, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(secondLive, file.path, file.bytes, file.mode);
  const secondLiveDbPath = join(secondLive, 'shall-control-center.db');
  copyFileSync(probePath, secondLiveDbPath);
  const secondArchive = createFullDatabaseBackup({
    dbPath: secondLiveDbPath, dataDir: secondLive, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date('2026-12-23T11:00:00.000Z'),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: secondArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const secondTargetDir = join(fixture.root, 'w697-second-restore-target-2');
  const secondRestored = restoreFullDatabaseBackup({
    archivePath: secondArchive.archivePath, passphrase: PASSPHRASE, targetDir: secondTargetDir,
    liveDataDir: secondLive, confirm: true, currentSecurity: SECURITY, now: new Date('2026-12-23T11:30:00.000Z'),
  });
  assert.equal(secondRestored.ok, true);
  const secondReport = readReport(secondTargetDir);
  assert.equal(secondReport.hardening.goalApprovalEpoch.previousEpoch, epoch1);
  assert.equal(secondReport.hardening.goalApprovalEpoch.epoch, freshRowid);
  assert.equal(secondReport.hardening.goalApprovalEpoch.changed, true);
  assert.equal(secondReport.hardening.goalApprovalEpoch.invalidatedApprovals, 1,
    'exactly the one fresh-after-restore-1 approval is invalidated by restore 2');
  assert.equal(secondReport.goalApprovalReconciliation.restoreEpoch, freshRowid);
  assert.equal(secondReport.goalApprovalReconciliation.pendingOwnerReconciliation, true);
  assert.ok(secondReport.goalApprovalReconciliation.pendingGoals.some(
    (entry) => entry.goalId === fixture.gated && entry.scopes.includes('resume'),
  ), 'the fresh approval from restore 1 is now pending reapproval');
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: secondTargetDir, passphrase: PASSPHRASE }).ok, true,
    'the sealed second target re-derives exactly before any post-restore probe mutation');

  const secondProbePath = join(fixture.root, 'w697-second-restore-probe-2.sqlite');
  copyFileSync(join(secondTargetDir, 'shall-control-center.db'), secondProbePath);
  const secondDb = new DatabaseSync(secondProbePath);
  try {
    assert.equal(secondDb.prepare('PRAGMA user_version').get().user_version, freshRowid);
    assert.deepEqual(rowsFrom(secondDb, 'goal_approvals').slice(0, fixture.sourceAll.goal_approvals.length),
      fixture.sourceAll.goal_approvals, 'pre-restore ledger rows stay immutable across both restores');
    const goals = new GoalService(secondDb, { now: () => new Date(EVAL_NOW) });
    assert.equal(goals.get({ goalId: fixture.gated, actorId: 'u1' }).state, 'paused');
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, false,
      'the approval that was fresh after restore 1 is stale after restore 2');
    assert.throws(() => goals.resume({ goalId: fixture.gated, actorId: 'u1' }),
      (error) => error?.code === 'goals/resume-blocked');
    goals.approve({
      goalId: fixture.gated, actorId: 'u1', scope: 'resume', decision: 'approved', note: 'SYNTH_W697_AFTER_SECOND_RESTORE',
    });
    assert.equal(goals.dryRunResume({ goalId: fixture.gated, actorId: 'u1' }).eligible, true);
    assert.equal(goals.resume({ goalId: fixture.gated, actorId: 'u1' }).state, 'active');
  } finally {
    secondDb.close();
  }
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: secondTargetDir, passphrase: PASSPHRASE }).ok, true,
    'the sealed second target was not mutated by the probe copy');
});

// ===========================================================================
// 8. W697 R02-RESTORE-REAPPROVAL: the epoch write is inside the BEGIN IMMEDIATE
//    hardening transaction; a COMMIT failure after it rolls user_version back.
// ===========================================================================
test('R02-RESTORE-REAPPROVAL independent audit W697: a COMMIT failure after the epoch write rolls PRAGMA user_version back, the failed target is removed, and a clean retry restores', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { withPausedPending: true });
  const withLiveDb = (fn) => {
    const db = new DatabaseSync(fixture.dbPath);
    try { db.exec('PRAGMA foreign_keys = ON;'); fn(db); } finally { db.close(); }
  };
  const addDeferredFk = (db) => {
    db.exec('CREATE UNIQUE INDEX w697_fo_id_enabled ON feature_overrides(id, enabled)');
    db.exec(`CREATE TABLE w697_deferred_fk_probe (
      id TEXT PRIMARY KEY,
      w697_parent_id TEXT NOT NULL,
      w697_parent_enabled INTEGER NOT NULL,
      FOREIGN KEY (w697_parent_id, w697_parent_enabled)
        REFERENCES feature_overrides(id, enabled) DEFERRABLE INITIALLY DEFERRED
    )`);
    db.exec("INSERT INTO w697_deferred_fk_probe(id, w697_parent_id, w697_parent_enabled) VALUES ('w697-child', 'fo_on', 1)");
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [],
      'the source fixture is FK-consistent before hardening changes feature_overrides.enabled');
  };
  const dropDeferredFk = (db) => {
    db.exec('DROP TABLE w697_deferred_fk_probe');
    db.exec('DROP INDEX w697_fo_id_enabled');
  };

  // (a) Exact statement order the hardening transaction uses, on a copy: a
  // deferred-FK COMMIT failure rolls PRAGMA user_version back with the rows.
  const semanticsPath = join(fixture.root, 'w697-txn-semantics.sqlite');
  copyFileSync(fixture.dbPath, semanticsPath);
  const semantics = new DatabaseSync(semanticsPath);
  try {
    semantics.exec('PRAGMA foreign_keys = ON;');
    addDeferredFk(semantics);
    assert.equal(semantics.prepare('PRAGMA user_version').get().user_version, 0);
    semantics.exec('BEGIN IMMEDIATE');
    semantics.exec("UPDATE feature_overrides SET enabled = 0 WHERE id = 'fo_on'");
    semantics.exec('PRAGMA user_version = 7');
    assert.equal(semantics.prepare('PRAGMA user_version').get().user_version, 7);
    assert.throws(() => semantics.exec('COMMIT'), /FOREIGN KEY constraint failed/);
    semantics.exec('ROLLBACK');
    assert.equal(semantics.prepare('PRAGMA user_version').get().user_version, 0,
      'ROLLBACK restored the pre-transaction user_version');
    assert.equal(semantics.prepare("SELECT enabled FROM feature_overrides WHERE id = 'fo_on'").get().enabled, 1);
  } finally {
    semantics.close();
  }

  // (b) The same deferred FK in the live source makes the real restore fail at
  // COMMIT, after applyRestoreGoalApprovalEpoch ran inside the transaction.
  withLiveDb(addDeferredFk);
  const badArchive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: badArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const badTarget = join(fixture.root, 'w697-commit-failure-target');
  let failure = null;
  try {
    restoreFullDatabaseBackup({
      archivePath: badArchive.archivePath, passphrase: PASSPHRASE, targetDir: badTarget,
      liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
    });
  } catch (caught) { failure = caught; }
  assert.ok(failure, 'the deferred FK must fail the restore');
  assert.equal(failure.code, 'ERR_RESTORE_HARDENING_FAILED');
  assert.match(failure.message, /restored target hardening failed and was rolled back/);
  assert.match(failure.message, /FOREIGN KEY constraint failed/);
  assert.equal(existsSync(badTarget), false, 'a rolled-back restore leaves no target behind');
  withLiveDb(dropDeferredFk);

  // (c) Clean retry: epoch goes 0 -> highest rowid and the sealed manifest verifies.
  const cleanArchive = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date('2026-12-23T10:30:00.000Z'),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const cleanTarget = join(fixture.root, 'w697-commit-clean-retry');
  const restored = restoreFullDatabaseBackup({
    archivePath: cleanArchive.archivePath, passphrase: PASSPHRASE, targetDir: cleanTarget,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY, now: new Date('2026-12-23T11:00:00.000Z'),
  });
  assert.equal(restored.ok, true);
  const report = readReport(cleanTarget);
  assert.equal(report.hardening.goalApprovalEpoch.previousEpoch, 0);
  assert.equal(report.hardening.goalApprovalEpoch.epoch, fixture.sourceMaxApprovalRowid);
  assert.equal(report.hardening.goalApprovalEpoch.changed, true);
  assert.equal(report.goalApprovalReconciliation.restoreEpoch, fixture.sourceMaxApprovalRowid);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: cleanTarget, passphrase: PASSPHRASE }).ok, true);
});
