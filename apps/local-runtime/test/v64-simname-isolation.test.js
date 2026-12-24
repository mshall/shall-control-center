// V6.5 A05 — similar-name account / workspace / provider-account isolation.
//
// Real auth-gated createApp + real temp SQLite (migrations through 0065) + the
// real loopback test IdP (imported HERE only; SHALL_TEST_ONLY_IDP=1 at
// construction time). No real Google account, vendor network, production data
// or owner environment is used.
//
// Principals:
//   O = instance owner account (linked to bootstrap.owner, the documented
//       legacy superuser; used only for positive controls and to document
//       owner-legacy breadth — never as one of the A/B/C isolation pair)
//   A = org_owner of its own organization (same tenant): "Shall Owner"
//   B = org_owner of its own organization (same tenant): "Shall Owner 2"
//   C = org_owner of its own organization (same tenant): "Shall Ownеr"
//       (the е is U+0435 CYRILLIC SMALL LETTER IE — a visual lookalike)
//
// All three organizations live in the SAME tenant, so tenant-wide predicates
// alone can never be the reason a row is visible. Workspace / project / prompt
// / goal / conversation / backlog / notification names are byte-for-byte
// identical for A and B and lookalike for C: only opaque ids and DB-derived
// ownership decide which rows a principal receives.
//
// The opt-in live Chromium suite (SHALL_V64_SIMNAME_E2E=1, skipped by default)
// signs two separate browser contexts in through the real IdP, exercises the
// sidebar, the command-palette search, the conversation list, the backlog
// search and a per-account prompt draft, and asserts the other account's
// similar names never appear in the DOM / localStorage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createPromptEditorCore } from '../src/editor/prompt-editor-core.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w139simname.apps.googleusercontent.com';
const CLIENT_SECRET = 'w139-simname-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43139/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const TOKEN = 'SIMNAME-SHARED-TOKEN-139';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V64_SIMNAME_E2E === '1';
const LIVE_SCREENSHOT_DIR_RAW = process.env.SHALL_V64_SIMNAME_E2E_SCREENSHOT_DIR || '';
const LIVE_EVIDENCE_RAW = process.env.SHALL_V64_SIMNAME_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const LIVE_SKIP = !RUN_LIVE
  ? 'opt-in live Chromium similar-name E2E: set SHALL_V64_SIMNAME_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitUntil(check, { timeout = 30000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let ok = false;
    try { ok = await check(); } catch { ok = false; }
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w139-simname-owner', email: 'platform.owner@example.invalid', email_verified: true,
  name: 'Platform Owner', picture: 'https://example.invalid/w139-owner.png',
});
// Deliberately confusable: B appends " 2" / uses a +2 email alias; C uses the
// Cyrillic е in both display name and email local part. None of this is ever
// used as an authorization key — shares only accept the exact opaque accountId.
const USERS = Object.freeze({
  a: Object.freeze({ sub: 'google-sub-w139-simname-a', email: 'shall.owner@example.invalid', email_verified: true,
    name: 'Shall Owner', picture: 'https://example.invalid/w139-a.png' }),
  b: Object.freeze({ sub: 'google-sub-w139-simname-b', email: 'shall.owner+2@example.invalid', email_verified: true,
    name: 'Shall Owner 2', picture: 'https://example.invalid/w139-b.png' }),
  c: Object.freeze({ sub: 'google-sub-w139-simname-c', email: 'shall.own\u0435r@example.invalid', email_verified: true,
    name: 'Shall Own\u0435r', picture: 'https://example.invalid/w139-c.png' }),
});
const IDP_USERS = [OWNER_USER, USERS.a, USERS.b, USERS.c];

const NAMES = Object.freeze({
  a: Object.freeze({ workspace: 'Shall Owner Launch', project: 'Shall Owner Launch Project',
    prompt: 'Shall Owner Launch Prompt', goal: 'Shall Owner Launch Goal',
    conversation: 'Shall Owner Launch Chat', backlog: 'Shall Owner Launch Backlog',
    notification: 'Shall Owner Launch Notification' }),
  // Byte-for-byte identical names to A: any query that matches by name alone
  // would return both rows (and any count would leak).
  b: Object.freeze({ workspace: 'Shall Owner Launch', project: 'Shall Owner Launch Project',
    prompt: 'Shall Owner Launch Prompt', goal: 'Shall Owner Launch Goal',
    conversation: 'Shall Owner Launch Chat', backlog: 'Shall Owner Launch Backlog',
    notification: 'Shall Owner Launch Notification' }),
  c: Object.freeze({ workspace: 'Shall Own\u0435r Launch', project: 'Shall Own\u0435r Launch Project',
    prompt: 'Shall Own\u0435r Launch Prompt', goal: 'Shall Own\u0435r Launch Goal',
    conversation: 'Shall Own\u0435r Launch Chat', backlog: 'Shall Own\u0435r Launch Backlog',
    notification: 'Shall Own\u0435r Launch Notification' }),
});

// Distinct collection sizes per account so a count that includes another
// account's rows is visibly wrong (not a coincidence of equal numbers).
const COUNTS = Object.freeze({
  a: Object.freeze({ prompts: 2, goals: 1, knowledge: 1, approvals: 1, nodes: 1, workItems: 1, conversations: 1 }),
  b: Object.freeze({ prompts: 3, goals: 2, knowledge: 2, approvals: 2, nodes: 2, workItems: 2, conversations: 2 }),
  c: Object.freeze({ prompts: 4, goals: 3, knowledge: 3, approvals: 3, nodes: 3, workItems: 3, conversations: 3 }),
});
const PROMPT_STATUSES = Object.freeze({
  a: ['completed', 'queued'],
  b: ['running', 'queued', 'queued'],
  c: ['waiting', 'queued', 'running', 'completed'],
});
const PROMPT_COUNTS = Object.freeze({
  a: { total: 2, queued: 1, waiting: 0, running: 0 },
  b: { total: 3, queued: 2, waiting: 0, running: 1 },
  c: { total: 4, queued: 1, waiting: 1, running: 1 },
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

async function startIdp(redirectUri = REDIRECT_URI) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri, clientSecret: CLIENT_SECRET,
      users: IDP_USERS, issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempSimnameDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w139-simname-'));
  return { dir, dbPath: join(dir, 'simname.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

async function withSimnameRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempSimnameDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try { await run(runtime, temp); }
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

async function api(app, method, path, cookie, body) {
  const res = await requestWithCookie(app, method, path, { cookie, body });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, body: json, text, headers: res.headers };
}

const get = (app, path, cookie) => api(app, 'GET', path, cookie);
const post = (app, path, cookie, body) => api(app, 'POST', path, cookie, body ?? {});

async function signIn(app, testUser) {
  const start = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieInfo(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  url.searchParams.set('test_user', String(testUser));
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback test IdP authorize status ${idpResponse.status}`);
  const callback = new URL(idpResponse.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieInfo(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w139-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w139-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w139-test-verified-identity' },
  });
}

// Create the four principals (O instance owner + A/B/C org owners with
// similar names, all in the same tenant) and sign each in through the loopback
// IdP. Organizations/users/workspaces/projects are inserted directly (the
// same pattern as the earlier w104/w120/w132 isolation suites) so ids and
// names are deterministic; everything below this point is driven over HTTP.
async function seedPrincipals(runtime) {
  const db = runtime.db;
  const ownerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const tenantId = ownerRow.tenant_id;
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id, key: 'w139-link-owner' });

  const orgId = (key) => `o_w139_${key}`;
  const userId = (key) => `u_w139_${key}`;
  const workspaceId = (key) => `w_w139_${key}`;
  const projectId = (key) => `p_w139_${key}`;

  for (const key of ['a', 'b', 'c']) {
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(orgId(key), tenantId, `Shall Owner Similar Org ${key.toUpperCase()}`);
    db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES (?,?,?,?,?,?)`)
      .run(userId(key), tenantId, USERS[key].email, USERS[key].name, 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(orgId(key), userId(key), 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(workspaceId(key), orgId(key), NAMES[key].workspace);
    db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
      .run(projectId(key), workspaceId(key), NAMES[key].project, 'greenfield', 'active');
    await linkIdentity(runtime, { subject: USERS[key].sub, ownerUserId: userId(key), key: `w139-link-${key}` });
  }

  // A deterministic project inside the instance owner's own bootstrap
  // workspace (used for positive controls on owner-legacy routes only).
  const ownerProjectId = 'p_w139_owner';
  db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(ownerProjectId, runtime.bootstrap.workspaceId, 'Platform Owner Launch Project', 'greenfield', 'active');

  const ownerSession = await signIn(runtime.app, 0);
  const aSession = await signIn(runtime.app, 1);
  const bSession = await signIn(runtime.app, 2);
  const cSession = await signIn(runtime.app, 3);

  const meOf = async (session) => {
    const res = await get(runtime.app, '/api/v1/auth/me', session.cookie);
    assert.equal(res.status, 200, `auth/me failed: ${res.text}`);
    return res.body;
  };
  const [ownerBody, aBody, bBody, cBody] = await Promise.all(
    [meOf(ownerSession), meOf(aSession), meOf(bSession), meOf(cSession)]);
  const ownerMe = ownerBody.principal;
  const aMe = aBody.principal;
  const bMe = bBody.principal;
  const cMe = cBody.principal;
  for (const [label, me] of [['A', aMe], ['B', bMe], ['C', cMe]]) {
    assert.equal(me.tenantId, tenantId, `${label} is in the same tenant for the tenant-predicate test`);
    assert.equal(me.accountId, `acc_u_w139_${label.toLowerCase()}`, `${label} got its own normalized account`);
  }
  assert.equal(new Set([ownerMe.accountId, aMe.accountId, bMe.accountId, cMe.accountId]).size, 4,
    'all four accounts are distinct');
  // Additive UI capability hint from /auth/me: only the linked bootstrap
  // owner account is the instance owner; org_owner is NOT enough.
  assert.equal(ownerBody.isInstanceOwner, true, 'instance owner hint is true for O');
  assert.equal(aBody.isInstanceOwner, false, 'A is not the instance owner');
  assert.equal(bBody.isInstanceOwner, false, 'B is not the instance owner');
  assert.equal(cBody.isInstanceOwner, false, 'C is not the instance owner');

  const principal = (session, me, key, isInstanceOwner) => ({
    key, cookie: session.cookie,
    accountId: me.accountId, userId: me.userId, tenantId: me.tenantId,
    displayName: me.displayName, email: me.email,
    isInstanceOwner,
    orgId: key === 'owner' ? undefined : orgId(key),
    workspaceId: key === 'owner' ? runtime.bootstrap.workspaceId : workspaceId(key),
    projectId: key === 'owner' ? ownerProjectId : projectId(key),
  });

  return {
    owner: principal(ownerSession, ownerMe, 'owner', ownerBody.isInstanceOwner),
    a: principal(aSession, aMe, 'a', aBody.isInstanceOwner),
    b: principal(bSession, bMe, 'b', bBody.isInstanceOwner),
    c: principal(cSession, cMe, 'c', cBody.isInstanceOwner),
    ownerProjectId,
    tenantId,
  };
}

// Drive the real HTTP API for the similar-name dataset. A/B/C receive
// identical (or lookalike) names and DIFFERENT counts so any unfiltered list
// or aggregate is detectable.
async function seedSimilarData(runtime, ctx) {
  const db = runtime.db;
  const data = {};
  for (const key of ['a', 'b', 'c']) {
    const p = ctx[key];
    const n = NAMES[key];
    const counts = COUNTS[key];

    const backlogRes = await post(runtime.app, '/api/v1/backlogs', p.cookie,
      { name: n.backlog, scopeType: 'project', scopeId: p.projectId });
    assert.equal(backlogRes.status, 201, `backlog create (${key}): ${backlogRes.text}`);
    const backlogId = backlogRes.body.id;

    const conversationIds = [];
    for (let i = 0; i < counts.conversations; i += 1) {
      const title = i === 0 ? n.conversation : `${n.conversation} ${i + 1}`;
      const res = await post(runtime.app, '/api/v1/conversations', p.cookie, { projectId: p.projectId, title });
      assert.equal(res.status, 201, `conversation create (${key}): ${res.text}`);
      conversationIds.push(res.body.id);
    }

    const promptIds = [];
    for (let i = 0; i < counts.prompts; i += 1) {
      const res = await post(runtime.app, '/api/v1/prompts', p.cookie, {
        projectId: p.projectId, backlogId,
        conversationId: conversationIds[i % conversationIds.length],
        title: i === 0 ? n.prompt : `${n.prompt} ${i + 1}`,
        promptText: `${TOKEN} prompt ${key.toUpperCase()} ${i + 1} — ${n.prompt}`,
        mode: 'ask',
      });
      assert.equal(res.status, 201, `prompt create (${key}): ${res.text}`);
      promptIds.push(res.body.id);
    }
    // Deterministic status mix per account (scheduler is not auto-started).
    promptIds.forEach((id, i) => db.prepare('UPDATE prompt_runs SET status = ? WHERE id = ?')
      .run(PROMPT_STATUSES[key][i], id));

    const goalIds = [];
    for (let i = 0; i < counts.goals; i += 1) {
      const res = await post(runtime.app, '/api/v1/goals', p.cookie, {
        projectId: p.projectId,
        title: i === 0 ? n.goal : `${n.goal} ${i + 1}`,
        objective: `${TOKEN} objective ${key.toUpperCase()} ${i + 1} — ${n.goal}`,
      });
      assert.equal(res.status, 201, `goal create (${key}): ${res.text}`);
      goalIds.push(res.body.goal.id);
    }

    const knowledgeIds = [];
    for (let i = 0; i < counts.knowledge; i += 1) {
      const res = await post(runtime.app, '/api/v1/knowledge', p.cookie, {
        projectId: p.projectId, category: 'architecture',
        content: `${TOKEN} knowledge ${key.toUpperCase()} ${i + 1} — ${n.project}`,
      });
      assert.equal(res.status, 201, `knowledge create (${key}): ${res.text}`);
      knowledgeIds.push(res.body.id);
    }

    const approvalIds = [];
    for (let i = 0; i < counts.approvals; i += 1) {
      const res = await post(runtime.app, '/api/v1/approvals', p.cookie, {
        kind: 'w139-simname', scope: 'project', scopeId: p.projectId,
        payload: { note: `${TOKEN} approval ${key.toUpperCase()} ${i + 1}`, token: TOKEN },
      });
      assert.equal(res.status, 201, `approval create (${key}): ${res.text}`);
      approvalIds.push(res.body.id);
    }

    const nodeIds = [];
    const insertNode = db.prepare(`INSERT INTO context_nodes
      (id, project_id, node_type, source_id, label, summary) VALUES (?,?,?,?,?,?)`);
    for (let i = 0; i < counts.nodes; i += 1) {
      const id = `ctx_w139_${key}_${i + 1}`;
      insertNode.run(id, p.projectId, 'prompt', `src_w139_${key}_${i + 1}`,
        `${TOKEN} context node ${key.toUpperCase()} ${i + 1}`,
        `${n.project} context node ${i + 1}`);
      nodeIds.push(id);
    }

    const workItemIds = [];
    const insertWork = db.prepare(`INSERT INTO work_items
      (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    for (let i = 0; i < counts.workItems; i += 1) {
      const id = `wi_w139_${key}_${i + 1}`;
      insertWork.run(id, p.projectId, 'task', `${n.project} work item ${i + 1}`,
        `${TOKEN} work item ${key.toUpperCase()} ${i + 1}`, '[]', 'medium', 'backlog', 'internal');
      workItemIds.push(id);
    }

    // Notifications are attributed only through a ref_id that resolves to a
    // row of the explicit project (see NOTIFICATION_SCOPE_SQL in app.js).
    const notificationIds = [];
    for (let i = 0; i < 2; i += 1) {
      const id = `nt_w139_${key}_${i + 1}`;
      db.prepare(`INSERT INTO notifications (id, type, severity, title, body, ref_id, created_at)
        VALUES (?,?,?,?,?,?,?)`)
        .run(id, 'simname', 'warning', i === 0 ? n.notification : `${n.notification} ${i + 1}`,
          `${TOKEN} notification for ${key.toUpperCase()} ${i + 1}`, promptIds[i % promptIds.length],
          `2026-12-22T00:0${i}:00.000Z`);
      notificationIds.push(id);
    }

    data[key] = { backlogId, conversationIds, promptIds, goalIds, knowledgeIds, approvalIds,
      nodeIds, workItemIds, notificationIds, counts };
  }
  return data;
}

// One owner project prompt + notification (positive control for the
// instance-owner-only notification routes).
function seedOwnerNotification(runtime, ctx) {
  const db = runtime.db;
  const promptId = 'pr_w139_owner_1';
  db.prepare(`INSERT INTO prompt_runs
    (id, project_id, prompt_text, backlog_id, position, status, title, created_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(promptId, ctx.ownerProjectId, `${TOKEN} owner prompt`, 'bl_general', 1, 'completed',
      'Platform Owner Launch Prompt', '2026-12-22T00:00:00.000Z');
  db.prepare(`INSERT INTO notifications (id, type, severity, title, body, ref_id, created_at)
    VALUES (?,?,?,?,?,?,?)`)
    .run('nt_w139_owner_1', 'simname', 'info', 'Platform Owner Launch Notification',
      `${TOKEN} notification for OWNER 1`, promptId, '2026-12-22T00:00:00.000Z');
  return { promptId, notificationId: 'nt_w139_owner_1' };
}

// Attributed event-feed rows for A/B/C plus one legacy NULL row each
// (migration 0065 ownership columns). Inserted directly because the mutators
// that produce them stay instance-owner-only in auth mode.
function seedEventFeeds(runtime, ctx) {
  const db = runtime.db;
  const modelIds = {}; const pluginIds = {}; const commercialIds = {};
  for (const key of ['a', 'b', 'c']) {
    modelIds[key] = `mpe_w139_${key}`;
    db.prepare(`INSERT INTO model_promotion_events
      (id, task_category, type, from_identifier, to_identifier, actor, evidence, created_at,
       account_id, tenant_id, project_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(modelIds[key], `simname-${key}`, 'promote', 'simname-champion', `simname-candidate-${key}`,
        'synthetic', `${TOKEN} model event ${key.toUpperCase()}`, `2026-12-22T01:00:0${['a', 'b', 'c'].indexOf(key) + 1}.000Z`,
        ctx[key].accountId, ctx.tenantId, ctx[key].projectId);

    pluginIds[key] = `pev_w139_${key}`;
    db.prepare(`INSERT INTO plugin_events
      (id, plugin_id, type, details_json, created_at, account_id, tenant_id) VALUES (?,?,?,?,?,?,?)`)
      .run(pluginIds[key], 'w139-simname-plugin', 'configured',
        JSON.stringify({ note: `${TOKEN} plugin event ${key.toUpperCase()}`, key }),
        `2026-12-22T01:00:0${['a', 'b', 'c'].indexOf(key) + 1}.000Z`, ctx[key].accountId, ctx.tenantId);

    commercialIds[key] = `ce_w139_${key}`;
    db.prepare(`INSERT INTO commercial_events
      (id, tenant_id, type, actor, detail_json, created_at, account_id, organization_id, project_id)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(commercialIds[key], ctx.tenantId, 'edition_created', 'synthetic',
        JSON.stringify({ note: `${TOKEN} commercial event ${key.toUpperCase()}`, key }),
        `2026-12-22T01:00:0${['a', 'b', 'c'].indexOf(key) + 1}.000Z`,
        ctx[key].accountId, ctx[key].orgId, ctx[key].projectId);
  }
  // Pre-0065 legacy rows: NULL ownership columns (tenant_id is the only
  // column the old commercial table had, and it is shared by all accounts).
  db.prepare(`INSERT INTO model_promotion_events
    (id, task_category, type, from_identifier, to_identifier, actor, evidence, created_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run('mpe_w139_legacy', 'simname-legacy', 'promote', 'legacy-champion', 'legacy-candidate',
      'synthetic', `${TOKEN} legacy model event`, '2026-12-22T00:59:00.000Z');
  db.prepare(`INSERT INTO plugin_events (id, plugin_id, type, details_json, created_at)
    VALUES (?,?,?,?,?)`)
    .run('pev_w139_legacy', 'w139-simname-plugin', 'configured',
      JSON.stringify({ note: `${TOKEN} legacy plugin event` }), '2026-12-22T00:59:00.000Z');
  db.prepare(`INSERT INTO commercial_events
    (id, tenant_id, type, actor, detail_json, created_at) VALUES (?,?,?,?,?,?)`)
    .run('ce_w139_legacy', ctx.tenantId, 'edition_created', 'synthetic',
      JSON.stringify({ note: `${TOKEN} legacy commercial event` }), '2026-12-22T00:59:00.000Z');
  return {
    modelIds, pluginIds, commercialIds,
    legacyModelId: 'mpe_w139_legacy', legacyPluginId: 'pev_w139_legacy', legacyCommercialId: 'ce_w139_legacy',
  };
}

function assertAuthzDenied(res, label) {
  assert.ok([403, 404].includes(res.status),
    `${label}: expected 403/404, got ${res.status} ${JSON.stringify(res.body ?? res.text)}`);
  assert.match(String(res.body?.code ?? ''), /^authz\//,
    `${label}: expected an authz/* code, got ${JSON.stringify(res.body ?? res.text)}`);
}

function assertNoLeakedIds(text, ids, label) {
  for (const id of ids) {
    assert.equal(String(text).includes(id), false, `${label}: leaked id ${id}`);
  }
}

function idsOf(rows) { return rows.map((row) => row.id).sort(); }

// ---------------------------------------------------------------------------
// 1. Similar-name principals are distinct; shares bind an exact accountId and
//    never resolve by display name / email / userId / similar text.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: A/B/C are distinct same-tenant principals and share targeting is exact-account only', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const db = runtime.db;

      // Display name / email similarity is real (B is a +alias, C is a
      // Cyrillic lookalike) and yet auth/me returns the DB-derived principal.
      assert.equal(ctx.a.displayName, 'Shall Owner');
      assert.equal(ctx.b.displayName, 'Shall Owner 2');
      assert.equal(ctx.c.displayName, 'Shall Own\u0435r');
      assert.notEqual(ctx.a.displayName, ctx.c.displayName);
      assert.equal(ctx.c.displayName.includes('\u0435'), true, 'C is a non-ASCII lookalike name');
      assert.equal(ctx.a.email.endsWith('@example.invalid'), true);
      assert.equal(ctx.b.email.includes('+2@'), true, 'B uses a plus-alias of A\'s mailbox');
      assert.notEqual(ctx.a.email, ctx.c.email);
      assert.equal(new Set([ctx.a.accountId, ctx.b.accountId, ctx.c.accountId]).size, 3);

      // Similar names alone never grant each other's rows (share provider is
      // still empty at this point).
      for (const key of ['a', 'b', 'c']) {
        const res = await get(runtime.app, '/api/v1/workspaces', ctx[key].cookie);
        assert.equal(res.status, 200, res.text);
        assert.deepEqual(res.body.workspaces.map((w) => w.id), [ctx[key].workspaceId],
          `${key.toUpperCase()} workspace list is its own only before any share`);
      }

      const shareUrl = '/api/v1/shares';
      const base = { resourceType: 'project', resourceId: ctx.a.projectId, actions: ['read'] };
      // The share API takes accountId only: an email, display name or userId
      // must not resolve (similar names/emails are not identity keys).
      for (const [label, accountId] of [
        ['B email', ctx.b.email], ['B display name', ctx.b.displayName], ['B userId', ctx.b.userId],
        ['C email', ctx.c.email], ['C display name', ctx.c.displayName], ['C userId', ctx.c.userId],
      ]) {
        const res = await post(runtime.app, shareUrl, ctx.a.cookie, { ...base, accountId });
        assert.equal(res.status, 404, `share to ${label} must be target-not-found: ${res.status} ${res.text}`);
        assert.equal(res.body.code, 'shares/target-not-found', `share to ${label}`);
      }
      // A blank/non-text accountId is rejected as invalid input, never
      // interpreted as "any account".
      const blank = await post(runtime.app, shareUrl, ctx.a.cookie, { ...base, accountId: '   ' });
      assert.equal(blank.status, 400, blank.text);
      assert.equal(blank.body.code, 'shares/invalid-input');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_resource_shares').get().c, 0,
        'no ambiguous share target wrote a row');

      const self = await post(runtime.app, shareUrl, ctx.a.cookie, { ...base, accountId: ctx.a.accountId });
      assert.equal(self.status, 400, self.text);
      assert.equal(self.body.code, 'shares/self-share');

      // The exact opaque accountId of B is the only accepted target; the
      // resulting share belongs to B and never to lookalike C.
      const created = await post(runtime.app, shareUrl, ctx.a.cookie, { ...base, accountId: ctx.b.accountId });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.body.share.accountId, ctx.b.accountId);
      assert.equal(created.body.share.resourceId, ctx.a.projectId);
      assert.deepEqual(created.body.share.actions, ['read']);
      const rows = db.prepare('SELECT * FROM shall_resource_shares').all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].account_id, ctx.b.accountId, 'DB row is bound to B\'s exact account id');

      const mineB = await get(runtime.app, '/api/v1/shares/mine', ctx.b.cookie);
      assert.equal(mineB.status, 200, mineB.text);
      assert.deepEqual(mineB.body.shares.map((s) => s.id), [created.body.share.id]);
      const mineC = await get(runtime.app, '/api/v1/shares/mine', ctx.c.cookie);
      assert.equal(mineC.status, 200, mineC.text);
      assert.deepEqual(mineC.body.shares, [], 'lookalike C holds no share');
      const mineA = await get(runtime.app, '/api/v1/shares/mine', ctx.a.cookie);
      assert.equal(mineA.status, 200, mineA.text);
      assert.deepEqual(mineA.body.shares, [], 'grantor A does not see B\'s received share');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Lists, filters and counts before any share: only the caller's rows, and
//    counts are computed from the filtered collection. Similar names never
//    merge rows across accounts.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: workspace/project/prompt/goal/conversation/backlog/approval lists + counts stay own', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);

      for (const key of ['a', 'b', 'c']) {
        const p = ctx[key];
        const d = data[key];
        const others = ['a', 'b', 'c'].filter((k) => k !== key);
        const otherIds = others.flatMap((k) => [
          ctx[k].workspaceId, ctx[k].projectId, ctx[k].orgId, ctx[k].userId,
          ...data[k].promptIds, ...data[k].goalIds, ...data[k].conversationIds,
          data[k].backlogId, ...data[k].approvalIds, ...data[k].knowledgeIds,
          ...data[k].workItemIds, ...data[k].notificationIds,
        ]);

        // workspaces: own row only, projectCount counted over own projects.
        const workspaces = await get(runtime.app, '/api/v1/workspaces', p.cookie);
        assert.equal(workspaces.status, 200, workspaces.text);
        assert.deepEqual(workspaces.body.workspaces.map((w) => w.id), [p.workspaceId],
          `${key}: workspaces`);
        assert.equal(workspaces.body.workspaces[0].projectCount, 1,
          `${key}: workspace projectCount excludes other accounts' projects`);
        assertNoLeakedIds(workspaces.text, otherIds, `${key} workspaces`);

        // Explicit organization filter cannot be used to probe another tenant
        // member's organization.
        for (const k of others) {
          const foreignOrg = await get(runtime.app, `/api/v1/workspaces?organizationId=${ctx[k].orgId}`, p.cookie);
          assert.equal(foreignOrg.status, 404, `${key} workspaces?organizationId=${k}: ${foreignOrg.text}`);
          assert.match(String(foreignOrg.body.code ?? ''), /^authz\//);
        }

        // projects: own only; work item counts belong to the caller's project.
        const projects = await get(runtime.app, '/api/v1/projects', p.cookie);
        assert.equal(projects.status, 200, projects.text);
        assert.deepEqual(projects.body.projects.map((x) => x.id), [p.projectId], `${key}: projects`);
        assert.equal(projects.body.projects[0].work_items, COUNTS[key].workItems,
          `${key}: project work_items count is own`);
        assert.equal(projects.body.projects[0].open_items, COUNTS[key].workItems,
          `${key}: project open_items count is own`);
        assertNoLeakedIds(projects.text, otherIds, `${key} projects`);
        for (const k of others) {
          const foreignWorkspace = await get(runtime.app, `/api/v1/projects?workspaceId=${ctx[k].workspaceId}`, p.cookie);
          assert.equal(foreignWorkspace.status, 404, `${key} projects?workspaceId=${k}: ${foreignWorkspace.text}`);
          assert.match(String(foreignWorkspace.body.code ?? ''), /^authz\//);
        }

        // conversations: list and q search are scoped by conversation id; the
        // identical title for A and B matches only the caller's rows.
        const conversations = await get(runtime.app,
          `/api/v1/conversations?projectId=${p.projectId}&q=${encodeURIComponent(NAMES[key].conversation)}`, p.cookie);
        assert.equal(conversations.status, 200, conversations.text);
        assert.deepEqual(idsOf(conversations.body.conversations), [...d.conversationIds].sort(),
          `${key}: conversations q search`);
        assertNoLeakedIds(conversations.text, otherIds, `${key} conversations`);

        // prompts: own total + own status counts, not the global collection.
        const prompts = await get(runtime.app, `/api/v1/prompts?projectId=${p.projectId}`, p.cookie);
        assert.equal(prompts.status, 200, prompts.text);
        assert.deepEqual(idsOf(prompts.body.runs), [...d.promptIds].sort(), `${key}: prompts`);
        assert.deepEqual({
          total: prompts.body.total, queued: prompts.body.queued,
          waiting: prompts.body.waiting, running: prompts.body.running,
        }, PROMPT_COUNTS[key], `${key}: prompt counts are own`);
        assertNoLeakedIds(prompts.text, otherIds, `${key} prompts`);
        const pageOne = await get(runtime.app,
          `/api/v1/prompts?projectId=${p.projectId}&limit=1&offset=0`, p.cookie);
        assert.equal(pageOne.status, 200, pageOne.text);
        assert.equal(pageOne.body.runs.length, 1);
        assert.equal(pageOne.body.total, PROMPT_COUNTS[key].total, 'total is filtered before LIMIT');
        assert.equal(pageOne.body.hasMore, PROMPT_COUNTS[key].total > 1);
        assertNoLeakedIds(pageOne.text, otherIds, `${key} prompts page`);

        // goals: items + total filtered to accessible goal ids.
        const goals = await get(runtime.app, '/api/v1/goals', p.cookie);
        assert.equal(goals.status, 200, goals.text);
        assert.deepEqual(idsOf(goals.body.items), [...d.goalIds].sort(), `${key}: goals`);
        assert.equal(goals.body.total, COUNTS[key].goals, `${key}: goals total is filtered`);
        assertNoLeakedIds(goals.text, otherIds, `${key} goals`);
        // An ownerUserId filter is not an authorization input.
        for (const k of others) {
          const byOwner = await get(runtime.app,
            `/api/v1/goals?ownerUserId=${ctx[k].userId}`, p.cookie);
          assert.equal(byOwner.status, 200, byOwner.text);
          assert.deepEqual(byOwner.body.items, [], `${key}: goals?ownerUserId=${k} must not reveal them`);
          assert.equal(byOwner.body.total, 0);
          const byWorkspace = await get(runtime.app,
            `/api/v1/goals?workspaceId=${ctx[k].workspaceId}`, p.cookie);
          assert.equal(byWorkspace.status, 404, `${key}: goals?workspaceId=${k}`);
          assert.match(String(byWorkspace.body.code ?? ''), /^authz\//);
        }

        // backlogs: only the caller's scoped backlog; counts/total recomputed.
        const backlogs = await get(runtime.app, '/api/v1/backlogs', p.cookie);
        assert.equal(backlogs.status, 200, backlogs.text);
        assert.deepEqual(backlogs.body.backlogs.map((b) => b.id), [d.backlogId], `${key}: backlogs`);
        assert.equal(backlogs.body.backlogs[0].total, COUNTS[key].prompts, `${key}: backlog total is own`);
        // Counts only carry non-zero statuses.
        const completed = PROMPT_COUNTS[key].total - PROMPT_COUNTS[key].queued
          - PROMPT_COUNTS[key].waiting - PROMPT_COUNTS[key].running;
        const expectedCounts = Object.fromEntries(Object.entries({
          queued: PROMPT_COUNTS[key].queued, waiting: PROMPT_COUNTS[key].waiting,
          running: PROMPT_COUNTS[key].running, completed,
        }).filter(([, value]) => value > 0));
        assert.deepEqual(backlogs.body.backlogs[0].counts, expectedCounts, `${key}: backlog counts are own`);
        assertNoLeakedIds(backlogs.text, otherIds, `${key} backlogs`);

        // backlog items + q search: only own prompts, own total.
        const items = await get(runtime.app,
          `/api/v1/backlog/items?backlogId=${d.backlogId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
        assert.equal(items.status, 200, items.text);
        assert.deepEqual(idsOf(items.body.items), [...d.promptIds].sort(), `${key}: backlog items q search`);
        assert.equal(items.body.total, COUNTS[key].prompts, `${key}: backlog items total is own`);
        assertNoLeakedIds(items.text, otherIds, `${key} backlog items`);

        // approvals: only approvals whose scope target is readable by caller.
        const approvals = await get(runtime.app, '/api/v1/approvals?status=pending', p.cookie);
        assert.equal(approvals.status, 200, approvals.text);
        assert.deepEqual(idsOf(approvals.body.approvals), [...d.approvalIds].sort(), `${key}: approvals`);
        assertNoLeakedIds(approvals.text, otherIds, `${key} approvals`);
      }

      // The instance owner is NOT a wildcard on w58-filtered lists.
      const ownerWorkspaces = await get(runtime.app, '/api/v1/workspaces', ctx.owner.cookie);
      assert.equal(ownerWorkspaces.status, 200, ownerWorkspaces.text);
      assert.equal(ownerWorkspaces.text.includes(ctx.a.workspaceId), false, 'owner workspace list excludes A');
      assert.equal(ownerWorkspaces.text.includes(ctx.b.workspaceId), false, 'owner workspace list excludes B');
      assert.equal(ownerWorkspaces.text.includes(ctx.c.workspaceId), false, 'owner workspace list excludes C');

      const ownerProjects = await get(runtime.app, '/api/v1/projects', ctx.owner.cookie);
      assert.equal(ownerProjects.status, 200, ownerProjects.text);
      assert.deepEqual(ownerProjects.body.projects.map((x) => x.id), [ctx.ownerProjectId],
        'owner project list only contains projects in the owner memberships');

      const ownerApprovals = await get(runtime.app, '/api/v1/approvals', ctx.owner.cookie);
      assert.equal(ownerApprovals.status, 200, ownerApprovals.text);
      assert.equal(ownerApprovals.body.approvals.length, 0, 'owner sees no A/B/C approval');
      const ownerGoals = await get(runtime.app, '/api/v1/goals', ctx.owner.cookie);
      assert.equal(ownerGoals.status, 200, ownerGoals.text);
      assert.equal(ownerGoals.body.total, 0, 'owner sees no A/B/C goal');

      // Even the instance owner is stopped by the w58 project gate on prompts.
      const ownerCross = await get(runtime.app,
        `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.owner.cookie);
      assertAuthzDenied(ownerCross, 'owner prompts?projectId=A');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Search is scoped BEFORE it returns results: knowledge search, context
//    graph search, conversation q and backlog q never mix identical names.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: knowledge/context-graph/conversation/backlog search returns only the caller\'s matches', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);

      for (const key of ['a', 'b', 'c']) {
        const p = ctx[key];
        const d = data[key];
        const others = ['a', 'b', 'c'].filter((k) => k !== key);
        const otherIds = others.flatMap((k) => [
          ctx[k].projectId, ...data[k].knowledgeIds, ...data[k].nodeIds,
          ...data[k].conversationIds, ...data[k].promptIds, ...data[k].goalIds,
        ]);

        // Knowledge search: own project → exactly the caller's records; any
        // other account's project id → authz denial, never its records.
        const knowledge = await get(runtime.app,
          `/api/v1/knowledge/search?projectId=${p.projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
        assert.equal(knowledge.status, 200, knowledge.text);
        assert.deepEqual(idsOf(knowledge.body.records), [...d.knowledgeIds].sort(),
          `${key}: knowledge search`);
        assertNoLeakedIds(knowledge.text, otherIds, `${key} knowledge search`);
        for (const k of others) {
          const cross = await get(runtime.app,
            `/api/v1/knowledge/search?projectId=${ctx[k].projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
          assertAuthzDenied(cross, `${key} knowledge search in ${k} project`);
          const list = await get(runtime.app, `/api/v1/knowledge?projectId=${ctx[k].projectId}`, p.cookie);
          assertAuthzDenied(list, `${key} knowledge list in ${k} project`);
        }

        // Context graph search: same contract, scoped to the explicit project.
        const graph = await get(runtime.app,
          `/api/v1/context-graph/search?projectId=${p.projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
        assert.equal(graph.status, 200, graph.text);
        assert.deepEqual(idsOf(graph.body.nodes), [...d.nodeIds].sort(), `${key}: context graph search`);
        assertNoLeakedIds(graph.text, otherIds, `${key} context graph search`);
        for (const k of others) {
          const cross = await get(runtime.app,
            `/api/v1/context-graph/search?projectId=${ctx[k].projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
          assertAuthzDenied(cross, `${key} context graph search in ${k} project`);
        }

        // Conversation q search (matches conversation titles and prompt text):
        // only the caller's conversations, even though A/B titles are identical.
        const conversationSearch = await get(runtime.app,
          `/api/v1/conversations?projectId=${p.projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
        assert.equal(conversationSearch.status, 200, conversationSearch.text);
        assert.deepEqual(idsOf(conversationSearch.body.conversations), [...d.conversationIds].sort(),
          `${key}: conversation search`);
        assertNoLeakedIds(conversationSearch.text, otherIds, `${key} conversation search`);
        for (const k of others) {
          const cross = await get(runtime.app,
            `/api/v1/conversations?projectId=${ctx[k].projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
          assertAuthzDenied(cross, `${key} conversation search in ${k} project`);
        }

        // Backlog item q search: only own prompts, own total, no hidden rows.
        const backlogSearch = await get(runtime.app,
          `/api/v1/backlog/items?q=${encodeURIComponent(TOKEN)}`, p.cookie);
        assert.equal(backlogSearch.status, 200, backlogSearch.text);
        assert.deepEqual(idsOf(backlogSearch.body.items), [...d.promptIds].sort(), `${key}: backlog q search`);
        assert.equal(backlogSearch.body.total, COUNTS[key].prompts, `${key}: backlog q total`);
        assertNoLeakedIds(backlogSearch.text, otherIds, `${key} backlog q search`);
        for (const k of others) {
          const crossItem = await get(runtime.app,
            `/api/v1/backlog/items?projectId=${ctx[k].projectId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
          assertAuthzDenied(crossItem, `${key} backlog q search in ${k} project`);
          const crossBacklog = await get(runtime.app,
            `/api/v1/backlog/items?backlogId=${data[k].backlogId}&q=${encodeURIComponent(TOKEN)}`, p.cookie);
          assertAuthzDenied(crossBacklog, `${key} backlog q search in ${k} backlog`);
        }
      }

      // The instance owner is also stopped by the project gates on every one
      // of these search routes (w58 gates run for every session principal).
      for (const path of [
        `/api/v1/knowledge/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`,
        `/api/v1/knowledge?projectId=${ctx.a.projectId}`,
        `/api/v1/context-graph/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`,
        `/api/v1/conversations?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`,
        `/api/v1/backlog/items?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`,
      ]) {
        assertAuthzDenied(await get(runtime.app, path, ctx.owner.cookie), `owner search route ${path}`);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. By-id reads, history and drafts: an id from a similar-name account never
//    opens the row; the caller's own projectId cannot retarget it. Draft keys
//    use opaque ids (not names) and drafts are account-scoped.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: by-id reads + history are denied across accounts and drafts are keyed by opaque ids', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);
      const db = runtime.db;

      for (const key of ['a', 'b', 'c']) {
        const p = ctx[key];
        const d = data[key];
        const others = ['a', 'b', 'c'].filter((k) => k !== key);
        const promptId = d.promptIds[0];
        const conversationId = d.conversationIds[0];
        const goalId = d.goalIds[0];
        const knowledgeId = d.knowledgeIds[0];
        const workItemId = d.workItemIds[0];

        // Own rows and own history remain readable (the filter is selective,
        // not a blanket deny).
        assert.equal((await get(runtime.app,
          `/api/v1/prompts/${promptId}?projectId=${p.projectId}`, p.cookie)).status, 200, `${key}: own prompt`);
        assert.equal((await get(runtime.app,
          `/api/v1/prompts/${promptId}/revisions?projectId=${p.projectId}`, p.cookie)).status, 200, `${key}: own prompt revisions`);
        assert.equal((await get(runtime.app,
          `/api/v1/prompts/${promptId}/events`, p.cookie)).status, 200, `${key}: own prompt events`);
        assert.equal((await get(runtime.app,
          `/api/v1/conversations/${conversationId}/messages?projectId=${p.projectId}`, p.cookie)).status, 200,
        `${key}: own conversation messages`);
        assert.equal((await get(runtime.app, `/api/v1/goals/${goalId}`, p.cookie)).status, 200, `${key}: own goal`);
        assert.equal((await get(runtime.app, `/api/v1/goals/${goalId}/history`, p.cookie)).status, 200, `${key}: own goal history`);
        assert.equal((await get(runtime.app,
          `/api/v1/knowledge/${knowledgeId}?projectId=${p.projectId}`, p.cookie)).status, 200, `${key}: own knowledge`);
        assert.equal((await get(runtime.app,
          `/api/v1/flow/${workItemId}/history?projectId=${p.projectId}`, p.cookie)).status, 200,
        `${key}: own work-item history`);

        for (const k of others) {
          const other = data[k];
          // Cross-account ids with the attacker's OWN projectId: the w58 gate
          // resolves the row's real parent and refuses (no ownership spoof).
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/prompts/${other.promptIds[0]}?projectId=${p.projectId}`, p.cookie),
          `${key}: prompt get of ${k} with own projectId`);
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/prompts/${other.promptIds[0]}/revisions?projectId=${p.projectId}`, p.cookie),
          `${key}: prompt revisions of ${k} with own projectId`);
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/prompts/${other.promptIds[0]}/events`, p.cookie),
          `${key}: prompt events of ${k}`);
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/prompts/${other.promptIds[0]}/revisions?projectId=${ctx[k].projectId}`, p.cookie),
          `${key}: prompt revisions of ${k} with its own projectId`);
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/conversations/${other.conversationIds[0]}/messages?projectId=${p.projectId}`, p.cookie),
          `${key}: conversation messages of ${k} with own projectId`);
          assertAuthzDenied(await get(runtime.app, `/api/v1/goals/${other.goalIds[0]}`, p.cookie),
            `${key}: goal get of ${k}`);
          assertAuthzDenied(await get(runtime.app, `/api/v1/goals/${other.goalIds[0]}/history`, p.cookie),
            `${key}: goal history of ${k}`);
          // The knowledge route resolves the record inside the explicit
          // project: a foreign record id + own projectId is a plain handler
          // 404 (no row, no existence oracle) rather than an authz code.
          const foreignKnowledge = await get(runtime.app,
            `/api/v1/knowledge/${other.knowledgeIds[0]}?projectId=${p.projectId}`, p.cookie);
          assert.equal(foreignKnowledge.status, 404,
            `${key}: knowledge get of ${k} with own projectId: ${foreignKnowledge.text}`);
          assert.equal(foreignKnowledge.text.includes('SIMNAME-SHARED-TOKEN'), false,
            'foreign knowledge content must not be returned');
          assertAuthzDenied(await get(runtime.app,
            `/api/v1/knowledge/${other.knowledgeIds[0]}?projectId=${ctx[k].projectId}`, p.cookie),
          `${key}: knowledge get of ${k} with its own projectId`);

          // Approval decide is denied with the approval's own (foreign) scope
          // and the approval stays pending.
          const decide = await post(runtime.app,
            `/api/v1/approvals/${other.approvalIds[0]}/decide`, p.cookie, { decision: 'approved' });
          assertAuthzDenied(decide, `${key}: decide approval of ${k}`);
          assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(other.approvalIds[0]).status,
            'pending', `${key}: approval of ${k} stays pending`);

          // Flow history with the attacker's own projectId cannot read a
          // foreign work item's history (the handler requires item∈project).
          const flow = await get(runtime.app,
            `/api/v1/flow/${other.workItemIds[0]}/history?projectId=${p.projectId}`, p.cookie);
          assert.equal(flow.status, 404, `${key}: foreign flow history: ${flow.status} ${flow.text}`);
        }
      }

      // ---- drafts -----------------------------------------------------------
      // Prompt drafts never touch the HTTP API: both editors key them by the
      // opaque project/conversation id (never by the similar display name), so
      // identical names cannot collide.
      const core = createPromptEditorCore();
      const keys = ['a', 'b', 'c'].map((k) => core.draftStorageKey(ctx[k].projectId));
      assert.equal(new Set(keys).size, 3, 'draft storage keys are distinct for A/B/C');
      for (const k of ['a', 'b', 'c']) {
        assert.equal(keys[['a', 'b', 'c'].indexOf(k)].includes(ctx[k].projectId), true,
          `draft key embeds the opaque project id (${k})`);
        assert.equal(keys[['a', 'b', 'c'].indexOf(k)].includes('Shall Owner'), false,
          'draft key never contains the display name');
      }
      const v3Source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
      const v3DraftLine = v3Source.split('\n').find((line) => line.startsWith('function draftKey('));
      assert.ok(v3DraftLine, 'v3 client has a draftKey function');
      assert.match(v3DraftLine, /\$\{projectId \|\| 'none'\}/, 'v3 draft key includes the opaque project id');
      assert.match(v3DraftLine, /\$\{conversationId \|\| 'new'\}/, 'v3 draft key includes the conversation id');
      assert.equal(v3Source.includes("startsWith('shall.v3.draft.')"), true,
        'v3 sign-out/account-scope change clears all per-account draft keys');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Notifications / unread badges. The routes are now wired into the w67
//    principal gate with w58 project `read`: every signed-in principal (A/B/C
//    and the instance owner) sees ONLY notifications attributable to an
//    explicitly readable project; cross-project ids are 404 authz; missing
//    projectId is the handler's 400; signed-out is 401 (asserted in test 9).
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: notifications are w58 project-scoped for every session (owner cannot read foreign)', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);
      const ownerNotif = seedOwnerNotification(runtime, ctx);
      const db = runtime.db;
      const readAt = (id) => db.prepare('SELECT read_at FROM notifications WHERE id = ?').get(id).read_at;

      for (const key of ['a', 'b', 'c']) {
        const p = ctx[key];
        const d = data[key];
        const others = ['a', 'b', 'c'].filter((k) => k !== key);
        const otherNotifIds = others.flatMap((k) => data[k].notificationIds);

        // Own project → own notifications and own unread count only.
        const own = await get(runtime.app,
          `/api/v1/notifications?projectId=${p.projectId}`, p.cookie);
        assert.equal(own.status, 200, own.text);
        assert.deepEqual(idsOf(own.body.notifications), [...d.notificationIds].sort(), `${key}: own notifications`);
        assert.equal(own.body.unread, 2, `${key}: unread count is own`);
        assertNoLeakedIds(own.text, [...otherNotifIds, ctx.ownerProjectId], `${key} notifications`);
        assert.equal(own.text.includes(TOKEN), true, 'own notification body is visible');
        const ownUnread = await get(runtime.app,
          `/api/v1/notifications?projectId=${p.projectId}&unread=1`, p.cookie);
        assert.equal(ownUnread.status, 200);
        assert.equal(ownUnread.body.notifications.length, 2);

        // Cross-project ids are denied by the w58 gate (404 authz), for every
        // other account and for the owner's project.
        for (const foreignProjectId of [...others.map((k) => ctx[k].projectId), ctx.ownerProjectId]) {
          const cross = await get(runtime.app,
            `/api/v1/notifications?projectId=${foreignProjectId}`, p.cookie);
          assertAuthzDenied(cross, `${key}: notifications of foreign project ${foreignProjectId}`);
          assert.equal(cross.text.includes(TOKEN), false, 'denied notification list leaks no content');
        }
        // Missing explicit project stays the existing 400 (no implicit scope).
        const missing = await get(runtime.app, '/api/v1/notifications', p.cookie);
        assert.equal(missing.status, 400, `${key}: missing projectId: ${missing.text}`);
        assert.equal(missing.text.includes(TOKEN), false);

        // Mark one own notification read: 200 and the row flips; list count
        // drops to 1.
        const markOne = await post(runtime.app,
          `/api/v1/notifications/${d.notificationIds[0]}/read`, p.cookie, { projectId: p.projectId });
        assert.equal(markOne.status, 200, markOne.text);
        assert.ok(readAt(d.notificationIds[0]), `${key}: own mark-read persisted`);
        const afterOne = await get(runtime.app,
          `/api/v1/notifications?projectId=${p.projectId}`, p.cookie);
        assert.equal(afterOne.body.unread, 1, `${key}: unread badge dropped to 1`);
        assert.equal(afterOne.body.notifications.length, 2);

        // Read-state snapshot for "changed nothing" checks (earlier loop
        // iterations legitimately marked their own notifications read).
        const snap = () => [...d.notificationIds, ...otherNotifIds].map((id) => readAt(id));

        // A foreign notification id with the caller's own project → handler
        // 404 (not in the explicit project); a foreign projectId → gate 404.
        const beforeForeign = snap();
        const foreignIdOwnProject = await post(runtime.app,
          `/api/v1/notifications/${otherNotifIds[0]}/read`, p.cookie, { projectId: p.projectId });
        assert.equal(foreignIdOwnProject.status, 404, foreignIdOwnProject.text);
        assert.equal(foreignIdOwnProject.text.includes(TOKEN), false);
        assert.deepEqual(snap(), beforeForeign, 'foreign-id mark-read changed nothing');
        assertAuthzDenied(await post(runtime.app,
          `/api/v1/notifications/${d.notificationIds[1]}/read`, p.cookie,
          { projectId: ctx[others[0]].projectId }), `${key}: mark-read with foreign projectId`);
        assert.deepEqual(snap(), beforeForeign, 'foreign-project mark-read changed nothing');

        // query/body projectId must agree (no authorize-body/apply-query trick).
        const mismatch = await post(runtime.app,
          `/api/v1/notifications/${d.notificationIds[1]}/read?projectId=${p.projectId}`, p.cookie,
          { projectId: ctx[others[0]].projectId });
        assert.equal(mismatch.status, 400, `mismatch: ${mismatch.text}`);
        assert.equal(mismatch.body.code, 'authz/invalid-request');
        assert.deepEqual(snap(), beforeForeign, 'mismatched projectId changed nothing');

        // read-all names the caller's own project: only own unread row flips;
        // every other account's rows stay exactly as they were.
        const beforeReadAll = snap();
        const readAll = await post(runtime.app, '/api/v1/notifications/read-all', p.cookie,
          { projectId: p.projectId });
        assert.equal(readAll.status, 200, readAll.text);
        assert.equal(readAll.body.marked, 1, `${key}: read-all marks only own remaining unread`);
        assert.ok(readAt(d.notificationIds[1]), `${key}: own read-all persisted`);
        for (const id of otherNotifIds) {
          assert.equal(readAt(id), beforeReadAll[[...d.notificationIds, ...otherNotifIds].indexOf(id)],
            `${key}: own read-all must not touch another account's notification`);
        }
        // Foreign read-all is denied and changes nothing.
        const beforeForeignAll = snap();
        const foreignProject = ctx[others[0]].projectId;
        assertAuthzDenied(await post(runtime.app, '/api/v1/notifications/read-all', p.cookie,
          { projectId: foreignProject }), `${key}: read-all on foreign project`);
        assert.deepEqual(snap(), beforeForeignAll, `${key}: denied foreign read-all changed nothing`);
      }

      // ---- instance owner: same w58 project scope, no legacy bypass --------
      const ownerOwn = await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.ownerProjectId}`, ctx.owner.cookie);
      assert.equal(ownerOwn.status, 200, ownerOwn.text);
      assert.deepEqual(idsOf(ownerOwn.body.notifications), [ownerNotif.notificationId]);
      assert.equal(ownerOwn.body.unread, 1, 'owner unread count is only its own project rows');
      assertNoLeakedIds(ownerOwn.text, [
        ...data.a.notificationIds, ...data.b.notificationIds, ...data.c.notificationIds,
      ], 'owner own-project notifications');
      assert.equal(ownerOwn.text.includes('for A '), false);
      assert.equal(ownerOwn.text.includes('for B '), false);
      assert.equal(ownerOwn.text.includes('for C '), false);
      const ownerUnread = await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.ownerProjectId}&unread=1`, ctx.owner.cookie);
      assert.equal(ownerUnread.body.notifications.length, 1);
      assert.equal(ownerUnread.body.unread, 1);

      // The previously reported owner bypass is closed: A's/B's project ids
      // are now 404 authz for the instance owner (no w58 membership/share).
      const allForeignNotifIds = ['a', 'b', 'c'].flatMap((k) => data[k].notificationIds);
      const ownerSnapForeign = () => allForeignNotifIds.map((id) => readAt(id));
      for (const key of ['a', 'b', 'c']) {
        const foreign = await get(runtime.app,
          `/api/v1/notifications?projectId=${ctx[key].projectId}`, ctx.owner.cookie);
        assertAuthzDenied(foreign, `owner GET notifications of ${key} project`);
        assert.equal(foreign.text.includes(TOKEN), false, 'owner-denied notification list leaks no content');
        const before = ownerSnapForeign();
        const foreignReadAll = await post(runtime.app, '/api/v1/notifications/read-all', ctx.owner.cookie,
          { projectId: ctx[key].projectId });
        assertAuthzDenied(foreignReadAll, `owner read-all of ${key} project`);
        const foreignOne = await post(runtime.app,
          `/api/v1/notifications/${data[key].notificationIds[0]}/read`, ctx.owner.cookie,
          { projectId: ctx[key].projectId });
        assertAuthzDenied(foreignOne, `owner mark-read of ${key} notification`);
        assert.deepEqual(ownerSnapForeign(), before, `owner denied mutations (${key}) changed nothing`);
      }
      assert.equal((await get(runtime.app, '/api/v1/notifications', ctx.owner.cookie)).status, 400,
        'owner missing projectId is the handler 400, not a global feed');

      // A foreign notification id with the owner's own projectId is 404.
      const beforeOwnScope = ownerSnapForeign();
      const foreignWithOwnProject = await post(runtime.app,
        `/api/v1/notifications/${data.a.notificationIds[0]}/read`, ctx.owner.cookie,
        { projectId: ctx.ownerProjectId });
      assert.equal(foreignWithOwnProject.status, 404, foreignWithOwnProject.text);
      assert.deepEqual(ownerSnapForeign(), beforeOwnScope, 'the 404 mark-read changed nothing');

      // read-all on the owner's own project marks ONLY that project's rows.
      const beforeOwnerReadAll = ownerSnapForeign();
      const markOwn = await post(runtime.app, '/api/v1/notifications/read-all', ctx.owner.cookie,
        { projectId: ctx.ownerProjectId });
      assert.equal(markOwn.status, 200, markOwn.text);
      assert.equal(markOwn.body.marked, 1);
      assert.ok(readAt(ownerNotif.notificationId));
      assert.deepEqual(ownerSnapForeign(), beforeOwnerReadAll,
        'read-all on owner project left every foreign notification untouched');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Attributed event feeds (migration 0065) and provider accounts.
//    Non-owner A/B/C each see only their own attributed rows (tenant-wide is
//    not enough); a shared project makes its attributed project rows readable
//    to the share holder (w132 rule, intended). V6.5 A06 D3: provider
//    connection routes are per-account (w58 workspace scoped) — A/B/C each see
//    only their own principal's scope, and the owner is never a wildcard.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: model/plugin/commercial event feeds stay own; provider connections are per-account scoped', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const db = runtime.db;

      // Install a plugin as the owner so plugin_events.plugin_id has its FK
      // target and the owner's legacy plugin-events read is a positive control.
      const installed = await post(runtime.app, '/api/v1/plugins/install', ctx.owner.cookie, {
        manifest: { id: 'w139-simname-plugin', name: 'W139 Simname Plugin', version: '1.0.0',
          apiVersion: '1', type: 'tool' },
      });
      assert.equal(installed.status, 201, installed.text);
      const events = seedEventFeeds(runtime, ctx);

      const gatedOwnerOnly = [
        ['GET', '/api/v1/plugins', undefined],
        ['GET', '/api/v1/integrations/providers/github/connect', undefined],
      ];

      for (const key of ['a', 'b', 'c']) {
        const p = ctx[key];
        const others = ['a', 'b', 'c'].filter((k) => k !== key);

        const model = await get(runtime.app, '/api/v1/model-evolution/events', p.cookie);
        assert.equal(model.status, 200, model.text);
        assert.deepEqual((model.body.events ?? []).map((e) => e.id),
          [events.modelIds[key]], `${key}: model events only own`);
        assert.equal(model.text.includes('mpe_w139_legacy'), false, 'legacy NULL model row stays owner-only');
        const filtered = await get(runtime.app,
          `/api/v1/model-evolution/events?taskCategory=simname-${key}`, p.cookie);
        assert.equal(filtered.status, 200, filtered.text);
        assert.deepEqual((filtered.body.events ?? []).map((e) => e.id), [events.modelIds[key]]);
        for (const k of others) {
          const otherFilter = await get(runtime.app,
            `/api/v1/model-evolution/events?taskCategory=simname-${k}`, p.cookie);
          assert.equal(otherFilter.status, 200);
          assert.deepEqual(otherFilter.body.events, [], `${key}: other-account taskCategory filter returns nothing`);
        }

        const plugin = await get(runtime.app,
          '/api/v1/plugins/w139-simname-plugin/events', p.cookie);
        assert.equal(plugin.status, 200, plugin.text);
        assert.deepEqual((plugin.body.events ?? []).map((e) => e.id), [events.pluginIds[key]],
          `${key}: plugin events only own account`);
        assert.equal(plugin.text.includes('pev_w139_legacy'), false);
        const missingPlugin = await get(runtime.app,
          '/api/v1/plugins/w139-simname-does-not-exist/events', p.cookie);
        assert.equal(missingPlugin.status, 200, 'non-owner missing/foreign plugin is indistinguishable (empty)');
        assert.deepEqual(missingPlugin.body.events, []);

        const commercial = await get(runtime.app, '/api/v1/commercial/events', p.cookie);
        assert.equal(commercial.status, 200, commercial.text);
        assert.deepEqual((commercial.body.events ?? []).map((e) => e.id),
          [events.commercialIds[key]], `${key}: commercial events only own account/project/org`);
        assert.equal(commercial.text.includes('ce_w139_legacy'), false);
        for (const k of others) {
          assert.equal(commercial.text.includes(events.commercialIds[k]), false,
            `${key}: commercial feed leaks ${k}`);
          assert.equal(model.text.includes(events.modelIds[k]), false, `${key}: model feed leaks ${k}`);
          assert.equal(plugin.text.includes(events.pluginIds[k]), false, `${key}: plugin feed leaks ${k}`);
        }

        // Mutators and registry reads stay owner-only.
        for (const [method, path, body] of gatedOwnerOnly) {
          const res = await api(runtime.app, method, path, p.cookie, body);
          assert.equal(res.status, 403, `${key}: ${method} ${path} must stay owner-only: ${res.status} ${res.text}`);
          assert.equal(res.body.code, 'authz/route-not-wired', `${key}: ${method} ${path}`);
        }

        // V6.5 A09 D2: progress and state/summary are w58-scoped for every
        // session; own project reads work, foreign project reads are 404 authz,
        // and the summary counts only the caller's accessible rows.
        const ownProgress = await get(runtime.app,
          `/api/v1/progress?projectId=${p.projectId}`, p.cookie);
        assert.equal(ownProgress.status, 200, `${key}: own progress: ${ownProgress.text}`);
        const foreignProgress = await get(runtime.app,
          `/api/v1/progress?projectId=${ctx[others[0]].projectId}`, p.cookie);
        assertAuthzDenied(foreignProgress, `${key}: foreign progress`);
        const unscopedProgress = await get(runtime.app, '/api/v1/progress', p.cookie);
        assert.equal(unscopedProgress.status, 200, `${key}: unscoped progress: ${unscopedProgress.text}`);
        assert.deepEqual(unscopedProgress.body.prompts, [], `${key}: no prompts have been seeded yet`);
        const ownSummary = await get(runtime.app, '/api/v1/state/summary', p.cookie);
        assert.equal(ownSummary.status, 200, `${key}: own state summary: ${ownSummary.text}`);
        assert.equal(ownSummary.body.projects, 1, `${key}: summary counts only the caller's own project`);
        assert.equal(ownSummary.body.workItems, 0, `${key}: summary excludes other accounts' work items`);
        assert.equal(ownSummary.body.pendingApprovals, 0, `${key}: summary excludes other accounts' approvals`);

        // V6.5 A06 D3: provider connections are now per-account (w58 workspace
        // scoped). A/B/C see their OWN scope only — never the owner's or
        // another account's records — and an unconfigured provider still fails
        // closed with configuration_required.
        const conns = await get(runtime.app, '/api/v1/plugins/connections', p.cookie);
        assert.equal(conns.status, 200, `${key}: own connections list: ${conns.text}`);
        assert.equal(conns.body.scope.userKey, p.userId, `${key}: scope userKey is the principal userId`);
        assert.equal(conns.body.scope.workspaceId, p.workspaceId, `${key}: scope workspace is its own default`);
        assert.deepEqual(conns.body.connections, [], `${key}: no cross-account connection records`);
        assert.equal(conns.text.includes(TOKEN), false);
        const connsStatus = await get(runtime.app, '/api/v1/plugins/connections/status', p.cookie);
        assert.equal(connsStatus.status, 200, `${key}: own connection status: ${connsStatus.text}`);
        assert.equal(connsStatus.body.scope.userKey, p.userId);
        for (const k of others) {
          assert.equal(conns.text.includes(ctx[k].accountId), false, `${key}: connection list leaks ${k}`);
        }
        const beginGithub = await api(runtime.app, 'POST', '/api/v1/plugins/connections/github/begin', p.cookie,
          { returnTarget: { windowId: 'w139-window', route: '/v3' } });
        assert.equal(beginGithub.status, 409, `${key}: unconfigured github stays fail-closed: ${beginGithub.text}`);
        assert.equal(beginGithub.body.code, 'configuration_required');
      }

      // V6.5 A09 D2: the instance owner session uses the same w58 / account /
      // tenant predicate as every other session; no global legacy feed.
      const ownerModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.owner.cookie);
      assert.equal(ownerModel.status, 200, ownerModel.text);
      assert.deepEqual(ownerModel.body.events, [], 'owner model feed excludes other accounts and legacy NULL rows');
      const ownerPlugin = await get(runtime.app,
        '/api/v1/plugins/w139-simname-plugin/events', ctx.owner.cookie);
      assert.equal(ownerPlugin.status, 200, ownerPlugin.text);
      const ownerPluginIds = (ownerPlugin.body.events ?? []).map((e) => e.id);
      assert.equal(ownerPlugin.body.events.length, 1, 'owner plugin feed contains only the owner-installed event');
      assert.equal(ownerPlugin.body.events[0].type, 'installed');
      for (const id of ['pev_w139_a', 'pev_w139_b', 'pev_w139_c', events.legacyPluginId]) {
        assert.equal(ownerPluginIds.includes(id), false, `owner plugin feed excludes ${id}`);
      }
      const ownerCommercial = await get(runtime.app, '/api/v1/commercial/events', ctx.owner.cookie);
      assert.equal(ownerCommercial.status, 200, ownerCommercial.text);
      assert.deepEqual(ownerCommercial.body.events, [], 'owner commercial feed excludes same-tenant account rows');
      const ownerForeignProgress = await get(runtime.app,
        `/api/v1/progress?projectId=${ctx.a.projectId}`, ctx.owner.cookie);
      assertAuthzDenied(ownerForeignProgress, 'owner foreign project progress');

      // Provider connections: the instance owner's scope is its own
      // userKey/workspace only (still not a wildcard); no A/B/C account id
      // appears and their per-account scopes above never include the owner.
      const ownerConns = await get(runtime.app, '/api/v1/plugins/connections', ctx.owner.cookie);
      assert.equal(ownerConns.status, 200, ownerConns.text);
      assert.equal(ownerConns.body.scope.userKey, ctx.owner.userId);
      assert.equal(ownerConns.body.scope.workspaceId, runtime.bootstrap.workspaceId);
      assert.deepEqual(ownerConns.body.connections, []);
      assert.equal(ownerConns.text.includes(ctx.a.accountId), false);
      assert.equal(ownerConns.text.includes(ctx.b.accountId), false);
      assert.equal(ownerConns.text.includes(ctx.c.accountId), false);

      // Explicit share A→B (read) extends model/commercial project-attributed
      // rows to B through the intended w132 project-readable rule; plugin
      // events stay account-only and C stays excluded.
      const share = await post(runtime.app, '/api/v1/shares', ctx.a.cookie, {
        accountId: ctx.b.accountId, resourceType: 'project', resourceId: ctx.a.projectId, actions: ['read'],
      });
      assert.equal(share.status, 201, share.text);
      const bModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.b.cookie);
      assert.deepEqual((bModel.body.events ?? []).map((e) => e.id).sort(),
        ['mpe_w139_a', 'mpe_w139_b'], 'shared project model events are readable by B');
      const bPlugin = await get(runtime.app, '/api/v1/plugins/w139-simname-plugin/events', ctx.b.cookie);
      assert.deepEqual((bPlugin.body.events ?? []).map((e) => e.id), ['pev_w139_b'],
        'plugin events remain account-only after a project share');
      const bCommercial = await get(runtime.app, '/api/v1/commercial/events', ctx.b.cookie);
      assert.deepEqual((bCommercial.body.events ?? []).map((e) => e.id).sort(),
        ['ce_w139_a', 'ce_w139_b'], 'shared project commercial events are readable by B');
      const cModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.c.cookie);
      assert.deepEqual((cModel.body.events ?? []).map((e) => e.id), ['mpe_w139_c'],
        'lookalike C is still excluded after the A→B share');
      assert.ok(db.prepare('SELECT COUNT(*) c FROM shall_resource_shares').get().c === 1);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 7. Explicit share: before it, the similar-name accounts are strictly
//    separate; after A shares one project (read) with B's exact account, B can
//    read that project subtree and nothing else; C (lookalike) is unaffected;
//    B cannot write or re-share; revoke removes access immediately.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: explicit read share opens only the shared project subtree to B, never to lookalike C', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);
      const db = runtime.db;

      // Before any share: B cannot reach A's project through any route.
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.b.cookie), 'B prompts(A) before share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/conversations?projectId=${ctx.a.projectId}`, ctx.b.cookie), 'B conversations(A) before share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/knowledge/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`, ctx.b.cookie),
      'B knowledge search(A) before share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/goals?projectId=${ctx.a.projectId}`, ctx.b.cookie), 'B goals(A) before share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/backlog/items?backlogId=${data.a.backlogId}`, ctx.b.cookie), 'B backlog items(A) before share');
      const before = await get(runtime.app, '/api/v1/projects', ctx.b.cookie);
      assert.equal(before.text.includes(ctx.a.projectId), false, 'B project list excludes A before share');
      const beforeApprovals = await get(runtime.app, '/api/v1/approvals', ctx.b.cookie);
      for (const id of data.a.approvalIds) assert.equal(beforeApprovals.text.includes(id), false);

      const share = await post(runtime.app, '/api/v1/shares', ctx.a.cookie, {
        accountId: ctx.b.accountId, resourceType: 'project', resourceId: ctx.a.projectId, actions: ['read'],
      });
      assert.equal(share.status, 201, share.text);
      const shareId = share.body.share.id;
      assert.equal(share.body.share.accountId, ctx.b.accountId);

      // B now reads A's project subtree through the real routes.
      const projects = await get(runtime.app, '/api/v1/projects', ctx.b.cookie);
      assert.equal(projects.status, 200, projects.text);
      assert.deepEqual(projects.body.projects.map((x) => x.id).sort(),
        [ctx.a.projectId, ctx.b.projectId].sort(), 'B sees own + explicitly shared A project only');
      assert.equal(projects.text.includes(ctx.c.projectId), false, 'B never sees C after the A share');

      const prompts = await get(runtime.app, `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.b.cookie);
      assert.equal(prompts.status, 200, prompts.text);
      assert.deepEqual(idsOf(prompts.body.runs), [...data.a.promptIds].sort(),
        'B reads the shared project prompts (read share)');
      assert.deepEqual({
        total: prompts.body.total, queued: prompts.body.queued,
        waiting: prompts.body.waiting, running: prompts.body.running,
      }, PROMPT_COUNTS.a, 'shared project prompt counts are A\'s own (not global)');

      const conversations = await get(runtime.app,
        `/api/v1/conversations?projectId=${ctx.a.projectId}`, ctx.b.cookie);
      assert.equal(conversations.status, 200, conversations.text);
      assert.deepEqual(idsOf(conversations.body.conversations), [...data.a.conversationIds].sort());
      const goals = await get(runtime.app, `/api/v1/goals?projectId=${ctx.a.projectId}`, ctx.b.cookie);
      assert.equal(goals.status, 200, goals.text);
      assert.deepEqual(idsOf(goals.body.items), [...data.a.goalIds].sort());
      assert.equal(goals.body.total, COUNTS.a.goals);
      const knowledge = await get(runtime.app,
        `/api/v1/knowledge/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`, ctx.b.cookie);
      assert.equal(knowledge.status, 200, knowledge.text);
      assert.deepEqual(idsOf(knowledge.body.records), [...data.a.knowledgeIds].sort());
      const graph = await get(runtime.app,
        `/api/v1/context-graph/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`, ctx.b.cookie);
      assert.equal(graph.status, 200, graph.text);
      assert.deepEqual(idsOf(graph.body.nodes), [...data.a.nodeIds].sort());
      const items = await get(runtime.app,
        `/api/v1/backlog/items?backlogId=${data.a.backlogId}`, ctx.b.cookie);
      assert.equal(items.status, 200, items.text);
      assert.deepEqual(idsOf(items.body.items), [...data.a.promptIds].sort());
      assert.equal(items.body.total, COUNTS.a.prompts);
      const approvals = await get(runtime.app, '/api/v1/approvals', ctx.b.cookie);
      assert.equal(approvals.status, 200, approvals.text);
      for (const id of data.a.approvalIds) assert.ok(approvals.text.includes(id),
        'an approval on the shared project becomes readable');
      for (const id of data.c.approvalIds) assert.equal(approvals.text.includes(id), false);

      // A read share also makes the shared project's notifications readable
      // and mark-read (w58 project read); lookalike C still cannot see them.
      const sharedNotif = await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.a.projectId}`, ctx.b.cookie);
      assert.equal(sharedNotif.status, 200, sharedNotif.text);
      assert.deepEqual(idsOf(sharedNotif.body.notifications), [...data.a.notificationIds].sort());
      assert.equal(sharedNotif.body.unread, 2);
      const sharedRead = await post(runtime.app,
        `/api/v1/notifications/${data.a.notificationIds[0]}/read`, ctx.b.cookie, { projectId: ctx.a.projectId });
      assert.equal(sharedRead.status, 200, sharedRead.text);
      const sharedReadAll = await post(runtime.app, '/api/v1/notifications/read-all', ctx.b.cookie,
        { projectId: ctx.a.projectId });
      assert.equal(sharedReadAll.status, 200, sharedReadAll.text);
      assert.equal(sharedReadAll.body.marked, 1);

      // Read share does not permit writes on A's project.
      const promptCountBefore = db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?')
        .get(ctx.a.projectId).c;
      const writePrompt = await post(runtime.app, '/api/v1/prompts', ctx.b.cookie, {
        projectId: ctx.a.projectId, promptText: `${TOKEN} injected by B`, mode: 'ask',
      });
      assertAuthzDenied(writePrompt, 'B prompt write on shared read-only project');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?')
        .get(ctx.a.projectId).c, promptCountBefore, 'denied write inserted no prompt into A\'s project');
      assertAuthzDenied(await post(runtime.app, '/api/v1/conversations', ctx.b.cookie,
        { projectId: ctx.a.projectId, title: 'B injected' }), 'B conversation write on shared read-only project');
      // A read share makes an approval readable but not decidable.
      assertAuthzDenied(await post(runtime.app,
        `/api/v1/approvals/${data.a.approvalIds[0]}/decide`, ctx.b.cookie, { decision: 'approved' }),
      'B decide on approval readable through a read share');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(data.a.approvalIds[0]).status,
        'pending');
      // B cannot re-share A's project (share action is not in the read grant).
      const reshare = await post(runtime.app, '/api/v1/shares', ctx.b.cookie, {
        accountId: ctx.c.accountId, resourceType: 'project', resourceId: ctx.a.projectId, actions: ['read'],
      });
      assert.equal(reshare.status, 403, reshare.text);
      assert.equal(reshare.body.code, 'shares/forbidden');
      assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_resource_shares').get().c, 1,
        'B could not mint a share on A\'s project');

      // Lookalike C is unaffected by the A→B share (no name/email matching).
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.c.cookie), 'C prompts(A) after A→B share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/knowledge/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`, ctx.c.cookie),
      'C knowledge search(A) after A→B share');
      const cProjects = await get(runtime.app, '/api/v1/projects', ctx.c.cookie);
      assert.equal(cProjects.text.includes(ctx.a.projectId), false, 'C project list excludes A');
      const cMine = await get(runtime.app, '/api/v1/shares/mine', ctx.c.cookie);
      assert.deepEqual(cMine.body.shares, [], 'C holds no share');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.a.projectId}`, ctx.c.cookie),
      'C notifications(A) after A→B share');

      // Revoke removes B's access on the very next request.
      const revoke = await post(runtime.app,
        `/api/v1/shares/${shareId}/revoke`, ctx.a.cookie, { reason: 'w139 similar-name test revoke' });
      assert.equal(revoke.status, 200, revoke.text);
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.b.cookie), 'B prompts(A) after revoke');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/knowledge/search?projectId=${ctx.a.projectId}&q=${encodeURIComponent(TOKEN)}`, ctx.b.cookie),
      'B knowledge search(A) after revoke');
      const afterRevoke = await get(runtime.app, '/api/v1/projects', ctx.b.cookie);
      assert.equal(afterRevoke.text.includes(ctx.a.projectId), false, 'B project list excludes A after revoke');
      const afterMine = await get(runtime.app, '/api/v1/shares/mine', ctx.b.cookie);
      assert.deepEqual(afterMine.body.shares, [], 'revoked share leaves B\'s active mine list');
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.a.projectId}`, ctx.b.cookie),
      'B notifications(A) after revoke');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 8. Owner-legacy breadth (documented, not a similar-name regression). The
//    instance owner account keeps the pre-auth full-visibility fallthrough on
//    families that were never wired to w58: global aggregates, the progress
//    list and the global event feeds. (Notifications were wired in the w139
//    follow-up and are no longer part of this set — see test 5.) Reported for
//    the Lead to decide; the test pins the current behaviour so a future
//    wiring change updates it.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: INSTANCE OWNER is w58-scoped like any session (D2 fixed)', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);
      const installed = await post(runtime.app, '/api/v1/plugins/install', ctx.owner.cookie, {
        manifest: { id: 'w139-simname-plugin', name: 'W139 Simname Plugin', version: '1.0.0',
          apiVersion: '1', type: 'tool' },
      });
      assert.equal(installed.status, 201, installed.text);
      const events = seedEventFeeds(runtime, ctx);
      const db = runtime.db;

      // The state summary is filtered by the caller's w58-accessible ids for
      // every session, including the instance owner.
      const totalProjects = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
      assert.equal(totalProjects, 4, 'A + B + C + owner project');
      const summary = await get(runtime.app, '/api/v1/state/summary', ctx.owner.cookie);
      assert.equal(summary.status, 200, summary.text);
      assert.equal(summary.body.projects, 1,
        'state/summary counts only the instance owner\'s accessible project');
      assert.ok(summary.body.projects < totalProjects, 'cross-account projects are excluded');
      assert.equal(summary.body.workItems, 0, 'state/summary excludes A/B/C work items');
      assert.equal(summary.body.pendingApprovals, 0, 'state/summary excludes A/B/C approvals');
      assert.equal(summary.body.devices, 0, 'state/summary excludes other accounts\' devices');
      assert.equal(summary.body.owner.email, ctx.owner.email);

      // /api/v1/progress with an explicit foreign projectId requires w58
      // project read — the instance owner is denied like any other principal.
      const progress = await get(runtime.app,
        `/api/v1/progress?projectId=${ctx.a.projectId}`, ctx.owner.cookie);
      assertAuthzDenied(progress, 'owner foreign project progress');
      for (const id of data.a.promptIds) {
        assert.equal(progress.text.includes(id), false, `owner progress must not expose A prompt ${id}`);
      }
      // The owner's own explicit project and the unscoped list remain readable
      // and contain only rows from w58-accessible projects (none here).
      const ownerProgress = await get(runtime.app,
        `/api/v1/progress?projectId=${ctx.ownerProjectId}`, ctx.owner.cookie);
      assert.equal(ownerProgress.status, 200, ownerProgress.text);
      assert.deepEqual(ownerProgress.body.prompts, []);
      const ownerUnscoped = await get(runtime.app, '/api/v1/progress', ctx.owner.cookie);
      assert.equal(ownerUnscoped.status, 200, ownerUnscoped.text);
      assert.deepEqual(ownerUnscoped.body.prompts, [], 'unscoped owner progress excludes A/B/C prompts');

      // The w58 gate also stops the owner on the wired prompt route.
      assertAuthzDenied(await get(runtime.app,
        `/api/v1/prompts?projectId=${ctx.a.projectId}`, ctx.owner.cookie), 'owner w58-wired prompts route');

      // Event feeds use the same account/tenant/project predicate for the
      // instance owner: no other-account rows and no legacy NULL-ownership rows.
      const model = await get(runtime.app, '/api/v1/model-evolution/events', ctx.owner.cookie);
      const commercial = await get(runtime.app, '/api/v1/commercial/events', ctx.owner.cookie);
      const plugin = await get(runtime.app, '/api/v1/plugins/w139-simname-plugin/events', ctx.owner.cookie);
      for (const res of [model, commercial, plugin]) assert.equal(res.status, 200, res.text);
      assert.deepEqual(model.body.events, [], 'owner model feed excludes A/B/C and legacy rows');
      assert.deepEqual(commercial.body.events, [], 'owner commercial feed excludes same-tenant account rows');
      const ownerPluginIds = (plugin.body.events ?? []).map((e) => e.id);
      assert.equal(plugin.body.events.length, 1, 'owner plugin feed has only the owner-installed event');
      assert.equal(plugin.body.events[0].type, 'installed');
      for (const id of ['pev_w139_a', 'pev_w139_b', 'pev_w139_c', events.legacyPluginId]) {
        assert.equal(ownerPluginIds.includes(id), false, `owner plugin feed excludes ${id}`);
      }
      for (const id of ['mpe_w139_a', 'mpe_w139_b', 'mpe_w139_c', events.legacyModelId]) {
        assert.equal(model.text.includes(id), false, `owner model feed excludes ${id}`);
      }
      for (const id of ['ce_w139_a', 'ce_w139_b', 'ce_w139_c', events.legacyCommercialId]) {
        assert.equal(commercial.text.includes(id), false, `owner commercial feed excludes ${id}`);
      }

      // A/B/C stay fail-closed on the remaining owner-only families, while the
      // now w58-scoped summary/progress and per-account provider connections
      // return only each caller's own rows.
      for (const key of ['a', 'b', 'c']) {
        for (const path of [
          '/api/v1/plugins',
        ]) {
          const res = await get(runtime.app, path, ctx[key].cookie);
          assert.equal(res.status, 403, `${key}: ${path} must stay fail-closed: ${res.status} ${res.text}`);
          assert.equal(res.body.code, 'authz/route-not-wired', `${key}: ${path}`);
        }
        // V6.4 A05 last slice: model-evolution reviews and commercial editions
        // are scoped reads now (session-own reviews; own-tenant entitlement
        // rows). Neither exposes another account's or tenant's rows.
        const ownReviews = await get(runtime.app, '/api/v1/model-evolution/reviews', ctx[key].cookie);
        assert.equal(ownReviews.status, 200, `${key}: own reviews: ${ownReviews.text}`);
        assert.ok((ownReviews.body.reviews ?? []).every((review) => review.createdBy === ctx[key].userId),
          `${key}: reviews list only session-created rows`);
        const ownEditions = await get(runtime.app, '/api/v1/commercial/editions', ctx[key].cookie);
        assert.equal(ownEditions.status, 200, `${key}: own tenant commercial editions: ${ownEditions.text}`);
        assert.ok((ownEditions.body.editions ?? []).every((edition) => edition.tenantId === ctx[key].tenantId),
          `${key}: editions stay inside the caller tenant`);
        const ownConns = await get(runtime.app, '/api/v1/plugins/connections', ctx[key].cookie);
        assert.equal(ownConns.status, 200, `${key}: own provider connections: ${ownConns.text}`);
        assert.equal(ownConns.body.scope.userKey, ctx[key].userId);
        assert.equal(ownConns.body.scope.workspaceId, ctx[key].workspaceId);
        assert.deepEqual(ownConns.body.connections, [], `${key}: only its own connection scope`);
        const ownSummary = await get(runtime.app, '/api/v1/state/summary', ctx[key].cookie);
        assert.equal(ownSummary.status, 200, `${key}: own state summary: ${ownSummary.text}`);
        assert.equal(ownSummary.body.projects, 1, `${key}: only its own project is counted`);
        assert.equal(ownSummary.body.workItems, data[key].counts.workItems, `${key}: own work item count`);
        assert.equal(ownSummary.body.pendingApprovals, data[key].counts.approvals, `${key}: own approval count`);
        assert.equal(ownSummary.body.devices, 0, `${key}: no devices are owned by this account`);
        const ownProgress = await get(runtime.app,
          `/api/v1/progress?projectId=${ctx[key].projectId}`, ctx[key].cookie);
        assert.equal(ownProgress.status, 200, `${key}: own project progress: ${ownProgress.text}`);
        assert.deepEqual((ownProgress.body.prompts ?? []).map((p) => p.id).sort(),
          [...data[key].promptIds].sort(), `${key}: own project progress lists its own prompts`);
        const ownUnscoped = await get(runtime.app, '/api/v1/progress', ctx[key].cookie);
        assert.equal(ownUnscoped.status, 200, `${key}: unscoped progress: ${ownUnscoped.text}`);
        assert.deepEqual((ownUnscoped.body.prompts ?? []).map((p) => p.id).sort(),
          [...data[key].promptIds].sort(), `${key}: unscoped progress lists only its own prompts`);
        const foreignKey = key === 'a' ? 'b' : 'a';
        assertAuthzDenied(await get(runtime.app,
          `/api/v1/progress?projectId=${ctx[foreignKey].projectId}`, ctx[key].cookie),
        `${key}: foreign project progress`);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 9. Notification gate boundaries: signed-out is 401 before the handler, and
//    the unconfigured legacy runtime (no auth) keeps its exact previous
//    project-scoped behaviour. No session gate is applied there.
// ---------------------------------------------------------------------------
test('V6.5 A05 similar names: notifications are 401 signed-out and legacy unconfigured behaviour is unchanged', async () => {
  const provider = await startIdp();
  try {
    await withSimnameRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedSimilarData(runtime, ctx);
      const ownerNotif = seedOwnerNotification(runtime, ctx);
      const db = runtime.db;

      // No session cookie at all.
      const unauthList = await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.a.projectId}`, undefined);
      assert.equal(unauthList.status, 401, unauthList.text);
      assert.equal(unauthList.body.code, 'auth/not-signed-in');
      assert.equal(unauthList.text.includes(TOKEN), false);
      for (const [method, path, body] of [
        ['POST', '/api/v1/notifications/read-all', { projectId: ctx.a.projectId }],
        ['POST', `/api/v1/notifications/${data.a.notificationIds[0]}/read`, { projectId: ctx.a.projectId }],
      ]) {
        const res = await api(runtime.app, method, path, undefined, body);
        assert.equal(res.status, 401, `${method} ${path} signed-out: ${res.text}`);
        assert.equal(res.body.code, 'auth/not-signed-in');
        assert.equal(res.text.includes(TOKEN), false);
      }
      // An invalid/stale cookie is also 401 at the session gate.
      const badCookie = await get(runtime.app,
        `/api/v1/notifications?projectId=${ctx.a.projectId}`, 'shall_web_session=not-a-real-session');
      assert.equal(badCookie.status, 401, badCookie.text);
      for (const id of [...data.a.notificationIds, ...data.b.notificationIds, ...data.c.notificationIds]) {
        assert.equal(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get(id).read_at, null,
          'signed-out requests marked nothing read');
      }
      assert.equal(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get(ownerNotif.notificationId).read_at,
        null);
    });

    // Legacy, auth-unconfigured runtime on a fresh temp SQLite.
    await withAuthEnv({}, async () => {
      const temp = tempSimnameDatabase();
      const legacy = createApp({
        dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      });
      try {
        const db = legacy.db;
        const projectA = 'p_w139_legacy_a';
        const projectB = 'p_w139_legacy_b';
        for (const [id, name] of [[projectA, 'Legacy Similar A'], [projectB, 'Legacy Similar B']]) {
          db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
            .run(id, legacy.bootstrap.workspaceId, name, 'greenfield', 'active');
        }
        const insertPrompt = db.prepare(`INSERT INTO prompt_runs
          (id, project_id, prompt_text, backlog_id, position, status, title, created_at)
          VALUES (?,?,?,?,?,?,?,?)`);
        insertPrompt.run('pr_w139_legacy_a', projectA, `${TOKEN} legacy prompt A`, 'bl_general', 1,
          'completed', 'Legacy Prompt A', '2026-12-22T00:00:00.000Z');
        insertPrompt.run('pr_w139_legacy_b', projectB, `${TOKEN} legacy prompt B`, 'bl_general', 1,
          'completed', 'Legacy Prompt B', '2026-12-22T00:00:00.000Z');
        const insertNotif = db.prepare(`INSERT INTO notifications
          (id, type, severity, title, body, ref_id, created_at) VALUES (?,?,?,?,?,?,?)`);
        insertNotif.run('nt_w139_legacy_a', 'simname', 'info', 'Legacy Notification A',
          `${TOKEN} legacy notification A`, 'pr_w139_legacy_a', '2026-12-22T00:00:00.000Z');
        insertNotif.run('nt_w139_legacy_b', 'simname', 'info', 'Legacy Notification B',
          `${TOKEN} legacy notification B`, 'pr_w139_legacy_b', '2026-12-22T00:00:00.000Z');

        // Same project-scoped read behaviour the legacy suite already asserts:
        // no session is required, projectId is still explicit, and a foreign
        // notification id in another project is 404.
        const listA = await get(legacy.app, `/api/v1/notifications?projectId=${projectA}`, undefined);
        assert.equal(listA.status, 200, listA.text);
        assert.deepEqual(idsOf(listA.body.notifications), ['nt_w139_legacy_a']);
        assert.equal(listA.body.unread, 1);
        const listB = await get(legacy.app, `/api/v1/notifications?projectId=${projectB}`, undefined);
        assert.equal(listB.status, 200, listB.text);
        assert.deepEqual(idsOf(listB.body.notifications), ['nt_w139_legacy_b']);
        assert.equal((await get(legacy.app, '/api/v1/notifications', undefined)).status, 400);
        assert.equal((await post(legacy.app,
          '/api/v1/notifications/nt_w139_legacy_a/read', undefined, { projectId: projectB })).status, 404);
        assert.equal((await post(legacy.app,
          '/api/v1/notifications/nt_w139_legacy_a/read', undefined, {})).status, 400);

        const markOne = await post(legacy.app,
          '/api/v1/notifications/nt_w139_legacy_a/read?projectId=' + projectA, undefined, {});
        assert.equal(markOne.status, 200, markOne.text);
        assert.ok(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get('nt_w139_legacy_a').read_at);
        assert.equal(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get('nt_w139_legacy_b').read_at, null);

        const readAllA = await post(legacy.app, '/api/v1/notifications/read-all', undefined,
          { projectId: projectA });
        assert.equal(readAllA.status, 200, readAllA.text);
        assert.equal(db.prepare('SELECT read_at FROM notifications WHERE id = ?').get('nt_w139_legacy_b').read_at,
          null, 'legacy read-all on A never touches B');
      } finally {
        try { legacy.db.close(); } finally { temp.cleanup(); }
      }
    });
  } finally { await provider.close(); }
});

// ===========================================================================
// Opt-in live Chromium E2E (SHALL_V64_SIMNAME_E2E=1; skipped by default).
//
// Two SEPARATE browser contexts (A and B) sign in through the real auth gate
// and the loopback test IdP. Each context has its own cookies and localStorage.
// Names in this suite carry a unique suffix (still near-identical) so a DOM
// leak is unambiguous. No fetch mocks, no real Google, no production data.
// ===========================================================================
test('V6.5 A05 similar names LIVE: two Chromium contexts keep sidebar/search/backlog/draft data separate', { skip: LIVE_SKIP }, async () => {
  assert.ok(playwright, 'playwright must be resolvable for the opt-in live test');
  const { chromium } = playwright;
  const { serve } = await import('@hono/node-server');
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const redirectUri = `${base}/api/v1/auth/google/callback`;
  const authOverrides = {
    SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: redirectUri, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  };
  const envKeys = [...new Set([...Object.keys(AUTH_ENV_RESET), ...Object.keys(authOverrides)])];
  const savedEnv = {};
  for (const key of envKeys) savedEnv[key] = process.env[key];
  for (const key of Object.keys(AUTH_ENV_RESET)) delete process.env[key];
  for (const [key, value] of Object.entries(authOverrides)) process.env[key] = value;

  const temp = tempSimnameDatabase();
  let provider = null; let runtime = null; let server = null; let browser = null;
  const screenshotDir = LIVE_SCREENSHOT_DIR_RAW
    ? resolve(process.cwd(), LIVE_SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = LIVE_EVIDENCE_RAW
    ? resolve(process.cwd(), LIVE_EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v64-simname-isolation-2026-12-22.json');
  mkdirSync(screenshotDir, { recursive: true });
  mkdirSync(dirname(evidencePath), { recursive: true });
  const shots = [];
  const evidence = {
    suite: 'v64-simname-isolation-live',
    generatedAt: new Date().toISOString(),
    optIn: 'SHALL_V64_SIMNAME_E2E=1',
    runtime: { db: 'temp SQLite file (real migrations through 0065)', dataDirIsTemp: true,
      authGateConfigured: true, loopbackIdpOnly: true, realGoogle: false, baseUrl: base },
    checks: {}, screenshots: shots,
  };
  const snap = async (page, name) => {
    const path = join(screenshotDir, name);
    await page.screenshot({ path });
    shots.push(relative(REPO_ROOT, path));
    return path;
  };

  try {
    provider = await startIdp(redirectUri);
    runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    const ctx = await seedPrincipals(runtime);
    const data = await seedSimilarData(runtime, ctx);
    const db = runtime.db;

    // A bare /v3 route selects an explicit default workspace. Give each
    // account its own default through the real owner-scoped API (no implicit
    // first-workspace fallback is used by the UI).
    for (const key of ['a', 'b', 'c']) {
      const setDefault = await post(runtime.app,
        `/api/v1/workspaces/${ctx[key].workspaceId}/default`, ctx[key].cookie, {});
      assert.equal(setDefault.status, 200, `default workspace (${key}): ${setDefault.text}`);
    }

    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    evidence.runtime.migrationsHead = migrations.at(-1);
    assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');

    // Unique, still-confusable per-account suffixes so DOM text alone can tell
    // whose project / conversation / prompt is rendered.
    const MARK = { a: 'ALPHA-7391', b: 'BRAVO-7392', c: 'CHARLIE-7393' };
    evidence.marks = MARK;
    for (const key of ['a', 'b', 'c']) {
      const p = ctx[key];
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(`${NAMES[key].project} ${MARK[key]}`, p.projectId);
      db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(`${NAMES[key].workspace} ${MARK[key]}`, p.workspaceId);
      db.prepare('UPDATE conversations SET title = title || ? WHERE project_id = ?').run(` ${MARK[key]}`, p.projectId);
      db.prepare('UPDATE prompt_runs SET title = COALESCE(title, prompt_text) || ? WHERE project_id = ?').run(` ${MARK[key]}`, p.projectId);
      db.prepare('UPDATE goals SET title = title || ? WHERE project_id = ?').run(` ${MARK[key]}`, p.projectId);
    }

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    evidence.runtime.port = port;
    evidence.accounts = Object.fromEntries(['owner', 'a', 'b', 'c'].map((k) => [k, {
      accountId: ctx[k].accountId, userId: ctx[k].userId, displayName: ctx[k].displayName, email: ctx[k].email,
      projectId: ctx[k].projectId, workspaceId: ctx[k].workspaceId,
    }]));

    const browserSignIn = async (key, testUser) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const diag = { consoleErrors: [], pageErrors: [], apiCalls: [] };
      page.on('pageerror', (error) => diag.pageErrors.push(error?.stack || String(error)));
      page.on('console', (message) => { if (message.type() === 'error') diag.consoleErrors.push(message.text()); });
      page.on('response', (response) => {
        try {
          const url = new URL(response.url());
          if (url.pathname.startsWith('/api/')) {
            diag.apiCalls.push(`${response.request().method()} ${url.pathname}${url.search} -> ${response.status()}`);
          }
        } catch { /* diagnostics only */ }
      });
      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      const started = await page.evaluate(async () => {
        const res = await fetch('/api/v1/auth/google/start', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ returnTo: '/v3' }),
        });
        return { status: res.status, body: await res.json() };
      });
      assert.equal(started.status, 200, 'browser auth start');
      const authUrl = new URL(started.body.authorizationUrl);
      authUrl.searchParams.set('test_user', String(testUser));
      await page.goto(authUrl.toString(), { waitUntil: 'domcontentloaded' });
      await waitUntil(async () => {
        try { return (await page.locator('#v3-account-button').innerText()).includes(USERS[key].name); } catch { return false; }
      }, { timeout: 30000, label: `${key} account button shows the signed-in display name` });
      try {
        await waitUntil(async () => {
          return page.evaluate((mark) => (document.querySelector('#v3-sidebar')?.textContent || '').includes(mark), MARK[key]);
        }, { timeout: 30000, label: `${key} sidebar/project list loaded its marker` });
      } catch (error) {
        throw new Error(`${error.message}; apiCalls=${JSON.stringify(diag.apiCalls.slice(-25))}; pageErrors=${JSON.stringify(diag.pageErrors)}`);
      }
      return { context, page, diag };
    };

    // --- B: similar name "Shall Owner 2", own org/workspace/project only -----
    const B = await browserSignIn('b', 2);
    const bBody = await B.page.locator('body').innerText();
    const bSidebar = await B.page.locator('#v3-sidebar').innerText();
    const bProjects = bSidebar;
    const bConversations = bSidebar;
    evidence.checks.signInB = {
      accountNameShown: USERS.b.name, ownMarkerVisible: bBody.includes(MARK.b),
      foreignMarkerAbsent: !bBody.includes(MARK.a) && !bBody.includes(MARK.c),
      foreignNameAbsent: !bBody.includes(USERS.a.email) && !bBody.includes(USERS.c.email)
        && !bBody.includes(USERS.c.name),
      sidebarHasOwn: bSidebar.includes(MARK.b), projectsHasOwn: bProjects.includes(MARK.b),
      projectsExcludeOthers: !bProjects.includes(MARK.a) && !bProjects.includes(MARK.c),
      conversationsExcludeOthers: !bConversations.includes(MARK.a) && !bConversations.includes(MARK.c),
    };
    assert.equal(bBody.includes(MARK.b), true, 'B sees its own marker in the DOM');
    assert.equal(bBody.includes(MARK.a), false, 'B DOM never contains A\'s project/workspace marker');
    assert.equal(bBody.includes(MARK.c), false, 'B DOM never contains C\'s lookalike marker');
    assert.equal(bSidebar.includes(MARK.b), true, 'B sidebar shows its own workspace/project');
    assert.equal(bSidebar.includes(MARK.a), false, 'B sidebar never shows A');
    assert.equal(bSidebar.includes(MARK.c), false, 'B sidebar never shows C');
    assert.equal(bProjects.includes(MARK.b), true, 'B project list shows its own project');
    assert.equal(bProjects.includes(MARK.a), false, 'B project list excludes A\'s identical-name project');
    assert.equal(bProjects.includes(MARK.c), false, 'B project list excludes C\'s lookalike project');
    assert.equal(bConversations.includes(MARK.a), false, 'B conversation list excludes A');
    assert.equal(bConversations.includes(MARK.c), false, 'B conversation list excludes C');

    // Workspace selector: only B's workspace id is offered.
    const bWorkspaceOptions = await B.page.$$eval('#v3-sidebar-workspace option', (els) => els.map((el) => ({ value: el.value, text: el.textContent || '' })));
    evidence.checks.bWorkspaceOptions = bWorkspaceOptions;
    assert.equal(bWorkspaceOptions.some((o) => o.value === ctx.b.workspaceId), true, 'B workspace select has own workspace');
    assert.equal(bWorkspaceOptions.some((o) => o.value === ctx.a.workspaceId || o.value === ctx.c.workspaceId), false,
      'B workspace select has no foreign workspace');
    await snap(B.page, 'v64-simname-isolation-b-sidebar.png');

    // --- palette search: only B's records can match the similar names -------
    await B.page.evaluate(() => document.getElementById('v3-palette-open').click());
    await B.page.waitForFunction(() => !document.getElementById('v3-palette').hidden, null, { timeout: 10000 });
    await B.page.fill('#v3-palette-input', 'Shall Owner Launch');
    await sleep(150);
    const paletteText = await B.page.locator('#v3-palette-list').innerText();
    evidence.checks.bPaletteSearch = {
      query: 'Shall Owner Launch', ownMarkerInResults: paletteText.includes(MARK.b),
      foreignMarkersAbsent: !paletteText.includes(MARK.a) && !paletteText.includes(MARK.c),
      sample: paletteText.slice(0, 600),
    };
    assert.equal(paletteText.includes(MARK.b), true, 'B palette search finds own project marker');
    assert.equal(paletteText.includes(MARK.a), false, 'B palette search never lists A\'s project/workspace/conversation');
    assert.equal(paletteText.includes(MARK.c), false, 'B palette search never lists C');
    await snap(B.page, 'v64-simname-isolation-b-palette-search.png');
    await B.page.keyboard.press('Escape');

    // --- backlog search (server-side /api/v1/backlog/items?q=) ---------------
    await B.page.locator(`[data-sidebar-id="project:${ctx.b.projectId}"]`).click();
    await waitUntil(async () => (await B.page.locator('#v3-sidebar').innerText()).includes(`Chat ${MARK.b}`),
      { timeout: 20000, label: 'B conversation list loaded its marker' });
    const bConversationsAfterSelect = await B.page.locator('#v3-sidebar').innerText();
    evidence.checks.bConversationsAfterSelect = {
      ownConversationVisible: bConversationsAfterSelect.includes(`Chat ${MARK.b}`),
      foreignConversationsAbsent: !bConversationsAfterSelect.includes(MARK.a) && !bConversationsAfterSelect.includes(MARK.c),
    };
    assert.equal(bConversationsAfterSelect.includes(`Chat ${MARK.b}`), true, 'B sees its own conversation in the sidebar');
    assert.equal(bConversationsAfterSelect.includes(MARK.a), false, 'B conversation list excludes A');
    assert.equal(bConversationsAfterSelect.includes(MARK.c), false, 'B conversation list excludes C');
    await B.page.locator('[data-sidebar-id="work:backlog"]').click();
    await B.page.waitForSelector('#v3-backlog-q', { state: 'visible', timeout: 20000 });
    await B.page.fill('#v3-backlog-q', TOKEN);
    await sleep(900);
    const bBacklogText = await B.page.locator('#v3-view').innerText();
    evidence.checks.bBacklogSearch = {
      query: TOKEN, ownMarkerInResults: bBacklogText.includes(MARK.b),
      foreignMarkersAbsent: !bBacklogText.includes(MARK.a) && !bBacklogText.includes(MARK.c),
    };
    assert.equal(bBacklogText.includes(MARK.b), true, 'B backlog search shows its own prompt');
    assert.equal(bBacklogText.includes(MARK.a), false, 'B backlog search never shows A\'s prompt');
    assert.equal(bBacklogText.includes(MARK.c), false, 'B backlog search never shows C');
    await snap(B.page, 'v64-simname-isolation-b-backlog-search.png');

    // --- B writes a prompt draft into its own project -------------------------
    const bDraftSecret = 'DRAFT-SECRET-BRAVO-7392';
    await B.page.locator('[data-sidebar-id="mode:chat"]').click();
    await B.page.waitForSelector('#v3-input', { state: 'visible', timeout: 20000 });
    await B.page.fill('#v3-input', bDraftSecret);
    await sleep(500);
    const bDraftState = await B.page.evaluate(() => ({
      draftKeys: Object.keys(localStorage).filter((k) => k.startsWith('shall.v3.draft.')),
      values: Object.keys(localStorage).filter((k) => k.startsWith('shall.v3.draft.')).map((k) => localStorage.getItem(k)),
    }));
    evidence.checks.bDraft = { draftKeys: bDraftState.draftKeys, hasOwnDraft: bDraftState.values.includes(bDraftSecret) };
    assert.equal(bDraftState.draftKeys.some((k) => k.includes(ctx.b.projectId)), true, 'B draft is keyed by its own project id');
    assert.equal(bDraftState.values.includes(bDraftSecret), true, 'B draft text is stored for B');
    await snap(B.page, 'v64-simname-isolation-b-draft.png');

    // --- A: similar name "Shall Owner", different browser context -----------
    const A = await browserSignIn('a', 1);
    const aBody = await A.page.locator('body').innerText();
    const aProjects = await A.page.locator('#v3-sidebar').innerText();
    evidence.checks.signInA = {
      accountNameShown: USERS.a.name, ownMarkerVisible: aBody.includes(MARK.a),
      foreignMarkerAbsent: !aBody.includes(MARK.b) && !aBody.includes(MARK.c),
      projectsExcludeOthers: !aProjects.includes(MARK.b) && !aProjects.includes(MARK.c),
    };
    assert.equal(aBody.includes(MARK.a), true, 'A sees its own marker');
    assert.equal(aBody.includes(MARK.b), false, 'A DOM never contains B\'s marker');
    assert.equal(aBody.includes(MARK.c), false, 'A DOM never contains C\'s marker');
    assert.equal(aBody.includes(bDraftSecret), false, 'A DOM never contains B\'s draft text');
    assert.equal(aBody.includes(USERS.b.email), false, 'A DOM never contains B\'s plus-address email');
    assert.equal(aBody.includes(USERS.b.name), false, 'A DOM never contains B\'s display name');
    assert.equal(aProjects.includes(MARK.b), false, 'A project list excludes B');

    const aWorkspaceOptions = await A.page.$$eval('#v3-sidebar-workspace option', (els) => els.map((el) => el.value));
    assert.equal(aWorkspaceOptions.includes(ctx.a.workspaceId), true);
    assert.equal(aWorkspaceOptions.includes(ctx.b.workspaceId), false, 'A workspace select excludes B');

    // A's localStorage has no key for B's project and no B draft text.
    const aDraftState = await A.page.evaluate(() => ({
      keys: Object.keys(localStorage),
      drafts: Object.keys(localStorage).filter((k) => k.startsWith('shall.v3.draft.')).map((k) => localStorage.getItem(k)),
      composer: document.getElementById('v3-input')?.value ?? null,
    }));
    evidence.checks.aLocalStorage = {
      draftKeys: aDraftState.keys.filter((k) => k.startsWith('shall.v3.draft.')),
      noForeignDraft: !aDraftState.drafts.includes(bDraftSecret),
    };
    assert.equal(aDraftState.keys.some((k) => k.includes(ctx.b.projectId)), false,
      'A localStorage has no draft/conversation key for B\'s project');
    assert.equal(aDraftState.drafts.includes(bDraftSecret), false, 'A localStorage never holds B\'s draft');
    assert.notEqual(aDraftState.composer, bDraftSecret, 'A composer never restores B\'s draft');

    // --- A palette search: own only -----------------------------------------
    await A.page.evaluate(() => document.getElementById('v3-palette-open').click());
    await A.page.waitForFunction(() => !document.getElementById('v3-palette').hidden, null, { timeout: 10000 });
    await A.page.fill('#v3-palette-input', 'Shall Owner Launch');
    await sleep(150);
    const aPaletteText = await A.page.locator('#v3-palette-list').innerText();
    evidence.checks.aPaletteSearch = {
      query: 'Shall Owner Launch', ownMarkerInResults: aPaletteText.includes(MARK.a),
      foreignMarkersAbsent: !aPaletteText.includes(MARK.b) && !aPaletteText.includes(MARK.c),
    };
    assert.equal(aPaletteText.includes(MARK.a), true);
    assert.equal(aPaletteText.includes(MARK.b), false, 'A palette search never lists B');
    assert.equal(aPaletteText.includes(MARK.c), false, 'A palette search never lists C');
    await snap(A.page, 'v64-simname-isolation-a-palette-search.png');
    await A.page.keyboard.press('Escape');
    await snap(A.page, 'v64-simname-isolation-a-sidebar.png');

    // --- follow-up: owner-only optional background fetches are skipped, no
    // uncaught page errors, and notifications are w58 project-scoped through
    // the real browser session cookies. --------------------------------------
    const apiPathsOf = (diag) => diag.apiCalls.map((line) => line.split(' ')[1].split('?')[0]);
    const ownerOnlyPaths = ['/api/v1/models', '/api/v1/workforce/roles', '/api/v1/inbox', '/api/v1/plugins/adapters/status'];
    for (const [label, contextDiag] of [['a', A.diag], ['b', B.diag]]) {
      assert.equal(contextDiag.pageErrors.length, 0, `${label}: no uncaught page error: ${JSON.stringify(contextDiag.pageErrors)}`);
      assert.equal(contextDiag.consoleErrors.length, 0, `${label}: no console/network errors: ${JSON.stringify(contextDiag.consoleErrors)}`);
      assert.equal(contextDiag.apiCalls.some((line) => line.endsWith(' -> 403')), false,
        `${label}: non-owner UI made no 403 background request: ${JSON.stringify(contextDiag.apiCalls.filter((l) => l.endsWith(' -> 403')))}`);
      for (const pathName of ownerOnlyPaths) {
        assert.equal(apiPathsOf(contextDiag).includes(pathName), false,
          `${label}: owner-only background fetch skipped (${pathName})`);
      }
    }
    const bOwnNotifications = await B.page.evaluate(async (projectId) => {
      const res = await fetch('/api/v1/notifications?projectId=' + encodeURIComponent(projectId));
      return { status: res.status, body: await res.json() };
    }, ctx.b.projectId);
    assert.equal(bOwnNotifications.status, 200, JSON.stringify(bOwnNotifications.body));
    assert.deepEqual(idsOf(bOwnNotifications.body.notifications), [...data.b.notificationIds].sort());
    assert.equal(bOwnNotifications.body.unread, 2);
    const bForeignNotifications = await B.page.evaluate(async (projectId) => {
      const res = await fetch('/api/v1/notifications?projectId=' + encodeURIComponent(projectId));
      return { status: res.status, body: await res.json() };
    }, ctx.a.projectId);
    assert.equal(bForeignNotifications.status, 404, JSON.stringify(bForeignNotifications.body));
    assert.equal(bForeignNotifications.body.code, 'authz/not-found');
    assert.equal(JSON.stringify(bForeignNotifications.body).includes(TOKEN), false);
    const aOwnNotifications = await A.page.evaluate(async (projectId) => {
      const res = await fetch('/api/v1/notifications?projectId=' + encodeURIComponent(projectId));
      return { status: res.status, body: await res.json() };
    }, ctx.a.projectId);
    assert.equal(aOwnNotifications.status, 200);
    assert.deepEqual(idsOf(aOwnNotifications.body.notifications), [...data.a.notificationIds].sort());
    const aForeignNotifications = await A.page.evaluate(async (projectId) => {
      const res = await fetch('/api/v1/notifications?projectId=' + encodeURIComponent(projectId));
      return { status: res.status, body: await res.json() };
    }, ctx.b.projectId);
    assert.equal(aForeignNotifications.status, 404);
    evidence.checks.notificationsScopedInBrowser = {
      bOwnStatus: bOwnNotifications.status, bOwnCount: bOwnNotifications.body.notifications.length,
      bForeignStatus: bForeignNotifications.status, aOwnStatus: aOwnNotifications.status,
      aForeignStatus: aForeignNotifications.status,
    };
    evidence.checks.ownerOnlyBackgroundSkipped = {
      paths: ownerOnlyPaths, aApiCallCount: A.diag.apiCalls.length, bApiCallCount: B.diag.apiCalls.length,
    };

    // Diagnostics are evidence only.
    evidence.diagnostics = {
      b: { consoleErrors: B.diag.consoleErrors, pageErrors: B.diag.pageErrors,
        apiStatuses: [...new Set(B.diag.apiCalls.map((line) => line.replace(/^.* -> /, '')))],
        apiCalls: B.diag.apiCalls },
      a: { consoleErrors: A.diag.consoleErrors, pageErrors: A.diag.pageErrors,
        apiStatuses: [...new Set(A.diag.apiCalls.map((line) => line.replace(/^.* -> /, '')))],
        apiCalls: A.diag.apiCalls },
    };
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    await B.context.close();
    await A.context.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await new Promise((res) => server.close(res));
    try { runtime?.db?.close(); } catch { /* already closed */ }
    temp.cleanup();
    if (provider) await provider.close();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});
