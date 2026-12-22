// V7 C1 — authenticated approvals inbox: `step`/`criterion` targets through the
// central w58 gate, exact goal-revision binding, digest/expiry/operation
// checks, terminal decisions and the w223 Mission Control / morning report
// integration.
//
// Every runtime below uses a temp SQLite FILE through all 67 migrations, a
// temp dataDir and the gated loopback test identity provider. No real owner
// data, network provider, paid API or approval executor is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { criterionHash } from '../../../packages/shall-product/src/goals.js';

const CLIENT_ID = '1234567890-w228approvals.apps.googleusercontent.com';
const CLIENT_SECRET = 'w228-approvals-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43128/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w228-owner', email: 'w228-owner@example.invalid', email_verified: true,
  name: 'W228 Owner', picture: 'https://example.invalid/w228-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w228-second', email: 'w228-second@example.invalid', email_verified: true,
  name: 'W228 Second', picture: 'https://example.invalid/w228-second.png',
});
const ADMIN_USER = Object.freeze({
  sub: 'google-sub-w228-admin', email: 'w228-admin@example.invalid', email_verified: true,
  name: 'W228 Admin', picture: 'https://example.invalid/w228-admin.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-w228-observer', email: 'w228-observer@example.invalid', email_verified: true,
  name: 'W228 Observer', picture: 'https://example.invalid/w228-observer.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-w228-third', email: 'w228-third@example.invalid', email_verified: true,
  name: 'W228 Third', picture: 'https://example.invalid/w228-third.png',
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
      users: [OWNER_USER, SECOND_USER, ADMIN_USER, OBSERVER_USER, THIRD_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-approvals-'));
  return {
    dir,
    dbPath: join(dir, 'approvals.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

async function withApprovalRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try { await run(runtime); }
    finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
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

function getWithCookie(app, path, cookie) {
  return requestWithCookie(app, 'GET', path, { cookie });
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
      verifiedAt: new Date().toISOString(), method: 'w228-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w228-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w228-test-verified-identity' },
  });
}

function seedSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w228_second';
  const userId = 'u_w228_second_owner';
  const workspaceId = 'w_w228_second';
  const projectId = 'p_w228_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W228 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W228 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W228 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W228 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function seedThirdTenantAccount(runtime) {
  const tenantId = 't_w228_third_tenant';
  const orgId = 'o_w228_third';
  const userId = 'u_w228_third_owner';
  const workspaceId = 'w_w228_third';
  const projectId = 'p_w228_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w228-third', 'W228 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W228 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W228 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W228 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W228 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

// A second member of the OWNER's organization. Created as a legacy org_owner
// only long enough for the owner-proof link, then demoted to the normalized
// membership role before any sign-in.
function seedOwnerOrgMember(runtime, { userId, email, name }) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, email, name, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function setMembershipRole(runtime, userId, orgId, role) {
  const membership = runtime.db.prepare(`SELECT m.id FROM shall_account_memberships m
    JOIN shall_accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.organization_id = ?`)
    .get(userId, orgId);
  assert.ok(membership, `normalized membership for ${userId} exists after link`);
  runtime.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  runtime.db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?')
    .run(role, orgId, userId);
  runtime.db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(membership.id);
  runtime.db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
    .run(membership.id, role, new Date().toISOString());
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = seedSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });

  const admin = seedOwnerOrgMember(runtime, { userId: 'u_w228_admin', email: ADMIN_USER.email, name: 'W228 Admin' });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: admin.userId });
  setMembershipRole(runtime, admin.userId, admin.orgId, 'org_admin');

  const observer = seedOwnerOrgMember(runtime, { userId: 'u_w228_observer', email: OBSERVER_USER.email, name: 'W228 Observer' });
  await linkIdentity(runtime, { subject: OBSERVER_USER.sub, ownerUserId: observer.userId });
  setMembershipRole(runtime, observer.userId, observer.orgId, 'observer');

  const third = seedThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });

  const owner = await signIn(runtime.app);
  const secondSession = await signIn(runtime.app, { params: { test_user: '1' } });
  const adminSession = await signIn(runtime.app, { params: { test_user: '2' } });
  const observerSession = await signIn(runtime.app, { params: { test_user: '3' } });
  const thirdSession = await signIn(runtime.app, { params: { test_user: '4' } });

  const me = async (session) => (await getWithCookie(runtime.app, '/api/v1/auth/me', session.cookie)).json();
  const [ownerMe, secondMe, adminMe, observerMe, thirdMe] = await Promise.all(
    [owner, secondSession, adminSession, observerSession, thirdSession].map(me));

  assert.notEqual(ownerMe.principal.accountId, secondMe.principal.accountId);
  assert.notEqual(ownerMe.principal.accountId, adminMe.principal.accountId);
  assert.notEqual(ownerMe.principal.accountId, observerMe.principal.accountId);
  assert.notEqual(ownerMe.principal.tenantId, thirdMe.principal.tenantId);

  return {
    second, admin, observer, third,
    owner, secondSession, adminSession, observerSession, thirdSession,
    ownerMe, secondMe, adminMe, observerMe, thirdMe,
    ownerUserId: ownerMe.principal.userId,
    secondUserId: second.userId,
    adminUserId: admin.userId,
    observerUserId: observer.userId,
  };
}

async function seedOwnerProjectAndGoal(runtime, ownerCookie, {
  title = 'W228 approval goal',
  criteria = [
    { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
    { id: 'crit_b', text: 'Documentation updated', weight: 1 },
  ],
} = {}) {
  const projectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
    cookie: ownerCookie, body: { name: 'W228 Approval Project', workspaceId: runtime.bootstrap.workspaceId },
  });
  assert.equal(projectRes.status, 201, `project create: ${await projectRes.clone().text()}`);
  const projectId = (await projectRes.json()).project.id;
  const goalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
    cookie: ownerCookie,
    body: {
      projectId, title, objective: 'Exercise authenticated approvals binding', priority: 'high',
      acceptanceCriteria: criteria, budget: { limitUsd: 100, currency: 'USD' },
    },
  });
  assert.equal(goalRes.status, 201, `goal create: ${await goalRes.clone().text()}`);
  const goal = (await goalRes.json()).goal;
  assert.equal(goal.revision?.number ?? goal.currentRevision ?? 1, 1);
  return { projectId, goal };
}

function pendingFromList(body) {
  return Array.isArray(body?.approvals) ? body.approvals : [];
}

function findDecision(report, id) {
  const byUrgency = report?.ownerDecisions?.byUrgency ?? {};
  for (const bucket of Object.values(byUrgency)) {
    if (Array.isArray(bucket)) {
      const hit = bucket.find((item) => item && item.id === id);
      if (hit) return hit;
    }
  }
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 1. Authenticated step/criterion lifecycle + digest/revision/expiry binding
// ---------------------------------------------------------------------------
test('V7 approvals: owner creates/reads/decides authenticated step + criterion approvals over real HTTP; digest/revision/expiry bound, decisions terminal, context visible in w223 Mission Control + morning report', async () => {
  const provider = await startIdp();
  try {
    await withApprovalRuntime(provider, async (runtime) => {
      const { app, db, bootstrap } = runtime;
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67, 'all 67 migrations applied');
      const accounts = await prepareAccounts(runtime);
      const { projectId, goal } = await seedOwnerProjectAndGoal(runtime, accounts.owner.cookie);

      // -- owner creates a `step` approval over real HTTP. Body actor / approver
      //    / requestedBy spoofing is ignored: requested_by is the session user.
      const createRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: {
          kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
          payload: { target: 'staging build 42', note: 'publish only' },
          impact: 'Publishes build 42 to production hosting; reversible by unpublishing',
          cost: { estimatedMinor: 1250, currency: 'USD' },
          alternatives: ['stage only', 'request changes'],
          rollback: 'Restore the previous build from the artifact store',
          environment: 'production', ttlMs: 3_600_000,
          requestedBy: accounts.secondUserId, actor: accounts.secondUserId, approver: accounts.secondUserId,
        },
      });
      assert.equal(createRes.status, 201, `owner step create failed: ${await createRes.clone().text()}`);
      const created = await createRes.json();
      assert.match(created.id, /^ap_/);
      assert.match(created.payloadHash, /^[0-9a-f]{64}$/);
      assert.equal(created.goalId, goal.id, 'response names the exact resolved goal');
      assert.equal(created.stepId, 'crit_a');
      assert.equal(created.revision, 1);
      assert.equal(created.criterionHash,
        criterionHash({ id: 'crit_a', text: 'Automated tests pass', weight: 2, verification: null }),
        'criterion hash is the canonical definition hash');

      const stored = db.prepare('SELECT * FROM approvals WHERE id = ?').get(created.id);
      assert.equal(stored.requested_by, accounts.ownerUserId, 'spoofed requestedBy ignored; session principal stored');
      assert.equal(stored.status, 'pending');
      assert.equal(stored.scope, 'step');
      assert.equal(stored.scope_id, 'crit_a');
      assert.equal(stored.payload_hash, created.payloadHash);

      // -- readable by the owner's session through w58 (approval read → goal).
      const ownerListRes = await getWithCookie(app, '/api/v1/approvals?status=pending', accounts.owner.cookie);
      assert.equal(ownerListRes.status, 200);
      const listed = pendingFromList(await ownerListRes.json()).find((row) => row.id === created.id);
      assert.ok(listed, 'owner list includes the step approval');
      assert.equal(listed.goalId, goal.id);
      assert.equal(listed.stepId, 'crit_a');
      assert.equal(listed.revision, 1);
      assert.equal(listed.criterionHash, created.criterionHash);
      assert.match(listed.impact, /production hosting/);
      assert.equal(listed.cost, 'USD 1250 minor units (estimated)');
      assert.equal(listed.alternatives, 'stage only • request changes');
      assert.match(listed.rollback, /previous build/);
      assert.equal(listed.highImpact, true);
      assert.equal(listed.canDecide, true, 'owner session can decide');
      assert.equal(listed.binding.goalId, goal.id);

      // -- a second `criterion`-scoped request is created and read the same way.
      const criterionRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'documentation_review', scope: 'criterion', scopeId: 'crit_b', payload: { note: 'crit_b' }, ttlMs: 3_600_000 },
      });
      assert.equal(criterionRes.status, 201, `owner criterion create failed: ${await criterionRes.clone().text()}`);
      const criterionApproval = await criterionRes.json();
      assert.equal(criterionApproval.stepId, 'crit_b');
      assert.equal(criterionApproval.revision, 1);
      assert.match(criterionApproval.criterionHash, /^[0-9a-f]{64}$/);

      // -- w223 Mission Control: the real HTTP-created approvals are linked to
      //    the exact criterion step and decorated with context + capability.
      const mcRes = await getWithCookie(app, '/api/v1/v7/mission-control', accounts.owner.cookie);
      assert.equal(mcRes.status, 200, await mcRes.clone().text());
      const mc = await mcRes.json();
      const mcItem = mc.runtime.approvals.items.find((item) => item.id === created.id);
      assert.ok(mcItem, 'Mission Control reports the HTTP-created step approval');
      assert.equal(mcItem.linked, true);
      assert.equal(mcItem.goalId, goal.id);
      assert.equal(mcItem.stepId, 'crit_a');
      assert.equal(mcItem.operation, 'production_publish');
      assert.equal(mcItem.payloadHash, created.payloadHash);
      assert.match(mcItem.impact, /production hosting/);
      assert.equal(mcItem.cost, 'USD 1250 minor units (estimated)');
      assert.equal(mcItem.alternatives, 'stage only • request changes');
      assert.equal(mcItem.revision, 1);
      assert.equal(mcItem.criterionHash, created.criterionHash);
      assert.equal(mcItem.highImpact, true);
      assert.equal(mcItem.canDecide, true, 'runtime reports this row as decidable by the signed-in owner');
      assert.ok(mcItem.expiresAt);
      const mcCriterion = mc.runtime.approvals.items.find((item) => item.id === criterionApproval.id);
      assert.ok(mcCriterion && mcCriterion.linked === true && mcCriterion.stepId === 'crit_b');
      assert.equal(mc.runtime.approvals.pendingCount >= 2, true);

      // -- w223 morning report: pending owner decisions include the same row.
      const reportRes = await getWithCookie(app, '/api/v1/v7/morning-report', accounts.owner.cookie);
      assert.equal(reportRes.status, 200, await reportRes.clone().text());
      const report = await reportRes.json();
      const decision = findDecision(report, created.id);
      assert.ok(decision, 'morning report owner decisions include the HTTP-created step approval');
      assert.equal(decision.goalId, goal.id);
      assert.equal(decision.stepId, 'crit_a');
      assert.equal(decision.operation, 'production_publish');
      assert.match(decision.impact, /production hosting/);
      assert.equal(decision.costDetail, 'USD 1250 minor units (estimated)');
      assert.equal(decision.alternatives, 'stage only • request changes');
      assert.equal(decision.canDecide, true);

      // -- wrong digest invalidates (digest-bound decision proof) — then the
      //    invalidated row can no longer be decided.
      const badDigestRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.owner.cookie,
        body: { decision: 'approved', digest: '0'.repeat(64), decidedBy: accounts.secondUserId, actor: accounts.secondUserId },
      });
      assert.equal(badDigestRes.status, 409);
      assert.equal((await badDigestRes.json()).code, 'approval/digest-mismatch');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(created.id).status, 'invalidated');
      const decideInvalidated = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: created.payloadHash },
      });
      assert.equal(decideInvalidated.status, 409);
      assert.equal((await decideInvalidated.json()).code, 'approval/already-decided');

      // -- another step approval: correct digest + approve once. Body decidedBy
      //    spoof ignored; a second decision (approve/deny) is final.
      const okCreateRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { n: 1 }, ttlMs: 3_600_000 },
      });
      const okApproval = await okCreateRes.json();
      const approveRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${okApproval.id}/decide`, {
        cookie: accounts.owner.cookie,
        body: { decision: 'approved', digest: okApproval.payloadHash, decidedBy: accounts.secondUserId, approver: accounts.secondUserId, actor: accounts.secondUserId },
      });
      assert.equal(approveRes.status, 200, await approveRes.clone().text());
      const approved = await approveRes.json();
      assert.equal(approved.status, 'approved');
      assert.equal(approved.decision, 'approved');
      const approvedRow = db.prepare('SELECT * FROM approvals WHERE id = ?').get(okApproval.id);
      assert.equal(approvedRow.decided_by, accounts.ownerUserId, 'decidedBy is the verified session user');
      assert.ok(approvedRow.decided_at);
      const secondDecision = await requestWithCookie(app, 'POST', `/api/v1/approvals/${okApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'rejected', digest: okApproval.payloadHash },
      });
      assert.equal(secondDecision.status, 409);
      assert.equal((await secondDecision.json()).code, 'approval/already-decided');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(okApproval.id).status, 'approved', 'an approved decision is final / approve-once');

      // -- deny (alias), reject and request_changes with a required reason.
      const denyCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { n: 2 }, ttlMs: 3_600_000 },
      });
      const denyApproval = await denyCreate.json();
      const denyRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${denyApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'deny', digest: denyApproval.payloadHash, reason: 'not now' },
      });
      assert.equal(denyRes.status, 200, await denyRes.clone().text());
      assert.equal((await denyRes.json()).status, 'rejected');

      const rejectCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { n: 3 }, ttlMs: 3_600_000 },
      });
      const rejectApproval = await rejectCreate.json();
      const rejectRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${rejectApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'rejected', digest: rejectApproval.payloadHash },
      });
      assert.equal(rejectRes.status, 200);
      assert.equal((await rejectRes.json()).status, 'rejected');

      const changesCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { n: 4 }, ttlMs: 3_600_000 },
      });
      const changesApproval = await changesCreate.json();
      const noReason = await requestWithCookie(app, 'POST', `/api/v1/approvals/${changesApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'request_changes', digest: changesApproval.payloadHash },
      });
      assert.equal(noReason.status, 400);
      assert.equal((await noReason.json()).code, 'approval/reason-required');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(changesApproval.id).status, 'pending', 'no-reason request_changes wrote nothing');
      const changesRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${changesApproval.id}/decide`, {
        cookie: accounts.owner.cookie,
        body: { decision: 'request_changes', digest: changesApproval.payloadHash, reason: 'Attach the rollback rehearsal log first' },
      });
      assert.equal(changesRes.status, 200, await changesRes.clone().text());
      const changes = await changesRes.json();
      assert.equal(changes.status, 'rejected');
      assert.equal(changes.decision, 'request_changes');
      assert.equal(changes.reason, 'Attach the rollback rehearsal log first');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(changesApproval.id).status, 'rejected');
      const requestChangesAudit = db.prepare(`SELECT payload_json FROM audit_events WHERE action = 'approval.request_changes' ORDER BY rowid DESC LIMIT 1`).get();
      assert.ok(requestChangesAudit, 'request_changes keeps a distinct audit record');
      assert.match(requestChangesAudit.payload_json, /Attach the rollback rehearsal log first/);

      // -- expiry mismatch: an elapsed approval is swept to expired and refused.
      const expiryCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_b', payload: { n: 5 }, ttlMs: 1 },
      });
      const expiryApproval = await expiryCreate.json();
      await sleep(25);
      const expiryRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${expiryApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: expiryApproval.payloadHash },
      });
      assert.equal(expiryRes.status, 400, 'expired decisions keep the existing 400 contract');
      assert.equal((await expiryRes.json()).code, 'approval/expired');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(expiryApproval.id).status, 'expired');
      const expiredList = pendingFromList(await (await getWithCookie(app, '/api/v1/approvals?status=pending', accounts.owner.cookie)).json());
      assert.equal(expiredList.some((row) => row.id === expiryApproval.id), false, 'expired rows are not pending');

      // -- operation/task/expiry proof mismatches invalidate the row.
      const mismatchCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_b', payload: { n: 6 }, ttlMs: 3_600_000 },
      });
      const mismatchApproval = await mismatchCreate.json();
      const mismatchRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${mismatchApproval.id}/decide`, {
        cookie: accounts.owner.cookie,
        body: { decision: 'approved', digest: mismatchApproval.payloadHash, kind: 'project_export' },
      });
      assert.equal(mismatchRes.status, 409);
      assert.equal((await mismatchRes.json()).code, 'approval/operation-mismatch');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(mismatchApproval.id).status, 'invalidated');

      // -- revision mismatch: revise the goal (criterion text changes + the
      //    revision number increments); the old approval is invalidated.
      const revCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_b', payload: { n: 7 }, ttlMs: 3_600_000 },
      });
      const revApproval = await revCreate.json();
      assert.equal(revApproval.revision, 1);
      const reviseRes = await requestWithCookie(app, 'POST', `/api/v1/goals/${goal.id}/revise`, {
        cookie: accounts.owner.cookie,
        body: {
          expectedRevision: 1,
          changes: {
            acceptanceCriteria: [
              { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
              { id: 'crit_b', text: 'Documentation updated (revised)', weight: 1 },
            ],
          },
          summary: 'w228 approval binding revision change',
        },
      });
      assert.equal(reviseRes.status, 200, await reviseRes.clone().text());
      assert.equal((await reviseRes.json()).goal.revision.number, 2);
      const staleRes = await requestWithCookie(app, 'POST', `/api/v1/approvals/${revApproval.id}/decide`, {
        cookie: accounts.owner.cookie,
        body: { decision: 'approved', digest: revApproval.payloadHash },
      });
      assert.equal(staleRes.status, 409);
      assert.equal((await staleRes.json()).code, 'approval/target-changed');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(revApproval.id).status, 'invalidated');

      // -- a fresh approval binds to revision 2 and can be decided.
      const freshRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_b', payload: { n: 8 }, ttlMs: 3_600_000 },
      });
      assert.equal(freshRes.status, 201);
      const fresh = await freshRes.json();
      assert.equal(fresh.revision, 2);
      const freshDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${fresh.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: fresh.payloadHash, revision: 2 },
      });
      assert.equal(freshDecide.status, 200, await freshDecide.clone().text());

      // -- explicit wrong revision proof also invalidates (does not approve).
      const revProofRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { n: 9 }, ttlMs: 3_600_000 },
      });
      const revProof = await revProofRes.json();
      assert.equal(revProof.revision, 2);
      const revProofDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${revProof.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: revProof.payloadHash, revision: 1 },
      });
      assert.equal(revProofDecide.status, 409);
      assert.equal((await revProofDecide.json()).code, 'approval/revision-mismatch');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(revProof.id).status, 'invalidated');

      // -- remove crit_b in revision 3: the old pending row for crit_b becomes
      //    unlinked (invisible in list; the w58 gate refuses a decision).
      const unlinkCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_b', payload: { n: 10 }, ttlMs: 3_600_000 },
      });
      const unlinkApproval = await unlinkCreate.json();
      const reviseRemove = await requestWithCookie(app, 'POST', `/api/v1/goals/${goal.id}/revise`, {
        cookie: accounts.owner.cookie,
        body: {
          expectedRevision: 2,
          changes: { acceptanceCriteria: [{ id: 'crit_a', text: 'Automated tests pass', weight: 2 }] },
          summary: 'w228 remove crit_b',
        },
      });
      assert.equal(reviseRemove.status, 200, await reviseRemove.clone().text());
      const afterRemove = await getWithCookie(app, '/api/v1/approvals?status=pending', accounts.owner.cookie);
      assert.equal(pendingFromList(await afterRemove.json()).some((row) => row.id === unlinkApproval.id), false,
        'an approval whose criterion no longer resolves is not readable/widened');
      const unlinkedDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${unlinkApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: unlinkApproval.payloadHash },
      });
      assert.ok([403, 404].includes(unlinkedDecide.status), `unlinked target refused, got ${unlinkedDecide.status}`);
      assert.match(String((await unlinkedDecide.json()).code ?? ''), /^authz\//);
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(unlinkApproval.id).status, 'pending',
        'an unlinked row is refused by the gate and never approved');

      // -- creating for a missing criterion is refused (unlinked target).
      const missingTarget = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_missing', payload: {} },
      });
      assert.equal(missingTarget.status, 404);
      assert.equal((await missingTarget.json()).code, 'authz/not-found');

      // -- ambiguous criterion id: two current-revision goals define crit_dup.
      const secondGoal = await seedOwnerProjectAndGoal(runtime, accounts.owner.cookie, {
        title: 'W228 ambiguous goal', criteria: [{ id: 'crit_dup', text: 'Dup one', weight: 1 }],
      });
      const thirdGoal = await seedOwnerProjectAndGoal(runtime, accounts.owner.cookie, {
        title: 'W228 ambiguous goal 2', criteria: [{ id: 'crit_dup', text: 'Dup two', weight: 1 }],
      });
      assert.ok(secondGoal.goal.id && thirdGoal.goal.id);
      const ambiguous = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'criterion', scopeId: 'crit_dup', payload: {} },
      });
      assert.equal(ambiguous.status, 409, 'ambiguous criterion ids fail closed');
      assert.equal((await ambiguous.json()).code, 'authz/ambiguous-target');

      // -- every row created above came from the owner's session; no body actor
      //    spoof ever became requested_by / decided_by.
      const spoofed = db.prepare('SELECT COUNT(*) AS c FROM approvals WHERE requested_by = ? OR decided_by = ?')
        .get(accounts.secondUserId, accounts.secondUserId).c;
      assert.equal(spoofed, 0, 'no body-asserted actor was ever stored');
      assert.ok(bootstrap.owner.id && projectId);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Central w58 gates: 401 signed out, non-member / read-only refused,
//    same-org approve role allowed, read-only project share can read not decide
// ---------------------------------------------------------------------------
test('V7 approvals authz: signed-out 401; observer can read but not decide/create; other-org / other-tenant 403/404; org_admin approve role allowed by w58; read-only share cannot decide', async () => {
  const provider = await startIdp();
  try {
    await withApprovalRuntime(provider, async (runtime) => {
      const { app, db } = runtime;
      const accounts = await prepareAccounts(runtime);
      const { projectId, goal } = await seedOwnerProjectAndGoal(runtime, accounts.owner.cookie);

      const createdRes = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: {
          kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
          payload: { n: 'gate' }, ttlMs: 3_600_000,
        },
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      const created = await createdRes.json();
      const rowStatus = () => db.prepare('SELECT status FROM approvals WHERE id = ?').get(created.id).status;

      // -- signed-out: every approvals / Mission Control route is 401.
      for (const [method, path, body] of [
        ['GET', '/api/v1/approvals', undefined],
        ['POST', '/api/v1/approvals', { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: {} }],
        ['POST', `/api/v1/approvals/${created.id}/decide`, { decision: 'approved', digest: created.payloadHash }],
        ['GET', '/api/v1/v7/mission-control', undefined],
      ]) {
        const res = await requestWithCookie(app, method, path, { body });
        assert.equal(res.status, 401, `${method} ${path} signed out must be 401`);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
      }

      // -- observer (same-org normalized `observer` membership = read only).
      const observerList = await getWithCookie(app, '/api/v1/approvals', accounts.observerSession.cookie);
      assert.equal(observerList.status, 200);
      assert.ok(pendingFromList(await observerList.json()).some((row) => row.id === created.id),
        'observer membership can read the approval whose target goal is readable');
      const observerDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.observerSession.cookie,
        body: { decision: 'approved', digest: created.payloadHash },
      });
      assert.equal(observerDecide.status, 403);
      assert.match(String((await observerDecide.json()).code ?? ''), /^authz\//);
      assert.equal(rowStatus(), 'pending', 'a read-only observer decision leaves the row pending');
      const observerCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.observerSession.cookie,
        body: { kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: {} },
      });
      assert.equal(observerCreate.status, 403, 'read-only member cannot create an approval');
      const countBefore = db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c;

      // -- second org_owner in the same tenant but a different organization.
      const secondList = await getWithCookie(app, '/api/v1/approvals', accounts.secondSession.cookie);
      assert.equal(secondList.status, 200);
      assert.equal(pendingFromList(await secondList.json()).some((row) => row.id === created.id), false,
        'foreign-organization owner does not see the owner-org step approval');
      for (const [label, cookie] of [['second-org', accounts.secondSession.cookie], ['third-tenant', accounts.thirdSession.cookie]]) {
        const foreignCreate = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
          cookie,
          body: {
            kind: 'production_publish', scope: 'step', scopeId: 'crit_a', payload: { injected: true },
            requestedBy: accounts.ownerUserId, actor: accounts.ownerUserId,
          },
        });
        assert.ok([403, 404].includes(foreignCreate.status), `${label} create must be 403/404, got ${foreignCreate.status}`);
        assert.match(String((await foreignCreate.json()).code ?? ''), /^authz\//);
        const foreignDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
          cookie, body: { decision: 'approved', digest: created.payloadHash },
        });
        assert.ok([403, 404].includes(foreignDecide.status), `${label} decide must be 403/404, got ${foreignDecide.status}`);
        assert.match(String((await foreignDecide.json()).code ?? ''), /^authz\//);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c, countBefore,
        'foreign / observer create probes inserted no approval rows');
      assert.equal(rowStatus(), 'pending', 'refused foreign decisions leave the row pending');

      // -- Mission Control stays instance-owner-only: observer/admin/second/third 403.
      for (const [label, cookie] of [
        ['observer', accounts.observerSession.cookie], ['second-org', accounts.secondSession.cookie],
        ['admin', accounts.adminSession.cookie], ['third-tenant', accounts.thirdSession.cookie],
      ]) {
        const denied = await getWithCookie(app, '/api/v1/v7/mission-control', cookie);
        assert.equal(denied.status, 403, `${label} Mission Control must be 403`);
        assert.equal((await denied.json()).code, 'authz/route-not-wired');
      }

      // -- a read-only PROJECT SHARE lets the foreign owner read the approval
      //    (approval read follows the shared goal) but never decide it.
      const shareRes = await requestWithCookie(app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.secondMe.principal.accountId, resourceType: 'project', resourceId: projectId, actions: ['read'] },
      });
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      const sharedList = await getWithCookie(app, '/api/v1/approvals', accounts.secondSession.cookie);
      assert.ok(pendingFromList(await sharedList.json()).some((row) => row.id === created.id),
        'a read-only project share exposes the exact-step approval for reading');
      const sharedDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.secondSession.cookie,
        body: { decision: 'approved', digest: created.payloadHash, payload: { n: 'gate' } },
      });
      assert.ok([403, 404].includes(sharedDecide.status), `read-only share cannot decide, got ${sharedDecide.status}`);
      assert.match(String((await sharedDecide.json()).code ?? ''), /^authz\//);
      assert.equal(rowStatus(), 'pending', 'read-only share decision did not approve');

      // -- same-org org_admin has the w58 `approve` action on the goal; allowed
      //    by policy and attributed to the admin's DB-derived user id.
      const adminList = await getWithCookie(app, '/api/v1/approvals', accounts.adminSession.cookie);
      assert.ok(pendingFromList(await adminList.json()).some((row) => row.id === created.id));
      const adminDecide = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.adminSession.cookie,
        body: { decision: 'approved', digest: created.payloadHash, decidedBy: accounts.ownerUserId, approver: accounts.ownerUserId },
      });
      assert.equal(adminDecide.status, 200, await adminDecide.clone().text());
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(created.id).status, 'approved');
      assert.equal(db.prepare('SELECT decided_by FROM approvals WHERE id = ?').get(created.id).decided_by,
        accounts.adminMe.principal.userId, 'decided_by is the admin principal, never the spoofed body value');

      // -- owner can still read the now-approved row and cannot re-decide.
      const ownerAfter = await getWithCookie(app, '/api/v1/approvals?status=approved', accounts.owner.cookie);
      assert.ok(pendingFromList(await ownerAfter.json()).some((row) => row.id === created.id));
      const again = await requestWithCookie(app, 'POST', `/api/v1/approvals/${created.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', digest: created.payloadHash },
      });
      assert.equal(again.status, 409);
      assert.equal((await again.json()).code, 'approval/already-decided');

      // -- foreign criterion ids remain unlinked for the owner as well.
      const missing = await requestWithCookie(app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'production_publish', scope: 'criterion', scopeId: 'crit_missing', payload: {} },
      });
      assert.equal(missing.status, 404);
      assert.ok(goal.id);
    });
  } finally { await provider.close(); }
});
