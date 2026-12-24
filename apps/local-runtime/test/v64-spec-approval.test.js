// V6.4 A05 spec APPROVE — principal-aware approval on the real auth-gated app.
//
// Real temp SQLite migrations through 0065 and the multi-signal loopback test
// IdP with two accounts: A (instance owner) and B (org_owner of its own org in
// the same tenant, later switched between org_admin / engineer / reviewer for
// the AUTHZ_ROLE_ACTIONS matrix). The loopback IdP is imported HERE only and
// requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w155test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w155-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43155/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-10551', email: 'w155-owner@example.invalid', email_verified: true,
  name: 'W155 Owner', picture: 'https://example.invalid/w155-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-10552', email: 'w155-second@example.invalid', email_verified: true,
  name: 'W155 Second', picture: 'https://example.invalid/w155-second.png',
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

function tempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-spec-approval-'));
  return {
    dir,
    dbPath: join(dir, 'spec-approval.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

async function withTempRuntime(options, run) {
  const temp = tempDatabase();
  const runtime = createApp({
    dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, ...options,
  });
  try { await run(runtime); }
  finally {
    try { runtime.db.close(); } finally { temp.cleanup(); }
  }
}

async function withAuthRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, () => withTempRuntime({
    authTestIdp: provider, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
  }, run));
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

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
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
      verifiedAt: new Date().toISOString(), method: 'w155-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w155-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w155-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w155_second';
  const userId = 'u_w155_second_owner';
  const workspaceId = 'w_w155_second';
  const projectId = 'p_w155_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W155 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W155 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W155 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W155 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  return {
    second, owner, other,
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: otherMe.principal.accountId,
  };
}

function seedOwnerProject(runtime) {
  const projectId = 'p_w155_owner';
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, runtime.bootstrap.workspaceId, 'W155 Owner Project', 'greenfield', 'active');
  return projectId;
}

// Re-read on every authorization call: switching the normalized membership
// role (and the mirror legacy columns) changes what the same live session may do.
function setSecondRole(runtime, account, role) {
  const db = runtime.db;
  const membership = db.prepare(`SELECT m.id FROM shall_account_memberships m
    JOIN shall_accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.organization_id = ?`)
    .get(account.userId, account.orgId);
  assert.ok(membership, 'the second account has a normalized membership in its own org');
  db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(membership.id);
  db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
    .run(membership.id, role, new Date().toISOString());
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, account.userId);
  db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?')
    .run(role, account.orgId, account.userId);
}

async function createSpec(app, cookie, projectId, title) {
  const res = await requestWithCookie(app, 'POST', '/api/v1/specs', {
    cookie,
    body: {
      projectId, title, idea: `${title} idea`,
      requirements: [{ key: 'R1', wording: 'W155 requirement', classification: 'owner_requested' }],
    },
  });
  assert.equal(res.status, 201, await res.clone().text());
  return res.json();
}

async function moveToReview(app, cookie, specId, projectId) {
  const res = await requestWithCookie(app, 'POST', `/api/v1/specs/${specId}/transition`, {
    cookie, body: { projectId, to: 'REVIEW' },
  });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

async function attemptApprove(app, cookie, specId, extra = {}) {
  return requestWithCookie(app, 'POST', `/api/v1/specs/${specId}/transition`, {
    cookie, body: { to: 'APPROVE', ...extra },
  });
}

async function createShare(runtime, cookie, body) {
  const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
  assert.equal(res.status, 201, `share create failed: ${await res.clone().text()}`);
  return (await res.json()).share;
}

async function revokeShare(runtime, cookie, shareId) {
  const res = await requestWithCookie(runtime.app, 'POST',
    `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie, body: { reason: 'w155 test replace' } });
  assert.equal(res.status, 200, await res.clone().text());
}

// ---------------------------------------------------------------------------
// 1. A non-owner who holds w58 project `approve` approves, and the recorded
//    approved_by / actor is the verified session user (body values ignored).
//    org_owner and org_admin pass; engineer is 403; reviewer (approve without
//    write) passes; other transitions still need write.
// ---------------------------------------------------------------------------
test('V6.4 A05 spec approval: w58 project approve allows a non-owner and records the session user; role matrix boundaries hold', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const projectId = accounts.second.projectId;
      const db = runtime.db;

      const specs = {};
      for (const name of ['B1-owner', 'B2-admin', 'B3-engineer', 'B4-reviewer']) {
        const created = await createSpec(runtime.app, accounts.other.cookie, projectId, `W155 ${name}`);
        assert.equal(created.createdBy, accounts.second.userId, 'spec create attributes to the verified session user');
        const reviewed = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${created.id}/transition`, {
          cookie: accounts.other.cookie, body: { projectId, to: 'REVIEW', actor: 'owner' },
        });
        assert.equal(reviewed.status, 200, await reviewed.clone().text());
        const reviewedBody = await reviewed.json();
        assert.equal(reviewedBody.versions.at(-1).changedBy, accounts.second.userId,
          'body actor is ignored for a session principal on a write transition');
        specs[name] = created;
      }

      // org_owner (B's linked role) + forged body actor and approval context:
      // both are ignored; the recorded approver is B's session user id.
      const forged = {
        allowed: true, action: 'approve', projectId, userId: 'u_w155_forged', accountId: 'a_w155_forged',
      };
      const ownerRoleApprove = await attemptApprove(runtime.app, accounts.other.cookie, specs['B1-owner'].id, {
        projectId, actor: 'owner', approval: forged,
      });
      assert.equal(ownerRoleApprove.status, 200, await ownerRoleApprove.clone().text());
      const approvedB1 = await ownerRoleApprove.json();
      assert.equal(approvedB1.status, 'APPROVE');
      assert.equal(approvedB1.approvedBy, accounts.second.userId);
      assert.notEqual(approvedB1.approvedBy, 'owner');
      assert.ok(approvedB1.approvedAt);
      assert.equal(approvedB1.versions.at(-1).changedBy, accounts.second.userId);
      assert.equal(db.prepare('SELECT approved_by FROM specifications WHERE id = ?').get(approvedB1.id).approved_by,
        accounts.second.userId, 'approved_by stores the verified session user id');

      // org_admin holds approve per AUTHZ_ROLE_ACTIONS.
      setSecondRole(runtime, accounts.second, 'org_admin');
      const adminApprove = await attemptApprove(runtime.app, accounts.other.cookie, specs['B2-admin'].id, {
        projectId, actor: accounts.second.userId,
      });
      assert.equal(adminApprove.status, 200, await adminApprove.clone().text());
      assert.equal((await adminApprove.json()).approvedBy, accounts.second.userId);

      // engineer is read/write/execute only: write transitions still work, but
      // APPROVE is 403 authz/forbidden and changes nothing.
      setSecondRole(runtime, accounts.second, 'engineer');
      const engineerSpec = await createSpec(runtime.app, accounts.other.cookie, projectId, 'W155 B5-engineer-write');
      const engineerReview = await moveToReview(runtime.app, accounts.other.cookie, engineerSpec.id, projectId);
      assert.equal(engineerReview.status, 'REVIEW');
      const engineerDenied = await attemptApprove(runtime.app, accounts.other.cookie, specs['B3-engineer'].id, { projectId });
      assert.equal(engineerDenied.status, 403, await engineerDenied.clone().text());
      assert.equal((await engineerDenied.json()).code, 'authz/forbidden');
      const unchanged = db.prepare('SELECT status, approved_by, approved_at FROM specifications WHERE id = ?')
        .get(specs['B3-engineer'].id);
      assert.equal(unchanged.status, 'REVIEW');
      assert.equal(unchanged.approved_by, null);
      assert.equal(unchanged.approved_at, null);

      // reviewer has read+approve but no write: it may approve but never edit.
      setSecondRole(runtime, accounts.second, 'reviewer');
      const reviewerApprove = await attemptApprove(runtime.app, accounts.other.cookie, specs['B4-reviewer'].id, { projectId });
      assert.equal(reviewerApprove.status, 200, await reviewerApprove.clone().text());
      assert.equal((await reviewerApprove.json()).approvedBy, accounts.second.userId);
      const reviewerWrite = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specs['B4-reviewer'].id}/transition`, {
        cookie: accounts.other.cookie, body: { projectId, to: 'PLAN' },
      });
      assert.equal(reviewerWrite.status, 403, 'approve does not imply the write action for later transitions');
      assert.equal((await reviewerWrite.json()).code, 'authz/forbidden');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Foreign project 404, read/write-only shares cannot approve, an explicit
//    `approve` share can, and the instance owner keeps the legacy `owner`
//    sentinel (body actor / body approval are still ignored for its session).
// ---------------------------------------------------------------------------
test('V6.4 A05 spec approval: foreign project 404, read/write shares cannot approve, approve share can, owner sentinel unchanged', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;
      const specA = await createSpec(runtime.app, accounts.owner.cookie, ownerProject, 'W155 owner spec');
      const reviewedA = await moveToReview(runtime.app, accounts.owner.cookie, specA.id, ownerProject);
      assert.equal(reviewedA.versions.at(-1).changedBy, 'owner');

      // B is org_owner in its own org: no approve on A's project → 404, also
      // when the body tries to name B's own project instead.
      for (const projectId of [ownerProject, secondProject]) {
        const denied = await attemptApprove(runtime.app, accounts.other.cookie, specA.id, { projectId });
        assert.equal(denied.status, 404, await denied.clone().text());
        assert.equal((await denied.json()).code, 'authz/not-found');
      }
      assert.equal(db.prepare('SELECT status FROM specifications WHERE id = ?').get(specA.id).status, 'REVIEW');

      // read-only share: read succeeds, approve is denied.
      const readShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      assert.equal((await getWithCookie(runtime.app, `/api/v1/specs/${specA.id}`, accounts.other.cookie)).status, 200);
      const readDenied = await attemptApprove(runtime.app, accounts.other.cookie, specA.id, { projectId: ownerProject });
      assert.ok([403, 404].includes(readDenied.status), await readDenied.clone().text());
      assert.match(String((await readDenied.json()).code ?? ''), /^authz\//);
      assert.equal(db.prepare('SELECT status FROM specifications WHERE id = ?').get(specA.id).status, 'REVIEW');
      await revokeShare(runtime, accounts.owner.cookie, readShare.id);

      // read+write share: write/edit allowed, approval still not (no approve action).
      const readWriteShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'],
      });
      const sharedPatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/specs/${specA.id}`, {
        cookie: accounts.other.cookie, body: { title: 'W155 owner spec edited via write share' },
      });
      assert.equal(sharedPatch.status, 200, await sharedPatch.clone().text());
      const readWriteDenied = await attemptApprove(runtime.app, accounts.other.cookie, specA.id, {
        projectId: ownerProject, actor: 'owner',
      });
      assert.ok([403, 404].includes(readWriteDenied.status), await readWriteDenied.clone().text());
      assert.match(String((await readWriteDenied.json()).code ?? ''), /^authz\//);
      assert.equal(db.prepare('SELECT status FROM specifications WHERE id = ?').get(specA.id).status, 'REVIEW');
      await revokeShare(runtime, accounts.owner.cookie, readWriteShare.id);

      // An explicit `approve` share grants exactly that action: B approves
      // and is recorded as the approver.
      const approveShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['approve'],
      });
      const sharedApprove = await attemptApprove(runtime.app, accounts.other.cookie, specA.id, {
        projectId: ownerProject, actor: 'owner',
      });
      assert.equal(sharedApprove.status, 200, await sharedApprove.clone().text());
      const sharedApprovedBody = await sharedApprove.json();
      assert.equal(sharedApprovedBody.status, 'APPROVE');
      assert.equal(sharedApprovedBody.approvedBy, accounts.second.userId);
      assert.equal(sharedApprovedBody.versions.at(-1).changedBy, accounts.second.userId);
      assert.equal(db.prepare('SELECT approved_by FROM specifications WHERE id = ?').get(specA.id).approved_by,
        accounts.second.userId);
      await revokeShare(runtime, accounts.owner.cookie, approveShare.id);

      // Instance owner keeps its legacy path and `owner` sentinel; a body actor
      // or body approval context never overrides the session identity.
      const ownerSpec = await createSpec(runtime.app, accounts.owner.cookie, ownerProject, 'W155 owner sentinel spec');
      await moveToReview(runtime.app, accounts.owner.cookie, ownerSpec.id, ownerProject);
      const ownerApprove = await attemptApprove(runtime.app, accounts.owner.cookie, ownerSpec.id, {
        projectId: ownerProject, actor: 'agent',
        approval: { allowed: true, action: 'approve', projectId: ownerProject, userId: 'u_w155_forged' },
      });
      assert.equal(ownerApprove.status, 200, await ownerApprove.clone().text());
      const ownerApprovedBody = await ownerApprove.json();
      assert.equal(ownerApprovedBody.status, 'APPROVE');
      assert.equal(ownerApprovedBody.approvedBy, 'owner');
      assert.equal(ownerApprovedBody.versions.at(-1).changedBy, 'owner');
      assert.equal(db.prepare('SELECT approved_by FROM specifications WHERE id = ?').get(ownerSpec.id).approved_by, 'owner');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Unconfigured runtime (no authContext): temporary SQLite through 0065,
//    no session principal is synthesized, and a body-supplied approval context
//    cannot replace the legacy owner sentinel.
// ---------------------------------------------------------------------------
test('V6.4 A05 spec approval: unconfigured legacy runtime is unchanged and cannot be elevated by a body approval context', async () => {
  await withAuthEnv({}, () => withTempRuntime({}, async (runtime) => {
    const db = runtime.db;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70,
      'temp SQLite is migrated through 0067');
    assert.ok(db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?')
      .get('0065_v64_ownership_columns'), '0065 ownership-columns migration is applied');
    assert.ok(db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?')
      .get('0066_v64_template_ownership'), '0066 template ownership migration is applied');

    const projectId = 'p_w155_legacy';
    db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
      .run(projectId, runtime.bootstrap.workspaceId, 'W155 Legacy Project', 'greenfield', 'active');

    const spec = await createSpec(runtime.app, undefined, projectId, 'W155 legacy spec');
    assert.equal(spec.createdBy, 'owner');
    await moveToReview(runtime.app, undefined, spec.id, projectId);

    // Body actor 'agent' is the legacy path's old behavior: service refuses.
    const agentApprove = await attemptApprove(runtime.app, undefined, spec.id, { actor: 'agent' });
    assert.equal(agentApprove.status, 400, await agentApprove.clone().text());
    assert.equal(db.prepare('SELECT status FROM specifications WHERE id = ?').get(spec.id).status, 'REVIEW');

    // A forged principal context in the body is discarded; with a non-owner
    // actor the legacy service still refuses.
    const forged = {
      allowed: true, action: 'approve', projectId, userId: 'u_w155_forged', accountId: 'a_w155_forged',
    };
    const forgedApprove = await attemptApprove(runtime.app, undefined, spec.id, { actor: 'u_w155_forged', approval: forged });
    assert.equal(forgedApprove.status, 400, await forgedApprove.clone().text());
    assert.equal(db.prepare('SELECT status FROM specifications WHERE id = ?').get(spec.id).status, 'REVIEW');

    // The literal legacy actor sentinel still approves and is recorded.
    const legacyApprove = await attemptApprove(runtime.app, undefined, spec.id, { actor: 'owner', approval: forged });
    assert.equal(legacyApprove.status, 200, await legacyApprove.clone().text());
    const legacyBody = await legacyApprove.json();
    assert.equal(legacyBody.status, 'APPROVE');
    assert.equal(legacyBody.approvedBy, 'owner');
    assert.equal(legacyBody.versions.at(-1).changedBy, 'owner');
    assert.equal(db.prepare('SELECT approved_by FROM specifications WHERE id = ?').get(spec.id).approved_by, 'owner');
  }));
});
