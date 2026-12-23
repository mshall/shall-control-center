// V7.1 P0-03 W374-F2 + W374-O3 — INDEPENDENT validation (SW-523 / P0-05 / R05).
//
// This file is VALIDATION ONLY: no product source edits. It re-derives the
// W374-F2 / W374-O3 contract from the route source and a fresh real runtime
// instead of trusting the SW-513 fixtures.
//
// F2: with the ONE boundary facade ON and a workspace `action:'execute'` deny
// rule active, an owner's safety-reducing permission administration — grant
// revoke, revoke-all and manual-proposal reject (`reject`, `rejected`, missing
// decision, `decision:null`) — must still take effect (HTTP 200 + persisted
// state). Grant creation and proposal approval (`approve_once`, `approved`,
// unknown decisions) stay 403 `policy_denied` with no effect. Signed-out is
// 401 and a verified non-owner is 403/404 with no state change and no boundary
// audit row. The gate is still evaluated for the exempted kinds: its audit row
// stays `allowed:false / decision:'deny' / code:'policy_denied'` while the HTTP
// route succeeds, so the audit row records the gate decision, not the outcome.
// The effective outcome is independently recorded by `permission_events`
// (`grant_revoked`, `manual_proposal_rejected`). This semantics is checked
// explicitly, not assumed.
//
// O3: PermissionService runs on the injected v7Now clock. Because the injected
// BASE is far before the real wall clock, any Date.now() fallback would
// mis-expire both the 60s grant and the 1h proposal immediately; the validation
// asserts they are active/pending at BASE, stay active/pending at BASE+59,999,
// and expire exactly at BASE+60,000 / BASE+3,600,000. revokedAt / decidedAt /
// event timestamps also come from the injected clock, not Date.now().
//
// OFF: with the facade OFF the same flows (even with an execute-deny rule when
// the policy flag is on) are unchanged and write ZERO v7.boundary.sink rows.
//
// Every runtime test uses a fresh temp SQLite FILE through all migrations, a
// temp dataDir, the gated loopback test IdP (verified owner + verified
// non-owner), a fixed injected clock, a fake local model/agent and the real
// HTTP routes. No real provider, network, model, owner data or secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

const CLIENT_ID = '1234567890-w523admin.apps.googleusercontent.com';
const CLIENT_SECRET = 'w523-admin-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43523/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5231', email: 'w523-owner@example.invalid', email_verified: true,
  name: 'W523 Owner', picture: 'https://example.invalid/w523-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-5232', email: 'w523-second@example.invalid', email_verified: true,
  name: 'W523 Second', picture: 'https://example.invalid/w523-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w523-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w523-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w523-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w523_second', ?, 'W523 Second Org')").run(owner.tenant_id);
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES ('u_w523_second', ?, 'w523-second@example.invalid', 'W523 Second', 'org_owner', 'active')`).run(owner.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w523_second', 'u_w523_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w523_second', 'o_w523_second', 'W523 Second Workspace')").run();
  return { userId: 'u_w523_second', workspaceId: 'w_w523_second' };
}

function fixedEstimate(estimatedMaxMinor) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w523-test',
  });
}

/** Fresh temp SQLite (all 67 migrations) + temp dataDir + loopback IdP
 *  owner/non-owner + fixed clock + fake local model/agent. `facade` toggles the
 *  ONE execution boundary facade; `executionPolicy` toggles the unified policy
 *  runtime independently (used only for the facade-OFF negative control). */
async function withPermissionAdminHarness({ facade, executionPolicy = false }, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w523-admin-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'w523-admin.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7BoundaryFacade: facade === true,
        v7ExecutionPolicy: executionPolicy === true,
        v7PromptCostEstimator: fixedEstimate(60),
        v7EgressRegion: 'test-region',
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        codingModelCall: async (args) => (args.chat ? 'W523 LOCAL MODEL SYNTHETIC ANSWER' : '{}'),
        codingAgent: {
          async run(input) {
            return {
              status: 'verified', summary: 'W523 fake local coding agent verified', changedFiles: [],
              verification: { passed: true, command: ['node', '--test'], exitCode: 0 },
              iterations: 1, toolCalls: 0, changed: false, gitRev: 'w523fixture', branch: 'main',
              directory: input.directory, diffHash: '1'.repeat(64), diffExcerpt: '', events: [],
            };
          },
        },
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67, 'all 67 migrations on the temp SQLite file');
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
        const createProject = async (name = 'W523 permission admin validation project') => {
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
          db.prepare("INSERT OR REPLACE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w523_local','ollama','w523-local','W523','active')").run();
        };
        const createPrompt = async (projectId, body) => {
          const res = await post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body;
        };
        const boundaryRows = () => db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all()
          .map((row) => JSON.parse(row.payload_json));
        const permissionEvents = async (projectId) => {
          const res = await get(`/api/v1/permissions/audit?projectId=${projectId}`);
          assert.equal(res.status, 200, JSON.stringify(res.body));
          return res.body.events;
        };

        try {
          return await run({
            runtime, app, db, bootstrap, owner, other, clock, dir, workspaceId,
            api, get, post, request: (method, path, options) => requestWithCookie(app, method, path, options),
            createProject, setBudget, createModel, createPrompt,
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
// 0. Static contract + pure classification (no runtime/temp files needed).
// ===========================================================================
test('W523 validation: static contract pins the injected clock at the one PermissionService construction and the decide-route safety decision; pure classification is tight', () => {
  assert.deepEqual([...PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS],
    ['grant_revoke', 'revoke_all', 'proposal_reject']);
  for (const action of PERMISSION_ADMIN_SAFETY_REDUCING_ACTIONS) {
    assert.equal(isSafetyReducingPermissionAdmin(action), true, `${action} must be safety-reducing`);
  }
  for (const action of ['grant_create', 'proposal_decide', 'proposal_approve', 'grant_revoke_extra', '', null, undefined]) {
    assert.equal(isSafetyReducingPermissionAdmin(action), false, `${String(action)} must stay gated`);
  }
  for (const decision of ['reject', 'rejected', undefined, null]) {
    assert.equal(proposalDecisionRequiresSinkGate(decision), false, `decision ${String(decision)} is the safety-reducing direction`);
  }
  for (const decision of ['approve_once', 'approved', 'bogus', '', 0]) {
    assert.equal(proposalDecisionRequiresSinkGate(decision), true, `decision ${String(decision)} stays gated`);
  }

  const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ proposalDecisionRequiresSinkGate \} from '\.\/v7PermissionAdminWiring\.js';/);
  const clockDeclaration = "const v7NowFn = typeof v7Now === 'function' ? v7Now : () => Date.now();";
  const permissionConstruction = "const permissions = new PermissionService(db, { now: () => new Date(v7NowFn()) });";
  const clockAt = source.indexOf(clockDeclaration);
  const permissionsAt = source.indexOf(permissionConstruction);
  assert.ok(clockAt > 0, 'the injected-clock declaration exists');
  assert.ok(permissionsAt > clockAt, 'v7NowFn is declared BEFORE PermissionService is constructed');
  assert.equal((source.match(/const v7NowFn =/g) ?? []).length, 1, 'exactly one v7NowFn declaration');
  assert.equal((source.match(/new PermissionService\(/g) ?? []).length, 1, 'exactly one PermissionService construction');

  const grantCreateRoute = source.slice(
    source.indexOf("app.post('/api/v1/permissions/grants',"),
    source.indexOf("app.post('/api/v1/permissions/grants/:id/revoke',"));
  assert.match(grantCreateRoute, /if \(!gate\.allowed\) return v7SinkBlocked\(c, gate\);/,
    'grant creation keeps the unconditional execute gate');

  const revokeRoute = source.slice(
    source.indexOf("app.post('/api/v1/permissions/grants/:id/revoke',"),
    source.indexOf("app.post('/api/v1/permissions/revoke-all',"));
  assert.match(revokeRoute, /permission_grant_revoke/);
  assert.doesNotMatch(revokeRoute, /return v7SinkBlocked\(/, 'grant revoke keeps the gate call but never blocks on it');

  const revokeAllRoute = source.slice(
    source.indexOf("app.post('/api/v1/permissions/revoke-all',"),
    source.indexOf("app.get('/api/v1/permissions/audit',"));
  assert.match(revokeAllRoute, /permission_revoke_all/);
  assert.doesNotMatch(revokeAllRoute, /return v7SinkBlocked\(/, 'revoke-all keeps the gate call but never blocks on it');

  const decideRoute = source.slice(
    source.indexOf("app.post('/api/v1/permission-proposals/:id/decide',"),
    source.indexOf('// --- V6.0 Game Studio foundation'));
  assert.ok(decideRoute.includes('if (!gate.allowed && proposalDecisionRequiresSinkGate(body.decision)) return v7SinkBlocked(c, gate);'),
    'the decide route blocks only when the classification says the decision still requires the execute gate');
  assert.equal((decideRoute.match(/return v7SinkBlocked\(/g) ?? []).length, 1,
    'the decide route has exactly one gate-block return');
  assert.match(decideRoute, /permission_proposal_decide/);
});

// ===========================================================================
// 1. F2, facade ON: full owner / non-owner / signed-out matrix + honest
//    boundary-audit semantics + owner control after lifting the deny rule.
// ===========================================================================
test('W523 F2 facade ON: execute-deny never blocks grant revoke, revoke-all or proposal reject (reject/rejected/default/null) and state really changes; create/approve stay 403; anon/non-owner change nothing; deny audit stays allowed:false; lifting the rule restores the gate', async () => {
  await withPermissionAdminHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'the boundary facade is ON');
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const boundary = () => h.boundaryRows();
    const activeGrantIds = () => h.db.prepare('SELECT id FROM permission_grants WHERE revoked_at IS NULL ORDER BY id').all().map((r) => r.id);
    const promptStatus = (id) => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id).status;
    const proposalRow = (id) => h.db.prepare('SELECT state, decided_at, decision_note FROM permission_proposals WHERE id = ?').get(id);
    const grantRow = (id) => h.db.prepare('SELECT revoked_at, revoked_reason FROM permission_grants WHERE id = ?').get(id);

    // ---- authoritative pre deny-rule controls: the same gate ALLOWS ---------
    const preControlGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-pre-control', ttlSeconds: 3600 });
    assert.equal(preControlGrant.status, 201, JSON.stringify(preControlGrant.body));
    const preRevoke = await h.post(`/api/v1/permissions/grants/${preControlGrant.body.id}/revoke`, { reason: 'w523 allow control' });
    assert.equal(preRevoke.status, 200, JSON.stringify(preRevoke.body));
    assert.equal(preRevoke.body.status, 'revoked');
    assert.ok(boundary().some((row) => row.kind === 'permission_grant_revoke' && row.allowed === true && row.decision === 'allow'),
      'pre-rule revoke has an allowed:true boundary audit row (positive control)');

    const preControlProposal = await h.createPrompt(project.id, {
      promptText: 'W523 pre-deny control manual proposal rejected before the rule.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(preControlProposal.status, 'waiting');
    const preReject = await h.post(`/api/v1/permission-proposals/${preControlProposal.proposalId}/decide`, { decision: 'reject' });
    assert.equal(preReject.status, 200, JSON.stringify(preReject.body));
    assert.equal(preReject.body.proposal.state, 'rejected');
    assert.ok(boundary().some((row) => row.kind === 'permission_proposal_decide' && row.allowed === true && row.decision === 'allow'),
      'pre-rule reject has an allowed:true boundary audit row (positive control)');

    // ---- seed the permission-admin state under test --------------------------
    const grantA = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-a', ttlSeconds: 3600 });
    assert.equal(grantA.status, 201, JSON.stringify(grantA.body));
    const grantB = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-b', ttlSeconds: 3600 });
    assert.equal(grantB.status, 201, JSON.stringify(grantB.body));
    const grantC = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-c', ttlSeconds: 3600 });
    assert.equal(grantC.status, 201, JSON.stringify(grantC.body));

    const manualReject = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal explicit reject under execute deny.', mode: 'execute', permissionMode: 'manual',
    });
    const manualRejectedWord = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal rejected-variant under execute deny.', mode: 'execute', permissionMode: 'manual',
    });
    const manualDefaultMissing = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal missing-decision default reject under execute deny.', mode: 'execute', permissionMode: 'manual',
    });
    const manualDefaultNull = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal null-decision default reject under execute deny.', mode: 'execute', permissionMode: 'manual',
    });
    const manualApprove = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal whose approve direction stays gated.', mode: 'execute', permissionMode: 'manual',
    });
    const manualNoBody = await h.createPrompt(project.id, {
      promptText: 'W523 manual proposal with no request body (default reject).', mode: 'execute', permissionMode: 'manual',
    });
    for (const manual of [manualReject, manualRejectedWord, manualDefaultMissing, manualDefaultNull, manualApprove, manualNoBody]) {
      assert.equal(manual.status, 'waiting');
    }

    const deny = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'execute', policyId: 'w523-f2-deny-execute',
    });
    assert.equal(deny.status, 201, JSON.stringify(deny.body));

    const rowCount = boundary().length;
    const grantCount = h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c;
    const eventCount = h.db.prepare('SELECT COUNT(*) AS c FROM permission_events').get().c;
    const grantsBefore = activeGrantIds();
    assert.equal(grantsBefore.length, 3, 'three active seeded grants');
    const pendingProposals = [manualReject, manualRejectedWord, manualDefaultMissing, manualDefaultNull, manualApprove, manualNoBody];
    for (const manual of pendingProposals) {
      assert.equal(proposalRow(manual.proposalId).state, 'pending');
      assert.equal(promptStatus(manual.id), 'waiting');
    }

    // ---- signed-out (no cookie) is 401 and changes nothing ------------------
    const anonRevoke = await h.api('POST', `/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'anon' }, null);
    assert.equal(anonRevoke.status, 401, JSON.stringify(anonRevoke.body));
    assert.equal(anonRevoke.body.code, 'auth/not-signed-in');
    const anonRevokeAll = await h.api('POST', '/api/v1/permissions/revoke-all', { projectId: project.id }, null);
    assert.equal(anonRevokeAll.status, 401, JSON.stringify(anonRevokeAll.body));
    const anonReject = await h.api('POST', `/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject' }, null);
    assert.equal(anonReject.status, 401, JSON.stringify(anonReject.body));

    // ---- verified non-owner is 403 on grants / 404 on another user's proposal -
    const otherRevoke = await h.post(`/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'non-owner' }, h.other.cookie);
    assert.equal(otherRevoke.status, 403, JSON.stringify(otherRevoke.body));
    assert.equal(otherRevoke.body.code, 'authz/route-not-wired');
    const otherRevokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id }, h.other.cookie);
    assert.equal(otherRevokeAll.status, 403, JSON.stringify(otherRevokeAll.body));
    const otherReject = await h.post(`/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'reject' }, h.other.cookie);
    assert.equal(otherReject.status, 404, JSON.stringify(otherReject.body));
    assert.equal(otherReject.body.code, 'authz/not-found');

    assert.equal(boundary().length, rowCount, 'rejected principals never reach the owner gate: no boundary audit rows added');
    assert.deepEqual(activeGrantIds(), grantsBefore, 'anon/non-owner changed no grant');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, grantCount);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_events').get().c, eventCount, 'anon/non-owner wrote no permission event');
    for (const manual of pendingProposals) {
      assert.equal(proposalRow(manual.proposalId).state, 'pending', 'anon/non-owner changed no proposal');
      assert.equal(promptStatus(manual.id), 'waiting', 'anon/non-owner changed no prompt');
    }

    // ---- executing directions stay 403 policy_denied with no effect --------
    const deniedCreate = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-denied', ttlSeconds: 3600 });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, grantCount, 'denied grant create writes no grant row');
    let fresh = boundary().slice(rowCount);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].kind, 'permission_grant_create');
    assert.equal(fresh[0].allowed, false);
    assert.equal(fresh[0].decision, 'deny');
    assert.equal(fresh[0].code, 'policy_denied');
    assert.equal(fresh[0].at, iso(BASE), 'the boundary audit uses the injected clock');

    const rowBase = boundary().length;
    const deniedApprove = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(deniedApprove.status, 403, JSON.stringify(deniedApprove.body));
    assert.equal(deniedApprove.body.code, 'policy_denied');
    const deniedApprovedVariant = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approved' });
    assert.equal(deniedApprovedVariant.status, 403, JSON.stringify(deniedApprovedVariant.body));
    const deniedUnknown = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_please' });
    assert.equal(deniedUnknown.status, 403, JSON.stringify(deniedUnknown.body));
    assert.equal(deniedUnknown.body.code, 'policy_denied');
    assert.equal(apiCountRows(boundary(), rowBase, 'permission_proposal_decide'), 3, 'all three gated decisions wrote a deny row');
    assert.equal(proposalRow(manualApprove.proposalId).state, 'pending', 'denied approve/unknown decisions changed no proposal');
    assert.equal(promptStatus(manualApprove.id), 'waiting', 'denied approve/unknown decisions changed no prompt');

    // ---- safety-reducing administration is NOT blocked -----------------------
    let before = boundary().length;
    const revokeOne = await h.post(`/api/v1/permissions/grants/${grantA.body.id}/revoke`, { reason: 'w523 F2 safety revoke one' });
    assert.equal(revokeOne.status, 200, JSON.stringify(revokeOne.body));
    assert.equal(revokeOne.body.status, 'revoked');
    assert.equal(revokeOne.body.revokedAt, iso(BASE));
    assert.equal(revokeOne.body.revokedReason, 'w523 F2 safety revoke one');
    assert.equal(grantRow(grantA.body.id).revoked_at, iso(BASE), 'the grant row is really revoked in SQLite');
    let added = boundary().slice(before);
    assert.equal(added.length, 1, 'one boundary audit row for the revoke');
    assert.deepEqual({ kind: added[0].kind, allowed: added[0].allowed, decision: added[0].decision, code: added[0].code },
      { kind: 'permission_grant_revoke', allowed: false, decision: 'deny', code: 'policy_denied' },
      'revoke emits allowed:false gate audit even though HTTP 200 and the grant is revoked');

    before = boundary().length;
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w523 F2 safety revoke all' });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.equal(revokeAll.body.revoked, 2, 'both remaining active grants are revoked');
    assert.deepEqual(activeGrantIds(), [], 'no active grant remains after revoke + revoke-all');
    assert.equal(grantRow(grantB.body.id).revoked_at, iso(BASE));
    assert.equal(grantRow(grantC.body.id).revoked_at, iso(BASE));
    added = boundary().slice(before);
    assert.equal(added.length, 1);
    assert.deepEqual({ kind: added[0].kind, allowed: added[0].allowed, decision: added[0].decision, code: added[0].code },
      { kind: 'permission_revoke_all', allowed: false, decision: 'deny', code: 'policy_denied' });

    // explicit reject, rejected variant, default (missing decision / null)
    const rejects = [
      { name: 'explicit reject', manual: manualReject, body: { decision: 'reject', note: 'w523 explicit reject' } },
      { name: 'rejected variant', manual: manualRejectedWord, body: { decision: 'rejected' } },
      { name: 'default reject (missing decision)', manual: manualDefaultMissing, body: {} },
      { name: 'default reject (null decision)', manual: manualDefaultNull, body: { decision: null } },
    ];
    for (const { name, manual, body } of rejects) {
      before = boundary().length;
      const res = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, body);
      assert.equal(res.status, 200, `${name}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.proposal.state, 'rejected', `${name}: HTTP body says rejected`);
      assert.equal(res.body.promptStatus, 'cancelled', `${name}: prompt is cancelled`);
      assert.equal(proposalRow(manual.proposalId).state, 'rejected', `${name}: SQLite proposal state is really rejected`);
      assert.equal(promptStatus(manual.id), 'cancelled', `${name}: SQLite prompt status is really cancelled`);
      if (body.note) assert.equal(proposalRow(manual.proposalId).decision_note, body.note);
      added = boundary().slice(before);
      assert.equal(added.length, 1, `${name}: one boundary audit row`);
      assert.deepEqual({ kind: added[0].kind, allowed: added[0].allowed, decision: added[0].decision, code: added[0].code },
        { kind: 'permission_proposal_decide', allowed: false, decision: 'deny', code: 'policy_denied' },
        `${name}: gate deny row stays allowed:false with HTTP success`);
    }

    // A completely absent request body is the route's default-reject too.
    before = boundary().length;
    const noBodyRes = await h.request('POST', `/api/v1/permission-proposals/${manualNoBody.proposalId}/decide`, { cookie: h.owner.cookie });
    let noBodyJson = null;
    try { noBodyJson = await noBodyRes.clone().json(); } catch { /* non-JSON */ }
    assert.equal(noBodyRes.status, 200, JSON.stringify(noBodyJson));
    assert.equal(noBodyJson.proposal.state, 'rejected');
    assert.equal(proposalRow(manualNoBody.proposalId).state, 'rejected');
    assert.equal(promptStatus(manualNoBody.id), 'cancelled');
    added = boundary().slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].kind, 'permission_proposal_decide');
    assert.equal(added[0].allowed, false);

    // ---- the effective effect is separately recorded by permission_events ----
    const events = await h.permissionEvents(project.id);
    for (const manual of [...rejects.map((r) => r.manual), manualNoBody]) {
      assert.ok(events.some((event) => event.eventType === 'manual_proposal_rejected' && event.detail?.proposalId === manual.proposalId),
        `manual_proposal_rejected recorded for ${manual.proposalId}`);
    }
    for (const grantId of [grantA.body.id, grantB.body.id, grantC.body.id]) {
      assert.ok(events.some((event) => event.eventType === 'grant_revoked' && event.grantId === grantId),
        `grant_revoked recorded for ${grantId}`);
    }
    assert.ok(events.length > 0 && events.every((event) => event.createdAt === iso(BASE)),
      'every permission event timestamp is the injected clock instant');

    // ---- count the honest-by-design non-blocking deny rows -------------------
    const rows = boundary();
    const denyRows = (kind) => rows.filter((row) => row.kind === kind && row.allowed === false);
    assert.equal(denyRows('permission_grant_revoke').length, 1);
    assert.equal(denyRows('permission_revoke_all').length, 1);
    assert.equal(denyRows('permission_grant_create').length, 1);
    // 3 gated decisions (approve_once / approved / unknown) + 5 successful
    // reject directions (reject, rejected, {}, {decision:null}, no body) = 8.
    assert.equal(denyRows('permission_proposal_decide').length, 8);
    for (const row of rows.filter((entry) => entry.allowed === false)) {
      assert.equal(row.decision, 'deny');
      assert.equal(row.code, 'policy_denied');
      assert.equal(row.at, iso(BASE));
      assert.equal(row.scope, 'project');
    }
    assert.equal(activeGrantIds().length, 0);
    assert.equal(proposalRow(manualApprove.proposalId).state, 'pending',
      'the gated approve direction still did not happen');
    assert.equal(promptStatus(manualApprove.id), 'waiting');

    // ---- owner control: lifting the execute-deny rule restores the gate ------
    const lift = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w523-f2-deny-execute' });
    assert.equal(lift.status, 200, JSON.stringify(lift.body));
    before = boundary().length;
    const createdAfterLift = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-lift', ttlSeconds: 3600 });
    assert.equal(createdAfterLift.status, 201, JSON.stringify(createdAfterLift.body));
    added = boundary().slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].kind, 'permission_grant_create');
    assert.equal(added[0].allowed, true, 'grant creation is allowed again after the deny rule is lifted');
    assert.equal(added[0].decision, 'allow');
    assert.deepEqual(activeGrantIds(), [createdAfterLift.body.id]);

    before = boundary().length;
    const approvedAfterLift = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approvedAfterLift.status, 200, JSON.stringify(approvedAfterLift.body));
    assert.equal(approvedAfterLift.body.proposal.state, 'approved');
    assert.equal(approvedAfterLift.body.promptStatus, 'queued');
    added = boundary().slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].kind, 'permission_proposal_decide');
    assert.equal(added[0].allowed, true, 'approve_once is allowed again after the deny rule is lifted');
    assert.equal(added[0].decision, 'allow');
  });
});

function apiCountRows(rows, from, kind) {
  return rows.slice(from).filter((row) => row.kind === kind).length;
}

// ===========================================================================
// 2. O3, facade ON: injected clock exact boundaries, no Date.now fallback.
// ===========================================================================
test('W523 O3 facade ON: the 60s grant and 1h proposal follow the injected clock exactly (BASE active; +59,999 active/pending; +60,000 grant expired; +3,599,999 proposal pending; +3,600,000 expired) and revokedAt/decidedAt/events never fall back to Date.now', async () => {
  await withPermissionAdminHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'the boundary facade is ON');
    assert.ok(Date.now() > BASE + 3_600_000,
      'guard: the real wall clock is after the injected BASE, so any Date.now() fallback would mis-expire the fixtures');
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const g60 = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-60s', ttlSeconds: 60 });
    assert.equal(g60.status, 201, JSON.stringify(g60.body));
    assert.equal(g60.body.createdAt, iso(BASE), 'grant createdAt is the injected instant');
    assert.equal(g60.body.expiresAt, iso(BASE + 60_000), '60s grant expiry is exactly injected BASE + 60s');
    assert.equal(g60.body.status, 'active', 'the 60s grant is active at injected BASE (a Date.now fallback would already have expired it)');
    const gLong = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-long', ttlSeconds: 3600 });
    assert.equal(gLong.status, 201, JSON.stringify(gLong.body));
    assert.equal(gLong.body.expiresAt, iso(BASE + 3_600_000));
    assert.equal(gLong.body.status, 'active');

    const manual = await h.createPrompt(project.id, {
      promptText: 'W523 injection-bound manual proposal with a one hour TTL.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    const pending = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(pending.status, 200);
    assert.equal(pending.body.state, 'pending', 'the proposal is pending at injected BASE (Date.now fallback would expire it)');
    assert.equal(pending.body.createdAt, iso(BASE));
    assert.equal(pending.body.expiresAt, iso(BASE + 3_600_000), '1h proposal expiry is exactly injected BASE + 1h');

    const manualSecond = await h.createPrompt(project.id, {
      promptText: 'W523 second manual proposal used to check the injected decidedAt clock.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualSecond.status, 'waiting');

    const eventsAtBase = await h.permissionEvents(project.id);
    assert.ok(eventsAtBase.some((event) => event.eventType === 'grant_created' && event.grantId === g60.body.id && event.createdAt === iso(BASE)),
      'grant_created event timestamp is the injected instant');
    assert.ok(eventsAtBase.some((event) => event.eventType === 'manual_proposal_created' && event.detail?.proposalId === manual.proposalId && event.createdAt === iso(BASE)),
      'manual_proposal_created event timestamp is the injected instant');

    // 1ms before the 60s grant boundary: both still live.
    h.clock.now = BASE + 59_999;
    const beforeGrant = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(beforeGrant.status, 200);
    assert.ok(beforeGrant.body.activeGrants.some((grant) => grant.id === g60.body.id && grant.status === 'active'),
      'the 60s grant is active at 59,999ms');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending',
      'the 1h proposal is pending at 59,999ms');

    // Exactly at the 60s grant boundary: expired; 1h proposal still pending.
    h.clock.now = BASE + 60_000;
    const atGrantBoundary = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(atGrantBoundary.status, 200);
    assert.equal(atGrantBoundary.body.activeGrants.some((grant) => grant.id === g60.body.id), false,
      'the 60s grant expires at exactly 60,000ms');
    assert.ok(atGrantBoundary.body.activeGrants.some((grant) => grant.id === gLong.body.id),
      'a 3600s grant is still active at 60,000ms');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending',
      'the 1h proposal is still pending at 60,000ms');

    // revokedAt / decidedAt follow the injected clock too (not the wall clock).
    const revokeAt60 = await h.post(`/api/v1/permissions/grants/${gLong.body.id}/revoke`, { reason: 'w523 clock revoke' });
    assert.equal(revokeAt60.status, 200, JSON.stringify(revokeAt60.body));
    assert.equal(revokeAt60.body.revokedAt, iso(BASE + 60_000), 'revokedAt is the injected clock instant');
    assert.equal(revokeAt60.body.status, 'revoked');
    const rejectAt60 = await h.post(`/api/v1/permission-proposals/${manualSecond.proposalId}/decide`, { decision: 'reject' });
    assert.equal(rejectAt60.status, 200, JSON.stringify(rejectAt60.body));
    assert.equal(rejectAt60.body.proposal.state, 'rejected');
    assert.equal(rejectAt60.body.proposal.decidedAt, iso(BASE + 60_000), 'decidedAt is the injected clock instant');

    const eventsAt60 = await h.permissionEvents(project.id);
    assert.ok(eventsAt60.some((event) => event.eventType === 'grant_revoked' && event.grantId === gLong.body.id && event.createdAt === iso(BASE + 60_000)),
      'grant_revoked event is stamped with the injected clock');
    assert.ok(eventsAt60.some((event) => event.eventType === 'manual_proposal_rejected' && event.detail?.proposalId === manualSecond.proposalId && event.createdAt === iso(BASE + 60_000)),
      'manual_proposal_rejected event is stamped with the injected clock');

    // 1ms before the 1h proposal boundary: still pending; at boundary: expired.
    h.clock.now = BASE + 3_599_999;
    const beforeProposal = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(beforeProposal.status, 200);
    assert.equal(beforeProposal.body.state, 'pending', 'the 1h proposal is pending at 3,599,999ms');

    h.clock.now = BASE + 3_600_000;
    const atProposalBoundary = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(atProposalBoundary.status, 200);
    assert.equal(atProposalBoundary.body.state, 'expired', 'the 1h proposal expires at exactly 3,600,000ms');
    const approveExpired = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approveExpired.status, 400, JSON.stringify(approveExpired.body));
    assert.match(String(approveExpired.body.error), /expired/i);
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'expired');
    assert.equal(h.db.prepare('SELECT state FROM permission_proposals WHERE id = ?').get(manual.proposalId).state, 'pending',
      'the expired proposal was not approved; its stored row is unchanged');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manual.id).status, 'waiting',
      'the expired approve_once attempt did not queue the prompt');

    // Stored expiry columns equal the exact injected instants.
    const storedGrant = h.db.prepare('SELECT created_at, expires_at FROM permission_grants WHERE id = ?').get(g60.body.id);
    assert.equal(storedGrant.created_at, iso(BASE));
    assert.equal(storedGrant.expires_at, iso(BASE + 60_000));
    const storedProposal = h.db.prepare('SELECT created_at, expires_at FROM permission_proposals WHERE id = ?').get(manual.proposalId);
    assert.equal(storedProposal.created_at, iso(BASE));
    assert.equal(storedProposal.expires_at, iso(BASE + 3_600_000));
  });
});

// ===========================================================================
// 3. OFF unchanged: facade OFF, same flows, zero boundary audit rows — even
//    with a persisted execute-deny policy rule present.
// ===========================================================================
test('W523 facade OFF: permission grant create/revoke, revoke-all, approve_once and reject (explicit/default) work unchanged even with an execute-deny rule present and write zero boundary sink audit rows', async () => {
  await withPermissionAdminHarness({ facade: false, executionPolicy: true }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'the boundary facade is OFF');
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-off', ttlSeconds: 3600 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    const manualApprove = await h.createPrompt(project.id, {
      promptText: 'W523 OFF manual proposal approved once.', mode: 'execute', permissionMode: 'manual',
    });
    const manualReject = await h.createPrompt(project.id, {
      promptText: 'W523 OFF manual proposal rejected.', mode: 'execute', permissionMode: 'manual',
    });
    const manualDefault = await h.createPrompt(project.id, {
      promptText: 'W523 OFF manual proposal default-rejected.', mode: 'execute', permissionMode: 'manual',
    });
    for (const manual of [manualApprove, manualReject, manualDefault]) assert.equal(manual.status, 'waiting');

    const deny = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'execute', policyId: 'w523-off-deny-execute',
    });
    assert.equal(deny.status, 201, JSON.stringify(deny.body));

    const approved = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.proposal.state, 'approved');
    assert.equal(approved.body.promptStatus, 'queued');

    const rejected = await h.post(`/api/v1/permission-proposals/${manualReject.proposalId}/decide`, { decision: 'rejected' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.proposal.state, 'rejected');
    assert.equal(rejected.body.promptStatus, 'cancelled');

    const defaultRejected = await h.post(`/api/v1/permission-proposals/${manualDefault.proposalId}/decide`, {});
    assert.equal(defaultRejected.status, 200, JSON.stringify(defaultRejected.body));
    assert.equal(defaultRejected.body.proposal.state, 'rejected');

    const revoked = await h.post(`/api/v1/permissions/grants/${grant.body.id}/revoke`, { reason: 'w523 OFF revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.status, 'revoked');
    const grant2 = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w523-off-2', ttlSeconds: 3600 });
    assert.equal(grant2.status, 201, JSON.stringify(grant2.body));
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.equal(revokeAll.body.revoked, 1);

    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c, 0,
      'no v7.boundary.sink audit row is written when the facade is OFF');
    assert.equal(h.boundaryRows().length, 0);
  });
});
