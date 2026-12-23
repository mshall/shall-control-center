// V7.1 P1-08 / SW-446 / R05 — INDEPENDENT validation of the WIRED owner-only
// Context Quality route (GET /api/v1/v7/context/quality).
//
// This file is intentionally independent of w438's route-wiring test and
// w429's handler test. It boots its own real runtime: a temp SQLite FILE
// through all migrations, a temp dataDir, the gated loopback test IdP with a
// verified instance owner and a real signed-in non-owner OBSERVER account.
// Context entries are created only through the real HTTP routes and a prompt
// requirement is created through the real prompt-requirements route. It then
// calls the real createApp route (HTTP, in-process app.request).
//
// No source file is modified. No provider/model, external network, browser,
// real owner data or secret is used; the only socket is the loopback test IdP.
// Every identity/secret value is synthetic and renamed per worker.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  CONTEXT_QUALITY_SCHEMA,
} from '../../../packages/shall-product/src/contextQuality.js';
import { contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import {
  assessContextQualityFromSqlite,
  buildContextQualityBundle,
  loadPersistedContextState,
} from '../src/contextQualityAdapter.js';
import { promptCurrentRequirements } from '../src/contextPrompt.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ROUTE_ERROR_CODES,
  CONTEXT_QUALITY_ROUTE_LIMITATIONS,
  CONTEXT_QUALITY_ROUTE_PATH,
  CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,
  CONTEXT_QUALITY_ROUTE_VERSION,
} from '../src/contextQualityRoute.js';
import { createV7ContextQualityReader } from '../src/v7ContextQualityWiring.js';
import {
  CONTEXT_QUALITY_REQUIREMENT_SOURCE,
  loadContextQualityRequirements,
} from '../src/contextQualityRequirements.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Synthetic sentinels: none of these may ever appear in a response or artifact.
const SENTINEL = 'W446_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED';
const SENTINEL_TITLE = 'W446_SENTINEL_RAW_CONTEXT_TITLE_MUST_NOT_BE_ECHOED';
const REQUIREMENT_TEXT = 'W446_SENTINEL_REQUIREMENT_WORDING_MUST_NOT_BE_ECHOED';
const PRIVATE_EMAIL = 'w446-private-owner@example.invalid';
const PRIVATE_NAME = 'W446 PRIVATE OWNER NAME';
const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W446';
const ATTACK_WORKSPACE = 'ATTACKER_WORKSPACE_ID_W446';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W446/private.db';
const ATTACK_REQUIREMENT = 'ATTACKER_REQUIREMENT_W446';

const CLIENT_ID = '1234567890-w446test.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts (never a real secret).
const CLIENT_SECRET = ['w446', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4461', email: PRIVATE_EMAIL, email_verified: true,
  name: PRIVATE_NAME, picture: 'https://example.invalid/w446-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-observer-4462', email: 'w446-observer@example.invalid', email_verified: true,
  name: 'W446 Observer', picture: 'https://example.invalid/w446-observer.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});
const OBSERVER_USER_ID = 'u_w446_observer';
const OBSERVER_ORG_ID = 'o_w446_observer';
const OBSERVER_WORKSPACE_ID = 'w_w446_observer';

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}`, token: session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w446-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w446-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w446-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (or ':memory:'), temp dataDir,
 * autoStartScheduler:false, the gated loopback IdP, a verified owner session
 * and (optionally) a real signed-in OBSERVER account in the same tenant.
 *
 * The observer account is linked while it is still a legacy org_owner (the
 * identity-link flow requires an active legacy org owner), then downgraded to
 * the documented read-only `observer` role in BOTH the legacy and normalized
 * membership tables before it signs in. Its `/api/v1/auth/me` therefore shows
 * `principal.roles=['observer']`, `isInstanceOwner:false`.
 */
async function withRuntime(run, { observer = false, dbPath = null } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w446-p108-'));
    const clock = { now: NOW };
    const runtimeDbPath = dbPath ?? join(dir, 'runtime.sqlite');
    runtime = createApp({
      dbPath: runtimeDbPath, dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let observerSession = null;
    if (observer) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w446_observer', ?, 'W446 Observer Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, 'W446 Observer', 'org_owner', 'active')")
        .run(OBSERVER_USER_ID, ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w446_observer', ?, 'org_owner')")
        .run(OBSERVER_USER_ID);
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w446_observer', 'o_w446_observer', 'W446 Observer Workspace')")
        .run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: OBSERVER_USER_ID });
      // Downgrade to a real read-only observer after identity linking (the link
      // flow requires a legacy org_owner). Update legacy + normalized roles.
      db.prepare("UPDATE users SET role = 'observer' WHERE id = ?").run(OBSERVER_USER_ID);
      db.prepare("UPDATE org_members SET org_role = 'observer' WHERE user_id = ?").run(OBSERVER_USER_ID);
      const account = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(OBSERVER_USER_ID);
      const memberships = db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(account.id);
      for (const membership of memberships) {
        db.prepare("UPDATE shall_account_membership_roles SET role = 'observer' WHERE membership_id = ?")
          .run(membership.id);
      }
      observerSession = await signIn(app, { params: { test_user: '1' } });
    }

    const ownerApi = clientFor(app, owner.cookie);
    const observerApi = observerSession ? clientFor(app, observerSession.cookie) : null;
    const anonymousApi = clientFor(app, null);
    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      dbPath: runtimeDbPath, owner, ownerApi, observerSession, observerApi, anonymousApi,
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

function ok(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300,
    `${label}: expected 2xx, got ${response.status} ${String(response.text).slice(0, 700)}`);
  return response.body;
}

async function appRequest(app, method, path, body, cookie) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

function stateRow(runtime) {
  const row = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
    .get(V7_CONTEXT_STATE_KEY);
  return row ? { valueJson: row.value_json, updatedAt: row.updated_at } : null;
}

function workforceSnapshot(runtime) {
  return runtime.db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

/** Whole-table row fingerprint (every table, every column). */
function tableSnapshot(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    const normalized = rows.map((row) => JSON.stringify(row)).sort();
    out[name] = { rows: rows.length, digest: sha256(normalized.join('\n')) };
  }
  return out;
}

/** Account-session rows minus the auth gate's documented idle heartbeat columns. */
function sessionRowsWithoutHeartbeat(db) {
  return db.prepare('SELECT * FROM shall_account_sessions ORDER BY id').all().map((row) => {
    const copy = { ...row };
    delete copy.last_seen_at;
    delete copy.idle_expires_at;
    return JSON.stringify(copy);
  }).sort();
}

async function seedContext(runtime, owner, clock) {
  const { app, bootstrap } = runtime;
  const project = ok(await appRequest(app, 'POST', '/api/v1/projects', {
    workspaceId: bootstrap.workspaceId, name: 'W446 synthetic context quality project',
  }, owner.cookie), 'create project').project;
  const create = async (id, over) => {
    const body = {
      id, layer: 'project_knowledge', category: 'decision', scope: { projectId: project.id },
      approved: true, pinned: false, ...over,
    };
    const result = ok(await appRequest(app, 'POST', '/api/v1/v7/context/entries', body, owner.cookie),
      `create context entry ${id}`);
    assert.equal(result.entry.id, id);
  };
  await create('ctx-outdated', {
    topic: 'outdated-topic', title: `${SENTINEL_TITLE}_OUTDATED`, content: `${SENTINEL}_OUTDATED_BODY`,
    reviewAt: iso(clock.now - 2 * DAY), reviewIntervalDays: 30,
  });
  await create('ctx-missing-topic', {
    title: 'W446 missing topic title', content: 'W446 missing topic body',
  });
  // A memory on topic R1 that differs from the real prompt requirement below.
  await create('ctx-r1-memory', {
    topic: 'R1', title: `${SENTINEL_TITLE}_R1`, content: `${SENTINEL}_R1_MEMORY_CONFLICT`,
  });
  return project;
}

/**
 * Create a real prompt run through POST /api/v1/prompts and a real prompt
 * requirement through POST /api/v1/prompts/:id/requirements, then derive the
 * server-authoritative current requirement with promptCurrentRequirements.
 * Returns { project, prompt, requirement, current }.
 */
async function seedRequirement(runtime, owner, clock, project) {
  const { app, db } = runtime;
  const prompt = ok(await appRequest(app, 'POST', '/api/v1/prompts', {
    projectId: project.id, promptText: 'W446 current requirement validation', mode: 'plan',
  }, owner.cookie), 'create prompt');
  assert.equal(typeof prompt.id, 'string');
  const added = await appRequest(app, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
    projectId: project.id, requirements: [{ key: 'R1', wording: REQUIREMENT_TEXT }],
  }, owner.cookie);
  assert.equal(added.status, 201, `add requirement failed: ${added.text.slice(0, 500)}`);
  assert.equal(added.body.requirements.length, 1);
  const current = promptCurrentRequirements(db, {
    promptRunId: prompt.id, projectId: project.id, nowIso: iso(clock.now), authorized: true,
  });
  assert.equal(current.length, 1);
  assert.equal(current[0].authorized, true);
  assert.equal(current[0].topic, 'R1');
  assert.equal(current[0].text, REQUIREMENT_TEXT);
  return { prompt, requirement: added.body.requirements[0], current };
}

// ===========================================================================
// T1 — owner GET 200: real entries + real requirement, real adapter bundle,
// persisted owner-initiated project-scoped requirement observation, no leak,
// no write, deterministic repeats.
// ===========================================================================
test('W446 owner GET 200 matches the real adapter report/provenance/correction hints for real HTTP state; the real prompt requirement IS observed (project-scoped, contentHash only); no leak; no state write; concurrent GETs deterministic', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath, dir }) => {
    const project = await seedContext(runtime, owner, clock);
    const { current } = await seedRequirement(runtime, owner, clock, project);
    assert.equal(current.length, 1);

    const beforeRow = stateRow(runtime);
    const beforeWorkforce = workforceSnapshot(runtime);
    assert.ok(beforeRow, 'real persisted v7.context.state.v1 row exists');

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 500)}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-type')?.includes('application/json'));
    const body = res.body;
    assert.deepEqual(Object.keys(body).sort(), [
      'actor', 'adapter', 'autoApply', 'correctionRoutes', 'limitations', 'provenance',
      'readOnly', 'report', 'route', 'schema', 'version',
    ]);
    assert.equal(body.schema, CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA);
    assert.equal(body.version, CONTEXT_QUALITY_ROUTE_VERSION);
    assert.deepEqual(body.route, { method: 'GET', path: CONTEXT_QUALITY_ROUTE_PATH });
    assert.equal(body.readOnly, true);
    assert.equal(body.autoApply, false);
    assert.deepEqual(body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.equal(body.actor.source, 'verified_session');
    assert.equal(body.actor.userId, runtime.bootstrap.owner.id);
    assert.ok(typeof body.actor.accountId === 'string' && body.actor.accountId.length > 0);
    assert.equal(body.adapter.schema, 'shall.contextQualityAdapter.v1');
    assert.equal(body.adapter.version, 1);
    assert.equal(body.report.schema, CONTEXT_QUALITY_SCHEMA);
    assert.equal(body.report.readOnly, true);
    assert.equal(body.report.autoApply, false);
    assert.equal(body.provenance.schema, 'shall.contextQualityAdapter.provenance.v1');
    assert.equal(body.provenance.state.digestVerified, true);
    assert.equal(typeof body.report.digest, 'string');

    // The exact adapter bundle the wired closure composes from the persisted
    // context state plus its persisted requirement observation.
    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 1);
    const direct = assessContextQualityFromSqlite(dbPath, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(body.report, direct.report);
    assert.deepEqual(body.provenance, direct.provenance);
    assert.deepEqual(body.correctionRoutes, direct.correctionRoutes);
    assert.equal(body.report.assessedAt, new Date(clock.now).toISOString());

    // Real seeded entries produce real corrections and route hints.
    assert.ok(body.report.corrections.length >= 2);
    assert.equal(body.correctionRoutes.length, body.report.corrections.length);
    const reasons = new Set(body.correctionRoutes.map((hint) => hint.reason));
    assert.ok(reasons.has('review_overdue'), 'outdated real entry yields review_overdue');
    assert.ok(reasons.has('missing_topic'), 'missing-topic real entry yields missing_topic');
    assert.ok(body.correctionRoutes.some((hint) => hint.action === 'review' && hint.reason === 'review_overdue'));
    assert.ok(body.correctionRoutes.some((hint) => hint.action === 'edit' && hint.reason === 'missing_topic'));
    for (let i = 0; i < body.correctionRoutes.length; i += 1) {
      const hint = body.correctionRoutes[i];
      assert.equal(hint.schema, 'shall.contextQualityAdapter.routeHint.v1');
      assert.equal(hint.correctionId, body.report.corrections[i].correctionId);
      assert.equal(hint.action, body.report.corrections[i].action);
      assert.equal(hint.requiresOwnerAction, true);
      assert.equal(hint.autoApply, false);
      assert.equal(typeof hint.path === 'string' || hint.path === null, true);
    }

    // SW-566-F1 fixed by SW-569 — the real requirement created through the
    // real prompt route is observed from prompt_requirements, scoped to its
    // persisted project, and its contentHash (never wording) is assessed.
    assert.equal(body.report.currentRequirements.length, 1);
    assert.equal(body.report.currentRequirements[0].id, current[0].id);
    assert.deepEqual(body.report.currentRequirements[0].scope, { projectId: project.id });
    assert.equal(body.report.currentRequirements[0].source.ref, `prompt_requirement:${current[0].id}`);
    assert.equal('text' in body.report.currentRequirements[0], false, 'requirement wording is never returned');
    assert.deepEqual(body.report.ignoredRequirements, []);
    assert.equal(body.provenance.requirements.total, 1);
    assert.equal(body.provenance.requirements.observed, true);
    assert.equal(body.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(body.report.contradictions.length, 1);
    assert.equal(body.report.contradictions[0].kind, 'current_requirement_overrides_memory');
    assert.equal(body.report.contradictions[0].winnerId, current[0].id);
    assert.ok(body.report.corrections.some((item) =>
      item.reason === 'overridden_by_current_requirement' && item.entryId === 'ctx-r1-memory'));

    // No raw context text, requirement wording, attack values, private owner
    // identifiers, IdP secret or temp path ever leaves the route.
    for (const marker of [
      SENTINEL, SENTINEL_TITLE, REQUIREMENT_TEXT, ATTACK_REQUIREMENT,
      ATTACK_OWNER, ATTACK_WORKSPACE, ATTACK_PATH,
      PRIVATE_EMAIL, PRIVATE_NAME, CLIENT_SECRET, CLIENT_ID, dir, dbPath,
    ]) {
      assert.equal(res.text.includes(marker), false, `response must not contain ${marker}`);
    }
    assert.equal(res.body.report.entries, undefined);

    // Read-only: state row + every workforce_settings row unchanged.
    assert.deepEqual(stateRow(runtime), beforeRow, 'context state row bytes/updated_at must not change');
    assert.deepEqual(workforceSnapshot(runtime), beforeWorkforce, 'no settings row was added or changed');

    // Four concurrent owner GETs are deterministic and isolated; state stays unchanged.
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH)));
    for (const one of concurrent) {
      assert.equal(one.status, 200, one.text.slice(0, 300));
      assert.deepEqual(one.body.report, body.report);
      assert.deepEqual(one.body.provenance, body.provenance);
      assert.deepEqual(one.body.correctionRoutes, body.correctionRoutes);
      assert.deepEqual(one.body.actor, body.actor);
    }
    assert.deepEqual(stateRow(runtime), beforeRow, 'concurrent GETs write nothing');
    assert.deepEqual(workforceSnapshot(runtime), beforeWorkforce);
  }, { observer: true });
});

// ===========================================================================
// T2 — real auth matrix: signed-out 401, real signed-in observer 403, owner 200
// ===========================================================================
test('W446 auth matrix: real signed-in observer (principal.roles=[observer], isInstanceOwner false) gets 403 authz/route-not-wired for GET and POST; signed-out 401 auth/not-signed-in; owner 200; no state write', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, observerApi, anonymousApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);

    // Prove the non-owner is a REAL signed-in observer, not an anonymous or
    // unlinked account: /auth/me resolves the session from the DB.
    const me = await observerApi.get('/api/v1/auth/me');
    assert.equal(me.status, 200, me.text.slice(0, 300));
    assert.equal(me.body.signedIn, true);
    assert.equal(me.body.isInstanceOwner, false);
    assert.equal(me.body.principal.userId, OBSERVER_USER_ID);
    assert.ok(Array.isArray(me.body.principal.roles));
    assert.ok(me.body.principal.roles.includes('observer'), `roles: ${JSON.stringify(me.body.principal.roles)}`);
    const ownerMe = await ownerApi.get('/api/v1/auth/me');
    assert.equal(ownerMe.status, 200);
    assert.equal(ownerMe.body.isInstanceOwner, true);

    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired);
    assert.equal(anon.headers.get('cache-control'), 'no-store');
    assert.equal(anon.body.report, undefined);
    assert.equal(anon.body.provenance, undefined);
    assert.equal(anon.body.correctionRoutes, undefined);
    assert.equal(anon.text.includes('corrections'), false);

    const denied = await observerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(denied.status, 403, denied.text.slice(0, 300));
    assert.equal(denied.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
    assert.equal(denied.body.code, 'authz/route-not-wired');
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.equal(denied.body.report, undefined);
    assert.equal(denied.body.provenance, undefined);
    assert.equal(denied.text.includes('corrections'), false);

    // The central gate denies before the handler's method check.
    const anonPost = await anonymousApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(anonPost.status, 401);
    const deniedPost = await observerApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(deniedPost.status, 403);
    assert.equal(deniedPost.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
    assert.equal(deniedPost.body.report, undefined);

    // A forged / unknown session cookie is rejected by the central gate as a
    // 401 (observed code `session/invalid`, distinct from an absent cookie's
    // `auth/not-signed-in`); it never gets a report.
    const forged = await clientFor(runtime.app, 'shall_web_session=w446-not-a-real-session-token')
      .get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(forged.status, 401);
    assert.equal(forged.body.code, 'session/invalid');
    assert.equal(forged.body.report, undefined);

    assert.deepEqual(stateRow(runtime), before, 'rejected callers write nothing');

    const allowed = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(allowed.status, 200, allowed.text.slice(0, 300));
    assert.ok(allowed.body.report);
    assert.deepEqual(stateRow(runtime), before, 'owner quality read writes nothing');
  }, { observer: true });
});

// ===========================================================================
// T3 — GET-only: owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD -> 405 + Allow: GET
// ===========================================================================
test('W446 GET-only: owner POST/PUT/PATCH/DELETE/OPTIONS/HEAD -> 405 method_not_allowed + Allow: GET, no report, no echo, no write; GET after is unchanged', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);
    const plain = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(plain.status, 200);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, CONTEXT_QUALITY_ROUTE_PATH, {
        databasePath: ATTACK_PATH, ownerId: ATTACK_OWNER, workspaceId: ATTACK_WORKSPACE,
        currentRequirements: [{ id: ATTACK_REQUIREMENT, text: ATTACK_REQUIREMENT, authorized: true }],
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.body.code, 'context_quality_route/method_not_allowed');
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
      assert.equal(res.body.report, undefined);
      assert.equal(res.body.provenance, undefined);
      assert.equal(res.body.correctionRoutes, undefined);
      for (const marker of [ATTACK_PATH, ATTACK_OWNER, ATTACK_WORKSPACE, ATTACK_REQUIREMENT, SENTINEL]) {
        assert.equal(res.text.includes(marker), false, `${method} response must not echo ${marker}`);
      }
    }
    const head = await ownerApi.call('HEAD', CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(head.status, 405, 'HEAD is not an allowed method');
    assert.equal(head.headers.get('allow'), 'GET');
    assert.deepEqual(stateRow(runtime), before, '405 responses write nothing');

    // A non-GET never becomes a report via an override header.
    const overridden = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-http-method-override': 'POST',
    });
    assert.equal(overridden.status, 200);
    assert.deepEqual(overridden.body.report, plain.body.report);
    assert.deepEqual(overridden.body.correctionRoutes, plain.body.correctionRoutes);
    assert.deepEqual(stateRow(runtime), before);
  });
});

// ===========================================================================
// T4 — query/header/owner/path spoof is ignored; only the exact path is routed
// ===========================================================================
test('W446 spoof ignored: query/header owner, workspace, path, clock and requirement fields leave the report/provenance/hints/actor identical; self-asserted identity headers 400; extra-path variants 404 with no report', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);
    const plain = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(plain.status, 200);

    const attackQuery = new URLSearchParams({
      ownerId: ATTACK_OWNER,
      owner: ATTACK_OWNER,
      workspaceId: ATTACK_WORKSPACE,
      projectId: 'attacker-project',
      databasePath: ATTACK_PATH,
      dbPath: ATTACK_PATH,
      now: '1999-01-01T00:00:00.000Z',
      clock: '1999-01-01T00:00:00.000Z',
      method: 'POST',
      currentRequirements: JSON.stringify([{ id: ATTACK_REQUIREMENT, text: ATTACK_REQUIREMENT, authorized: true }]),
      requirements: ATTACK_REQUIREMENT,
      tokenEstimateMode: 'estimate',
      coverage: '{}',
    });
    const spoof = await ownerApi.call('GET', `${CONTEXT_QUALITY_ROUTE_PATH}?${attackQuery.toString()}`, undefined, {
      'x-database-path': ATTACK_PATH,
      'x-current-requirements': ATTACK_REQUIREMENT,
    });
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.deepEqual(spoof.body.report, plain.body.report, 'query/header spoof must not change the report');
    assert.deepEqual(spoof.body.provenance, plain.body.provenance);
    assert.deepEqual(spoof.body.correctionRoutes, plain.body.correctionRoutes);
    assert.deepEqual(spoof.body.actor, plain.body.actor);
    assert.equal(spoof.body.actor.userId, runtime.bootstrap.owner.id);
    assert.notEqual(spoof.body.actor.userId, ATTACK_OWNER);
    for (const marker of [ATTACK_OWNER, ATTACK_WORKSPACE, ATTACK_PATH, ATTACK_REQUIREMENT, '1999-01-01']) {
      assert.equal(spoof.text.includes(marker), false, `spoofed value ${marker} must not be echoed`);
    }
    assert.equal(spoof.body.report.currentRequirements.length, 0);
    assert.equal(spoof.body.provenance.requirements.total, 0);

    // Self-asserted identity headers are refused by the existing w58 guard.
    const identityHeader = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-owner-id': ATTACK_OWNER,
    });
    assert.equal(identityHeader.status, 400, 'x-owner-id must be 400');
    assert.equal(identityHeader.body.code, 'principal/self-asserted-identity');
    assert.equal(identityHeader.body.report, undefined);
    assert.equal(identityHeader.body.provenance, undefined);

    // FINDING SW-446-F3 (doc accuracy, no security effect): the w438 handoff
    // says "x-owner-id / x-workspace-id self-asserted headers are rejected
    // (400)". Independently observed: `x-workspace-id` is NOT in the w58
    // self-asserted identity header list, so it alone yields 200 — but it is
    // ignored: the report/provenance/hints/actor stay identical and the value
    // is never echoed. Only `x-owner-id` (and other x-shall-* identity
    // headers) are 400.
    const workspaceHeader = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-workspace-id': ATTACK_WORKSPACE,
    });
    assert.equal(workspaceHeader.status, 200, 'x-workspace-id alone is accepted (ignored) at this base');
    assert.deepEqual(workspaceHeader.body.report, plain.body.report);
    assert.deepEqual(workspaceHeader.body.provenance, plain.body.provenance);
    assert.deepEqual(workspaceHeader.body.correctionRoutes, plain.body.correctionRoutes);
    assert.deepEqual(workspaceHeader.body.actor, plain.body.actor);
    assert.equal(workspaceHeader.text.includes(ATTACK_WORKSPACE), false);

    // Only the exact registered path is routed; variants are 404 with no report.
    for (const variant of [
      `${CONTEXT_QUALITY_ROUTE_PATH}/`,
      `${CONTEXT_QUALITY_ROUTE_PATH}/extra`,
      `${CONTEXT_QUALITY_ROUTE_PATH}x`,
      '/api/v1/v7/context//quality',
    ]) {
      const res = await ownerApi.get(variant);
      assert.equal(res.status, 404, `${variant} must be 404, got ${res.status}`);
      assert.equal(res.body?.report, undefined);
      assert.equal(res.body?.provenance, undefined);
    }
    assert.deepEqual(stateRow(runtime), before, 'spoofed / refused / 404 requests write nothing');
  });
});

// ===========================================================================
// T5 — corrupt/missing persisted state fails closed with structured 503
// ===========================================================================
test('W446 corrupt/missing fail closed: malformed JSON, valid-hex wrong digest, wrong schema, invalid managerState -> 503 state_corrupt; missing row -> 503 state_unavailable; exact content-free body; no repair write; restoring state returns 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);
    const update = (value) => runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(value, V7_CONTEXT_STATE_KEY);

    async function expectClosed(response, status, code, label) {
      assert.equal(response.status, status, `${label}: got ${response.status} ${response.text.slice(0, 300)}`);
      assert.equal(response.body.code, code, `${label}: code`);
      assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error'], `${label}: exact error body`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.body.report, undefined);
      assert.equal(response.body.provenance, undefined);
      assert.equal(response.body.correctionRoutes, undefined);
      for (const marker of [SENTINEL, 'not-valid-json', 'sqlite', 'workforce_settings']) {
        assert.equal(response.text.includes(marker), false, `${label}: must not leak ${marker}`);
      }
    }

    update('{not-valid-json');
    const malformedBefore = stateRow(runtime);
    await expectClosed(await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH), 503,
      CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, 'malformed JSON');
    assert.deepEqual(stateRow(runtime), malformedBefore, 'a corrupt state must not be "repaired"');

    // Valid 64-hex digest that does not match managerState.
    const tampered = JSON.parse(original.valueJson);
    tampered.digest = sha256('w446-tampered-state-digest');
    assert.match(tampered.digest, /^[0-9a-f]{64}$/);
    assert.notEqual(tampered.digest, JSON.parse(original.valueJson).digest);
    update(JSON.stringify(tampered));
    const digestBefore = stateRow(runtime);
    await expectClosed(await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH), 503,
      CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, 'valid-hex wrong digest');
    assert.deepEqual(stateRow(runtime), digestBefore);

    // Unsupported document schema still fails closed.
    const wrongSchema = JSON.parse(original.valueJson);
    wrongSchema.schema = 'shall.v7Context.state.v2';
    update(JSON.stringify(wrongSchema));
    const schemaBefore = stateRow(runtime);
    await expectClosed(await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH), 503,
      CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, 'unsupported schema');
    assert.deepEqual(stateRow(runtime), schemaBefore);

    // Structural invalid_state (entries removed, digest recomputed over it).
    const invalidState = JSON.parse(original.valueJson);
    delete invalidState.managerState.entries;
    invalidState.digest = sha256(contextStableStringify(invalidState.managerState));
    update(JSON.stringify(invalidState));
    const invalidBefore = stateRow(runtime);
    await expectClosed(await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH), 503,
      CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, 'invalid managerState');
    assert.deepEqual(stateRow(runtime), invalidBefore);

    // Missing state row -> state_unavailable; the internal state key is not echoed.
    runtime.db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(V7_CONTEXT_STATE_KEY);
    const missing = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    await expectClosed(missing, 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable, 'missing state row');
    assert.equal(missing.text.includes(V7_CONTEXT_STATE_KEY), false, 'internal state key is not echoed');

    // Restoring the original row makes the same route healthy again.
    runtime.db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(V7_CONTEXT_STATE_KEY, original.valueJson, original.updatedAt);
    const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.ok(restored.body.report);
    assert.deepEqual(stateRow(runtime), original);
  });
});

// ===========================================================================
// T6 — FINDING SW-446-F1: invalid_state_digest mapping at this base (pre-w444)
// ===========================================================================
test('W446 FINDING SW-446-F1: a non-64-hex persisted digest is emitted as adapter code invalid_state_digest; at this base it maps to 500 internal_error (not 503 state_corrupt) unless the w444 whitelist fix is present — still fail closed, no report, no write', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);
    const doc = JSON.parse(original.valueJson);
    doc.digest = 'not-a-64-hex-digest';
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(doc), V7_CONTEXT_STATE_KEY);
    const before = stateRow(runtime);

    // The adapter really emits this distinct code (not a generic corrupt code).
    let adapterCode = null;
    try {
      assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    } catch (error) {
      adapterCode = error?.code ?? null;
    }
    assert.equal(adapterCode, 'context_quality/invalid_state_digest');

    // Inspect the ACTUAL route source on this base: is the code in the corrupt
    // whitelist (w444 fix) or not?
    const routeSource = readFileSync(join(HERE, '../src/contextQualityRoute.js'), 'utf8');
    const whitelist = routeSource.match(/const STATE_CORRUPT_CODES = new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(whitelist, 'STATE_CORRUPT_CODES must exist in contextQualityRoute.js');
    const w444FixPresent = whitelist[1].includes("'context_quality/invalid_state_digest'");

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    if (w444FixPresent) {
      assert.equal(res.status, 503, 'with w444 the malformed digest maps to 503 state_corrupt');
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt);
    } else {
      // Actual at base 91d9f400: not in the whitelist -> generic 500.
      assert.equal(res.status, 500, `pre-w444 actual must be 500, got ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError);
      assert.equal(res.body.code, 'context_quality_route/internal_error');
    }
    // Fail-closed invariants common to both worlds.
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.report, undefined);
    assert.equal(res.body.provenance, undefined);
    assert.equal(res.text.includes('not-a-64-hex-digest'), false, 'stored digest is never echoed');
    assert.deepEqual(stateRow(runtime), before, 'no repair write on the invalid digest path');
    assert.equal(before.valueJson, JSON.stringify(doc));
  });
});

// ===========================================================================
// T7 — no writes: every table except the auth-gate session heartbeat unchanged,
// and the wired file reader leaves DB/WAL bytes unchanged.
// ===========================================================================
test('W446 no writes: owner GETs leave every table row digest identical except the documented auth-gate shall_account_sessions last_seen_at/idle_expires_at heartbeat; state row bytes unchanged; after closing the app DB the wired reader twice leaves DB + WAL bytes unchanged', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const beforeTables = tableSnapshot(runtime.db);
    const beforeSessions = sessionRowsWithoutHeartbeat(runtime.db);
    const beforeRow = stateRow(runtime);

    const first = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(first.status, 200);
    const second = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.report, first.body.report);
    assert.deepEqual(second.body.provenance, first.body.provenance);
    assert.deepEqual(second.body.correctionRoutes, first.body.correctionRoutes);

    const afterTables = tableSnapshot(runtime.db);
    assert.deepEqual(Object.keys(afterTables), Object.keys(beforeTables));
    for (const name of Object.keys(beforeTables)) {
      if (name === 'shall_account_sessions') continue;
      assert.deepEqual(afterTables[name], beforeTables[name], `table ${name} must be unchanged by the route`);
    }
    assert.deepEqual(sessionRowsWithoutHeartbeat(runtime.db), beforeSessions,
      'only shall_account_sessions.last_seen_at/idle_expires_at may change (auth gate heartbeat)');
    assert.deepEqual(stateRow(runtime), beforeRow, 'the context state row must be byte-identical');
    assert.equal(beforeTables.workforce_settings.digest, afterTables.workforce_settings.digest);

    // Close the app connection, then prove the wired read helper opens the
    // SQLite file read-only (no DB or WAL byte change across two reads).
    runtime.db.close();
    const beforeDb = sha256(readFileSync(dbPath));
    const walPath = `${dbPath}-wal`;
    const walDigest = () => {
      if (!existsSync(walPath)) return null;
      const bytes = readFileSync(walPath);
      return bytes.length === 0 ? null : sha256(bytes);
    };
    const beforeWal = walDigest();
    const reader = createV7ContextQualityReader({ databasePath: dbPath, db: null, now: () => clock.now });
    const directOne = reader();
    const directTwo = reader();
    assert.deepEqual(directTwo, directOne, 'repeated file reads are stable');
    assert.equal(directOne.report.corrections.length > 0, true);
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'SQLite file bytes must be unchanged');
    assert.equal(walDigest(), beforeWal, 'WAL bytes must be unchanged');
  });
});

// ===========================================================================
// T8 — in-memory runtime (:memory:) uses the SELECT-only already-open handle
// ===========================================================================
test('W446 memory mode: dbPath :memory: owner GET 200 equals the real in-memory adapter bundle; real corrections/hints, observer 403, signed-out 401, owner POST 405, state row unchanged', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, observerApi, anonymousApi, clock }) => {
    const project = await seedContext(runtime, owner, clock);
    await seedRequirement(runtime, owner, clock, project);
    const before = stateRow(runtime);
    assert.ok(before);

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.autoApply, false);
    assert.equal(res.body.provenance.state.digestVerified, true);
    assert.deepEqual(res.body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.ok(res.body.report.corrections.length >= 2);
    assert.equal(res.body.correctionRoutes.length, res.body.report.corrections.length);
    assert.ok(res.body.correctionRoutes.some((hint) => hint.reason === 'review_overdue'));
    assert.ok(res.body.correctionRoutes.some((hint) => hint.reason === 'missing_topic'));
    assert.equal(res.body.report.currentRequirements.length, 1);
    assert.deepEqual(res.body.report.currentRequirements[0].scope, { projectId: project.id });
    assert.equal(res.body.provenance.requirements.total, 1);
    assert.equal(res.body.provenance.requirements.observed, true);
    assert.equal(res.body.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(res.body.report.contradictions.length, 1);
    assert.equal(res.body.report.contradictions[0].kind, 'current_requirement_overrides_memory');

    const loaded = loadPersistedContextState(runtime.db);
    const observation = loadContextQualityRequirements(runtime.db);
    const direct = buildContextQualityBundle(loaded.document, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(res.body.report, direct.report);
    assert.deepEqual(res.body.provenance, direct.provenance);
    assert.deepEqual(res.body.correctionRoutes, direct.correctionRoutes);

    for (const marker of [SENTINEL, SENTINEL_TITLE, REQUIREMENT_TEXT, PRIVATE_EMAIL, PRIVATE_NAME, CLIENT_SECRET]) {
      assert.equal(res.text.includes(marker), false, `memory response must not contain ${marker}`);
    }
    assert.deepEqual(stateRow(runtime), before, 'memory GET writes nothing');

    const denied = await observerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
    assert.equal(denied.body.report, undefined);
    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    const post = await ownerApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');
    assert.deepEqual(stateRow(runtime), before);
  }, { dbPath: ':memory:', observer: true });
});

// ===========================================================================
// T9 — static wiring / source purity guard (no request input, no wall clock,
// no write APIs in the route composition; app.js registers once).
// ===========================================================================
test('W446 static wiring: app.js registers the helper exactly once with the shared server clock + owner predicate; the wiring takes no request input, no wall clock and no write API; the route module has no SQLite/fs/network write surface', () => {
  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  assert.equal((appSource.match(/registerV7ContextQualityRoute\(app/g) ?? []).length, 1,
    'the Context Quality route is registered exactly once');
  assert.ok(appSource.includes("from './v7ContextQualityWiring.js'"));
  assert.ok(appSource.includes('registerV7ContextQualityRoute(app, { databasePath, db, now: v7NowFn, isOwner: authIsInstanceOwner })'));

  const helper = readFileSync(join(HERE, '../src/v7ContextQualityWiring.js'), 'utf8');
  const helperCode = helper.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(helper.includes("databasePath === ':memory:'"));
  assert.ok(helper.includes('loadPersistedContextState(db)'));
  assert.ok(helper.includes('openContextQualitySqliteReadOnly(databasePath)'));
  assert.ok(helper.includes('loadContextQualityRequirements(db)'));
  assert.ok(helper.includes('contextQualityRequirementInputs(requirementObservation)'));
  assert.ok(helper.includes('clock: now'));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/new Date\s*\(/.test(helperCode), false, 'the wiring never invents a date');
  assert.equal(/c\.req\b|requestRecord|\.req\.query|\.req\.header|\.req\.param/.test(helperCode), false,
    'the wiring never reads request fields');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false);
  assert.equal(/applyCorrection|approveEntry|revokeEntry|deleteEntry/.test(helperCode), false);

  const route = readFileSync(join(HERE, '../src/contextQualityRoute.js'), 'utf8');
  assert.equal(/from ['"]node:(sqlite|fs|child_process|net|http|https)['"]/.test(route), false,
    'the route module has no direct SQLite/fs/network import');
  assert.equal(/\bfetch\s*\(/.test(route), false, 'the route makes no network request');
  assert.equal(/Date\.now|new Date\s*\(/.test(route), false, 'the handler invents no clock');
  assert.equal(/app\.(get|post|put|patch|delete)\(CONTEXT_QUALITY_ROUTE_PATH/.test(route), false,
    'the route is registered with app.all so non-GET reaches the explicit 405');
  assert.ok(route.includes('app.all(CONTEXT_QUALITY_ROUTE_PATH'));
  assert.equal((route.match(/app\.all\(CONTEXT_QUALITY_ROUTE_PATH/g) ?? []).length, 1);

  // The UI is wired after SW-457 as an owner-only, read-only on-demand section.
  const client = readFileSync(join(HERE, '../src/v3-client.js'), 'utf8');
  assert.equal(client.includes('v3-v7-context-quality-refresh'), true);
  assert.equal(client.includes('v3-v7-context-quality'), true);
});
