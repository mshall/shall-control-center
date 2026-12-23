// V7.1 P0-03 W374-F2 + W374-O3 — permission-admin safety actions and injected clock.
//
// F2: an active workspace `action: 'execute'` deny rule must NOT block the
// safety-reducing permission-administration actions. Grant revoke, revoke-all
// and manual-proposal reject still succeed (the gate decision is still
// evaluated/audited; its deny simply does not block). Grant creation and the
// approve/execute direction stay gated. Auth and ownership are unchanged:
// signed-out is 401, a verified non-owner is 403/404, and nothing is changed.
//
// O3: app.js constructs PermissionService with the injected app clock
// (v7NowFn), so a 60s V6 grant and a 1h manual proposal expire at the exact
// injected-clock boundary, not on the wall clock.
//
// Every test uses a fresh temp SQLite FILE through all 68 migrations, a temp
// dataDir, the gated loopback test IdP (verified owner + verified non-owner),
// a fixed injected clock, a fake local model/agent and the real HTTP routes.
// No real provider, network, model, owner data or secret is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS,
  isSafetyReducingPermissionAdmin,
  proposalDecisionRequiresSinkGate,
} from '../src/v7PermissionAdminWiring.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const CLIENT_ID = '1234567890-w513admin.apps.googleusercontent.com';
const CLIENT_SECRET = 'w513-admin-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43513/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5131', email: 'w513-owner@example.invalid', email_verified: true,
  name: 'W513 Owner', picture: 'https://example.invalid/w513-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-5132', email: 'w513-second@example.invalid', email_verified: true,
  name: 'W513 Second', picture: 'https://example.invalid/w513-second.png',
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

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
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
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, 'test IdP authorize');
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, 'auth callback');
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w513-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w513-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w513-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w513_second', ?, 'W513 Second Org')").run(owner.tenant_id);
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES ('u_w513_second', ?, 'w513-second@example.invalid', 'W513 Second', 'org_owner', 'active')`).run(owner.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w513_second', 'u_w513_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w513_second', 'o_w513_second', 'W513 Second Workspace')").run();
  return { userId: 'u_w513_second', workspaceId: 'w_w513_second' };
}

function fixedEstimate(estimatedMaxMinor) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w513-test',
  });
}

/** Temp SQLite (68 migrations) + temp dataDir + loopback IdP owner/non-owner +
 *  fixed clock + fake local model/agent. `facade` toggles the ONE execution
 *  boundary facade; every other input is identical for ON and OFF. */
async function withPermissionAdminHarness({ facade }, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w513-admin-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'w513-admin.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7BoundaryFacade: facade === true,
        v7PromptCostEstimator: fixedEstimate(60),
        v7EgressRegion: 'test-region',
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        codingModelCall: async (args) => (args.chat ? 'W513 LOCAL MODEL SYNTHETIC ANSWER' : '{}'),
        codingAgent: {
          async run(input) {
            return {
              status: 'verified', summary: 'W513 fake local coding agent verified', changedFiles: [],
              verification: { passed: true, command: ['node', '--test'], exitCode: 0 },
              iterations: 1, toolCalls: 0, changed: false, gitRev: 'w513fixture', branch: 'main',
              directory: input.directory, diffHash: '1'.repeat(64), diffExcerpt: '', events: [],
            };
          },
        },
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68, 'all 68 migrations on the temp SQLite file');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const workspaceId = bootstrap.workspaceId;

        const api = async (method, path, body, cookie = owner.cookie) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => api('GET', path, undefined, cookie);
        const post = (path, body, cookie) => api('POST', path, body ?? {}, cookie);
        const createProject = async (name = 'W513 permission admin project') => {
          const res = await post('/api/v1/projects', { workspaceId, name });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId };
        };
        const setBudget = async ({ dailyMinor = 100000, monthlyMinor = 100000 } = {}) => {
          const res = await post('/api/v1/v7/spending/budgets', {
            path: { accountId: bootstrap.owner.id, workspaceId }, dailyMinor, monthlyMinor,
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.budget;
        };
        const createModel = () => {
          db.prepare("INSERT OR REPLACE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w513_local','ollama','w513-local','W513','active')").run();
        };
        const createPrompt = async (projectId, body) => {
          const res = await post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body;
        };
        const boundaryRows = () => db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
          .map((row) => JSON.parse(row.payload_json));
        const permissionEvents = async (projectId) => {
          const res = await get(`/api/v1/permissions/audit?projectId=${projectId}`);
          assert.equal(res.status, 200, JSON.stringify(res.body));
          return res.body.events;
        };

        try {
          return await run({
            runtime, app, db, bootstrap, owner, other, clock, dir, workspaceId,
            api, get, post, createProject, setBudget, createModel, createPrompt,
            boundaryRows, permissionEvents,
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
    });
  } finally {
    await provider.close();
  }
}

// ===========================================================================
// 0. Pure classification: only the three safety-reducing actions are exempt.
// ===========================================================================
test('W513 F2 pure classification: only grant_revoke / revoke_all / proposal_reject are safety-reducing; approve and unknown decisions stay gated', () => {
  assert.deepEqual([...PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS], ['grant_revoke', 'revoke_all', 'proposal_reject']);
  for (const action of PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS) {
    assert.equal(isSafetyReducingPermissionAdmin(action), true, `${action} must be exempt`);
  }
  for (const action of ['grant_create', 'permission_grant_create', 'proposal_decide', 'proposal_approve', 'permission_proposal_decide', '', null, undefined, 'grant_revoke_extra']) {
    assert.equal(isSafetyReducingPermissionAdmin(action), false, `${String(action)} must stay gated`);
  }
  for (const decision of ['reject', 'rejected', undefined, null]) {
    assert.equal(proposalDecisionRequiresSinkGate(decision), false, `decision ${String(decision)} is safety-reducing`);
  }
  for (const decision of ['approve_once', 'approved', 'bogus', '', 0]) {
    assert.equal(proposalDecisionRequiresSinkGate(decision), true, `decision ${String(decision)} stays gated`);
  }
});

// ===========================================================================
// 1. F2, facade ON: the execute-deny workspace rule no longer blocks the
//    safety-reducing permission-admin actions; executing directions stay gated;
//    signed-out / non-owner cannot revoke or reject.
// ===========================================================================
test('W513 F2 facade ON: execute-deny workspace rule no longer blocks owner grant revoke / revoke-all / proposal reject; grant create and approve_once stay gated; unauthenticated and non-owner attempts remain denied', async () => {
  await withPermissionAdminHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'the boundary facade is ON');
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const grantA = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-a', ttlSeconds: 3600 });
    assert.equal(grantA.status, 201, JSON.stringify(grantA.body));
    const grantB = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-b', ttlSeconds: 3600 });
    assert.equal(grantB.status, 201, JSON.stringify(grantB.body));
    const grantC = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-c', ttlSeconds: 3600 });
    assert.equal(grantC.status, 201, JSON.stringify(grantC.body));
    const manualReject = await h.createPrompt(project.id, {
      promptText: 'W513 manual proposal rejected under an execute deny rule.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualReject.status, 'waiting');
    const manualDefaultReject = await h.createPrompt(project.id, {
      promptText: 'W513 manual proposal default-rejected under an execute deny rule.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualDefaultReject.status, 'waiting');
    const manualApprove = await h.createPrompt(project.id, {
      promptText: 'W513 manual proposal whose approve direction remains gated.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualApprove.status, 'waiting');

    const deny = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'execute', policyId: 'w513-f2-deny-execute',
    });
    assert.equal(deny.status, 201, JSON.stringify(deny.body));

    // ---- auth/ownership is NOT weakened by the safety exemption ------------
    const anonRevoke = await h.api('POST', `/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'anon attempt' }, null);
    assert.equal(anonRevoke.status, 401, JSON.stringify(anonRevoke.body));
    const anonRevokeAll = await h.api('POST', '/api/v1/permissions/revoke-all', { projectId: project.id }, null);
    assert.equal(anonRevokeAll.status, 401, JSON.stringify(anonRevokeAll.body));
    const anonReject = await h.api('POST', `/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject' }, null);
    assert.equal(anonReject.status, 401, JSON.stringify(anonReject.body));

    const otherRevoke = await h.post(`/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'non-owner attempt' }, h.other.cookie);
    assert.equal(otherRevoke.status, 403, JSON.stringify(otherRevoke.body));
    const otherRevokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id }, h.other.cookie);
    assert.equal(otherRevokeAll.status, 403, JSON.stringify(otherRevokeAll.body));
    const otherReject = await h.post(`/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject' }, h.other.cookie);
    assert.equal(otherReject.status, 404, JSON.stringify(otherReject.body));

    const afterDenied = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(afterDenied.status, 200);
    assert.equal(afterDenied.body.activeGrants.length, 3, 'unauthenticated/non-owner attempts changed no grant');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manualReject.proposalId}`)).body.state, 'pending',
      'non-owner/anon attempts changed no proposal');

    // ---- executing directions remain gated ---------------------------------
    const deniedCreate = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-denied', ttlSeconds: 3600 });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, 3, 'a denied grant create writes no grant row');
    const deniedApprove = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(deniedApprove.status, 403, JSON.stringify(deniedApprove.body));
    assert.equal(deniedApprove.body.code, 'policy_denied');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manualApprove.proposalId}`)).body.state, 'pending');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manualApprove.id).status, 'waiting');
    const unknownDecision = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_please' });
    assert.equal(unknownDecision.status, 403, JSON.stringify(unknownDecision.body), 'unknown decisions stay gated');
    assert.equal(unknownDecision.body.code, 'policy_denied');

    // ---- safety-reducing administration is NOT blocked ---------------------
    const revokeOne = await h.post(`/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'w513 f2 safety revoke' });
    assert.equal(revokeOne.status, 200, JSON.stringify(revokeOne.body));
    assert.equal(revokeOne.body.status, 'revoked');
    assert.ok(revokeOne.body.revokedAt, 'the grant is actually revoked');
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w513 f2 safety revoke all' });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.equal(revokeAll.body.revoked, 2, 'both remaining active grants are revoked');
    const reject = await h.post(`/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject', note: 'w513 f2 safety reject' });
    assert.equal(reject.status, 200, JSON.stringify(reject.body));
    assert.equal(reject.body.proposal.state, 'rejected');
    assert.equal(reject.body.promptStatus, 'cancelled');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manualReject.id).status, 'cancelled');
    const defaultReject = await h.post(`/api/v1/permission-proposals/${manualDefaultReject.proposalId}/decide`, {});
    assert.equal(defaultReject.status, 200, JSON.stringify(defaultReject.body));
    assert.equal(defaultReject.body.proposal.state, 'rejected', 'the route default decision is reject and is safety-reducing');
    assert.equal(defaultReject.body.promptStatus, 'cancelled');

    const status = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(status.status, 200);
    assert.deepEqual(status.body.activeGrants, [], 'no active V6 grant remains after the safety revokes');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manualApprove.proposalId}`)).body.state, 'pending',
      'the gated approve direction still did not happen');

    const events = await h.permissionEvents(project.id);
    assert.ok(events.some((event) => event.eventType === 'grant_revoked' && event.grantId === grantA.body.id), 'grant_revoked event recorded');
    assert.ok(events.some((event) => event.eventType === 'manual_proposal_rejected'), 'manual_proposal_rejected event recorded');

    // The gate was still evaluated and audited for the three kinds, but its
    // deny did not block (W374-F2). Grant create + approve denials stay in the
    // boundary audit.
    const rows = h.boundaryRows();
    for (const kind of ['permission_grant_revoke', 'permission_revoke_all', 'permission_proposal_decide']) {
      assert.ok(rows.some((row) => row.kind === kind && row.allowed === false && row.code === 'policy_denied'),
        `expected the non-blocking gate deny audit row for ${kind}`);
    }
    assert.ok(rows.some((row) => row.kind === 'permission_grant_create' && row.allowed === false && row.code === 'policy_denied'));

    // ---- owner control: lifting the execute-deny rule restores the gate ----
    const lift = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w513-f2-deny-execute' });
    assert.equal(lift.status, 200, JSON.stringify(lift.body));
    const createdAfterLift = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-lift', ttlSeconds: 3600 });
    assert.equal(createdAfterLift.status, 201, JSON.stringify(createdAfterLift.body));
    const approvedAfterLift = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approvedAfterLift.status, 200, JSON.stringify(approvedAfterLift.body));
    assert.equal(approvedAfterLift.body.proposal.state, 'approved');
    assert.equal(approvedAfterLift.body.promptStatus, 'queued');
  });
});

// ===========================================================================
// 2. O3, facade ON: PermissionService expires grants and manual proposals on
//    the injected v7Now clock (exact boundary), not on the wall clock.
// ===========================================================================
test('W513 O3 facade ON: the 60s V6 grant and 1h manual proposal expire at the exact injected-v7Now boundary (created/expires timestamps use the injected clock)', async () => {
  await withPermissionAdminHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-clock', ttlSeconds: 60 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    assert.equal(grant.body.createdAt, iso(BASE), 'grant createdAt uses the injected clock');
    assert.equal(grant.body.expiresAt, iso(BASE + 60_000), 'grant TTL is 60s from the injected clock');
    const manual = await h.createPrompt(project.id, {
      promptText: 'W513 clock-fixed manual proposal with a one hour TTL.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    const pending = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(pending.status, 200);
    assert.equal(pending.body.state, 'pending');
    assert.equal(pending.body.createdAt, iso(BASE), 'proposal createdAt uses the injected clock');
    assert.equal(pending.body.expiresAt, iso(BASE + 3_600_000), 'proposal TTL is 1h from the injected clock');

    // 1ms before the grant TTL: still active/pending.
    h.clock.now = BASE + 59_999;
    const before = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(before.status, 200);
    assert.ok(before.body.activeGrants.some((g) => g.id === grant.body.id && g.status === 'active'), 'the grant is active before its TTL boundary');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending');

    // At the exact 60s boundary: the grant expires, the 1h proposal is still pending.
    h.clock.now = BASE + 60_000;
    const atGrantBoundary = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(atGrantBoundary.status, 200);
    assert.equal(atGrantBoundary.body.activeGrants.some((g) => g.id === grant.body.id), false,
      'the 60s grant expires at the exact injected-clock boundary');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending');

    // At the exact 1h boundary: the manual proposal expires and cannot be approved.
    h.clock.now = BASE + 3_600_000;
    const atProposalBoundary = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(atProposalBoundary.status, 200);
    assert.equal(atProposalBoundary.body.state, 'expired', 'the 1h manual proposal expires at the exact injected-clock boundary');
    const approveExpired = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approveExpired.status, 400, JSON.stringify(approveExpired.body));
    assert.match(String(approveExpired.body.error), /expired/i);
  });
});

// ===========================================================================
// 3. OFF unchanged: without the boundary facade the same permission-admin
//    flows work and no v7.boundary.sink audit row / boundary state is written.
// ===========================================================================
test('W513 facade OFF: permission grant create/revoke, revoke-all, approve_once and reject work unchanged and write zero boundary sink audit rows', async () => {
  await withPermissionAdminHarness({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'the boundary facade is OFF');
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-off', ttlSeconds: 3600 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    const manualApprove = await h.createPrompt(project.id, {
      promptText: 'W513 OFF manual proposal approved once.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualApprove.status, 'waiting');
    const approved = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.proposal.state, 'approved');
    assert.equal(approved.body.promptStatus, 'queued');

    const manualReject = await h.createPrompt(project.id, {
      promptText: 'W513 OFF manual proposal rejected.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualReject.status, 'waiting');
    const rejected = await h.post(`/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.proposal.state, 'rejected');
    assert.equal(rejected.body.promptStatus, 'cancelled');

    const revoked = await h.post(`/api/v1/permissions/grants/${grant.body.id}/revoke`, { reason: 'w513 OFF revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.status, 'revoked');
    const grant2 = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w513-off-2', ttlSeconds: 3600 });
    assert.equal(grant2.status, 201, JSON.stringify(grant2.body));
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.equal(revokeAll.body.revoked, 1);

    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c, 0,
      'no v7.boundary.sink audit row is written when the facade is OFF');
    assert.equal(h.boundaryRows().length, 0);
  });
});
