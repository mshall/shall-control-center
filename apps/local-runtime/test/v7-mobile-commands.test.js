// V7 D3 follow-up — owner command inbox for mobile submit_prompt commands.
//
// Real createApp + real auth gate + temp SQLite through all 70 migrations +
// loopback IdP + temp dataDir. The owner inbox lists pending mobile commands,
// executes ONE real prompt through the existing owner POST /api/v1/prompts
// semantics, then records the host receipt via acknowledgeCommand; reject
// settles rejected with a reason and never creates a prompt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { v7CommandInboxPromptCommandId } from '../src/v7RemoteRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;

async function request(app, method, path, { body, cookie, token, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { res, status: res.status, body: json, text, headers: res.headers };
}

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, extra = {} } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w251-commands-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'w251-commands.db');
  const runtime = createApp({
    dbPath: effectiveDbPath, dataDir: effectiveDir, autoStartScheduler: false,
    v7Now: () => clock.now, ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeRuntime(ctx, { keepDir = false } = {}) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  if (!keepDir) { try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

// ---------------------------------------------------------------------------
// Loopback IdP + owner/non-owner helpers.
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w251test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w251-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43171/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-251', email: 'w251-owner@example.invalid', email_verified: true,
  name: 'W251 Owner', picture: 'https://example.invalid/w251-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-other-251', email: 'w251-other@example.invalid', email_verified: true,
  name: 'W251 Other', picture: 'https://example.invalid/w251-other.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
});
async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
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
async function signIn(app, { params = {} } = {}) {
  const startRes = await request(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startRes.body.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w251-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w251-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w251-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w251_second';
  const userId = 'u_w251_second_owner';
  const workspaceId = 'w_w251_second';
  const projectId = 'p_w251_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W251 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w251-second@example.invalid', 'W251 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W251 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W251 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}
function createOtherTenantProject(runtime) {
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run('t_w251_other', 'w251-other-tenant', 'W251 Other Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w251_other', 't_w251_other', 'W251 Other Org');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w251_other', 'o_w251_other', 'W251 Other Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run('p_w251_other', 'w_w251_other', 'W251 Other Tenant Project', 'greenfield', 'active');
  return 'p_w251_other';
}

// ---------------------------------------------------------------------------
// Mobile pairing helpers (same real flow as v7-mobile-transport.test.js).
// ---------------------------------------------------------------------------
async function beginPairing(app, { scopes = ['view'], label = 'W251 phone', cookie } = {}) {
  return request(app, 'POST', '/api/v1/remote-control/pairings', { body: { scopes, label }, cookie });
}
async function phoneClaim(app, pairing, { device = { name: 'W251 iPhone', platform: 'ios' } } = {}) {
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/claim', { body: { manualCode: pairing.manualCode, device } });
}
async function ownerConfirm(app, pairingId, claim, { cookie, body = {} } = {}) {
  return request(app, 'POST', `/api/v1/remote-control/pairings/${pairingId}/confirm`, {
    cookie, body: { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject, ...body },
  });
}
async function collectCredential(app, claimToken) {
  return request(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { token: claimToken, body: {} });
}
async function pairPhone(app, { cookie, scopes = ['view', 'submit_prompts'], label = 'W251 phone',
  device = { name: 'W251 iPhone', platform: 'ios' }, confirmBody = {} } = {}) {
  const created = await beginPairing(app, { scopes, label, cookie });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pairing = created.body.pairing;
  const claimed = await phoneClaim(app, pairing, { device });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  const claim = claimed.body.claim;
  const claimToken = claimed.body.claimSession.token;
  const confirmed = await ownerConfirm(app, pairing.pairingId, claim, { cookie, body: confirmBody });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const collected = await collectCredential(app, claimToken);
  assert.equal(collected.status, 200, JSON.stringify(collected.body));
  const credential = collected.body.credential;
  const opened = await request(app, 'POST', '/api/v1/remote-mobile/session', { token: credential, body: {} });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  return {
    pairing, claim, claimToken, credential, credentialId: collected.body.credentialId,
    deviceId: collected.body.deviceId, connectionId: opened.body.connection.connectionId,
    scopes: collected.body.scopes,
  };
}
async function phoneSubmitPrompt(app, phone, clientCommandId, prompt, extra = {}) {
  return request(app, 'POST', '/api/v1/remote-mobile/commands', {
    token: phone.credential,
    body: { connectionId: phone.connectionId, clientCommandId, kind: 'submit_prompt', payload: { prompt, ...extra } },
  });
}
async function ownerInbox(app, cookie) {
  return request(app, 'GET', '/api/v1/remote-control/command-inbox', { cookie });
}
async function executeCommand(app, cookie, deviceId, clientCommandId, body = {}) {
  return request(app, 'POST',
    `/api/v1/remote-control/command-inbox/${encodeURIComponent(deviceId)}/${encodeURIComponent(clientCommandId)}/execute`,
    { cookie, body: { confirm: true, ...body } });
}
async function rejectCommand(app, cookie, deviceId, clientCommandId, body = {}) {
  return request(app, 'POST',
    `/api/v1/remote-control/command-inbox/${encodeURIComponent(deviceId)}/${encodeURIComponent(clientCommandId)}/reject`,
    { cookie, body });
}
async function createProject(app, cookie, name, extra = {}) {
  if (!extra.workspaceId) {
    const workspaces = await request(app, 'GET', '/api/v1/workspaces', { cookie });
    assert.equal(workspaces.status, 200, workspaces.text);
    extra = { ...extra, workspaceId: workspaces.body.workspaces[0].id };
  }
  const r = await request(app, 'POST', '/api/v1/projects', {
    cookie, body: { name, kind: 'greenfield', workspaceId: extra.workspaceId, ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.project.id;
}
function promptRowsByCommand(db, id) {
  return db.prepare("SELECT * FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?").all(id);
}

// ===========================================================================
// 1. Auth boundary + real owner execution end-to-end (loopback IdP).
// ===========================================================================
test('V7 mobile command inbox: owner-only list, Execute once creates one real prompt + receipt, mobile sees executed only after receipt, restart replay', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ extra: { authTestIdp: provider } });
      const { runtime, clock } = ctx;
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id;
        const ownerActor = `acct:${ownerAccountId}`;

        const projectId = await createProject(app, owner.cookie, 'W251 inbox project');
        const phone = await pairPhone(app, {
          cookie: owner.cookie, scopes: ['view', 'submit_prompts'],
          device: { name: 'W251 Auth iPhone', platform: 'ios' }, label: 'W251 auth phone',
        });
        const submitted = await phoneSubmitPrompt(app, phone, 'w251-e2e-1', 'W251 inbox prompt');
        assert.equal(submitted.status, 200, submitted.text);
        assert.equal(submitted.body.command.status, 'pending');
        assert.equal(submitted.body.command.executed, false);
        assert.equal(submitted.body.view.executed, false);

        // --- owner-only/auth boundary on the new real routes ------------------
        for (const [method, path, body] of [
          ['GET', '/api/v1/remote-control/command-inbox'],
          ['POST', `/api/v1/remote-control/command-inbox/${phone.deviceId}/w251-e2e-1/execute`, { confirm: true, projectId }],
          ['POST', `/api/v1/remote-control/command-inbox/${phone.deviceId}/w251-e2e-1/reject`, { reason: 'nope' }],
        ]) {
          const signedOut = await request(app, method, path, { body });
          assert.equal(signedOut.status, 401, `${method} ${path} signed-out`);
          assert.equal(signedOut.body.code, 'auth/not-signed-in');
          const notOwner = await request(app, method, path, { body, cookie: other.cookie });
          assert.equal(notOwner.status, 403, `${method} ${path} non-owner`);
          assert.equal(notOwner.body.code, 'authz/forbidden');
        }
        // The paired-device bearer is never an owner credential for the inbox.
        let r = await request(app, 'GET', '/api/v1/remote-control/command-inbox', { token: phone.credential });
        assert.equal(r.status, 401, 'device bearer cannot read the owner inbox');
        r = await request(app, 'GET', '/api/v1/remote-control/commands', { token: phone.credential });
        assert.equal(r.status, 401, 'device bearer cannot read the owner command list');

        // --- owner lists pending commands with device, scope, prompt, expiry --
        r = await ownerInbox(app, owner.cookie);
        assert.equal(r.status, 200, r.text);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.equal(r.body.count, 1);
        assert.equal(r.body.total, 1);
        const row = r.body.commands[0];
        assert.equal(row.clientCommandId, 'w251-e2e-1');
        assert.equal(row.commandId, 'w251-e2e-1');
        assert.equal(row.deviceId, phone.deviceId);
        assert.equal(row.kind, 'submit_prompt');
        assert.equal(row.scope, 'submit_prompts');
        assert.equal(row.promptText, 'W251 inbox prompt');
        assert.equal(row.promptRedacted, true);
        assert.equal(row.status, 'pending');
        assert.equal(row.executable, true);
        assert.equal(row.blocker, null);
        assert.equal(row.expired, false);
        assert.equal(row.ttlMs, 24 * HOUR);
        assert.equal(Date.parse(row.expiresAt), Date.parse(row.acceptedAt) + 24 * HOUR);
        assert.equal(row.device.deviceId, phone.deviceId);
        assert.equal(row.device.state, 'active');
        assert.equal(row.device.label, 'W251 Auth iPhone');
        assert.equal(row.device.name, 'W251 Auth iPhone');
        assert.deepEqual([...row.device.scopes].sort(), ['submit_prompts', 'view'].sort());
        assert.ok(Array.isArray(r.body.projects));
        assert.ok(r.body.projects.some((p) => p.id === projectId && p.name === 'W251 inbox project'));
        assert.ok(r.body.executableKinds.includes('submit_prompt'));
        assert.ok(r.body.dedicatedFlowKinds.includes('approve_scoped'));
        assert.ok(r.body.dedicatedFlowKinds.includes('emergency_stop'));
        // GET /commands keeps its existing shape and carries the same additive inbox.
        r = await request(app, 'GET', '/api/v1/remote-control/commands', { cookie: owner.cookie });
        assert.equal(r.status, 200);
        assert.equal(r.body.commands[0].status, 'pending');
        assert.equal(r.body.inbox.count, 1);
        assert.equal(r.body.inbox.commands[0].clientCommandId, 'w251-e2e-1');
        assert.ok(r.body.inbox.projects.some((p) => p.id === projectId));

        // No prompt exists before the owner explicitly executes.
        assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 0);

        // --- execute requires explicit confirm + explicit owner-chosen project --
        r = await request(app, 'POST',
          `/api/v1/remote-control/command-inbox/${phone.deviceId}/w251-e2e-1/execute`,
          { cookie: owner.cookie, body: { projectId } });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'command_confirmation_required');
        r = await executeCommand(app, owner.cookie, phone.deviceId, 'w251-e2e-1', { projectId: '' });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'command_project_required');
        r = await executeCommand(app, owner.cookie, phone.deviceId, 'w251-e2e-1', { projectId: 'p_does_not_exist' });
        assert.equal(r.status, 404);
        assert.equal(r.body.code, 'command_project_not_found');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 0);
        // Body-supplied actor fields are ignored: the owner actor is server-derived.
        r = await executeCommand(app, owner.cookie, phone.deviceId, 'w251-e2e-1', {
          projectId, executedBy: 'spoofed', actorId: 'spoofed', owner: 'spoofed',
        });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.executedBy, ownerActor);
        assert.equal(r.body.receipt.executedBy, ownerActor);
        assert.equal(r.body.idempotent, false);
        assert.ok(r.body.prompt && typeof r.body.prompt.id === 'string');
        assert.equal(r.body.prompt.projectId, projectId);
        const promptId = r.body.prompt.id;

        // --- the prompt is the real durable prompt_runs/conversation row ------
        const derived = v7CommandInboxPromptCommandId(phone.deviceId, 'w251-e2e-1');
        const rows = promptRowsByCommand(db, derived);
        assert.equal(rows.length, 1, 'exactly one prompt for this command');
        const pr = rows[0];
        assert.equal(pr.id, promptId);
        assert.equal(pr.project_id, projectId);
        assert.equal(pr.prompt_text, 'W251 inbox prompt');
        assert.equal(JSON.parse(pr.metadata_json).commandId, derived);
        assert.ok(pr.conversation_id);
        const conv = db.prepare('SELECT id, project_id FROM conversations WHERE id = ?').get(pr.conversation_id);
        assert.ok(conv, 'conversation created with the prompt');
        assert.equal(conv.project_id, projectId);
        assert.ok(['queued', 'waiting'].includes(pr.status), `prompt status ${pr.status}`);
        assert.equal(r.body.receipt.promptId, promptId);
        assert.equal(r.body.receipt.projectId, projectId);
        assert.equal(r.body.receipt.conversationId, pr.conversation_id);
        assert.equal(r.body.receipt.kind, 'prompt_created');

        // Inbox no longer lists it; the command list shows the host receipt.
        r = await ownerInbox(app, owner.cookie);
        assert.equal(r.status, 200);
        assert.equal(r.body.count, 0);
        r = await request(app, 'GET', '/api/v1/remote-control/commands', { cookie: owner.cookie });
        const settledRecord = r.body.commands.find((c) => c.clientCommandId === 'w251-e2e-1');
        assert.equal(settledRecord.status, 'executed');
        assert.equal(settledRecord.executed, true);
        assert.equal(settledRecord.receipt.promptId, promptId);
        assert.equal(r.body.inbox.count, 0);

        // --- mobile polling sees executed only with the receipt -----------------
        r = await request(app, 'GET',
          `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=w251-e2e-1`,
          { token: phone.credential });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.promptId, promptId);
        assert.equal(r.body.view.executed, true);
        assert.equal(r.body.view.displayStatus, 'executed');

        // --- /sync replay contains command.settled with the receipt -----------
        r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
          token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 },
        });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.gap, false);
        const settledEvent = (r.body.replayed || []).find((ev) => ev.type === 'command.settled'
          && ev.payload && ev.payload.clientCommandId === 'w251-e2e-1');
        assert.ok(settledEvent, 'replayed command.settled event');
        assert.equal(settledEvent.payload.executed, true);
        assert.equal(settledEvent.payload.outcome, 'executed');
        assert.equal(settledEvent.payload.receipt.promptId, promptId);

        // --- refreshed mobile snapshot shows the created prompt in its queue ---
        r = await request(app, 'GET',
          `/api/v1/remote-mobile/snapshot?connectionId=${encodeURIComponent(phone.connectionId)}&refresh=1`,
          { token: phone.credential });
        assert.equal(r.status, 200, r.text);
        const queueItems = r.body.data.mobileView.queue.items;
        assert.ok(queueItems.some((item) => item.id === promptId), 'new prompt appears in mobile queue snapshot');

        // --- duplicate execute / settle after execution is refused (409) ------
        r = await executeCommand(app, owner.cookie, phone.deviceId, 'w251-e2e-1', { projectId });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'command_already_settled');
        r = await rejectCommand(app, owner.cookie, phone.deviceId, 'w251-e2e-1', { reason: 'too late' });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'command_already_settled');
        assert.equal(promptRowsByCommand(db, derived).length, 1, 'still exactly one prompt after retries');

        // --- restart: durable state replays, mobile still sees the receipt ----
        db.close();
        const ctx2 = makeRuntime({
          dir: ctx.dir, dbPath: ctx.dbPath, clock,
          extra: { authTestIdp: provider },
        });
        ctx.runtime = ctx2.runtime;
        const { app: app2, db: db2 } = ctx2.runtime;
        const owner2 = await signIn(app2);
        r = await request(app2, 'GET', '/api/v1/remote-control/commands', { cookie: owner2.cookie });
        assert.equal(r.status, 200, r.text);
        const replayed = r.body.commands.find((c) => c.clientCommandId === 'w251-e2e-1');
        assert.equal(replayed.status, 'executed');
        assert.equal(replayed.executed, true);
        assert.equal(replayed.receipt.promptId, promptId);
        assert.equal(r.body.inbox.count, 0, 'settled command is not pending after replay');
        assert.equal(db2.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 1);
        r = await request(app2, 'GET',
          `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=w251-e2e-1`,
          { token: phone.credential });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.command.status, 'executed');
        assert.equal(r.body.command.executed, true);
        assert.equal(r.body.command.receipt.promptId, promptId);
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close?.();
  }
});

// ===========================================================================
// 2. Reject: reason required, server-derived actor, rejected receipt, no prompt.
// ===========================================================================
test('V7 mobile command inbox: Reject with reason settles rejected (never executed), creates no prompt, mobile sees rejected receipt + replay', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db } = ctx.runtime;
    const projectId = await createProject(app, undefined, 'W251 reject project');
    const phone = await pairPhone(app, {
      scopes: ['view', 'submit_prompts'], device: { name: 'W251 Reject Phone', platform: 'android' },
    });
    assert.ok(projectId);
    let r = await phoneSubmitPrompt(app, phone, 'w251-reject-1', 'W251 prompt that the owner rejects');
    assert.equal(r.status, 200, r.text);
    const derived = v7CommandInboxPromptCommandId(phone.deviceId, 'w251-reject-1');

    r = await rejectCommand(app, undefined, phone.deviceId, 'w251-reject-1', { reason: '' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'command_reject_reason_required');
    r = await rejectCommand(app, undefined, phone.deviceId, 'w251-reject-1', { reason: 'x'.repeat(401) });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'command_reject_reason_too_long');
    r = await ownerInbox(app);
    assert.equal(r.body.commands[0].status, 'pending');
    assert.equal(r.body.commands[0].receipt ?? null, null);

    const reason = 'Duplicate request — do not run';
    r = await rejectCommand(app, undefined, phone.deviceId, 'w251-reject-1', {
      reason, rejectedBy: 'spoofed', actorId: 'spoofed', executed: true,
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'rejected');
    assert.equal(r.body.command.executed, false);
    assert.equal(r.body.receipt.kind, 'command_rejected');
    assert.equal(r.body.receipt.status, 'rejected');
    assert.equal(r.body.receipt.outcome, 'rejected');
    assert.equal(r.body.receipt.executed, false);
    assert.equal(r.body.receipt.reason, reason);
    assert.equal(r.body.receipt.rejectedBy, 'bootstrap-owner', 'owner actor is server-derived');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 0, 'reject never creates a prompt');
    assert.equal(promptRowsByCommand(db, derived).length, 0);

    r = await ownerInbox(app);
    assert.equal(r.body.count, 0, 'rejected command leaves the pending inbox');
    r = await request(app, 'GET', '/api/v1/remote-control/commands');
    const record = r.body.commands.find((c) => c.clientCommandId === 'w251-reject-1');
    assert.equal(record.status, 'rejected');
    assert.equal(record.executed, false);
    assert.equal(record.receipt.reason, reason);

    // Mobile poll sees rejected (not executed) with the reason receipt.
    r = await request(app, 'GET',
      `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=w251-reject-1`,
      { token: phone.credential });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'rejected');
    assert.equal(r.body.command.executed, false);
    assert.equal(r.body.command.receipt.reason, reason);

    r = await request(app, 'POST', '/api/v1/remote-mobile/sync', {
      token: phone.credential, body: { connectionId: phone.connectionId, lastAckSeq: 0 },
    });
    const ev = (r.body.replayed || []).find((e) => e.type === 'command.settled' && e.payload.clientCommandId === 'w251-reject-1');
    assert.ok(ev);
    assert.equal(ev.payload.outcome, 'rejected');
    assert.equal(ev.payload.executed, false);
    assert.equal(ev.payload.receipt.reason, reason);

    // Already rejected: reject again and execute are both 409, still no prompt.
    r = await rejectCommand(app, undefined, phone.deviceId, 'w251-reject-1', { reason: 'again' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_already_settled');
    r = await executeCommand(app, undefined, phone.deviceId, 'w251-reject-1', { projectId });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_already_settled');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 0);
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 3. Scopes, expiry, revoked device, dedicated-flow kinds, cross-device ids.
// ===========================================================================
test('V7 mobile command inbox: only active submit_prompts devices within expiry may execute; dedicated kinds stay read-only; cross-device ids are isolated', async () => {
  const clock = { now: BASE };
  const ctx = makeRuntime({ clock, extra: { v7RemoteDispatchEmergencyStops: false } });
  try {
    const { app, db } = ctx.runtime;
    const projectId = await createProject(app, undefined, 'W251 scope project');

    // Two submit_prompts devices may reuse the same clientCommandId; each row is separate.
    const phoneA = await pairPhone(app, { scopes: ['view', 'submit_prompts'], device: { name: 'W251 A', platform: 'ios' } });
    const phoneB = await pairPhone(app, { scopes: ['view', 'submit_prompts'], device: { name: 'W251 B', platform: 'android' } });
    assert.equal((await phoneSubmitPrompt(app, phoneA, 'same-id', 'Prompt from device A')).status, 200);
    assert.equal((await phoneSubmitPrompt(app, phoneB, 'same-id', 'Prompt from device B')).status, 200);

    let r = await ownerInbox(app);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.count, 2);
    const rowA = r.body.commands.find((c) => c.deviceId === phoneA.deviceId);
    const rowB = r.body.commands.find((c) => c.deviceId === phoneB.deviceId);
    assert.ok(rowA && rowB);
    assert.equal(rowA.clientCommandId, 'same-id');
    assert.equal(rowB.clientCommandId, 'same-id');
    assert.equal(rowA.promptText, 'Prompt from device A');
    assert.equal(rowB.promptText, 'Prompt from device B');
    assert.notEqual(v7CommandInboxPromptCommandId(phoneA.deviceId, 'same-id'), v7CommandInboxPromptCommandId(phoneB.deviceId, 'same-id'));

    // Path device mismatch is interchangeable with unknown: 404, no prompt.
    r = await executeCommand(app, undefined, phoneB.deviceId, 'not-a-command-on-b', { projectId });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'command_not_found');

    r = await executeCommand(app, undefined, phoneA.deviceId, 'same-id', { projectId });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.deviceId, phoneA.deviceId);
    assert.equal(promptRowsByCommand(db, v7CommandInboxPromptCommandId(phoneA.deviceId, 'same-id')).length, 1);
    assert.equal(promptRowsByCommand(db, v7CommandInboxPromptCommandId(phoneB.deviceId, 'same-id')).length, 0);
    r = await ownerInbox(app);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.commands[0].deviceId, phoneB.deviceId);
    r = await executeCommand(app, undefined, phoneB.deviceId, 'same-id', { projectId });
    assert.equal(r.status, 200, r.text);
    assert.equal(promptRowsByCommand(db, v7CommandInboxPromptCommandId(phoneB.deviceId, 'same-id')).length, 1);

    // A view-only credential cannot submit, so it can never produce an executable row.
    const viewOnly = await pairPhone(app, { scopes: ['view'], device: { name: 'W251 View', platform: 'ios' } });
    r = await phoneSubmitPrompt(app, viewOnly, 'view-cmd', 'View only prompt');
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scope_denied');
    r = await ownerInbox(app);
    assert.equal(r.body.commands.some((c) => c.deviceId === viewOnly.deviceId), false);

    // approve_scoped is accepted as a pending command but is read-only in the inbox.
    const approver = await pairPhone(app, {
      scopes: ['view', 'approve_scoped'], device: { name: 'W251 Approver', platform: 'ios' },
      confirmBody: { approvalScopeIds: ['approval-scope-w251'] },
    });
    r = await request(app, 'POST', '/api/v1/remote-mobile/commands', {
      token: approver.credential,
      body: {
        connectionId: approver.connectionId, clientCommandId: 'approve-cmd', kind: 'approve_scoped',
        payload: { approvalId: 'appr-w251', scopeId: 'approval-scope-w251' },
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'pending');
    r = await ownerInbox(app);
    let approveRow = r.body.commands.find((c) => c.clientCommandId === 'approve-cmd');
    assert.ok(approveRow, 'approve_scoped pending row is listed');
    assert.equal(approveRow.kind, 'approve_scoped');
    assert.equal(approveRow.executable, false);
    assert.equal(approveRow.readOnly, true);
    assert.equal(approveRow.blocker, 'dedicated_flow_required');
    assert.equal(approveRow.promptText, null);
    r = await executeCommand(app, undefined, approver.deviceId, 'approve-cmd', { projectId });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_not_executable');
    r = await rejectCommand(app, undefined, approver.deviceId, 'approve-cmd', { reason: 'no' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_not_executable');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 2, 'approve_scoped created no prompt');

    // emergency_stop is also a dedicated flow; with dispatch disabled it stays pending & read-only.
    const stopper = await pairPhone(app, {
      scopes: ['view', 'submit_prompts', 'emergency_stop'], device: { name: 'W251 Stop', platform: 'ios' },
    });
    r = await request(app, 'POST', '/api/v1/remote-mobile/emergency-stop', {
      token: stopper.credential,
      body: {
        connectionId: stopper.connectionId, clientCommandId: 'emergency-cmd',
        scope: { type: 'workspace', id: ctx.runtime.bootstrap.workspaceId },
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'pending');
    r = await ownerInbox(app);
    const emergencyRow = r.body.commands.find((c) => c.clientCommandId === 'emergency-cmd');
    assert.ok(emergencyRow, 'emergency_stop pending row is listed');
    assert.equal(emergencyRow.kind, 'emergency_stop');
    assert.equal(emergencyRow.executable, false);
    assert.equal(emergencyRow.readOnly, true);
    assert.equal(emergencyRow.blocker, 'dedicated_flow_required');
    r = await executeCommand(app, undefined, stopper.deviceId, 'emergency-cmd', { projectId });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_not_executable');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 2);

    // Expiry: after 24h the pending submit_prompt is no longer executable (409) and creates no prompt.
    r = await phoneSubmitPrompt(app, phoneA, 'expired-cmd', 'Prompt that expires before execution');
    assert.equal(r.status, 200, r.text);
    const submittedAt = clock.now;
    r = await ownerInbox(app);
    let expiredRow = r.body.commands.find((c) => c.clientCommandId === 'expired-cmd');
    assert.ok(expiredRow);
    assert.equal(expiredRow.executable, true);
    assert.equal(Date.parse(expiredRow.expiresAt), submittedAt + 24 * HOUR);
    clock.now = submittedAt + 24 * HOUR + 1;
    r = await ownerInbox(app);
    expiredRow = r.body.commands.find((c) => c.clientCommandId === 'expired-cmd');
    assert.equal(expiredRow.expired, true);
    assert.equal(expiredRow.executable, false);
    assert.equal(expiredRow.blocker, 'command_expired');
    r = await executeCommand(app, undefined, phoneA.deviceId, 'expired-cmd', { projectId });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_expired');
    const expiredDerived = v7CommandInboxPromptCommandId(phoneA.deviceId, 'expired-cmd');
    assert.equal(promptRowsByCommand(db, expiredDerived).length, 0);
    // An expired pending command may still be rejected (safe) and never creates a prompt.
    r = await rejectCommand(app, undefined, phoneA.deviceId, 'expired-cmd', { reason: 'expired before review' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'rejected');
    assert.equal(promptRowsByCommand(db, expiredDerived).length, 0);

    // Revoking the device blocks execution but the owner can still reject the pending command.
    r = await phoneSubmitPrompt(app, phoneA, 'revoked-cmd', 'Prompt queued before the device was revoked');
    assert.equal(r.status, 200, r.text);
    r = await request(app, 'POST', `/api/v1/remote-control/devices/${encodeURIComponent(phoneA.deviceId)}/revoke`, { body: {} });
    assert.equal(r.status, 200, r.text);
    r = await ownerInbox(app);
    const revokedRow = r.body.commands.find((c) => c.clientCommandId === 'revoked-cmd');
    assert.ok(revokedRow, 'pending command remains listed after revoke');
    assert.equal(revokedRow.executable, false);
    assert.equal(revokedRow.blocker, 'device_inactive');
    assert.equal(revokedRow.device.state, 'revoked');
    r = await executeCommand(app, undefined, phoneA.deviceId, 'revoked-cmd', { projectId });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_device_inactive');
    assert.equal(promptRowsByCommand(db, v7CommandInboxPromptCommandId(phoneA.deviceId, 'revoked-cmd')).length, 0);
    r = await rejectCommand(app, undefined, phoneA.deviceId, 'revoked-cmd', { reason: 'device revoked' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.command.status, 'rejected');
    assert.equal(r.body.command.executed, false);
    // Mobile bearer is now revoked (existing transport rule).
    r = await request(app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phoneA.connectionId)}`, { token: phoneA.credential });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'credential_revoked');
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 4. Project/workspace validation, race/double-click, failure & ack recovery,
//    oversized prompt after redaction.
// ===========================================================================
test('V7 mobile command inbox: project ownership/workspace checks, double-click race yields one prompt, prompt failure keeps pending, ack failure retry recovers the one prompt, oversize post-redaction prompt refused', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db } = ctx.runtime;
    const projectId = await createProject(app, undefined, 'W251 race project one');
    const projectTwo = await createProject(app, undefined, 'W251 race project two');
    const otherTenantProject = createOtherTenantProject(ctx.runtime);
    const phone = await pairPhone(app, { scopes: ['view', 'submit_prompts'], device: { name: 'W251 Race Phone', platform: 'ios' } });

    // --- project / workspace validation -----------------------------------
    let r = await phoneSubmitPrompt(app, phone, 'project-cmd', 'Project validation prompt');
    assert.equal(r.status, 200, r.text);
    const projectCommandId = v7CommandInboxPromptCommandId(phone.deviceId, 'project-cmd');

    r = await executeCommand(app, undefined, phone.deviceId, 'project-cmd', { projectId: otherTenantProject });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'command_project_not_found');
    r = await executeCommand(app, undefined, phone.deviceId, 'project-cmd', { projectId, workspaceId: 'w_not_this_workspace' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'command_project_workspace_mismatch');
    assert.equal(promptRowsByCommand(db, projectCommandId).length, 0);
    r = await ownerInbox(app);
    assert.equal(r.body.commands.find((c) => c.clientCommandId === 'project-cmd').status, 'pending', 'failed validation leaves the command pending, no receipt');
    assert.equal(r.body.projects.some((p) => p.id === otherTenantProject), false, 'foreign-tenant project is not offered');
    r = await executeCommand(app, undefined, phone.deviceId, 'project-cmd', { projectId, workspaceId: ctx.runtime.bootstrap.workspaceId });
    assert.equal(r.status, 200, r.text);
    assert.equal(promptRowsByCommand(db, projectCommandId).length, 1);
    assert.equal(promptRowsByCommand(db, projectCommandId)[0].project_id, projectId);

    // --- concurrent double click: exactly one 200, one 409, one prompt ------
    r = await phoneSubmitPrompt(app, phone, 'race-cmd', 'Race prompt');
    assert.equal(r.status, 200, r.text);
    const raceDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'race-cmd');
    const [raceA, raceB] = await Promise.all([
      executeCommand(app, undefined, phone.deviceId, 'race-cmd', { projectId }),
      executeCommand(app, undefined, phone.deviceId, 'race-cmd', { projectId }),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [200, 409], `double click statuses ${JSON.stringify([raceA.body, raceB.body])}`);
    const raceError = raceA.status === 409 ? raceA : raceB;
    assert.ok(['command_already_settled', 'command_execution_in_progress'].includes(raceError.body.code));
    assert.equal(promptRowsByCommand(db, raceDerived).length, 1, 'double click created exactly one prompt');
    r = await executeCommand(app, undefined, phone.deviceId, 'race-cmd', { projectId: projectTwo });
    assert.equal(r.status, 409, 'a later retry cannot create a second prompt');
    assert.equal(promptRowsByCommand(db, raceDerived).length, 1);
    assert.equal(promptRowsByCommand(db, raceDerived)[0].project_id, projectId, 'the original target kept');

    // --- prompt creation fails: stays pending, no receipt, no prompt -------
    r = await phoneSubmitPrompt(app, phone, 'fail-cmd', 'Prompt that first fails to create');
    assert.equal(r.status, 200, r.text);
    const failDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'fail-cmd');
    const originalRequest = app.request.bind(app);
    let failPromptOnce = true;
    app.request = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url ? String(input.url) : String(input));
      if (failPromptOnce && init && init.method === 'POST' && url.endsWith('/api/v1/prompts')) {
        failPromptOnce = false;
        return new Response(JSON.stringify({ error: 'simulated prompt creation failure', code: 'test/forced-prompt-failure' }), {
          status: 500, headers: { 'content-type': 'application/json' },
        });
      }
      return originalRequest(input, init);
    };
    try {
      r = await executeCommand(app, undefined, phone.deviceId, 'fail-cmd', { projectId });
      assert.equal(r.status, 502, r.text);
      assert.equal(r.body.code, 'test/forced-prompt-failure');
      assert.equal(r.body.settled, false);
      assert.equal(r.body.promptCreated, false);
    } finally {
      app.request = originalRequest;
    }
    assert.equal(promptRowsByCommand(db, failDerived).length, 0, 'failed creation leaves no prompt');
    r = await ownerInbox(app);
    let failedRow = r.body.commands.find((c) => c.clientCommandId === 'fail-cmd');
    assert.equal(failedRow.status, 'pending');
    assert.ok(failedRow.executable, 'still executable after a failed attempt');
    r = await request(app, 'GET', '/api/v1/remote-control/commands');
    let failedRecord = r.body.commands.find((c) => c.clientCommandId === 'fail-cmd');
    assert.equal(failedRecord.status, 'pending');
    assert.equal(failedRecord.receipt, null);
    assert.equal(failedRecord.executed, false);
    // Retry succeeds and creates exactly one prompt.
    r = await executeCommand(app, undefined, phone.deviceId, 'fail-cmd', { projectId });
    assert.equal(r.status, 200, r.text);
    assert.equal(promptRowsByCommand(db, failDerived).length, 1);
    assert.equal(promptRowsByCommand(db, failDerived)[0].project_id, projectId);

    // --- prompt commits then acknowledgeCommand fails: pending NO receipt ----
    r = await phoneSubmitPrompt(app, phone, 'ackfail-cmd', 'Prompt that commits before receipt');
    assert.equal(r.status, 200, r.text);
    const ackFailDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'ackfail-cmd');
    const service = ctx.runtime.v7RemoteRuntime.service;
    const originalAck = service.acknowledgeCommand;
    let failAckOnce = true;
    service.acknowledgeCommand = (input = {}) => {
      if (failAckOnce && input.clientCommandId === 'ackfail-cmd') {
        failAckOnce = false;
        throw new Error('simulated receipt persistence failure');
      }
      return originalAck(input);
    };
    try {
      r = await executeCommand(app, undefined, phone.deviceId, 'ackfail-cmd', { projectId });
      assert.equal(r.status, 500, r.text);
      assert.equal(promptRowsByCommand(db, ackFailDerived).length, 1, 'the prompt did commit exactly once');
      r = await request(app, 'GET', '/api/v1/remote-control/commands');
      let ackFailRecord = r.body.commands.find((c) => c.clientCommandId === 'ackfail-cmd');
      assert.equal(ackFailRecord.status, 'pending', 'no false executed receipt');
      assert.equal(ackFailRecord.receipt, null);
      assert.equal(ackFailRecord.executed, false);
      r = await request(app, 'GET',
        `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=ackfail-cmd`,
        { token: phone.credential });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.command.executed, false, 'mobile must not see executed before the receipt is recorded');
      assert.equal(r.body.view.executed, false);
    } finally {
      service.acknowledgeCommand = originalAck;
    }
    // Retry (even with a different project): settle the ONE existing prompt, do not create another.
    r = await executeCommand(app, undefined, phone.deviceId, 'ackfail-cmd', { projectId: projectTwo });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.idempotent, true);
    assert.equal(r.body.command.status, 'executed');
    assert.equal(r.body.command.executed, true);
    assert.equal(r.body.prompt.projectId, projectId, 'settled the original already-created prompt');
    assert.equal(promptRowsByCommand(db, ackFailDerived).length, 1, 'recovery retry did not create a second prompt');
    assert.equal(promptRowsByCommand(db, ackFailDerived)[0].project_id, projectId);
    r = await request(app, 'GET',
      `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=ackfail-cmd`,
      { token: phone.credential });
    assert.equal(r.body.command.executed, true);
    assert.equal(typeof r.body.command.receipt.promptId, 'string');

    // --- execution-time prompt size re-validation (after payload redaction) --
    // 20,000 chars passes submitCommand's raw length check; redaction expands
    // `password=a` to `password=[REDACTED:secret]`, so the STORED prompt is
    // > 20,000 chars and the inbox must refuse it at execute time.
    const oversized = `${'x'.repeat(20_000 - ' password=a'.length)} password=a`;
    assert.equal(oversized.length, 20_000);
    r = await phoneSubmitPrompt(app, phone, 'size-cmd', oversized);
    assert.equal(r.status, 200, r.text);
    r = await ownerInbox(app);
    const sizeRow = r.body.commands.find((c) => c.clientCommandId === 'size-cmd');
    assert.ok(sizeRow, 'oversized stored command is still listed');
    assert.ok(sizeRow.promptLength > 20_000, `redacted stored prompt length ${sizeRow.promptLength}`);
    assert.equal(sizeRow.promptText.includes('password=[REDACTED:secret]'), true, 'owner sees the redacted prompt text');
    assert.equal(sizeRow.executable, false);
    assert.equal(sizeRow.blocker, 'prompt_too_long');
    r = await executeCommand(app, undefined, phone.deviceId, 'size-cmd', { projectId });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'command_prompt_too_long');
    const sizeDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'size-cmd');
    assert.equal(promptRowsByCommand(db, sizeDerived).length, 0);
    r = await request(app, 'GET', '/api/v1/remote-control/commands');
    assert.equal(r.body.commands.find((c) => c.clientCommandId === 'size-cmd').status, 'pending');
    // 20,001 raw chars is refused by the core at submission; no command row is created.
    r = await phoneSubmitPrompt(app, phone, 'size-too-long', 'y'.repeat(20_001));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'prompt_too_long');
    assert.equal(ctx.runtime.v7RemoteRuntime.service.listCommands({ deviceId: phone.deviceId })
      .some((c) => c.clientCommandId === 'size-too-long'), false);
    r = await rejectCommand(app, undefined, phone.deviceId, 'size-cmd', { reason: 'prompt exceeds execution limit after redaction' });
    assert.equal(r.status, 200);
    assert.equal(r.body.command.status, 'rejected');

    // --- concurrent execute vs reject: exactly one settles, no mixed state --
    r = await phoneSubmitPrompt(app, phone, 'race-settle', 'Execute versus reject race prompt');
    assert.equal(r.status, 200, r.text);
    const raceSettleDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'race-settle');
    const [execRes, rejectRes] = await Promise.all([
      executeCommand(app, undefined, phone.deviceId, 'race-settle', { projectId }),
      rejectCommand(app, undefined, phone.deviceId, 'race-settle', { reason: 'owner changed mind' }),
    ]);
    if (execRes.status === 200) {
      assert.equal(rejectRes.status, 409, JSON.stringify(rejectRes.body));
      assert.equal(promptRowsByCommand(db, raceSettleDerived).length, 1);
      r = await request(app, 'GET', '/api/v1/remote-control/commands');
      assert.equal(r.body.commands.find((c) => c.clientCommandId === 'race-settle').status, 'executed');
    } else {
      assert.equal(execRes.status, 409, JSON.stringify(execRes.body));
      assert.equal(rejectRes.status, 200, JSON.stringify(rejectRes.body));
      assert.equal(promptRowsByCommand(db, raceSettleDerived).length, 0);
      r = await request(app, 'GET', '/api/v1/remote-control/commands');
      assert.equal(r.body.commands.find((c) => c.clientCommandId === 'race-settle').status, 'rejected');
    }

    // --- concurrent execute vs revoke: revoke cannot allow a prompt after it
    // wins; if execute already took the lock, revoke gets 409 and can retry.
    r = await phoneSubmitPrompt(app, phone, 'race-revoke', 'Execute versus revoke race prompt');
    assert.equal(r.status, 200, r.text);
    const raceRevokeDerived = v7CommandInboxPromptCommandId(phone.deviceId, 'race-revoke');
    const [execRes2, revokeRes] = await Promise.all([
      executeCommand(app, undefined, phone.deviceId, 'race-revoke', { projectId }),
      request(app, 'POST', `/api/v1/remote-control/devices/${encodeURIComponent(phone.deviceId)}/revoke`, { body: {} }),
    ]);
    if (execRes2.status === 200) {
      assert.equal(revokeRes.status, 409, JSON.stringify(revokeRes.body));
      assert.equal(revokeRes.body.code, 'command_execution_in_progress');
      assert.equal(promptRowsByCommand(db, raceRevokeDerived).length, 1);
      const retryRevoke = await request(app, 'POST', `/api/v1/remote-control/devices/${encodeURIComponent(phone.deviceId)}/revoke`, { body: {} });
      assert.equal(retryRevoke.status, 200, retryRevoke.text);
    } else {
      assert.equal(execRes2.status, 409, JSON.stringify(execRes2.body));
      assert.equal(['command_device_inactive', 'command_execution_in_progress'].includes(execRes2.body.code), true, JSON.stringify(execRes2.body));
      assert.equal(revokeRes.status, 200, JSON.stringify(revokeRes.body));
      assert.equal(promptRowsByCommand(db, raceRevokeDerived).length, 0);
    }
    r = await executeCommand(app, undefined, phone.deviceId, 'race-revoke', { projectId });
    assert.equal(r.status, 409, 'after revocation the command cannot execute');
    assert.equal(promptRowsByCommand(db, raceRevokeDerived).length, execRes2.status === 200 ? 1 : 0);
  } finally {
    closeRuntime(ctx);
  }
});

// ===========================================================================
// 5. Static UI contract for the Settings → Remote Control inbox rows.
// ===========================================================================
test('V7 mobile command inbox: Settings Remote Control source ships pending inbox rows with Execute once confirm, Reject reason and read-only dedicated-flow rows; no timers/storage/ack route', async () => {
  const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
  const a = source.indexOf('// V7 D3 — Settings → Remote Control');
  const b = source.indexOf('// V6.5 — Settings → Models: auto-detected', a);
  assert.ok(a >= 0 && b > a);
  const block = source.slice(a, b);
  for (const needle of [
    'data-remote-inbox-row="', 'data-remote-inbox-execute="', 'data-remote-inbox-reject="',
    'data-remote-inbox-project="', 'data-remote-inbox-reason="',
    'data-remote-section="command-inbox"', "commandInboxBase: '/api/v1/remote-control/command-inbox'",
    'Execute once', 'Reject with reason', 'dedicated flow', 'data-remote-inbox-readonly="1"',
    'Command inbox — pending owner action',
  ]) assert.ok(block.includes(needle), `Remote Control UI source ships ${needle}`);
  for (const needle of ['/execute', '/reject', '/command-inbox']) assert.ok(block.includes(needle), `UI calls ${needle}`);
  assert.equal(block.includes('/ack'), false, 'no legacy command acknowledgement route in the UI block');
  assert.equal(block.includes('setTimeout'), false, 'remote card adds no timer');
  assert.equal(block.includes('setInterval'), false, 'remote card adds no interval');
  assert.equal(block.includes('localStorage'), false, 'no credential/token storage in localStorage');
  assert.equal(block.includes('sessionStorage'), false, 'no credential/token storage in sessionStorage');
  assert.equal(block.includes("fetch('https://"), false, 'no external API host');
  assert.equal(block.includes('strong-confirmations'), false, 'no strong-confirmation proof request');
  assert.equal(block.includes('snapshot/refresh'), false, 'no snapshot refresh control');
  assert.equal(block.includes('/events'), false, 'no event publish control');
  // The historical commands list stays read-only with no per-row buttons or
  // acknowledgement controls (existing pinned contract); the inbox is its own
  // adjacent section with explicit one-time owner actions.
  assert.ok(block.includes('Commands — read only'), 'the history list keeps its read-only heading');
  assert.ok(block.includes('data-remote-command-executed'), 'history rows still show host-recorded executed state');
  assert.equal(block.includes('data-remote-command-ack'), false, 'no command acknowledgement control');
  assert.ok(css.includes('.v7r-inbox-prompt'), 'inbox prompt style shipped');
  assert.ok(css.includes('.v7r-inbox-form'), 'inbox form style shipped');
  assert.ok(css.includes('@media (max-width: 620px)'), 'responsive rules stay');
});
