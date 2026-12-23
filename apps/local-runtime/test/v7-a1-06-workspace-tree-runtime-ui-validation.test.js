// V7-A1-06 / SW-591 / WORKSPACE-RICH — INDEPENDENT validation.
//
// Own fixtures, own probes. No product source edits, no existing-test helper
// imports, no full `npm test`, no Keychain / SecureStore / credentials suites.
//
// Scope:
//   1. real temp createApp + gated loopback synthetic IdP: owner-only snapshot
//      and mutations (401/403), actor/query/body spoof isolation, unknown and
//      foreign workspace/item 404, storage keyed by the verified actor only;
//   2. real createApp HTTP owner journey: create folder/general chat/project
//      chat → pin/unpin one reference counted once → reopen (selection+recency,
//      no auto-expand) → impact preview with a real running run → explicit keep
//      required → archive blocks new tree work → Archived smart view → restore
//      reactivated:false / selection unchanged / no resumed run or schedule →
//      reversible trash + undo closure with canonical rows and source repos intact;
//   3. move cycle/self/duplicate rejection, revision-bound preview token,
//      per-window state + enabled modes independence, restart rehydration;
//   4. opt-in real Chromium pass for ellipsis/right-click/keyboard/long-press
//      menus, status colour+text+icon, smart-view counts, the archived send
//      guard, restore without a route change, and 390/360 overflow.
//
// Live browser pass (skipped unless opted in; keychain-free, in-memory SQLite,
// dynamic loopback port):
//   SHALL_W591_WORKSPACE_TREE_UI=1 node --test \
//     apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createWorkspaceTreeModel } from '../src/workspaceTree.js';
import { WorkspaceTreeStore } from '../src/workspaceTreeStore.js';
import {
  V7_WORKSPACE_TREE_PATHS,
  V7_WORKSPACE_TREE_STATIC_PATHS,
} from '../src/v7WorkspaceTreeWiring.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const TREE = '/api/v1/workspace-tree';
const OWNER_PATHS = [
  'pin', 'favorite', 'rename', 'appearance', 'createFolder', 'createChat', 'move',
  'archive', 'restore', 'trash', 'undoTrash', 'windowState', 'enabledModes', 'reopen', 'preview',
];

async function req(app, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data, text, headers: res.headers };
}

async function snapshotReq(app, windowId = 'main', cookie) {
  const res = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`, { cookie });
  assert.equal(res.status, 200, `snapshot ${windowId}: ${res.text}`);
  return res.body.snapshot;
}

function modelOf(snap, windowId = 'main') {
  return createWorkspaceTreeModel(snap, { windowId });
}

function viewCounts(model) {
  return Object.fromEntries(model.smartViews.map((view) => [view.id, view.count]));
}

function tableCounts(db, tables) {
  const out = {};
  for (const table of tables) {
    try { out[table] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c); }
    catch { out[table] = null; }
  }
  return out;
}

const CANONICAL_TABLES = [
  'projects', 'repositories', 'conversations', 'prompt_runs', 'schedules',
  'schedule_occurrences', 'goals', 'goal_dependencies', 'memory_entries',
  'permission_grants', 'work_items', 'work_item_deps', 'action_items',
];

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// ---------------------------------------------------------------------------
// 1. Real temp createApp + loopback synthetic IdP: owner only, spoof isolation
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w591tree.apps.googleusercontent.com';
const CLIENT_SECRET = ['w591', 'validation-only', 'client-secret'].join('-');
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-w591-owner', email: 'w591-owner@example.invalid', email_verified: true, name: 'W591 Owner', picture: 'https://example.invalid/w591-owner.png' });
const OTHER_USER = Object.freeze({ sub: 'google-sub-w591-other', email: 'w591-other@example.invalid', email_verified: true, name: 'W591 Other', picture: 'https://example.invalid/w591-other.png' });
const OTHER_USER_ID = 'u_w591_other_member';
const FOREIGN_ORG = 'org_w591_foreign';
const FOREIGN_WS = 'ws_w591_foreign';

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function linkIdentity(runtime, { subject, ownerUserId }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w591-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w591-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w591-synthetic-test-identity' },
  });
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, await start.clone().text());
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const authorized = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorized.status, 302, `loopback IdP authorize returned ${authorized.status}`);
  const callback = new URL(authorized.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, await callbackRes.clone().text());
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return `shall_web_session=${session}`;
}

test('V7-A1-06 validation: real createApp + loopback IdP — owner-only snapshot/mutations, 401/403, spoof isolation, foreign workspace 404', async (t) => {
  const savedEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  let provider; let runtime; let dir;
  t.after(async () => {
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { runtime?.db?.close?.(); } catch { /* already closed */ }
    try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    try { await provider?.close?.(); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  });

  const port = await reserveLoopbackPort();
  const redirectUri = `http://127.0.0.1:${port}/api/v1/auth/google/callback`;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  provider = await startLoopbackTestIdentityProvider({
    clientId: CLIENT_ID, redirectUri, clientSecret: CLIENT_SECRET,
    users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
  });
  delete process.env.SHALL_TEST_ONLY_IDP;
  Object.assign(process.env, {
    SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: redirectUri, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  });

  dir = mkdtempSync(join(tmpdir(), 'shall-w591-tree-auth-'));
  runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
    authTestIdp: provider, v7WatchdogTickMs: 0,
  });
  const { app, db, bootstrap } = runtime;
  const ownerId = bootstrap.owner.id;
  const ws1 = bootstrap.workspaceId;

  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: ownerId });
  const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerId).tenant_id;
  const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ws1).org_id;
  db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(OTHER_USER_ID, tenantId, OTHER_USER.email, 'W591 Other Member', 'org_owner', 'active');
  db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, OTHER_USER_ID, 'org_owner');
  await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: OTHER_USER_ID });
  // Linking needs a legacy owner; the signed-in non-owner becomes a plain member.
  db.prepare("UPDATE users SET role = 'engineer' WHERE id = ?").run(OTHER_USER_ID);
  db.prepare("UPDATE org_members SET org_role = 'member' WHERE user_id = ?").run(OTHER_USER_ID);

  // A second organization/workspace that only the other member belongs to.
  db.prepare('INSERT INTO organizations (id, tenant_id, name, created_at) VALUES (?,?,?,?)')
    .run(FOREIGN_ORG, tenantId, 'W591 Foreign Org', '2026-12-23T08:00:00.000Z');
  db.prepare('INSERT INTO workspaces (id, org_id, name, created_at) VALUES (?,?,?,?)')
    .run(FOREIGN_WS, FOREIGN_ORG, 'W591 Foreign Workspace', '2026-12-23T08:00:00.000Z');
  db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(FOREIGN_ORG, OTHER_USER_ID, 'org_owner');

  const ownerCookie = await signIn(app);
  const otherCookie = await signIn(app, { params: { test_user: '1' } });

  // --- signed out: 401 on snapshot + mutations -------------------------------
  const anonGet = await req(app, `${TREE}?windowId=pane-auth`);
  assert.equal(anonGet.status, 401, anonGet.text);
  assert.equal(anonGet.body.code, 'auth/not-signed-in');
  const anonPin = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: ws1, key: `workspace:${ws1}`, pinned: true, expectedRevision: 0 } });
  assert.equal(anonPin.status, 401, anonPin.text);
  const anonTrash = await req(app, `${TREE}/trash`);
  assert.equal(anonTrash.status, 401, anonTrash.text);

  // --- signed-in non-owner: 403 on snapshot + every mutation ----------------
  const otherGet = await req(app, `${TREE}?windowId=pane-other`, { cookie: otherCookie });
  assert.equal(otherGet.status, 403, otherGet.text);
  assert.equal(otherGet.body.code, 'authz/route-not-wired');
  const otherTrash = await req(app, `${TREE}/trash`, { cookie: otherCookie });
  assert.equal(otherTrash.status, 403, otherTrash.text);
  for (const name of OWNER_PATHS) {
    const path = V7_WORKSPACE_TREE_PATHS[name];
    const res = await req(app, path, { method: 'POST', cookie: otherCookie, body: { workspaceId: ws1, key: `workspace:${ws1}`, pinned: true, expectedRevision: 0 } });
    assert.equal(res.status, 403, `non-owner ${name}: ${res.text}`);
    assert.equal(res.body.code, 'authz/route-not-wired', `non-owner ${name} gate code`);
  }

  // --- owner snapshot --------------------------------------------------------
  const first = await req(app, `${TREE}?windowId=pane-auth`, { cookie: ownerCookie });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.body.ok, true);
  const initial = first.body.snapshot;
  assert.equal(initial.windowId, 'pane-auth');
  assert.equal(initial.revision, 0);
  assert.ok(initial.workspaces.some((w) => w.id === ws1));
  assert.equal(initial.workspaces.some((w) => w.id === FOREIGN_WS), false, 'foreign workspace never in the snapshot');

  // wrong method stays 405 with Allow + no-store
  const wrongMethod = await req(app, `${TREE}/pin`, { cookie: ownerCookie });
  assert.equal(wrongMethod.status, 405, wrongMethod.text);
  assert.equal(wrongMethod.body.code, 'workspace-tree/method-not-allowed');
  assert.match(wrongMethod.headers.get('allow') || '', /POST/);
  assert.equal(wrongMethod.headers.get('cache-control'), 'no-store');

  // --- body + query actor spoof is ignored ----------------------------------
  const spoofPin = await req(app, `${TREE}/pin?actorId=${OTHER_USER_ID}&ownerId=${OTHER_USER_ID}&workspaceId=${FOREIGN_WS}`, {
    method: 'POST', cookie: ownerCookie,
    body: {
      workspaceId: ws1, key: `workspace:${ws1}`, pinned: true, expectedRevision: 0,
      actorId: OTHER_USER_ID, ownerId: OTHER_USER_ID, userId: OTHER_USER_ID,
    },
  });
  assert.equal(spoofPin.status, 200, spoofPin.text);
  assert.equal(spoofPin.body.result.pin, true);
  assert.equal(spoofPin.body.snapshot.revision, 1);
  const pinnedModel = modelOf(spoofPin.body.snapshot, 'pane-auth');
  assert.equal(pinnedModel.pins.filter((pin) => pin.key === `workspace:${ws1}`).length, 1);
  assert.equal(pinnedModel.index[`workspace:${ws1}`].pinned, true);

  const overlayRow = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_tree_v1'").get();
  assert.ok(overlayRow, 'workspace tree overlay persisted');
  const overlay = JSON.parse(overlayRow.value_json);
  assert.deepEqual(Object.keys(overlay.owners), [ownerId], 'overlay is stored only under the verified session actor');
  assert.equal(overlay.owners[OTHER_USER_ID], undefined, 'spoofed actor keys are never written');
  assert.ok(overlay.owners[ownerId].scopes[ws1].pins[`workspace:${ws1}`], 'pin persisted under the owner scope');
  assert.equal(overlay.owners[ownerId].scopes[FOREIGN_WS] ?? null, null, 'query-spoofed workspace was not written');

  // Even the store layer (bypassing the HTTP owner gate) keys pins by actor.
  const store = new WorkspaceTreeStore(db);
  const otherTree = store.readTree({ actorId: OTHER_USER_ID, windowId: 'pane-other' });
  assert.equal(otherTree.revision, 0, 'other actor has an independent revision');
  assert.equal(otherTree.items.find((item) => item.key === `workspace:${ws1}`)?.pinned === true, false, 'owner pin is not visible to the other actor');

  // --- unknown / foreign workspace + cross-workspace item are 404 -----------
  const rev = spoofPin.body.snapshot.revision;
  const foreignPin = await req(app, `${TREE}/pin`, {
    method: 'POST', cookie: ownerCookie,
    body: { workspaceId: FOREIGN_WS, key: `workspace:${FOREIGN_WS}`, pinned: true, expectedRevision: rev },
  });
  assert.equal(foreignPin.status, 404, foreignPin.text);
  assert.equal(foreignPin.body.code, 'workspace-tree/workspace-not-found');
  const unknownPin = await req(app, `${TREE}/pin`, {
    method: 'POST', cookie: ownerCookie,
    body: { workspaceId: 'ws_w591_does_not_exist', key: 'workspace:ws_w591_does_not_exist', pinned: true, expectedRevision: rev },
  });
  assert.equal(unknownPin.status, 404, unknownPin.text);
  assert.equal(unknownPin.body.code, 'workspace-tree/workspace-not-found');
  const crossItem = await req(app, `${TREE}/rename`, {
    method: 'POST', cookie: ownerCookie,
    body: { workspaceId: ws1, key: `workspace:${FOREIGN_WS}`, name: 'stolen', expectedRevision: rev },
  });
  assert.equal(crossItem.status, 404, crossItem.text);
  assert.equal(crossItem.body.code, 'workspace-tree/item-not-found');

  // Rejected foreign/unknown writes did not bump the owner revision or create scopes.
  const afterRejects = await snapshotReq(app, 'pane-auth', ownerCookie);
  assert.equal(afterRejects.revision, rev, '404 rejects never bump the revision');
  assert.equal(afterRejects.workspaces.some((w) => w.id === FOREIGN_WS), false);
  const overlayAfter = JSON.parse(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_tree_v1'").get().value_json);
  assert.deepEqual(Object.keys(overlayAfter.owners), [ownerId]);
  assert.equal(overlayAfter.owners[ownerId].scopes[FOREIGN_WS] ?? null, null);

  // the two /v3 static modules stay public (needed before sign-in)
  for (const path of Object.values(V7_WORKSPACE_TREE_STATIC_PATHS)) {
    const res = await req(app, path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') || '', /text\/javascript/);
  }
});

// ---------------------------------------------------------------------------
// 2. Owner journey over real createApp HTTP (legacy unconfigured local owner)
// ---------------------------------------------------------------------------
test('V7-A1-06 validation: create → pin → reopen → preview/keep → archive → Archived view → restore → trash/undo over real HTTP', async (t) => {
  const rt = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  t.after(() => { try { rt.db.close(); } catch { /* already closed */ } });
  const { app, db, bootstrap } = rt;
  const ws1 = bootstrap.workspaceId;
  const ownerId = bootstrap.owner.id;
  const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerId).tenant_id;
  const post = (operation, body) => req(app, `${TREE}/${operation}`, { method: 'POST', body });
  const snap = (windowId = 'pane-a') => snapshotReq(app, windowId);

  // --- fixtures (HTTP for canonical rows; direct SQL only for repo/runs/schedules which have no simple fixture route)
  const ws2Res = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId: bootstrap.orgId, name: 'W591 Beta Studio' } });
  assert.equal(ws2Res.status, 201, ws2Res.text);
  const ws2 = ws2Res.body.workspace.id;
  const p1Res = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'W591 Alpha One', workspaceId: ws1 } });
  assert.equal(p1Res.status, 201, p1Res.text);
  const p1 = p1Res.body.project.id;
  const p2Res = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'W591 Beta Project', workspaceId: ws2 } });
  assert.equal(p2Res.status, 201, p2Res.text);
  const p2 = p2Res.body.project.id;
  const c1Res = await req(app, '/api/v1/conversations', { method: 'POST', body: { projectId: p1, title: 'W591 Existing chat' } });
  assert.equal(c1Res.status, 201, c1Res.text);
  const c1 = c1Res.body.id ?? c1Res.body.conversation?.id;
  assert.ok(c1, 'conversation id returned');
  const c2Res = await req(app, '/api/v1/conversations', { method: 'POST', body: { projectId: p2, title: 'W591 Beta chat' } });
  assert.equal(c2Res.status, 201, c2Res.text);
  const c2 = c2Res.body.id ?? c2Res.body.conversation?.id;

  db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('repo_w591_a', p1, 'w591-alpha-web', 'https://example.invalid/w591-alpha-web.git');
  db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)').run('repo_w591_b', p2, 'w591-beta-web', 'https://example.invalid/w591-beta-web.git');
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
    .run('run_w591_running', p1, 'a still-running prompt', 'running', '2026-12-23T09:00:00.000Z', c1);
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
    .run('run_w591_done', p1, 'a completed prompt', 'completed', '2026-12-22T09:00:00.000Z', c1);
  // A real active schedule and a real paused schedule for p1 (keep / no-resume checks).
  db.prepare(`INSERT INTO schedules (id, owner_user_id, tenant_id, workspace_id, project_id, title, timezone, recurrence_json,
      starts_at, created_at, updated_at, created_by, state, paused_at, paused_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('s_w591_active', ownerId, tenantId, ws1, p1, 'W591 active check', 'UTC', '{"freq":"daily","hour":9,"minute":0}',
      '2026-12-20T09:00:00.000Z', '2026-12-21T09:50:00.000Z', '2026-12-21T09:50:00.000Z', ownerId, 'active', null, null);
  db.prepare(`INSERT INTO schedules (id, owner_user_id, tenant_id, workspace_id, project_id, title, timezone, recurrence_json,
      starts_at, created_at, updated_at, created_by, state, paused_at, paused_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('s_w591_paused', ownerId, tenantId, ws1, p1, 'W591 paused check', 'UTC', '{"freq":"weekly","hour":9,"minute":0,"daysOfWeek":[1]}',
      '2026-12-20T09:00:00.000Z', '2026-12-21T09:51:00.000Z', '2026-12-21T09:51:00.000Z', ownerId, 'paused', '2026-12-22T09:00:00.000Z', ownerId);
  db.prepare('INSERT INTO schedule_occurrences (id, schedule_id, nominal_at, scheduled_for, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('occ_w591_1', 's_w591_active', '2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00.000Z', 'pending', '2026-12-21T09:52:00.000Z', '2026-12-21T09:52:00.000Z');

  let s = await snap('pane-a');
  assert.equal(s.revision, 0);
  assert.equal(s.windowId, 'pane-a');
  assert.ok(s.workspaces.some((w) => w.id === ws1));
  assert.ok(s.workspaces.some((w) => w.id === ws2));
  let rev = s.revision;

  // --- create folder → general chat → project chat ---------------------------
  let res = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name: 'W591 Research', parentId: `workspace:${ws1}`, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  const folderKey = res.body.result.folder.key;
  assert.match(folderKey, /^folder:f_[0-9a-f]+$/);
  assert.equal(res.body.snapshot.revision, rev + 1);
  rev = res.body.snapshot.revision;

  res = await post('create-chat', { windowId: 'pane-a', workspaceId: ws1, title: 'W591 Loose notes', parentId: folderKey, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  const gchatKey = res.body.result.chat.key;
  assert.match(gchatKey, /^chat:gchat_[0-9a-f]+$/);
  assert.equal(res.body.result.chat.source, 'general_chat');
  assert.equal(res.body.result.chat.projectId, null);
  rev = res.body.snapshot.revision;

  res = await post('create-chat', { windowId: 'pane-a', workspaceId: ws1, title: 'W591 Alpha project chat', projectId: p1, parentId: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  const pchatKey = res.body.result.chat.key;
  assert.match(pchatKey, /^chat:conv_[0-9a-f]+$/);
  assert.equal(res.body.result.chat.source, 'conversation');
  assert.equal(res.body.result.chat.projectId, p1);
  rev = res.body.snapshot.revision;

  // --- pin/unpin is one reference per item key; smart-view counts unchanged ---
  const beforePinModel = modelOf(await snap('pane-a'), 'pane-a');
  const countsBeforePin = viewCounts(beforePinModel);
  res = await post('pin', { windowId: 'pane-a', workspaceId: ws1, key: folderKey, pinned: true, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  res = await post('pin', { windowId: 'pane-a', workspaceId: ws1, key: folderKey, pinned: true, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  res = await post('pin', { windowId: 'pane-a', workspaceId: ws1, key: pchatKey, pinned: true, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  let pinnedModel = modelOf(res.body.snapshot, 'pane-a');
  assert.equal(pinnedModel.pins.filter((pin) => pin.key === folderKey).length, 1, 'folder pin reference counted once');
  assert.equal(pinnedModel.pins.filter((pin) => pin.key === pchatKey).length, 1, 'project-chat pin reference counted once');
  assert.equal(Object.values(pinnedModel.index).filter((node) => node.key === folderKey).length, 1, 'tree still has exactly one folder node');
  assert.equal(pinnedModel.index[folderKey].pinned, true);
  assert.equal(pinnedModel.index[pchatKey].pinned, true);
  assert.deepEqual(viewCounts(pinnedModel), countsBeforePin, 'pin flags never change smart-view counts');

  res = await post('pin', { windowId: 'pane-a', workspaceId: ws1, key: folderKey, pinned: false, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  let unpinnedModel = modelOf(res.body.snapshot, 'pane-a');
  assert.equal(unpinnedModel.pins.some((pin) => pin.key === folderKey), false);
  assert.equal(unpinnedModel.pins.some((pin) => pin.key === pchatKey), true, 'unpin is per item');
  res = await post('pin', { windowId: 'pane-a', workspaceId: ws1, key: pchatKey, pinned: false, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  unpinnedModel = modelOf(res.body.snapshot, 'pane-a');
  assert.equal(unpinnedModel.pins.length, 0, 'both unpinned → no pin references remain');

  // --- reopen: selection + recency, never auto-expands (server + model) ------
  res = await post('window-state', { windowId: 'pane-a', expectedRevision: 0, patch: { expandedIds: [folderKey] } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.result.window.expandedIds, [folderKey]);
  assert.equal(res.body.snapshot.revision, rev, 'window state never bumps content revision');
  let windowRevision = res.body.result.windowRevision;

  const beforeReopen = await snap('pane-a');
  const expandedBefore = beforeReopen.windows['pane-a'].expandedIds;
  const windowRevisionsBefore = beforeReopen.windowRevisions['pane-a'];
  res = await post('reopen', { windowId: 'pane-a', key: pchatKey, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.selectedId, pchatKey);
  assert.equal(res.body.result.workspaceId, ws1);
  assert.equal(res.body.result.revision, rev + 1);
  assert.deepEqual(res.body.result.expandedIds, expandedBefore, 'reopen does not auto-expand any ancestor');
  assert.equal(res.body.result.windowRevision, windowRevisionsBefore + 1);
  rev = res.body.snapshot.revision;
  windowRevision = res.body.result.windowRevision;
  const reopenedSnap = res.body.snapshot;
  assert.deepEqual(reopenedSnap.windows['pane-a'].expandedIds, expandedBefore);
  assert.equal(reopenedSnap.windows['pane-a'].selection.selectedId, pchatKey);
  const reopenedModel = modelOf(reopenedSnap, 'pane-a');
  assert.equal(reopenedModel.selection.selectedId, pchatKey);
  assert.equal(reopenedModel.selection.visible, false, 'selection stays hidden inside the collapsed project');
  assert.equal(reopenedModel.selection.hiddenInCollapsedSubtree, true);
  assert.equal(reopenedModel.expandedIds.includes(`project:${p1}`), false);
  assert.equal(reopenedModel.expandedIds.includes(pchatKey), false);
  assert.ok(reopenedModel.smartViews.find((v) => v.id === 'recent').items.some((i) => i.key === pchatKey), 'reopen stamps recency → Recent view');
  assert.equal(reopenedModel.smartViews.find((v) => v.id === 'recent').items[0].key, pchatKey, 'newly reopened chat is first in Recent');

  // --- stale content revision is a 409 and writes nothing -------------------
  const beforeStale = await snap('pane-a');
  const stale = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name: 'W591 Must not exist', expectedRevision: rev - 1 });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.body.code, 'workspace-tree/revision-conflict');
  assert.equal(stale.body.details.revision, rev);
  const afterStale = await snap('pane-a');
  assert.equal(afterStale.revision, rev);
  assert.equal(afterStale.items.some((item) => item.label === 'W591 Must not exist'), false);

  // --- impact preview with real running run + active schedule ----------------
  const previewRes = await post('preview', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, action: 'archive' });
  assert.equal(previewRes.status, 200, previewRes.text);
  const preview = previewRes.body.preview;
  assert.equal(preview.action, 'archive');
  assert.equal(preview.target.key, `project:${p1}`);
  assert.equal(preview.activeWork.runningRuns, 1, 'real running prompt_run counted');
  assert.equal(preview.activeWork.queuedRuns, 0);
  assert.equal(preview.activeWork.activeSchedules, 1, 'real active schedule counted');
  assert.equal(preview.requiresActiveWorkDecision, true);
  assert.deepEqual(preview.choices, ['keep']);
  assert.ok(Number.isInteger(preview.history) && preview.history >= 2);
  assert.equal(typeof preview.token, 'string');
  assert.match(preview.token, /^[0-9a-f]{24}$/);
  assert.equal(preview.history, 2, 'both history rows counted');

  // archive without a preview token → 409
  res = await post('archive', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/impact-acknowledgement-required');
  // with token but no active-work decision → 409 and nothing archived
  res = await post('archive', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, expectedRevision: rev, impactToken: preview.token });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/active-work-decision-required');
  assert.deepEqual(res.body.details.choices, ['keep']);
  // pause/stop is not wired: explicit non-keep decision → 400
  res = await post('archive', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, expectedRevision: rev, impactToken: preview.token, activeWork: { decision: 'pause' } });
  assert.equal(res.status, 400, res.text);
  assert.equal(res.body.code, 'workspace-tree/active-work-decision-unsupported');
  let unchanged = await snap('pane-a');
  assert.equal(unchanged.revision, rev);
  assert.equal(unchanged.items.find((item) => item.key === `project:${p1}`).archived, false);
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s_w591_active').state, 'active', 'a refused archive never stops/pauses work');

  // explicit keep → archive succeeds; work rows are untouched (keep)
  res = await post('archive', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, expectedRevision: rev, impactToken: preview.token, activeWork: { decision: 'keep' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.archived, true);
  assert.equal(res.body.result.alreadyArchived, false);
  assert.equal(res.body.result.activeWork, 'keep');
  rev = res.body.snapshot.revision;
  const archivedSnap = res.body.snapshot;
  const archivedModel = modelOf(archivedSnap, 'pane-a');
  assert.equal(archivedModel.index[`project:${p1}`].archived, true);
  assert.equal(archivedModel.index[`project:${p1}`].writable, false);
  assert.equal(archivedModel.index[`repo:repo_w591_a`].archived, true, 'archive is inherited by the repo');
  assert.equal(archivedModel.index[c1 ? `chat:${c1}` : ''].archived, true, 'archive is inherited by the canonical chat');
  assert.equal(archivedModel.index[pchatKey].archived, true, 'archive is inherited by the new project chat');
  assert.equal(archivedModel.index[folderKey].archived, false, 'unrelated folder not archived');
  const archivedView = archivedModel.smartViews.find((v) => v.id === 'archived');
  assert.ok(archivedView.items.some((i) => i.key === `project:${p1}`));
  assert.ok(archivedView.count >= 4, `archived smart view counts the archived work subtree (${archivedView.count})`);
  const runningView = archivedModel.smartViews.find((v) => v.id === 'running_now');
  assert.equal(runningView.items.some((i) => i.key === `project:${p1}`), false, 'archived item drops out of Running Now');
  assert.equal(archivedModel.smartViews.find((v) => v.id === 'recent').items.some((i) => i.key === `project:${p1}`), false, 'archived item drops out of Recent');
  // keep means work is not stopped or paused
  assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w591_running').status, 'running');
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s_w591_active').state, 'active');

  // --- archived blocks new tree work (create/move/rename) --------------------
  res = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name: 'W591 Under archived project', parentId: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/archived-parent');
  res = await post('create-chat', { windowId: 'pane-a', workspaceId: ws1, title: 'W591 Under archived project', projectId: p1, parentId: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/archived-parent');
  res = await post('rename', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, name: 'W591 renamed?', expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/archived');
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderKey, targetParentId: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/archived-parent');
  assert.equal((await snap('pane-a')).revision, rev, 'all archived-block rejects leave the revision untouched');

  // --- restore: flags, no resume, selection/expansion unchanged --------------
  const beforeRestore = await snap('pane-a');
  res = await post('restore', { windowId: 'pane-a', workspaceId: ws1, key: `project:${p1}`, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.restored, true);
  assert.equal(res.body.result.reactivated, false);
  assert.equal(res.body.result.resumedSchedules, 0);
  assert.equal(res.body.result.resumedRuns, 0);
  assert.equal(res.body.result.selectionChanged, false);
  rev = res.body.snapshot.revision;
  assert.deepEqual(res.body.snapshot.windows['pane-a'], beforeRestore.windows['pane-a'], 'restore leaves the window selection/expansion/mode byte-identical');
  assert.deepEqual(res.body.snapshot.windowRevisions, beforeRestore.windowRevisions, 'restore never touches window revisions');
  const restoredModel = modelOf(res.body.snapshot, 'pane-a');
  assert.equal(restoredModel.index[`project:${p1}`].archived, false);
  assert.equal(restoredModel.smartViews.find((v) => v.id === 'archived').items.some((i) => i.key === `project:${p1}`), false);
  assert.equal(restoredModel.selection.selectedId, pchatKey, 'selection unchanged by restore');
  assert.equal(restoredModel.expandedIds.includes(`project:${p1}`), false, 'restore does not auto-expand');
  assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w591_running').status, 'running', 'restore resumes nothing');
  assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w591_done').status, 'completed');
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s_w591_active').state, 'active');
  assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('s_w591_paused').state, 'paused', 'paused schedule stays paused through restore');

  // --- trash a folder closure + undo; canonical rows untouched ---------------
  res = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name: 'W591 Trash me', parentId: `workspace:${ws1}`, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  const trashFolderKey = res.body.result.folder.key;
  rev = res.body.snapshot.revision;
  res = await post('create-chat', { windowId: 'pane-a', workspaceId: ws1, title: 'W591 Trash child', parentId: trashFolderKey, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  const trashChildKey = res.body.result.chat.key;
  rev = res.body.snapshot.revision;

  const countsStart = tableCounts(db, CANONICAL_TABLES);
  const trashPreview = await post('preview', { windowId: 'pane-a', workspaceId: ws1, key: trashFolderKey, action: 'trash' });
  assert.equal(trashPreview.status, 200, trashPreview.text);
  assert.equal(trashPreview.body.preview.requiresActiveWorkDecision, false);
  res = await post('trash', { windowId: 'pane-a', workspaceId: ws1, key: trashFolderKey, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/impact-acknowledgement-required');
  res = await post('trash', { windowId: 'pane-a', workspaceId: ws1, key: trashFolderKey, expectedRevision: rev, impactToken: trashPreview.body.preview.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.trashed, true);
  assert.equal(res.body.result.reversible, true);
  const trashToken = res.body.result.token;
  assert.match(trashToken, /^trash_[0-9a-f]+$/);
  assert.ok(res.body.result.keys.includes(trashFolderKey));
  assert.ok(res.body.result.keys.includes(trashChildKey), 'trash closure includes the descendant chat');
  rev = res.body.snapshot.revision;
  const trashedSnap = res.body.snapshot;
  assert.equal(trashedSnap.items.some((item) => item.key === trashFolderKey || item.key === trashChildKey), false, 'trashed closure disappears from the tree snapshot');
  const trashListRes = await req(app, `${TREE}/trash`);
  assert.equal(trashListRes.status, 200, trashListRes.text);
  assert.ok(trashListRes.body.trash.some((entry) => entry.token === trashToken && entry.keys.includes(trashChildKey)), 'tombstone visible in trash list');
  assert.deepEqual(tableCounts(db, CANONICAL_TABLES), countsStart, 'trash only writes the overlay — canonical rows unchanged');

  res = await post('undo-trash', { windowId: 'pane-a', token: trashToken, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.restored, true);
  assert.deepEqual(res.body.result.keys.sort(), [trashFolderKey, trashChildKey].sort());
  rev = res.body.snapshot.revision;
  assert.ok(res.body.snapshot.items.some((item) => item.key === trashFolderKey), 'undo restores the folder');
  assert.ok(res.body.snapshot.items.some((item) => item.key === trashChildKey), 'undo restores the child');
  assert.equal((await req(app, `${TREE}/trash`)).body.trash.some((entry) => entry.token === trashToken), false);
  assert.deepEqual(tableCounts(db, CANONICAL_TABLES), countsStart, 'undo leaves canonical rows unchanged too');

  // --- trash a project with a source repo + chat: rows and repo stay intact --
  const p2Key = `project:${p2}`;
  const repo2Key = 'repo:repo_w591_b';
  const chat2Key = `chat:${c2}`;
  const countsBeforeProjectTrash = tableCounts(db, CANONICAL_TABLES);
  const repoRowBefore = db.prepare('SELECT * FROM repositories WHERE id = ?').get('repo_w591_b');
  const p2Preview = await post('preview', { windowId: 'pane-a', workspaceId: ws2, key: p2Key, action: 'trash' });
  assert.equal(p2Preview.status, 200, p2Preview.text);
  assert.equal(p2Preview.body.preview.requiresActiveWorkDecision, false);
  res = await post('trash', { windowId: 'pane-a', workspaceId: ws2, key: p2Key, expectedRevision: rev, impactToken: p2Preview.body.preview.token });
  assert.equal(res.status, 200, res.text);
  const p2TrashToken = res.body.result.token;
  const p2TrashKeys = res.body.result.keys;
  assert.ok(p2TrashKeys.includes(p2Key));
  assert.ok(p2TrashKeys.includes(repo2Key), 'project trash closure includes its repositories');
  assert.ok(p2TrashKeys.includes(chat2Key), 'project trash closure includes its canonical chats');
  rev = res.body.snapshot.revision;
  assert.equal(res.body.snapshot.items.some((item) => item.key === repo2Key), false);
  assert.deepEqual(tableCounts(db, CANONICAL_TABLES), countsBeforeProjectTrash, 'trashing a project deletes no row');
  assert.deepEqual(db.prepare('SELECT * FROM repositories WHERE id = ?').get('repo_w591_b'), repoRowBefore, 'the source repository row is unchanged (nothing deleted)');
  res = await post('undo-trash', { windowId: 'pane-a', token: p2TrashToken, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  rev = res.body.snapshot.revision;
  assert.ok(res.body.snapshot.items.some((item) => item.key === repo2Key), 'undo brings the repo reference back');
  assert.ok(res.body.snapshot.items.some((item) => item.key === chat2Key), 'undo brings the project chat back');
  assert.deepEqual(db.prepare('SELECT * FROM repositories WHERE id = ?').get('repo_w591_b'), repoRowBefore, 'source repo row unchanged after trash+undo');
  assert.deepEqual(tableCounts(db, CANONICAL_TABLES), countsBeforeProjectTrash);
});

// ---------------------------------------------------------------------------
// 3. Move validation + preview token, per-window state/enabled modes, restart
// ---------------------------------------------------------------------------
test('V7-A1-06 validation: move cycle/self/duplicate rejection + revision-bound preview token, per-window state/modes, restart rehydrate', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w591-tree-restart-'));
  const dbPath = join(dir, 'runtime.sqlite');
  let rt = createApp({ dbPath, dataDir: dir, autoStartScheduler: false });
  t.after(async () => {
    try { await rt?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { rt?.db?.close?.(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  const { bootstrap } = rt;
  const ws1 = bootstrap.workspaceId;
  const seed = async () => {
    const ws2Res = await req(rt.app, '/api/v1/workspaces', { method: 'POST', body: { organizationId: bootstrap.orgId, name: 'W591 Move Studio' } });
    assert.equal(ws2Res.status, 201, ws2Res.text);
    const p1Res = await req(rt.app, '/api/v1/projects', { method: 'POST', body: { name: 'W591 Move Project', workspaceId: ws1 } });
    assert.equal(p1Res.status, 201, p1Res.text);
    return { ws2: ws2Res.body.workspace.id, p1: p1Res.body.project.id };
  };
  const { ws2, p1 } = await seed();
  const post = (operation, body) => req(rt.app, `${TREE}/${operation}`, { method: 'POST', body });
  const snap = async (windowId = 'pane-a') => snapshotReq(rt.app, windowId, undefined);

  let s = await snap('pane-a');
  assert.equal(s.revision, 0);
  let rev = s.revision;
  const mk = async (name, parentId) => {
    const res = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name, parentId, expectedRevision: rev });
    assert.equal(res.status, 200, res.text);
    rev = res.body.snapshot.revision;
    return res.body.result.folder.key;
  };
  const folderA = await mk('W591 A', `workspace:${ws1}`);
  const folderB = await mk('W591 B', folderA);
  const parent = await mk('W591 Parent', `workspace:${ws1}`);
  const sharedRoot = await mk('W591 Shared', `workspace:${ws1}`);
  const sharedInParent = await mk('W591 Shared', parent);

  // --- rejection cases leave the revision and the tree untouched ------------
  const revBeforeRejects = rev;
  let res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: folderA, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/move-into-self');
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: folderB, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/move-cycle');
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: sharedRoot, targetParentId: parent, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/duplicate-target');
  assert.equal(res.body.details.duplicateKey, sharedInParent);
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: `workspace:${ws1}` });
  assert.equal(res.status, 400, res.text);
  assert.equal(res.body.code, 'workspace-tree/invalid-input', 'expectedRevision is required');
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: `workspace:${ws1}`, targetParentId: folderA, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/workspace-not-movable');
  const afterRejects = await snap('pane-a');
  assert.equal(afterRejects.revision, revBeforeRejects, 'rejected moves never bump the revision');
  assert.equal(afterRejects.items.find((item) => item.key === folderB).parentId, folderA);
  assert.equal(afterRejects.items.find((item) => item.key === sharedRoot).parentId, `workspace:${ws1}`);

  // --- a valid in-workspace move -------------------------------------------
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: sharedRoot, targetParentId: folderA, expectedRevision: rev });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.moved.parentId, folderA);
  assert.equal(res.body.result.crossScope, false);
  rev = res.body.snapshot.revision;
  const movedModel = modelOf(res.body.snapshot, 'pane-a');
  assert.equal(movedModel.index[sharedRoot].parentId, folderA);

  // --- cross-workspace move needs the revision-bound preview token ----------
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: `workspace:${ws2}`, targetWorkspaceId: ws2, expectedRevision: rev });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/impact-acknowledgement-required');
  // a token previewed for another action is not accepted
  const archivePreview = await post('preview', { windowId: 'pane-a', workspaceId: ws1, key: folderA, action: 'archive' });
  assert.equal(archivePreview.status, 200, archivePreview.text);
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: `workspace:${ws2}`, targetWorkspaceId: ws2, expectedRevision: rev, impactToken: archivePreview.body.preview.token });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/impact-acknowledgement-required', 'token is bound to action=move');
  // a move preview at the current revision, then an unrelated write bumps revision → token stale
  const movePreview = await post('preview', { windowId: 'pane-a', workspaceId: ws1, key: folderA, action: 'move', targetWorkspaceId: ws2 });
  assert.equal(movePreview.status, 200, movePreview.text);
  assert.equal(movePreview.body.preview.action, 'move');
  assert.equal(movePreview.body.preview.requiresActiveWorkDecision, false);
  const bump = await post('create-folder', { windowId: 'pane-a', workspaceId: ws1, name: 'W591 Bump', parentId: `workspace:${ws1}`, expectedRevision: rev });
  assert.equal(bump.status, 200, bump.text);
  rev = bump.body.snapshot.revision;
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: `workspace:${ws2}`, targetWorkspaceId: ws2, expectedRevision: rev, impactToken: movePreview.body.preview.token });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/impact-acknowledgement-required', 'token is bound to the pre-bump revision');
  // fresh preview after the bump → move succeeds and carries the overlay subtree
  const freshPreview = await post('preview', { windowId: 'pane-a', workspaceId: ws1, key: folderA, action: 'move', targetWorkspaceId: ws2 });
  assert.equal(freshPreview.status, 200, freshPreview.text);
  assert.notEqual(freshPreview.body.preview.token, movePreview.body.preview.token, 'revision-bound tokens differ');
  res = await post('move', { windowId: 'pane-a', workspaceId: ws1, key: folderA, targetParentId: `workspace:${ws2}`, targetWorkspaceId: ws2, expectedRevision: rev, impactToken: freshPreview.body.preview.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.crossScope, true);
  assert.equal(res.body.result.moved.workspaceId, ws2);
  assert.equal(res.body.result.moved.parentId, `workspace:${ws2}`);
  rev = res.body.snapshot.revision;
  const crossSnap = res.body.snapshot;
  for (const key of [folderA, folderB, sharedRoot]) {
    assert.equal(crossSnap.items.find((item) => item.key === key)?.workspaceId, ws2, `${key} crossed with the folder subtree`);
  }
  const crossModel = modelOf(crossSnap, 'pane-a');
  assert.equal(crossModel.index[folderA].workspaceId, ws2);
  assert.equal(crossModel.index[folderA].parentId, `workspace:${ws2}`);

  // --- per-window state is independent; content revision unaffected ----------
  const contentRevision = rev;
  res = await post('window-state', { windowId: 'pane-a', expectedRevision: 0, patch: { selection: { selectedId: `project:${p1}` }, expandedIds: [`project:${p1}`], mode: 'code' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.windowRevision, 1);
  assert.equal(res.body.result.window.selection.selectedId, `project:${p1}`);
  assert.equal(res.body.result.window.mode, 'code');
  assert.equal(res.body.result.revision, contentRevision, 'window state never bumps content revision');
  assert.equal(res.body.snapshot.revision, contentRevision);
  const paneB1 = await snapshotReq(rt.app, 'pane-b');
  assert.equal(paneB1.windows['pane-b'], undefined, 'pane-a writes never create pane-b state');
  assert.equal(paneB1.windows['pane-a'].mode, 'code');
  res = await post('window-state', { windowId: 'pane-b', expectedRevision: 0, patch: { mode: 'game', selection: { selectedId: `project:${p1}` } } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.windowRevision, 1);
  assert.equal(res.body.snapshot.windows['pane-b'].mode, 'game');
  assert.equal(res.body.snapshot.windows['pane-a'].mode, 'code', 'pane-b never mutates pane-a');
  assert.deepEqual(res.body.snapshot.windows['pane-a'].expandedIds, [`project:${p1}`]);
  assert.equal(res.body.snapshot.windows['pane-b'].selection.selectedId, `project:${p1}`);
  res = await post('window-state', { windowId: 'pane-a', expectedRevision: 0, patch: { mode: 'chat' } });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/window-revision-conflict');
  assert.equal(res.body.details.revision, 1);
  let mid = await snap('pane-a');
  assert.equal(mid.windows['pane-a'].mode, 'code', 'stale window write changed nothing');

  // --- enabled modes: explicit revision, never auto-switches a window --------
  const beforeModes = await snap('pane-a');
  assert.equal(beforeModes.enabledModesRevision, 0);
  assert.deepEqual([...beforeModes.enabledModes].sort(), ['chat', 'code', 'game']);
  res = await post('enabled-modes', { windowId: 'pane-a', enabledModes: ['chat', 'code'], expectedRevision: 0 });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.result.revision, 1);
  assert.equal(res.body.result.windowsModeUnchanged, true);
  assert.deepEqual(res.body.result.windowsWithDisabledMode, ['pane-b']);
  assert.deepEqual(res.body.result.enabledModes, ['chat', 'code']);
  assert.equal(res.body.snapshot.enabledModesRevision, 1);
  assert.equal(res.body.snapshot.revision, contentRevision, 'enabledModes has its own revision and never bumps content');
  assert.equal(res.body.snapshot.windows['pane-b'].mode, 'game', 'disabled pane mode is retained, not auto-switched');
  res = await post('enabled-modes', { windowId: 'pane-a', enabledModes: ['chat'], expectedRevision: 0 });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/revision-conflict');
  res = await post('window-state', { windowId: 'pane-a', expectedRevision: 1, patch: { mode: 'game' } });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, 'workspace-tree/mode-not-enabled');
  const paneBModel = modelOf(await snap('pane-b'), 'pane-b');
  assert.equal(paneBModel.mode, 'game');
  assert.equal(paneBModel.modeEnabled, false, 'a pane on a now-disabled mode stays there and reports modeEnabled:false');
  assert.equal(paneBModel.window.mode, 'game');

  // --- restart rehydrates content, windows, modes and revisions --------------
  const beforeRestart = await snapshotReq(rt.app, 'pane-a');
  const expectedItems = structuredClone(beforeRestart.items);
  const expectedWindows = structuredClone(beforeRestart.windows);
  const expectedWindowRevisions = { ...beforeRestart.windowRevisions };
  const expectedEnabledModes = [...beforeRestart.enabledModes];
  const expectedEnabledModesRevision = beforeRestart.enabledModesRevision;
  const expectedContentRevision = beforeRestart.revision;
  try { await rt.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
  rt.db.close();
  rt = createApp({ dbPath, dataDir: dir, autoStartScheduler: false });
  const afterRestart = await snapshotReq(rt.app, 'pane-a');
  assert.equal(afterRestart.revision, expectedContentRevision, 'content revision survives restart');
  assert.equal(afterRestart.enabledModesRevision, expectedEnabledModesRevision);
  assert.deepEqual([...afterRestart.enabledModes], expectedEnabledModes);
  assert.deepEqual(afterRestart.windows, expectedWindows, 'per-window selection/expansion/mode all survive restart');
  assert.deepEqual(afterRestart.windowRevisions, expectedWindowRevisions);
  assert.deepEqual(afterRestart.items, expectedItems, 'tree content (folders included) survives restart');
  const postRestartB = await snapshotReq(rt.app, 'pane-b');
  assert.equal(postRestartB.windows['pane-b'].mode, 'game');
  const postRestartModel = modelOf(afterRestart, 'pane-a');
  assert.equal(postRestartModel.selection.selectedId, `project:${p1}`);
  assert.deepEqual([...postRestartModel.expandedIds], [`project:${p1}`]);
  assert.equal(postRestartModel.mode, 'code');
  assert.equal(postRestartModel.index[sharedRoot].workspaceId, ws2);
  const postRestartPanes = modelOf(postRestartB, 'pane-b');
  assert.equal(postRestartPanes.modeEnabled, false);
});

// ---------------------------------------------------------------------------
// 4. Opt-in real Chromium: UI entry points, status chips, smart views, send
//    guard, restore without navigation, 390/360 overflow. Keychain-free.
// ---------------------------------------------------------------------------
const RUN_UI = process.env.SHALL_W591_WORKSPACE_TREE_UI === '1';
const UI_SCREENSHOT_DIR = process.env.SHALL_W591_WORKSPACE_TREE_UI_SCREENSHOT_DIR || '';

test('V7-A1-06 validation: live Chromium — menus (ellipsis/right-click/keyboard/long-press), statuses, counts, send guard, restore, 390/360', { skip: RUN_UI ? false : 'opt-in live Chromium pass: set SHALL_W591_WORKSPACE_TREE_UI=1' }, async (t) => {
  const { chromium } = await import('playwright-core');
  const { once } = await import('node:events');
  const { serve } = await import('@hono/node-server');
  const { mkdirSync } = await import('node:fs');

  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  const { app, db, bootstrap } = runtime;
  const ws1 = bootstrap.workspaceId;
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');
  let browser;
  const pageErrors = [];
  const treeFailures = [];
  try {

  const mkProject = async (name) => {
    const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId: ws1 } });
    assert.equal(res.status, 201, res.text);
    return res.body.project.id;
  };
  const mkConversation = async (projectId, title) => {
    const res = await req(app, '/api/v1/conversations', { method: 'POST', body: { projectId, title } });
    assert.equal(res.status, 201, res.text);
    return res.body.id ?? res.body.conversation?.id;
  };
  const addRun = (id, projectId, status, conversationId = null) => {
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
      .run(id, projectId, `W591 ${status} prompt`, status, '2026-12-23T09:00:00.000Z', conversationId);
  };

  const p1 = await mkProject('W591 Running Project');
  const c1 = await mkConversation(p1, 'W591 Running chat');
  addRun('run_w591_ui_run', p1, 'running', c1);
  addRun('run_w591_ui_done', p1, 'completed', c1);
  const p2 = await mkProject('W591 Blocked Project');
  addRun('run_w591_ui_blocked', p2, 'failed');
  const p3 = await mkProject('W591 Done Project');
  addRun('run_w591_ui_done_only', p3, 'completed');
  const p4 = await mkProject('W591 Pending Project');
  addRun('run_w591_ui_pending', p4, 'queued');
  const p5 = await mkProject('W591 Action Project');
  addRun('run_w591_ui_action_run', p5, 'completed');
  db.prepare('INSERT INTO action_items (id, project_id, title, kind, options_json, status, requires_reauthentication, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('ai_w591_ui_1', p5, 'Approve the W591 action', 'decision', '[]', 'open', 0, '2026-12-23T09:30:00.000Z');
  const p6 = await mkProject('W591 Paused Project');
  const ownerId = bootstrap.owner.id;
  const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerId).tenant_id;
  db.prepare('INSERT INTO goals (id, owner_user_id, tenant_id, workspace_id, project_id, state, title, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('goal_w591_ui_paused', ownerId, tenantId, ws1, p6, 'paused', 'W591 paused goal', ownerId, '2026-12-23T09:00:00.000Z', '2026-12-23T09:00:00.000Z');
  db.prepare('INSERT INTO repositories (id, project_id, name, url) VALUES (?,?,?,?)')
    .run('repo_w591_ui', p1, 'w591-ui-repo', 'https://example.invalid/w591-ui-repo.git');

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error' && /workspace-tree|workspaceTree/i.test(message.text())) pageErrors.push(message.text()); });
    page.on('response', (response) => { if (response.url().includes('/workspace-tree') && response.status() >= 400) treeFailures.push(`${response.status()} ${response.url()}`); });

    const treeHost = '#v3-workspace-tree-host';
    const keyOf = (id) => `project:${id}`;
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws1)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`${treeHost} [data-tree-key="${keyOf(p1)}"]`, { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`${treeHost} [data-tree-view="archived"]`);

    // --- status chip: colour + text + icon for all six statuses -------------
    const expectedStatus = {
      [keyOf(p1)]: { id: 'in_progress', text: 'In Progress', icon: 'loader-circle', glyph: '↻', responsible: false },
      [keyOf(p2)]: { id: 'blocked', text: 'Blocked', icon: 'circle-slash', glyph: '⊘', responsible: false },
      [keyOf(p3)]: { id: 'done', text: 'Done', icon: 'circle-check', glyph: '✓', responsible: false },
      [keyOf(p4)]: { id: 'pending', text: 'Pending', icon: 'circle-dashed', glyph: '◌', responsible: false },
      [keyOf(p5)]: { id: 'action_needed', text: 'Action needed', icon: 'hand', glyph: '✋', responsible: true },
      [keyOf(p6)]: { id: 'paused', text: 'Paused', icon: 'pause-circle', glyph: '⏸', responsible: false },
    };
    const chips = await page.evaluate(() => Object.fromEntries(
      [...document.querySelectorAll('#v3-workspace-tree-host .wt-item[data-tree-kind="project"]')].map((item) => {
        const chip = item.querySelector('[data-tree-status]');
        return [item.dataset.treeKey, chip ? {
          id: chip.getAttribute('data-tree-status'),
          text: chip.querySelector('.wt-status-text')?.textContent || '',
          icon: chip.querySelector('.wt-status-icon')?.getAttribute('data-tree-icon') || '',
          glyph: chip.querySelector('.wt-status-icon')?.textContent || '',
          color: getComputedStyle(chip).color,
          aria: chip.getAttribute('aria-label') || '',
          role: chip.getAttribute('role') || '',
        } : null];
      }),
    ));
    for (const [key, expected] of Object.entries(expectedStatus)) {
      const chip = chips[key];
      assert.ok(chip, `status chip present for ${key}`);
      assert.equal(chip.id, expected.id, `status id for ${key}`);
      assert.equal(chip.text, expected.text, `status text for ${key}`);
      assert.equal(chip.icon, expected.icon, `status icon token for ${key}`);
      assert.equal(chip.glyph, expected.glyph, `status glyph for ${key}`);
      assert.equal(chip.role, 'img');
      assert.ok(chip.color && chip.color !== 'rgba(0, 0, 0, 0)', `computed colour for ${key}: ${chip.color}`);
      if (expected.responsible) {
        assert.match(chip.aria, /responsible: You/, 'action_needed names the responsible party');
      } else {
        assert.equal(chip.aria, expected.text);
      }
    }
    assert.equal(new Set(Object.values(chips).map((c) => c.color)).size, 6, 'all six statuses resolve to distinct computed colours (not colour-only: text+icon present)');

    // --- smart view ids/labels/counts match the server model exactly --------
    const windowId = await page.evaluate(() => sessionStorage.getItem('shall.v3.workspaceTree.windowId'));
    assert.ok(windowId && windowId.startsWith('pane-'), 'browser keeps its per-tab window id');
    const apiSnapRes = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`);
    assert.equal(apiSnapRes.status, 200, apiSnapRes.text);
    const apiModel = createWorkspaceTreeModel(apiSnapRes.body.snapshot, { windowId });
    const domViews = await page.evaluate(() => [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-view]')].map((el) => ({
      id: el.getAttribute('data-tree-view'),
      label: el.querySelector('.wt-smart-label')?.textContent || '',
      count: Number(el.querySelector('.wt-smart-count')?.textContent),
      pressed: el.getAttribute('aria-pressed'),
    })));
    assert.deepEqual(domViews.map((v) => v.id), apiModel.smartViews.map((v) => v.id), 'exactly 8 smart views in contract order');
    assert.equal(domViews.length, 8);
    for (let i = 0; i < domViews.length; i += 1) {
      assert.equal(domViews[i].label, apiModel.smartViews[i].label);
      assert.equal(domViews[i].count, apiModel.smartViews[i].count, `count for ${domViews[i].id} equals server model count`);
      assert.equal(domViews[i].pressed, i === 0 ? 'true' : 'false');
    }
    assert.equal(domViews.find((v) => v.id === 'all_workspaces').count, apiModel.smartViews.find((v) => v.id === 'all_workspaces').count);
    assert.ok(apiModel.smartViews.find((v) => v.id === 'blocked').count >= 1);
    assert.ok(apiModel.smartViews.find((v) => v.id === 'running_now').count >= 1);

    // --- ellipsis, right-click, keyboard: the same menu item set --------------
    const getMenuActions = async () => page.evaluate(() => [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-menu] [role="menuitem"]')].map((el) => el.getAttribute('data-tree-action')));
    const openKey = keyOf(p1);
    await page.locator(`[data-tree-more="${openKey}"]`).click();
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'visible' });
    const ellipsisActions = await getMenuActions();
    assert.ok(ellipsisActions.length >= 6, 'ellipsis menu is populated');
    for (const action of ['open', 'pin', 'favorite', 'rename', 'appearance', 'newFolder', 'newProjectChat', 'move', 'archive', 'trash', 'copyLink']) {
      assert.ok(ellipsisActions.includes(action), `ellipsis menu offers ${action}`);
    }
    assert.equal(await page.locator(`[data-tree-more="${openKey}"]`).getAttribute('aria-haspopup'), 'menu');
    assert.equal(await page.locator(`[data-tree-more="${openKey}"]`).getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'detached' });

    await page.locator(`[data-tree-row="${openKey}"]`).click({ button: 'right' });
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'visible' });
    assert.deepEqual(await getMenuActions(), ellipsisActions, 'right-click opens the identical action set');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'detached' });

    // empty space in the pane must not open a tree menu (native context menu falls through)
    await page.locator('#v3-workspace-tree-host .wt-pane-head').click({ button: 'right' });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#v3-workspace-tree-host [data-tree-menu]').count(), 0, 'right-click on empty pane space opens no tree menu');

    await page.locator(`[data-tree-open="${openKey}"]`).focus();
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'visible' });
    assert.deepEqual(await getMenuActions(), ellipsisActions, 'Shift+F10 opens the identical action set');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), openKey, 'Escape returns focus to the row');

    // ArrowDown moves roving focus; Space selects and persists without toggling expansion
    const expandedBeforeSpace = await page.evaluate((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-expanded'), openKey);
    await page.locator(`[data-tree-open="${openKey}"]`).focus();
    await page.keyboard.press('ArrowDown');
    const arrowFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open'));
    assert.ok(arrowFocus && arrowFocus !== openKey, 'ArrowDown moved focus to another row');
    await page.locator(`[data-tree-open="${openKey}"]`).focus();
    await page.keyboard.press('Space');
    await page.waitForFunction((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-selected') === 'true', openKey, { timeout: 10000 });
    assert.equal(await page.evaluate((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-expanded'), openKey), expandedBeforeSpace, 'Space selects without expanding');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tree-open')), openKey, 'Space keeps focus on the row');

    // reload: per-tab window id + server window state rehydrate the selection
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`${treeHost} [data-tree-key="${openKey}"]`, { state: 'visible', timeout: 30000 });
    await page.waitForFunction((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-selected') === 'true', openKey, { timeout: 10000 });

    // --- long press (mouse pointer ~500 ms) opens the same menu and suppresses the row open ---
    const beforeLongPress = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`);
    const lpKey = keyOf(p2);
    const urlBeforeLongPress = page.url();
    await page.locator(`[data-tree-open="${lpKey}"]`).scrollIntoViewIfNeeded();
    const rowBox = await page.locator(`[data-tree-open="${lpKey}"]`).boundingBox();
    assert.ok(rowBox && rowBox.width > 0 && rowBox.height > 0, 'long-press target row is visible');
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    // the ~500 ms long-press timer opens the menu while the pointer is still down
    await page.waitForSelector(`[data-tree-menu="${lpKey}"]`, { state: 'visible', timeout: 5000 });
    await page.mouse.up();
    assert.deepEqual(await getMenuActions(), ellipsisActions, 'long-press opens the same menu as the ellipsis');
    assert.equal(page.url(), urlBeforeLongPress, 'long-press did not open/navigate the row');
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-tree-menu="${lpKey}"]`, { state: 'detached' });
    await page.waitForTimeout(950);
    assert.equal(page.url(), urlBeforeLongPress, 'the suppressed open click after long-press never fires');
    const afterLongPress = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`);
    assert.equal(afterLongPress.body.snapshot.windows[windowId].selection.selectedId, beforeLongPress.body.snapshot.windows[windowId].selection.selectedId, 'long-press did not change the persisted selection');

    // --- smart view lists: Blocked contains only the blocked project ---------
    await page.locator('[data-tree-view="blocked"]').click();
    await page.waitForSelector('[data-tree-smart-list="blocked"]', { state: 'visible' });
    assert.equal(await page.locator('[data-tree-smart-list="blocked"] [data-tree-key="project:' + p2 + '"]').count(), 1);
    assert.equal(await page.locator('[data-tree-smart-list="blocked"] [data-tree-key="project:' + p1 + '"]').count(), 0);
    assert.equal(await page.locator('[data-tree-view="blocked"]').getAttribute('aria-pressed'), 'true');
    await page.locator('[data-tree-smart-list="blocked"] [data-tree-more="project:' + p2 + '"]').click();
    await page.waitForSelector('[data-tree-menu="project:' + p2 + '"]', { state: 'visible' });
    assert.deepEqual(await getMenuActions(), ellipsisActions, 'smart-view rows use the same entry builder/menu');
    await page.keyboard.press('Escape');
    await page.locator('[data-tree-view="all_workspaces"]').click();
    await page.waitForSelector(`${treeHost} [data-tree-key="${openKey}"]`, { state: 'visible' });

    // --- archive via impact preview: confirm disabled → explicit keep → archive -
    await page.locator(`[data-tree-more="${openKey}"]`).click();
    await page.waitForSelector(`[data-tree-menu="${openKey}"]`, { state: 'visible' });
    await page.locator(`[data-tree-menu="${openKey}"] [data-tree-action="archive"]`).click();
    await page.waitForSelector('[data-tree-impact-dialog]', { state: 'visible', timeout: 15000 });
    const dialogText = await page.locator('[data-tree-impact-dialog]').textContent();
    for (const fragment of ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies', 'Keep existing active work running']) {
      assert.ok(dialogText.includes(fragment), `impact dialog shows ${fragment}`);
    }
    assert.match(dialogText, /1\s*running runs/, 'live running run is counted in the dialog');
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), true, 'confirm disabled before the keep decision');
    await page.locator('#wt-impact-keep').check();
    assert.equal(await page.locator('#wt-impact-confirm').isDisabled(), false, 'confirm enables only after explicit keep');
    await page.locator('#wt-impact-confirm').click();
    await page.waitForFunction((pid) => document.querySelector(`[data-tree-key="project:${pid}"]`)?.getAttribute('data-tree-archived') === 'true', p1, { timeout: 15000 });
    assert.ok((await page.locator('#v3-workspace-tree-host').textContent()).includes('Archived'), 'archived chip appears');
    const archivedSnapRes = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`);
    const archivedModel = createWorkspaceTreeModel(archivedSnapRes.body.snapshot, { windowId });
    const archivedDomCount = Number(await page.locator('[data-tree-view="archived"] .wt-smart-count').textContent());
    assert.equal(archivedDomCount, archivedModel.smartViews.find((v) => v.id === 'archived').count, 'Archived smart-view count stays in sync after the archive');

    // --- archived destination: send guard refuses before any prompt is created --
    const promptsBefore = Number(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(p1).c);
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws1)}&projectId=${encodeURIComponent(p1)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`${treeHost} [data-tree-key="${openKey}"]`, { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-tree-destination][data-tree-archived="true"]', { state: 'visible', timeout: 15000 });
    await page.locator('#v3-input').fill('W591 archived prompt must be refused');
    await page.locator('#v3-input').press('Enter');
    await page.waitForFunction(() => (document.querySelector('#v3-toast')?.textContent || '').includes('archived'), null, { timeout: 5000 });
    assert.match(await page.locator('#v3-toast').textContent(), /archived/i);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(p1).c), promptsBefore, 'archived send guard created no prompt_run');
    assert.equal(await page.locator('#v3-input').inputValue(), 'W591 archived prompt must be refused', 'refused text stays in the composer');

    // --- Archived smart view → Restore (no URL change, nothing resumed) ------
    await page.locator('[data-tree-view="archived"]').click();
    await page.waitForSelector(`[data-tree-smart-list="archived"] [data-tree-open="${openKey}"]`, { state: 'visible', timeout: 15000 });
    const windowBeforeRestore = (await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`)).body.snapshot.windows[windowId];
    const urlBeforeRestore = page.url();
    await page.locator(`[data-tree-smart-list="archived"] [data-tree-more="${openKey}"]`).click();
    await page.waitForSelector(`[data-tree-menu="${openKey}"] [data-tree-action="restore"]`, { state: 'visible' });
    assert.equal(await page.locator(`[data-tree-menu="${openKey}"] [data-tree-action="archive"]`).count(), 0, 'archived row offers Restore but not Archive');
    assert.equal(await page.locator(`[data-tree-menu="${openKey}"] [data-tree-action="trash"]`).count(), 0, 'archived row offers no Trash');
    await page.locator(`[data-tree-menu="${openKey}"] [data-tree-action="restore"]`).click();
    await page.waitForFunction(() => (document.querySelector('[data-tree-notice]')?.textContent || '').includes('Nothing was resumed'), null, { timeout: 15000 });
    assert.equal(page.url(), urlBeforeRestore, 'restore does not navigate to/resume the item');
    const windowAfterRestore = (await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`)).body.snapshot.windows[windowId];
    assert.deepEqual(windowAfterRestore, windowBeforeRestore, 'restore preserves the window selection/expansion/mode exactly');
    assert.equal((await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`)).body.snapshot.items.find((item) => item.key === openKey).archived, false);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_w591_ui_run').status, 'running', 'restore resumed nothing');

    await page.locator('[data-tree-view="all_workspaces"]').click();
    await page.waitForSelector(`${treeHost} [data-tree-key="${openKey}"]`, { state: 'visible' });
    if (await page.locator(`[data-tree-key="${openKey}"]`).getAttribute('aria-expanded') === 'false') {
      await page.locator(`[data-tree-toggle="${openKey}"]`).click();
    }
    await page.waitForSelector(`${treeHost} [data-tree-open="chat:${c1}"]`, { state: 'visible' });
    await page.waitForFunction((key) => document.querySelector(`[data-tree-key="${key}"]`)?.getAttribute('aria-selected') === 'true', openKey, { timeout: 10000 });

    if (UI_SCREENSHOT_DIR) { mkdirSync(UI_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(UI_SCREENSHOT_DIR, 'desktop-1440.png') }); }

    // --- 390 / 360: no horizontal overflow, tree fits, touch rows >=44 px ----
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, inner: window.innerWidth }));
      assert.ok(overflow.doc <= overflow.inner + 1, `no document horizontal overflow at ${width}px (${overflow.doc} <= ${overflow.inner})`);
      assert.ok(overflow.body <= overflow.inner + 1, `no body horizontal overflow at ${width}px (${overflow.body} <= ${overflow.inner})`);
      const sidebarOpen = await page.evaluate(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'));
      if (!sidebarOpen) {
        await page.locator('#v3-menu').click();
        await page.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
        await page.waitForTimeout(350);
      }
      const box = await page.locator(treeHost).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `tree fits the ${width}px viewport (${JSON.stringify(box)})`);
      const dims = await page.evaluate(() => {
        const host = document.querySelector('#v3-workspace-tree-host');
        const rows = [...document.querySelectorAll('#v3-workspace-tree-host .wt-label-btn')];
        return {
          hostScroll: host.scrollWidth, hostClient: host.clientWidth,
          heights: rows.slice(0, 6).map((el) => Math.round(el.getBoundingClientRect().height)),
        };
      });
      assert.ok(dims.hostScroll <= dims.hostClient + 1, `tree host has no inner horizontal overflow at ${width}px (${dims.hostScroll} <= ${dims.hostClient})`);
      assert.ok(dims.heights.length > 0 && dims.heights.every((height) => height >= 44), `touch rows >=44px at ${width}: ${dims.heights.join(',')}`);
      await page.locator(`[data-tree-open="${openKey}"]`).focus();
      const moreOpacity = await page.evaluate((key) => getComputedStyle(document.querySelector(`[data-tree-more="${key}"]`)).opacity, openKey);
      assert.equal(moreOpacity, '1', 'row ellipsis is visible on hover/focus at touch widths');
      if (UI_SCREENSHOT_DIR) await page.screenshot({ path: join(UI_SCREENSHOT_DIR, `drawer-${width}.png`) });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
    }

    // --- real touch long-press in a fresh touch-enabled mobile context --------
    const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const mobilePage = await mobileContext.newPage();
    mobilePage.on('pageerror', (error) => pageErrors.push(error.message));
    await mobilePage.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws1)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
    const touchKey = keyOf(p3);
    await mobilePage.waitForSelector(`${treeHost} [data-tree-key="${touchKey}"]`, { state: 'attached', timeout: 30000 });
    if (!(await mobilePage.evaluate(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open')))) {
      await mobilePage.locator('#v3-menu').click();
      await mobilePage.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 10000 });
      await mobilePage.waitForTimeout(350);
    }
    const touchMoreOpacity = await mobilePage.evaluate((key) => getComputedStyle(document.querySelector(`[data-tree-more="${key}"]`)).opacity, touchKey);
    assert.equal(touchMoreOpacity, '1', 'touch/coarse pointer: the ellipsis is visible without hover');
    await mobilePage.locator(`[data-tree-open="${touchKey}"]`).scrollIntoViewIfNeeded();
    const touchBox = await mobilePage.locator(`[data-tree-open="${touchKey}"]`).boundingBox();
    assert.ok(touchBox && touchBox.width > 0 && touchBox.height >= 44, 'touch target is at least 44px high');
    const cdp = await mobileContext.newCDPSession(mobilePage);
    const touchPoint = { x: touchBox.x + touchBox.width / 2, y: touchBox.y + touchBox.height / 2, radiusX: 2, radiusY: 2, force: 1, id: 1 };
    const urlBeforeTouch = mobilePage.url();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint] });
    await mobilePage.waitForTimeout(650);
    await mobilePage.waitForSelector(`[data-tree-menu="${touchKey}"]`, { state: 'visible', timeout: 5000 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await mobilePage.waitForTimeout(950);
    assert.equal(mobilePage.url(), urlBeforeTouch, 'touch long-press does not open/navigate the row');
    assert.deepEqual(await mobilePage.evaluate(() => [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-menu] [role="menuitem"]')].map((el) => el.getAttribute('data-tree-action'))), ellipsisActions, 'touch long-press opens the same action menu');
    await mobilePage.keyboard.press('Escape');
    await mobilePage.waitForSelector(`[data-tree-menu="${touchKey}"]`, { state: 'detached' });
    await mobileContext.close();

    assert.deepEqual(pageErrors, [], 'no page errors');
    assert.deepEqual(treeFailures.filter((entry) => !/ 409 | 404 /.test(entry)), [], 'no unexpected workspace-tree HTTP failures');
  } finally {
    try { await browser?.close(); } catch { /* best effort */ }
    try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { db.close(); } catch { /* already closed */ }
    await new Promise((resolve) => server.close(resolve));
  }
});
