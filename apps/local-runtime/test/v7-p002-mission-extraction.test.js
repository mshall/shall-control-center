// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-02 — characterization + extraction parity for the Mission Control
// route family: GET /api/v1/v7/mission-control, GET /api/v1/v7/morning-report,
// the pending-approval decoration they overlay, and the actionable approval
// routes (/api/v1/approvals + /:id/decide) that the Mission Control UI links to.
//
// Every runtime below uses a temp SQLite FILE through all 70 migrations, a
// temp dataDir and (for the auth cases) the gated loopback test identity
// provider. No real owner data, provider call, network action or paid API is
// involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  approvalText, approvalCostText, approvalRequestContext, approvalHighImpact,
  AUTHZ_APPROVAL_SCOPE_TYPES, AUTHZ_APPROVAL_STEP_SCOPES, APPROVAL_DECISION_ALIASES,
} from '../src/missionControlUseCases.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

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

function makeRuntime({ clock = { now: Date.now() }, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-p002-mission-'));
  const runtime = createApp({
    dbPath: join(dir, 'mission.sqlite'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    ...extra,
  });
  return { runtime, dir, clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'P0-02 Mission Project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createGoal(runtime, projectId, body) {
  const res = await request(runtime.app, 'POST', '/api/v1/goals', {
    projectId, objective: 'Exercise the P0-02 Mission Control extraction boundary', ...body,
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

// ---------------------------------------------------------------------------
// 1. Snapshot shape + filters + draft state + evidence + read-only decoration
// ---------------------------------------------------------------------------

test('P0-02 characterization: Mission Control snapshot shape, filters, draft state filter and evidence, decorated actionable approvals', async () => {
  const ctx = makeRuntime();
  const { app, db, bootstrap } = ctx.runtime;
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'no schema change in this slice');
    const projectId = await createProject(ctx.runtime);

    // Goal A: active → verifying, one verified criterion with evidence and one
    // rejected criterion with its own (non-proof) evidence. High priority.
    const goalA = await createGoal(ctx.runtime, projectId, {
      title: 'Ship release readiness',
      priority: 'high',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
        { id: 'crit_b', text: 'Documentation updated', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goalA.id}/activate`, {})).status, 200);
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goalA.id}/transition`, {
      to: 'verifying', reason: 'implementation complete; verifying',
    })).status, 200);
    const evA = await addEvidence(ctx.runtime, goalA.id, {
      criterionId: 'crit_a', kind: 'test', title: 'Test log for crit_a', locator: 'evidence://p002/crit_a',
    });
    await verifyCriterion(ctx.runtime, goalA.id, {
      criterionId: 'crit_a', evidenceId: evA.id, verdict: 'verified', note: 'tests are green',
    });
    const evB = await addEvidence(ctx.runtime, goalA.id, {
      criterionId: 'crit_b', kind: 'manual', title: 'Documentation draft', locator: 'evidence://p002/crit_b',
    });
    await verifyCriterion(ctx.runtime, goalA.id, {
      criterionId: 'crit_b', evidenceId: evB.id, verdict: 'rejected', note: 'documentation missing',
    });

    // Goal D: created but never activated → the Mission Control `draft` state
    // filter and summary bucket must see it as a draft row.
    const goalD = await createGoal(ctx.runtime, projectId, {
      title: 'Draft follow-up goal',
      priority: 'low',
      acceptanceCriteria: [{ id: 'crit_d', text: 'Draft criterion', weight: 1 }],
    });

    // A step-scoped pending approval with recorded operator context. The
    // context is decorated on top of the snapshot; it is never an authority.
    const createdRes = await request(app, 'POST', '/api/v1/approvals', {
      kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
      payload: { target: 'temp-directory', environment: 'production-like' },
      impact: 'high — production impact', estimatedCost: { currency: 'usd', estimatedMinor: 42 },
      alternatives: ['wait for review', 'ship later'], rollback: 'revert release commit',
      environment: 'production', operationDetail: 'Publish the release artifact', ttlMs: 3_600_000,
    });
    assert.equal(createdRes.status, 201, JSON.stringify(createdRes.body));
    const created = createdRes.body;
    assert.equal(typeof created.id, 'string');
    assert.equal(typeof created.payloadHash, 'string');
    assert.equal(created.goalId, goalA.id);
    assert.equal(created.stepId, 'crit_a');
    assert.equal(created.revision, 1);
    assert.equal(typeof created.criterionHash, 'string');
    assert.equal(created.binding.goalId, goalA.id);
    assert.equal(created.binding.revision, 1);
    assert.equal(created.binding.criterionId, 'crit_a');
    assert.equal(created.binding.criterionWeight, 2);
    assert.equal(typeof created.expiresAt, 'string');

    // ---- GET /api/v1/approvals inbox (decorated actionable rows) ----------
    let r = await request(app, 'GET', '/api/v1/approvals?status=pending');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.approvals.length, 1);
    const inbox = r.body.approvals[0];
    assert.equal(inbox.id, created.id);
    assert.equal(inbox.status, 'pending');
    assert.equal(inbox.goalId, goalA.id);
    assert.equal(inbox.stepId, 'crit_a');
    assert.equal(inbox.revision, 1);
    assert.equal(inbox.criterionHash, created.criterionHash);
    assert.equal(inbox.contextRecorded, true);
    assert.equal(inbox.impact, 'high — production impact');
    assert.equal(inbox.cost, 'USD 42 minor units (estimated)');
    assert.equal(inbox.alternatives, 'wait for review • ship later');
    assert.equal(inbox.rollback, 'revert release commit');
    assert.equal(inbox.environment, 'production');
    assert.equal(inbox.operationDetail, 'Publish the release artifact');
    assert.equal(inbox.highImpact, true);
    assert.equal(inbox.canDecide, true, 'non-auth owner context may decide a pending, bound approval');
    assert.equal(inbox.decisionBlockedReason, null);
    r = await request(app, 'GET', '/api/v1/approvals?status=approved');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.approvals, []);

    // ---- GET /api/v1/v7/mission-control ----------------------------------
    r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const mc = r.body;
    assert.equal(mc.schema, 'shall.missionControl.v1');
    assert.equal(mc.viewerId, bootstrap.owner.id);
    assert.equal(mc.rows.length, 2);
    const rowA = mc.rows.find((row) => row.id === goalA.id);
    const rowD = mc.rows.find((row) => row.id === goalD.id);
    assert.ok(rowA && rowD);
    assert.equal(rowD.state, 'draft');
    assert.equal(rowD.priority, 'low');
    assert.equal(mc.summary.byState.draft, 1);
    assert.equal(mc.summary.rowCount, 2);
    assert.equal(rowA.state, 'verifying');
    assert.equal(rowA.progress.verifiedWeight, 2);
    assert.equal(rowA.progress.totalWeight, 3);
    assert.equal(rowA.progress.percent, 66.67);
    assert.equal(rowA.progress.failedCriteria, 1);
    assert.equal(rowA.verifiedPercent, 66.67);
    assert.ok(rowA.evidence.some((item) => item.id === evA.id), 'verified evidence is in the row drill-down');
    assert.ok(rowA.evidence.some((item) => item.id === evB.id), 'failed-criterion evidence stays visible in the row');
    assert.equal(rowA.pendingDecisionCount, 1);
    assert.ok(rowA.needsActionReasons.includes('owner_decision'));
    assert.ok(String(rowA.nextAction).startsWith('Owner decision:'));
    // Decoration over the v7 runtime approval item.
    const runtimeApproval = mc.runtime.approvals.items.find((item) => item.id === created.id);
    assert.ok(runtimeApproval);
    assert.equal(runtimeApproval.canDecide, true);
    assert.equal(runtimeApproval.decisionBlockedReason, null);
    assert.equal(runtimeApproval.contextRecorded, true);
    assert.equal(runtimeApproval.impact, 'high — production impact');
    assert.equal(runtimeApproval.cost, 'USD 42 minor units (estimated)');
    assert.equal(runtimeApproval.alternatives, 'wait for review • ship later');
    assert.equal(runtimeApproval.rollback, 'revert release commit');
    assert.equal(runtimeApproval.environment, 'production');
    assert.equal(runtimeApproval.operationDetail, 'Publish the release artifact');
    assert.equal(runtimeApproval.revision, 1);
    assert.equal(runtimeApproval.criterionHash, created.criterionHash);
    assert.equal(runtimeApproval.binding.goalId, goalA.id);
    assert.equal(runtimeApproval.highImpact, true);

    // ---- filters ----------------------------------------------------------
    r = await request(app, 'GET', '/api/v1/v7/mission-control?state=draft');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.rows.map((row) => row.id), [goalD.id]);
    assert.equal(r.body.summary.rowCount, 1);
    assert.equal(r.body.summary.byState.draft, 1);
    r = await request(app, 'GET', '/api/v1/v7/mission-control?state=draft&state=verifying');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(new Set(r.body.rows.map((row) => row.id)), new Set([goalA.id, goalD.id]),
      'repeated query values are merged into one filter array');
    r = await request(app, 'GET', '/api/v1/v7/mission-control?priority=high');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.rows.map((row) => row.id), [goalA.id]);
    r = await request(app, 'GET', '/api/v1/v7/mission-control?needsMyAction=true');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.rows.map((row) => row.id), [goalA.id]);
    r = await request(app, 'GET', '/api/v1/v7/mission-control?state=not-a-state');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-filter');
    r = await request(app, 'GET', '/api/v1/v7/mission-control?needsMyAction=perhaps');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-filter');
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Morning report sections + evidence honesty + owner decision decoration
//    + approval decision route status codes/errors
// ---------------------------------------------------------------------------

test('P0-02 characterization: morning report evidence/decisions decoration and approval decision outcomes', async () => {
  const ctx = makeRuntime();
  const { app, bootstrap } = ctx.runtime;
  try {
    const projectId = await createProject(ctx.runtime);
    const goal = await createGoal(ctx.runtime, projectId, {
      title: 'Morning report goal', priority: 'high',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
        { id: 'crit_b', text: 'Documentation updated', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goal.id}/activate`, {})).status, 200);
    assert.equal((await request(app, 'POST', `/api/v1/goals/${goal.id}/transition`, { to: 'verifying', reason: 'ready' })).status, 200);
    const evA = await addEvidence(ctx.runtime, goal.id, {
      criterionId: 'crit_a', kind: 'test', title: 'Acceptance test log', locator: 'evidence://p002/a',
    });
    await verifyCriterion(ctx.runtime, goal.id, { criterionId: 'crit_a', evidenceId: evA.id, verdict: 'verified' });
    const evB = await addEvidence(ctx.runtime, goal.id, {
      criterionId: 'crit_b', kind: 'manual', title: 'Draft notes', locator: 'evidence://p002/b',
    });
    await verifyCriterion(ctx.runtime, goal.id, { criterionId: 'crit_b', evidenceId: evB.id, verdict: 'rejected', note: 'docs missing' });

    const step = await request(app, 'POST', '/api/v1/approvals', {
      kind: 'deploy_release', scope: 'step', scopeId: 'crit_a', payload: { env: 'staging' },
      impact: 'medium', estimatedCost: 'USD 7 minor units (estimated)', ttlMs: 3_600_000,
    });
    assert.equal(step.status, 201, JSON.stringify(step.body));
    const approval = step.body;

    const now = Date.now();
    let r = await request(app, 'GET',
      `/api/v1/v7/morning-report?since=${encodeURIComponent(iso(now - 3600_000))}&until=${encodeURIComponent(iso(now + 300_000))}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const report = r.body;
    assert.equal(report.schema, 'shall.missionControl.morningReport.v1');
    assert.equal(report.viewerId, bootstrap.owner.id);
    assert.ok(Array.isArray(report.finished) && Array.isArray(report.evidence) && Array.isArray(report.failed));
    assert.ok(Array.isArray(report.skipped) && Array.isArray(report.changed) && Array.isArray(report.inFlight));
    const finished = report.finished.find((item) => item.id === 'finished:criterion:crit_a');
    assert.ok(finished);
    assert.equal(finished.evidenceStatus, 'recorded');
    assert.ok(finished.evidenceIds.includes(evA.id));
    assert.ok(report.evidence.some((item) => item.id === evA.id));
    assert.ok(!report.evidence.some((item) => item.id === evB.id), 'evidence for a failed criterion is not reported as proof');
    assert.deepEqual(report.failed.map((item) => item.id), ['failed:criterion:crit_b']);
    assert.equal(report.failed[0].reason, 'docs missing');
    assert.equal(report.failed[0].link, `#/mission-control/goals/${goal.id}/steps/crit_b`);
    assert.ok(Array.isArray(report.skipped));
    assert.equal(report.counts.ownerDecisions, 1);
    assert.equal(report.ownerDecisions.total, 1);
    const decision = report.ownerDecisions.byUrgency.critical.find((item) => item.id === approval.id);
    assert.ok(decision, 'the pending bound approval is an owner decision');
    assert.equal(decision.goalId, goal.id);
    assert.equal(decision.stepId, 'crit_a');
    assert.equal(decision.stepHref, `#/mission-control/goals/${goal.id}/steps/crit_a`);
    assert.equal(decision.links.step, decision.stepHref);
    // Morning report decoration overlays the same capability/display facts.
    assert.equal(decision.canDecide, true);
    assert.equal(decision.decisionBlockedReason, null);
    assert.equal(decision.impact, 'medium');
    assert.equal(decision.costDetail, 'USD 7 minor units (estimated)');
    assert.equal(decision.revision, 1);
    assert.equal(decision.criterionHash, approval.criterionHash);
    assert.equal(decision.payloadHash, approval.payloadHash);
    assert.equal(decision.scope, 'step');
    assert.equal(decision.scopeId, 'crit_a');
    assert.equal(decision.highImpact, true);

    // An old window drops windowed sections but keeps "decide now" approvals.
    r = await request(app, 'GET',
      `/api/v1/v7/morning-report?since=${encodeURIComponent(iso(now - 8 * 3600_000))}&until=${encodeURIComponent(iso(now - 7 * 3600_000))}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.counts.finished, 0);
    assert.equal(r.body.counts.failed, 0);
    assert.equal(r.body.ownerDecisions.total, 1);
    assert.equal(r.body.summary.rowCount, 1, 'summary covers the full authorized scope');

    r = await request(app, 'GET', '/api/v1/v7/morning-report?since=not-a-time');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-input');
    r = await request(app, 'GET', '/api/v1/v7/morning-report?windowMs=abc');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'missionControl/invalid-input');

    // ---- approval decision route errors --------------------------------
    r = await request(app, 'POST', `/api/v1/approvals/${approval.id}/decide`, { decision: 'maybe' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'approval/invalid-decision');
    r = await request(app, 'POST', `/api/v1/approvals/${approval.id}/decide`, { decision: 'request_changes' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'approval/reason-required');
    r = await request(app, 'POST', '/api/v1/approvals/ap_missing/decide', { decision: 'approved' });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'approval/not-found');
    r = await request(app, 'POST', `/api/v1/approvals/${approval.id}/decide`, { decision: 'approved', digest: 'not-the-digest' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'approval/digest-mismatch');
    r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200);
    assert.equal(r.body.runtime.approvals.pendingCount, 0, 'an invalidated approval is no longer actionable');
    r = await request(app, 'GET', `/api/v1/approvals?status=invalidated`);
    assert.equal(r.status, 200);
    assert.ok(r.body.approvals.some((row) => row.id === approval.id));

    // ---- terminal decisions + a new pending approval --------------------
    r = await request(app, 'POST', `/api/v1/approvals/${approval.id}/decide`, { decision: 'approved' });
    assert.ok([400, 409].includes(r.status));
    assert.equal(r.body.code, 'approval/already-decided');

    const second = await request(app, 'POST', '/api/v1/approvals', {
      kind: 'documentation_update', scope: 'step', scopeId: 'crit_b', payload: { doc: 'README' }, ttlMs: 3_600_000,
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    r = await request(app, 'POST', `/api/v1/approvals/${second.body.id}/decide`, {
      decision: 'approved', digest: second.body.payloadHash, reason: 'looks good',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.id, second.body.id);
    assert.equal(r.body.status, 'approved');
    assert.equal(r.body.decision, 'approved');
    assert.equal(r.body.reason, 'looks good');
    r = await request(app, 'GET', '/api/v1/approvals?status=approved');
    assert.equal(r.status, 200);
    assert.ok(r.body.approvals.some((row) => row.id === second.body.id));
    r = await request(app, 'GET', '/api/v1/v7/mission-control');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.runtime.approvals.items, [], 'only pending approvals are actionable in the snapshot');
    assert.equal(r.body.runtime.approvals.pendingCount, 0);
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Auth: owner / signed-out / non-owner across Mission Control,
//    morning report and the actionable approval routes
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w304mission.apps.googleusercontent.com';
const CLIENT_SECRET = 'w304-mission-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43138/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w304-owner', email: 'w304-owner@example.invalid', email_verified: true,
  name: 'W304 Owner', picture: 'https://example.invalid/w304-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w304-second', email: 'w304-second@example.invalid', email_verified: true,
  name: 'W304 Second', picture: 'https://example.invalid/w304-second.png',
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
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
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
      verifiedAt: new Date().toISOString(), method: 'w304-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w304-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w304-test-verified-identity' },
  });
}

function seedSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w304_second';
  const userId = 'u_w304_second_owner';
  const workspaceId = 'w_w304_second';
  const projectId = 'p_w304_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W304 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W304 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W304 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W304 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('P0-02 characterization: auth owner/non-owner on Mission Control, morning report and actionable approvals', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-p002-mission-auth-'));
      const runtime = createApp({
        dbPath: join(dir, 'mission-auth.sqlite'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      });
      const { app, db, bootstrap } = runtime;
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = seedSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });

        const projectRes = await requestWithCookie(app, 'POST', '/api/v1/projects', {
          cookie: owner.cookie, body: { name: 'W304 Auth Project', workspaceId: bootstrap.workspaceId },
        });
        assert.equal(projectRes.status, 201, await projectRes.clone().text());
        const projectId = (await projectRes.json()).project.id;
        const goalRes = await requestWithCookie(app, 'POST', '/api/v1/goals', {
          cookie: owner.cookie,
          body: {
            projectId, title: 'OWNER_GOAL_FOR_P002_AUTH', objective: 'owner visible',
            acceptanceCriteria: [{ id: 'owner_crit', text: 'owner criterion', weight: 1 }],
          },
        });
        assert.equal(goalRes.status, 201, await goalRes.clone().text());
        const ownerGoalId = (await goalRes.json()).goal.id;

        // Owner creates a bound, pending approval to act on.
        const createRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
          cookie: owner.cookie,
          body: {
            kind: 'production_publish', scope: 'step', scopeId: 'owner_crit',
            payload: { target: 'temp-directory' }, impact: 'high', ttlMs: 3_600_000,
          },
        });
        assert.equal(createRes.status, 201, await createRes.clone().text());
        const created = await createRes.json();

        // Signed-out: every route is 401 and no handler runs.
        for (const [method, path, body] of [
          ['GET', '/api/v1/v7/mission-control', undefined],
          ['GET', '/api/v1/v7/morning-report', undefined],
          ['GET', '/api/v1/approvals', undefined],
          ['POST', '/api/v1/approvals', { kind: 'production_publish', scope: 'step', scopeId: 'owner_crit', payload: {} }],
          ['POST', `/api/v1/approvals/${created.id}/decide`, { decision: 'approved', digest: created.payloadHash }],
        ]) {
          const r = await requestWithCookie(app, method, path, { body });
          assert.equal(r.status, 401, `${method} ${path} signed out`);
          assert.equal((await r.json()).code, 'auth/not-signed-in');
        }

        // Non-owner: Mission Control / morning report stay instance-owner-only.
        for (const path of ['/api/v1/v7/mission-control', '/api/v1/v7/morning-report']) {
          const r = await requestWithCookie(app, 'GET', path, { cookie: other.cookie });
          assert.equal(r.status, 403, `non-owner GET ${path}`);
          assert.equal((await r.json()).code, 'authz/route-not-wired');
        }
        // Non-owner approval inbox: readable list filtered to accessible ids (none).
        let r = await requestWithCookie(app, 'GET', '/api/v1/approvals', { cookie: other.cookie });
        assert.equal(r.status, 200);
        assert.equal((await r.json()).approvals.some((row) => row.id === created.id), false,
          'a foreign-org owner cannot read the owner approval');
        // Non-owner cannot create an approval for the owner goal or decide it.
        r = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
          cookie: other.cookie,
          body: { kind: 'production_publish', scope: 'step', scopeId: 'owner_crit', payload: { injected: true } },
        });
        assert.ok([403, 404].includes(r.status), `foreign create status ${r.status}`);
        assert.match(String((await r.json()).code ?? ''), /^authz\//);
        r = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
          cookie: other.cookie, body: { decision: 'approved', digest: created.payloadHash },
        });
        assert.ok([403, 404].includes(r.status), `foreign decide status ${r.status}`);
        assert.match(String((await r.json()).code ?? ''), /^authz\//);
        assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(created.id).status, 'pending',
          'refused decisions leave the approval pending');

        // Owner: admitted and decorated with a true canDecide capability.
        r = await requestWithCookie(app, 'GET', '/api/v1/approvals', { cookie: owner.cookie });
        assert.equal(r.status, 200);
        const ownerInbox = (await r.json()).approvals.find((row) => row.id === created.id);
        assert.ok(ownerInbox);
        assert.equal(ownerInbox.canDecide, true);
        assert.equal(ownerInbox.decisionBlockedReason, null);

        r = await requestWithCookie(app, 'GET', '/api/v1/v7/mission-control', { cookie: owner.cookie });
        assert.equal(r.status, 200, await r.clone().text());
        const mc = await r.json();
        assert.equal(mc.rows.length, 1);
        assert.equal(mc.rows[0].id, ownerGoalId);
        assert.equal(mc.rows[0].pendingDecisionCount, 1);
        const mcApproval = mc.runtime.approvals.items.find((item) => item.id === created.id);
        assert.ok(mcApproval);
        assert.equal(mcApproval.canDecide, true);
        assert.equal(mcApproval.decisionBlockedReason, null);
        assert.equal(mcApproval.contextRecorded, true);
        assert.equal(mcApproval.impact, 'high');

        r = await requestWithCookie(app, 'GET', '/api/v1/v7/morning-report', { cookie: owner.cookie });
        assert.equal(r.status, 200, await r.clone().text());
        const report = await r.json();
        const decision = Object.values(report.ownerDecisions.byUrgency).flat().find((item) => item.id === created.id);
        assert.ok(decision);
        assert.equal(decision.canDecide, true);
        assert.equal(decision.decisionBlockedReason, null);

        // Owner decides with the exact persisted digest → terminal approval.
        r = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
          cookie: owner.cookie, body: { decision: 'approved', digest: created.payloadHash },
        });
        assert.equal(r.status, 200, await r.clone().text());
        const decided = await r.json();
        assert.equal(decided.id, created.id);
        assert.equal(decided.status, 'approved');

        r = await requestWithCookie(app, 'GET', '/api/v1/v7/mission-control', { cookie: owner.cookie });
        assert.equal(r.status, 200);
        const after = await r.json();
        assert.equal(after.runtime.approvals.pendingCount, 0);
        assert.equal(after.rows[0].pendingDecisionCount, 0);
      } finally {
        try { runtime.db.close(); } catch { /* already closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});


// ---------------------------------------------------------------------------
// 4. Static extraction boundaries, route manifest and line budget
// ---------------------------------------------------------------------------

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '..', 'src');
const readSrc = (name) => readFileSync(join(SRC_DIR, name), 'utf8');
const countLines = (text) => text.split('\n').length - 1;
const routeLiterals = (text) => [...text.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g)]
  .map((match) => `${match[1].toUpperCase()} ${match[2]}`);

test('P0-02 extraction: the five Mission Control / approval registrations moved exactly once and app.js is composition only', () => {
  const appSource = readSrc('app.js');
  const routeSource = readSrc('missionControlRoutes.js');
  const expected = [
    'GET /api/v1/approvals',
    'POST /api/v1/approvals',
    'POST /api/v1/approvals/:id/decide',
    'GET /api/v1/v7/mission-control',
    'GET /api/v1/v7/morning-report',
  ];
  const registered = routeLiterals(routeSource);
  assert.deepEqual(new Set(registered), new Set(expected), 'route module registers exactly the five moved paths');
  assert.equal(registered.length, expected.length, 'no duplicate registrations inside the route module');

  // app.js must no longer register any of them (the auth-gate `path ===
  // '/api/v1/approvals'` check is not a registration and stays).
  const appRoutes = new Set(routeLiterals(appSource));
  for (const route of expected) assert.equal(appRoutes.has(route), false, `app.js must not register ${route}`);

  // No other runtime module re-registers these paths.
  for (const file of readdirSync(SRC_DIR).filter((name) => name.endsWith('.js'))) {
    if (file === 'missionControlRoutes.js' || file === 'app.js') continue;
    const others = new Set(routeLiterals(readSrc(file)));
    for (const route of expected) assert.equal(others.has(route), false, `${file} must not register ${route}`);
  }

  // app.js composes each factory/adapter exactly once.
  for (const needle of [
    'createMissionControlRepository(db)',
    'createMissionControlUseCases({',
    'createMissionControlPresenter({ v7JsonBody })',
    'registerApprovalRoutes(app, { useCases: missionControlUseCases, actorFor: ownerIdForRequest })',
    'registerMissionControlRoutes(app, {',
  ]) {
    assert.equal(appSource.split(needle).length - 1, 1, `app.js references ${needle} exactly once`);
  }

  // Line budget: the slice must shrink app.js below its 16,291-line gate
  // (base 458d0df) and stay under the P0-1 < 16,500 line gate.
  const appLines = countLines(appSource);
  assert.ok(appLines < 14783, `app.js must stay under the 16,291-line gate, got ${appLines}`);
  assert.ok(appLines < 16500, `app.js must stay under the 16,500-line gate, got ${appLines}`);
  for (const file of ['missionControlRepository.js', 'missionControlUseCases.js', 'missionControlPresenter.js', 'missionControlRoutes.js']) {
    assert.ok(countLines(readSrc(file)) < 1200, `${file} stays a small module`);
  }
});

test('P0-02 extraction: SQL is only in the repository, use cases are HTTP-free, presenter/routes are SQL-free', () => {
  const repo = readSrc('missionControlRepository.js');
  const useCases = readSrc('missionControlUseCases.js');
  const presenter = readSrc('missionControlPresenter.js');
  const routes = readSrc('missionControlRoutes.js');

  // Repository: SQL only; no Hono/HTTP handling, no route registration.
  assert.ok(repo.includes('db.prepare('), 'repository owns the prepared statements');
  for (const pattern of [/\bnew Hono\b/, /\bc\.req\b/, /\bc\.json\b/, /\bapp\.(get|post|put|patch|delete)\s*\(/, /from ['"]hono['"]/]) {
    assert.equal(pattern.test(repo), false, `repository must not match ${pattern}`);
  }
  for (const sql of [
    "SELECT payload_json FROM audit_events WHERE action = 'approval.context' ORDER BY rowid ASC",
    'INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)',
    'FROM goals g JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision',
    'SELECT id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at FROM approvals WHERE id = ?',
    'SELECT * FROM approvals WHERE id = ?',
    "UPDATE approvals SET status = 'expired' WHERE id = ?",
    "UPDATE approvals SET status = 'invalidated' WHERE id = ? AND status = 'pending'",
  ]) assert.ok(repo.includes(sql), `repository contains SQL: ${sql}`);

  // Use cases: no SQL, no Hono/HTTP context, no route registration, no app.js.
  for (const pattern of [/\bdb\.(prepare|exec)\b/, /\.prepare\s*\(/, /\bnew Hono\b/, /\bc\.req\b/, /\bc\.json\b/, /\bfetch\s*\(/, /\bapp\.(get|post|put|patch|delete)\s*\(/, /from ['"][^'"]*app\.js['"]/]) {
    assert.equal(pattern.test(useCases), false, `use cases must not match ${pattern}`);
  }
  const useCaseImports = [...useCases.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]).sort();
  assert.deepEqual(useCaseImports, ['@shall/shall-product', 'node:crypto'], 'use cases import only criterionHash + randomUUID');

  // Presenter: HTTP shaping only (no SQL, no route registration, no app.js).
  for (const pattern of [/\bdb\.(prepare|exec)\b/, /\.prepare\s*\(/, /\bapp\.(get|post|put|patch|delete)\s*\(/, /from ['"][^'"]*app\.js['"]/]) {
    assert.equal(pattern.test(presenter), false, `presenter must not match ${pattern}`);
  }

  // Routes: no SQL, no Hono import (registration is via the app argument), no app.js.
  for (const pattern of [/\bdb\.(prepare|exec)\b/, /\.prepare\s*\(/, /from ['"]hono['"]/, /from ['"][^'"]*app\.js['"]/, /\bc\.json\(\s*\{\s*error:[^)]*code:/]) {
    assert.equal(pattern.test(routes), false, `routes must not match ${pattern}`);
  }

  // No new module imports app.js (no cycle); all four are importable alone.
  for (const file of ['missionControlRepository.js', 'missionControlUseCases.js', 'missionControlPresenter.js', 'missionControlRoutes.js']) {
    assert.equal(/from\s+['"][^'"]*app\.js['"]/.test(readSrc(file)), false, `${file} must not import app.js`);
  }
});

test('P0-02 extraction: moved approval/mission helpers live only in the owning module and stay exported/depended-on', () => {
  const appSource = readSrc('app.js');
  // APPJS-EXTRACTION-5: the central auth gate body lives in requestAuthGate.js.
  const gateSource = readSrc('requestAuthGate.js');
  const useCases = readSrc('missionControlUseCases.js');
  const repo = readSrc('missionControlRepository.js');
  const presenter = readSrc('missionControlPresenter.js');

  for (const marker of [
    'const approvalCapability = (row, context, ctx) => {',
    'const approvalStateDrift = (row, context) => {',
    'const approvalBindingFor = (scopeName, scopeId) => {',
    'const approvalContextMap = () => {',
    'const approvalAudit = (action, payload) => {',
    'const recordApprovalContext = (approval, body, binding) => {',
    'const decorateApprovalRow = (row, context, ctx) => {',
    'const resolveApprovalCriterionTarget = (scopeId) => {',
    'const approvalTargetAuthz = ({ scope, scopeId, action = \'write\'',
    'const v7ApprovalDisplay = (row, context) => {',
    'const decorateV7MissionApprovals = (payload, authContext) => {',
    'const decorateV7MorningDecisions = (report, authContext) => {',
    'const listApprovals = ({ status = null, authContext = null } = {}) => {',
    'const requestApproval = ({ body, actorId } = {}) => {',
    'const decideApproval = ({ id, body, actorId } = {}) => {',
  ]) {
    assert.ok(useCases.includes(marker), `use cases own: ${marker}`);
    assert.equal(appSource.includes(marker), false, `app.js no longer defines: ${marker}`);
  }
  for (const token of ['AUTHZ_APPROVAL_SCOPE_TYPES', 'AUTHZ_APPROVAL_STEP_SCOPES', 'APPROVAL_DECISION_ALIASES',
    'APPROVAL_HIGH_IMPACT_KIND', 'APPROVAL_CONTEXT_ACTION']) {
    assert.ok(useCases.includes(token), `use cases own ${token}`);
    assert.equal(appSource.includes(token), false, `app.js no longer owns ${token}`);
  }
  // The old inline handler bodies are gone from app.js (no dual path).
  for (const oldText of [
    "decision must be 'approved' or 'rejected'",
    'approval digest mismatch — approval invalidated',
    "request_changes requires a non-empty reason",
    'scope and scopeId are required for an approval',
    'goalId does not match the exact goal that defines this criterion',
  ]) assert.equal(appSource.includes(oldText), false, `old inline text left app.js: ${oldText}`);

  // The single auth-gate seam stays in app.js and calls the use case.
  assert.ok(appSource.includes("const authzApprovalTargetRequire = (c, ctx, scope, scopeId, action = 'write') => {"));
  assert.ok(appSource.includes('missionControlUseCases.approvalTargetAuthz({'));
  assert.ok(gateSource.includes("const denied = authzApprovalTargetRequire(c, ctx, bodyObject.scope, bodyObject.scopeId, 'write');"));

  // Shared v7 orchestration HTTP helpers are defined once (presenter), used
  // by both the moved Mission Control routes and the Night Shift routes kept
  // in app.js.
  assert.ok(presenter.includes('const v7OrchError = (c, error) => {'));
  assert.ok(presenter.includes('const v7OrchQuery = (c) => {'));
  assert.ok(presenter.includes('const v7OrchBody = async (c) => {'));
  assert.equal(appSource.includes('const v7OrchError = (c, error) => {'), false);
  assert.equal(appSource.includes('const v7OrchQuery = (c) => {'), false);
  assert.equal(appSource.includes('const v7OrchBody = async (c) => {'), false);
  assert.ok(appSource.includes('const { v7OrchError, v7OrchQuery, v7OrchBody } = missionControlPresenter;'));
  assert.ok(appSource.includes("app.get('/api/v1/v7/night-shift/status', (c) => {"), 'Night Shift routes stay in app.js');

  // Repository owns the approval SQL that app.js used to prepare inline.
  for (const sqlFragment of ['approvalContextAuditRows', 'criterionTargetRows', 'approvalMissionById', 'markApprovalExpired', 'markApprovalInvalidated']) {
    assert.ok(repo.includes(sqlFragment), `repository owns ${sqlFragment}`);
    assert.equal(appSource.includes(sqlFragment), false, `app.js no longer owns ${sqlFragment}`);
  }
  // app.js no longer prepares approval SQL itself.
  for (const sqlText of [
    "SELECT payload_json FROM audit_events WHERE action = 'approval.context'",
    'FROM goals g JOIN goal_revisions r ON r.goal_id = g.id AND r.version = g.current_revision',
    "UPDATE approvals SET status = 'invalidated' WHERE id = ? AND status = 'pending'",
  ]) assert.equal(appSource.includes(sqlText), false, `inline SQL left app.js: ${sqlText}`);
});

test('P0-02 extraction: moved pure approval helpers keep their exact formatting contract', () => {
  assert.equal(approvalText('  hi  '), 'hi');
  assert.equal(approvalText('x'.repeat(12), 10), `${'x'.repeat(10)}…`);
  assert.equal(approvalText(null), null);
  assert.equal(approvalText({ a: 1 }), '{"a":1}');
  assert.equal(approvalCostText(5), '5 minor units');
  assert.equal(approvalCostText('USD 5 minor units (estimated)'), 'USD 5 minor units (estimated)');
  assert.equal(approvalCostText({ currency: 'usd', estimatedMinor: 42 }), 'USD 42 minor units (estimated)');
  assert.equal(approvalCostText({ currency: 'EUR', amountMinor: 7 }), 'EUR 7 minor units (recorded)');
  assert.deepEqual(approvalRequestContext({
    impact: 'high — production', payload: { estimatedCost: { currency: 'usd', estimatedMinor: 42 } },
    alternatives: ['wait', 'ship later'], rollback: 'revert', environment: 'production',
    operationDetail: 'Publish the release artifact',
  }), {
    impact: 'high — production', cost: 'USD 42 minor units (estimated)',
    alternatives: 'wait • ship later', rollback: 'revert', environment: 'production',
    workspaceId: null, operationDetail: 'Publish the release artifact',
  });
  assert.equal(approvalHighImpact('production_publish', { impact: null }), true);
  assert.equal(approvalHighImpact('read', { impact: 'high' }), true);
  assert.equal(approvalHighImpact('read', { cost: 'USD 5 minor units (estimated)' }), true);
  assert.equal(approvalHighImpact('read', { impact: 'low', cost: null }), false);
  assert.equal(AUTHZ_APPROVAL_SCOPE_TYPES.step, 'goal');
  assert.equal(AUTHZ_APPROVAL_STEP_SCOPES.has('criterion'), true);
  assert.equal(APPROVAL_DECISION_ALIASES['request-changes'], 'request_changes');
  assert.equal(APPROVAL_DECISION_ALIASES.denied, 'rejected');
});
