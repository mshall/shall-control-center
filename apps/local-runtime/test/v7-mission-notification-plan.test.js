// V7 D1 follow-up — read-only morning-report + notification-plan projection
// route over synthetic temp SQLite and (auth cases) the loopback test IdP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { MISSION_CONTROL_NOTIFICATION_PLAN_PATH } from '../src/missionControlNotificationPlanRoutes.js';
import { MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA } from '../../../packages/shall-product/src/missionControlNotificationPlan.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const iso = (ms) => new Date(ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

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

function hostReadinessFor(clock) {
  return () => ({
    checkedAt: iso(clock.now),
    hostId: 'w735-test-host',
    checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
  });
}

function makeRuntime({ clock = { now: Date.now() }, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w735-notifplan-'));
  const dbPath = join(dir, 'v7-notifplan.db');
  const runtime = createApp({
    dbPath,
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    v7NightShiftHostReadiness: hostReadinessFor(clock),
    ...extra,
  });
  return { runtime, dir, dbPath, clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime) {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name: 'W735 notification plan project', workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project.id;
}

async function createGoal(runtime, projectId, body = {}) {
  const res = await request(runtime.app, 'POST', '/api/v1/goals', {
    projectId,
    objective: 'Exercise the read-only notification-plan projection',
    acceptanceCriteria: [{ id: 'crit_w735', text: 'Acceptance check', weight: 1 }],
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.goal;
}

function insertGoalEvent(runtime, goalId, id, type, atIso, detail = {}) {
  runtime.db.prepare(`INSERT INTO goal_events
    (id, goal_id, type, actor_user_id, revision_number, detail_json, created_at)
    VALUES (?,?,?,?,?,?,?)`).run(
    id, goalId, type, runtime.bootstrap.owner.id, 1,
    JSON.stringify({
      goalId, workspaceId: runtime.bootstrap.workspaceId, ...detail,
    }),
    atIso,
  );
}

function dbFootprint(runtime, dbPath) {
  const db = runtime.db;
  const tables = db.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map((row) => row.name);
  const counts = {};
  for (const table of tables) {
    const quoted = `"${table.replaceAll('"', '""')}"`;
    counts[table] = db.prepare(`SELECT COUNT(*) AS c FROM ${quoted}`).get().c;
  }
  return {
    totalChanges: db.prepare('SELECT total_changes() AS c').get().c,
    dataVersion: db.prepare('PRAGMA data_version').get().data_version,
    counts,
    fileSha256: createHash('sha256').update(readFileSync(dbPath)).digest('hex'),
  };
}

// ---------------------------------------------------------------------------
// 1. Read-only projection: deterministic, bounded, strict query, no writes.
// ---------------------------------------------------------------------------

test('notification-plan projection: owner-only shape, deterministic output, strict query 400s, bounded lists, no writes and no raw secret echo', async () => {
  // Deterministic midday UTC clock (next 12:00 UTC) so the 22:00–07:00 quiet-hours
  // assertion never depends on the test wall-clock time of day.
  const wallNow = Date.now();
  const nextNoon = new Date(wallNow);
  nextNoon.setUTCHours(12, 0, 0, 0);
  const NOW = nextNoon.getTime() < wallNow ? nextNoon.getTime() + DAY : nextNoon.getTime();
  const clock = { now: NOW };
  const ctx = makeRuntime({ clock });
  const runtime = ctx.runtime;
  const { app, db } = runtime;
  try {
    const projectId = await createProject(runtime);
    const goal = await createGoal(runtime, projectId, {
      title: 'Synthetic W735 goal',
      priority: 'high',
    });
    clock.now = NOW;
    insertGoalEvent(runtime, goal.id, 'gevt_w735_updated', 'updated', iso(NOW - 10 * 60_000), {
      note: 'Release update for owner@example.com password=supersecret123',
    });
    insertGoalEvent(runtime, goal.id, 'gevt_w735_changed', 'criterion_changed', iso(NOW - 5 * 60_000), {
      criterionId: 'crit_w735', note: 'criterion changed',
    });
    insertGoalEvent(runtime, goal.id, 'gevt_w735_weight', 'weight_changed', iso(NOW - 2 * 60_000), {
      note: 'weight changed',
    });

    const before = dbFootprint(runtime, ctx.dbPath);
    const first = await request(app, 'GET', MISSION_CONTROL_NOTIFICATION_PLAN_PATH);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const body = first.body;
    assert.equal(body.schema, MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA);
    assert.equal(body.readOnly, true);
    assert.equal(body.actionsAvailable, false);
    assert.equal(body.generatedAt, iso(NOW));
    assert.equal(body.timezone, 'UTC');
    assert.equal(body.viewerId, runtime.bootstrap.owner.id);
    assert.deepEqual(body.window, { since: iso(NOW - DAY), until: iso(NOW) });
    assert.equal(body.limits.limit, 20);
    assert.equal(body.limits.maxLimit, 50);
    assert.ok(body.notificationPlan.counts.notifications >= 4);
    assert.ok(body.notificationPlan.notifications.length >= 4);
    assert.ok(body.morningReport.counts.changed >= 3);
    assert.equal(body.notificationPlan.digest.count, body.notificationPlan.counts.notifications);
    assert.equal(body.notificationPlan.proposedState.seen.length, body.notificationPlan.counts.notifications);
    assert.ok(body.limitations.some((line) => line.includes('never sends')));

    // Same injected clock + same persisted rows => byte-identical projection.
    const second = await request(app, 'GET', MISSION_CONTROL_NOTIFICATION_PLAN_PATH);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, body);

    // Secret-shaped event text is redacted by the pure builders.
    const text = JSON.stringify(body);
    assert.equal(text.includes('supersecret123'), false);
    assert.equal(text.includes('owner@example.com'), false);
    assert.ok(text.includes('[REDACTED:'));
    assert.ok(body.redaction.redacted);
    assert.ok(body.redaction.count > 0);

    // limit caps each list and the truncation flags stay explicit.
    const limited = await request(app, 'GET', `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?limit=1`);
    assert.equal(limited.status, 200, JSON.stringify(limited.body));
    assert.equal(limited.body.limits.limit, 1);
    assert.equal(limited.body.notificationPlan.notifications.length, 1);
    assert.equal(limited.body.notificationPlan.digest.items.length, 1);
    assert.equal(limited.body.notificationPlan.proposedState.seen.length, 1);
    assert.equal(limited.body.notificationPlan.counts.notifications, body.notificationPlan.counts.notifications);
    assert.equal(limited.body.notificationPlan.truncated.notifications, true);
    assert.equal(limited.body.notificationPlan.truncated.digestItems, true);
    assert.equal(limited.body.morningReport.changed.length, 1);
    assert.equal(limited.body.morningReport.truncated.changed, true);
    assert.equal(limited.body.limits.truncated, true);

    // Valid query options are accepted and still deterministic.
    const withOptions = await request(app, 'GET',
      `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?limit=2&timezone=Asia%2FDubai`
      + `&since=${encodeURIComponent(iso(NOW - 60 * 60_000))}&until=${encodeURIComponent(iso(NOW))}`);
    assert.equal(withOptions.status, 200, JSON.stringify(withOptions.body));
    assert.equal(withOptions.body.timezone, 'Asia/Dubai');
    assert.equal(withOptions.body.limits.limit, 2);
    assert.deepEqual(withOptions.body.window, { since: iso(NOW - 60 * 60_000), until: iso(NOW) });

    const quiet = await request(app, 'GET',
      `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?quietHours=22%3A00-07%3A00`);
    assert.equal(quiet.status, 200, JSON.stringify(quiet.body));
    assert.equal(quiet.body.notificationPlan.quietHours.enabled, true);
    assert.equal(quiet.body.notificationPlan.quietHours.start, '22:00');
    assert.equal(quiet.body.notificationPlan.quietHours.end, '07:00');
    assert.equal(quiet.body.notificationPlan.quietHours.active, false, 'NOW is outside the UTC quiet window');

    const quietWindow = await request(app, 'GET',
      `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?quietHours=00%3A00-23%3A59`);
    assert.equal(quietWindow.status, 200);

    // Strict query: unknown, repeated and out-of-range values get fixed 400s
    // and the raw query value is never echoed.
    const badQueries = [
      ['?limit=0', 'missionControlNotificationPlan/invalid-limit'],
      ['?limit=51', 'missionControlNotificationPlan/invalid-limit'],
      ['?limit=1.5', 'missionControlNotificationPlan/invalid-limit'],
      ['?limit=', 'missionControlNotificationPlan/invalid-limit'],
      ['?limit=1&limit=2', 'missionControlNotificationPlan/duplicate-query'],
      ['?unknown=1', 'missionControlNotificationPlan/unknown-query'],
      ['?timezone=NotARealZone', 'missionControlNotificationPlan/invalid-timezone'],
      ['?since=not-a-date', 'missionControlNotificationPlan/invalid-window'],
      [`?since=${encodeURIComponent(iso(NOW + 60_000))}&until=${encodeURIComponent(iso(NOW))}`,
        'missionControlNotificationPlan/invalid-window'],
      [`?since=${encodeURIComponent(iso(NOW - 8 * DAY))}`, 'missionControlNotificationPlan/invalid-window'],
      [`?windowMs=${7 * DAY + 1}`, 'missionControlNotificationPlan/invalid-window'],
      [`?windowMs=1000&since=${encodeURIComponent(iso(NOW - 1000))}`,
        'missionControlNotificationPlan/invalid-window'],
      ['?quietHours=25%3A00-07%3A00', 'missionControlNotificationPlan/invalid-quiet-hours'],
      [`?dedupeWindowMs=${DAY + 1}`, 'missionControlNotificationPlan/invalid-dedupe-window'],
    ];
    for (const [query, expectedCode] of badQueries) {
      const r = await request(app, 'GET', `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}${query}`);
      assert.equal(r.status, 400, `${query}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.code, expectedCode, query);
      assert.equal(typeof r.body.error, 'string', query);
      assert.equal(JSON.stringify(r.body).includes('NotARealZone'), false, 'raw query value must not echo');
      assert.equal(JSON.stringify(r.body).includes('not-a-date'), false, 'raw query value must not echo');
    }
    const secretQuery = await request(app, 'GET',
      `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?timezone=${encodeURIComponent('owner@example.com-token')}`);
    assert.equal(secretQuery.status, 400);
    assert.equal(JSON.stringify(secretQuery.body).includes('owner@example.com-token'), false);

    // Owner non-GET methods are not registered: Hono answers 404.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await request(app, method, MISSION_CONTROL_NOTIFICATION_PLAN_PATH,
        method === 'DELETE' ? undefined : {});
      assert.equal(r.status, 404, `${method} must be 404`);
    }

    const after = dbFootprint(runtime, ctx.dbPath);
    assert.deepEqual(after, before, 'GET/400/404 handling must not write to SQLite');
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Loopback IdP auth: 401 signed-out, 403 signed-in non-owner, owner 200.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w735test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w735-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7351', email: 'w735-owner@example.invalid', email_verified: true,
  name: 'W735 Owner', picture: 'https://example.invalid/w735-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-7352', email: 'w735-second@example.invalid', email_verified: true,
  name: 'W735 Second', picture: 'https://example.invalid/w735-second.png',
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
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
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
      verifiedAt: new Date().toISOString(), method: 'w735-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w735-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w735-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w735_second';
  const userId = 'u_w735_second_owner';
  const workspaceId = 'w_w735_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W735 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w735-second@example.invalid', 'W735 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W735 Second Workspace');
  return { orgId, userId, workspaceId };
}

test('notification-plan projection auth: loopback IdP 401 signed-out, 403 signed-in non-owner, owner 200; owner non-GET 404', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const clock = { now: Date.now() };
      const ctx = makeRuntime({ clock, authTestIdp: provider });
      const runtime = ctx.runtime;
      const { app, bootstrap } = runtime;
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });

        const signedOut = await request(app, 'GET', MISSION_CONTROL_NOTIFICATION_PLAN_PATH);
        assert.equal(signedOut.status, 401);
        assert.equal(signedOut.body.code, 'auth/not-signed-in');

        const nonOwner = await requestWithCookie(app, 'GET', MISSION_CONTROL_NOTIFICATION_PLAN_PATH, {
          cookie: other.cookie,
        });
        assert.equal(nonOwner.status, 403);
        assert.equal((await nonOwner.json()).code, 'authz/route-not-wired');

        // The auth gate runs before query validation, so a non-owner never
        // sees a query error or any data.
        const nonOwnerBadQuery = await requestWithCookie(app, 'GET',
          `${MISSION_CONTROL_NOTIFICATION_PLAN_PATH}?limit=0`, { cookie: other.cookie });
        assert.equal(nonOwnerBadQuery.status, 403);
        assert.equal((await nonOwnerBadQuery.json()).code, 'authz/route-not-wired');

        const ownerRes = await requestWithCookie(app, 'GET', MISSION_CONTROL_NOTIFICATION_PLAN_PATH, {
          cookie: owner.cookie,
        });
        assert.equal(ownerRes.status, 200, await ownerRes.clone().text());
        const ownerBody = await ownerRes.json();
        assert.equal(ownerBody.schema, MISSION_CONTROL_NOTIFICATION_PLAN_PROJECTION_SCHEMA);
        assert.equal(ownerBody.viewerId, bootstrap.owner.id);
        assert.equal(ownerBody.generatedAt, iso(clock.now));

        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          const r = await requestWithCookie(app, method, MISSION_CONTROL_NOTIFICATION_PLAN_PATH, {
            cookie: owner.cookie,
            ...(method === 'DELETE' ? {} : { body: {} }),
          });
          assert.equal(r.status, 404, `owner ${method} must be 404`);
        }
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});
