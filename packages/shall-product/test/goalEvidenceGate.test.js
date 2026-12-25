// IMM-02 — governed GoalService completion through the existing evidenceGate.
// Real temp SQLite store + real migrations + real GoalService, synthetic only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import { GoalService, GoalError } from '../src/goals.js';
import { digestEvidenceRecord, predeclareEvidencePlan } from '../src/evidenceGate.js';
import {
  GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA,
  GOAL_EVIDENCE_GATE_CODES,
  GOAL_EVIDENCE_GATE_POLICY_ENV,
  GoalEvidenceGateError,
  evaluateGoalEvidenceGateForCompletion,
  goalEvidenceCriterionId,
  goalEvidenceGateKey,
  normalizeGoalEvidenceIdentity,
  produceGoalEvidenceGate,
  produceGoalVerificationDossier,
  readGoalEvidenceGateBundle,
  resolveGoalEvidenceGatePolicy,
  sealGoalEvidenceGatePlan,
} from '../src/goalEvidenceGate.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../shall-store/migrations/', import.meta.url));
const LAST_PRE_0062 = '0061_v6_godot_web_build_target';
const FIXED_NOW = '2026-12-21T12:00:00.000Z';
const NOW_MS = Date.parse(FIXED_NOW);
const DISPATCH_AT = NOW_MS + 60_000;
const OBSERVED_AT = DISPATCH_AT + 60_000;
const REVIEWED_AT = OBSERVED_AT + 60_000;
const EVALUATED_AT = REVIEWED_AT + 60_000;
const MAX_AGE_MS = 60 * 60 * 1000;
const SOURCE_DIGEST = 'sha256:goal-source-candidate-a';
const INTEGRATION_ID = 'goal-integration-a';

const GOAL_CRITERIA = [
  { id: 'crit_a', text: 'Weighted verified progress is honest', weight: 2, verification: 'test test/goals.test.js' },
  { id: 'crit_b', text: 'Paused, cancelled and deleted are not done', weight: 1, verification: 'test test/goals.test.js' },
];

// ---------------------------------------------------------------------------
// real temp SQLite + real migrations (same shape as goals.test.js)
// ---------------------------------------------------------------------------

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-imm02-goal-gate-'));
  const db = openStore(join(dir, 'store.db'));
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

function applyMigrationsThrough(db, lastVersion) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > lastVersion) break;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

function seedLegacy(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1', 'personal', 'Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_owner', 't1', 'owner@imm02.invalid', 'Owner', 'org_owner', 'active'),
      ('u_admin', 't1', 'admin@imm02.invalid', 'Admin', 'org_admin', 'active'),
      ('u_member', 't1', 'member@imm02.invalid', 'Member', 'engineer', 'active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o1', 't1', 'Org One');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o1', 'u_owner', 'org_owner'), ('o1', 'u_admin', 'org_admin'), ('o1', 'u_member', 'engineer');
    INSERT INTO workspaces (id, org_id, name) VALUES ('w1', 'o1', 'Main');
    INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1', 'w1', 'Goal Project', 'greenfield');
  `);
}

function goalStore(t, options = {}) {
  const { db } = tempStore(t);
  applyMigrationsThrough(db, LAST_PRE_0062);
  seedLegacy(db);
  migrate(db);
  const clock = { now: FIXED_NOW };
  const svc = new GoalService(db, { now: () => clock.now, ...options });
  return { db, svc, clock };
}

function goalError(fn) {
  try { fn(); } catch (error) {
    assert.ok(error instanceof GoalError, `expected GoalError, got: ${error?.stack ?? error}`);
    return error;
  }
  assert.fail('expected a GoalError to be thrown');
}

function goalInput(over = {}) {
  return {
    actorId: 'u_owner', workspaceId: 'w1', projectId: 'p1',
    title: 'IMM-02 governed goal', objective: 'Enforce the evidence gate before completion',
    acceptanceCriteria: GOAL_CRITERIA.map((criterion) => ({ ...criterion })),
    priority: 'high',
    approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] },
    maxRounds: 5,
    ...over,
  };
}

/** Activate → verifying, with evidence added by the owner and verified by u_admin (distinct). */
function prepareVerifyingGoal(t, svc) {
  const goal = svc.create(goalInput());
  svc.activate({ goalId: goal.id, actorId: 'u_owner' });
  svc.transition({ goalId: goal.id, actorId: 'u_owner', to: 'verifying', reason: 'evidence in progress' });
  return goal;
}

function addOwnerEvidenceAndIndependentlyVerify(svc, goalId) {
  let goal = svc.get({ goalId, actorId: 'u_owner' });
  for (const criterion of goal.acceptanceCriteria) {
    const evidence = svc.addEvidence({ goalId, actorId: 'u_owner', criterionId: criterion.id, kind: 'test', title: `evidence ${criterion.id}`, locator: 'test://imm02' });
    goal = svc.verifyCriterion({ goalId, actorId: 'u_admin', criterionId: criterion.id, evidenceId: evidence.id, note: 'independent check' });
  }
  return goal;
}

// ---------------------------------------------------------------------------
// evidenceGate input fixtures (exact existing evidenceGate shapes)
// ---------------------------------------------------------------------------

function makeBinding(over = {}) {
  return {
    sourceDigest: SOURCE_DIGEST,
    dependencies: [{ name: 'node', version: '24.15.0' }],
    model: { provider: 'local-fixture', name: 'fixture-model', version: '1' },
    dataset: { name: 'synthetic-a', version: '1' },
    policy: { name: 'goal-evidence-policy', version: '1' },
    build: { id: 'goal-build-a', digest: 'sha256:goal-build-a' },
    environment: { os: 'synthetic', arch: 'temp-sqlite', runtime: 'node' },
    ...over,
  };
}

function planCriteria() {
  return [
    {
      id: 'crit_a', title: 'Weighted verified progress is honest', domain: 'correctness', risk: 'high',
      threshold: { metric: 'passRate', comparator: 'gte', value: 1 },
      test: { command: 'test test/goals.test.js', version: 'goal-test@1' },
      negativeControls: [{ id: 'nc_a', command: "node -e 'process.exit(1)'", version: 'nc@1' }],
    },
    {
      id: 'crit_b', title: 'Paused, cancelled and deleted are not done', domain: 'security', risk: 'high',
      threshold: { metric: 'passRate', comparator: 'gte', value: 1 },
      test: { command: 'test test/goals.test.js', version: 'goal-test@1' },
    },
  ];
}

function planInput() {
  return {
    dispatchAt: DISPATCH_AT,
    maxAgeMs: MAX_AGE_MS,
    requiredDomains: ['correctness', 'security'],
    declaredChangedFiles: ['packages/shall-product/src/goals.js'],
    criteria: planCriteria(),
  };
}

function candidateFor(over = {}) {
  return {
    id: 'candidate-goal-a',
    sourceDigest: SOURCE_DIGEST,
    integrated: true,
    integrationId: INTEGRATION_ID,
    actualChangedFiles: ['packages/shall-product/src/goals.js'],
    ...over,
  };
}

function gateEvidence() {
  const binding = makeBinding();
  const evidence = [
    {
      id: 'ev-crit_a', criterionId: goalEvidenceCriterionId('crit_a'), implementerId: 'u_owner',
      outcome: 'passed', observedAt: OBSERVED_AT, binding,
      test: { command: 'test test/goals.test.js', version: 'goal-test@1' }, metrics: { passRate: 1 },
      negativeControls: [{ id: 'nc_a', command: "node -e 'process.exit(1)'", version: 'nc@1', outcome: 'failed', observedAt: OBSERVED_AT, exitCode: 1 }],
      integrated: true, integrationId: INTEGRATION_ID,
    },
    {
      id: 'ev-crit_b', criterionId: goalEvidenceCriterionId('crit_b'), implementerId: 'u_owner',
      outcome: 'passed', observedAt: OBSERVED_AT, binding,
      test: { command: 'test test/goals.test.js', version: 'goal-test@1' }, metrics: { passRate: 1 },
      integrated: true, integrationId: INTEGRATION_ID,
    },
  ];
  const reviews = evidence.map((record) => ({
    id: `review-${record.id}`,
    reviewerId: 'u_admin',
    criterionId: record.criterionId,
    evidenceId: record.id,
    evidenceDigest: digestEvidenceRecord(record),
    candidateDigest: SOURCE_DIGEST,
    verdict: 'approved',
    reviewedAt: REVIEWED_AT,
  }));
  return { binding, evidence, reviews };
}

function produceFor(db, svc, goalId, over = {}) {
  const goalView = svc.get({ goalId, actorId: 'u_owner' });
  const { binding, evidence, reviews } = gateEvidence();
  const out = produceGoalEvidenceGate({
    db,
    goal: goalView,
    now: over.now ?? NOW_MS,
    evaluatedAt: over.evaluatedAt ?? EVALUATED_AT,
    planInput: over.planInput ?? planInput(),
    candidate: over.candidate ?? candidateFor(),
    currentBinding: over.currentBinding ?? binding,
    evidence: over.evidence ?? evidence,
    reviews: over.reviews ?? reviews,
    waivers: over.waivers ?? [],
  });
  return out;
}

// ---------------------------------------------------------------------------
// policy + producer
// ---------------------------------------------------------------------------

test('IMM-02 policy: governed is the default; compat is explicit only; env is honoured', () => {
  assert.equal(resolveGoalEvidenceGatePolicy(undefined, {}), 'governed');
  assert.equal(resolveGoalEvidenceGatePolicy(undefined, { [GOAL_EVIDENCE_GATE_POLICY_ENV]: '' }), 'governed');
  assert.equal(resolveGoalEvidenceGatePolicy('compat', {}), 'compat');
  assert.equal(resolveGoalEvidenceGatePolicy(undefined, { [GOAL_EVIDENCE_GATE_POLICY_ENV]: 'compat' }), 'compat');
  assert.throws(() => resolveGoalEvidenceGatePolicy('loose'), (error) => error instanceof GoalEvidenceGateError);
  assert.equal(normalizeGoalEvidenceIdentity('  U_Owner '), 'u_owner');
  assert.equal(normalizeGoalEvidenceIdentity('ＡＤＭＩＮ'), 'admin');
});

test('IMM-02 producer seals the plan, maps goal criteria, evaluates the pure gate and persists one KV bundle', (t) => {
  const { db, svc } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  const produced = produceFor(db, svc, goal.id);
  assert.equal(produced.verdict, 'pass');
  assert.equal(produced.bundle.schema, GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA);
  assert.equal(produced.bundle.goalId, goal.id);
  assert.equal(produced.bundle.goalRevision, 1);
  assert.equal(produced.bundle.plan.predeclaredAt, NOW_MS);
  assert.deepEqual(produced.bundle.plan.criteria.map((criterion) => criterion.id).sort(), ['goal:crit_a', 'goal:crit_b']);
  assert.match(produced.report.reportDigest, /^sha256:[0-9a-f]{64}$/);
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(goalEvidenceGateKey(goal.id));
  assert.ok(row, 'bundle persisted in the existing workforce_settings KV table');
  const loaded = readGoalEvidenceGateBundle(db, goal.id);
  assert.equal(loaded.found, true);
  assert.equal(loaded.bundle.plan.planDigest, produced.plan.planDigest);

  // A sealed plan must cover every goal criterion and only current goal criteria.
  const partial = goalInput().acceptanceCriteria.slice(0, 1).map((criterion) => ({
    ...planCriteria()[0], id: criterion.id,
  }));
  assert.throws(() => sealGoalEvidenceGatePlan({ goal: svc.get({ goalId: goal.id, actorId: 'u_owner' }), now: NOW_MS, planInput: { ...planInput(), criteria: partial } }),
    (error) => error instanceof GoalEvidenceGateError && /cover every goal acceptance criterion/.test(error.message));
  const bogus = [{ ...planCriteria()[0], id: 'not_a_goal_criterion' }];
  assert.throws(() => sealGoalEvidenceGatePlan({ goal: svc.get({ goalId: goal.id, actorId: 'u_owner' }), now: NOW_MS, planInput: { ...planInput(), criteria: bogus } }),
    (error) => error instanceof GoalEvidenceGateError);
});

// ---------------------------------------------------------------------------
// verifyCriterion separation of duties
// ---------------------------------------------------------------------------

test('IMM-02 governed verifyCriterion rejects same-actor verification with a fixed code and writes nothing', (t) => {
  const { db, svc } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'owner evidence' });
  const before = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  const beforeRows = db.prepare('SELECT COUNT(*) AS n FROM goal_verifications WHERE goal_id = ?').get(goal.id).n;
  const error = goalError(() => svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id }));
  assert.equal(error.code, GOAL_EVIDENCE_GATE_CODES.selfVerification);
  assert.equal(error.code, 'goals/self-verification-rejected');
  assert.equal(error.status, 409);
  assert.equal(error.details.criterionId, 'crit_a');
  assert.equal(error.details.evidenceId, evidence.id);
  const after = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM goal_verifications WHERE goal_id = ?').get(goal.id).n, beforeRows);
  assert.equal(after.progress.percent, before.progress.percent);
  assert.equal(after.state, 'verifying');
  // A distinct actor can still verify the same evidence.
  const verified = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_admin', criterionId: 'crit_a', evidenceId: evidence.id });
  assert.equal(verified.acceptanceCriteria.find((criterion) => criterion.id === 'crit_a').status, 'verified');
  assert.equal(verified.acceptanceCriteria.find((criterion) => criterion.id === 'crit_a').verifiedBy, 'u_admin');
});

test('IMM-02 explicit compat mode keeps the legacy same-actor behaviour only', (t) => {
  const { svc } = goalStore(t, { evidenceGatePolicy: 'compat' });
  const goal = prepareVerifyingGoal(t, svc);
  const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', kind: 'test', title: 'legacy evidence' });
  const verified = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: 'crit_a', evidenceId: evidence.id });
  assert.equal(verified.acceptanceCriteria.find((criterion) => criterion.id === 'crit_a').status, 'verified');
});

// ---------------------------------------------------------------------------
// governed completion
// ---------------------------------------------------------------------------

test('IMM-02 governed complete fails closed without a sealed gate bundle and leaves the goal unchanged', (t) => {
  const { db, svc } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  const before = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM goal_events WHERE goal_id = ?').get(goal.id).n;
  const error = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner', note: 'ship without gate' }));
  assert.equal(error.code, 'goals/evidence-gate-required');
  assert.equal(error.status, 409);
  assert.equal(error.details.revision, 1);
  const after = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  assert.equal(after.state, 'verifying');
  assert.equal(after.isDone, false);
  assert.equal(after.completedAt, null);
  assert.equal(after.stateReason, before.stateReason);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.progress.percent, 100);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM goal_events WHERE goal_id = ?').get(goal.id).n, eventsBefore);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM goals WHERE id = ? AND state = 'completed'").get(goal.id).n, 0);
});

test('IMM-02 governed complete passes only after the sealed gate passes for the exact revision; blocked/expired variants stay Verifying', (t) => {
  const { db, svc, clock } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);

  // Gate with a passing negative control: pure gate blocks with its own code list.
  const badControls = gateEvidence();
  badControls.evidence[0].negativeControls[0].outcome = 'passed';
  badControls.evidence[0].negativeControls[0].exitCode = 0;
  // recompute the review digest after the evidence edit
  badControls.reviews[0].evidenceDigest = digestEvidenceRecord(badControls.evidence[0]);
  const blocked = produceGoalEvidenceGate({
    db, goal: svc.get({ goalId: goal.id, actorId: 'u_owner' }), now: NOW_MS, evaluatedAt: EVALUATED_AT,
    planInput: planInput(), candidate: candidateFor(), currentBinding: badControls.binding,
    evidence: badControls.evidence, reviews: badControls.reviews, waivers: [],
  });
  assert.equal(blocked.verdict, 'blocked');
  clock.now = new Date(EVALUATED_AT).toISOString();
  const blockedError = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(blockedError.code, 'goals/evidence-gate-blocked');
  assert.equal(blockedError.status, 409);
  assert.ok(blockedError.details.blockerCodes.includes('negative_control_did_not_fail'));
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');

  // Now persist a genuine pass for the current revision and complete.
  const passing = produceFor(db, svc, goal.id);
  assert.equal(passing.verdict, 'pass');
  const completed = svc.complete({ goalId: goal.id, actorId: 'u_owner', note: 'gate passed' });
  assert.equal(completed.state, 'completed');
  assert.equal(completed.isDone, true);
  assert.ok(completed.completedAt);
});

test('IMM-02 a goal revision invalidates the sealed bundle (stale) and tampering fails closed', (t) => {
  const { db, svc, clock } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  produceFor(db, svc, goal.id);
  clock.now = new Date(EVALUATED_AT).toISOString();

  // Revise criterion text -> content hash changes; bundle still says revision 1.
  svc.revise({ goalId: goal.id, actorId: 'u_owner', expectedRevision: 1, changes: { title: 'revised governed goal' }, summary: 'scope revised' });
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  const stale = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(stale.code, 'goals/evidence-gate-stale');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');

  // Re-seal for revision 2 and confirm it passes, then tamper the stored plan digest.
  produceFor(db, svc, goal.id);
  const okEval = evaluateGoalEvidenceGateForCompletion({
    bundle: readGoalEvidenceGateBundle(db, goal.id).bundle, goalId: goal.id, goalRevision: 2,
    goalContentHash: svc.get({ goalId: goal.id, actorId: 'u_owner' }).revision.contentHash,
    acceptanceCriteria: svc.get({ goalId: goal.id, actorId: 'u_owner' }).acceptanceCriteria,
    now: EVALUATED_AT,
  });
  assert.equal(okEval.ok, true);
  const tampered = JSON.parse(JSON.stringify(readGoalEvidenceGateBundle(db, goal.id).bundle));
  tampered.plan.criteria[0].threshold.value = 0;
  const bad = evaluateGoalEvidenceGateForCompletion({
    bundle: tampered, goalId: goal.id, goalRevision: 2,
    goalContentHash: svc.get({ goalId: goal.id, actorId: 'u_owner' }).revision.contentHash,
    acceptanceCriteria: svc.get({ goalId: goal.id, actorId: 'u_owner' }).acceptanceCriteria,
    now: EVALUATED_AT,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'goals/evidence-gate-invalid');
  assert.equal(bad.details.reason, 'evidenceGate/plan_digest_mismatch');
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tampered), goalEvidenceGateKey(goal.id));
  const tamperedError = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(tamperedError.code, 'goals/evidence-gate-invalid');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');

  // Corrupt JSON is a fixed invalid code, not a crash or a silent pass.
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not json', goalEvidenceGateKey(goal.id));
  const corrupt = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(corrupt.code, 'goals/evidence-gate-invalid');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');
});

test('IMM-02 expired evidence at completion time blocks (re-evaluated, not a stored verdict)', (t) => {
  const { db, svc, clock } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  produceFor(db, svc, goal.id);
  clock.now = new Date(OBSERVED_AT + MAX_AGE_MS + 1000).toISOString();
  const error = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/evidence-gate-blocked');
  assert.ok(error.details.blockerCodes.includes('evidence_expired'));
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');
});

test('IMM-02 a compat-mode goal that has an owner-sealed gate plan is still enforced', (t) => {
  const { db, svc } = goalStore(t, { evidenceGatePolicy: 'compat' });
  const goal = prepareVerifyingGoal(t, svc);
  // Legacy self-verified evidence (compat allowed before the plan existed).
  let view = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  for (const criterion of view.acceptanceCriteria) {
    const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: criterion.id, kind: 'test', title: `legacy ${criterion.id}` });
    view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: criterion.id, evidenceId: evidence.id });
  }
  // Seal a deliberately blocked plan (all-negative-control outcome passed).
  const gate = gateEvidence();
  gate.evidence[0].negativeControls[0].outcome = 'passed';
  gate.evidence[0].negativeControls[0].exitCode = 0;
  gate.reviews[0].evidenceDigest = digestEvidenceRecord(gate.evidence[0]);
  produceGoalEvidenceGate({
    db, goal: svc.get({ goalId: goal.id, actorId: 'u_owner' }), now: NOW_MS, evaluatedAt: EVALUATED_AT, planInput: planInput(),
    candidate: candidateFor(), currentBinding: gate.binding, evidence: gate.evidence, reviews: gate.reviews, waivers: [],
  });
  const before = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  const error = goalError(() => svc.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/evidence-gate-blocked');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');
  assert.equal(svc.get({ goalId: goal.id, actorId: 'u_owner' }).updatedAt, before.updatedAt);
});

test('IMM-02 governed completion refuses a legacy self-verified verification row even before the gate', (t) => {
  // Evidence and self-verification were recorded under explicit compat mode
  // (pre-governed rows); the same DB is then read by a governed service.
  const { db, svc, clock } = goalStore(t, { evidenceGatePolicy: 'compat' });
  const goal = prepareVerifyingGoal(t, svc);
  let view = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  for (const criterion of view.acceptanceCriteria) {
    const evidence = svc.addEvidence({ goalId: goal.id, actorId: 'u_owner', criterionId: criterion.id, kind: 'test', title: `legacy ${criterion.id}` });
    view = svc.verifyCriterion({ goalId: goal.id, actorId: 'u_owner', criterionId: criterion.id, evidenceId: evidence.id });
  }
  // A valid passing sealed gate exists too — independence must still fail.
  const produced = produceFor(db, svc, goal.id);
  assert.equal(produced.verdict, 'pass');
  clock.now = new Date(EVALUATED_AT).toISOString();
  const governed = new GoalService(db, { now: () => clock.now, evidenceGatePolicy: 'governed' });
  const error = goalError(() => governed.complete({ goalId: goal.id, actorId: 'u_owner' }));
  assert.equal(error.code, 'goals/self-verification-rejected');
  assert.equal(governed.get({ goalId: goal.id, actorId: 'u_owner' }).state, 'verifying');
});

// ---------------------------------------------------------------------------
// dossier producer (reuses verificationDossier, never invents attestations)
// ---------------------------------------------------------------------------

test('IMM-02 dossier producer builds a sealed plan and honest NO-GO report from gate data; never invents attestations', (t) => {
  const { db, svc } = goalStore(t);
  const goal = prepareVerifyingGoal(t, svc);
  addOwnerEvidenceAndIndependentlyVerify(svc, goal.id);
  const produced = produceFor(db, svc, goal.id);
  const goalView = svc.get({ goalId: goal.id, actorId: 'u_owner' });
  const artifact = produceGoalVerificationDossier({
    goal: goalView, bundle: produced.bundle, report: produced.report, now: EVALUATED_AT, persist: true, db,
  });
  assert.equal(artifact.verdict, 'NO-GO', 'no attestations supplied -> never a GO');
  assert.equal(artifact.reportVerified, true);
  assert.equal(artifact.input.attestations.length, 0);
  assert.equal(artifact.report.evidence.length, 10, 'one evidence record per dossier area for the single scope');
  assert.equal(artifact.report.evidence.filter((record) => record.status === 'passed').length, 2);
  assert.equal(artifact.report.evidence.filter((record) => record.status === 'skipped').length, 8);
  const stored = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`goal.evidenceDossier.v1.${goal.id}`);
  assert.ok(stored, 'dossier artifact persisted to the KV table');
  // Deterministic: same inputs and clock produce the same dossier digest.
  const again = produceGoalVerificationDossier({ goal: goalView, bundle: produced.bundle, report: produced.report, now: EVALUATED_AT });
  assert.equal(again.report.digest, artifact.report.digest);
});
