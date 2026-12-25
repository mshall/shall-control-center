// V6.5 §4 first-class prompt Goals — integration tests against a REAL temp SQLite store
// and the REAL migration files (0001..0062 then 0063). No store is mocked. Fixtures are
// synthetic ids only; legacy organizations/users/workspaces/projects/prompts/objectives
// are seeded through the pre-0063 schema and 0062 backfills accounts + memberships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import {
  GoalService, GoalError, GOAL_STATES, GOAL_STATE_LABELS, GOAL_ONGOING_STATES, GOAL_TERMINAL_STATES,
  GOAL_TABLES, GOAL_DEFAULT_MAX_ROUNDS, GOAL_MAX_ROUNDS, GOAL_DEFAULT_MAX_ONGOING, GOAL_DEFAULT_MODEL_POLICY,
  GOAL_DEFAULT_APPROVAL_POLICY, canonicalJson, goalContentHash, criterionHash, checkpointHash, isGoalDone,
} from '../src/goals.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../shall-store/migrations/', import.meta.url));
const LAST_PRE_0062 = '0061_v6_godot_web_build_target';
const MIGRATION_0063 = '0063_v65_goals';
const FIXED_NOW = '2026-12-21T12:00:00.000Z';

const BASE_CRITERIA = [
  { id: 'crit_a', text: 'Weighted verified progress is honest', weight: 2, verification: 'test test/goals.test.js' },
  { id: 'crit_b', text: 'Paused, cancelled and deleted are not done', weight: 1 },
];

// ---------------------------------------------------------------------------
// real temp SQLite + real migration helpers
// ---------------------------------------------------------------------------

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-goals-'));
  const db = openStore(join(dir, 'store.db'));
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

/** Apply the real SQL files up to lastVersion and record them like migrate() does. */
function applyMigrationsThrough(db, lastVersion) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > lastVersion) break;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
      ran.push(version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return ran;
}

function seedLegacy(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t1', 'personal', 'Personal'), ('t2', 'other', 'Other');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_owner',   't1', 'owner@goals.invalid',     'Owner',     'org_owner', 'active'),
      ('u_admin',   't1', 'admin@goals.invalid',     'Admin',     'org_admin', 'active'),
      ('u_member',  't1', 'member@goals.invalid',    'Member',    'engineer',  'active'),
      ('u_other',   't2', 'other@goals.invalid',     'Other',     'org_owner', 'active'),
      ('u_suspended','t1', 'suspended@goals.invalid','Suspended', 'org_owner', 'suspended');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o1', 't1', 'Org One'), ('o2', 't2', 'Org Two'), ('o3', 't1', 'Org Three');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o1', 'u_owner', 'org_owner'), ('o1', 'u_admin', 'org_admin'), ('o1', 'u_member', 'engineer'),
      ('o1', 'u_suspended', 'org_owner'), ('o2', 'u_other', 'org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES
      ('w1', 'o1', 'Main'), ('w2', 'o2', 'Other'), ('w3', 'o3', 'Third');
    INSERT INTO projects (id, workspace_id, name, kind) VALUES
      ('p1', 'w1', 'Goal Project', 'greenfield'), ('p1b', 'w1', 'Second Goal Project', 'greenfield'),
      ('p2', 'w2', 'Other Project', 'greenfield'), ('p3', 'w3', 'Third Project', 'greenfield');
    INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES
      ('pr1', 'p1', 'Work on the goal'), ('pr2', 'p2', 'Other prompt');
    INSERT INTO conversations (id, project_id, title) VALUES
      ('c1', 'p1', 'Goal conversation'), ('c2', 'p2', 'Other conversation');
    INSERT INTO objectives (id, project_id, title, status) VALUES
      ('obj1', 'p1', 'Mission linked to goal', 'draft'), ('obj_other', 'p2', 'Other mission', 'draft');
  `);
}

/** Fresh temp file store at 0062, seeded legacy data, then migrate() applies 0063. */
function goalStore(t, options = {}) {
  const { db } = tempStore(t);
  applyMigrationsThrough(db, LAST_PRE_0062);
  seedLegacy(db);
  const ran = migrate(db);
  const clock = { now: FIXED_NOW };
  const svc = new GoalService(db, { now: () => clock.now, evidenceGatePolicy: 'compat', ...options });
  return { db, svc, clock, ran };
}

function baseInput(overrides = {}) {
  return {
    actorId: 'u_owner', workspaceId: 'w1', projectId: 'p1', missionId: 'obj1',
    title: 'Ship first-class Goals', objective: 'Give prompts a durable, verifiable goal',
    acceptanceCriteria: BASE_CRITERIA.map((criterion) => ({ ...criterion })),
    scope: ['goal service'], exclusions: ['ui'], priority: 'high',
    deadlineAt: '2026-12-31T00:00:00.000Z', budget: { limitUsd: 10 },
    modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 },
    approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] },
    checkpoints: [], requiredCredentials: [], maxRounds: 5,
    ...overrides,
  };
}

function goalError(fn) {
  try { fn(); } catch (error) {
    assert.ok(error instanceof GoalError, `expected GoalError, got: ${error?.stack ?? error}`);
    return error;
  }
  assert.fail('expected a GoalError to be thrown');
}

function verifyAllCriteria(svc, goalId, actorId = 'u_owner') {
  let goal = svc.get({ goalId, actorId });
  for (const criterion of goal.acceptanceCriteria) {
    if (criterion.status === 'verified') continue;
    const evidence = svc.addEvidence({ goalId, actorId, criterionId: criterion.id, kind: 'test', title: `evidence for ${criterion.id}`, locator: 'test://goals' });
    goal = svc.verifyCriterion({ goalId, actorId, criterionId: criterion.id, evidenceId: evidence.id });
  }
  return goal;
}

// ---------------------------------------------------------------------------
// migration
// ---------------------------------------------------------------------------

test('0063 applies to a fresh store (with later migrations present) and re-running the SQL is safe', (t) => {
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  assert.ok(files.includes('0063_v65_goals.sql'), '0063 migration file must exist');
  assert.equal(files.filter((file) => file.startsWith('0063_')).length, 1);
  const { db } = tempStore(t);
  const ran = migrate(db);
  assert.ok(ran.includes(MIGRATION_0063), '0063 must run on a fresh store');
  assert.equal(ran.filter((version) => version === MIGRATION_0063).length, 1);
  for (const table of GOAL_TABLES) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `${table} was not created`);
  }
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_goal_%'").get().n), 16);
  assert.deepEqual(migrate(db), [], 'a second migrate() must be a no-op');
  const sql = readFileSync(join(MIGRATIONS_DIR, '0063_v65_goals.sql'), 'utf8');
  db.exec(sql); // raw SQL re-run: every statement is IF NOT EXISTS
  assert.deepEqual(migrate(db), []);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_revisions').get().n), 0);
});

test('0063 upgrades an existing 0062 store without rewriting any pre-existing row', (t) => {
  const { db } = tempStore(t);
  applyMigrationsThrough(db, '0062_v64_accounts_identity');
  seedLegacy(db);
  const legacyTables = ['tenants', 'users', 'organizations', 'org_members', 'workspaces', 'projects', 'prompt_runs', 'conversations', 'objectives'];
  const snapshot = () => Object.fromEntries(legacyTables.map((table) => [table, JSON.parse(JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()))]));
  const before = snapshot();
  const ran = migrate(db);
  assert.equal(ran[0], MIGRATION_0063, '0063 applies first after 0062');
  assert.deepEqual(snapshot(), before, '0063 must not rewrite legacy rows');
  for (const table of GOAL_TABLES) assert.equal(Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), 0);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = ?").get(MIGRATION_0063).n), 1);
});

// ---------------------------------------------------------------------------
// create / read / isolation
// ---------------------------------------------------------------------------

test('create drafts a goal with stable id, links, revision 1 and honest assessing progress', (t) => {
  const { svc } = goalStore(t);
  assert.deepEqual([...GOAL_STATES], ['draft', 'active', 'pausing', 'paused', 'waiting', 'blocked', 'needs_action', 'verifying', 'completed', 'cancelled', 'archived', 'deleted']);
  assert.equal(GOAL_STATE_LABELS.needs_action, 'Needs action');
  assert.equal(GOAL_DEFAULT_MODEL_POLICY.requireLocal, false);
  assert.equal(GOAL_DEFAULT_APPROVAL_POLICY.mode, 'auto');

  const minimal = svc.create({ actorId: 'u_owner', workspaceId: 'w1', title: 'Minimal goal', objective: 'Only the required fields' });
  assert.match(minimal.id, /^goal_[a-f0-9]{18}$/);
  assert.equal(minimal.state, 'draft'); assert.equal(minimal.stateLabel, 'Draft'); assert.equal(minimal.isDone, false);
  assert.equal(minimal.ownerUserId, 'u_owner'); assert.equal(minimal.tenantId, 't1'); assert.equal(minimal.workspaceId, 'w1');
  assert.equal(minimal.projectId, null); assert.equal(minimal.missionId, null);
  assert.equal(minimal.priority, 'normal'); assert.equal(minimal.deadlineAt, null);
  assert.deepEqual(minimal.budget, { currency: 'USD', limitUsd: 0, spentUsd: 0, remainingUsd: 0, exhausted: false });
  assert.deepEqual(minimal.modelPolicy, { allowed: [], denied: [], requireLocal: false, maxCostUsdPerRun: 0 });
  assert.deepEqual(minimal.approvalPolicy, { mode: 'auto', approvers: [], requiredFor: [] });
  assert.equal(minimal.roundGuard.maxRounds, GOAL_DEFAULT_MAX_ROUNDS);
  assert.equal(minimal.progress.assessing, true); assert.equal(minimal.progress.percent, null); assert.equal(minimal.progress.totalWeight, 0);
  assert.equal(minimal.revision.number, 1); assert.equal(minimal.revision.prevHash, null); assert.match(minimal.revision.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(minimal.revisionCount, 1); assert.equal(minimal.createdAt, FIXED_NOW);
  assert.equal(minimal.dispatch.allowed, false);
  assert.ok(minimal.dispatch.reasons.some((reason) => reason.code === 'goal_not_active'));

  const draft = svc.create(baseInput());
  assert.equal(draft.state, 'draft'); assert.equal(draft.projectId, 'p1'); assert.equal(draft.missionId, 'obj1');
  assert.equal(draft.priority, 'high'); assert.equal(draft.deadlineAt, '2026-12-31T00:00:00.000Z');
  assert.equal(draft.budget.limitUsd, 10); assert.equal(draft.budget.exhausted, false);
  assert.deepEqual(draft.modelPolicy, { allowed: ['local-a'], denied: [], requireLocal: true, maxCostUsdPerRun: 0.25 });
  assert.deepEqual(draft.scope, ['goal service']); assert.deepEqual(draft.exclusions, ['ui']);
  assert.equal(draft.progress.assessing, false); assert.equal(draft.progress.percent, 0);
  assert.equal(draft.progress.totalWeight, 3); assert.equal(draft.progress.criteriaTotal, 2); assert.equal(draft.progress.criteriaVerified, 0);
  assert.equal(draft.acceptanceCriteria[0].status, 'unverified');
  assert.equal(draft.acceptanceCriteria[0].criterionHash, criterionHash(BASE_CRITERIA[0]));
  assert.equal(draft.acceptanceCriteria[1].criterionHash, criterionHash({ ...BASE_CRITERIA[1], verification: null }));
  assert.equal(draft.revision.createdAt, FIXED_NOW); assert.equal(draft.revision.createdBy, 'u_owner');
  assert.equal(draft.revision.changeSummary, 'Initial revision');

  assert.equal(svc.get({ goalId: draft.id, actorId: 'u_member' }).id, draft.id);
  assert.equal(svc.list({ actorId: 'u_owner' }).total, 2);
  assert.equal(svc.list({ actorId: 'u_owner', state: 'draft' }).total, 2);
  assert.equal(svc.list({ actorId: 'u_owner', state: 'active' }).total, 0);
  assert.equal(svc.list({ actorId: 'u_other' }).total, 0);
  assert.equal(svc.list({ actorId: 'u_owner', workspaceId: 'w1' }).total, 2);
  assert.equal(goalError(() => svc.list({ actorId: 'u_other', workspaceId: 'w1' })).code, 'goals/workspace-not-found');

  const activated = svc.activate({ goalId: draft.id, actorId: 'u_owner' });
  assert.equal(activated.state, 'active'); assert.equal(activated.resumedAt, FIXED_NOW);
  assert.equal(activated.dispatch.allowed, true); assert.equal(activated.dispatch.reasons.length, 0);
  assert.equal(svc.list({ actorId: 'u_owner', state: 'active' }).total, 1);
  assert.equal(svc.list({ actorId: 'u_owner', projectId: 'p1' }).total, 1);
});

test('cross-user, cross-workspace and foreign ids are rejected', (t) => {
  const { svc } = goalStore(t);

  let error = goalError(() => svc.create(baseInput({ projectId: 'p2', missionId: null })));
  assert.equal(error.code, 'goals/invalid-input');
  assert.ok(error.details.errors.some((item) => item.code === 'goals/foreign-project'));

  error = goalError(() => svc.create(baseInput({ missionId: 'obj_other' })));
  assert.equal(error.code, 'goals/invalid-input');
  assert.ok(error.details.errors.some((item) => item.code === 'goals/foreign-mission'));

  error = goalError(() => svc.create(baseInput({ projectId: 'p1b' })));
  assert.equal(error.code, 'goals/invalid-input');
  assert.ok(error.details.errors.some((item) => item.code === 'goals/mission-project-mismatch'));

  error = goalError(() => svc.create(baseInput({ dependencies: ['goal_does_not_exist'] })));
  assert.ok(error.details.errors.some((item) => item.code === 'goals/foreign-dependency'));

  const otherGoal = svc.create(baseInput({ actorId: 'u_other', workspaceId: 'w2', projectId: 'p2', missionId: null, title: 'Other workspace goal' }));
  assert.equal(otherGoal.workspaceId, 'w2');
  error = goalError(() => svc.create(baseInput({ dependencies: [otherGoal.id] })));
  assert.ok(error.details.errors.some((item) => item.code === 'goals/foreign-dependency'));

  error = goalError(() => svc.create(baseInput({ approvalPolicy: { mode: 'designated', approvers: ['u_other'], requiredFor: ['resume'] } })));
  assert.ok(error.details.errors.some((item) => item.code === 'goals/invalid-approver'));

  error = goalError(() => svc.create(baseInput({ actorId: 'u_other', workspaceId: 'w1' })));
  assert.equal(error.code, 'goals/workspace-not-found');

  const ownerGoal = svc.create(baseInput());
  assert.equal(goalError(() => svc.get({ goalId: ownerGoal.id, actorId: 'u_other' })).code, 'goals/not-found');
  assert.equal(goalError(() => svc.get({ goalId: ownerGoal.id, actorId: 'u_suspended' })).code, 'goals/not-found');
  assert.equal(goalError(() => svc.get({ goalId: 'goal_missing', actorId: 'u_owner' })).code, 'goals/not-found');
  assert.equal(svc.get({ goalId: ownerGoal.id, actorId: 'u_member' }).id, ownerGoal.id);

  // A plain member cannot mutate an owner's goal; a workspace admin can.
  assert.equal(goalError(() => svc.revise({ goalId: ownerGoal.id, actorId: 'u_member', expectedRevision: 1, changes: { title: 'nope' } })).code, 'goals/forbidden');
  const memberGoal = svc.create(baseInput({ actorId: 'u_member', title: 'Member-owned goal' }));
  assert.equal(memberGoal.ownerUserId, 'u_member');
  const adminRevised = svc.revise({ goalId: memberGoal.id, actorId: 'u_admin', expectedRevision: 1, changes: { title: 'Admin revised' } });
  assert.equal(adminRevised.title, 'Admin revised');

  // Self-dependency and cycles are rejected by preview and revise.
  const g1 = svc.create(baseInput({ title: 'Dependency root' }));
  const g2 = svc.create(baseInput({ title: 'Dependency child', dependencies: [g1.id] }));
  let preview = svc.previewRevision({ goalId: g1.id, actorId: 'u_owner', changes: { dependencies: [g1.id] } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/self-dependency'));
  preview = svc.previewRevision({ goalId: g1.id, actorId: 'u_owner', changes: { dependencies: [g2.id] } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/dependency-cycle'));
  error = goalError(() => svc.revise({ goalId: g1.id, actorId: 'u_owner', expectedRevision: 1, changes: { dependencies: [g2.id] } }));
  assert.equal(error.code, 'goals/invalid-input');
  assert.ok(error.details.errors.some((item) => item.code === 'goals/dependency-cycle'));
});

// ---------------------------------------------------------------------------
// immutable revisions + impact preview
// ---------------------------------------------------------------------------

test('previewRevision reports weighted impact without writes; revise appends an immutable hash-chained revision', (t) => {
  const { db, svc } = goalStore(t);
  const created = svc.create(baseInput());
  const evidence = svc.addEvidence({ goalId: created.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'goals tests pass', locator: 'test://goals' });
  let current = svc.verifyCriterion({ goalId: created.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  assert.equal(current.progress.percent, 66.67);
  svc.activate({ goalId: created.id, actorId: 'u_owner' });

  const keepCritA = { ...BASE_CRITERIA[0] };
  const renamedCritB = { ...BASE_CRITERIA[1], text: 'Paused, cancelled and deleted are never done' };
  const changeB = { acceptanceCriteria: [keepCritA, renamedCritB] };
  const eventsBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM goal_events WHERE goal_id = ?').get(created.id).n);

  let preview = svc.previewRevision({ goalId: created.id, actorId: 'u_owner', changes: changeB });
  assert.equal(preview.ok, true); assert.deepEqual(preview.errors, []);
  assert.equal(preview.basedOnRevision, 1); assert.equal(preview.nextRevision, 2);
  assert.deepEqual(preview.changedFields, ['acceptanceCriteria']);
  assert.equal(preview.impact.progress.before.percent, 66.67);
  assert.equal(preview.impact.progress.after.percent, 66.67, 'unchanged crit_a keeps its verified weight');
  assert.deepEqual(preview.impact.criteria.modified.map((item) => item.criterionId), ['crit_b']);
  assert.deepEqual(preview.impact.criteria.invalidatedVerifications, []);
  assert.deepEqual(preview.impact.criteria.preservedVerifications, ['crit_a']);
  assert.match(preview.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_revisions WHERE goal_id = ?').get(created.id).n), 1, 'preview must not write a revision');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_events WHERE goal_id = ?').get(created.id).n), eventsBefore, 'preview must not write an event');
  assert.equal(svc.get({ goalId: created.id, actorId: 'u_owner' }).title, created.title);

  const changeA = { acceptanceCriteria: [{ ...BASE_CRITERIA[0], text: 'Weighted verified progress is honest and tested' }, renamedCritB] };
  preview = svc.previewRevision({ goalId: created.id, actorId: 'u_owner', changes: changeA });
  assert.equal(preview.ok, true);
  assert.equal(preview.impact.progress.after.percent, 0, 'renaming crit_a invalidates its verified weight');
  assert.deepEqual(preview.impact.criteria.invalidatedVerifications.map((item) => item.criterionId), ['crit_a']);
  assert.equal(preview.impact.criteria.invalidatedVerifications[0].reason, 'modified');
  assert.deepEqual(preview.impact.criteria.preservedVerifications, []);

  const conflict = goalError(() => svc.revise({ goalId: created.id, actorId: 'u_owner', expectedRevision: 0, changes: changeA }));
  assert.equal(conflict.code, 'goals/conflict'); assert.equal(conflict.status, 409);
  assert.equal(conflict.details.currentRevision, 1);

  const revised = svc.revise({ goalId: created.id, actorId: 'u_owner', expectedRevision: 1, changes: changeA, summary: 'Sharpen the acceptance criterion' });
  assert.equal(revised.revision.number, 2);
  assert.equal(revised.revision.prevHash, created.revision.contentHash, 'revisions form a hash chain');
  assert.equal(revised.revision.contentHash, preview.contentHash, 'the previewed hash is the hash that is appended');
  assert.equal(revised.revision.changeSummary, 'Sharpen the acceptance criterion');
  assert.equal(revised.revision.createdBy, 'u_owner');
  assert.equal(revised.progress.percent, 0);
  assert.equal(revised.revisionCount, 2);
  assert.equal(revised.state, 'active', 'revising does not change lifecycle state');

  const conflictAgain = goalError(() => svc.revise({ goalId: created.id, actorId: 'u_owner', expectedRevision: 1, changes: { title: 'stale writer' } }));
  assert.equal(conflictAgain.code, 'goals/conflict'); assert.equal(conflictAgain.details.currentRevision, 2);

  const history = svc.history({ goalId: created.id, actorId: 'u_owner' });
  assert.equal(history.revisions.length, 2);
  assert.equal(history.revisions[0].content.title, created.title, 'old revision content is unchanged');
  assert.equal(history.revisions[0].contentHash, created.revision.contentHash);
  assert.equal(history.revisions[1].prevHash, created.revision.contentHash);
  assert.equal(history.revisions[1].content.title, created.title);
  assert.equal(history.revisions[1].content.acceptanceCriteria[0].text, 'Weighted verified progress is honest and tested');
  assert.ok(svc.proof({ goalId: created.id, actorId: 'u_owner' }).verifications.length >= 1, 'verification evidence is preserved though progress dropped');

  assert.throws(() => db.prepare("UPDATE goal_revisions SET change_summary = 'tampered' WHERE goal_id = ?").run(created.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM goal_revisions WHERE goal_id = ?').run(created.id), /append-only/);
  assert.deepEqual(svc.verifyIntegrity({ goalId: created.id, actorId: 'u_owner' }), { goalId: created.id, ok: true, errors: [], revisionCount: 2, currentRevision: 2 });

  preview = svc.previewRevision({ goalId: created.id, actorId: 'u_owner', changes: { title: revised.title } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/no-changes'));
  preview = svc.previewRevision({ goalId: created.id, actorId: 'u_owner', changes: { bogus: true } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/invalid-input'));

  svc.recordUsage({ goalId: created.id, actorId: 'u_owner', amountUsd: 5, note: 'one paid call' });
  preview = svc.previewRevision({ goalId: created.id, actorId: 'u_owner', changes: { budget: { limitUsd: 1 } } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/budget-below-spent'));
});

// ---------------------------------------------------------------------------
// evidence, verification, checkpoints
// ---------------------------------------------------------------------------

test('verification requires evidence bound to the exact criterion hash; rejected verdicts earn no progress', (t) => {
  const { db, svc } = goalStore(t);
  const goal = svc.create(baseInput());

  assert.equal(goalError(() => svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: 'gevid_missing' })).code, 'goals/evidence-not-found');
  const wrong = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_b', kind: 'test', title: 'evidence for crit_b' });
  assert.equal(goalError(() => svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: wrong.id })).code, 'goals/evidence-mismatch');
  assert.equal(goalError(() => svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_nope', title: 'x' })).code, 'goals/unknown-criterion');
  assert.equal(goalError(() => svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', title: '   ' })).code, 'goals/invalid-input');

  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'goals tests pass', locator: 'test://goals', summary: 'node --test goals.test.js', digest: 'sha256:test' });
  assert.equal(evidence.criterionHash, criterionHash(BASE_CRITERIA[0]));
  let view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  assert.equal(view.progress.percent, 66.67); assert.equal(view.progress.criteriaVerified, 1);
  assert.equal(view.acceptanceCriteria.find((item) => item.id === 'crit_a').status, 'verified');
  assert.equal(view.acceptanceCriteria.find((item) => item.id === 'crit_a').evidenceId, evidence.id);

  view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id, verdict: 'rejected', note: 'flaky' });
  assert.equal(view.progress.percent, 0); assert.equal(view.progress.criteriaVerified, 0);
  assert.equal(view.acceptanceCriteria.find((item) => item.id === 'crit_a').status, 'rejected');

  view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id, verdict: 'verified' });
  assert.equal(view.progress.percent, 66.67);

  let proof = svc.proof({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(proof.evidence.length, 2);
  assert.equal(proof.verifications.filter((item) => item.verdict === 'rejected').length, 1);
  assert.equal(proof.verifications.filter((item) => item.verdict === 'verified').length, 2);
  assert.equal(proof.criteria.find((item) => item.id === 'crit_a').status, 'verified');
  assert.equal(proof.criteria.find((item) => item.id === 'crit_a').evidence.length, 1);

  const revised = svc.revise({
    goalId: goal.id, actorId: 'u_owner', expectedRevision: 1,
    changes: { acceptanceCriteria: [{ ...BASE_CRITERIA[0], text: 'Weighted verified progress is honest and tested' }, { ...BASE_CRITERIA[1] }] },
  });
  assert.equal(revised.progress.percent, 0, 'a rewritten criterion loses its old verified weight');
  assert.equal(goalError(() => svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id })).code, 'goals/evidence-mismatch', 'old evidence cannot verify a new criterion hash');

  const evidence2 = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'goals tests pass (v2)', locator: 'test://goals/v2' });
  view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence2.id });
  assert.equal(view.progress.percent, 66.67);
  proof = svc.proof({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(proof.criteria.find((item) => item.id === 'crit_a').verifications.length, 4);

  assert.throws(() => db.prepare("UPDATE goal_evidence SET title = 'tampered' WHERE id = ?").run(evidence.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM goal_evidence WHERE id = ?').run(evidence.id), /append-only/);
  assert.throws(() => db.prepare("UPDATE goal_verifications SET verdict = 'rejected'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM goal_verifications').run(), /append-only/);
});

test('required checkpoints gate resume and a changed definition invalidates a met checkpoint', (t) => {
  const { svc } = goalStore(t);
  const goal = svc.create(baseInput({
    checkpoints: [{ id: 'cp_a', title: 'Design reviewed', required: true }, { id: 'cp_b', title: 'Optional note', required: false }],
  }));
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });
  svc.pause({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).checkpoints.find((item) => item.id === 'cp_a').met, false);

  let dry = svc.dryRunResume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(dry.eligible, false);
  assert.ok(dry.blockers.some((item) => item.code === 'checkpoint_unmet' && item.checkpointId === 'cp_a'));
  let error = goalError(() => svc.resume({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/resume-blocked');
  assert.ok(error.details.blockers.some((item) => item.code === 'checkpoint_unmet'));
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'paused', 'a blocked resume leaves the goal paused');

  let view = svc.meetCheckpoint({ goalId: goal.id, actorId: 'u_owner', checkpointId: 'cp_a' });
  assert.equal(view.checkpoints.find((item) => item.id === 'cp_a').met, true);
  assert.equal(view.checkpoints.find((item) => item.id === 'cp_b').met, false);
  dry = svc.dryRunResume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(dry.eligible, true);
  assert.ok(dry.preserved.metCheckpoints.includes('cp_a'));

  const changed = svc.revise({
    goalId: goal.id, actorId: 'u_owner', expectedRevision: 1,
    changes: { checkpoints: [{ id: 'cp_a', title: 'Design reviewed by owner', required: true }, { id: 'cp_b', title: 'Optional note', required: false }] },
  });
  assert.equal(changed.checkpoints.find((item) => item.id === 'cp_a').met, false, 'a changed checkpoint definition is not met');
  assert.equal(svc.dryRunResume({ goalId: goal.id, actorId: 'u_owner' }).blockers.some((item) => item.code === 'checkpoint_unmet'), true);

  svc.meetCheckpoint({ goalId: goal.id, actorId: 'u_owner', checkpointId: 'cp_a' });
  const resumed = svc.resume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.checkpoints.find((item) => item.id === 'cp_a').met, true);
  assert.equal(goalError(() => svc.meetCheckpoint({ goalId: goal.id, actorId: 'u_owner', checkpointId: 'cp_none' })).code, 'goals/unknown-checkpoint');
});

// ---------------------------------------------------------------------------
// pause / resume / dispatch / accepted results
// ---------------------------------------------------------------------------

test('pause freezes dispatch, scheduled runs and retries; resume never repeats an accepted result', (t) => {
  const { svc } = goalStore(t);
  const goal = svc.create(baseInput());
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });
  const first = svc.claimDispatch({ goalId: goal.id, actorId: 'u_owner', kind: 'dispatch', promptRunId: 'pr1', resultKey: 'res-1' });
  assert.equal(first.round, 1); assert.equal(first.maxRounds, 5); assert.match(first.claimId, /^gevt_/);
  assert.equal(svc.checkDispatch({ goalId: goal.id, actorId: 'u_owner' }).allowed, true);

  const pausing = svc.requestPause({ goalId: goal.id, actorId: 'u_owner', reason: 'owner paused during execution' });
  assert.equal(pausing.state, 'pausing'); assert.equal(pausing.dispatchFrozen, true);
  assert.equal(pausing.dispatch.allowed, false);
  for (const kind of ['dispatch', 'scheduled', 'retry']) {
    const check = svc.checkDispatch({ goalId: goal.id, actorId: 'u_owner', kind });
    assert.equal(check.allowed, false);
    assert.ok(check.reasons.some((item) => item.code === 'goal_paused'));
    assert.ok(check.reasons.some((item) => item.code === 'dispatch_frozen'));
    const blocked = goalError(() => svc.claimDispatch({ goalId: goal.id, actorId: 'u_owner', kind }));
    assert.equal(blocked.code, 'goals/dispatch-blocked');
    assert.ok(blocked.details.reasons.some((item) => item.code === 'goal_paused'));
  }
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).roundGuard.roundsUsed, 1, 'blocked claims consume no round');

  const paused = svc.confirmPause({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(paused.state, 'paused'); assert.equal(paused.isDone, false);
  let resumed = svc.resume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(resumed.state, 'active'); assert.equal(resumed.dispatch.allowed, true);

  const accepted = svc.acceptResult({ goalId: goal.id, actorId: 'u_owner', resultKey: 'res-1', summary: 'delivered' });
  assert.equal(accepted.duplicate, false); assert.match(accepted.id, /^gres_/);
  const again = svc.acceptResult({ goalId: goal.id, actorId: 'u_owner', resultKey: 'res-1', summary: 'different payload is ignored' });
  assert.equal(again.duplicate, true); assert.equal(again.id, accepted.id);

  svc.pause({ goalId: goal.id, actorId: 'u_owner' });
  const dry = svc.dryRunResume({ goalId: goal.id, actorId: 'u_owner' });
  assert.ok(dry.preserved.acceptedResults.includes('res-1'));
  assert.equal(svc.dryRunResume({ goalId: goal.id, actorId: 'u_owner' }).eligible, true);
  svc.resume({ goalId: goal.id, actorId: 'u_owner' });

  const checkAccepted = svc.checkDispatch({ goalId: goal.id, actorId: 'u_owner', resultKey: 'res-1' });
  assert.equal(checkAccepted.allowed, false); assert.ok(checkAccepted.reasons.some((item) => item.code === 'already_accepted'));
  const blocked = goalError(() => svc.claimDispatch({ goalId: goal.id, actorId: 'u_owner', resultKey: 'res-1' }));
  assert.equal(blocked.code, 'goals/dispatch-blocked');
  assert.ok(blocked.details.reasons.some((item) => item.code === 'already_accepted'));

  const next = svc.claimDispatch({ goalId: goal.id, actorId: 'u_owner', kind: 'dispatch', resultKey: 'res-2' });
  assert.equal(next.round, 2);
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).roundGuard.roundsUsed, 2);

  const immediate = svc.pause({ goalId: goal.id, actorId: 'u_owner', reason: 'stop now' });
  assert.equal(immediate.state, 'paused'); assert.equal(immediate.dispatchFrozen, true); assert.equal(immediate.dispatch.allowed, false);
  assert.equal(immediate.dispatch.reasons.some((item) => item.code === 'goal_paused'), true);

  const blockedEvent = svc.history({ goalId: goal.id, actorId: 'u_owner' }).events.find((event) => event.type === 'dispatch_blocked');
  assert.ok(blockedEvent, 'blocked dispatch attempts are audited');
  assert.ok(blockedEvent.detail.reasons.includes('goal_paused'));
});

test('a fresh service instance sees the persisted paused goal, its evidence and accepted results (relaunch)', (t) => {
  const { db, svc } = goalStore(t);
  const goal = svc.create(baseInput());
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });
  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'relaunch evidence' });
  svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  svc.acceptResult({ goalId: goal.id, actorId: 'u_owner', resultKey: 'result-1' });
  svc.pause({ goalId: goal.id, actorId: 'u_owner', reason: 'before relaunch' });

  const relaunched = new GoalService(db, { now: () => '2026-12-21T13:00:00.000Z', evidenceGatePolicy: 'compat' });
  const view = relaunched.get({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(view.state, 'paused');
  assert.equal(view.progress.percent, 66.67);
  assert.deepEqual(view.acceptedResults.map((item) => item.resultKey), ['result-1']);
  assert.equal(view.revisionCount, 1);
  assert.equal(relaunched.verifyIntegrity({ goalId: goal.id, actorId: 'u_owner' }).ok, true);

  const resumed = relaunched.resume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.resumedAt, '2026-12-21T13:00:00.000Z');
  const blocked = goalError(() => relaunched.claimDispatch({ goalId: goal.id, actorId: 'u_owner', resultKey: 'result-1' }));
  assert.equal(blocked.code, 'goals/dispatch-blocked');
  assert.ok(blocked.details.reasons.some((item) => item.code === 'already_accepted'));
});

test('resume revalidates owner membership and required credentials', (t) => {
  const { db, clock, svc } = goalStore(t);
  db.exec('CREATE TABLE test_credential_grants (ref TEXT PRIMARY KEY)');
  const checking = new GoalService(db, {
    now: () => clock.now,
    evidenceGatePolicy: 'compat',
    credentialCheck: (ref) => Boolean(db.prepare('SELECT 1 AS ok FROM test_credential_grants WHERE ref = ?').get(ref)),
  });

  // No credential checker configured: activation is blocked, never assumed valid.
  const noChecker = svc.create(baseInput({ requiredCredentials: ['github'], title: 'credential gated without checker' }));
  const noCheckerError = goalError(() => svc.activate({ goalId: noChecker.id, actorId: 'u_owner' }));
  assert.equal(noCheckerError.code, 'goals/activation-blocked');
  assert.ok(noCheckerError.details.blockers.some((item) => item.code === 'credential_check_unavailable' && item.credential === 'github'));
  assert.equal(svc.get({ goalId: noChecker.id, actorId: 'u_owner' }).state, 'draft');

  const goal = checking.create(baseInput({ requiredCredentials: ['github'] }));
  const blocked = goalError(() => checking.activate({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(blocked.code, 'goals/activation-blocked');
  assert.ok(blocked.details.blockers.some((item) => item.code === 'credential_unavailable' && item.credential === 'github'));
  db.prepare('INSERT INTO test_credential_grants (ref) VALUES (?)').run('github');
  assert.equal(checking.activate({ goalId: goal.id, actorId: 'u_owner' }).state, 'active');

  checking.pause({ goalId: goal.id, actorId: 'u_owner' });
  db.prepare('DELETE FROM test_credential_grants WHERE ref = ?').run('github');
  let dry = checking.dryRunResume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(dry.eligible, false);
  assert.ok(dry.blockers.some((item) => item.code === 'credential_unavailable'));
  db.prepare('INSERT INTO test_credential_grants (ref) VALUES (?)').run('github');
  assert.equal(checking.dryRunResume({ goalId: goal.id, actorId: 'u_owner' }).eligible, true);

  // Revoke the owner's normalized membership: a workspace admin can still inspect the
  // goal but resume reports the owner membership blocker; the revoked owner cannot read it.
  db.prepare("UPDATE shall_account_memberships SET status = 'revoked' WHERE account_id = 'acc_u_owner' AND organization_id = 'o1'").run();
  dry = checking.dryRunResume({ goalId: goal.id, actorId: 'u_admin' });
  assert.ok(dry.blockers.some((item) => item.code === 'owner_membership_inactive'));
  assert.equal(goalError(() => checking.get({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/not-found');
  db.prepare("UPDATE shall_account_memberships SET status = 'active' WHERE account_id = 'acc_u_owner' AND organization_id = 'o1'").run();
  assert.equal(checking.resume({ goalId: goal.id, actorId: 'u_owner' }).state, 'active');
});

test('resume revalidates policy approval, budget and predecessor completion', (t) => {
  const { svc } = goalStore(t);

  // Approval policy: designated approver, approval bound to the exact revision hash.
  const gated = svc.create(baseInput({
    title: 'Designated resume gate',
    approvalPolicy: { mode: 'designated', approvers: ['u_member'], requiredFor: ['resume'] },
  }));
  svc.activate({ goalId: gated.id, actorId: 'u_owner' });
  svc.pause({ goalId: gated.id, actorId: 'u_owner' });
  let dry = svc.dryRunResume({ goalId: gated.id, actorId: 'u_owner' });
  assert.ok(dry.blockers.some((item) => item.code === 'approval_required' && item.scope === 'resume'));
  assert.equal(goalError(() => svc.approve({ goalId: gated.id, actorId: 'u_admin', scope: 'resume' })).code, 'goals/forbidden');
  assert.equal(goalError(() => svc.approve({ goalId: gated.id, actorId: 'u_member', scope: 'dispatch' })).code, 'goals/invalid-input');
  const approved = svc.approve({ goalId: gated.id, actorId: 'u_member', scope: 'resume', decision: 'approved', note: 'designated reviewer' });
  assert.equal(approved.approvals.find((item) => item.scope === 'resume').decision, 'approved');
  assert.equal(svc.dryRunResume({ goalId: gated.id, actorId: 'u_owner' }).eligible, true);

  svc.revise({ goalId: gated.id, actorId: 'u_owner', expectedRevision: 1, changes: { title: 'Designated resume gate (revised)' } });
  dry = svc.dryRunResume({ goalId: gated.id, actorId: 'u_owner' });
  assert.ok(dry.blockers.some((item) => item.code === 'approval_required'), 'any revision invalidates prior approvals');
  svc.approve({ goalId: gated.id, actorId: 'u_member', scope: 'resume' });
  assert.equal(svc.resume({ goalId: gated.id, actorId: 'u_owner' }).state, 'active');

  // Budget ledger: idempotent usage, over-budget rejection, exhausted budget blocks resume.
  const budgeted = svc.create(baseInput({ title: 'Budgeted goal', budget: { limitUsd: 5 } }));
  svc.activate({ goalId: budgeted.id, actorId: 'u_owner' });
  const use1 = svc.recordUsage({ goalId: budgeted.id, actorId: 'u_owner', amountUsd: 2, note: 'run 1', idempotencyKey: 'run-1' });
  assert.equal(use1.duplicate, false); assert.equal(use1.budget.spentUsd, 2);
  const use1b = svc.recordUsage({ goalId: budgeted.id, actorId: 'u_owner', amountUsd: 2, idempotencyKey: 'run-1' });
  assert.equal(use1b.duplicate, true); assert.equal(use1b.budget.spentUsd, 2);
  assert.equal(goalError(() => svc.recordUsage({ goalId: budgeted.id, actorId: 'u_owner', amountUsd: 4 })).code, 'goals/budget-exceeded');
  const use2 = svc.recordUsage({ goalId: budgeted.id, actorId: 'u_owner', amountUsd: 3, note: 'run 2' });
  assert.equal(use2.budget.exhausted, true); assert.equal(use2.budget.remainingUsd, 0);
  svc.pause({ goalId: budgeted.id, actorId: 'u_owner' });
  dry = svc.dryRunResume({ goalId: budgeted.id, actorId: 'u_owner' });
  assert.ok(dry.blockers.some((item) => item.code === 'budget_exhausted'));
  let preview = svc.previewRevision({ goalId: budgeted.id, actorId: 'u_owner', changes: { budget: { limitUsd: 1 } } });
  assert.equal(preview.ok, false); assert.ok(preview.errors.some((item) => item.code === 'goals/budget-below-spent'));
  svc.revise({ goalId: budgeted.id, actorId: 'u_owner', expectedRevision: 1, changes: { budget: { limitUsd: 10 } } });
  assert.equal(svc.dryRunResume({ goalId: budgeted.id, actorId: 'u_owner' }).eligible, true);
  assert.equal(svc.resume({ goalId: budgeted.id, actorId: 'u_owner' }).state, 'active');

  // Predecessors: dependency can be added while paused, but resume needs it completed.
  const predecessor = svc.create(baseInput({ title: 'Predecessor goal' }));
  const dependent = svc.create(baseInput({ title: 'Dependent goal' }));
  svc.activate({ goalId: dependent.id, actorId: 'u_owner' });
  svc.pause({ goalId: dependent.id, actorId: 'u_owner' });
  svc.revise({ goalId: dependent.id, actorId: 'u_owner', expectedRevision: 1, changes: { dependencies: [predecessor.id] } });
  dry = svc.dryRunResume({ goalId: dependent.id, actorId: 'u_owner' });
  assert.ok(dry.blockers.some((item) => item.code === 'predecessor_incomplete' && item.dependencyGoalId === predecessor.id));
  assert.ok(dry.blockers.some((item) => item.code === 'predecessor_incomplete' && item.state === 'draft'));

  const blockedActivation = svc.create(baseInput({ title: 'Blocked on predecessor', dependencies: [predecessor.id] }));
  let error = goalError(() => svc.activate({ goalId: blockedActivation.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/activation-blocked');
  assert.ok(error.details.blockers.some((item) => item.code === 'predecessor_incomplete'));

  svc.activate({ goalId: predecessor.id, actorId: 'u_owner' });
  verifyAllCriteria(svc, predecessor.id);
  svc.transition({ goalId: predecessor.id, actorId: 'u_owner', to: 'verifying' });
  const donePredecessor = svc.complete({ goalId: predecessor.id, actorId: 'u_owner' });
  assert.equal(donePredecessor.state, 'completed'); assert.equal(donePredecessor.progress.percent, 100);

  assert.equal(svc.dryRunResume({ goalId: dependent.id, actorId: 'u_owner' }).eligible, true);
  assert.equal(svc.resume({ goalId: dependent.id, actorId: 'u_owner' }).state, 'active');
  assert.equal(svc.activate({ goalId: blockedActivation.id, actorId: 'u_owner' }).state, 'active');
});

test('bounded ongoing-goal guard limits concurrent goals and the round bound survives resume', (t) => {
  const { db, clock, svc: defaultSvc } = goalStore(t);
  const svc = new GoalService(db, { now: () => clock.now, evidenceGatePolicy: 'compat', maxOngoingGoals: 1 });
  assert.equal(defaultSvc.maxOngoingGoals, GOAL_DEFAULT_MAX_ONGOING);
  assert.equal(GOAL_DEFAULT_MAX_ONGOING, 5);

  const a = svc.create(baseInput({ title: 'Ongoing A', maxRounds: 1 }));
  svc.activate({ goalId: a.id, actorId: 'u_owner' });
  const b = svc.create(baseInput({ title: 'Ongoing B' }));
  let error = goalError(() => svc.activate({ goalId: b.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/activation-blocked');
  assert.ok(error.details.blockers.some((item) => item.code === 'ongoing_limit_reached'));
  assert.equal(svc.get({ goalId: b.id, actorId: 'u_owner' }).state, 'draft', 'blocked activation leaves the goal draft');

  svc.pause({ goalId: a.id, actorId: 'u_owner' });
  assert.equal(svc.activate({ goalId: b.id, actorId: 'u_owner' }).state, 'active', 'a paused goal frees its ongoing slot');
  error = goalError(() => svc.resume({ goalId: a.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/resume-blocked');
  assert.ok(error.details.blockers.some((item) => item.code === 'ongoing_limit_reached'));
  svc.pause({ goalId: b.id, actorId: 'u_owner' });
  assert.equal(svc.resume({ goalId: a.id, actorId: 'u_owner' }).state, 'active');

  // Bounded dispatch rounds: one allowed dispatch per round budget, never reset by resume.
  assert.equal(svc.claimDispatch({ goalId: a.id, actorId: 'u_owner', kind: 'dispatch' }).round, 1);
  let roundError = goalError(() => svc.claimDispatch({ goalId: a.id, actorId: 'u_owner', kind: 'dispatch' }));
  assert.equal(roundError.code, 'goals/dispatch-blocked');
  assert.ok(roundError.details.reasons.some((item) => item.code === 'round_limit_reached'));
  svc.pause({ goalId: a.id, actorId: 'u_owner' });
  assert.equal(svc.resume({ goalId: a.id, actorId: 'u_owner' }).state, 'active');
  const stillBlocked = svc.checkDispatch({ goalId: a.id, actorId: 'u_owner' });
  assert.equal(stillBlocked.allowed, false);
  assert.ok(stillBlocked.reasons.some((item) => item.code === 'round_limit_reached'));
  assert.equal(stillBlocked.roundsUsed, 1);

  // maxRounds cannot be lowered below the rounds already used.
  const c = defaultSvc.create(baseInput({ title: 'Round-counted goal' }));
  defaultSvc.activate({ goalId: c.id, actorId: 'u_owner' });
  defaultSvc.claimDispatch({ goalId: c.id, actorId: 'u_owner' });
  defaultSvc.claimDispatch({ goalId: c.id, actorId: 'u_owner' });
  const lowerPreview = defaultSvc.previewRevision({ goalId: c.id, actorId: 'u_owner', changes: { maxRounds: 1 } });
  assert.equal(lowerPreview.ok, false);
  assert.ok(lowerPreview.errors.some((item) => item.code === 'goals/max-rounds-below-used'));

  assert.throws(() => new GoalService(db, { maxOngoingGoals: 0 }), (caught) => caught instanceof GoalError && caught.code === 'goals/invalid-option');
  assert.throws(() => new GoalService(db, { maxOngoingGoals: 1.5 }), (caught) => caught instanceof GoalError && caught.code === 'goals/invalid-option');
  assert.equal(GOAL_MAX_ROUNDS, 500);
});

// ---------------------------------------------------------------------------
// lifecycle / completion
// ---------------------------------------------------------------------------

test('workflow states are explicit; only fully verified completion counts as done', (t) => {
  const { svc } = goalStore(t);
  const goal = svc.create(baseInput({
    acceptanceCriteria: [{ ...BASE_CRITERIA[0] }],
    checkpoints: [{ id: 'cp_done', title: 'Final check', required: true }],
  }));
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });

  assert.equal(goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/invalid-transition');

  let view = svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'waiting', reason: 'waiting on review' });
  assert.equal(view.state, 'waiting'); assert.equal(view.isDone, false);
  view = svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'blocked' }); assert.equal(view.state, 'blocked');
  view = svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'needs_action' }); assert.equal(view.state, 'needs_action');
  view = svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'verifying' }); assert.equal(view.state, 'verifying');

  assert.equal(goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/incomplete');
  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'tests pass' });
  svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  assert.equal(goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/checkpoint-unmet');
  svc.meetCheckpoint({ goalId: goal.id, actorId: 'u_owner', checkpointId: 'cp_done' });

  const completed = svc.complete({ goalId: goal.id, actorId: 'u_owner', note: 'verified' });
  assert.equal(completed.state, 'completed'); assert.equal(completed.isDone, true);
  assert.equal(completed.progress.percent, 100); assert.equal(completed.progress.criteriaVerified, 1);
  assert.equal(completed.completedAt, FIXED_NOW);
  assert.equal(completed.dispatch.allowed, false);
  assert.ok(completed.dispatch.reasons.some((item) => item.code === 'goal_not_active'));
  assert.equal(isGoalDone('completed'), true);
  for (const state of ['draft', 'active', 'pausing', 'paused', 'waiting', 'blocked', 'needs_action', 'verifying', 'cancelled', 'archived', 'deleted']) {
    assert.equal(isGoalDone(state), false, `${state} must not count as done`);
  }
  assert.equal(goalError(() => svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'active' })).code, 'goals/invalid-transition');
  assert.equal(goalError(() => svc.revise({ goalId: goal.id, actorId: 'u_owner', expectedRevision: 1, changes: { title: 'nope' } })).code, 'goals/invalid-transition');

  // A goal without measurable acceptance criteria can never be completed.
  const empty = svc.create(baseInput({ title: 'No criteria', acceptanceCriteria: [] }));
  svc.activate({ goalId: empty.id, actorId: 'u_owner' });
  svc.transition({ goalId: empty.id, actorId: 'u_owner', to: 'verifying' });
  assert.equal(goalError(() => svc.complete({ goalId: empty.id, actorId: 'u_owner' })).code, 'goals/no-criteria');
  assert.equal(goalError(() => svc.transition({ goalId: empty.id, actorId: 'u_owner', to: 'paused' })).code, 'goals/invalid-input');
  assert.equal(goalError(() => svc.transition({ goalId: empty.id, actorId: 'u_owner', to: 'draft' })).code, 'goals/invalid-input');

  // Cancel is terminal but not done; paused operations on a cancelled goal fail.
  const cancelledGoal = svc.create(baseInput({ title: 'Cancel me' }));
  svc.activate({ goalId: cancelledGoal.id, actorId: 'u_owner' });
  const cancelled = svc.transition({ goalId: cancelledGoal.id, actorId: 'u_owner', to: 'cancelled', reason: 'owner cancelled' });
  assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.isDone, false);
  assert.equal(cancelled.cancelledAt, FIXED_NOW); assert.equal(cancelled.dispatchFrozen, true); assert.equal(cancelled.dispatch.allowed, false);
  assert.equal(goalError(() => svc.pause({ goalId: cancelledGoal.id, actorId: 'u_owner' })).code, 'goals/invalid-transition');
  assert.equal(goalError(() => svc.resume({ goalId: cancelledGoal.id, actorId: 'u_owner' })).code, 'goals/invalid-transition');
  assert.equal(goalError(() => svc.complete({ goalId: cancelledGoal.id, actorId: 'u_owner' })).code, 'goals/invalid-transition');
});

// ---------------------------------------------------------------------------
// attachments / archive / delete
// ---------------------------------------------------------------------------

test('attach, detach, archive and soft delete: delete detaches prompts, preserves history/evidence and never auto-restarts', (t) => {
  const { db, svc } = goalStore(t);
  const created = svc.create(baseInput());
  const goal = svc.activate({ goalId: created.id, actorId: 'u_owner' });

  const attached = svc.attach({ goalId: goal.id, actorId: 'u_owner', promptRunId: 'pr1' });
  assert.equal(attached.promptRunId, 'pr1'); assert.equal(attached.detachedAt, null); assert.equal(attached.duplicate, false);
  const duplicate = svc.attach({ goalId: goal.id, actorId: 'u_owner', promptRunId: 'pr1' });
  assert.equal(duplicate.duplicate, true); assert.equal(duplicate.id, attached.id);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_attachments WHERE goal_id = ?').get(goal.id).n), 1);
  assert.equal(goalError(() => svc.attach({ goalId: goal.id, actorId: 'u_owner', promptRunId: 'pr2' })).code, 'goals/foreign-prompt');
  assert.equal(goalError(() => svc.attach({ goalId: goal.id, actorId: 'u_owner', conversationId: 'c2' })).code, 'goals/foreign-conversation');
  assert.equal(goalError(() => svc.attach({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/invalid-input');
  const conversationAttachment = svc.attach({ goalId: goal.id, actorId: 'u_owner', conversationId: 'c1' });
  assert.equal(conversationAttachment.conversationId, 'c1');

  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'evidence survives delete' });
  svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  svc.acceptResult({ goalId: goal.id, actorId: 'u_owner', resultKey: 'result-1' });

  // Detach removes only the prompt association; the goal stays Active.
  const detached = svc.detach({ goalId: goal.id, actorId: 'u_owner', attachmentId: attached.id, reason: 'prompt finished' });
  assert.equal(detached[0].detachedAt, FIXED_NOW); assert.equal(detached[0].detachReason, 'prompt finished');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'active');
  assert.deepEqual(svc.get({ goalId: goal.id, actorId: 'u_owner' }).attachments.map((item) => item.conversationId), ['c1']);

  // Archive keeps the goal and its remaining conversation attachment, freezes dispatch.
  const archived = svc.archive({ goalId: goal.id, actorId: 'u_owner', reason: 'later' });
  assert.equal(archived.state, 'archived'); assert.equal(archived.isDone, false);
  assert.equal(archived.dispatchFrozen, true); assert.equal(archived.dispatch.allowed, false);
  assert.ok(archived.attachments.some((item) => item.conversationId === 'c1'), 'archive keeps attachments');
  assert.equal(archived.archivedAt, FIXED_NOW);
  assert.equal(svc.list({ actorId: 'u_owner' }).items.some((item) => item.id === goal.id), false, 'archived goals are hidden by default');
  assert.equal(svc.list({ actorId: 'u_owner', includeArchived: true }).items.some((item) => item.id === goal.id), true);
  assert.equal(svc.list({ actorId: 'u_owner', state: 'archived' }).items.some((item) => item.id === goal.id), true);

  // Restore never auto-restarts: it comes back Paused with dispatch frozen.
  let restored = svc.restore({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(restored.state, 'paused'); assert.equal(restored.dispatchFrozen, true);
  assert.equal(restored.archivedAt, null); assert.equal(restored.dispatch.allowed, false);
  const reattached = svc.attach({ goalId: goal.id, actorId: 'u_owner', promptRunId: 'pr1' });
  assert.equal(reattached.duplicate, false);

  assert.equal(goalError(() => svc.delete({ goalId: goal.id, actorId: 'u_owner', hard: true })).code, 'goals/hard-delete-forbidden');
  const revisionCount = svc.get({ goalId: goal.id, actorId: 'u_owner' }).revisionCount;
  const deleted = svc.delete({ goalId: goal.id, actorId: 'u_owner', reason: 'no longer relevant' });
  assert.equal(deleted.state, 'deleted'); assert.equal(deleted.isDone, false);
  assert.equal(deleted.deletedAt, FIXED_NOW); assert.equal(deleted.deleteReason, 'no longer relevant'); assert.equal(deleted.deletedBy, 'u_owner');
  assert.equal(deleted.attachments.length, 0);
  assert.equal(deleted.revisionCount, revisionCount);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_attachments WHERE goal_id = ? AND detached_at IS NOT NULL').get(goal.id).n), 3, 'the earlier explicit detach + both active attachments closed by delete');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_evidence WHERE goal_id = ?').get(goal.id).n), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_verifications WHERE goal_id = ?').get(goal.id).n), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_accepted_results WHERE goal_id = ?').get(goal.id).n), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_revisions WHERE goal_id = ?').get(goal.id).n), revisionCount);

  assert.equal(svc.list({ actorId: 'u_owner' }).items.some((item) => item.id === goal.id), false);
  assert.equal(svc.list({ actorId: 'u_owner', includeDeleted: true }).items.some((item) => item.id === goal.id), true);
  assert.equal(svc.list({ actorId: 'u_owner', state: 'deleted' }).items.some((item) => item.id === goal.id), true);

  assert.equal(svc.checkDispatch({ goalId: goal.id, actorId: 'u_owner' }).allowed, false);
  assert.equal(goalError(() => svc.resume({ goalId: goal.id, actorId: 'u_owner' })).code, 'goals/invalid-transition');
  assert.equal(svc.delete({ goalId: goal.id, actorId: 'u_owner' }).state, 'deleted', 'delete is idempotent');

  restored = svc.restore({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(restored.state, 'paused'); assert.equal(restored.deletedAt, null);
  assert.equal(restored.dispatchFrozen, true); assert.equal(restored.dispatch.allowed, false);
  assert.equal(restored.attachments.length, 0, 'delete detachments are not undone by restore');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).progress.percent, 66.67, 'progress/evidence preserved across delete/restore');

  const resumed = svc.resume({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.attachments.length, 0, 'restore does not auto-reattach prompts');
  const reattachedAfterResume = svc.attach({ goalId: goal.id, actorId: 'u_owner', promptRunId: 'pr1' });
  assert.equal(reattachedAfterResume.duplicate, false, 'a detached prompt can be explicitly attached again');
  assert.equal(reattachedAfterResume.promptRunId, 'pr1');
});

// ---------------------------------------------------------------------------
// audit / proof / integrity
// ---------------------------------------------------------------------------

test('history, proof, global audit and integrity verification expose an immutable trail', (t) => {
  const { db, svc } = goalStore(t);
  const goal = svc.create(baseInput({
    acceptanceCriteria: [{ ...BASE_CRITERIA[0] }],
    checkpoints: [{ id: 'cp_a', title: 'Design reviewed', required: true }],
  }));
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });
  svc.meetCheckpoint({ goalId: goal.id, actorId: 'u_owner', checkpointId: 'cp_a' });
  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'goals test evidence' });
  svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  svc.claimDispatch({ goalId: goal.id, actorId: 'u_owner', kind: 'dispatch', resultKey: 'res-1' });
  svc.acceptResult({ goalId: goal.id, actorId: 'u_owner', resultKey: 'res-1' });
  svc.recordUsage({ goalId: goal.id, actorId: 'u_owner', amountUsd: 1, idempotencyKey: 'usage-1' });
  svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'waiting' });
  svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'blocked' });
  svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'needs_action' });
  svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'verifying' });
  const completed = svc.complete({ goalId: goal.id, actorId: 'u_owner', note: 'verified' });
  assert.equal(completed.state, 'completed');
  svc.archive({ goalId: goal.id, actorId: 'u_owner' });
  const restored = svc.restore({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(restored.state, 'paused'); assert.equal(restored.isDone, false);
  assert.equal(restored.progress.percent, 100, 'verified progress is preserved even though paused is not done');

  const history = svc.history({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(history.revisions.length, 1);
  const types = history.events.map((event) => event.type);
  for (const expected of ['created', 'activated', 'checkpoint_met', 'evidence_added', 'criterion_verified', 'dispatch_claimed', 'result_accepted', 'usage_recorded', 'state_changed', 'completed', 'archived', 'restored']) {
    assert.ok(types.includes(expected), `history is missing ${expected}`);
  }
  assert.equal(types[0], 'created');
  assert.equal(types.at(-1), 'restored');

  const auditRows = db.prepare("SELECT action, payload_json FROM audit_events WHERE action LIKE 'goal.%' AND json_extract(payload_json, '$.goalId') = ?").all(goal.id);
  assert.ok(auditRows.some((row) => row.action === 'goal.created'));
  assert.ok(auditRows.some((row) => row.action === 'goal.completed'));
  assert.ok(auditRows.some((row) => row.action === 'goal.archived'));
  assert.ok(auditRows.some((row) => row.action === 'goal.restored'));
  assert.equal(JSON.parse(auditRows.find((row) => row.action === 'goal.completed').payload_json).goalId, goal.id);

  const proof = svc.proof({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(proof.progress.percent, 100);
  assert.equal(proof.criteria[0].status, 'verified');
  assert.equal(proof.evidence.length, 1);
  assert.ok(proof.verifications.some((item) => item.verdict === 'verified'));
  assert.equal(proof.acceptedResults[0].resultKey, 'res-1');
  assert.equal(proof.checkpoints[0].met, true);

  let integrity = svc.verifyIntegrity({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(integrity.ok, true); assert.deepEqual(integrity.errors, []); assert.equal(integrity.revisionCount, 1);

  // Tamper with the goals projection: integrity catches it.
  db.prepare("UPDATE goals SET title = 'Tampered title' WHERE id = ?").run(goal.id);
  integrity = svc.verifyIntegrity({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(integrity.ok, false);
  assert.ok(integrity.errors.some((item) => item.code === 'goals/integrity-projection'));
  db.prepare('UPDATE goals SET title = ? WHERE id = ?').run(goal.title, goal.id);

  // Tamper with an immutable revision after dropping its guard trigger: hash chain catches it.
  db.exec('DROP TRIGGER trg_goal_revisions_no_update');
  const row = db.prepare('SELECT content_json FROM goal_revisions WHERE goal_id = ?').get(goal.id);
  const tampered = JSON.parse(row.content_json);
  tampered.title = 'Tampered revision';
  db.prepare('UPDATE goal_revisions SET content_json = ? WHERE goal_id = ?').run(canonicalJson(tampered), goal.id);
  integrity = svc.verifyIntegrity({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(integrity.ok, false);
  assert.ok(integrity.errors.some((item) => item.code === 'goals/integrity-content-hash'));
});

// ---------------------------------------------------------------------------
// model policy + malformed input
// ---------------------------------------------------------------------------

test('model policy checks allow-list, deny-list, local-only and per-run cost', (t) => {
  const { svc } = goalStore(t);
  const goal = svc.create(baseInput({ modelPolicy: { allowed: ['local-a'], requireLocal: true, maxCostUsdPerRun: 0.25 } }));
  let result = svc.checkModelPolicy({ goalId: goal.id, actorId: 'u_member', model: 'local-a', local: true, costUsd: 0.25 });
  assert.equal(result.allowed, true); assert.deepEqual(result.violations, []);
  result = svc.checkModelPolicy({ goalId: goal.id, actorId: 'u_member', model: 'cloud-x', local: false, costUsd: 0 });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.violations.map((item) => item.code).sort(), ['local_model_required', 'model_not_allowed']);
  result = svc.checkModelPolicy({ goalId: goal.id, actorId: 'u_member', model: 'local-a', local: true, costUsd: 0.3 });
  assert.deepEqual(result.violations.map((item) => item.code), ['run_cost_exceeds_policy']);

  const denied = svc.create(baseInput({ modelPolicy: { denied: ['cloud-x'] } }));
  result = svc.checkModelPolicy({ goalId: denied.id, actorId: 'u_owner', model: 'cloud-x', local: false, costUsd: 0 });
  assert.ok(result.violations.some((item) => item.code === 'model_denied'));

  let error = goalError(() => svc.create(baseInput({ modelPolicy: { allowed: ['m'], denied: ['m'] } })));
  assert.equal(error.code, 'goals/invalid-input'); assert.equal(error.details.field, 'modelPolicy');
  assert.equal(goalError(() => svc.checkModelPolicy({ goalId: goal.id, actorId: 'u_other', model: 'local-a', local: true })).code, 'goals/not-found');
});

test('malformed goal inputs are rejected without writing a goal row', (t) => {
  const { db, svc } = goalStore(t);
  const before = Number(db.prepare('SELECT COUNT(*) AS n FROM goals').get().n);
  const badInputs = [
    baseInput({ title: '   ' }), baseInput({ objective: '' }), baseInput({ priority: 'urgent' }),
    baseInput({ deadlineAt: 'not-a-date' }), baseInput({ budget: { limitUsd: -1 } }), baseInput({ budget: { currency: 'EUR' } }),
    baseInput({ maxRounds: 0 }), baseInput({ maxRounds: GOAL_MAX_ROUNDS + 1 }),
    baseInput({ acceptanceCriteria: [{ id: 'crit_x', text: 'x', weight: 0 }] }),
    baseInput({ acceptanceCriteria: [{ id: 'crit_x', text: 'a' }, { id: 'crit_x', text: 'b' }] }),
    baseInput({ acceptanceCriteria: 'nope' }), baseInput({ maxRounds: 1.5 }),
    baseInput({ approvalPolicy: { mode: 'designated', approvers: [], requiredFor: ['resume'] } }),
    baseInput({ approvalPolicy: { mode: 'auto', approvers: ['u_owner'], requiredFor: [] } }),
    baseInput({ approvalPolicy: { mode: 'owner', approvers: [], requiredFor: [] } }),
    baseInput({ modelPolicy: { allowed: ['m'], denied: ['m'] } }),
  ];
  for (const input of badInputs) {
    assert.throws(() => svc.create(input), (error) => error instanceof GoalError && error.code === 'goals/invalid-input');
  }
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goals').get().n), before);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM goal_revisions').get().n), 0);

  const goal = svc.create(baseInput());
  const preview = svc.previewRevision({ goalId: goal.id, actorId: 'u_owner', changes: { nope: true } });
  assert.equal(preview.ok, false); assert.equal(preview.errors[0].code, 'goals/invalid-input');
  assert.equal(goalError(() => svc.revise({ goalId: goal.id, actorId: 'u_owner', changes: { title: 'missing revision' } })).code, 'goals/invalid-input');
});

// ---------------------------------------------------------------------------
// V6.4 A09 — optional default-off shared-account membership adapter
// ---------------------------------------------------------------------------

test('optional authorizeSharedActor admits an explicitly shared non-member only for the named workspace; default stays off', (t) => {
  const { db, svc: ownerSvc } = goalStore(t);
  // A normalized account/user with NO organization membership (share recipient).
  db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run('u_shared', 't1', 'shared@goals.invalid', 'Shared', 'engineer', 'active');
  db.prepare(`INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run('acc_u_shared', 'u_shared', 'active', FIXED_NOW, FIXED_NOW);

  // Default behaviour is unchanged: no hook, no membership -> not found.
  const ownerGoal = ownerSvc.create(baseInput());
  assert.equal(goalError(() => ownerSvc.create(baseInput({ actorId: 'u_shared' }))).code, 'goals/workspace-not-found');
  assert.equal(goalError(() => ownerSvc.get({ goalId: ownerGoal.id, actorId: 'u_shared' })).code, 'goals/not-found');

  const seen = [];
  let allowed = false;
  const svc = new GoalService(db, {
    now: () => FIXED_NOW,
    authorizeSharedActor: (input) => {
      seen.push(input);
      if (!allowed) return null;
      return input.workspaceId === 'w1' ? { roles: ['engineer'], admin: false } : null;
    },
  });
  // Hook returning null/throwing leaves the legacy denial in place.
  assert.equal(goalError(() => svc.create(baseInput({ actorId: 'u_shared' }))).code, 'goals/workspace-not-found');
  allowed = true;
  const shared = svc.create(baseInput({ actorId: 'u_shared', title: 'Shared goal' }));
  assert.equal(shared.ownerUserId, 'u_shared');
  assert.equal(shared.title, 'Shared goal');
  const createdBy = db.prepare('SELECT owner_user_id, created_by FROM goals WHERE id = ?').get(shared.id);
  assert.equal(createdBy.owner_user_id, 'u_shared');
  assert.equal(createdBy.created_by, 'u_shared');
  assert.equal(svc.get({ goalId: shared.id, actorId: 'u_shared' }).id, shared.id);
  // A read-only shared adapter (admin:false) cannot mutate somebody else's goal.
  assert.equal(goalError(() => svc.revise({
    goalId: ownerGoal.id, actorId: 'u_shared', expectedRevision: 1, changes: { title: 'hijacked' },
  })).code, 'goals/forbidden');
  // ... but the shared actor owns its own goal.
  assert.equal(svc.revise({
    goalId: shared.id, actorId: 'u_shared', expectedRevision: 1, changes: { title: 'Shared goal revised' },
  }).title, 'Shared goal revised');
  // The adapter receives only the DB-derived identity fields and is called only
  // after the normal membership lookup failed (never for a normal member).
  for (const input of seen) {
    assert.deepEqual(Object.keys(input).sort(), ['organizationId', 'projectId', 'tenantId', 'userId', 'workspaceId']);
  }
  assert.ok(seen.every((input) => input.projectId === 'p1' || input.projectId === 'p1b'),
    'goal-scoped membership checks forward the goal project id to the adapter');
  const beforeMember = seen.length;
  svc.create(baseInput());
  assert.equal(seen.length, beforeMember, 'normal member operations never consult authorizeSharedActor');
  // An explicit write/admin adapter mirrors the HTTP gate's write grant.
  const adminSvc = new GoalService(db, {
    now: () => FIXED_NOW,
    authorizeSharedActor: () => ({ roles: ['org_admin'], admin: true }),
  });
  assert.equal(adminSvc.revise({
    goalId: ownerGoal.id, actorId: 'u_shared', expectedRevision: 1, changes: { title: 'Shared admin revision' },
  }).title, 'Shared admin revision');
  assert.throws(() => new GoalService(db, { authorizeSharedActor: 'yes' }),
    (error) => error instanceof GoalError && error.code === 'goals/invalid-option');
});
