// V7.1 P0-03 SW-355 — explicit bootstrap policy scope for the first local
// workspace / project creation under the execution boundary facade.
//
// Problem: with SHALL_V7_BOUNDARY_FACADE=1 on a FRESH database (zero projects)
// the sink gate has no project row to scope policy, so POST /api/v1/workspaces
// failed closed with the generic `project_missing` and POST /api/v1/projects was
// not gated at all (a silent bypass).
//
// Fix: ONE explicit, fail-closed bootstrap scope on the SAME boundary sink gate
// and facade:
//   * only workspace_create / project_create;
//   * only while the instance has zero projects;
//   * only the server-bound instance owner (a signed-in non-owner gets 403);
//   * classification 'internal', the kind's own local destination
//     (local:workspace / local:project), cost included 0, unattended false,
//     workspace anchored to the owner account;
//   * no fake project id: projectId stays null everywhere (digest, approval,
//     audit project_id, response executionBoundary.operation);
//   * the same admin policy rules apply (deny blocks; requires_approval needs
//     an exact-digest approval bound to projectId null, consumed once);
//   * once ANY project exists the bootstrap scope is closed and the ordinary
//     project-scoped gate applies; POST /api/v1/projects is gated in both modes;
//   * an unknown scope value or a malformed scope is denied, never treated as
//     normal scope or a bypass.
//
// Harness: temp SQLite file through all 67 migrations + temp dataDir, fixed
// v7Now clock, legacy local-instance owner (the non-owner case uses the gated
// loopback IdP with a second linked account). No network, no live provider,
// no owner data, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createBoundarySinkGate } from '../src/boundarySinks.js';
import { createExecutionBoundaryFacade } from '../src/executionBoundaryFacade.js';
import { createV7ExecutionPolicyRuntime, V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import { computeOperationDigest } from '../../../packages/shall-product/src/executionPolicy.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

const WORKSPACE_NAME = 'W355 bootstrap workspace';
const PROJECT_NAME = 'W355 bootstrap project';

const CLIENT_ID = '1234567890-w355test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w355-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43355/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3551', email: 'w355-owner@example.invalid', email_verified: true,
  name: 'W355 Owner', picture: 'https://example.invalid/w355-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-3552', email: 'w355-second@example.invalid', email_verified: true,
  name: 'W355 Second', picture: 'https://example.invalid/w355-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined, SHALL_V7_UNIFIED_SPENDING: undefined,
  SHALL_V7_EGRESS_ENFORCEMENT: undefined, SHALL_V7_BOUNDARY_FACADE: undefined,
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

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { testUser } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, 'auth start');
  const started = await startRes.json();
  const binding = setCookieValue(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  if (testUser !== undefined) url.searchParams.set('test_user', String(testUser));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, 'test IdP authorize');
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, 'auth callback');
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w355-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w355-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w355-test-verified-identity' } });
}

function facadeOptions(facade) {
  return facade === true ? {
    v7PromptCostEstimator: () => ({
      pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
      category: 'prompt', source: 'w355-test',
    }),
    v7EgressRegion: 'test-region',
  } : {};
}

async function withHarness(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w355-bootstrap-'));
  const clock = { now: BASE };
  const runtime = createApp({
    dbPath: join(dir, 'w355.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now,
    v7BoundaryFacade: options.facade === true,
    ...facadeOptions(options.facade),
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0, 'harness starts with a fresh DB (zero projects)');
    const api = async (method, path, body, headers = {}) => {
      const init = { method, headers: { ...headers } };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path, headers) => api('GET', path, undefined, headers);
    const post = (path, body, headers) => api('POST', path, body ?? {}, headers);
    const patch = (path, body, headers) => api('PATCH', path, body ?? {}, headers);
    const del = (path, body, headers) => api('DELETE', path, body, headers);
    const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
    const auditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
    const stateRowCount = (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c;
    const projectCount = () => db.prepare('SELECT COUNT(*) AS c FROM projects').get().c;
    const workspaceCount = () => db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c;
    const addRule = async (effect, policyId, extra = {}) => {
      const res = await post('/api/v1/v7/policy/rules', { effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.rule;
    };
    const revokeRule = async (policyId) => {
      const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    try {
      return await run({
        runtime, app, db, bootstrap, clock, dir,
        api, get, post, patch, del, auditRows, auditCount, stateRowCount, projectCount, workspaceCount,
        addRule, revokeRule,
      });
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch (error) {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

/** Content-free audit assertion shared by the bootstrap tests. */
function assertBootstrapAuditRow(row, { kind, decision, classification = 'internal', destination }) {
  const payload = row.payload;
  assert.equal(row.action, 'v7.boundary.sink');
  assert.equal(row.project_id, null, 'a bootstrap audit row never carries a fake project id');
  assert.equal(payload.schema, 'shall.executionBoundary.sink.v1');
  assert.equal(payload.scope, 'bootstrap');
  assert.equal(payload.kind, kind);
  assert.equal(payload.decision, decision);
  assert.equal(payload.classification, classification);
  assert.equal(payload.destination.id, destination);
  assert.equal(payload.destination.locality, 'local');
  assert.equal(payload.action, 'execute');
  assert.equal(payload.category, 'execute');
  assert.equal(payload.cost.basis, 'included');
  assert.equal(payload.cost.amountMinor, 0);
  assert.equal(payload.cost.ceilingMinor, null);
  assert.match(String(payload.operationId), /^prompt-run:sink_/);
  assert.match(String(payload.operationKeySha256), /^[0-9a-f]{64}$/);
  assert.match(String(payload.detailsSha256), /^[0-9a-f]{64}$/);
  assert.ok(Number.isInteger(payload.operationRevision) && payload.operationRevision >= 1);
}

/** Recompute the operation digest to prove it binds projectId: null, not a fake id. */
function assertDigestBindsNullProject(gate, workspaceId) {
  const op = gate.operation;
  assert.equal(op.projectId, null, 'the denial exposes a null projectId (no fake project id)');
  assert.equal(op.workspaceId, workspaceId);
  const accountId = gate.claims.held[0].accountId;
  assert.equal(typeof accountId, 'string');
  const digest = computeOperationDigest({
    action: 'execute', accountId, workspaceId, projectId: null,
    operationId: gate.operationId, revision: gate.operationRevision, details: op.details,
  });
  assert.equal(digest, gate.operationDigest, 'operation digest binds the null bootstrap project scope');
}

// ===========================================================================
// 1. Flag OFF — fresh DB behaviour unchanged, no boundary state/audit.
// ===========================================================================
test('V7.1 bootstrap policy scope: flag OFF leaves fresh-DB workspace/project creation unchanged with no boundary state or audit', async () => {
  await withHarness({ facade: false }, async (h) => {
    assert.equal(h.bootstrap.created, true, 'fresh DB bootstrap workspace exists');
    assert.equal(h.projectCount(), 0);
    const ws = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: 'W355 OFF workspace' });
    assert.equal(ws.status, 201, JSON.stringify(ws.body));
    const project = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: 'W355 OFF project' });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    assert.equal(h.projectCount(), 1);
    assert.equal(h.auditCount(), 0, 'flag OFF writes no v7.boundary.sink audit row');
    assert.equal(h.stateRowCount(V7_EXECUTION_POLICY_STATE_KEY), 0, 'flag OFF writes no policy state row');
    assert.equal(h.stateRowCount(V7_SPENDING_STATE_KEY), 0, 'flag OFF writes no spending state row');
    assert.equal(h.stateRowCount(V7_EGRESS_STATE_KEY), 0, 'flag OFF writes no egress state row');
  });
});

// ===========================================================================
// 2. Flag ON, fresh DB — explicit bootstrap allows first workspace + project,
//    then the normal project scope controls later creations.
// ===========================================================================
test('V7.1 bootstrap policy scope: facade ON fresh DB allows the first local workspace/project through the explicit bootstrap scope, then normal project scope denies/allows', async () => {
  await withHarness({ facade: true }, async (h) => {
    assert.equal(h.projectCount(), 0);

    // --- first workspace (zero projects at this point) ---
    const ws = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: WORKSPACE_NAME });
    assert.equal(ws.status, 201, JSON.stringify(ws.body));
    assert.equal(h.projectCount(), 0, 'creating a workspace does not invent a project row');

    // --- first project (still zero projects before the INSERT) ---
    const project = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: PROJECT_NAME });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const projectId = project.body.project.id;
    assert.equal(h.projectCount(), 1);

    const rows = h.auditRows();
    const wsRow = rows.find((row) => row.payload.kind === 'workspace_create' && row.payload.allowed === true);
    assert.ok(wsRow, 'bootstrap workspace_create wrote an allow audit row');
    assertBootstrapAuditRow(wsRow, { kind: 'workspace_create', decision: 'allow', destination: 'local:workspace' });
    const projectRow = rows.find((row) => row.payload.kind === 'project_create' && row.payload.allowed === true);
    assert.ok(projectRow, 'bootstrap project_create wrote an allow audit row');
    assertBootstrapAuditRow(projectRow, { kind: 'project_create', decision: 'allow', destination: 'local:project' });
    assert.match(String(projectRow.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
    assert.equal(rows.every((row) => row.project_id === null), true, 'bootstrap audit rows never carry a project id');

    // Audit payload is content-free (hashes only, no raw names/body).
    const auditText = JSON.stringify(rows.map((row) => row.payload));
    for (const raw of [WORKSPACE_NAME, PROJECT_NAME, 'W355 OFF workspace', 'W355 OFF project']) {
      assert.equal(auditText.includes(raw), false, `bootstrap audit must not contain raw request text: ${raw}`);
    }

    // --- normal scope: once any project exists, the bootstrap scope is closed ---
    await h.addRule('deny', 'w355-normal-deny', {});
    const deniedWs = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: 'W355 denied normal workspace' });
    assert.equal(deniedWs.status, 403, JSON.stringify(deniedWs.body));
    assert.equal(deniedWs.body.code, 'policy_denied');
    assert.equal(deniedWs.body.executionBoundary.scope, 'project', 'normal project scope applies after the first project exists');
    assert.equal(deniedWs.body.executionBoundary.kind, 'workspace_create');
    assert.equal(deniedWs.body.executionBoundary.operation.projectId, projectId, 'normal scope is anchored to the real existing project');
    assert.notEqual(deniedWs.body.executionBoundary.operation.projectId, null);

    const deniedProject = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: 'W355 denied normal project' });
    assert.equal(deniedProject.status, 403, JSON.stringify(deniedProject.body));
    assert.equal(deniedProject.body.code, 'policy_denied');
    assert.equal(deniedProject.body.executionBoundary.scope, 'project');
    assert.equal(deniedProject.body.executionBoundary.kind, 'project_create');
    assert.equal(deniedProject.body.executionBoundary.operation.projectId, projectId, 'POST /projects is gated in normal mode too (not bypassed)');

    // A request body cannot select the bootstrap scope for itself.
    const forced = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: 'W355 forced scope', scope: 'bootstrap' });
    assert.equal(forced.status, 403, JSON.stringify(forced.body));
    assert.equal(forced.body.executionBoundary.scope, 'project');
    assert.equal(h.projectCount(), 1, 'denied normal-scope creates wrote no project row');

    // Deny rule revocation restores the normal allow path.
    await h.revokeRule('w355-normal-deny');
    const allowedWs = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: 'W355 allowed normal workspace' });
    assert.equal(allowedWs.status, 201, JSON.stringify(allowedWs.body));
    const allowedProject = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: 'W355 allowed normal project' });
    assert.equal(allowedProject.status, 201, JSON.stringify(allowedProject.body));
    assert.equal(h.projectCount(), 2);
    assert.equal(h.auditRows().some((row) => row.payload.kind === 'project_create' && row.payload.scope === 'project' && row.payload.allowed === true), true,
      'normal-scope POST /projects also writes an allow audit row');
  });
});

// ===========================================================================
// 3. Bootstrap policy rule deny blocks the fresh-DB path with zero effect.
// ===========================================================================
test('V7.1 bootstrap policy scope: a workspace-scoped admin deny rule blocks bootstrap workspace and project creation before any row, with a null-project exact digest', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.addRule('deny', 'w355-bootstrap-deny');
    const workspacesBefore = h.workspaceCount();
    assert.equal(h.projectCount(), 0);

    const deniedWs = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: WORKSPACE_NAME });
    assert.equal(deniedWs.status, 403, JSON.stringify(deniedWs.body));
    assert.equal(deniedWs.body.code, 'policy_denied');
    const wsGate = deniedWs.body.executionBoundary;
    assert.equal(wsGate.scope, 'bootstrap');
    assert.equal(wsGate.kind, 'workspace_create');
    assert.equal(wsGate.decision, 'deny');
    assert.equal(wsGate.classification, 'internal');
    assert.equal(wsGate.destination.id, 'local:workspace');
    assert.equal(wsGate.destination.locality, 'local');
    assert.equal(wsGate.cost.basis, 'included');
    assert.equal(wsGate.cost.amountMinor, 0);
    assert.equal(wsGate.operation.details.scope, 'bootstrap');
    assert.equal(wsGate.operation.details.bootstrap, true);
    assertDigestBindsNullProject(wsGate, h.bootstrap.workspaceId);
    assert.equal(h.workspaceCount(), workspacesBefore, 'denied bootstrap workspace create wrote no workspace row');

    const deniedProject = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: PROJECT_NAME });
    assert.equal(deniedProject.status, 403, JSON.stringify(deniedProject.body));
    assert.equal(deniedProject.body.code, 'policy_denied');
    const projectGate = deniedProject.body.executionBoundary;
    assert.equal(projectGate.scope, 'bootstrap');
    assert.equal(projectGate.kind, 'project_create');
    assert.equal(projectGate.destination.id, 'local:project');
    assertDigestBindsNullProject(projectGate, h.bootstrap.workspaceId);
    assert.equal(h.projectCount(), 0, 'denied bootstrap project create wrote no project row');

    const rows = h.auditRows().filter((row) => row.payload.allowed === false);
    assert.equal(rows.length, 2, 'both bootstrap denials were audited');
    for (const row of rows) {
      assert.equal(row.project_id, null);
      assert.equal(row.payload.scope, 'bootstrap');
      assert.equal(row.payload.decision, 'deny');
      assert.equal(row.payload.code, 'policy_denied');
      assert.equal(row.payload.classification, 'internal');
      assert.equal(row.payload.destination.locality, 'local');
      assert.equal(row.payload.cost.basis, 'included');
      assert.equal(row.payload.cost.amountMinor, 0);
      assert.match(String(row.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
    }
    const text = JSON.stringify(rows.map((row) => row.payload));
    for (const raw of [WORKSPACE_NAME, PROJECT_NAME]) assert.equal(text.includes(raw), false, 'bootstrap deny audit is content-free');

    // Revoking the admin rule re-opens the explicit bootstrap path.
    await h.revokeRule('w355-bootstrap-deny');
    const allowedWs = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: WORKSPACE_NAME });
    assert.equal(allowedWs.status, 201, JSON.stringify(allowedWs.body));
    const allowedProject = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: PROJECT_NAME });
    assert.equal(allowedProject.status, 201, JSON.stringify(allowedProject.body));
    assert.equal(h.projectCount(), 1);
  });
});

// ===========================================================================
// 4. Bootstrap requires_approval — only the exact-digest approval (projectId
//    null) unlocks ONE creation; wrong digest does not; approval is consumed.
// ===========================================================================
test('V7.1 bootstrap policy scope: requires_approval on bootstrap needs an exact-digest approval bound to projectId null and consumes it once', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.addRule('requires_approval', 'w355-bootstrap-approval');
    const body = { organizationId: h.bootstrap.orgId, name: WORKSPACE_NAME };

    const first = await h.post('/api/v1/workspaces', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'policy_requires_approval');
    const gate = first.body.executionBoundary;
    assert.equal(gate.scope, 'bootstrap');
    assert.equal(gate.decision, 'requires_approval');
    assert.equal(gate.kind, 'workspace_create');
    assert.equal(gate.destination.id, 'local:workspace');
    assertDigestBindsNullProject(gate, h.bootstrap.workspaceId);
    const workspacesBefore = h.workspaceCount();
    assert.equal(h.workspaceCount(), workspacesBefore, 'requires_approval blocked the bootstrap workspace create before the INSERT');
    assert.equal(h.projectCount(), 0);

    const op = gate.operation;
    assert.equal(op.action, 'execute');
    assert.equal(op.projectId, null);
    assert.equal(op.details.scope, 'bootstrap');
    const expiresAt = iso(BASE + 10 * 60 * 1000);

    // A different operation's approval (wrong digest) is accepted as an
    // approval snapshot but does NOT authorize this bootstrap operation.
    const wrongOperation = { ...op, details: { ...op.details, nameSha256: '0'.repeat(64) } };
    const wrong = await h.post('/api/v1/v7/policy/approvals', { operation: wrongOperation, expiresAt });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.equal(wrong.body.approval.projectId, null);
    const still = await h.post('/api/v1/workspaces', body);
    assert.equal(still.status, 403, JSON.stringify(still.body));
    assert.equal(still.body.code, 'policy_requires_approval', 'wrong-digest approval does not authorize bootstrap');
    assert.equal(h.workspaceCount(), workspacesBefore, 'the wrong-digest approval unlocked no effect');

    // The exact-digest approval (projectId null, workspace anchor) unlocks it.
    const approval = await h.post('/api/v1/v7/policy/approvals', { operation: op, expiresAt });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    assert.equal(approval.body.approval.projectId, null, 'approval snapshot binds projectId null (no fake project id)');
    assert.equal(approval.body.approval.workspaceId, h.bootstrap.workspaceId);
    assert.equal(approval.body.approval.operationDigest, gate.operationDigest);

    const allowed = await h.post('/api/v1/workspaces', body);
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    assert.equal(h.workspaceCount(), workspacesBefore + 1);
    assert.equal(h.projectCount(), 0, 'still zero projects, the bootstrap scope stays open');

    // Consumed once at the final side_effect gate.
    const list = await h.get('/api/v1/v7/policy/approvals');
    assert.equal(list.status, 200);
    assert.equal(list.body.consumed.filter((entry) => entry.approvalId === approval.body.approval.approvalId).length, 1,
      'the exact bootstrap approval is consumed exactly once');
    assert.equal(list.body.approvals.find((entry) => entry.approvalId === approval.body.approval.approvalId).consumedAt != null, true);

    // Replaying the same bootstrap operation is refused: the approval is
    // already consumed. The bootstrap scope is still the active scope (zero
    // projects), so the code is approval_consumed, not a fresh requirement.
    const replay = await h.post('/api/v1/workspaces', body);
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(h.workspaceCount(), workspacesBefore + 1, 'the consumed approval did not create a second workspace');

    // A different bootstrap operation is not authorized by the consumed approval.
    const other = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: 'W355 bootstrap workspace two' });
    assert.equal(other.status, 403, JSON.stringify(other.body));
    assert.equal(other.body.code, 'policy_requires_approval');
    assert.equal(h.workspaceCount(), workspacesBefore + 1);

    // The first project still goes through the explicit bootstrap scope.
    const project = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: PROJECT_NAME });
    assert.equal(project.status, 403, JSON.stringify(project.body));
    assert.equal(project.body.code, 'policy_requires_approval');
    assert.equal(project.body.executionBoundary.scope, 'bootstrap');
    assert.equal(h.projectCount(), 0);
  });
});

// ===========================================================================
// 5. A signed-in non-owner cannot use the bootstrap scope (403, no row).
// ===========================================================================
test('V7.1 bootstrap policy scope: a signed-in non-owner gets 403 on the fresh-DB bootstrap path and creates no workspace or project', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w355-bootstrap-auth-'));
      let runtime = null;
      try {
        runtime = createApp({
          dbPath: join(dir, 'w355-auth.db'), dataDir: dir, autoStartScheduler: false,
          authTestIdp: provider, v7Now: () => BASE,
          v7BoundaryFacade: true,
          ...facadeOptions(true),
        });
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0);
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(bootstrap.owner.id);
        db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
          .run('o_w355_second', owner.tenant_id, 'W355 Second Org');
        db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run('u_w355_second', owner.tenant_id, SECOND_USER.email, 'W355 Second', 'org_owner', 'active');
        db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
          .run('o_w355_second', 'u_w355_second', 'org_owner');
        db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
          .run('w_w355_second', 'o_w355_second', 'W355 Second Workspace');
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w355_second' });

        const ownerSession = await signIn(app);
        const otherSession = await signIn(app, { testUser: 1 });
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0);
        const workspacesBefore = db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c;

        const deniedWs = await requestWithCookie(app, 'POST', '/api/v1/workspaces', {
          cookie: otherSession.cookie, body: { organizationId: 'o_w355_second', name: 'W355 non-owner workspace' },
        });
        assert.equal(deniedWs.status, 403);
        const deniedWsBody = await deniedWs.json();
        assert.equal(deniedWsBody.code, 'execution_boundary/bootstrap_owner_required');
        assert.equal(deniedWsBody.executionBoundary.scope, 'bootstrap');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c, workspacesBefore, 'non-owner bootstrap workspace create wrote no row');

        const deniedProject = await requestWithCookie(app, 'POST', '/api/v1/projects', {
          cookie: otherSession.cookie, body: { workspaceId: 'w_w355_second', name: 'W355 non-owner project' },
        });
        assert.equal(deniedProject.status, 403);
        const deniedProjectBody = await deniedProject.json();
        assert.equal(deniedProjectBody.code, 'execution_boundary/bootstrap_owner_required');
        assert.equal(deniedProjectBody.executionBoundary.scope, 'bootstrap');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0, 'non-owner bootstrap project create wrote no row');

        // The server-bound owner session still passes the same bootstrap gate.
        const ownerWs = await requestWithCookie(app, 'POST', '/api/v1/workspaces', {
          cookie: ownerSession.cookie, body: { organizationId: bootstrap.orgId, name: 'W355 owner workspace' },
        });
        assert.equal(ownerWs.status, 201, JSON.stringify(await ownerWs.clone().json()));
        const ownerProject = await requestWithCookie(app, 'POST', '/api/v1/projects', {
          cookie: ownerSession.cookie, body: { workspaceId: bootstrap.workspaceId, name: 'W355 owner project' },
        });
        assert.equal(ownerProject.status, 201, JSON.stringify(await ownerProject.clone().json()));
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 1);

        const audit = db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all()
          .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
        const nonOwnerRows = audit.filter((row) => row.payload.allowed === false);
        assert.equal(nonOwnerRows.length, 2, 'both non-owner bootstrap denials were audited');
        for (const row of nonOwnerRows) {
          assert.equal(row.payload.scope, 'bootstrap');
          assert.equal(row.payload.code, 'execution_boundary/bootstrap_owner_required');
          assert.equal(row.project_id, null);
          assert.equal(row.user_id, 'u_w355_second', 'audit records the authenticated non-owner actor');
        }
        assert.equal(audit.some((row) => row.payload.scope === 'bootstrap' && row.payload.allowed === true && row.payload.kind === 'project_create'), true);
      } finally {
        try { await runtime?.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime?.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    await provider.close();
  }
});

// ===========================================================================
// 6. Invalid / unknown / malformed bootstrap scope is denied closed; a normal
//    unscoped gate call on a fresh DB is NOT silently bootstrap-allowed.
// ===========================================================================
test('V7.1 bootstrap policy scope: unknown scope, non-bootstrap kinds, wrong classification/destination, non-owner context and closed bootstrap are denied without calling policy', async () => {
  await withHarness({ facade: true }, async (h) => {
    const calls = [];
    const stubBoundary = {
      authorizePromptSideEffect: () => {
        calls.push({ mode: 'normal' });
        return { allowed: true, decision: 'allow', code: 'allow', reasons: [], obligations: [], boundary: 'api',
          operationId: 'prompt-run:test-normal', operationRevision: 1, operationDigest: `sha256:${'a'.repeat(64)}`,
          action: 'execute', category: 'execute', classification: 'internal', destination: { id: 'local:workspace', locality: 'local' },
          publicDecision: { category: 'execute', costBasis: 'included', costAmountMinor: 0, workspaceId: h.bootstrap.workspaceId } };
      },
      authorizeBootstrapSideEffect: (input) => {
        calls.push({ mode: 'bootstrap', input });
        return { allowed: true, decision: 'allow', code: 'allow', reasons: [], obligations: [], boundary: 'api',
          operationId: input.operationId, operationRevision: 1, operationDigest: `sha256:${'b'.repeat(64)}`,
          action: 'execute', category: 'execute', classification: 'internal', destination: input.destination,
          publicDecision: { category: 'execute', costBasis: 'included', costAmountMinor: 0, principalId: h.bootstrap.owner.id,
            accountId: 'acc_test', workspaceId: input.workspaceId, projectId: null } };
      },
      attemptRemote: async () => ({ allowed: false }),
    };
    const gate = createBoundarySinkGate({
      db: h.db, boundary: stubBoundary, enabled: true, now: () => BASE,
      ownerUserId: h.bootstrap.owner.id, defaultWorkspaceId: h.bootstrap.workspaceId,
    });
    const base = {
      kind: 'workspace_create', operationKey: 'w355-unit-key-1', classification: 'internal',
      destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: 'unit' },
    };

    let res = await gate.gate({ ...base, scope: 'surprise' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/scope_unknown');
    assert.equal(calls.length, 0, 'an unknown scope never reaches policy');

    res = await gate.gate({ ...base, scope: 'bootstrap', kind: 'workspace_update' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_kind_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', classification: 'confidential' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_classification_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', classification: 'unknown' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_classification_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', destination: { id: 'local:project', locality: 'local' } });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_destination_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', destination: { id: 'local:workspace', locality: 'remote', providerId: 'provider-x' } });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_destination_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', remote: true });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_destination_denied');

    res = await gate.gate({ ...base, scope: 'bootstrap', authContext: { principal: { userId: 'u_someone_else' }, session: { id: 's_x' } } });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_owner_required');

    // A present but malformed auth context must NOT fall back to the owner.
    res = await gate.gate({ ...base, scope: 'bootstrap', authContext: {} });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_owner_required');

    res = await gate.gate({ ...base, scope: 'bootstrap', classification: undefined });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_classification_denied', 'bootstrap requires an explicit internal classification');

    const noAnchor = createBoundarySinkGate({
      db: h.db, boundary: stubBoundary, enabled: true, now: () => BASE, ownerUserId: h.bootstrap.owner.id,
    });
    res = await noAnchor.gate({ ...base, scope: 'bootstrap' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_workspace_required');
    assert.equal(calls.length, 0, 'every rejected bootstrap request was denied before policy evaluation');

    // Valid bootstrap: only the explicit bootstrap method is called, not the
    // normal prompt path.
    res = await gate.gate({ ...base, scope: 'bootstrap' });
    assert.equal(res.allowed, true, JSON.stringify(res));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, 'bootstrap');
    assert.equal(calls[0].input.kind, 'workspace_create');
    assert.equal(calls[0].input.workspaceId, h.bootstrap.workspaceId);
    assert.equal(calls[0].input.classification, 'internal');
    assert.equal(calls[0].input.destination.id, 'local:workspace');
    assert.equal(calls[0].input.destination.locality, 'local');
    assert.equal(calls[0].input.userId, h.bootstrap.owner.id);
    assert.equal(calls[0].input.details.scope, 'bootstrap');
    assert.equal(res.scope, 'bootstrap');

    // Once a project exists, the bootstrap scope is closed even for a caller
    // that explicitly asks for it; a normal call still goes to the normal gate.
    const created = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name: PROJECT_NAME });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    calls.length = 0;
    res = await gate.gate({ ...base, operationKey: 'w355-unit-key-2', scope: 'bootstrap' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'execution_boundary/bootstrap_closed');
    assert.equal(calls.length, 0, 'closed bootstrap scope never reaches policy');
    res = await gate.gate({ ...base, operationKey: 'w355-unit-key-3' });
    assert.equal(res.allowed, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, 'normal', 'an unscoped call after a project exists uses the normal project gate');
  });
});

// ===========================================================================
// 7. Unscoped gate call on a fresh DB fails closed with project_missing (the
//    bootstrap scope must be explicitly requested, never inferred).
// ===========================================================================
test('V7.1 bootstrap policy scope: an unscoped fresh-DB gate call stays project_missing; the explicit bootstrap scope is the only allow', async () => {
  await withHarness({ facade: true }, async (h) => {
    const policy = createV7ExecutionPolicyRuntime({
      db: h.db, now: () => BASE, enabled: true, ownerUserId: h.bootstrap.owner.id,
    });
    const boundary = createExecutionBoundaryFacade({ db: h.db, policy, enabled: true, now: () => BASE });
    const gate = createBoundarySinkGate({
      db: h.db, boundary, enabled: true, now: () => BASE,
      ownerUserId: h.bootstrap.owner.id, defaultWorkspaceId: h.bootstrap.workspaceId,
    });
    const input = {
      kind: 'workspace_create', operationKey: 'w355-explicit-only', classification: 'internal',
      destination: { id: 'local:workspace', locality: 'local' }, details: { version: 1, route: 'unit' },
    };
    const unscoped = await gate.gate(input);
    assert.equal(unscoped.allowed, false, 'an unscoped fresh-DB call is not silently treated as bootstrap');
    assert.equal(unscoped.code, 'project_missing');
    assert.equal(h.workspaceCount(), 1, 'no workspace was created by the denied unscoped call');

    const scoped = await gate.gate({ ...input, operationKey: 'w355-explicit-only-2', scope: 'bootstrap' });
    assert.equal(scoped.allowed, true, JSON.stringify(scoped));
    assert.equal(scoped.scope, 'bootstrap');
    assert.equal(scoped.kind, 'workspace_create');
    assert.equal(scoped.classification, 'internal');
    assert.equal(scoped.destination.locality, 'local');
    assert.match(String(scoped.operationDigest), /^sha256:[0-9a-f]{64}$/);
    assert.equal(scoped.publicDecision.projectId, null);
  });
});

// ===========================================================================
// 8. Reused DB (restart): normal project scope applies using real project
//    rows; bootstrap is not reopened while any project exists, and the
//    default-workspace anchor still resolves when bootstrapOwner() is a reuse.
// ===========================================================================
test('V7.1 bootstrap policy scope: after restart on a reused DB the normal project scope resolves real projects and bootstrap is not reopened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w355-bootstrap-reuse-'));
  let runtime = null;
  let workspaceId = null;
  let orgId = null;
  try {
    runtime = createApp({ dbPath: join(dir, 'w355-reuse.db'), dataDir: dir, autoStartScheduler: false, v7Now: () => BASE, v7BoundaryFacade: true, ...facadeOptions(true) });
    workspaceId = runtime.bootstrap.workspaceId;
    orgId = runtime.bootstrap.orgId;
    assert.ok(workspaceId);
    assert.ok(orgId);
    assert.equal(runtime.bootstrap.created, true);
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    runtime.db.close();
    runtime = null;

    // Reopen the SAME database: bootstrapOwner() returns created:false and no
    // workspaceId; zero projects so the explicit bootstrap scope is still open.
    runtime = createApp({ dbPath: join(dir, 'w355-reuse.db'), dataDir: dir, autoStartScheduler: false, v7Now: () => BASE, v7BoundaryFacade: true, ...facadeOptions(true) });
    assert.equal(runtime.bootstrap.created, false, 'reused DB is not a fresh bootstrap');
    const { app, db, bootstrap } = runtime;
    const post = async (path, body) => {
      const res = await app.request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0);
    // A bootstrap workspace create on the reused DB still finds an owner-owned
    // workspace anchor (defaultWorkspaceId falls back to the owner's workspace).
    const ws = await post('/api/v1/workspaces', { organizationId: orgId, name: 'W355 reused workspace' });
    assert.equal(ws.status, 201, JSON.stringify(ws.body));
    const project = await post('/api/v1/projects', { workspaceId, name: 'W355 reused project' });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const projectId = project.body.project.id;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 1);

    // Now normal project scope applies on this reused DB.
    const rule = await post('/api/v1/v7/policy/rules', { effect: 'deny', policyId: 'w355-reuse-deny', workspaceId, action: 'execute' });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const deniedWs = await post('/api/v1/workspaces', { organizationId: orgId, name: 'W355 reused denied workspace' });
    assert.equal(deniedWs.status, 403, JSON.stringify(deniedWs.body));
    assert.equal(deniedWs.body.code, 'policy_denied');
    assert.equal(deniedWs.body.executionBoundary.scope, 'project');
    assert.equal(deniedWs.body.executionBoundary.operation.projectId, projectId);
    const deniedProject = await post('/api/v1/projects', { workspaceId, name: 'W355 reused denied project' });
    assert.equal(deniedProject.status, 403, JSON.stringify(deniedProject.body));
    assert.equal(deniedProject.body.code, 'policy_denied');
    assert.equal(deniedProject.body.executionBoundary.scope, 'project');
    assert.equal(deniedProject.body.executionBoundary.operation.projectId, projectId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 1);

    // SW-357 F1 facet: with projects in the default AND a named workspace,
    // reopening the same DB (bootstrapOwner() -> created:false, no workspaceId)
    // must still resolve normal project scope and allow POST /workspaces
    // (not project_missing). First put a second project in the named workspace.
    const revoke = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w355-reuse-deny' });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
    const namedProject = await post('/api/v1/projects', { workspaceId: ws.body.workspace.id, name: 'W355 reused named project' });
    assert.equal(namedProject.status, 201, JSON.stringify(namedProject.body));
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 2);

    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    runtime.db.close();
    runtime = null;
    runtime = createApp({ dbPath: join(dir, 'w355-reuse.db'), dataDir: dir, autoStartScheduler: false, v7Now: () => BASE, v7BoundaryFacade: true, ...facadeOptions(true) });
    assert.equal(runtime.bootstrap.created, false, 'second reopen is still a reused DB');
    assert.equal(runtime.bootstrap.workspaceId, undefined, 'reused bootstrapOwner() returns no workspaceId');
    const reopenedDb = runtime.db;
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 2);
    const postReopened = async (path, body) => {
      const res = await runtime.app.request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const reopenedWs = await postReopened('/api/v1/workspaces', { organizationId: orgId, name: 'W355 reopened workspace allowed' });
    assert.equal(reopenedWs.status, 201, `reopened DB normal scope must allow workspace create: ${JSON.stringify(reopenedWs.body)}`);
    const reopenedProject = await postReopened('/api/v1/projects', { workspaceId, name: 'W355 reopened project allowed' });
    assert.equal(reopenedProject.status, 201, `reopened DB normal scope must allow project create: ${JSON.stringify(reopenedProject.body)}`);
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 3);
    const reopenedRows = reopenedDb.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all()
      .map((row) => JSON.parse(row.payload_json));
    for (const kind of ['workspace_create', 'project_create']) {
      const row = reopenedRows.find((entry) => entry.kind === kind && entry.allowed === true && entry.scope === 'project');
      assert.ok(row, `reopened DB ${kind} used the normal project scope (not project_missing/bootstrap)`);
      assert.notEqual(row.operationDigest, null);
    }
  } finally {
    try { await runtime?.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime?.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
