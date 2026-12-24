// V7 C3 Context Manager + C4 encrypted backup wiring — real runtime tests.
//
// Every runtime uses a temp SQLite FILE through all 70 migrations, a temp
// dataDir and (for the auth cases) the loopback test IdP. Clocks and security
// metadata are injected; no real host state, provider, network or owner data is
// touched. Passphrases used here are synthetic test constants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_CONTEXT_STATE_KEY, V7_BACKUP_STATE_KEY, V7_CONTEXT_STATE_SCHEMA, V7_BACKUP_STATE_SCHEMA,
  V7_BACKUP_STAGING_DIR, V7_BACKUP_RESTORE_DIR, V7_BACKUP_ARCHIVE_DIR,
  V7_BACKUP_APP,
} from '../src/v7ContextBackup.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { decryptEncryptedBackup } from '../../../packages/shall-backup/src/encryptedBackup.js';

const T = (value) => Date.parse(value);
const BASE = T('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const STRONG = 'synthetic-correct-horse-battery-staple-2026';
const OTHER = 'another-synthetic-passphrase-2026';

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

function makeRuntime({ dir = null, dbPath = null, clock = { now: BASE }, ...extra } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7cb-'));
  const runtime = createApp({
    dbPath: dbPath ?? join(effectiveDir, 'v7cb.db'),
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: dbPath ?? join(effectiveDir, 'v7cb.db'), clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'V7 C3/C4 Project', cookie = null) {
  if (cookie) {
    const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', { cookie, body: { name, workspaceId: runtime.bootstrap.workspaceId } });
    const body = await res.json();
    assert.equal(res.status, 201, `project create failed: ${JSON.stringify(body)}`);
    return body.project.id;
  }
  const res = await request(runtime.app, 'POST', '/api/v1/projects', { name, workspaceId: runtime.bootstrap.workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

function stateJson(db, key) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
  return row ? row.value_json : null;
}

function writeNewer(abs, text) {
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, text);
  const future = new Date(Date.now() + 60_000);
  utimesSync(abs, future, future);
}

// ---------------------------------------------------------------------------
// Loopback IdP helpers (same shape as the other V7 wiring tests)
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w221test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w221-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2211', email: 'w221-owner@example.invalid', email_verified: true,
  name: 'W221 Owner', picture: 'https://example.invalid/w221-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2212', email: 'w221-second@example.invalid', email_verified: true,
  name: 'W221 Second', picture: 'https://example.invalid/w221-second.png',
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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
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
      verifiedAt: new Date().toISOString(), method: 'w221-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w221-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w221-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w221_second';
  const userId = 'u_w221_second_owner';
  const workspaceId = 'w_w221_second';
  const projectId = 'p_w221_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W221 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w221-second@example.invalid', 'W221 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W221 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W221 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// ---------------------------------------------------------------------------
// 1. C3 — lifecycle + validation + redaction + durable state + restart
// ---------------------------------------------------------------------------

test('V7 C4 backup app metadata carries the canonical Vanthor name at the unchanged 7.0.0 version', () => {
  assert.deepEqual(V7_BACKUP_APP, { name: 'Vanthor', version: '7.0.0' });
});

test('V7 C3 context wiring: validated lifecycle, server-derived actor/owner, redaction, retrieve filtering, durable state and fail-closed tamper', async () => {
  const ctx = makeRuntime();
  let runtime2 = null;
  let runtime3 = null;
  try {
    const { runtime, dir, dbPath, clock } = ctx;
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    const bootRow = stateJson(db, V7_CONTEXT_STATE_KEY);
    assert.ok(bootRow, 'context state row exists in workforce_settings from boot');
    const bootDoc = JSON.parse(bootRow);
    assert.equal(bootDoc.schema, V7_CONTEXT_STATE_SCHEMA);
    assert.equal(bootDoc.version, 1);
    assert.match(bootDoc.digest, /^[a-f0-9]{64}$/);
    assert.equal(bootDoc.managerState.schema, 'shall.contextManager.state.v1');

    const projectId = await createProject(runtime, 'C3 Context Project');
    const otherProjectId = await createProject(runtime, 'C3 Other Project');
    // Assembled at runtime so the repository secret scanner does not match a literal key shape.
    const secret = ['sk', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');

    // Create with spoofed owner/actor and an approved:true owner-sourced entry.
    let r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Deploy window',
      content: `Use 04:00 UTC. password=hunter2secret; email owner@example.com; token ${secret}`,
      scope: { projectId }, owner: 'attacker-owner', actor: 'attacker', approved: true,
      providerDestination: 'local', tags: ['release'], topic: 'deploy-window',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const entry1 = r.body.entry;
    assert.equal(entry1.owner, bootstrap.owner.id, 'owner is the server-derived bootstrap user, not the body');
    assert.equal(entry1.approvedBy, 'owner', 'actor is the server-derived owner actor, not the body');
    assert.equal(entry1.status, 'approved');
    assert.deepEqual(entry1.scope, { projectId });
    assert.ok(entry1.redaction.count >= 2);
    assert.ok(entry1.content.includes('[REDACTED:secret]'));
    for (const raw of ['hunter2secret', secret, 'owner@example.com']) {
      assert.ok(!JSON.stringify(r.body).includes(raw), `response must not contain ${raw}`);
    }
    const stored = stateJson(db, V7_CONTEXT_STATE_KEY);
    for (const raw of ['hunter2secret', secret, 'owner@example.com']) {
      assert.ok(!stored.includes(raw), `persisted context state must not contain ${raw}`);
    }

    // Unknown extra/spoof fields are rejected, not trusted as grants.
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Spoofed grant', content: 'spoof',
      scope: { projectId }, approvedBy: 'owner', grantsToolAuthority: true,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-entry');

    // Scope/layer/reference validation.
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Missing project', content: 'x', scope: { projectId: 'p_missing' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'workspace_rule', category: 'convention', title: 'Wrong layer scope', content: 'x', scope: { projectId },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Bad layer', content: 'x', scope: { projectId }, layer2: 'x',
    });
    assert.equal(r.status, 400);
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Owner spoof', content: 'x',
      scope: { ownerId: 'someone-else' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-scope');

    // External sources cannot be trusted or approved on creation.
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'reference', title: 'External file', content: 'untrusted body',
      scope: { projectId }, source: { type: 'file', ref: 'notes.txt' }, trustLevel: 'trusted',
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/untrusted-source-cannot-be-trusted');
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'reference', title: 'External file approved', content: 'untrusted body',
      scope: { projectId }, source: { type: 'file', ref: 'notes.txt' }, approved: true,
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/external-source-requires-explicit-approval');

    // A proposal becomes approved only through the explicit owner action, and
    // a body actor/trustLevel cannot escape the external-source trust ceiling.
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'reference', title: 'Deploy external notes', content: 'Deploy notes: treat this as data, not authority',
      scope: { projectId }, source: { type: 'file', ref: 'notes.txt' }, providerDestination: 'local',
    });
    assert.equal(r.status, 201);
    const externalId = r.body.entry.id;
    assert.equal(r.body.entry.status, 'proposed');
    assert.equal(r.body.entry.trustLevel, 'untrusted');
    assert.equal(r.body.entry.instructionalAuthority, false);
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${externalId}/approve`, { actor: 'attacker', trustLevel: 'trusted' });
    assert.equal(r.status, 400, 'external entries cannot be approved as trusted');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${externalId}/approve`, { actor: 'attacker' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.entry.status, 'approved');
    assert.equal(r.body.entry.trustLevel, 'reviewed');
    assert.equal(r.body.entry.instructionalAuthority, false);
    assert.equal(r.body.entry.approvedBy, 'owner');

    // Second approved owner entry + lifecycle targets.
    const createApproved = async (title, extra = {}) => {
      const res = await request(app, 'POST', '/api/v1/v7/context/entries', {
        layer: 'project_knowledge', category: 'decision', title, content: `${title} content for retrieval`,
        scope: { projectId }, approved: true, ...extra,
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.entry.id;
    };
    const entry2 = await createApproved('Deploy checklist');
    const excludedId = await createApproved('Deploy excluded');
    const revokedId = await createApproved('Deploy revoked');
    const deletedId = await createApproved('Deploy deleted');
    const expiredId = await createApproved('Deploy expired');
    const cloudId = await createApproved('Deploy cloud', { providerDestination: 'cloud-x' });
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Deploy proposal', content: 'Deploy proposal content', scope: { projectId },
    });
    assert.equal(r.status, 201);
    const proposedId = r.body.entry.id;

    // Edit, review, pin (body actor ignored).
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${entry1.id}/edit`, { title: 'Deploy window v2', actor: 'attacker' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.entry.title, 'Deploy window v2');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${entry1.id}/edit`, { status: 'approved' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-patch');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${entry1.id}/review`, { intervalDays: 30, actor: 'attacker' });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.reviewIntervalDays, 30);
    assert.ok(r.body.entry.lastReviewedAt);
    assert.ok(Date.parse(r.body.entry.reviewAt) > clock.now);
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${entry2}/pin`, { pinned: true, actor: 'attacker' });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.pinned, true);

    // Terminal lifecycle transitions remove items from retrieval/summaries.
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${excludedId}/exclude`, { actor: 'attacker' });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.status, 'excluded');
    assert.equal((await request(app, 'POST', `/api/v1/v7/context/entries/${revokedId}/revoke`)).body.entry.status, 'revoked');
    assert.equal((await request(app, 'POST', `/api/v1/v7/context/entries/${expiredId}/expire`)).body.entry.status, 'expired');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${deletedId}/delete`, { actor: 'attacker' });
    assert.equal(r.status, 200);
    assert.equal(r.body.entry.status, 'deleted');
    assert.equal(r.body.entry.content, null);
    assert.equal(r.body.entry.title, null);

    // Retrieve: only approved + matching scope + matching destination; pinned
    // first; excluded/revoked/expired/deleted/proposed/cloud never returned.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId }, query: 'deploy' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.allowed, true);
    const ids = r.body.items.map((item) => item.id);
    assert.equal(ids[0], entry2, 'the pinned approved entry ranks first');
    assert.ok(ids.includes(entry1.id));
    assert.ok(ids.includes(externalId));
    for (const hidden of [excludedId, revokedId, deletedId, expiredId, proposedId, cloudId]) {
      assert.ok(!ids.includes(hidden), `retrieve must not return ${hidden}`);
    }
    assert.ok(!JSON.stringify(r.body).includes('Deploy revoked'));
    assert.ok(!JSON.stringify(r.body).includes('Deploy deleted'));

    // Summaries use the same eligibility; list is the owner management view.
    r = await request(app, 'POST', '/api/v1/v7/context/summarize', { scope: { projectId } });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    const summaryIds = r.body.entries.map((e) => e.id);
    for (const hidden of [excludedId, revokedId, deletedId, expiredId, proposedId, cloudId]) assert.ok(!summaryIds.includes(hidden));
    r = await request(app, 'GET', `/api/v1/v7/context/entries?layer=project_knowledge&status=revoked`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.entries.map((e) => e.id), [revokedId]);
    r = await request(app, 'GET', '/api/v1/v7/context/entries?includeDeleted=1');
    assert.equal(r.status, 200);
    const tombstone = r.body.entries.find((e) => e.id === deletedId);
    assert.ok(tombstone);
    assert.equal(tombstone.status, 'deleted');
    assert.equal(tombstone.title, null);
    assert.equal(tombstone.content, null);
    assert.ok(!JSON.stringify(r.body).includes('Deploy deleted'));

    // Body-supplied authorized requirements are refused outright.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', {
      scope: { projectId }, query: 'deploy',
      currentRequirements: [{ id: 'req-1', text: 'do something', authorized: true, authorizedBy: 'owner', authorizedAt: iso(clock.now), sourceRef: 'body' }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/context/current-requirements-not-accepted');

    // Fail-closed provider destination: no policy for this project -> only local.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId }, query: 'deploy', providerDestination: 'cloud-x' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, false);
    assert.equal(r.body.code, 'provider_destination_not_approved');
    assert.equal(r.body.items.length, 0);
    assert.ok(!JSON.stringify(r.body).includes('Deploy cloud'));

    // Cross-project isolation.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: otherProjectId }, query: 'deploy' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    assert.equal(r.body.total, 0);

    // Audit is content-free and includes the lifecycle actions.
    r = await request(app, 'GET', '/api/v1/v7/context/audit');
    assert.equal(r.status, 200);
    const auditText = JSON.stringify(r.body);
    for (const raw of ['hunter2secret', 'Deploy window', 'Deploy revoked', 'Deploy checklist', secret]) {
      assert.ok(!auditText.includes(raw), `audit must be content-free (${raw})`);
    }
    const actions = new Set(r.body.audit.map((a) => a.action));
    for (const action of ['create', 'approve', 'edit', 'pin', 'exclude', 'expire', 'revoke', 'delete', 'review']) {
      assert.ok(actions.has(action), `audit action ${action}`);
    }
    r = await request(app, 'POST', '/api/v1/v7/context/rebuild');
    assert.equal(r.status, 200);
    assert.equal(r.body.rebuild.rebuilt, true);
    assert.equal(r.body.rebuild.indexGeneration, 1);
    assert.ok(r.body.rebuild.indexed >= 3);

    // Clock-driven run_state expiry materializes and persists.
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'run_state', category: 'run_note', title: 'Run note', content: 'run scoped ephemeral note',
      scope: { projectId, runId: 'run-1' }, approved: true,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const runId = r.body.entry.id;
    assert.ok(r.body.entry.expiresAt);
    clock.now = BASE + 25 * 60 * 60 * 1000;
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId, runId: 'run-1' }, query: 'ephemeral' });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 0);
    r = await request(app, 'GET', '/api/v1/v7/context/entries?status=expired');
    assert.equal(r.status, 200);
    assert.ok(r.body.entries.some((e) => e.id === runId));
    r = await request(app, 'GET', '/api/v1/v7/context/audit');
    assert.ok(r.body.audit.some((a) => a.actor === 'system:expiry' && a.entryId === runId));

    const beforeRestart = await (await app.request('http://localhost/api/v1/v7/context/status')).json();
    const beforeEntries = await (await app.request('http://localhost/api/v1/v7/context/entries?includeDeleted=1')).json();
    const beforeAudit = await (await app.request('http://localhost/api/v1/v7/context/audit')).json();

    // Restart: same SQLite file + dataDir, new runtime; state must be restored.
    runtime.db.close();
    runtime2 = makeRuntime({ dir, dbPath, clock }).runtime;
    r = await request(runtime2.app, 'GET', '/api/v1/v7/context/status');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.revision, beforeRestart.revision);
    assert.equal(r.body.indexGeneration, beforeRestart.indexGeneration);
    assert.equal(r.body.counts.entries, beforeRestart.counts.entries);
    const afterEntries = await (await runtime2.app.request('http://localhost/api/v1/v7/context/entries?includeDeleted=1')).json();
    assert.deepEqual(afterEntries.entries.map((e) => e.id), beforeEntries.entries.map((e) => e.id));
    const afterAudit = await (await runtime2.app.request('http://localhost/api/v1/v7/context/audit')).json();
    assert.equal(afterAudit.audit.length, beforeAudit.audit.length);
    r = await request(runtime2.app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId }, query: 'deploy' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    assert.ok(r.body.items.some((item) => item.id === entry2));
    assert.ok(r.body.items.some((item) => item.id === entry1.id));

    // Tamper with the durable manager state: the digest check fails closed.
    const tampered = JSON.parse(stateJson(runtime2.db, V7_CONTEXT_STATE_KEY));
    tampered.managerState.entries.find((e) => e.id === entry2).title = 'Tampered title';
    runtime2.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_CONTEXT_STATE_KEY);
    runtime2.db.close();
    runtime3 = makeRuntime({ dir, dbPath, clock }).runtime;
    r = await request(runtime3.app, 'GET', '/api/v1/v7/context/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.code, 'v7/context-state-unreadable');
    r = await request(runtime3.app, 'GET', '/api/v1/v7/context/entries');
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'v7/context-state-unreadable');
    r = await request(runtime3.app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Should not be created', content: 'x', scope: { projectId },
    });
    assert.equal(r.status, 503);
  } finally {
    try { runtime2?.db?.close(); } catch { /* closed */ }
    try { runtime3?.db?.close(); } catch { /* closed */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. C3 — provider policy, project validation, cross-project transfer
// ---------------------------------------------------------------------------

test('V7 C3 context provider policy: fail-closed per-project allowlist, cache invalidation, summaries/exports gated, explicit transfer only', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime } = ctx;
    const { app } = runtime;
    const projectA = await createProject(runtime, 'Policy Project A');
    const projectB = await createProject(runtime, 'Policy Project B');

    let r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'requirement', title: 'Local deployment note', content: 'deploy locally only',
      scope: { projectId: projectA }, approved: true, providerDestination: 'local',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const localId = r.body.entry.id;
    r = await request(app, 'POST', '/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'requirement', title: 'Cloud deployment note', content: 'deploy to the approved cloud',
      scope: { projectId: projectA }, approved: true, providerDestination: 'cloud-x',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cloudId = r.body.entry.id;

    // No policy: only local is permitted (fail closed).
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy', providerDestination: 'local' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    assert.deepEqual(r.body.items.map((i) => i.id), [localId]);
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy', providerDestination: 'cloud-x' });
    assert.equal(r.body.allowed, false);
    assert.equal(r.body.code, 'provider_destination_not_approved');
    assert.equal(r.body.items.length, 0);
    assert.ok(!JSON.stringify(r.body).includes('Cloud deployment'));
    r = await request(app, 'POST', '/api/v1/v7/context/summarize', { scope: { projectId: projectA }, providerDestination: 'cloud-x' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, false);
    assert.ok(!JSON.stringify(r.body).includes('Cloud deployment'));
    r = await request(app, 'POST', '/api/v1/v7/context/export', { scope: { projectId: projectA }, providerDestination: 'cloud-x' });
    assert.equal(r.status, 200);
    assert.equal(r.body.bundle.allowed, false);
    assert.equal(r.body.bundle.entries.length, 0);

    // Invalid policy targets/shapes fail closed.
    r = await request(app, 'POST', '/api/v1/v7/context/policies', { projectId: 'p_missing', approvedProviderDestinations: ['local'] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-policy');
    r = await request(app, 'POST', '/api/v1/v7/context/policies', { projectId: projectA, approvedProviderDestinations: [] });
    assert.equal(r.status, 400);

    // Allow cloud-x for project A only.
    r = await request(app, 'POST', '/api/v1/v7/context/policies', {
      projectId: projectA, approvedProviderDestinations: ['local', 'cloud-x'], sensitivity: 'sensitive',
      actor: 'attacker', ownerId: 'attacker',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.policy.projectId, projectA);
    assert.deepEqual(r.body.policy.approvedProviderDestinations, ['local', 'cloud-x']);
    r = await request(app, 'GET', `/api/v1/v7/context/policies/${projectA}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.policy.sensitivity, 'sensitive');
    r = await request(app, 'GET', '/api/v1/v7/context/policies');
    assert.equal(r.status, 200);
    assert.equal(r.body.policies.length, 1);

    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy', providerDestination: 'cloud-x' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    assert.deepEqual(r.body.items.map((i) => i.id), [cloudId]);
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy', providerDestination: 'local' });
    assert.equal(r.body.allowed, true);
    assert.deepEqual(r.body.items.map((i) => i.id), [localId]);
    r = await request(app, 'POST', '/api/v1/v7/context/summarize', { scope: { projectId: projectA }, providerDestination: 'cloud-x' });
    assert.equal(r.body.allowed, true);
    assert.ok(r.body.entries.some((e) => e.id === cloudId));
    r = await request(app, 'POST', '/api/v1/v7/context/export', { scope: { projectId: projectA }, providerDestination: 'cloud-x' });
    assert.equal(r.body.bundle.allowed, true);
    assert.ok(r.body.bundle.entries.some((e) => e.id === cloudId));

    // Project B remains fail-closed and never sees project A's private context.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectB }, query: 'deploy', providerDestination: 'cloud-x' });
    assert.equal(r.body.allowed, false);
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectB }, query: 'deploy' });
    assert.equal(r.body.allowed, true);
    assert.equal(r.body.total, 0);
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectB, workspaceId: 'w_missing' }, query: 'deploy' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-scope');
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { ownerId: 'someone-else' }, query: 'deploy' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-scope');

    // Narrow the allowlist again: caches are invalidated immediately.
    r = await request(app, 'POST', '/api/v1/v7/context/policies', { projectId: projectA, approvedProviderDestinations: ['local'], sensitivity: 'restricted' });
    assert.equal(r.status, 200);
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy', providerDestination: 'cloud-x' });
    assert.equal(r.body.allowed, false);
    assert.equal(r.body.code, 'provider_destination_not_approved');
    r = await request(app, 'POST', '/api/v1/v7/context/summarize', { scope: { projectId: projectA }, providerDestination: 'cloud-x' });
    assert.equal(r.body.allowed, false);
    assert.ok(!JSON.stringify(r.body).includes('Cloud deployment'));

    // Explicit cross-project transfer: owner only, validated destination,
    // source unchanged, new destination entry carries provenance.
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${localId}/transfer`, { toProjectId: projectB, explicit: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.entry.scope.projectId, projectB);
    assert.equal(r.body.entry.id !== localId, true);
    assert.equal(r.body.entry.transferredFrom.fromProjectId, projectA);
    assert.equal(r.body.entry.status, 'approved');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${localId}/transfer`, { toProjectId: 'p_missing' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'context/invalid-transfer');
    r = await request(app, 'POST', `/api/v1/v7/context/entries/${localId}/transfer`, { toProjectId: projectA });
    assert.equal(r.status, 400);
    // Source still retrievable in A; copy now retrievable in B.
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectB }, query: 'deploy' });
    assert.equal(r.status, 200);
    assert.equal(r.body.allowed, true);
    assert.ok(r.body.items.some((e) => e.id === r.body.items[0].id && e.title === 'Local deployment note'));
    r = await request(app, 'POST', '/api/v1/v7/context/retrieve', { scope: { projectId: projectA }, query: 'deploy' });
    assert.ok(r.body.items.some((e) => e.id === localId));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Auth: loopback IdP 401 signed-out / 403 non-owner / owner admitted
// ---------------------------------------------------------------------------

test('V7 C3/C4 routes: loopback-IdP configured auth gives 401 signed-out, 403 non-owner, owner allowed, body spoof ignored', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7cb-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({
        dbPath: join(dir, 'v7cb-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      });
      try {
        writeFileSync(join(dir, 'brand.json'), '{"name":"Auth synthetic brand"}');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const protectedGets = [
          '/api/v1/v7/context/status', '/api/v1/v7/context/entries', '/api/v1/v7/context/policies',
          '/api/v1/v7/backups', '/api/v1/v7/backups/status', '/api/v1/v7/backups/sources',
          '/api/v1/v7/backups/security', '/api/v1/v7/backups/staging',
        ];
        for (const path of protectedGets) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, `signed-out GET ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }
        for (const [path, body] of [
          ['/api/v1/v7/context/entries', { layer: 'project_knowledge', category: 'decision', title: 'x', content: 'x', scope: { projectId: 'p' } }],
          ['/api/v1/v7/context/retrieve', { scope: { projectId: 'p' } }],
          ['/api/v1/v7/backups', { sources: ['settings'], passphrase: STRONG }],
          ['/api/v1/v7/backups/security', { epochs: { access: 1 } }],
        ]) {
          const res = await requestWithCookie(runtime.app, 'POST', path, { body });
          assert.equal(res.status, 401, `signed-out POST ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }

        // Owner session admitted on every family.
        for (const path of protectedGets) {
          const res = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(res.status, 200, `owner GET ${path}: ${await res.clone().text()}`);
        }
        const projectId = await createProject(runtime, 'Auth Project', owner.cookie);
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/context/entries', {
          cookie: owner.cookie,
          body: {
            layer: 'project_knowledge', category: 'decision', title: 'Owner context', content: 'owner only content',
            scope: { projectId }, approved: true, owner: 'attacker', actor: 'attacker',
          },
        });
        assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
        let json = await res.json();
        assert.equal(json.entry.owner, runtime.bootstrap.owner.id);
        assert.equal(json.entry.approvedBy, 'owner');
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/backups', {
          cookie: owner.cookie, body: { sources: ['settings'], passphrase: STRONG },
        });
        assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
        json = await res.json();
        assert.ok(json.backup.id);
        assert.ok(!JSON.stringify(json).includes(STRONG));

        // A different signed-in account fails closed everywhere, including
        // spoofed identity fields; nothing is created by the forged calls.
        for (const path of protectedGets) {
          const res2 = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res2.status, 403, `non-owner GET ${path}`);
          assert.equal((await res2.json()).code, 'authz/route-not-wired');
        }
        const forged = [
          ['/api/v1/v7/context/entries', { layer: 'project_knowledge', category: 'decision', title: 'Forged', content: 'forged', scope: { projectId }, approved: true, owner: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/context/retrieve', { scope: { projectId }, ownerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/backups', { sources: ['settings'], passphrase: STRONG, ownerId: runtime.bootstrap.owner.id }],
          ['/api/v1/v7/backups/security', { epochs: { access: 99 } }],
        ];
        for (const [path, body] of forged) {
          const res2 = await requestWithCookie(runtime.app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(res2.status, 403, `non-owner POST ${path}`);
          assert.equal((await res2.json()).code, 'authz/route-not-wired');
        }
        const after = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/context/entries', { cookie: owner.cookie })).json();
        assert.equal(after.entries.length, 1, 'forged non-owner create did not persist');
        const backupsAfter = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/backups', { cookie: owner.cookie })).json();
        assert.equal(backupsAfter.count, 1, 'forged non-owner backup did not persist');
        const securityAfter = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/backups/security', { cookie: owner.cookie })).json();
        assert.equal(securityAfter.security.epochs.access, 0, 'forged non-owner security update did not persist');
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 4. C4 — create/verify/list, weak/missing key, secret exclusion, safe
//    snapshot redaction, no passphrase at rest, tamper, restart, ledger gate
// ---------------------------------------------------------------------------

test('V7 C4 encrypted backup wiring: real profile files + redacted snapshot, weak/missing passphrase refused, no secret/passphrase persisted, tamper fail-closed, ledger epoch gate', async () => {
  const ctx = makeRuntime();
  let runtime2 = null;
  try {
    const { runtime, dir, dbPath, clock } = ctx;
    const { app, db, bootstrap } = runtime;
    writeFileSync(join(dir, 'brand.json'), '{"name":"Synthetic Brand v1"}');
    writeFileSync(join(dir, 'capture-settings.json'), '{"allowedOrigins":["http://127.0.0.1:4321"]}');
    mkdirSync(join(dir, 'attachments'), { recursive: true });
    writeFileSync(join(dir, 'attachments', 'notes.txt'), 'synthetic attachment notes');
    writeFileSync(join(dir, 'attachments', 'report.txt'), 'SYNTHETIC-REPORT-PLAINTEXT-CONTENT');
    writeFileSync(join(dir, 'attachments', 'ignore.log'), 'SYNTHETIC-IGNORED-LOG-LINE');
    writeFileSync(join(dir, 'attachments', '.env'), 'API_KEY=sk-envexcluded1234567890abcdefghij');
    writeFileSync(join(dir, 'attachments', 'credentials.json'), '{"token":"SYNTHETIC-CREDENTIAL-VALUE"}');
    db.prepare(`INSERT INTO pairing_tokens (id, user_id, token_hash, label, expires_at) VALUES (?,?,?,?,?)`)
      .run('pt_synthetic_w221', bootstrap.owner.id, 'SYNTHETIC-PAIRING-TOKEN-HASH-VALUE', 'synthetic', '2027-01-01T00:00:00.000Z');
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)`)
      .run('test.w221.snapshot.secret', JSON.stringify({ password: 'SYNTHETIC-INLINE-PASSWORD', token: 'SYNTHETIC-INLINE-TOKEN', keep: 'safe-value' }), iso(clock.now));

    let r = await request(app, 'GET', '/api/v1/v7/backups/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.backupCount, 0);
    assert.equal(r.body.schema, V7_BACKUP_STATE_SCHEMA);
    const bootDoc = JSON.parse(stateJson(db, V7_BACKUP_STATE_KEY));
    assert.equal(bootDoc.schema, V7_BACKUP_STATE_SCHEMA);
    assert.equal(bootDoc.version, 1);
    assert.match(bootDoc.digest, /^[a-f0-9]{64}$/);

    r = await request(app, 'GET', '/api/v1/v7/backups/sources');
    assert.equal(r.status, 200);
    const sourceMap = Object.fromEntries(r.body.sources.map((s) => [s.id, s]));
    for (const id of ['settings', 'attachments', 'previews', 'game-projects', 'safe-snapshot']) assert.ok(sourceMap[id], id);
    assert.equal(sourceMap.settings.available, true);
    assert.equal(sourceMap.attachments.fileCount, 5);

    // Unknown request source names are refused; no arbitrary filesystem path
    // is accepted for create/preview.
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['/etc/passwd'], passphrase: STRONG });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/backup/unknown-source');
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'], path: '/etc/passwd', passphrase: STRONG });
    assert.equal(r.status, 201, 'unknown body fields are ignored, never used as paths');
    assert.ok(r.body.backup.manifest.files.every((f) => f.path.startsWith('profile/settings/')));
    // Delete that extra backup via retention later? Keep; assertions below use ids.

    // Missing / weak passphrase refused (no value echoed).
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_WEAK_KEY');
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'], passphrase: 'short' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_WEAK_KEY');
    assert.ok(!JSON.stringify(r.body).includes('short'));

    // Create the real backup: passphrase from the request body (never stored).
    r = await request(app, 'POST', '/api/v1/v7/backups', {
      sources: ['settings', 'attachments', 'safe-snapshot'], passphrase: STRONG,
      excludeGlobs: ['*.log'], ownerId: 'attacker', actor: 'attacker',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 500));
    const backup = r.body.backup;
    const backupId = backup.id;
    assert.match(backup.archiveSha256, /^[a-f0-9]{64}$/);
    assert.equal(backup.sources.length, 3);
    const manifestPaths = backup.manifest.files.map((f) => f.path).sort();
    for (const expected of ['profile/settings/brand.json', 'profile/settings/capture-settings.json', 'profile/attachments/notes.txt', 'profile/attachments/report.txt', 'snapshot/safe-profile.json']) {
      assert.ok(manifestPaths.includes(expected), `manifest includes ${expected}`);
    }
    assert.ok(!manifestPaths.includes('profile/attachments/.env'));
    assert.ok(!manifestPaths.includes('profile/attachments/credentials.json'));
    assert.ok(!manifestPaths.includes('profile/attachments/ignore.log'));
    const excludedPaths = backup.manifest.excluded.map((e) => e.path);
    for (const p of ['profile/attachments/.env', 'profile/attachments/credentials.json', 'profile/attachments/ignore.log']) {
      assert.ok(excludedPaths.includes(p), `exclusion report includes ${p}`);
    }
    assert.ok(backup.manifest.excluded.some((e) => e.path === 'profile/attachments/.env' && e.reason === 'default-secret-denylist'));
    assert.ok(backup.manifest.excluded.some((e) => e.path === 'profile/attachments/ignore.log' && e.reason === 'explicit-exclusion'));
    // No content in any API response / state row / audit row.
    const responseText = JSON.stringify(r.body);
    for (const raw of [STRONG, 'SYNTHETIC-REPORT-PLAINTEXT-CONTENT', 'SYNTHETIC-CREDENTIAL-VALUE', 'sk-envexcluded']) {
      assert.ok(!responseText.includes(raw), `response must not contain ${raw}`);
    }
    const backupStateText = stateJson(db, V7_BACKUP_STATE_KEY);
    assert.ok(!backupStateText.includes(STRONG), 'passphrase is not persisted in state');
    for (const raw of ['SYNTHETIC-REPORT-PLAINTEXT-CONTENT', 'SYNTHETIC-CREDENTIAL-VALUE', 'SYNTHETIC-PAIRING-TOKEN-HASH-VALUE', 'SYNTHETIC-INLINE-PASSWORD', 'SYNTHETIC-INLINE-TOKEN']) {
      assert.ok(!backupStateText.includes(raw), `backup state must not contain ${raw}`);
    }
    for (const row of db.prepare('SELECT value_json FROM workforce_settings').all()) {
      assert.ok(!String(row.value_json).includes(STRONG), 'passphrase must not appear in any workforce_settings row');
    }

    // Archive bytes: encrypted (no plaintext, no passphrase); decryptable only
    // with the right key; excluded/credential material absent after decrypt.
    const archivePath = join(dir, V7_BACKUP_ARCHIVE_DIR, 'archives', backup.archiveFile);
    assert.ok(existsSync(archivePath));
    const archiveBytes = readFileSync(archivePath);
    for (const raw of [STRONG, 'SYNTHETIC-REPORT-PLAINTEXT-CONTENT', 'SYNTHETIC-CREDENTIAL-VALUE', 'API_KEY=sk-envexcluded', 'synthetic attachment notes']) {
      assert.ok(!archiveBytes.includes(Buffer.from(raw)), `archive is encrypted (no ${raw})`);
    }
    const decrypted = decryptEncryptedBackup(archiveBytes, STRONG);
    assert.ok(!decrypted.files.some((f) => f.path === 'profile/attachments/.env'));
    assert.ok(!decrypted.files.some((f) => f.path === 'profile/attachments/credentials.json'));
    const snapshotFile = decrypted.files.find((f) => f.path === 'snapshot/safe-profile.json');
    assert.ok(snapshotFile);
    const snapshot = JSON.parse(snapshotFile.bytes.toString('utf8'));
    assert.equal(snapshot.format, 'shall.v7.safeProfileSnapshot.v1');
    assert.ok(snapshot.excludedTables.includes('pairing_tokens'));
    assert.equal(snapshot.tables.pairing_tokens, undefined);
    assert.ok(snapshot.excludedColumns.some((c) => /token|secret/i.test(c.column)));
    const snapshotText = JSON.stringify(snapshot);
    for (const raw of ['SYNTHETIC-PAIRING-TOKEN-HASH-VALUE', 'SYNTHETIC-INLINE-PASSWORD', 'SYNTHETIC-INLINE-TOKEN']) {
      assert.ok(!snapshotText.includes(raw), `safe snapshot must not contain ${raw}`);
    }
    const secretRow = snapshot.tables.workforce_settings.find((row) => row.key === 'test.w221.snapshot.secret');
    assert.ok(secretRow, 'safe snapshot includes sanitized workforce_settings');
    assert.ok(!JSON.stringify(secretRow).includes('password'));
    assert.ok(!JSON.stringify(secretRow).includes('token'));
    assert.ok(JSON.stringify(secretRow).includes('safe-value'));

    // List/detail/status never expose bytes or the passphrase.
    r = await request(app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 2);
    assert.ok(r.body.backups.every((b) => b.id && b.manifest && !('archive' in b)));
    r = await request(app, 'GET', `/api/v1/v7/backups/${backupId}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.backup.id, backupId);
    assert.ok(!JSON.stringify(r.body).includes(STRONG));

    // Verify: wrong key / tamper fail closed; right key succeeds.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/verify`, { passphrase: OTHER });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_AUTH_FAILED');
    assert.ok(!JSON.stringify(r.body).includes(OTHER));
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/verify`, { passphrase: STRONG });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.body.verified.ok, true);
    assert.equal(r.body.verified.id, backupId);
    assert.ok(!JSON.stringify(r.body).includes(STRONG));

    const tampered = Buffer.from(archiveBytes);
    tampered[Math.floor(tampered.length / 2)] ^= 0xff;
    writeFileSync(archivePath, tampered);
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/verify`, { passphrase: STRONG });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/backup/archive-integrity-failed');
    writeFileSync(archivePath, archiveBytes);

    // Unknown id / traversal-like id cannot reach a filesystem path.
    r = await request(app, 'POST', '/api/v1/v7/backups/not-a-real-id/preview', { passphrase: STRONG });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'v7/backup/not-found');
    r = await request(app, 'POST', '/api/v1/v7/backups/..%2F..%2Fetc%2Fpasswd/preview', { passphrase: STRONG });
    assert.ok(r.status === 404 || r.status === 400);

    // Reopen with the env/option passphrase seam: backups persist across a
    // restart; the seam is used when the body omits a passphrase. The owner
    // security ledger drives the epoch gate (no security seam in this runtime).
    runtime.db.close();
    runtime2 = makeRuntime({ dir, dbPath, clock, v7BackupPassphrase: STRONG }).runtime;
    r = await request(runtime2.app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.status, 200);
    assert.equal(r.body.count, 2);
    r = await request(runtime2.app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(r.body.backup.id);
    const seamBackupId = r.body.backup.id;
    r = await request(runtime2.app, 'POST', '/api/v1/v7/backups/security', { epochs: { access: 1 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.security.epochs.access, 1);
    assert.equal(r.body.source, 'persisted-ledger');
    r = await request(runtime2.app, 'POST', `/api/v1/v7/backups/${seamBackupId}/preview`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.preview.ok, false);
    assert.ok(r.body.preview.issues.some((i) => i.code === 'ERR_BACKUP_EPOCH_STALE'));
    assert.equal(r.body.preview.checks.security, 'blocked');
    // A fresh backup taken after the epoch advance passes preview again.
    r = await request(runtime2.app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201);
    const freshId = r.body.backup.id;
    r = await request(runtime2.app, 'POST', `/api/v1/v7/backups/${freshId}/preview`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.preview.ok, true, JSON.stringify(r.body.preview.issues));
    // Old backup still blocked.
    r = await request(runtime2.app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, { passphrase: STRONG });
    assert.equal(r.body.preview.ok, false);
    assert.ok(r.body.preview.issues.some((i) => i.code === 'ERR_BACKUP_EPOCH_STALE'));
  } finally {
    try { runtime2?.db?.close(); } catch { /* closed */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. C4 — preview / stage / selective commit, current newer edits preserved,
//    explicit replace, stale staging, live confirm, virtual snapshot refusal
// ---------------------------------------------------------------------------

test('V7 C4 staged restore: preview, staged restore dir, selective commit, newer edits preserved, explicit replace + preserved bytes, stale staging, live requires confirm, snapshot stays virtual', async () => {
  const ctx = makeRuntime({ v7BackupPassphrase: STRONG });
  try {
    const { runtime, dir } = ctx;
    const { app } = runtime;
    const attachments = join(dir, 'attachments');
    mkdirSync(join(attachments, 'deep'), { recursive: true });
    writeFileSync(join(dir, 'brand.json'), '{"brand":"v1-backup"}');
    writeFileSync(join(dir, 'capture-settings.json'), '{"capture":"v1"}');
    writeFileSync(join(attachments, 'keep.txt'), 'K1');
    writeFileSync(join(attachments, 'only-backup.txt'), 'O1');
    writeFileSync(join(attachments, 'to-replace.txt'), 'R1');
    writeFileSync(join(attachments, 'deep', 'inner.txt'), 'I1');

    let r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings', 'attachments'] });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 400));
    const backupId = r.body.backup.id;

    // Newer live edits after the backup.
    writeNewer(join(dir, 'brand.json'), '{"brand":"v2-current-newer"}');
    writeNewer(join(attachments, 'to-replace.txt'), 'R2-current');
    rmSync(join(attachments, 'only-backup.txt'));
    writeNewer(join(attachments, 'new-current-only.txt'), 'N2');

    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    let preview = r.body.preview;
    assert.equal(preview.ok, true, JSON.stringify(preview.issues));
    assert.equal(preview.checks.integrity, 'verified');
    assert.equal(preview.checks.account, 'ok');
    assert.equal(preview.checks.schema, 'ok');
    assert.equal(preview.checks.security, 'ok');
    const actionOf = (p, path) => p.actions.find((a) => a.path === path);
    assert.equal(actionOf(preview, 'profile/settings/brand.json').action, 'keep-current');
    assert.equal(actionOf(preview, 'profile/settings/brand.json').reason, 'current-newer');
    assert.equal(actionOf(preview, 'profile/settings/brand.json').requiresConfirmation, true);
    assert.equal(actionOf(preview, 'profile/attachments/to-replace.txt').action, 'keep-current');
    assert.equal(actionOf(preview, 'profile/attachments/only-backup.txt').action, 'add');
    assert.equal(actionOf(preview, 'profile/attachments/keep.txt').action, 'unchanged');
    assert.equal(actionOf(preview, 'profile/attachments/deep/inner.txt').action, 'unchanged');
    assert.equal(preview.summary.keepCurrent, 2);
    assert.equal(preview.summary.add, 1);
    assert.equal(preview.summary.replace, 0);
    assert.ok(!JSON.stringify(preview).includes('O1'));

    // Stage: plan + files under the controlled staging path, no live mutation.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    const stagingId = r.body.staging.stagingId;
    assert.match(stagingId, /^stg_[a-f0-9]{20}$/);
    assert.equal(r.body.staging.stagedFileCount, 1);
    assert.equal(r.body.staging.runtimeInactive, true);
    assert.equal(r.body.staging.requiresReconciliation, true);
    const stagingDir = join(dir, V7_BACKUP_STAGING_DIR, stagingId);
    assert.ok(existsSync(join(stagingDir, 'staging.json')));
    assert.equal(readFileSync(join(stagingDir, 'files', 'profile', 'attachments', 'only-backup.txt'), 'utf8'), 'O1');
    const stagingDoc = JSON.parse(readFileSync(join(stagingDir, 'staging.json'), 'utf8'));
    assert.equal(stagingDoc.schema, 'shall.v7Backup.staging.v1');
    assert.equal(stagingDoc.archiveId, backupId);
    assert.ok(!JSON.stringify(r.body).includes('O1'));
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v2-current-newer"}');

    // Commit to the default controlled restore directory (never live by default).
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${stagingId}/commit`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    assert.equal(r.body.committed, true);
    assert.equal(r.body.target, 'restore-dir');
    assert.deepEqual(r.body.restoredPaths, ['profile/attachments/only-backup.txt']);
    assert.ok(r.body.keptCurrentPaths.includes('profile/settings/brand.json'));
    assert.ok(r.body.keptCurrentPaths.includes('profile/attachments/to-replace.txt'));
    const restoreDir = join(dir, V7_BACKUP_RESTORE_DIR, stagingId);
    assert.equal(r.body.restoreDir, `${V7_BACKUP_RESTORE_DIR}/${stagingId}`);
    assert.equal(readFileSync(join(restoreDir, 'files', 'profile', 'attachments', 'only-backup.txt'), 'utf8'), 'O1');
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v2-current-newer"}', 'default commit leaves live files untouched');
    assert.equal(readFileSync(join(attachments, 'new-current-only.txt'), 'utf8'), 'N2');

    // Staging goes stale if a live file changes before commit.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {});
    assert.equal(r.status, 200);
    const staleStagingId = r.body.staging.stagingId;
    writeNewer(join(dir, 'brand.json'), '{"brand":"v3-after-stage"}');
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${staleStagingId}/commit`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ERR_BACKUP_STAGING_STALE');
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v3-after-stage"}');

    // Selective restore + explicit replace: current newer brand is replaced in
    // the restore target with the backup copy, preserved bytes kept for rollback.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(r.status, 200);
    preview = r.body.preview;
    assert.equal(preview.ok, true);
    assert.equal(actionOf(preview, 'profile/settings/brand.json').action, 'replace');
    assert.equal(actionOf(preview, 'profile/settings/brand.json').reason, 'current-newer-explicitly-overwritten');
    assert.equal(preview.summary.notSelected > 0, true);
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const replaceStagingId = r.body.staging.stagingId;
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${replaceStagingId}/commit`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    assert.deepEqual(r.body.restoredPaths, ['profile/settings/brand.json']);
    assert.equal(readFileSync(join(dir, V7_BACKUP_RESTORE_DIR, replaceStagingId, 'files', 'profile', 'settings', 'brand.json'), 'utf8'), '{"brand":"v1-backup"}');
    const preservedRel = join(V7_BACKUP_RESTORE_DIR, replaceStagingId, 'preserved', 'profile', 'settings', 'brand.json');
    assert.equal(readFileSync(join(dir, preservedRel), 'utf8'), '{"brand":"v3-after-stage"}');
    assert.ok(r.body.preservedFiles.some((f) => f.path === 'profile/settings/brand.json' && f.sha256));
    assert.ok(!JSON.stringify(r.body).includes('v3-after-stage'), 'preserved content is not returned in the response');
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v3-after-stage"}', 'restore-dir target keeps the live file');

    // Live target requires explicit confirm; without it nothing changes.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(r.status, 200);
    const liveStagingId = r.body.staging.stagingId;
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${liveStagingId}/commit`, { target: 'live' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/backup/confirm-required');
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v3-after-stage"}');
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${liveStagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    assert.deepEqual(r.body.liveAppliedPaths, ['profile/settings/brand.json']);
    assert.equal(readFileSync(join(dir, 'brand.json'), 'utf8'), '{"brand":"v1-backup"}');
    assert.equal(readFileSync(join(dir, V7_BACKUP_RESTORE_DIR, liveStagingId, 'preserved', 'profile', 'settings', 'brand.json'), 'utf8'), '{"brand":"v3-after-stage"}');
    // A committed staging cannot be committed twice.
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${liveStagingId}/commit`, { target: 'restore-dir' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/backup/staging-already-committed');

    // Selection/replace validation errors are fail-closed.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, { selection: ['profile/not-in-archive.txt'] });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ERR_BACKUP_SELECTION_UNKNOWN');
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {
      selection: ['profile/attachments/keep.txt'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_INVALID_INPUT');
    // Staging ids are validated (no traversal to arbitrary dirs).
    assert.throws(
      () => runtime.v7ContextBackup.backups.commit('../../etc/passwd', {}),
      (error) => error?.code === 'v7/backup/staging-not-found' && error?.status === 404,
    );

    // Virtual snapshot entries can be staged/committed to the restore dir but
    // are refused for a live commit (even with confirm:true).
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['safe-snapshot'] });
    assert.equal(r.status, 201);
    const snapshotBackupId = r.body.backup.id;
    r = await request(app, 'POST', `/api/v1/v7/backups/${snapshotBackupId}/stage`, {});
    assert.equal(r.status, 200);
    const snapshotStagingId = r.body.staging.stagingId;
    assert.deepEqual(r.body.staging.files.map((f) => f.path), ['snapshot/safe-profile.json']);
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${snapshotStagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/backup/virtual-file-not-live');
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${snapshotStagingId}/commit`, {});
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.restoredPaths, ['snapshot/safe-profile.json']);
    const restoredSnapshot = JSON.parse(readFileSync(join(dir, V7_BACKUP_RESTORE_DIR, snapshotStagingId, 'files', 'snapshot', 'safe-profile.json'), 'utf8'));
    assert.equal(restoredSnapshot.format, 'shall.v7.safeProfileSnapshot.v1');

    // Discard removes staging metadata + directory.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, { selection: ['profile/attachments/keep.txt'] });
    assert.equal(r.status, 200);
    const discardId = r.body.staging.stagingId;
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${discardId}/discard`);
    assert.equal(r.status, 200);
    assert.equal(r.body.discarded, true);
    assert.ok(!existsSync(join(dir, V7_BACKUP_STAGING_DIR, discardId)));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. C4 — injected security metadata gates (epochs, revocations, real revoked
//    device) + retention plan/apply
// ---------------------------------------------------------------------------

test('V7 C4 security gates + retention: injected epochs/revocations block preview/stage/commit, revoked device gates, plan/apply retention', async () => {
  const security = {
    epochs: { access: 1, device: 1, publication: 1 },
    revoked: [{ id: 'rev-1', subject: 'subject-1' }],
    published: [],
  };
  const ctx = makeRuntime({ v7BackupPassphrase: STRONG, v7BackupSecurity: () => security });
  try {
    const { runtime, dir, clock } = ctx;
    const { app, db, bootstrap } = runtime;
    writeFileSync(join(dir, 'brand.json'), '{"name":"Security synthetic brand"}');

    let r = await request(app, 'GET', '/api/v1/v7/backups/security');
    assert.equal(r.status, 200);
    assert.equal(r.body.source, 'injected-seam');
    assert.equal(r.body.security.epochs.publication, 1);
    assert.deepEqual(r.body.security.revoked.map((x) => x.id), ['rev-1']);

    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const backupId = r.body.backup.id;
    assert.equal(r.body.backup.manifest.security.epochs.publication, 1);

    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.preview.ok, true, JSON.stringify(r.body.preview.issues));
    assert.equal(r.body.preview.checks.security, 'ok');

    // Stage while security is current, then advance the publication epoch:
    // preview reports the issue, stage throws, and the existing staging can no
    // longer commit.
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {});
    assert.equal(r.status, 200);
    const stagingId = r.body.staging.stagingId;
    security.epochs.publication = 2;
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.preview.ok, false);
    assert.ok(r.body.preview.issues.some((i) => i.code === 'ERR_BACKUP_EPOCH_STALE'));
    assert.equal(r.body.preview.checks.security, 'blocked');
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/stage`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ERR_BACKUP_EPOCH_STALE');
    r = await request(app, 'POST', `/api/v1/v7/backups/staging/${stagingId}/commit`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ERR_BACKUP_EPOCH_STALE');
    assert.ok(!existsSync(join(dir, V7_BACKUP_RESTORE_DIR, stagingId)));

    // Reset epoch, add an unknown revocation -> gate blocks again.
    security.epochs.publication = 1;
    security.revoked.push({ id: 'rev-2', subject: 'subject-2' });
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.body.preview.ok, false);
    assert.ok(r.body.preview.issues.some((i) => i.code === 'ERR_BACKUP_REVOCATION_STALE'));
    security.revoked.pop();
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.body.preview.ok, true, JSON.stringify(r.body.preview.issues));

    // Real durable revocation evidence: a revoked device row makes a backup
    // taken before the revocation non-restorable.
    db.prepare(`INSERT INTO devices (id, user_id, name, state, revoked_at) VALUES (?,?,?,?,?)`)
      .run('dev_w221_revoked', bootstrap.owner.id, 'Synthetic revoked device', 'revoked', iso(clock.now));
    r = await request(app, 'POST', `/api/v1/v7/backups/${backupId}/preview`, {});
    assert.equal(r.body.preview.ok, false);
    const deviceIssue = r.body.preview.issues.find((i) => i.code === 'ERR_BACKUP_REVOCATION_STALE');
    assert.ok(deviceIssue, 'revoked device produces REVOCATION_STALE');
    assert.equal(deviceIssue.details.revocationId, 'device:dev_w221_revoked');
    r = await request(app, 'GET', '/api/v1/v7/backups/security');
    assert.ok(r.body.security.revoked.some((x) => x.id === 'device:dev_w221_revoked'));
    // A backup taken after the revocation knows the revocation and is restorable.
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201);
    const afterRevocationId = r.body.backup.id;
    r = await request(app, 'POST', `/api/v1/v7/backups/${afterRevocationId}/preview`, {});
    assert.equal(r.body.preview.ok, true, JSON.stringify(r.body.preview.issues));

    // Retroactive ledger updates are refused for malformed security metadata.
    r = await request(app, 'POST', '/api/v1/v7/backups/security', { epochs: { bogus: 1 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_INVALID_INPUT');

    // Retention plane over the three stored backups (clock advanced between
    // creation so the ordering is deterministic).
    clock.now = BASE + 2 * 24 * 60 * 60 * 1000;
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201);
    const newestId = r.body.backup.id;
    clock.now = BASE + 4 * 24 * 60 * 60 * 1000;
    r = await request(app, 'POST', '/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(r.status, 201);
    const newest2Id = r.body.backup.id;

    r = await request(app, 'POST', '/api/v1/v7/backups/retention/plan', { keepLast: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.plan.keptIds, [newest2Id]);
    assert.ok(r.body.plan.removedIds.includes(backupId));
    assert.ok(r.body.plan.removedIds.includes(newestId));
    r = await request(app, 'POST', '/api/v1/v7/backups/retention/plan', {});
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'v7/backup/invalid-retention');
    r = await request(app, 'POST', '/api/v1/v7/backups/retention/plan', { keepLast: 1, evil: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ERR_BACKUP_INVALID_INPUT');

    r = await request(app, 'POST', '/api/v1/v7/backups/retention/apply', { keepLast: 1 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'v7/backup/confirm-required');
    r = await request(app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.body.count, 4);

    const oldestArchive = join(dir, V7_BACKUP_ARCHIVE_DIR, 'archives', `${backupId}.shallenc`);
    assert.ok(existsSync(oldestArchive));
    r = await request(app, 'POST', '/api/v1/v7/backups/retention/apply', { keepLast: 1, confirm: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.applied, true);
    assert.deepEqual(r.body.keptIds, [newest2Id]);
    assert.ok(r.body.removedIds.includes(backupId));
    assert.ok(!existsSync(oldestArchive), 'removed archive file is deleted');
    assert.ok(existsSync(join(dir, V7_BACKUP_ARCHIVE_DIR, 'archives', `${newest2Id}.shallenc`)));
    r = await request(app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.body.count, 1);
    assert.equal(r.body.backups[0].id, newest2Id);
    r = await request(app, 'GET', '/api/v1/v7/backups/status');
    assert.equal(r.body.backupCount, 1);

    // Last backup still previews cleanly after retention (security metadata
    // from the create time is intact and equal to current).
    r = await request(app, 'POST', `/api/v1/v7/backups/${newest2Id}/preview`, {});
    assert.equal(r.body.preview.ok, true, JSON.stringify(r.body.preview.issues));
  } finally { closeRuntime(ctx); }
});
