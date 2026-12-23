// V7.1 P1-08 / SW-396 / R05 — INDEPENDENT validation of the runtime
// ContextManager state -> contextQualityAdapter -> contextQuality path.
//
// This file is intentionally independent of the implementer's adapter test:
// it boots its own temp runtime with a temp SQLite DB and temp dataDir, starts
// a loopback test IdP, signs in the real owner and a signed-in non-owner, and
// changes real ContextManager state only through the real HTTP routes
// (create/pin/review/revoke/delete/expire/approve/edit/rebuild). It then maps
// the persisted `v7.context.state.v1` row through the read-only adapter.
//
// No source file is modified by this file. No provider/model, external
// network or browser is used; the only socket is the loopback test IdP.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  CONTEXT_QUALITY_SCHEMA,
  ownerCorrectionDescriptor,
} from '../../../packages/shall-product/src/contextQuality.js';
import { contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ADAPTER_SCHEMA,
  CONTEXT_QUALITY_API_BASE,
  ContextQualityAdapterError,
  assessContextQualityFromSqlite,
  buildContextQualityBundle,
  contextQualityContentHash,
  contextQualityCorrectionRouteHint,
  estimateContextQualityTokens,
  loadPersistedContextState,
  mapContextQualityInput,
} from '../src/contextQualityAdapter.js';
import {
  PROMPT_CONTEXT_SCHEMA,
  buildPromptContext,
  loadPromptContext,
  promptContextScope,
  promptCurrentRequirements,
} from '../src/contextPrompt.js';

const DAY = 24 * 60 * 60 * 1000;
const CONTEXT_BASE = CONTEXT_QUALITY_API_BASE;
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Ambient SHALL_* switches can change createApp defaults; clear them for this
// file only and restore them in after().
const ENV_KEYS = [
  'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_UNIFIED_SPENDING', 'SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS', 'SHALL_V7_HARDWARE_PROFILE',
  'SHALL_SCHEDULE_EXECUTOR', 'SHALL_V7_WATCHDOG_TICK_MS', 'SHALL_V7_BUDGET_CURRENCY', 'SHALL_V7_BUDGET_TIMEZONE',
  'SHALL_V7_QUALIFICATION_TICK', 'SHALL_V7_QUALIFICATION_BUILD_ID', 'SHALL_V7_EXECUTION_POLICY',
  'SHALL_V7_BOUNDARY_FACADE', 'SHALL_V7_INTEGRATION_REQUIRE_APPROVAL',
];
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
for (const key of ENV_KEYS) delete process.env[key];
after(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv.get(key) === undefined) delete process.env[key];
    else process.env[key] = savedEnv.get(key);
  }
});

// ---------------------------------------------------------------------------
// Temp runtime + loopback IdP owner/non-owner (same test-only auth pattern used
// by the existing independent runtime validations; every value is synthetic).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w396test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w396-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43196/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER = Object.freeze({
  sub: 'google-sub-w396-owner', email: 'w396-owner@example.invalid', email_verified: true,
  name: 'W396 Owner', picture: 'https://example.invalid/w396-owner.png',
});
const SECOND = Object.freeze({
  sub: 'google-sub-w396-second', email: 'w396-second@example.invalid', email_verified: true,
  name: 'W396 Second', picture: 'https://example.invalid/w396-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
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

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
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
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w396-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w396-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w396-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w396_second';
  const userId = 'u_w396_second_owner';
  const workspaceId = 'w_w396_second';
  const projectId = 'p_w396_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W396 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w396-second@example.invalid', 'W396 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W396 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W396 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function bootRuntime({ clockStart, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w396-context-quality-'));
  const dbPath = join(dir, 'context-quality.db');
  const clock = { now: clockStart ?? Date.now() };
  const runtime = createApp({
    dbPath, dataDir: dir, autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, ...extra,
  });
  return { runtime, dir, dbPath, clock };
}

function stopRuntime(ctx) {
  try { if (ctx?.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx?.runtime?.scheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
}

function closeRuntime(ctx) {
  stopRuntime(ctx);
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function withOwnerRuntime(run, { second = false, clockStart = Date.now(), ...extra } = {}) {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER, SECOND], issuer: ISSUER,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = bootRuntime({ clockStart, authTestIdp: provider, ...extra });
      try {
        await linkIdentity(ctx.runtime, { subject: OWNER.sub });
        const owner = await signIn(ctx.runtime.app);
        let other = null;
        if (second) {
          const secondAccount = createSecondAccount(ctx.runtime);
          await linkIdentity(ctx.runtime, { subject: SECOND.sub, ownerUserId: secondAccount.userId });
          other = await signIn(ctx.runtime.app, { params: { test_user: '1' } });
        }
        return await run({ ...ctx, owner, other, provider });
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    try { await provider?.close(); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// HTTP + state helpers
// ---------------------------------------------------------------------------
async function req(app, method, path, body, cookie) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

function ok(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300,
    `${label}: expected 2xx, got ${response.status} ${String(response.text).slice(0, 700)}`);
  return response.body;
}

function entryBody(projectId, over = {}) {
  return {
    layer: 'project_knowledge', category: 'decision', scope: { projectId },
    approved: true, pinned: false, ...over,
  };
}

async function createProject(runtime, cookie, name = 'W396 synthetic context quality project') {
  return ok(await req(runtime.app, 'POST', '/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }, cookie), 'create project').project;
}

async function createEntry(app, cookie, projectId, over) {
  const result = ok(await req(app, 'POST', `${CONTEXT_BASE}/entries`, entryBody(projectId, over), cookie),
    `create context entry ${over.id}`);
  assert.equal(result.entry.id, over.id);
  return result.entry;
}

function persistedDoc(runtime) {
  const row = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY);
  assert.ok(row, 'persisted v7.context.state.v1 row exists');
  return JSON.parse(row.value_json);
}

function rawStateRow(runtime) {
  const row = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY);
  return { valueJson: row.value_json, updatedAt: row.updated_at };
}

function hashIfExists(path) {
  return existsSync(path) ? sha256(readFileSync(path)) : null;
}

function entryIdsFromFindings(report) {
  return [
    ...report.outdated, ...report.expired, ...report.missingEvidence,
    ...report.superseded, ...report.staleLowTrust,
    ...report.contradictions.flatMap((item) => item.entries.map((entry) => entry.id)),
    ...report.duplicates.exact.flatMap((group) => group.entryIds),
    ...report.duplicates.near.flatMap((group) => group.entryIds),
  ].map((item) => item.id ?? item);
}

// ===========================================================================
// T1 — owner-only auth matrix (signed-out 401, signed-in non-owner 403)
// ===========================================================================
test('V7.1 P1-08 independent: every context route is owner-only — signed-out 401, non-owner 403, non-owner wrote nothing, owner reaches handlers', async () => {
  await withOwnerRuntime(async ({ runtime, owner, other }) => {
    const { app, bootstrap } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 auth matrix project');
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-auth-active', title: 'AUTH_TITLE_SENTINEL', content: 'AUTH_BODY_SENTINEL', topic: 'auth-topic',
    });
    const before = rawStateRow(runtime);

    const getPaths = [
      `${CONTEXT_BASE}/status`, `${CONTEXT_BASE}/entries`, `${CONTEXT_BASE}/entries/ctx-auth-active`,
      `${CONTEXT_BASE}/policies`, `${CONTEXT_BASE}/policies/${project.id}`,
      `${CONTEXT_BASE}/audit`, `${CONTEXT_BASE}/diagnostics`,
    ];
    const postCases = [
      [`${CONTEXT_BASE}/entries`, entryBody(project.id, {
        id: 'ctx-nonowner-create', title: 'NONOWNER_TITLE', content: 'NONOWNER_BODY', topic: 'nonowner',
        ownerId: bootstrap.owner.id, actor: bootstrap.owner.id,
      })],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/approve`, {}],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/edit`, { topic: 'nonowner-edit' }],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/pin`, { pinned: false }],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/exclude`, {}],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/expire`, {}],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/revoke`, {}],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/review`, { intervalDays: 30 }],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/transfer`, { toProjectId: project.id }],
      [`${CONTEXT_BASE}/entries/ctx-auth-active/delete`, {}],
      [`${CONTEXT_BASE}/rebuild`, {}],
      [`${CONTEXT_BASE}/retrieve`, { scope: { projectId: project.id }, providerDestination: 'local' }],
      [`${CONTEXT_BASE}/summarize`, { scope: { projectId: project.id }, providerDestination: 'local' }],
      [`${CONTEXT_BASE}/policies`, { projectId: project.id, approvedProviderDestinations: ['local'] }],
      [`${CONTEXT_BASE}/export`, { scope: { projectId: project.id }, providerDestination: 'local' }],
    ];

    for (const path of getPaths) {
      const anon = await req(app, 'GET', path);
      assert.equal(anon.status, 401, `signed-out GET ${path}`);
      assert.equal(anon.body.code, 'auth/not-signed-in', `signed-out GET ${path} code`);
      const denied = await req(app, 'GET', path, undefined, other.cookie);
      assert.equal(denied.status, 403, `non-owner GET ${path}`);
      assert.equal(denied.body.code, 'authz/route-not-wired', `non-owner GET ${path} code`);
    }
    for (const [path, body] of postCases) {
      const anon = await req(app, 'POST', path, body);
      assert.equal(anon.status, 401, `signed-out POST ${path}`);
      assert.equal(anon.body.code, 'auth/not-signed-in', `signed-out POST ${path} code`);
      const denied = await req(app, 'POST', path, body, other.cookie);
      assert.equal(denied.status, 403, `non-owner POST ${path}`);
      assert.equal(denied.body.code, 'authz/route-not-wired', `non-owner POST ${path} code`);
      assert.equal(JSON.stringify(denied.body).includes('ctx-auth-active'), false);
    }
    for (const [method, path] of [['DELETE', `${CONTEXT_BASE}/entries/ctx-auth-active`]]) {
      const anon = await req(app, method, path);
      assert.equal(anon.status, 401, `signed-out ${method} ${path}`);
      assert.equal(anon.body.code, 'auth/not-signed-in');
      const denied = await req(app, method, path, undefined, other.cookie);
      assert.equal(denied.status, 403, `non-owner ${method} ${path}`);
      assert.equal(denied.body.code, 'authz/route-not-wired');
    }

    const after = rawStateRow(runtime);
    assert.equal(after.valueJson, before.valueJson, 'non-owner/signed-out calls must not change the persisted context state');
    assert.equal(after.updatedAt, before.updatedAt, 'non-owner/signed-out calls must not update the state row');
    assert.equal(after.valueJson.includes('ctx-nonowner-create'), false);

    const status = ok(await req(app, 'GET', `${CONTEXT_BASE}/status`, undefined, owner.cookie), 'owner status');
    assert.equal(status.ok, true);
    assert.equal(status.counts.entries, 1);
    const list = ok(await req(app, 'GET', `${CONTEXT_BASE}/entries`, undefined, owner.cookie), 'owner list');
    assert.deepEqual(list.entries.map((entry) => entry.id), ['ctx-auth-active']);
    assert.equal(list.entries[0].content, 'AUTH_BODY_SENTINEL', 'owner list is the existing owner-only management view');

    // The state row must remain unchanged after the owner GET handlers too.
    const afterOwnerReads = rawStateRow(runtime);
    assert.equal(afterOwnerReads.valueJson, before.valueJson);
  }, { second: true });
});

// ===========================================================================
// T2 — real route lifecycle -> real persisted state -> adapter mapping
// ===========================================================================
test('V7.1 P1-08 independent: create/pin/review/revoke/delete via real routes persists state the read-only adapter maps without copied content; unknown tokens stay unknown', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie);
    const T0 = clock.now;

    const ACTIVE_BODY = 'W396_ACTIVE_BODY_SENTINEL Use the blue deployment window for production releases.';
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-active', topic: 'R1', title: 'W396_ACTIVE_TITLE_SENTINEL', content: ACTIVE_BODY,
    });

    clock.now = T0 + 5 * 60 * 1000;
    const pin = await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-active/pin`, { pinned: true }, owner.cookie);
    assert.equal(pin.status, 200, JSON.stringify(pin.body));
    assert.equal(pin.body.entry.pinned, true);
    const review = await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-active/review`, { intervalDays: 45 }, owner.cookie);
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.equal(review.body.entry.lastReviewedAt, iso(clock.now));
    assert.equal(review.body.entry.reviewAt, iso(clock.now + 45 * DAY));
    assert.equal(review.body.entry.reviewIntervalDays, 45);
    const REVIEWED_AT = iso(clock.now);

    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-proposed', approved: false, topic: 'proposed-topic',
      title: 'W396_PROPOSED_TITLE_SENTINEL', content: 'W396_PROPOSED_BODY_SENTINEL',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-revoked', topic: 'revoked-topic',
      title: 'W396_REVOKED_TITLE_SENTINEL', content: 'W396_REVOKED_BODY_SENTINEL',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-revoked/revoke`, {}, owner.cookie)).status, 200);
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-deleted', topic: 'deleted-topic',
      title: 'W396_DELETED_TITLE_SENTINEL', content: 'W396_DELETED_BODY_SENTINEL',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-deleted/delete`, {}, owner.cookie)).status, 200);

    const status = ok(await req(app, 'GET', `${CONTEXT_BASE}/status`, undefined, owner.cookie), 'context status');
    const doc = persistedDoc(runtime);
    assert.equal(doc.schema, 'shall.v7Context.state.v1');
    assert.equal(doc.version, 1);
    assert.equal(doc.digest, sha256(contextStableStringify(doc.managerState)), 'real persisted digest is canonical');
    assert.equal(status.revision, doc.managerState.revision);

    const beforeBundleDoc = JSON.stringify(doc);
    const bundle = assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    assert.equal(bundle.schema, CONTEXT_QUALITY_ADAPTER_SCHEMA);
    assert.equal(bundle.readOnly, true);
    assert.equal(bundle.autoApply, false);
    assert.equal(bundle.report.schema, CONTEXT_QUALITY_SCHEMA);
    assert.equal(bundle.provenance.state.schema, 'shall.contextManager.state.v1');
    assert.equal(bundle.provenance.state.digestVerified, true);
    assert.equal(bundle.provenance.state.digest, doc.digest);
    assert.equal(bundle.provenance.state.savedAt, doc.savedAt);
    assert.equal(bundle.provenance.state.revision, status.revision);
    assert.equal(bundle.provenance.state.indexGeneration, status.indexGeneration);
    assert.equal(Object.isFrozen(bundle), true);
    assert.equal(Object.isFrozen(bundle.report), true);
    assert.equal(Object.isFrozen(bundle.correctionRoutes), true);
    assert.equal(JSON.stringify(doc), beforeBundleDoc, 'the persisted document object is not mutated by mapping');

    const mapped = mapContextQualityInput(doc);
    assert.equal(mapped.readOnly, true);
    assert.equal(mapped.autoApply, false);
    assert.equal(mapped.provenance.entries.total, 4);
    assert.equal(mapped.provenance.entries.mapped, 1);
    assert.deepEqual(mapped.provenance.entries.excluded, { deleted: 1, revoked: 1, proposed: 1, excluded: 0 });
    const active = mapped.input.entries.find((entry) => entry.id === 'ctx-active');
    assert.equal(active.status, 'approved');
    assert.equal(active.topic, 'R1');
    assert.equal(active.trust, 'trusted');
    assert.equal(active.pinned, true);
    assert.deepEqual(active.scope, { projectId: project.id });
    assert.equal(active.reviewedAt, REVIEWED_AT);
    assert.equal(active.reviewAt, iso(clock.now + 45 * DAY));
    assert.equal(active.reviewIntervalDays, 45);
    assert.equal(active.contentHash, contextQualityContentHash(ACTIVE_BODY));
    assert.equal('tokenEstimate' in active, false);
    for (const forbidden of ['title', 'content', 'excerpt', 'tags', 'category', 'owner', 'createdAt']) {
      assert.equal(forbidden in active, false, `${forbidden} must not be copied into the mapped quality input`);
    }
    assert.deepEqual(
      mapped.provenance.entries.byId.map((record) => record.id),
      ['ctx-active'],
    );

    const excludedExpected = {
      'ctx-deleted': 'deleted', 'ctx-proposed': 'proposed', 'ctx-revoked': 'revoked',
    };
    for (const [id, statusValue] of Object.entries(excludedExpected)) {
      const record = mapped.input.entries.find((entry) => entry.id === id);
      assert.deepEqual(record, { id, status: statusValue }, `${id} must map to id+status only`);
      assert.equal(mapped.provenance.entries.byId.some((entry) => entry.id === id), false);
      const reportItem = bundle.report.excluded.find((entry) => entry.id === id);
      assert.deepEqual(reportItem, { id, reason: statusValue });
    }
    assert.deepEqual(bundle.report.summary.excludedEntries, { deleted: 1, revoked: 1, proposed: 1, excluded: 0 });
    assert.equal(bundle.report.summary.entries, 4);
    assert.equal(bundle.report.summary.assessedEntries, 1);

    const bundleJson = JSON.stringify(bundle);
    for (const sentinel of [
      'W396_ACTIVE_TITLE_SENTINEL', 'W396_ACTIVE_BODY_SENTINEL', 'W396_PROPOSED_TITLE_SENTINEL',
      'W396_PROPOSED_BODY_SENTINEL', 'W396_REVOKED_TITLE_SENTINEL', 'W396_REVOKED_BODY_SENTINEL',
      'W396_DELETED_TITLE_SENTINEL', 'W396_DELETED_BODY_SENTINEL',
    ]) {
      assert.equal(bundleJson.includes(sentinel), false, `sentinel leaked into the bundle: ${sentinel}`);
    }
    for (const key of ['"content"', '"title"', '"excerpt"', '"tags"']) {
      assert.equal(bundleJson.includes(key), false, `${key} must be absent from the adapter bundle`);
    }
    const mappedJson = JSON.stringify(mapped);
    for (const sentinel of ['W396_ACTIVE_TITLE_SENTINEL', 'W396_ACTIVE_BODY_SENTINEL', 'W396_REVOKED_BODY_SENTINEL']) {
      assert.equal(mappedJson.includes(sentinel), false, `sentinel leaked into mapped input: ${sentinel}`);
    }

    // Excluded entries never become quality findings; the retained revoked
    // row may only produce the core's id-only delete recommendation.
    const findingIds = entryIdsFromFindings(bundle.report);
    for (const id of Object.keys(excludedExpected)) {
      assert.equal(findingIds.includes(id), false, `${id} must not be in quality findings`);
    }
    const revokedCorrection = bundle.report.corrections.find((item) => item.entryId === 'ctx-revoked');
    assert.equal(revokedCorrection.action, 'delete');
    assert.equal(revokedCorrection.reason, 'revoked_entry_retained');
    assert.deepEqual(revokedCorrection.payload, {});
    assert.equal(bundle.report.outdated.some((item) => item.id === 'ctx-revoked' || item.id === 'ctx-deleted'), false);
    assert.equal(bundle.report.duplicates.exact.length, 0);
    assert.equal(bundle.report.contradictions.length, 0);

    // Token honesty (default unknown): no values are invented; the bundle's
    // provenance says unknown and no mapped entry carries tokenEstimate.
    assert.deepEqual(bundle.provenance.entries.tokenEstimate, {
      mode: 'unknown', stored: 0, estimate: 0, unknown: 1,
    });
    assert.equal(bundle.report.summary.tokenImpact.tokens, 0);
    assert.equal(bundle.report.summary.tokenImpact.activeTokens, 0);
    assert.equal('tokenEstimate' in bundle.report.tokenImpact.totals, false);

    // Explicit opt-in estimate: a byte-based approximation, labelled estimate.
    const estimated = buildContextQualityBundle(doc, { tokenEstimateMode: 'estimate' }, { now: clock.now });
    const expectedTokens = estimateContextQualityTokens(ACTIVE_BODY);
    assert.equal(estimated.provenance.entries.tokenEstimate.mode, 'estimate');
    assert.deepEqual(estimated.provenance.entries.tokenEstimate, {
      mode: 'estimate', stored: 0, estimate: 1, unknown: 0,
    });
    assert.equal(estimated.report.summary.tokenImpact.tokens, expectedTokens);
    assert.equal(estimated.report.summary.tokenImpact.activeTokens, expectedTokens);
    const estimateRecord = estimated.provenance.entries.byId.find((record) => record.id === 'ctx-active');
    assert.deepEqual(estimateRecord, {
      id: 'ctx-active', contentHashSource: 'derived', tokenEstimateSource: 'estimate',
      tokenEstimate: expectedTokens,
    });
    assert.equal(estimateContextQualityTokens(ACTIVE_BODY), Math.ceil(Buffer.byteLength(ACTIVE_BODY, 'utf8') / 4));
  });
});

// ===========================================================================
// T3 — real prompt-context injection chunks and retrieval honesty
// ===========================================================================
test('V7.1 P1-08 independent: real prompt-context chunks exclude revoked/deleted after the change; prior real metadata is mapped as 2 eligible + 2 ignored refs, tokens unknown, rebuild route accepted', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app, bootstrap } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 injection project');
    const ACTIVE_BODY = 'W396_ACTIVE_BODY_SENTINEL approved release note';
    const OTHER_BODY = 'W396_OTHER_BODY_SENTINEL clean release hygiene note';
    const REVOKE_BODY = 'W396_REVOKE_BODY_SENTINEL revoked deployment secret';
    const DELETE_BODY = 'W396_DELETE_BODY_SENTINEL deleted deployment secret';

    await createEntry(app, owner.cookie, project.id, { id: 'ctx-active', topic: 'release', content: ACTIVE_BODY, title: 'W396_ACTIVE_TITLE' });
    await createEntry(app, owner.cookie, project.id, { id: 'ctx-other', topic: 'hygiene', content: OTHER_BODY, title: 'W396_OTHER_TITLE' });
    await createEntry(app, owner.cookie, project.id, { id: 'ctx-revoke', topic: 'revoked-topic', content: REVOKE_BODY, title: 'W396_REVOKE_TITLE' });
    await createEntry(app, owner.cookie, project.id, { id: 'ctx-delete', topic: 'deleted-topic', content: DELETE_BODY, title: 'W396_DELETE_TITLE' });

    const realScope = promptContextScope(
      { workspaceId: bootstrap.workspaceId, projectId: project.id },
      { initiatingUserId: bootstrap.owner.id, ownerUserId: bootstrap.owner.id, promptRunId: 'prun_w396_context_quality' },
    );
    assert.deepEqual(Object.keys(realScope).sort(), ['ownerId', 'projectId', 'runId', 'workspaceId']);

    const beforeInjection = loadPromptContext(runtime.db, {
      scope: realScope, providerDestination: 'local', now: () => clock.now,
    });
    assert.equal(beforeInjection.allowed, true);
    assert.deepEqual(beforeInjection.items.map((item) => item.id).sort(), ['ctx-active', 'ctx-delete', 'ctx-other', 'ctx-revoke']);
    const priorChunk = buildPromptContext(beforeInjection, {
      promptRunId: 'prun_w396_context_quality', projectId: project.id,
      workspaceId: bootstrap.workspaceId, providerDestination: 'local', nowIso: iso(clock.now),
    });
    assert.ok(priorChunk, 'real prompt context block must be built before revocation');
    assert.equal(priorChunk.metadata.schema, PROMPT_CONTEXT_SCHEMA);
    assert.deepEqual([...priorChunk.metadata.entryIds].sort(), ['ctx-active', 'ctx-delete', 'ctx-other', 'ctx-revoke']);
    assert.equal(priorChunk.metadata.entryCount, 4);
    assert.equal(priorChunk.data.items.length, 4, 'the real injected chunk count is 4 items');
    assert.equal(priorChunk.metadata.blockChars, priorChunk.text.length, 'blockChars equals the rendered block length');
    assert.equal('tokenCounts' in priorChunk.metadata, false, 'prompt metadata carries no token counts');
    const priorMetadata = JSON.parse(JSON.stringify(priorChunk.metadata));

    // Real route lifecycle after the earlier prompt actually received the chunk.
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-revoke/revoke`, {}, owner.cookie)).status, 200);
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-delete/delete`, {}, owner.cookie)).status, 200);

    const freshRetrieve = ok(await req(app, 'POST', `${CONTEXT_BASE}/retrieve`, {
      scope: realScope, providerDestination: 'local',
    }, owner.cookie), 'fresh owner retrieve');
    assert.equal(freshRetrieve.allowed, true);
    assert.deepEqual(freshRetrieve.items.map((item) => item.id).sort(), ['ctx-active', 'ctx-other']);
    assert.equal(JSON.stringify(freshRetrieve).includes('W396_REVOKE_BODY_SENTINEL'), false);
    assert.equal(JSON.stringify(freshRetrieve).includes('W396_DELETE_BODY_SENTINEL'), false);

    const afterInjection = loadPromptContext(runtime.db, {
      scope: realScope, providerDestination: 'local', now: () => clock.now,
    });
    assert.equal(afterInjection.allowed, true);
    assert.deepEqual(afterInjection.items.map((item) => item.id).sort(), ['ctx-active', 'ctx-other']);
    const afterChunk = buildPromptContext(afterInjection, {
      promptRunId: 'prun_w396_context_quality_after', projectId: project.id,
      workspaceId: bootstrap.workspaceId, providerDestination: 'local', nowIso: iso(clock.now),
    });
    assert.deepEqual([...afterChunk.metadata.entryIds].sort(), ['ctx-active', 'ctx-other']);
    assert.equal(afterChunk.metadata.entryCount, 2);
    assert.equal(afterChunk.data.items.length, 2);
    assert.equal(afterChunk.text.includes('W396_REVOKE_BODY_SENTINEL'), false, 'revoked content must not be injected');
    assert.equal(afterChunk.text.includes('W396_DELETE_BODY_SENTINEL'), false, 'deleted content must not be injected');
    assert.equal(afterChunk.text.includes('W396_REVOKE_TITLE'), false);
    assert.equal(afterChunk.text.includes('W396_DELETE_TITLE'), false);
    assert.equal(afterChunk.text.includes('W396_ACTIVE_BODY_SENTINEL'), true);
    assert.equal(afterChunk.text.includes('W396_OTHER_BODY_SENTINEL'), true);

    const bundle = assessContextQualityFromSqlite(dbPath, { retrievalMetadata: [priorMetadata] }, { now: clock.now });
    const rss = bundle.report.retrievedScopeSummary;
    assert.equal(bundle.provenance.retrievals.promptContextMetadataAdapted, 1);
    assert.deepEqual(bundle.provenance.retrievals, { total: 1, native: 0, promptContextMetadataAdapted: 1 });
    assert.equal(rss.totals.retrievals, 1);
    assert.equal(rss.totals.returnedRefs, 2, 'two of the four observed chunks remain eligible');
    assert.equal(rss.totals.ignoredRefs, 2);
    assert.equal(rss.totals.uniqueEntryCount, 2);
    assert.equal(rss.totals.tokens, 0, 'prompt metadata has no tokens and default unknown must not invent any');
    assert.deepEqual(rss.ignored, [
      { id: 'ctx-delete', reason: 'deleted' },
      { id: 'ctx-revoke', reason: 'revoked' },
    ]);
    assert.deepEqual(rss.ineligibleEntryIds, ['ctx-delete', 'ctx-revoke']);
    assert.equal(bundle.report.summary.retrieval.retrievals, 1);
    assert.equal(bundle.report.summary.retrieval.returnedRefs, 2);
    assert.equal(bundle.report.summary.retrieval.ignoredRefs, 2);
    assert.equal(bundle.report.summary.retrieval.tokens, 0);
    assert.equal(bundle.report.summary.rebuildIndexRecommended, true);
    assert.equal(bundle.report.summary.tokenImpact.tokens, 0);
    assert.equal(bundle.provenance.entries.tokenEstimate.mode, 'unknown');
    assert.equal(bundle.report.retrievedScopeSummary.totals.returnedRefs + rss.totals.ignoredRefs, 4,
      'the four observed chunk refs are 2 eligible + 2 ignored, never 4 valid refs');
    assert.equal(JSON.stringify(bundle).includes('W396_REVOKE_BODY_SENTINEL'), false);
    assert.equal(JSON.stringify(bundle).includes('W396_DELETE_BODY_SENTINEL'), false);
    assert.equal(JSON.stringify(bundle).includes('W396_REVOKE_TITLE'), false);
    assert.equal(JSON.stringify(bundle).includes('W396_DELETE_TITLE'), false);

    // F5 fixed in the adapter: the prompt metadata records promptId (= run id),
    // so the adapter now preserves runId in the reconstructed retrieval scope.
    // ownerId is not recorded in the metadata and is still never invented.
    assert.equal('ownerId' in priorMetadata, false);
    assert.equal('runId' in priorMetadata, false);
    assert.equal('ownerId' in bundle.report.retrievedScopeSummary.retrievalScopes[0].scope, false);
    assert.equal(bundle.report.retrievedScopeSummary.retrievalScopes[0].scope.runId, realScope.runId);
    assert.deepEqual({ ...bundle.report.retrievedScopeSummary.retrievalScopes[0].scope },
      { workspaceId: bootstrap.workspaceId, projectId: project.id, runId: realScope.runId });
    // An explicit scope supplied by a caller is honoured by the adapter.
    const scopeAware = buildContextQualityBundle(persistedDoc(runtime), {
      retrievalMetadata: [{ ...priorMetadata, scope: realScope }],
    }, { now: clock.now });
    assert.deepEqual({ ...scopeAware.report.retrievedScopeSummary.retrievalScopes[0].scope }, { ...realScope });

    // Explicit estimate mode: only the 2 eligible refs contribute their
    // labelled per-entry estimates; ignored revoked/deleted refs add nothing.
    const estimated = assessContextQualityFromSqlite(dbPath, {
      retrievalMetadata: [priorMetadata], tokenEstimateMode: 'estimate',
    }, { now: clock.now });
    const expectedEligibleTokens = estimateContextQualityTokens(ACTIVE_BODY) + estimateContextQualityTokens(OTHER_BODY);
    assert.equal(estimated.report.retrievedScopeSummary.totals.tokens, expectedEligibleTokens);
    assert.equal(estimated.report.summary.retrieval.tokens, expectedEligibleTokens);
    assert.equal(estimated.provenance.entries.tokenEstimate.mode, 'estimate');
    assert.ok(estimated.provenance.entries.byId
      .filter((record) => ['ctx-delete', 'ctx-revoke'].includes(record.id)).length === 0);

    // The report's rebuild_index hint is a pure descriptor that matches the
    // real owner-only rebuild route and its empty body.
    const rebuild = bundle.report.corrections.find((item) => item.action === 'rebuild_index');
    assert.ok(rebuild);
    assert.equal(rebuild.reason, 'retrieval_contains_ineligible_entries');
    assert.deepEqual(rebuild.payload.entryIds, ['ctx-delete', 'ctx-revoke']);
    const rebuildHint = bundle.correctionRoutes.find((hint) => hint.action === 'rebuild_index');
    assert.equal(rebuildHint.method, 'POST');
    assert.equal(rebuildHint.path, `${CONTEXT_BASE}/rebuild`);
    assert.deepEqual(rebuildHint.body, {});
    assert.equal(rebuildHint.supported, true);
    assert.equal(rebuildHint.complete, true);
    assert.equal(rebuildHint.requiresOwnerAction, true);
    assert.equal(rebuildHint.autoApply, false);
    const rebuilt = await req(app, rebuildHint.method, rebuildHint.path, rebuildHint.body, owner.cookie);
    assert.equal(rebuilt.status, 200, JSON.stringify(rebuilt.body));
    assert.ok(rebuilt.body.rebuild, 'real rebuild route returned a rebuild result');
  });
});

// ===========================================================================
// T4 — current requirement from the real prompt requirement route
// ===========================================================================
test('V7.1 P1-08 independent: an owner-authoritative current requirement from the real prompt route overrides conflicting memory in the report and in real prompt injection; the review hint is marked unsupported rather than misleading', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app, bootstrap } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 requirement project');
    const BLUE = 'Use the blue deployment window W396_BLUE_CONFLICT for production releases.';
    const GREEN = 'Use the green deployment window W396_GREEN_REQUIREMENT for production releases.';
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-conflict', topic: 'R1', title: 'W396_CONFLICT_TITLE', content: BLUE,
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-other', topic: 'unrelated-topic', title: 'W396_OTHER_TITLE', content: 'W396_OTHER_MEMORY unconnected note',
    });

    // Create the prompt and add the conflicting requirement through the real
    // prompt-requirements route (server-owned wording, not an adapter fixture).
    const prompt = ok(await req(app, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'W396 current requirement conflict validation', mode: 'plan',
    }, owner.cookie), 'create prompt');
    assert.equal(typeof prompt.id, 'string');
    const added = await req(app, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
      projectId: project.id, requirements: [{ key: 'R1', wording: GREEN }],
    }, owner.cookie);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.requirements.length, 1);
    const requirementId = added.body.requirements[0].id;

    const current = promptCurrentRequirements(runtime.db, {
      promptRunId: prompt.id, projectId: project.id, nowIso: iso(clock.now), authorized: true,
    });
    assert.equal(current.length, 1);
    assert.equal(current[0].id, requirementId);
    assert.equal(current[0].topic, 'R1');
    assert.equal(current[0].authorized, true);
    assert.equal(current[0].authorizedBy, 'owner');
    assert.equal(current[0].text, GREEN);
    assert.equal(current[0].sourceRef, `prompt_requirement:${requirementId}`);
    assert.deepEqual(promptCurrentRequirements(runtime.db, {
      promptRunId: prompt.id, projectId: project.id, nowIso: iso(clock.now), authorized: false,
    }), [], 'unauthorized derivation must not mint a current requirement');

    const bundle = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: clock.now });
    assert.equal(bundle.report.currentRequirements.length, 1);
    const reqReport = bundle.report.currentRequirements[0];
    assert.equal(reqReport.id, requirementId);
    assert.equal(reqReport.topic, 'R1');
    assert.equal(reqReport.authorized, true);
    assert.equal(reqReport.authorizedBy, 'owner');
    assert.equal(reqReport.contentHash, contextQualityContentHash(GREEN));
    assert.equal('text' in reqReport, false, 'requirement text must never be copied into the report');
    assert.equal(bundle.provenance.requirements.total, 1);
    assert.equal(bundle.provenance.requirements.contentHash.derived, 1);

    assert.equal(bundle.report.contradictions.length, 1);
    const contradiction = bundle.report.contradictions[0];
    assert.equal(contradiction.kind, 'current_requirement_overrides_memory');
    assert.equal(contradiction.priority, 'current_requirement');
    assert.equal(contradiction.resolution, 'current_requirement_wins');
    assert.equal(contradiction.winnerType, 'current_requirement');
    assert.equal(contradiction.winnerId, requirementId);
    assert.equal(contradiction.requirement.id, requirementId);
    assert.deepEqual(contradiction.entries.map((entry) => entry.id), ['ctx-conflict']);
    assert.equal(bundle.report.summary.issueCounts.contradictoryEntries, 1);

    const conflictCorrection = bundle.report.corrections.find((item) =>
      item.entryId === 'ctx-conflict' && item.reason === 'overridden_by_current_requirement');
    assert.ok(conflictCorrection);
    assert.equal(conflictCorrection.action, 'review');
    assert.equal(conflictCorrection.payload.requirementId, requirementId);
    const conflictHint = bundle.correctionRoutes.find((hint) => hint.correctionId === conflictCorrection.correctionId);
    // SW-396 F4 fixed: a review cannot resolve an overridden memory, so the
    // hint fails closed with no method/path/body instead of claiming success.
    assert.equal(conflictHint.complete, false);
    assert.equal(conflictHint.supported, false);
    assert.equal(conflictHint.method, null);
    assert.equal(conflictHint.path, null);
    assert.equal(conflictHint.body, null);
    assert.equal(conflictHint.unsupportedReason, 'overridden_by_current_requirement_not_resolved_by_review');
    assert.ok(conflictHint.notes.some((note) => note.includes('No existing context route resolves it directly')));

    const bundleJson = JSON.stringify(bundle);
    assert.equal(bundleJson.includes('W396_BLUE_CONFLICT'), false, 'conflicting memory text must not appear in the bundle');
    assert.equal(bundleJson.includes('W396_GREEN_REQUIREMENT'), false, 'requirement text must not appear in the bundle');

    // Same-text current requirement has the same contentHash -> no override.
    const same = buildContextQualityBundle(persistedDoc(runtime), {
      currentRequirements: [{ ...current[0], text: BLUE }],
    }, { now: clock.now });
    assert.equal(same.report.contradictions.some((item) => item.kind.startsWith('current_requirement')), false);
    assert.equal(same.report.currentRequirements[0].contentHash, contextQualityContentHash(BLUE));

    // An unauthorized caller-supplied requirement is ignored (id+reason only).
    const unauthorized = buildContextQualityBundle(persistedDoc(runtime), {
      currentRequirements: [{ ...current[0], authorized: false }],
    }, { now: clock.now });
    assert.deepEqual(unauthorized.report.currentRequirements, []);
    assert.deepEqual(unauthorized.report.ignoredRequirements, [{ id: requirementId, reason: 'not_authorized' }]);
    assert.equal(unauthorized.report.contradictions.length, 0);

    // Real prompt injection honours current-requirement priority: the
    // conflicting memory is overridden and omitted; the requirement is injected.
    const realScope = promptContextScope(
      { workspaceId: bootstrap.workspaceId, projectId: project.id },
      { initiatingUserId: bootstrap.owner.id, ownerUserId: bootstrap.owner.id, promptRunId: prompt.id },
    );
    const injected = loadPromptContext(runtime.db, {
      scope: realScope, providerDestination: 'local', now: () => clock.now, currentRequirements: current,
    });
    assert.equal(injected.allowed, true);
    assert.equal(injected.contradictions.length, 1);
    assert.equal(injected.items.some((item) => item.id === 'ctx-conflict'), false,
      'overridden memory must not be injected');
    const reqItems = injected.items.filter((item) => item.itemType === 'current_requirement');
    assert.equal(reqItems.length, 1);
    assert.equal(reqItems[0].id, requirementId);
    assert.ok(injected.items.some((item) => item.id === 'ctx-other'));
    const built = buildPromptContext(injected, {
      promptRunId: prompt.id, projectId: project.id, workspaceId: bootstrap.workspaceId,
      providerDestination: 'local', nowIso: iso(clock.now),
    });
    assert.ok(built);
    assert.equal(built.text.includes('W396_GREEN_REQUIREMENT'), true, 'the current requirement is injected');
    assert.equal(built.text.includes('W396_BLUE_CONFLICT'), false, 'the overridden memory must not be injected');
    assert.equal(built.data.contradictionCount, 1);
    assert.equal(built.metadata.entryIds.includes('ctx-conflict'), false);
    assert.ok(built.metadata.requirementIds.includes(requirementId));

    // The contradiction is still correctly reported (no auto-resolution).
    clock.now += 60 * 1000;
    const afterReview = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: clock.now });
    assert.equal(afterReview.report.contradictions.length, 1);
    assert.equal(afterReview.report.contradictions[0].winnerId, requirementId);
    assert.ok(afterReview.report.corrections.some((item) =>
      item.entryId === 'ctx-conflict' && item.reason === 'overridden_by_current_requirement'));
  });
});

// ===========================================================================
// T5 — every correction reported for this real state maps to a real route
// ===========================================================================
test('V7.1 P1-08 independent: report corrections (review_overdue, missing_topic, duplicate, revoked, expired) map to actual owner routes; applying the hints resolves every reported correction', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 correction route project');
    const T0 = clock.now;

    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-dup-a', topic: 'dup-topic', title: 'W396_DUP_A_TITLE', content: 'W396_DUPLICATE_BODY_SENTINEL same exact text',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-dup-b', topic: 'dup-topic', title: 'W396_DUP_B_TITLE', content: 'W396_DUPLICATE_BODY_SENTINEL same exact text',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-outdated', topic: 'outdated-topic', title: 'W396_OUTDATED_TITLE', content: 'W396_OUTDATED_BODY',
      reviewAt: iso(T0 - 2 * DAY), reviewIntervalDays: 30,
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-missing-topic', title: 'W396_MISSING_TOPIC_TITLE', content: 'W396_MISSING_TOPIC_BODY',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-revoked', topic: 'revoked-topic', title: 'W396_REVOKED_TITLE', content: 'W396_REVOKED_BODY',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-revoked/revoke`, {}, owner.cookie)).status, 200);
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-expired', topic: 'expired-topic', title: 'W396_EXPIRED_TITLE', content: 'W396_EXPIRED_BODY',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-expired/expire`, {}, owner.cookie)).status, 200);

    const bundle = assessContextQualityFromSqlite(dbPath, {}, { now: T0 });
    const corrections = bundle.report.corrections;
    const find = (action, reason) => corrections.find((item) => item.action === action && item.reason === reason);
    const overdue = find('review', 'review_overdue');
    const missingTopic = find('edit', 'missing_topic');
    const duplicate = find('delete', 'exact_duplicate');
    const revoked = find('delete', 'revoked_entry_retained');
    const expired = find('delete', 'expired_status_entry_retained');
    for (const [name, item] of Object.entries({ overdue, missingTopic, duplicate, revoked, expired })) {
      assert.ok(item, `expected a real correction for ${name}`);
    }
    assert.equal(overdue.entryId, 'ctx-outdated');
    assert.equal(missingTopic.entryId, 'ctx-missing-topic');
    assert.equal(revoked.entryId, 'ctx-revoked');
    assert.equal(expired.entryId, 'ctx-expired');
    assert.ok(['ctx-dup-a', 'ctx-dup-b'].includes(duplicate.entryId));
    const keptDuplicateId = duplicate.entryId === 'ctx-dup-a' ? 'ctx-dup-b' : 'ctx-dup-a';
    assert.deepEqual(duplicate.payload, { duplicateOf: keptDuplicateId });
    assert.deepEqual(overdue.payload, { reviewedAt: iso(T0), reviewIntervalDays: 30 });
    assert.deepEqual(missingTopic.payload, { suggestedFields: ['topic'] });

    assert.equal(bundle.correctionRoutes.length, corrections.length);
    const hintFor = (correction) => bundle.correctionRoutes[corrections.indexOf(correction)];
    const expectedEndpoint = { edit: 'edit', review: 'review', delete: 'delete', expire: 'expire' };
    for (let index = 0; index < corrections.length; index += 1) {
      const correction = corrections[index];
      const hint = bundle.correctionRoutes[index];
      assert.equal(hint.schema, 'shall.contextQualityAdapter.routeHint.v1');
      assert.equal(hint.correctionId, correction.correctionId);
      assert.equal(hint.action, correction.action);
      assert.equal(hint.entryId, correction.entryId);
      assert.equal(hint.supported, true, `${correction.action} must map to an existing route`);
      assert.equal(hint.method, 'POST');
      assert.equal(hint.path, `${CONTEXT_BASE}/entries/${encodeURIComponent(correction.entryId)}/${expectedEndpoint[correction.action]}`);
      assert.equal(hint.requiresOwnerAction, true);
      assert.equal(hint.autoApply, false);
      assert.equal(hint.precondition, null);
      assert.equal(Object.isFrozen(hint), true);
    }
    const overdueHint = hintFor(overdue);
    assert.deepEqual(overdueHint.body, { intervalDays: 30 });
    assert.deepEqual(overdueHint.unmappedFields, ['reviewedAt']);
    assert.equal(overdueHint.complete, false);
    assert.ok(overdueHint.notes.some((note) => note.includes('server clock')));
    const missingHint = hintFor(missingTopic);
    assert.equal(missingHint.body, null);
    assert.equal(missingHint.needsOwnerValues, true);
    assert.deepEqual(missingHint.suggestedFields, ['topic']);
    assert.equal(missingHint.complete, false);
    for (const correction of [duplicate, revoked, expired]) {
      const hint = hintFor(correction);
      assert.deepEqual(hint.body, {});
      assert.equal(hint.complete, true);
      assert.equal(hint.needsOwnerValues, false);
    }
    // Route hints are pure descriptors and the report is read-only.
    assert.equal(bundle.report.readOnly, true);
    assert.equal(bundle.report.autoApply, false);
    assert.equal(corrections.every((item) => item.applied === false && item.autoApply === false), true);

    // Apply each reported hint (owner must supply values only where flagged).
    clock.now = T0 + 60 * 1000;
    for (let index = 0; index < corrections.length; index += 1) {
      const correction = corrections[index];
      const hint = bundle.correctionRoutes[index];
      const body = hint.needsOwnerValues ? { topic: 'w396-owner-supplied-topic' } : hint.body;
      const response = await req(app, hint.method, hint.path, body, owner.cookie);
      assert.equal(response.status, 200,
        `${correction.action} ${correction.reason} ${correction.entryId}: ${JSON.stringify(response.body)}`);
      if (correction.reason === 'review_overdue') {
        assert.equal(response.body.entry.lastReviewedAt, iso(clock.now), 'route stamps lastReviewedAt from the server clock');
        assert.equal(response.body.entry.reviewAt, iso(clock.now + 30 * DAY));
        assert.notEqual(response.body.entry.lastReviewedAt, overdue.payload.reviewedAt,
          'the unmapped report reviewedAt must not be silently treated as applied');
      }
      if (correction.reason === 'missing_topic') {
        assert.equal(response.body.entry.topic, 'w396-owner-supplied-topic');
      }
    }

    const after = assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    assert.equal(after.report.corrections.length, 0, `all reported corrections should be resolved: ${JSON.stringify(after.report.corrections)}`);
    assert.equal(after.report.outdated.length, 0);
    assert.equal(after.report.expired.length, 0);
    assert.equal(after.report.duplicates.exact.length, 0);
    assert.deepEqual(after.report.excluded.map((item) => `${item.id}:${item.reason}`).sort(), [
      `${duplicate.entryId}:deleted`, 'ctx-expired:deleted', 'ctx-revoked:deleted',
    ].sort());
    assert.equal(after.report.summary.entries, 6);
    assert.equal(after.report.summary.assessedEntries, 3);
  });
});

// ===========================================================================
// T5b — every ownerCorrectionDescriptor hint action executes via its real route
// ===========================================================================
test('V7.1 P1-08 independent: ownerCorrectionDescriptor hints for edit/review/pin/unpin/revoke/expire/delete/rebuild all execute through the real owner routes', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 descriptor action sweep');
    const T0 = clock.now;
    for (const id of ['ctx-hint-edit', 'ctx-hint-review', 'ctx-hint-pin', 'ctx-hint-revoke', 'ctx-hint-expire', 'ctx-hint-delete']) {
      await createEntry(app, owner.cookie, project.id, {
        id, topic: `topic-${id}`, title: `W396_${id}_TITLE`, content: `W396_${id}_BODY`,
      });
    }

    const editHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-hint-edit',
      patch: {
        topic: 'owner-edited-topic', reviewIntervalDays: 20,
        reviewAt: iso(T0 + 20 * DAY), expiresAt: iso(T0 + 40 * DAY),
      },
    }));
    assert.equal(editHint.complete, true);
    assert.equal(editHint.path, `${CONTEXT_BASE}/entries/ctx-hint-edit/edit`);
    assert.deepEqual(editHint.body, {
      topic: 'owner-edited-topic', reviewIntervalDays: 20,
      reviewAt: iso(T0 + 20 * DAY), expiresAt: iso(T0 + 40 * DAY),
    });
    const edited = await req(app, editHint.method, editHint.path, editHint.body, owner.cookie);
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.entry.topic, 'owner-edited-topic');
    assert.equal(edited.body.entry.reviewIntervalDays, 20);
    assert.equal(edited.body.entry.reviewAt, iso(T0 + 20 * DAY));
    assert.equal(edited.body.entry.expiresAt, iso(T0 + 40 * DAY));

    const reviewHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'review', entryId: 'ctx-hint-review', reviewIntervalDays: 10,
    }));
    assert.equal(reviewHint.complete, true);
    assert.equal(reviewHint.path, `${CONTEXT_BASE}/entries/ctx-hint-review/review`);
    assert.deepEqual(reviewHint.body, { intervalDays: 10 });
    const reviewed = await req(app, reviewHint.method, reviewHint.path, reviewHint.body, owner.cookie);
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.entry.reviewIntervalDays, 10);
    assert.equal(reviewed.body.entry.lastReviewedAt, iso(clock.now));

    for (const action of ['pin', 'unpin']) {
      const hint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({ action, entryId: 'ctx-hint-pin' }));
      assert.equal(hint.complete, true);
      assert.equal(hint.path, `${CONTEXT_BASE}/entries/ctx-hint-pin/pin`);
      assert.deepEqual(hint.body, { pinned: action === 'pin' });
      const response = await req(app, hint.method, hint.path, hint.body, owner.cookie);
      assert.equal(response.status, 200, `${action}: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.entry.pinned, action === 'pin');
    }

    for (const [action, entryId, expectedStatus] of [
      ['revoke', 'ctx-hint-revoke', 'revoked'],
      ['expire', 'ctx-hint-expire', 'expired'],
      ['delete', 'ctx-hint-delete', 'deleted'],
    ]) {
      const hint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({ action, entryId }));
      assert.equal(hint.supported, true);
      assert.equal(hint.complete, true);
      assert.equal(hint.method, 'POST');
      assert.equal(hint.path, `${CONTEXT_BASE}/entries/${entryId}/${action}`);
      assert.deepEqual(hint.body, {});
      assert.equal(hint.requiresOwnerAction, true);
      assert.equal(hint.autoApply, false);
      const response = await req(app, hint.method, hint.path, hint.body, owner.cookie);
      assert.equal(response.status, 200, `${action}: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.entry.status, expectedStatus);
    }

    const rebuildHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({ action: 'rebuild_index' }));
    assert.equal(rebuildHint.supported, true);
    assert.equal(rebuildHint.complete, true);
    assert.equal(rebuildHint.entryId, null);
    assert.equal(rebuildHint.method, 'POST');
    assert.equal(rebuildHint.path, `${CONTEXT_BASE}/rebuild`);
    assert.deepEqual(rebuildHint.body, {});
    const rebuilt = await req(app, rebuildHint.method, rebuildHint.path, rebuildHint.body, owner.cookie);
    assert.equal(rebuilt.status, 200, JSON.stringify(rebuilt.body));
    assert.ok(rebuilt.body.rebuild);
  });
});

// ===========================================================================
// T6 — FIXED: the two owner-correction hint mappings that were wrong on the real API
// ===========================================================================
test('FIXED SW-396-F2/F3: edit {reviewAt:null} is marked unsupported with no body, and set_trust low maps honestly to the accepted untrusted level', async () => {
  await withOwnerRuntime(async ({ runtime, owner }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 hint mismatch project');
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-review-null', topic: 'nullable-review', title: 'W396_REVIEW_NULL_TITLE', content: 'W396_REVIEW_NULL_BODY',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-trust-low', approved: false, topic: 'trust-low', title: 'W396_TRUST_LOW_TITLE', content: 'W396_TRUST_LOW_BODY',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-trust-ok', approved: false, topic: 'trust-ok', title: 'W396_TRUST_OK_TITLE', content: 'W396_TRUST_OK_BODY',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-trust-approved', topic: 'trust-approved', title: 'W396_TRUST_APPROVED_TITLE', content: 'W396_TRUST_APPROVED_BODY',
    });

    const preState = persistedDoc(runtime);

    // --- F2 fixed: the pure core allows a reviewAt null reset, but the real
    // edit route rejects it. The adapter omits the field and reports the hint
    // as unsupported with no method/path/body so it is never executed.
    const editNull = ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-review-null', patch: { reviewAt: null },
    });
    const editNullHint = contextQualityCorrectionRouteHint(editNull);
    assert.equal(editNullHint.supported, false);
    assert.equal(editNullHint.complete, false);
    assert.equal(editNullHint.method, null);
    assert.equal(editNullHint.path, null);
    assert.equal(editNullHint.body, null);
    assert.deepEqual(editNullHint.unmappedFields, ['reviewAt']);
    assert.ok(editNullHint.notes.some((note) => note.includes('rejects reviewAt:null')));
    // No route call for an unsupported hint (method/path are null).
    const afterNull = ok(await req(app, 'GET', `${CONTEXT_BASE}/entries/ctx-review-null`, undefined, owner.cookie), 'get after failed edit');
    assert.equal(afterNull.entry.reviewAt, preState.managerState.entries.find((entry) => entry.id === 'ctx-review-null').reviewAt,
      'no edit was applied and the entry is unchanged');
    // Control: expiresAt:null / topic:null are accepted by the same route, so
    // the mismatch is specific to the reviewAt null encoding, not null bodies.
    const expiresHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-review-null', patch: { expiresAt: null },
    }));
    assert.equal(expiresHint.complete, true);
    assert.equal((await req(app, expiresHint.method, expiresHint.path, expiresHint.body, owner.cookie)).status, 200);

    // --- F3 fixed: trust 'low' does not exist in the persisted ContextManager
    // vocabulary; the hint maps it to the accepted lowest level 'untrusted'
    // and reports the mapping instead of emitting a route that rejects it.
    const lowTrust = ownerCorrectionDescriptor({
      action: 'set_trust', entryId: 'ctx-trust-low', trust: 'low',
    });
    const lowHint = contextQualityCorrectionRouteHint(lowTrust);
    assert.equal(lowHint.supported, true);
    assert.equal(lowHint.complete, false);
    assert.equal(lowHint.path, `${CONTEXT_BASE}/entries/ctx-trust-low/approve`);
    assert.deepEqual(lowHint.body, { trustLevel: 'untrusted' });
    assert.deepEqual(lowHint.mappedFields, { trustLevel: { requested: 'low', sent: 'untrusted' } });
    assert.deepEqual(lowHint.acceptedTrustLevels, ['untrusted', 'reviewed', 'trusted']);
    assert.ok(lowHint.notes.some((note) => note.includes('downgrade, not an exact equivalent')));
    assert.equal(lowHint.precondition, "entry.status === 'proposed'");
    const lowResponse = await req(app, lowHint.method, lowHint.path, lowHint.body, owner.cookie);
    assert.equal(lowResponse.status, 200, JSON.stringify(lowResponse.body));
    assert.equal(lowResponse.body.entry.status, 'approved');
    assert.equal(lowResponse.body.entry.trustLevel, 'untrusted');

    // Controls: reviewed on a proposed entry is accepted; a valid set_trust on
    // an already-approved entry hits the documented 409 precondition.
    const reviewedHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'set_trust', entryId: 'ctx-trust-ok', trust: 'reviewed',
    }));
    const reviewedResponse = await req(app, reviewedHint.method, reviewedHint.path, reviewedHint.body, owner.cookie);
    assert.equal(reviewedResponse.status, 200, JSON.stringify(reviewedResponse.body));
    assert.equal(reviewedResponse.body.entry.status, 'approved');
    assert.equal(reviewedResponse.body.entry.trustLevel, 'reviewed');
    const approvedTrustHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'set_trust', entryId: 'ctx-trust-approved', trust: 'trusted',
    }));
    const approvedTrustResponse = await req(app, approvedTrustHint.method, approvedTrustHint.path, approvedTrustHint.body, owner.cookie);
    assert.equal(approvedTrustResponse.status, 409);
    assert.equal(approvedTrustResponse.body.code, 'context/invalid-transition');
  });
});

// ===========================================================================
// T7 — read-only adapter call: the SQLite database bytes do not change
// ===========================================================================
test('V7.1 P1-08 independent: assessContextQualityFromSqlite leaves the SQLite database bytes unchanged with the runtime open and after close; read routes do not mutate state', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app, db } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W396 read-only bytes project');
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-ro-active', topic: 'readonly-topic', title: 'W396_RO_TITLE', content: 'W396_RO_BODY read only validation',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-ro-second', topic: 'readonly-topic-2', title: 'W396_RO2_TITLE', content: 'W396_RO2_BODY read only validation',
    });

    // Read routes must not write the persisted state row either.
    const rowBeforeRead = rawStateRow(runtime);
    ok(await req(app, 'GET', `${CONTEXT_BASE}/status`, undefined, owner.cookie), 'status read');
    ok(await req(app, 'GET', `${CONTEXT_BASE}/entries`, undefined, owner.cookie), 'entries read');
    const rowAfterRead = rawStateRow(runtime);
    assert.equal(rowAfterRead.valueJson, rowBeforeRead.valueJson);
    assert.equal(rowAfterRead.updatedAt, rowBeforeRead.updatedAt);

    // Flush the WAL so the main DB and WAL content are in a stable known state
    // while the runtime connection is still open.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    const beforeOpen = {
      db: hashIfExists(dbPath), wal: hashIfExists(walPath), shm: hashIfExists(shmPath),
    };
    const openBundle = assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    const afterOpen = {
      db: hashIfExists(dbPath), wal: hashIfExists(walPath), shm: hashIfExists(shmPath),
    };
    assert.equal(afterOpen.db, beforeOpen.db, 'the main SQLite database bytes must be unchanged while runtime open');
    assert.equal(afterOpen.wal, beforeOpen.wal, 'the pre-existing WAL bytes must be unchanged while runtime open');
    if (beforeOpen.wal === null) assert.equal(afterOpen.wal, null);
    // SQLite may update its -shm shared-memory coordination file on a read
    // connection; that is not database content. Record the observed fact.
    assert.equal(hashIfExists(dbPath), beforeOpen.db);

    const ro = new DatabaseSync(dbPath, { readOnly: true });
    let loaded;
    try { loaded = loadPersistedContextState(ro); } finally { ro.close(); }
    assert.equal(loaded.digestVerified, true);
    assert.equal(loaded.digest, openBundle.provenance.state.digest);
    assert.equal(loaded.managerState.entries.length, 2);
    assert.equal(hashIfExists(dbPath), beforeOpen.db, 'loadPersistedContextState read-only handle must not change DB bytes');
    assert.equal(hashIfExists(walPath), beforeOpen.wal);

    // Close the runtime connection (the production runtime will normally hold
    // one open; this second check proves re-opening read-only is also inert).
    db.close();
    const beforeClosed = hashIfExists(dbPath);
    const closedBundle = assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    const afterClosed = hashIfExists(dbPath);
    assert.equal(afterClosed, beforeClosed, 'the main SQLite database bytes must be unchanged after runtime close');
    assert.equal(JSON.stringify(closedBundle), JSON.stringify(openBundle),
      'the same persisted state/clock produces the same bundle before and after closing the runtime');
    assert.equal(closedBundle.report.digest, openBundle.report.digest);

    // Typed fail-closed behaviour for a missing state row (temp, separate DB).
    const emptyDir = mkdtempSync(join(tmpdir(), 'shall-w396-empty-state-'));
    try {
      const emptyDbPath = join(emptyDir, 'empty.db');
      const writer = new DatabaseSync(emptyDbPath);
      try {
        writer.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT)');
      } finally { writer.close(); }
      assert.throws(
        () => assessContextQualityFromSqlite(emptyDbPath, {}, { now: clock.now }),
        (error) => error instanceof ContextQualityAdapterError && error.code === 'context_quality/state_not_found',
      );
      assert.equal(existsSync(emptyDbPath), true);
    } finally { rmSync(emptyDir, { recursive: true, force: true }); }
  });
});

// ===========================================================================
// T8 — SW-396-F1 wording refreshed by SW-444: the owner route IS wired through
// v7ContextQualityWiring.js; app.js still has no direct adapter symbols and the
// UI remains absent. The assertions are unchanged (wording only).
// ===========================================================================
test('SW-396-F1 (wording refreshed SW-457): the owner route is wired via v7ContextQualityWiring; app.js has no direct adapter symbols or route literal, and the owner on-demand Context Quality UI client exists', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const clientSource = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
  for (const symbol of ['contextQualityAdapter', 'assessContextQualityFromSqlite', 'buildContextQualityBundle', 'mapContextQualityInput']) {
    assert.equal(appSource.includes(symbol), false, `runtime app.js must reach the adapter only through v7ContextQualityWiring.js (direct symbol: ${symbol})`);
  }
  assert.equal(appSource.includes('/api/v1/v7/context/quality'), false, 'the route path literal stays in contextQualityRoute.js; app.js registers via v7ContextQualityWiring.js');
  assert.equal(clientSource.includes('v3-v7-context-quality-refresh'), true, 'the owner on-demand Context Quality UI refresh control exists');
  assert.equal(clientSource.toLowerCase().includes('context quality'), true, 'the Context Quality UI copy exists');
});
