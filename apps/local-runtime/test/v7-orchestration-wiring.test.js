// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V7 D1 Mission Control / morning report + C1 Night Shift runtime wiring.
//
// Every runtime below uses a temp SQLite FILE through all 70 migrations, a
// temp dataDir and (for the auth cases) the loopback test IdP. The clock and
// host-readiness seams are injected; no real host probe, provider, paid API,
// external tool, process kill or scheduler claim happens here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_NIGHT_SHIFT_STATE_KEY } from '../src/v7Orchestration.js';
import { NightShiftController } from '../../../packages/shall-product/src/nightShift.js';
import { GoalService } from '../../../packages/shall-product/src/goals.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const iso = (ms) => new Date(ms).toISOString();

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

function hostReadinessFor(clock) {
  return () => ({
    checkedAt: iso(clock.now),
    hostId: 'w223-test-host',
    checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
  });
}

function makeRuntime({ dir = null, dbPath = null, clock = { now: Date.now() }, ...extra } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7-orch-'));
  const runtime = createApp({
    dbPath: dbPath ?? join(effectiveDir, 'v7-orch.db'),
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    v7NightShiftHostReadiness: hostReadinessFor(clock),
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: dbPath ?? join(effectiveDir, 'v7-orch.db'), clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'V7 orchestration project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createGoal(runtime, projectId, body) {
  const res = await request(runtime.app, 'POST', '/api/v1/goals', {
    projectId, objective: 'Exercise V7 D1/C1 runtime wiring', ...body,
  });
  assert.equal(res.status, 201, `goal create failed: ${JSON.stringify(res.body)}`);
  return res.body.goal;
}

async function addEvidence(runtime, goalId, payload) {
  const res = await request(runtime.app, 'POST', `/api/v1/goals/${goalId}/evidence`, payload);
  assert.equal(res.status, 201, `evidence add failed: ${JSON.stringify(res.body)}`);
  return res.body.evidence;
}

async function verifyCriterion(runtime, goalId, payload) {
  const res = await request(runtime.app, 'POST', `/api/v1/goals/${goalId}/verify`, payload);
  assert.equal(res.status, 200, `verify failed: ${JSON.stringify(res.body)}`);
  return res.body.goal;
}

function baseNightShiftConfig(runtime, projectId, overrides = {}) {
  return {
    ownerId: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
    sessionId: 'w223-night-1',
    selectedProjects: [projectId],
    allowedTools: ['read_file', 'run_tests'],
    window: { timezone: 'UTC', startLocal: '11:00', endLocal: '13:00' },
    maxSpendMinor: 1000,
    currency: 'USD',
    maxRetries: 1,
    maxParallelism: 1,
    notificationExceptions: [],
    stopRules: { maxConsecutiveFailures: 2 },
    ...overrides,
  };
}

function nightShiftTasks(projectId) {
  return [
    {
      id: 't1', projectId, title: 'Read-only review', category: 'read_only',
      tools: ['read_file'], estimatedMaxMinor: 50,
    },
    {
      id: 't2', projectId, title: 'Documents patch', category: 'documentation',
      tools: ['run_tests'], estimatedMaxMinor: 100, requiresApproval: true, dependencies: ['t1'],
    },
    {
      id: 't3', projectId, title: 'Production publication', category: 'publication',
      tools: ['read_file'], estimatedMaxMinor: 0,
    },
  ];
}

function stateRowJson(db) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_NIGHT_SHIFT_STATE_KEY);
  return row ? row.value_json : null;
}

// ---------------------------------------------------------------------------
// 1. D1 Mission Control + morning report from REAL goal/cost/approval rows
// ---------------------------------------------------------------------------

test('V7 D1 wiring: Mission Control + morning report are built from real goal/prompt/cost/approval/budget rows with weights, filters, links and redaction', async () => {
  const clock = { now: Date.now() };
  const ctx = makeRuntime({ clock });
  const runtime = ctx.runtime;
  const { app, db, bootstrap } = runtime;
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    const projectId = await createProject(runtime, 'Mission Control Project');

    // Goal A: 2 of 3 weighted units verified; one rejected criterion; one
    // pending step-scoped approval; one running goal-attached prompt run.
    const goalA = await createGoal(runtime, projectId, {
      title: 'Ship release password=hunter2secret owner@example.com',
      objective: 'An authorized owner goal with a secret in its title',
      priority: 'high',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
        { id: 'crit_b', text: 'Documentation updated', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goalA.id}/activate`, {})).status, 200);
    let step = await request(app, 'POST', `/api/v1/goals/${goalA.id}/transition`, {
      to: 'verifying', reason: 'implementation complete; verifying',
    });
    assert.equal(step.status, 200, JSON.stringify(step.body));

    const evA = await addEvidence(runtime, goalA.id, {
      criterionId: 'crit_a', kind: 'test', title: 'Test log for crit_a',
      locator: 'evidence://w223/crit_a', summary: 'unit tests passed',
    });
    await verifyCriterion(runtime, goalA.id, {
      criterionId: 'crit_a', evidenceId: evA.id, verdict: 'verified', note: 'tests are green',
    });
    const evB = await addEvidence(runtime, goalA.id, {
      criterionId: 'crit_b', kind: 'manual', title: 'Documentation proof',
      locator: 'evidence://w223/crit_b',
    });
    const afterRejected = await verifyCriterion(runtime, goalA.id, {
      criterionId: 'crit_b', evidenceId: evB.id, verdict: 'rejected', note: 'documentation missing',
    });
    assert.equal(afterRejected.acceptanceCriteria.find((entry) => entry.id === 'crit_b').status, 'rejected');

    // Goal B: fully verified + completed, with the append-only goal usage
    // ledger (USD major units -> minor units) and a completed goal entry.
    const goalB = await createGoal(runtime, projectId, {
      title: 'Completed nightly verification',
      objective: 'A completed goal with real evidence and cost',
      acceptanceCriteria: [{ id: 'crit_ok', text: 'Deliverable verified', weight: 1 }],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goalB.id}/activate`, {})).status, 200);
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goalB.id}/transition`, {
      to: 'verifying', reason: 'ready to verify',
    })).status, 200);
    const evOk = await addEvidence(runtime, goalB.id, {
      criterionId: 'crit_ok', kind: 'test', title: 'Acceptance test', locator: 'evidence://w223/crit_ok',
    });
    await verifyCriterion(runtime, goalB.id, {
      criterionId: 'crit_ok', evidenceId: evOk.id, verdict: 'verified', note: 'all acceptance tests pass',
    });
    const usage = runtime.goals.recordUsage({
      goalId: goalB.id, actorId: bootstrap.owner.id, amountUsd: 12.5, note: 'synthetic night run',
    });
    assert.equal(usage.duplicate, false);
    const completed = await request(app, 'POST', `/api/v1/goals/${goalB.id}/complete`, {
      note: 'verified and delivered',
    });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));

    // Existing approvals inbox read integration. A step-scoped approval maps
    // to the exact criterion step; a project-scoped approval has no exact
    // step and must remain unlinked rather than being widened.
    const stepApproval = await request(app, 'POST', '/api/v1/approvals', {
      kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
      payload: { target: 'dummy-temp-directory', environment: 'production-like' }, ttlMs: 3600000,
    });
    assert.equal(stepApproval.status, 201, JSON.stringify(stepApproval.body));
    const projectApproval = await request(app, 'POST', '/api/v1/approvals', {
      kind: 'project_export', scope: 'project', scopeId: projectId, payload: { format: 'zip' }, ttlMs: 3600000,
    });
    assert.equal(projectApproval.status, 201, JSON.stringify(projectApproval.body));

    // A goal-attached prompt run that the real DB reports as running, plus a
    // v7 budget-ledger reservation reconciled to 25 minor attached through the
    // exact v7:prompt:<runId> reservation note.
    const prompt = await request(app, 'POST', '/api/v1/prompts', {
      projectId,
      promptText: 'NIGHTLY_PROMPT_BODY_MUST_NOT_LEAK',
      title: 'Nightly verification run',
      goalId: goalA.id,
      priority: 'high',
    });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    const promptId = prompt.body.id;
    assert.ok(promptId);
    db.prepare(`UPDATE prompt_runs SET status = 'running', started_at = ?, heartbeat_at = ?,
      updated_at = ?, steps_json = ? WHERE id = ?`).run(
      iso(clock.now), iso(clock.now), iso(clock.now),
      JSON.stringify([{ ts: iso(clock.now), label: 'Verification started', detail: 'read-only checks' }]),
      promptId,
    );
    const reserve = await request(app, 'POST', '/api/v1/v7/budget/reservations', {
      scope: { workspaceId: bootstrap.workspaceId }, category: 'prompt', pricing: 'fixed',
      estimatedMaxMinor: 40, estimatedMaxTokens: 10, estimatedMaxTimeMs: 50,
      note: `v7:prompt:${promptId}`,
    });
    assert.equal(reserve.status, 201, JSON.stringify(reserve.body));
    const reservationId = reserve.body.reservationId;
    const reconciled = await request(app, 'POST', `/api/v1/v7/budget/reservations/${reservationId}/reconcile`, {
      actual: { amountMinor: 25, tokens: 10, timeMs: 20 }, kind: 'measured',
    });
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));

    // ---- GET /api/v1/v7/mission-control ---------------------------------
    let r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const mc = r.body;
    assert.equal(mc.schema, 'shall.missionControl.v1');
    assert.equal(mc.viewerId, bootstrap.owner.id);
    assert.equal(mc.rows.length, 2);
    const rowA = mc.rows.find((row) => row.id === goalA.id);
    const rowB = mc.rows.find((row) => row.id === goalB.id);
    assert.ok(rowA && rowB);
    assert.equal(rowB.state, 'completed');
    // Verified weight 2 / total weight 3 = 66.67; never based on elapsed time.
    assert.equal(rowA.progress.verifiedWeight, 2);
    assert.equal(rowA.progress.totalWeight, 3);
    assert.equal(rowA.progress.percent, 66.67);
    assert.equal(rowA.progress.failedCriteria, 1);
    assert.equal(rowA.verifiedPercent, 66.67);
    assert.ok(!JSON.stringify(rowA).toLowerCase().includes('elapsed'));
    assert.equal(rowA.pendingDecisionCount, 1);
    assert.equal(rowA.needsAction, true);
    assert.ok(rowA.needsActionReasons.includes('owner_decision'));
    assert.ok(String(rowA.nextAction).startsWith('Owner decision:'));
    assert.equal(rowA.nextActionStepId, 'crit_a');
    assert.equal(rowA.runningAgentCount, 1);
    assert.equal(rowA.runningAgents[0].id, promptId);
    assert.ok(String(rowA.currentTask).includes('Nightly verification run'));
    assert.equal(rowA.timeline.length > 0, true);
    assert.ok(rowA.evidence.some((item) => item.id === evA.id));

    // Real costs: 1250 minor goal usage on B and 25 minor v7 ledger usage on A.
    const spendA = rowA.spend.currencies.find((bucket) => bucket.currency === 'USD');
    const spendB = rowB.spend.currencies.find((bucket) => bucket.currency === 'USD');
    assert.equal(spendA.measuredMinor, 25);
    assert.equal(spendB.measuredMinor, 1250);
    assert.equal(rowA.spend.complete, true);
    assert.equal(rowB.spend.complete, true);
    const summaryUsd = mc.summary.spend.currencies.find((bucket) => bucket.currency === 'USD');
    assert.equal(summaryUsd.measuredMinor, 1275);
    assert.equal(summaryUsd.recordCount, 2);
    assert.equal(mc.summary.verifiedWeight, 3);
    assert.equal(mc.summary.totalWeight, 4);
    assert.equal(mc.summary.verifiedPercent, 75);
    assert.equal(mc.summary.completedGoals, 1);
    assert.equal(mc.summary.pendingOwnerDecisions, 1);
    assert.equal(mc.summary.runningAgentCount, 1);

    // Redaction: secrets in titles/evidence/logs never leave the builder.
    const serializedMc = JSON.stringify(mc);
    assert.ok(!serializedMc.includes('hunter2secret'));
    assert.ok(!serializedMc.includes('owner@example.com'));
    assert.ok(!serializedMc.includes('NIGHTLY_PROMPT_BODY_MUST_NOT_LEAK'));
    assert.ok(serializedMc.includes('[REDACTED'));
    assert.ok(mc.redaction.redacted === true);

    // Runtime context: persisted budget/watchdog/emergency/night-shift state.
    assert.equal(mc.runtime.schema, 'shall.v7Orchestration.runtime.v1');
    assert.equal(mc.runtime.owner.userId, bootstrap.owner.id);
    assert.equal(mc.runtime.budget.available, true);
    assert.equal(mc.runtime.budget.currency, 'USD');
    assert.equal(mc.runtime.budget.complete, true);
    assert.equal(mc.runtime.budget.totals.measuredMinor, 25);
    assert.equal(mc.runtime.watchdog.available, true);
    assert.equal(mc.runtime.emergency.available, true);
    assert.equal(mc.runtime.emergency.activeCount, 0);
    assert.equal(mc.runtime.nightShift.available, true);
    assert.equal(mc.runtime.nightShift.started, false);
    assert.equal(mc.runtime.nightShift.status, 'idle');
    assert.equal(mc.runtime.approvals.pendingCount, 2);
    assert.equal(mc.runtime.approvals.expiredCount, 0);
    assert.equal(mc.runtime.approvals.linkedCount, 1);
    assert.equal(mc.runtime.approvals.unlinkedCount, 1);
    const linkedApproval = mc.runtime.approvals.items.find((item) => item.id === stepApproval.body.id);
    assert.equal(linkedApproval.linked, true);
    assert.equal(linkedApproval.goalId, goalA.id);
    assert.equal(linkedApproval.stepId, 'crit_a');
    assert.equal(linkedApproval.operation, 'production_publish');
    assert.equal(linkedApproval.expiresAt !== null, true);
    const unlinkedApproval = mc.runtime.approvals.items.find((item) => item.id === projectApproval.body.id);
    assert.equal(unlinkedApproval.linked, false);
    assert.equal(unlinkedApproval.stepId, null);
    assert.equal(mc.runtime.sources.runningPromptRuns, 1);
    assert.ok(mc.runtime.sources.budgetUsageEntries >= 1);
    assert.equal(mc.runtime.sources.linkedBudgetUsageEntries, 1);

    // ---- filters + filtered summary --------------------------------------
    r = await request(app, 'GET', '/api/v1/v7/mission-control?state=completed');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rows.length, 1);
    assert.equal(r.body.rows[0].id, goalB.id);
    assert.equal(r.body.summary.rowCount, 1);
    assert.equal(r.body.summary.completedGoals, 1);

    r = await request(app, 'GET', '/api/v1/v7/mission-control?needsMyAction=true');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.rows.map((row) => row.id), [goalA.id]);
    assert.equal(r.body.summary.rowsNeedingAction, 1);

    r = await request(app, 'GET', `/api/v1/v7/mission-control?projectId=${encodeURIComponent(projectId)}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.rows.length, 2);

    r = await request(app, 'GET', `/api/v1/v7/mission-control?workspaceId=${encodeURIComponent(bootstrap.workspaceId)}&priority=high`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.rows.map((row) => row.id), [goalA.id]);

    r = await request(app, 'GET', '/api/v1/v7/mission-control?state=not-a-state');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-filter');
    r = await request(app, 'GET', '/api/v1/v7/mission-control?needsMyAction=perhaps');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-filter');

    // ---- GET /api/v1/v7/morning-report -----------------------------------
    const since = iso(clock.now - 60 * 60 * 1000);
    const until = iso(clock.now + 5 * 60 * 1000);
    r = await request(app, 'GET',
      `/api/v1/v7/morning-report?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const report = r.body;
    assert.equal(report.schema, 'shall.missionControl.morningReport.v1');
    assert.equal(report.viewerId, bootstrap.owner.id);
    assert.ok(report.finished.some((item) => item.id === `finished:criterion:crit_a`));
    assert.ok(report.finished.some((item) => item.id === `finished:goal:${goalB.id}`));
    assert.equal(report.finished.find((item) => item.id === `finished:criterion:crit_a`).evidenceStatus, 'recorded');
    assert.ok(report.finished.find((item) => item.id === `finished:criterion:crit_a`).evidenceIds.includes(evA.id));
    assert.deepEqual(report.failed.map((item) => item.id), ['failed:criterion:crit_b']);
    assert.equal(report.failed[0].reason, 'documentation missing');
    assert.equal(report.failed[0].link, `#/mission-control/goals/${goalA.id}/steps/crit_b`);
    assert.ok(report.evidence.some((item) => item.id === evA.id));
    assert.ok(!report.evidence.some((item) => item.id === evB.id), 'evidence for a failed item is not invented as proof');
    assert.ok(Array.isArray(report.skipped));
    const reportUsd = report.cost.currencies.find((bucket) => bucket.currency === 'USD');
    assert.equal(reportUsd.measuredMinor, 1275);
    assert.equal(report.counts.costRecords, 2);
    assert.equal(report.cost.complete, true);
    assert.equal(report.counts.ownerDecisions, 1);
    assert.equal(report.ownerDecisions.total, 1);
    const decision = report.ownerDecisions.byUrgency.critical[0];
    assert.ok(decision);
    assert.equal(decision.id, stepApproval.body.id);
    assert.equal(decision.goalId, goalA.id);
    assert.equal(decision.stepId, 'crit_a');
    assert.equal(decision.stepTitle, 'Automated tests pass');
    assert.equal(decision.stepHref, `#/mission-control/goals/${goalA.id}/steps/crit_a`);
    assert.equal(decision.operation, 'production_publish');
    assert.equal(decision.links.step, decision.stepHref);
    assert.equal(decision.cost, null, 'no cost is invented when the approval payload is not persisted');
    assert.equal(report.counts.inFlight, 1);
    assert.ok(report.inFlight.some((item) => item.operationId === promptId && item.status === 'in_flight'));
    assert.equal(report.summary.verifiedPercent, 75);
    assert.ok(report.counts.changed > 0);

    // Time window that excludes every event produces an honest empty report.
    r = await request(app, 'GET',
      `/api/v1/v7/morning-report?since=${encodeURIComponent(iso(clock.now - 8 * 3600 * 1000))}&until=${encodeURIComponent(iso(clock.now - 7 * 3600 * 1000))}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.counts.finished, 0);
    assert.equal(r.body.counts.failed, 0);
    assert.equal(r.body.counts.costRecords, 0);
    // Pending owner decisions are "what must be decided now" (not window-bound):
    // the currently pending step approval stays visible in the old window too.
    assert.equal(r.body.ownerDecisions.total, 1);
    assert.equal(r.body.summary.rowCount, 2, 'summary always covers the full authorized scope');

    // Invalid input fails as a 400 missionControl error, never a leak.
    r = await request(app, 'GET', '/api/v1/v7/morning-report?since=not-a-time');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-input');
    r = await request(app, 'GET', '/api/v1/v7/morning-report?windowMs=abc');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-input');

    // Active emergency stop state is also read from the real tenant-scoped
    // table: it surfaces in runtime.emergency and as a row blocker. (The stop
    // stays active at the end of this test; resume needs the real emergency
    // service's reconciliation/confirm gate and is covered by its own tests.)
    const stopRes = await request(app, 'POST', '/api/v1/emergency/stops', {
      control: 'pause_workspace', scope: 'workspace', scopeId: bootstrap.workspaceId,
      reason: 'w223 synthetic emergency stop',
    });
    assert.equal(stopRes.status, 201, JSON.stringify(stopRes.body));
    const stopId = stopRes.body.stopId;
    assert.ok(stopId);
    r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.runtime.emergency.activeCount >= 1);
    assert.ok(r.body.runtime.emergency.stops.some((stop) => stop.id === stopId && stop.control === 'pause_workspace'));
    assert.ok(r.body.rows.some((row) => String(row.blocker ?? '').includes('emergency_stop:pause_workspace')));
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Loopback-IdP auth: 401 signed-out / 403 non-owner / owner admitted,
//    cross-tenant goals never appear, Night Shift config is tenant-bound.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w223test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w223-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2231', email: 'w223-owner@example.invalid', email_verified: true,
  name: 'W223 Owner', picture: 'https://example.invalid/w223-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2232', email: 'w223-second@example.invalid', email_verified: true,
  name: 'W223 Second', picture: 'https://example.invalid/w223-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w223-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w223-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w223-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w223_second';
  const userId = 'u_w223_second_owner';
  const workspaceId = 'w_w223_second';
  const projectId = 'p_w223_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W223 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w223-second@example.invalid', 'W223 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W223 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W223 Second Project', 'greenfield', 'active');
  // A second account lives in a DIFFERENT organization but the same tenant
  // above only allows us to test non-owner auth (the central gate). For the
  // cross-tenant data check we also create a separate tenant row below.
  return { orgId, userId, workspaceId, projectId };
}

function createForeignTenant(runtime) {
  const tenantId = 't_w223_foreign';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w223-foreign-tenant', 'W223 Foreign Tenant');
  const orgId = 'o_w223_foreign';
  const userId = 'u_w223_foreign';
  const workspaceId = 'w_w223_foreign';
  const projectId = 'p_w223_foreign';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W223 Foreign Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, 'w223-foreign@example.invalid', 'W223 Foreign User', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W223 Foreign Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W223 Foreign Project', 'greenfield', 'active');
  const foreignGoals = new GoalService(runtime.db);
  const goal = foreignGoals.create({
    actorId: userId, workspaceId, projectId,
    title: 'FOREIGN_TENANT_SECRET_GOAL_MARKER',
    objective: 'must never appear in the owner Mission Control snapshot',
    acceptanceCriteria: [{ id: 'foreign_crit', text: 'foreign only', weight: 1 }],
  });
  return { tenantId, orgId, userId, workspaceId, projectId, goalId: goal.id };
}

test('V7 D1/C1 routes: loopback-IdP gives 401 signed-out, 403 non-owner, owner admitted; foreign-tenant goals are absent and Night Shift configs are tenant-bound', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const clock = { now: Date.now() };
      const ctx = makeRuntime({ clock, authTestIdp: provider });
      const runtime = ctx.runtime;
      const { app, db, bootstrap } = runtime;
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const foreign = createForeignTenant(runtime);
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });

        // Owner creates one real goal (with an exact step) through the API.
        let res = await requestWithCookie(app, 'POST', '/api/v1/projects', {
          cookie: owner.cookie, body: { name: 'W223 Auth Project', workspaceId: bootstrap.workspaceId },
        });
        assert.equal(res.status, 201, await res.clone().text());
        const projectId = (await res.json()).project.id;
        res = await requestWithCookie(app, 'POST', '/api/v1/goals', {
          cookie: owner.cookie,
          body: {
            projectId, title: 'OWNER_GOAL_FOR_AUTH_TEST', objective: 'owner visible',
            acceptanceCriteria: [{ id: 'owner_crit', text: 'owner criterion', weight: 1 }],
          },
        });
        assert.equal(res.status, 201, await res.clone().text());
        const ownerGoalId = (await res.json()).goal.id;

        const protectedGets = [
          '/api/v1/v7/mission-control', '/api/v1/v7/morning-report', '/api/v1/v7/night-shift/status',
        ];
        const protectedPosts = [
          ['/api/v1/v7/night-shift/preview', { config: {}, tasks: [] }],
          ['/api/v1/v7/night-shift/start', {}],
          ['/api/v1/v7/night-shift/tick', {}],
          ['/api/v1/v7/night-shift/stop', {}],
          ['/api/v1/v7/night-shift/resume', {}],
          ['/api/v1/v7/night-shift/reconcile', {}],
          ['/api/v1/v7/night-shift/decide', { taskId: 't1', decision: 'approved', digest: 'not-a-digest' }],
        ];

        // Signed-out: every route 401 auth/not-signed-in, no handler runs.
        for (const path of protectedGets) {
          const r = await request(app, 'GET', path);
          assert.equal(r.status, 401, `signed-out GET ${path}`);
          assert.equal(r.body.code, 'auth/not-signed-in');
        }
        for (const [path, body] of protectedPosts) {
          const r = await request(app, 'POST', path, body);
          assert.equal(r.status, 401, `signed-out POST ${path}`);
          assert.equal(r.body.code, 'auth/not-signed-in');
        }

        // Non-owner: every route is 403 authz/route-not-wired, including forged
        // owner/actor/tenant fields in the body.
        for (const path of protectedGets) {
          const r = await requestWithCookie(app, 'GET', path, { cookie: other.cookie });
          assert.equal(r.status, 403, `non-owner GET ${path}`);
          assert.equal((await r.json()).code, 'authz/route-not-wired');
        }
        for (const [path, body] of protectedPosts) {
          const forged = {
            ...body,
            ownerId: bootstrap.owner.id, actor: 'owner', tenantId: foreign.tenantId,
          };
          const r = await requestWithCookie(app, 'POST', path, { cookie: other.cookie, body: forged });
          assert.equal(r.status, 403, `non-owner POST ${path}`);
          assert.equal((await r.json()).code, 'authz/route-not-wired');
        }
        assert.equal(stateRowJson(db), null, 'denied callers never created Night Shift state');

        // Owner admitted on every family.
        for (const path of protectedGets) {
          const r = await requestWithCookie(app, 'GET', path, { cookie: owner.cookie });
          assert.equal(r.status, 200, `owner GET ${path}: ${await r.clone().text()}`);
          if (path === '/api/v1/v7/night-shift/status') {
            const body = await r.json();
            assert.equal(body.started, false);
            assert.equal(body.status, 'idle');
          }
        }
        for (const [path, body] of protectedPosts) {
          const r = await requestWithCookie(app, 'POST', path, {
            cookie: owner.cookie,
            body: path.endsWith('/preview') ? { config: {}, tasks: [] } : body,
          });
          assert.ok(r.status !== 401 && r.status !== 403, `owner POST ${path} must pass the gate, got ${r.status}`);
          assert.notEqual((await r.json()).code, 'authz/route-not-wired');
        }

        // Owner Mission Control contains the owner goal and no foreign-tenant
        // goal (nor any second-org goal): tenant filtering happens in SQL and
        // again in the builder's allow-list/authorize gate.
        res = await requestWithCookie(app, 'GET', '/api/v1/v7/mission-control', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        const mc = await res.json();
        assert.equal(mc.rows.length, 1);
        assert.equal(mc.rows[0].id, ownerGoalId);
        assert.ok(!JSON.stringify(mc).includes('FOREIGN_TENANT_SECRET_GOAL_MARKER'));
        assert.ok(!JSON.stringify(mc).includes(foreign.goalId));
        assert.equal(mc.runtime.owner.userId, bootstrap.owner.id);

        res = await requestWithCookie(app, 'GET', '/api/v1/v7/morning-report', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        assert.ok(!JSON.stringify(await res.json()).includes('FOREIGN_TENANT_SECRET_GOAL_MARKER'));

        // Night Shift config cannot address another tenant's workspace/project:
        // the owner gate passes, then the service's tenant-bound checks deny.
        const ownerConfig = {
          ...baseNightShiftConfig(runtime, projectId),
          workspaceId: foreign.workspaceId,
          selectedProjects: [foreign.projectId],
        };
        res = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie, body: { config: ownerConfig, tasks: [] },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'nightshift/workspace-denied');

        res = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie,
          body: {
            config: baseNightShiftConfig(runtime, projectId, { selectedProjects: [foreign.projectId] }),
            tasks: [],
          },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'nightshift/project-denied');

        res = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie,
          body: {
            config: baseNightShiftConfig(runtime, projectId, { ownerId: second.userId }),
            tasks: [],
          },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'nightshift/owner-mismatch');
        assert.equal(stateRowJson(db), null);
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 3. C1 Night Shift: explicit preview digest/start, window/expiry, approvals,
//    forbidden categories, and durable persisted state.
// ---------------------------------------------------------------------------

test('V7 C1 Night Shift: preview digest + explicitStart + owner actor gate start; approval digest, forbidden category and expiry are durable and fail-closed', async () => {
  const clock = { now: T('2026-06-01T12:00:00Z') };
  const ctx = makeRuntime({ clock });
  const runtime = ctx.runtime;
  const { app, db, bootstrap } = runtime;
  try {
    const projectId = await createProject(runtime, 'Night Shift Lifecycle');
    const tasks = nightShiftTasks(projectId);

    // An expiry before the window start makes preview not-ready and start
    // refuses with nightshift/not-ready (no state row is written).
    const blockedConfig = baseNightShiftConfig(runtime, projectId, {
      sessionId: 'w223-night-blocked',
      window: { timezone: 'UTC', startLocal: '20:00', endLocal: '22:00' },
      expiresAt: iso(T('2026-06-01T18:00:00Z')),
    });
    let r = await request(app, 'POST', '/api/v1/v7/night-shift/preview', { config: blockedConfig, tasks });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ready, false);
    assert.ok(r.body.blockers.includes('expiry_before_window_start'), JSON.stringify(r.body.blockers));
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', {
      config: blockedConfig, tasks, previewDigest: r.body.previewDigest, explicitStart: true,
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'nightshift/not-ready');
    assert.equal(stateRowJson(db), null);

    const config = baseNightShiftConfig(runtime, projectId);
    r = await request(app, 'POST', '/api/v1/v7/night-shift/preview', { config, tasks });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ready, true);
    assert.equal(r.body.window.phase, 'open');
    assert.equal(r.body.window.startAt, iso(T('2026-06-01T11:00:00Z')));
    assert.equal(r.body.window.expiryAt, iso(T('2026-06-01T13:00:00Z')));
    assert.match(r.body.previewDigest, /^[a-f0-9]{64}$/);
    assert.equal(r.body.plan.tasks.find((task) => task.id === 't3').status, 'blocked');
    assert.ok(r.body.plan.tasks.find((task) => task.id === 't3').blockedReasons.includes('forbidden_category:publication'));
    assert.equal(r.body.plan.tasks.find((task) => task.id === 't2').status, 'waiting_approval');
    assert.equal(r.body.plan.maxSpendMinor, 1000);
    assert.equal(r.body.plan.currency, 'USD');
    assert.equal(r.body.config.maxRetries, 1);
    assert.equal(r.body.config.maxParallelism, 1);
    assert.equal(stateRowJson(db), null, 'preview never starts or persists a session');
    const previewDigest = r.body.previewDigest;

    // Digest and explicit opt-in are both mandatory.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', { config, tasks, explicitStart: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/preview-digest-required');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', {
      config, tasks, previewDigest, explicitStart: false,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/explicit-start-required');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', {
      config, tasks, previewDigest, explicitStart: true, actor: 'attacker',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Start ignores the body actor; the durable session records the owner actor.
    let state = JSON.parse(stateRowJson(db));
    assert.equal(state.session.startedBy, 'owner');
    assert.equal(state.session.explicitStart, true);
    assert.equal(state.session.config.ownerId, bootstrap.owner.id);
    assert.match(state.integrity, /^sha256:[a-f0-9]{64}$/);
    assert.equal(state.session.previewDigest, previewDigest);
    assert.equal(state.session.id, 'w223-night-1');
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.window.phase, 'open');

    // New start while the session is active is refused (no overwrite).
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', {
      config, tasks, previewDigest, explicitStart: true,
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'nightshift/already-started');

    // Status exposes pending approvals with exact task digest + estimated cost.
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.started, true);
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.stateKey, V7_NIGHT_SHIFT_STATE_KEY);
    assert.ok(Array.isArray(r.body.signals));
    assert.ok(Array.isArray(r.body.auditTail));
    const pending = r.body.pendingApprovals.find((entry) => entry.taskId === 't2');
    assert.ok(pending);
    assert.match(pending.digest, /^[a-f0-9]{64}$/);
    assert.equal(pending.estimatedMaxMinor, 100);
    assert.equal(pending.category, 'documentation');
    assert.deepEqual(pending.tools, ['run_tests']);
    assert.equal(r.body.counts.inFlight, 0, 'no executor/dispatch happens in this slice');
    assert.equal(r.body.window.phase, 'open');

    // Approval decision is digest-bound; a wrong digest fails without mutation.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/decide', {
      taskId: 't2', decision: 'approved', digest: '0'.repeat(64),
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'nightshift/approval-digest-mismatch');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/decide', {
      taskId: 't2', decision: 'approved', digest: pending.digest, expiresAt: iso(T('2026-06-01T12:30:00Z')),
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.task.status, 'pending');
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.body.pendingApprovals.length, 0);
    assert.equal(r.body.tasks.find((task) => task.id === 't2').approval.status, 'approved');

    // Owner-only tick materialises expiry: no dispatch, no retry.
    clock.now = T('2026-06-01T13:05:00Z');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/tick', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'expired');
    assert.equal(r.body.expired, true);
    assert.equal(r.body.counts.inFlight, 0);
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.body.status, 'expired');
    assert.equal(r.body.window.phase, 'expired');
    assert.equal(r.body.dispatchOpen, false);
    assert.equal(r.body.dispatchBlockedReason, 'expired');
    state = JSON.parse(stateRowJson(db));
    assert.equal(state.session.status, 'expired');

    // No automatic dispatch route exists: calling tick after expiry stays put.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/tick', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.counts.pending > 0, true);
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. C1 Night Shift: restart reconciliation, stop-before-signal durability,
//    explicit reauthorization resume, tamper fails closed (no reset).
// ---------------------------------------------------------------------------

test('V7 C1 Night Shift: restart sets reconciliation gate; stop persists stopped state before checkpoint signals; resume needs explicit reauthorization; tamper is 503 and never reset', async () => {
  const clock = { now: T('2026-06-01T12:00:00Z') };
  const ctx = makeRuntime({ clock });
  const { dir, dbPath } = ctx;
  let runtime = ctx.runtime;
  let { app, db, bootstrap } = runtime;
  try {
    const projectId = await createProject(runtime, 'Night Shift Restart');
    const config = baseNightShiftConfig(runtime, projectId, {
      sessionId: 'w223-night-restart',
      selectedProjects: [projectId],
    });
    const tasks = [{
      id: 't1', projectId, title: 'Read-only review', category: 'read_only',
      tools: ['read_file'], estimatedMaxMinor: 50,
    }];
    let r = await request(app, 'POST', '/api/v1/v7/night-shift/preview', { config, tasks });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const previewDigest = r.body.previewDigest;
    r = await request(app, 'POST', '/api/v1/v7/night-shift/start', {
      config, tasks, previewDigest, explicitStart: true,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    // The slice has no executor/dispatch route. To model an in-flight attempt
    // that survives a crash, restore the persisted controller directly, make
    // its pure dispatch decision (state/ledger only, no external call), and
    // write the serialized ledger back to the same durable row.
    let state = JSON.parse(stateRowJson(db));
    let pure = NightShiftController.restore(state, {
      clock: () => clock.now, authorizedActors: ['owner'],
    });
    const dispatched = pure.dispatchNext();
    assert.equal(dispatched.dispatched, true);
    assert.equal(dispatched.taskId, 't1');
    assert.equal(dispatched.reservationMinor, 50);
    assert.equal(pure.status().counts.inFlight, 1);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(pure.serialize(), V7_NIGHT_SHIFT_STATE_KEY);

    // Restart: close SQLite, reopen the same file/dataDir with a new app.
    runtime.db.close();
    runtime = createApp({
      dbPath, dataDir: dir, autoStartScheduler: false,
      v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7NightShiftHostReadiness: hostReadinessFor(clock),
    });
    ({ app, db, bootstrap } = runtime);

    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.counts.inFlight, 1);
    assert.deepEqual(r.body.pendingReconciliation.taskIds, ['t1']);
    assert.equal(r.body.pendingReconciliation.reason, 'restart');
    assert.equal(r.body.dispatchBlockedReason, 'reconciliation_required');

    // tick never dispatches; the in-flight count and reservation stay put.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/tick', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.counts.inFlight, 1);
    assert.equal(r.body.budget.reservedMinor, 50);

    // Incomplete reconciliation is refused; a complete outcome gate succeeds.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/reconcile', { outcomes: [] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/reconciliation-incomplete');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/reconcile', {
      outcomes: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 0 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.reconciled, true);
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.counts.pending, 1);
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.body.pendingReconciliation, null);
    assert.equal(r.body.dispatchBlockedReason, null);

    // Re-arm an in-flight attempt (ledger only) to prove the stop ordering.
    state = JSON.parse(stateRowJson(db));
    pure = NightShiftController.restore(state, { clock: () => clock.now, authorizedActors: ['owner'] });
    const dispatchedAgain = pure.dispatchNext();
    assert.equal(dispatchedAgain.dispatched, true);
    assert.equal(dispatchedAgain.taskId, 't1');
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(pure.serialize(), V7_NIGHT_SHIFT_STATE_KEY);

    // Capture every workforce_settings write during the stop route: the
    // controller's durability barrier must write a stopped state with ZERO
    // signals first, then the final save carries the checkpoint signal.
    const originalPrepare = db.prepare.bind(db);
    const captured = [];
    db.prepare = function patchedPrepare(sql) {
      const statement = originalPrepare(sql);
      if (typeof sql === 'string' && sql.includes('workforce_settings') && sql.includes('INSERT')) {
        const originalRun = statement.run.bind(statement);
        return {
          run: (...args) => {
            if (args[0] === V7_NIGHT_SHIFT_STATE_KEY) captured.push(String(args[1]));
            return originalRun(...args);
          },
          get: statement.get?.bind(statement),
          all: statement.all?.bind(statement),
        };
      }
      return statement;
    };
    try {
      r = await request(app, 'POST', '/api/v1/v7/night-shift/stop', { reason: 'owner going to sleep' });
    } finally {
      db.prepare = originalPrepare;
    }
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.changed, true);
    assert.equal(r.body.status, 'stopped');
    assert.equal(r.body.stop.active, true);
    assert.equal(r.body.stop.actor, 'owner');
    assert.equal(r.body.stop.source, 'owner');
    assert.equal(r.body.stop.reason, 'owner going to sleep');
    assert.ok(r.body.stop.signaledAt);
    assert.equal(r.body.signals.length, 1);
    assert.equal(r.body.signals[0].kind, 'checkpoint_requested');
    assert.equal(r.body.signals[0].taskId, 't1');
    assert.ok(captured.length >= 2, `expected persist-before-signal writes, saw ${captured.length}`);
    const beforeSignals = JSON.parse(captured[0]);
    assert.equal(beforeSignals.session.status, 'stopped');
    assert.equal(beforeSignals.stop.active, true);
    assert.equal(beforeSignals.signals.length, 0, 'stopped flag must persist before any checkpoint signal exists');
    const afterSignals = JSON.parse(captured[captured.length - 1]);
    assert.equal(afterSignals.signals.length, 1);
    assert.equal(afterSignals.signals[0].kind, 'checkpoint_requested');
    state = JSON.parse(stateRowJson(db));
    assert.equal(state.session.status, 'stopped');
    assert.equal(state.stop.active, true);
    assert.equal(state.signals.length, 1);

    // Resume: explicit reauthorization and complete reconciliation are required.
    r = await request(app, 'POST', '/api/v1/v7/night-shift/resume', {
      reconciliation: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 0 }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/reauthorization-required');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/resume', { explicitReauthorize: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/reconciliation-required');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/resume', {
      explicitReauthorize: true,
      reconciliation: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 5 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resumed, true);
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.stop.active, false);
    assert.equal(r.body.stop.reauthorized, true);
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.stop.active, false);
    assert.equal(r.body.budget.spentMinor, 5);
    assert.equal(r.body.counts.pending, 1);

    // Tamper: changing a stored value without the controller's integrity
    // envelope must fail closed (503) and must NOT be reset/rebased.
    const originalRaw = stateRowJson(db);
    const tampered = JSON.parse(originalRaw);
    tampered.budget.maxSpendMinor = 999999;
    const tamperedRaw = JSON.stringify(tampered);
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(tamperedRaw, V7_NIGHT_SHIFT_STATE_KEY);
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'nightshift/invalid-state');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/tick', {});
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'nightshift/invalid-state');
    r = await request(app, 'POST', '/api/v1/v7/night-shift/stop', {});
    assert.equal(r.status, 503);
    assert.equal(stateRowJson(db), tamperedRaw, 'tampered state is left untouched, never silently reset');
    // Mission Control still works and reports the unreadable Night Shift
    // state honestly instead of inventing a session summary.
    r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200);
    assert.equal(r.body.runtime.nightShift.available, false);
    assert.equal(r.body.runtime.nightShift.code, 'nightshift/invalid-state');

    // Corrupt (non-JSON) state is also fail-closed.
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run('{not-json', V7_NIGHT_SHIFT_STATE_KEY);
    r = await request(app, 'GET', '/api/v1/v7/night-shift/status');
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'nightshift/invalid-state');
    assert.equal(stateRowJson(db), '{not-json');
  } finally {
    try { ctx.runtime.db.close(); } catch { /* already closed */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
