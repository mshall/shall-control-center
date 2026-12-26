// SW-362 / R05 / P1-04 — independent validation of the V7 safe schedule
// executor. NO source edits: this file only observes and asserts through a
// temp runtime, temp SQLite file, temp dataDir, the real HTTP schedule routes,
// the real createApp/ScheduleService/DurablePromptScheduler and a loopback
// test IdP (127.0.0.1 only). No model/provider/network call is made.
//
// Coverage:
//   * opt-in SHALL_SCHEDULE_EXECUTOR=1 and OFF baseline (real startup tick);
//   * due occurrence queued + materialized + executed exactly once; repeated
//     ticks never duplicate a prompt, run or worker call;
//   * external_write / requires_approval runs stay queued and never catch up;
//   * quiet hours (same-day and midnight-wrapping windows, expiry drop);
//   * overlap skip / queue / replace through the executor;
//   * bounded retry, retries exhausted, failure pause and failure skip;
//   * missed-run catch_up_once vs skip;
//   * DST spring-forward gap and fall-back fold (preview + execution);
//   * stop-control pause barrier blocks prompt materialization and claim;
//   * schedule update invalidations (pending vs already-queued occurrences);
//   * IANA timezone correctness, half-hour offsets, locale/TZ independence;
//   * loopback IdP owner lifecycle through real create/pause/resume/skip/delete
//     routes and non-owner write 403 without state change.
//
// Findings reproduced by this file are described in
// docs/implementation/workstreams/v7-schedules-executor-independent.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const NEXT_DUE = '2026-01-02T09:00:00Z';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeRuntime({
  clock = '2026-01-01T08:00:00Z', dir = null, dbPath = null,
  autoStartScheduler = false, autoRunSchedules = false, envDefault = false,
  worker = null, scheduleTickMs = 60_000, extraOptions = {}, schedulerOptions = {},
  fakeV7Clock = false,
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-sw362-schedules-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'schedules-independent.db');
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run, ctx) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title, promptRun: run });
    if (typeof worker === 'function') return worker(run, ctx, workerState.calls.length - 1);
    return { status: 'completed', output: 'SW-362 independent synthetic output' };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    ...(envDefault ? {} : { autoRunSchedules }),
    scheduleNow: () => clockState.now,
    scheduleLateGraceMs: 60_000,
    scheduleTickMs,
    ...(fakeV7Clock ? { v7Now: () => clockState.now } : {}),
    proactiveScanIntervalMs: 0,
    v7WatchdogTickMs: 0,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn, ...schedulerOptions,
    },
    ...extraOptions,
  });
  return {
    runtime, clock: clockState, dir: effectiveDir, dbPath: effectiveDbPath, workerState,
    actorId: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId,
    tenantId: runtime.bootstrap.tenantId,
    db: runtime.db,
  };
}

async function closeRuntime(ctx, { keepDir = false } = {}) {
  const runtime = ctx.runtime;
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* already cleared */ }
  try { clearInterval(runtime.v7WatchdogTimer); } catch { /* already cleared */ }
  try { runtime.scheduleExecutor?.stop?.(); } catch { /* already stopped */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* best effort */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
  if (!keepDir && ctx.dir) {
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

async function withRuntime(options, run) {
  const ctx = makeRuntime(options);
  try {
    return await run(ctx);
  } finally {
    await closeRuntime(ctx);
  }
}

async function api(ctx, path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await ctx.runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

async function createProject(ctx, name = 'SW-362 independent project') {
  const res = await api(ctx, '/api/v1/projects', {
    method: 'POST', body: { name, workspaceId: ctx.workspaceId },
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createSchedule(ctx, projectId, extra = {}, cookie = undefined) {
  const body = {
    projectId,
    title: 'SW-362 independent schedule',
    instructions: 'Independent SW-362 scheduled instructions.',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  };
  const res = await api(ctx, '/api/v1/schedules', { method: 'POST', body, cookie });
  assert.equal(res.status, 201, `schedule create failed: ${JSON.stringify(res.body)}`);
  return res.body.schedule;
}

async function previewSchedule(ctx, projectId, extra = {}) {
  const body = {
    projectId,
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  };
  return api(ctx, '/api/v1/schedules/preview', { method: 'POST', body });
}

const promptRows = (ctx, projectId) => ctx.db.prepare(
  'SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC',
).all(projectId);
const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY attempt ASC, rowid ASC',
).all(scheduleId);
const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC',
).all(scheduleId);

async function waitFor(predicate, label, timeoutMs = 5000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await predicate()) return;
    } catch (error) { lastError = error; }
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

async function waitForRuns(ctx, scheduleId, expectedLength, terminalIndex, label) {
  await waitFor(() => {
    const rows = runRows(ctx, scheduleId);
    return rows.length === expectedLength && rows[terminalIndex]?.status === 'failed';
  }, label);
  return runRows(ctx, scheduleId);
}

// ---------------------------------------------------------------------------
// Loopback IdP helpers (owner/nonowner). The provider only listens on 127.0.0.1.
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-sw362test.apps.googleusercontent.com';
const CLIENT_SECRET = 'sw362-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-sw3621', email: 'sw362-owner@example.invalid', email_verified: true,
  name: 'SW-362 Owner', picture: 'https://example.invalid/sw362-owner.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined,
  SHALL_GOOGLE_REDIRECT_URI: undefined, SHALL_AUTH_TEST_IDP: undefined,
  SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  SHALL_TEST_ONLY_IDP: undefined, NODE_ENV: undefined, SHALL_RELEASE: undefined,
  SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined, SHALL_SCHEDULE_EXECUTOR: undefined,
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
      users: [OWNER_USER], issuer: ISSUER,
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
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, await startRes.clone().text());
  const startBody = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startBody.authorizationUrl);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback test IdP status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'sw362-test-verified-identity',
    }),
  });
  const ownerUserId = runtime.bootstrap.owner.id;
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `sw362-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'sw362-test-verified-identity' },
  });
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

// ===========================================================================
// 1. Loopback IdP owner lifecycle via real routes; non-owner 403; pause/resume,
//    skip, delete and due execution.
// ===========================================================================
test('SW-362 independent: loopback IdP owner lifecycle via real routes; non-owner writes 403; pause/resume/skip/delete; due execution', { timeout: 120_000 }, async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ extraOptions: { authTestIdp: provider } });
      try {
        assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

        // Signed-out access is honest: 401, nothing queued or created.
        let res = await api(ctx, '/api/v1/schedules');
        assert.equal(res.status, 401);
        assert.equal(res.body.code, 'auth/not-signed-in');
        res = await api(ctx, '/api/v1/schedules', {
          method: 'POST',
          body: { workspaceId: ctx.workspaceId, title: 'never', timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily' } },
        });
        assert.equal(res.status, 401);

        await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(ctx.runtime.app);

        res = await api(ctx, '/api/v1/projects', {
          method: 'POST', cookie: owner.cookie,
          body: { name: 'SW-362 authproject', workspaceId: ctx.workspaceId },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const projectId = res.body.project.id;

        res = await api(ctx, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'SW-362 lifecycle schedule',
            instructions: 'SW-362 lifecycle scheduled prompt.',
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
            actorId: 'u_spoofed_owner', ownerUserId: 'u_spoofed_owner',
          },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const schedule = res.body.schedule;
        assert.equal(schedule.ownerUserId, ctx.actorId, 'request body identity must be ignored');
        assert.equal(schedule.revision, 1);
        assert.equal(schedule.state, 'active');
        const s1 = schedule.id;

        // Same-org observer (non-owner member): w58 read is allowed, every
        // write route is 403 and leaves schedule + revision untouched.
        const observerId = 'u_sw362_observer';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(observerId, ctx.tenantId, 'sw362-observer@example.invalid', 'SW-362 Observer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
          .run(ctx.orgId, observerId, 'observer');
        const observerCookie = sessionCookie(ctx.runtime, observerId);

        res = await api(ctx, `/api/v1/schedules/${s1}`, { cookie: observerCookie });
        assert.equal(res.status, 200, 'observer has w58 read on the workspace/project');
        const deniedWrites = [
          ['PATCH', `/api/v1/schedules/${s1}`, { title: 'observer mutation' }],
          ['POST', `/api/v1/schedules/${s1}/pause`, {}],
          ['POST', `/api/v1/schedules/${s1}/resume`, {}],
          ['POST', `/api/v1/schedules/${s1}/skip`, { occurrenceId: schedule.nextOccurrences[0].occurrenceId }],
          ['DELETE', `/api/v1/schedules/${s1}`, {}],
        ];
        for (const [method, path, body] of deniedWrites) {
          res = await api(ctx, path, { method, cookie: observerCookie, body });
          assert.equal(res.status, 403, `${method} ${path} must be 403 for non-owner: ${JSON.stringify(res.body)}`);
        }
        res = await api(ctx, '/api/v1/schedules', {
          method: 'POST', cookie: observerCookie,
          body: {
            projectId, title: 'observer create attempt', timezone: 'UTC', startsAt: DUE,
            recurrence: { freq: 'daily', hour: 9, minute: 0 },
          },
        });
        assert.equal(res.status, 403, `non-owner schedule create must be 403: ${JSON.stringify(res.body)}`);
        res = await api(ctx, `/api/v1/schedules/${s1}`, { cookie: owner.cookie });
        assert.equal(res.status, 200);
        assert.equal(res.body.schedule.revision, 1, 'denied non-owner writes must not bump revision');
        assert.equal(res.body.schedule.state, 'active');
        assert.equal(res.body.schedule.title, 'SW-362 lifecycle schedule');
        assert.equal((await api(ctx, `/api/v1/schedules/${s1}/pause`, { method: 'POST', body: {} })).status, 401);

        // Due tick queues one run; owner pauses via the real route; the
        // executor must not claim/materialize while paused.
        ctx.clock.now = T(DUE);
        let tick = ctx.runtime.schedules.tick();
        assert.equal(tick.runsQueued, 1);
        let runs = runRows(ctx, s1);
        assert.equal(runs.length, 1);
        assert.equal(runs[0].status, 'queued');
        assert.equal(promptRows(ctx, projectId).length, 0);

        res = await api(ctx, `/api/v1/schedules/${s1}/pause`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 1, reason: 'SW-362 owner pause' },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.schedule.state, 'paused');
        assert.equal(res.body.schedule.revision, 2);
        const blocked = ctx.runtime.scheduleExecutor.tick();
        assert.equal(blocked.claimed, 0, 'paused schedule queued run must not be claimed');
        assert.equal(blocked.promptCreated, 0);
        assert.ok(blocked.skippedPaused >= 1);
        assert.equal(promptRows(ctx, projectId).length, 0);
        assert.equal(runRows(ctx, s1)[0].status, 'queued');
        assert.equal(ctx.workerState.calls.length, 0);

        // Resume via the real route at the same instant: the queued run is
        // eligible again and executes exactly once (owner-attributed prompt).
        res = await api(ctx, `/api/v1/schedules/${s1}/resume`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 2 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.schedule.state, 'active');
        assert.equal(res.body.schedule.revision, 3);
        const resumedTick = ctx.runtime.scheduleExecutor.tick();
        assert.equal(resumedTick.claimed, 1, JSON.stringify(resumedTick.errors));
        assert.equal(resumedTick.promptCreated, 1);
        ctx.runtime.scheduler.start();
        await waitFor(() => runRows(ctx, s1)[0]?.status === 'succeeded'
          && promptRows(ctx, projectId)[0]?.status === 'completed', 'first resumed run succeeded');
        assert.equal(ctx.workerState.calls.length, 1);
        const firstPrompt = promptRows(ctx, projectId)[0];
        assert.equal(JSON.parse(firstPrompt.context_json).initiatingUserId, ctx.actorId);
        assert.equal(JSON.parse(firstPrompt.metadata_json).schedule.scheduleId, s1);

        // Pause again and let the next occurrence become due while paused.
        // Resume must NOT replay it: it becomes missed; the following day's
        // occurrence then runs once.
        res = await api(ctx, `/api/v1/schedules/${s1}/pause`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 3 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.schedule.revision, 4);
        ctx.clock.now = T('2026-01-02T10:00:00Z');
        assert.equal(ctx.runtime.schedules.tick().runsQueued, 0, 'paused schedule is not ticked');
        res = await api(ctx, `/api/v1/schedules/${s1}/resume`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 4 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.schedule.state, 'active');
        const missedDay = occurrenceRows(ctx, s1).find((row) => row.nominal_at === '2026-01-02T09:00:00.000Z');
        assert.ok(missedDay, 'next occurrence exists');
        assert.equal(missedDay.status, 'missed', 'resume records due-while-paused occurrence as missed');
        assert.equal(ctx.runtime.schedules.tick().runsQueued, 0, 'resume does not replay paused backlog');
        assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
        assert.equal(runRows(ctx, s1).length, 1);
        assert.equal(promptRows(ctx, projectId).length, 1);

        ctx.clock.now = T('2026-01-03T09:00:00Z');
        assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
        assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
        await waitFor(() => runRows(ctx, s1)[1]?.status === 'succeeded'
          && promptRows(ctx, projectId)[1]?.status === 'completed', 'following-day occurrence succeeded');
        assert.equal(ctx.workerState.calls.length, 2);
        assert.equal(promptRows(ctx, projectId).length, 2);

        // Pause S1 so later lifecycle checks only concern the schedule under test.
        res = await api(ctx, `/api/v1/schedules/${s1}/pause`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 5 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));

        // --- Skip exactly one occurrence via the real POST route -----------
        ctx.clock.now = T('2026-01-03T09:05:00Z');
        const s2 = await createSchedule(ctx, projectId, {
          title: 'SW-362 skip schedule', instructions: 'SW-362 skip schedule instructions.',
          startsAt: '2026-01-04T09:00:00Z',
        }, owner.cookie);
        const skippedOccurrenceId = s2.nextOccurrences[0].occurrenceId;
        assert.equal(s2.nextOccurrences[0].nominalAt, '2026-01-04T09:00:00.000Z');
        res = await api(ctx, `/api/v1/schedules/${s2.id}/skip`, {
          method: 'POST', cookie: owner.cookie,
          body: { occurrenceId: skippedOccurrenceId, expectedRevision: 1 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.occurrence.status, 'skipped');
        assert.equal(res.body.schedule.revision, 1, 'skip does not bump revision');
        assert.equal(res.body.schedule.nextOccurrences[0].nominalAt, '2026-01-05T09:00:00.000Z');
        // Skip is idempotent and still excludes that slot.
        res = await api(ctx, `/api/v1/schedules/${s2.id}/skip`, {
          method: 'POST', cookie: owner.cookie, body: { occurrenceId: skippedOccurrenceId },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.occurrence.status, 'skipped');
        assert.equal(res.body.schedule.nextOccurrences[0].nominalAt, '2026-01-05T09:00:00.000Z');

        ctx.clock.now = T('2026-01-04T09:00:00Z');
        ctx.runtime.schedules.tick();
        assert.equal(runRows(ctx, s2.id).length, 0, 'skipped occurrence must not be queued');
        assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
        assert.equal(promptRows(ctx, projectId).length, 2);
        assert.equal(occurrenceRows(ctx, s2.id).find((row) => row.id === skippedOccurrenceId).status, 'skipped');

        ctx.clock.now = T('2026-01-05T09:00:00Z');
        assert.equal(ctx.runtime.schedules.tick().runsQueued >= 1, true);
        const s2Runs = runRows(ctx, s2.id);
        assert.equal(s2Runs.length, 1);
        assert.equal(occurrenceRows(ctx, s2.id).find((row) => row.id === s2Runs[0].occurrence_id).nominal_at,
          '2026-01-05T09:00:00.000Z');
        const s2Tick = ctx.runtime.scheduleExecutor.tick();
        assert.equal(s2Tick.claimed, 1);
        assert.equal(s2Tick.promptCreated, 1);
        await waitFor(() => runRows(ctx, s2.id)[0]?.status === 'succeeded'
          && promptRows(ctx, projectId)[2]?.status === 'completed', 'day after skipped occurrence succeeded');
        assert.equal(ctx.workerState.calls.length, 3);
        assert.equal(promptRows(ctx, projectId).length, 3);
        // Pause S2 to stop further daily materialization while testing delete.
        res = await api(ctx, `/api/v1/schedules/${s2.id}/pause`, {
          method: 'POST', cookie: owner.cookie, body: { expectedRevision: 1 },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));

        // --- Delete (soft) via the real DELETE route cancels open work -----
        ctx.clock.now = T('2026-01-05T09:05:00Z');
        const s3 = await createSchedule(ctx, projectId, {
          title: 'SW-362 delete schedule', instructions: 'SW-362 delete schedule instructions.',
          startsAt: '2026-01-06T09:00:00Z',
        }, owner.cookie);
        ctx.clock.now = T('2026-01-06T09:00:00Z');
        ctx.runtime.schedules.tick();
        const s3Queued = runRows(ctx, s3.id);
        assert.equal(s3Queued.length, 1);
        assert.equal(s3Queued[0].status, 'queued');
        res = await api(ctx, `/api/v1/schedules/${s3.id}`, {
          method: 'DELETE', cookie: owner.cookie, body: { expectedRevision: 1, reason: 'SW-362 delete check' },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.deleted, true);
        assert.equal(res.body.schedule.status, 'deleted');
        assert.equal(runRows(ctx, s3.id)[0].status, 'cancelled', 'delete cancels the queued run');
        assert.ok(occurrenceRows(ctx, s3.id).every((row) => row.status === 'cancelled'),
          'delete cancels pending/queued occurrences');
        const afterDelete = ctx.runtime.scheduleExecutor.tick();
        assert.equal(afterDelete.claimed, 0, 'deleted schedule run must never be claimed');
        assert.equal(afterDelete.promptCreated, 0);
        assert.equal(promptRows(ctx, projectId).length, 3);
        ctx.clock.now = T('2026-01-07T09:00:00Z');
        ctx.runtime.schedules.tick();
        assert.equal(runRows(ctx, s3.id).length, 1, 'deleted schedule never queues future runs');
        assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
        assert.equal(promptRows(ctx, projectId).length, 3, 'no prompt escaped from the deleted schedule');
        res = await api(ctx, `/api/v1/schedules/${s3.id}/history`, { cookie: owner.cookie });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.status, 'deleted');
        assert.ok(res.body.events.some((event) => event.type === 'deleted'));
        assert.equal(res.body.runs[0].status, 'cancelled');
        res = await api(ctx, '/api/v1/schedules', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        assert.equal(res.body.items.some((item) => item.id === s3.id), false, 'default list excludes deleted');
        res = await api(ctx, '/api/v1/schedules?includeDeleted=1', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        assert.equal(res.body.items.some((item) => item.id === s3.id && item.status === 'deleted'), true);
        res = await api(ctx, `/api/v1/schedules/${s3.id}`, { cookie: observerCookie });
        assert.equal(res.status, 200, 'soft-deleted history remains readable to authorized readers');

        // Cross-check the full ledger: exactly 3 prompts/worker calls total,
        // one per actually queued/executed occurrence; S3 produced none.
        assert.equal(promptRows(ctx, projectId).length, 3);
        assert.equal(ctx.workerState.calls.length, 3);
        assert.equal(runRows(ctx, s1).length, 2);
        assert.equal(runRows(ctx, s2.id).length, 1);
        assert.equal(runRows(ctx, s3.id).length, 1);
        const history = await api(ctx, `/api/v1/schedules/${s1}/history`, { cookie: owner.cookie });
        assert.equal(history.status, 200);
        assert.equal(history.body.runs.filter((run) => run.status === 'succeeded').length, 2);
        const eventTypes = new Set(history.body.events.map((event) => event.type));
        for (const type of ['created', 'paused', 'resumed', 'run_started', 'run_succeeded']) {
          assert.ok(eventTypes.has(type), `S1 history must include ${type}`);
        }
      } finally {
        await closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});

// ===========================================================================
// 2. Opt-in env SHALL_SCHEDULE_EXECUTOR=1 vs OFF baseline (real startup tick)
// ===========================================================================
test('SW-362 independent: SHALL_SCHEDULE_EXECUTOR OFF leaves a queued run queued; =1 executes from the real startup tick', { timeout: 60_000 }, async () => {
  const seeded = makeRuntime({ clock: '2026-01-01T08:00:00Z' });
  const dir = seeded.dir;
  let projectId; let schedule;
  try {
    projectId = await createProject(seeded, 'SW-362 opt-in project');
    schedule = await createSchedule(seeded, projectId, {
      title: 'SW-362 opt-in schedule', instructions: 'SW-362 opt-in scheduled instructions.',
    });
  } finally {
    await closeRuntime(seeded, { keepDir: true });
  }
  const savedEnv = process.env.SHALL_SCHEDULE_EXECUTOR;
  try {
    // ---- OFF baseline (env unset; real startup tick runs schedules.tick) ----
    delete process.env.SHALL_SCHEDULE_EXECUTOR;
    const offClock = { now: T(DUE) };
    const offWorker = { calls: [] };
    const off = createApp({
      localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
      dbPath: seeded.dbPath, dataDir: dir, autoStartScheduler: true, scheduleNow: () => offClock.now,
      scheduleLateGraceMs: 60_000, scheduleTickMs: 60_000,
      proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
        heartbeatMs: 100, monitorMs: 20,
        worker: async (run) => { offWorker.calls.push(run.id); return { status: 'completed' }; },
      },
    });
    try {
      await sleep(120);
      const offDb = off.db;
      const offRuns = offDb.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC').all(schedule.id);
      assert.equal(offRuns.length, 1);
      assert.equal(offRuns[0].status, 'queued', 'OFF baseline: due occurrence materialized a queued run only');
      assert.equal(offDb.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 0,
        'OFF baseline must create no prompt');
      assert.equal(offWorker.calls.length, 0, 'OFF baseline must not run a worker');
      assert.equal(off.scheduleExecutor.started, false, 'app reuses the single schedule timer; executor is not started');
      assert.ok(off.scheduleTickTimer, 'OFF baseline still runs the existing schedule tick timer');
      const list = await off.app.request(`http://localhost/api/v1/schedules/${schedule.id}/history`);
      assert.equal(list.status, 200);
      const history = await list.json();
      assert.equal(history.runs[0].status, 'queued', 'API history is honest about the queued-only state');
      assert.equal(history.occurrences[0].status, 'queued');
    } finally {
      clearInterval(off.scheduleTickTimer);
      try { await off.scheduler.stop({ timeoutMs: 1000 }); } catch { /* best effort */ }
      try { off.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
      try { off.db.close(); } catch { /* best effort */ }
    }

    // ---- ON (env = 1): same temp DB reopened; startup tick consumes the run ----
    process.env.SHALL_SCHEDULE_EXECUTOR = '1';
    const onClock = { now: T(DUE) };
    const onWorker = { calls: [] };
    const on = createApp({
      localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
      dbPath: seeded.dbPath, dataDir: dir, autoStartScheduler: true, scheduleNow: () => onClock.now,
      scheduleLateGraceMs: 60_000, scheduleTickMs: 60_000,
      proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
        heartbeatMs: 100, monitorMs: 20,
        worker: async (run) => { onWorker.calls.push(run.id); return { status: 'completed' }; },
      },
    });
    try {
      await waitFor(() => {
        const row = on.db.prepare('SELECT status FROM schedule_runs WHERE schedule_id = ?').get(schedule.id);
        return row?.status === 'succeeded';
      }, 'SHALL_SCHEDULE_EXECUTOR=1 startup tick run succeeded', 4000);
      const prompts = on.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ?').all(projectId);
      assert.equal(prompts.length, 1);
      assert.equal(onWorker.calls.length, 1);
      assert.equal(prompts[0].id, onWorker.calls[0]);
      assert.equal(on.scheduleExecutor.started, false, 'single existing timer; executor.start() is not used');
      // Another 80ms on the same instant must not duplicate anything.
      await sleep(80);
      assert.equal(on.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 1);
      assert.equal(on.db.prepare('SELECT COUNT(*) AS c FROM schedule_runs WHERE schedule_id = ?').get(schedule.id).c, 1);
      assert.equal(onWorker.calls.length, 1);
    } finally {
      clearInterval(on.scheduleTickTimer);
      try { await on.scheduler.stop({ timeoutMs: 1000 }); } catch { /* best effort */ }
      try { on.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
      try { on.db.close(); } catch { /* best effort */ }
    }
  } finally {
    if (savedEnv === undefined) delete process.env.SHALL_SCHEDULE_EXECUTOR;
    else process.env.SHALL_SCHEDULE_EXECUTOR = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===========================================================================
// 3. Due occurrence: one real prompt, idempotent repeated ticks, prompt shape
// ===========================================================================
test('SW-362 independent: a due occurrence runs once; repeated ticks never duplicate prompt/run/worker; prompt is owner-attributed', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 idempotency project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 idempotent digest',
      instructions: '  Independent scheduled instructions for SW-362.  ',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 0, 'schedule tick only queues a run; a prompt appears only after the executor');
    ctx.runtime.scheduler.start();
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);
    // A second executor tick while the schedule run is running and its prompt
    // is still queued (scheduler not yet started) must not claim anything again.
    const duplicateWhileClaimed = ctx.runtime.scheduleExecutor.tick();
    assert.equal(duplicateWhileClaimed.claimed, 0);
    assert.equal(duplicateWhileClaimed.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    const prompt = prompts[0];
    assert.equal(prompt.prompt_text, 'Independent scheduled instructions for SW-362.');
    assert.equal(prompt.title, 'SW-362 idempotent digest');
    assert.equal(prompt.status, 'queued');
    assert.equal(prompt.mode, 'ask');
    assert.equal(prompt.permission_mode, 'auto');
    assert.equal(prompt.backlog_id, 'bl_general');
    assert.equal(JSON.parse(prompt.context_json).initiatingUserId, ctx.actorId);
    const meta = JSON.parse(prompt.metadata_json);
    const run = runRows(ctx, schedule.id)[0];
    assert.equal(meta.commandId, `schedule-executor:${run.idempotency_key}`);
    assert.equal(meta.schedule.version, 1);
    assert.equal(meta.schedule.runId, run.id);
    assert.equal(meta.schedule.scheduleId, schedule.id);
    assert.equal(meta.schedule.occurrenceId, run.occurrence_id);
    assert.equal(meta.schedule.attempt, 1);
    assert.equal(meta.schedule.catchUp, false);
    assert.ok(ctx.db.prepare('SELECT * FROM execution_contexts WHERE prompt_run_id = ?').get(prompt.id));
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get(projectId).c, 1);
    assert.ok((JSON.parse(prompt.steps_json) ?? []).some((step) => step.label === 'Scheduled run'));
    assert.equal(JSON.parse(prompt.context_json).projectId, projectId);

    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'due occurrence succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.workerState.calls[0].id, prompt.id);
    assert.equal(ctx.workerState.calls[0].promptText, prompt.prompt_text);
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id).status, 'succeeded');

    // Repeated ticks at the same instant and later inside the same day must
    // never create a second occurrence, run, prompt, conversation or worker call.
    for (let i = 0; i < 3; i += 1) {
      ctx.runtime.schedules.tick();
      const again = ctx.runtime.scheduleExecutor.tick();
      assert.equal(again.claimed, 0);
      assert.equal(again.promptCreated, 0);
    }
    ctx.clock.now = T('2026-01-01T15:00:00Z');
    for (let i = 0; i < 2; i += 1) {
      ctx.runtime.schedules.tick();
      const again = ctx.runtime.scheduleExecutor.tick();
      assert.equal(again.claimed, 0);
      assert.equal(again.promptCreated, 0);
    }
    await sleep(40);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get(projectId).c, 1);
    const types = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.equal(types.filter((type) => type === 'run_started').length, 1);
    assert.equal(types.filter((type) => type === 'run_succeeded').length, 1);
  });
});

// ===========================================================================
// 4. external_write / requires_approval stays queued, is never executed and
//    never caught up; safe schedule unaffected.
// ===========================================================================
test('SW-362 independent: external_write/requires_approval stay queued across ticks and never catch up', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 approval project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 external write', instructions: 'External write requires explicit approval.',
      actionSafety: 'external_write', overlapPolicy: 'queue', failurePolicy: 'retry',
      failureMaxRetries: 3, missedRunPolicy: 'catch_up_once',
    });
    // external_write + overlap replace is refused at the route.
    let res = await api(ctx, '/api/v1/schedules', {
      method: 'POST',
      body: {
        projectId, title: 'unsafe', timezone: 'UTC', startsAt: DUE,
        recurrence: { freq: 'daily', hour: 9, minute: 0 },
        actionSafety: 'external_write', overlapPolicy: 'replace',
      },
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/unsafe-policy');

    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    let runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].requires_approval, 1);
    assert.equal(runs[0].status, 'queued');
    for (let i = 0; i < 3; i += 1) {
      const s = ctx.runtime.scheduleExecutor.tick();
      assert.equal(s.claimed, 0);
      assert.equal(s.promptCreated, 0);
      assert.ok(s.skippedApproval >= 1, 'summary reports the withheld approval run');
    }
    ctx.runtime.scheduler.start();
    await sleep(60);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');

    // A second due occurrence queues too (overlap=queue), still not consumed.
    ctx.clock.now = T(NEXT_DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(runRows(ctx, schedule.id).length, 2);
    for (let i = 0; i < 2; i += 1) {
      const s = ctx.runtime.scheduleExecutor.tick();
      assert.equal(s.claimed, 0);
      assert.equal(s.promptCreated, 0);
    }
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    // Sleep across several occurrences: external_write NEVER catches up.
    ctx.clock.now = T('2026-01-05T12:00:00Z');
    const missedTick = ctx.runtime.schedules.tick();
    assert.equal(missedTick.catchUps, 0, 'external_write is never caught up');
    assert.ok(missedTick.missed >= 3, 'backlog occurrences are recorded missed, not queued');
    assert.equal(runRows(ctx, schedule.id).length, 2, 'no new run was queued for the missed backlog');
    const backlogMissed = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'missed' ORDER BY rowid ASC").all(schedule.id)
      .map((row) => JSON.parse(row.detail_json));
    assert.ok(backlogMissed.some((event) => event.reason === 'external_write_backlog'));

    // Defence in depth: a safe schedule whose queued run carries
    // requires_approval=1 (DB-level simulation) is also withheld by the executor.
    const safe = await createSchedule(ctx, projectId, {
      title: 'SW-362 approval-flag defence', instructions: 'Safe flagged run must stay queued.',
      startsAt: '2026-01-06T10:00:00Z', recurrence: { freq: 'daily', hour: 10, minute: 0 },
    });
    ctx.clock.now = T('2026-01-06T10:00:00Z');
    ctx.runtime.schedules.tick();
    const safeRun = runRows(ctx, safe.id)[0];
    assert.ok(safeRun);
    assert.equal(safeRun.requires_approval, 0);
    ctx.db.prepare('UPDATE schedule_runs SET requires_approval = 1 WHERE id = ?').run(safeRun.id);
    const withheld = ctx.runtime.scheduleExecutor.tick();
    assert.equal(withheld.claimed, 0);
    assert.equal(withheld.promptCreated, 0);
    assert.ok(withheld.skippedApproval >= 1);
    assert.equal(promptRows(ctx, projectId).length, 0, 'no prompt for any approval-required run');
    assert.equal(ctx.workerState.calls.length, 0);
    assert.equal(runRows(ctx, safe.id)[0].status, 'queued');
    assert.equal(runRows(ctx, schedule.id).length, 2, 'external_write runs remain queued throughout');
    assert.ok(runRows(ctx, schedule.id).every((row) => row.status === 'queued'));
  });
});

// ===========================================================================
// 5. Quiet hours in the schedule timezone (same-day and wrapping), expiry drop
// ===========================================================================
test('SW-362 independent: quiet hours defer to window end in schedule timezone; expiry drops a deferred occurrence', async () => {
  await withRuntime({ clock: '2026-01-02T13:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 quiet project');
    // 09:00 America/New_York (14:00Z, EST) inside quiet 08:00–10:00 local:
    // deferred to 10:00 local (15:00Z) with local fields preserved.
    const preview = await previewSchedule(ctx, projectId, {
      timezone: 'America/New_York', startsAt: '2026-01-02T14:00:00Z',
      recurrence: { freq: 'daily', hour: 9, minute: 0 },
      quietHours: { start: '08:00', end: '10:00' },
      from: '2026-01-02T13:00:00Z', count: 3,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const slots = preview.body.preview.occurrences;
    assert.equal(slots[0].nominalAt, '2026-01-02T14:00:00.000Z');
    assert.equal(slots[0].scheduledFor, '2026-01-02T15:00:00.000Z');
    assert.equal(slots[0].localNominal, '2026-01-02T09:00:00');
    assert.equal(slots[0].localScheduledFor, '2026-01-02T10:00:00');
    assert.equal(slots[0].quietDeferred, true);
    assert.equal(slots[0].utcOffsetMinutes, -300);

    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 quiet schedule', instructions: 'Quiet schedule prompt.',
      timezone: 'America/New_York', startsAt: '2026-01-02T14:00:00Z',
      recurrence: { freq: 'daily', hour: 9, minute: 0 },
      quietHours: { start: '08:00', end: '10:00' },
    });
    assert.deepEqual(schedule.quietHours, { start: '08:00', end: '10:00' });
    assert.equal(schedule.nextOccurrences[0].quietDeferred, true);
    assert.equal(schedule.nextOccurrences[0].scheduledFor, '2026-01-02T15:00:00.000Z');

    // 09:05 local is inside the quiet window: no run queued, no prompt.
    ctx.clock.now = T('2026-01-02T14:05:00Z');
    let tick = ctx.runtime.schedules.tick();
    assert.equal(tick.runsQueued, 0, 'quiet occurrence is not due before its deferred time');
    assert.equal(runRows(ctx, schedule.id).length, 0);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // 10:00 local = window end: the same occurrence (nominal 09:00) is queued.
    ctx.clock.now = T('2026-01-02T15:00:00Z');
    tick = ctx.runtime.schedules.tick();
    assert.equal(tick.runsQueued, 1);
    let runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].catch_up, 0, 'quiet deferral is not a catch-up');
    const occ = occurrenceRows(ctx, schedule.id)[0];
    assert.equal(occ.nominal_at, '2026-01-02T14:00:00.000Z');
    assert.equal(occ.scheduled_for, '2026-01-02T15:00:00.000Z');
    assert.equal(occ.catch_up, 0);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded' && promptRows(ctx, projectId)[0]?.status === 'completed',
      'quiet-deferred occurrence succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.catchUp, false);

    // Wrapping quiet window in Asia/Dubai: 23:00 local → next day 07:00 local.
    const wrap = await previewSchedule(ctx, projectId, {
      timezone: 'Asia/Dubai', startsAt: '2026-01-02T19:00:00Z',
      recurrence: { freq: 'daily', hour: 23, minute: 0 },
      quietHours: { start: '22:00', end: '07:00' },
      from: '2026-01-02T19:00:00Z', count: 2,
    });
    assert.equal(wrap.status, 200, JSON.stringify(wrap.body));
    const wrapSlots = wrap.body.preview.occurrences;
    assert.equal(wrapSlots[0].nominalAt, '2026-01-02T19:00:00.000Z');
    assert.equal(wrapSlots[0].localNominal, '2026-01-02T23:00:00');
    assert.equal(wrapSlots[0].scheduledFor, '2026-01-03T03:00:00.000Z');
    assert.equal(wrapSlots[0].localScheduledFor, '2026-01-03T07:00:00');
    assert.equal(wrapSlots[0].quietDeferred, true);
    assert.equal(wrapSlots[1].nominalAt, '2026-01-03T19:00:00.000Z');
    assert.equal(wrapSlots[1].scheduledFor, '2026-01-04T03:00:00.000Z');

    // A deferral that would land at/after expiry is dropped (never queued).
    const expiring = await previewSchedule(ctx, projectId, {
      timezone: 'Asia/Dubai', startsAt: '2026-01-02T19:00:00Z',
      recurrence: { freq: 'daily', hour: 23, minute: 0 },
      quietHours: { start: '22:00', end: '07:00' },
      expiresAt: '2026-01-03T02:00:00Z',
      from: '2026-01-02T00:00:00Z', count: 3,
    });
    assert.equal(expiring.status, 200, JSON.stringify(expiring.body));
    assert.equal(expiring.body.preview.occurrences.length, 0,
      'quiet-deferred occurrence at/after expiry is not offered');
  });
});

// ===========================================================================
// 6. Overlap skip / queue / replace through the executor
// ===========================================================================
test('SW-362 independent: overlap skip / queue / replace policies decide what the executor materializes', async (t) => {
  for (const policy of ['skip', 'queue', 'replace']) {
    await t.test(`overlap ${policy}`, async () => {
      await withRuntime({ clock: '2026-01-01T08:45:00Z' }, async (ctx) => {
        const projectId = await createProject(ctx, `SW-362 overlap ${policy}`);
        const schedule = await createSchedule(ctx, projectId, {
          title: `SW-362 overlap ${policy}`, instructions: `SW-362 overlap ${policy} prompt.`,
          startsAt: DUE, recurrence: { freq: 'hourly', interval: 1 },
          overlapPolicy: policy, failurePolicy: 'skip',
        });
        ctx.clock.now = T(DUE);
        assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
        // Do not run the executor at 09:00: occurrence #1 stays queued.
        ctx.clock.now = T('2026-01-01T10:00:00Z');
        const second = ctx.runtime.schedules.tick();
        let occurrences = occurrenceRows(ctx, schedule.id);
        let runs = runRows(ctx, schedule.id);
        const firstOccurrence = occurrences.find((row) => row.nominal_at === '2026-01-01T09:00:00.000Z');
        const secondOccurrence = occurrences.find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
        assert.ok(firstOccurrence && secondOccurrence);

        if (policy === 'skip') {
          assert.equal(second.skippedOverlap, 1);
          assert.equal(firstOccurrence.status, 'queued');
          assert.equal(secondOccurrence.status, 'skipped_overlap');
          assert.equal(runs.length, 1);
        } else if (policy === 'queue') {
          assert.equal(second.skippedOverlap, 0);
          assert.equal(firstOccurrence.status, 'queued');
          assert.equal(secondOccurrence.status, 'queued');
          assert.equal(runs.length, 2);
          assert.deepEqual(runs.map((row) => row.status), ['queued', 'queued']);
        } else {
          assert.equal(firstOccurrence.status, 'superseded');
          assert.equal(secondOccurrence.status, 'queued');
          assert.equal(runs.length, 2);
          assert.equal(runs[0].status, 'cancelled');
          assert.match(runs[0].error, /superseded by overlap policy/);
          assert.equal(runs[1].status, 'queued');
        }

        const summary = ctx.runtime.scheduleExecutor.tick();
        assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
        assert.equal(summary.claimed, policy === 'queue' ? 2 : 1);
        assert.equal(summary.promptCreated, policy === 'queue' ? 2 : 1);
        const prompts = promptRows(ctx, projectId);
        assert.equal(prompts.length, policy === 'queue' ? 2 : 1);
        if (policy === 'replace') {
          const replacementOccurrenceId = runs[1].occurrence_id;
          assert.equal(JSON.parse(prompts[0].metadata_json).schedule.occurrenceId, replacementOccurrenceId);
          assert.equal(JSON.parse(prompts[0].metadata_json).schedule.runId, runs[1].id);
        }
        ctx.runtime.scheduler.start();
        await waitFor(() => {
          const rr = runRows(ctx, schedule.id);
          return rr.filter((row) => row.status === 'succeeded').length === (policy === 'queue' ? 2 : 1);
        }, `overlap ${policy} runs succeeded`);
        assert.equal(ctx.workerState.calls.length, policy === 'queue' ? 2 : 1);
        runs = runRows(ctx, schedule.id);
        if (policy === 'replace') {
          assert.equal(runs[0].status, 'cancelled');
          assert.equal(ctx.workerState.calls.some((call) => call.id === prompts[0].id), true);
          assert.equal(promptRows(ctx, projectId).length, 1, 'superseded occurrence never materialized a prompt');
        }
        if (policy === 'skip') {
          assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === secondOccurrence.id).status, 'skipped_overlap');
          assert.equal(runRows(ctx, schedule.id).length, 1);
        }
      });
    });
  }
});

// ===========================================================================
// 6b. Overlap replace cancels an already-materialized prompt for the stale run
// ===========================================================================
test('SW-362 independent: overlap replace cancels a queued linked schedule prompt and only the replacement prompt runs', async () => {
  await withRuntime({ clock: '2026-01-01T08:45:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 overlap replace materialized');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 replace live prompt', instructions: 'SW-362 replace live prompt instructions.',
      startsAt: DUE, recurrence: { freq: 'hourly', interval: 1 }, overlapPolicy: 'replace',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    // Materialize prompt #1 while the scheduler is NOT started (still queued).
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1);
    assert.equal(first.promptCreated, 1);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].status, 'queued');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');

    // The next occurrence replaces the open one: run #1 is cancelled and the
    // occurrence superseded; the executor must cancel the linked prompt.
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    ctx.runtime.schedules.tick();
    let runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].status, 'cancelled');
    assert.equal(runs[1].status, 'queued');
    const second = ctx.runtime.scheduleExecutor.tick();
    assert.equal(second.errors.length, 0, JSON.stringify(second.errors));
    assert.equal(second.promptsCancelled, 1);
    assert.equal(second.claimed, 1);
    assert.equal(second.promptCreated, 1);
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0].status, 'cancelled', 'prompt linked to the cancelled schedule run is cancelled');
    assert.equal(prompts[1].status, 'queued');
    assert.equal(JSON.parse(prompts[1].metadata_json).schedule.occurrenceId, runs[1].occurrence_id);
    assert.equal(JSON.parse(prompts[1].metadata_json).schedule.runId, runs[1].id);

    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[1]?.status === 'completed', 'replacement prompt succeeded');
    assert.equal(ctx.workerState.calls.length, 1, 'only the replacement prompt reached the worker');
    assert.equal(ctx.workerState.calls[0].id, prompts[1].id);
    assert.equal(promptRows(ctx, projectId)[0].status, 'cancelled');
    await sleep(30);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 2);
  });
});

// ===========================================================================
// 6c. Expiry cancels a queued run before materialization
// ===========================================================================
test('SW-362 independent: schedule expiry cancels a queued run and never creates a prompt', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 expiry project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 expiring schedule', instructions: 'SW-362 expiring instructions.',
      startsAt: DUE, expiresAt: '2026-01-01T09:30:00Z',
    });
    assert.equal(schedule.nextOccurrences.length, 1);
    assert.equal(schedule.nextOccurrences[0].nominalAt, '2026-01-01T09:00:00.000Z');
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');

    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const expired = ctx.runtime.scheduleExecutor.tick();
    assert.equal(expired.errors.length, 0, JSON.stringify(expired.errors));
    assert.equal(expired.claimed, 0);
    assert.ok(expired.expiredCancelled >= 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'cancelled');
    assert.equal(runRows(ctx, schedule.id)[0].error, 'schedule expired',
      'W362-F4 fixed: the expiry cancellation reason is persisted on the cancelled run');
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'cancelled');
    assert.ok(ctx.db.prepare("SELECT 1 FROM schedule_events WHERE schedule_id = ? AND type = 'run_cancelled'").get(schedule.id),
      'expiry records the run_cancelled ledger event');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    assert.equal(ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId }).status, 'expired');
    ctx.runtime.schedules.tick();
    assert.equal(runRows(ctx, schedule.id).length, 1, 'an expired schedule queues no new run');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);
  });
});

// ===========================================================================
// 7. Bounded retry, retries exhausted
// ===========================================================================
test('SW-362 independent: bounded retry creates attempt 2/3 and exhausts at failureMaxRetries=2', async () => {
  await withRuntime({
    clock: '2026-01-01T08:00:00Z',
    worker: async () => ({ status: 'failed', error: 'SW-362 independent synthetic worker failure' }),
  }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 retry project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 retry schedule', instructions: 'SW-362 retry instructions.',
      failurePolicy: 'retry', failureMaxRetries: 2,
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    ctx.runtime.scheduler.start();
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitForRuns(ctx, schedule.id, 2, 0, 'attempt 2 queued after first failure');
    await waitFor(() => promptRows(ctx, projectId)[0]?.status === 'failed', 'attempt 1 prompt failed');
    let runs = runRows(ctx, schedule.id);
    assert.deepEqual(runs.map((row) => row.status), ['failed', 'queued']);
    assert.match(runs[0].error, /SW-362 independent synthetic worker failure/);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);

    // S-03: attempt 2 is gated until its persisted nextRetryAt; an early tick
    // claims nothing and only the due tick consumes it.
    const retryGate = () => {
      const row = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_scheduled' ORDER BY rowid DESC LIMIT 1").get(schedule.id);
      return Date.parse(JSON.parse(row.detail_json).nextRetryAt);
    };
    assert.ok(retryGate() > ctx.clock.now, 'retry 2 backoff is in the future');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'no claim before nextRetryAt');
    ctx.clock.now = retryGate();
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitForRuns(ctx, schedule.id, 3, 1, 'attempt 3 queued after second failure');
    await waitFor(() => promptRows(ctx, projectId)[1]?.status === 'failed', 'attempt 2 prompt failed');
    runs = runRows(ctx, schedule.id);
    assert.deepEqual(runs.map((row) => row.status), ['failed', 'failed', 'queued']);
    assert.equal(ctx.workerState.calls.length, 2);

    assert.ok(retryGate() > ctx.clock.now, 'retry 3 backoff is in the future');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'no claim before nextRetryAt');
    ctx.clock.now = retryGate();
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => {
      const rr = runRows(ctx, schedule.id);
      const prompts = promptRows(ctx, projectId);
      const occurrence = occurrenceRows(ctx, schedule.id)[0];
      return rr.length === 3 && rr.every((row) => row.status === 'failed')
        && prompts.length === 3 && prompts.every((row) => row.status === 'failed')
        && occurrence?.status === 'failed';
    }, 'third failure exhausts retries');
    assert.equal(ctx.workerState.calls.length, 3);
    await sleep(40);
    const exhausted = ctx.runtime.scheduleExecutor.tick();
    assert.equal(exhausted.claimed, 0);
    assert.equal(exhausted.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id).length, 3, 'no fourth attempt');
    assert.equal(promptRows(ctx, projectId).length, 3);
    assert.equal(ctx.workerState.calls.length, 3);
    const eventTypes = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.equal(eventTypes.filter((type) => type === 'retry_queued').length, 2);
    assert.equal(eventTypes.filter((type) => type === 'retries_exhausted').length, 1);
    assert.equal(eventTypes.filter((type) => type === 'run_failed').length, 3);
    const state = ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(state.state, 'active', 'retry exhaustion leaves the schedule active for its next occurrence');
  });
});

// ===========================================================================
// 8. Failure policy pause freezes; skip keeps schedule active and runs next day
// ===========================================================================
test('SW-362 independent: failure policy pause freezes without retry; skip keeps schedule active and runs the next occurrence', async () => {
  // pause
  await withRuntime({ worker: async () => ({ status: 'failed', error: 'SW-362 pause policy failure' }) }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 failure pause project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 failure pause', instructions: 'SW-362 failure pause instructions.',
      failurePolicy: 'pause', failureMaxRetries: 5,
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    ctx.runtime.scheduler.start();
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => {
      const row = ctx.db.prepare('SELECT state, pause_reason FROM schedules WHERE id = ?').get(schedule.id);
      return row?.state === 'paused' && row.pause_reason === 'failure_policy'
        && promptRows(ctx, projectId)[0]?.status === 'failed';
    }, 'failure policy pause froze the schedule');
    assert.equal(runRows(ctx, schedule.id).length, 1, 'pause policy creates no retry run');
    assert.equal(ctx.workerState.calls.length, 1);
    const paused = ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(paused.pauseReason, 'failure_policy');
    assert.equal(paused.revision, 2);
    ctx.clock.now = T(NEXT_DUE);
    ctx.runtime.schedules.tick();
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 0, 'paused schedule produces no new run');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  });

  // skip
  await withRuntime({
    worker: async (run, _ctx, index) => (index === 0
      ? { status: 'failed', error: 'SW-362 first occurrence failed' }
      : { status: 'completed', output: 'SW-362 second occurrence ok' }),
  }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 failure skip project');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 failure skip', instructions: 'SW-362 failure skip instructions.',
      failurePolicy: 'skip',
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    ctx.runtime.scheduler.start();
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'failed'
      && promptRows(ctx, projectId)[0]?.status === 'failed', 'first skip-policy failure recorded');
    assert.equal(runRows(ctx, schedule.id).length, 1);
    const state = ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(state.state, 'active', 'skip policy keeps the schedule active');
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'failed');
    ctx.clock.now = T(NEXT_DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[1]?.status === 'completed', 'next occurrence succeeded after skip-policy failure');
    assert.deepEqual(runRows(ctx, schedule.id).map((row) => row.status), ['failed', 'succeeded']);
    assert.equal(ctx.workerState.calls.length, 2);
    assert.equal(promptRows(ctx, projectId).length, 2);
  });
});

// ===========================================================================
// 9. Missed-run catch_up_once vs skip
// ===========================================================================
test('SW-362 independent: catch_up_once queues only the latest missed safe occurrence; missedRunPolicy skip queues none', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 catchup project');
    const catchUp = await createSchedule(ctx, projectId, {
      title: 'SW-362 catchup once', instructions: 'SW-362 catchup instructions.',
      missedRunPolicy: 'catch_up_once',
    });
    const skip = await createSchedule(ctx, projectId, {
      title: 'SW-362 catchup skip', instructions: 'SW-362 skip-missed instructions.',
      missedRunPolicy: 'skip',
    });
    // Jump across three missed occurrences (Jan 1, 2, 3 09:00Z) to Jan 3 12:00Z.
    ctx.clock.now = T('2026-01-03T12:00:00Z');
    const tick = ctx.runtime.schedules.tick();
    assert.equal(tick.catchUps, 1);
    assert.equal(tick.runsQueued, 1);

    const catchUpOccurrences = occurrenceRows(ctx, catchUp.id);
    const missed = catchUpOccurrences.filter((row) => row.status === 'missed');
    const queued = catchUpOccurrences.filter((row) => row.status === 'queued');
    assert.equal(missed.length, 2, 'only older missed occurrences stay missed');
    assert.equal(queued.length, 1);
    assert.equal(queued[0].nominal_at, '2026-01-03T09:00:00.000Z', 'latest missed occurrence is the catch-up');
    assert.equal(queued[0].catch_up, 1);
    const catchUpRun = runRows(ctx, catchUp.id)[0];
    assert.equal(catchUpRun.catch_up, 1);
    assert.equal(catchUpRun.occurrence_id, queued[0].id);

    // missedRunPolicy=skip: all three missed, zero runs.
    const skipOccurrences = occurrenceRows(ctx, skip.id);
    assert.equal(skipOccurrences.filter((row) => row.nominal_at <= '2026-01-03T09:00:00.000Z').length, 3);
    assert.equal(skipOccurrences.filter((row) => row.nominal_at <= '2026-01-03T09:00:00.000Z').every((row) => row.status === 'missed'), true);
    assert.equal(runRows(ctx, skip.id).length, 0, 'missedRunPolicy skip never queues a run');

    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1, 'only the safe catch-up materialized a prompt');
    const meta = JSON.parse(prompts[0].metadata_json);
    assert.equal(meta.schedule.catchUp, true);
    assert.equal(meta.schedule.scheduleId, catchUp.id);
    assert.equal(meta.schedule.occurrenceId, catchUpRun.occurrence_id);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, catchUp.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'catch-up occurrence succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
    // Repeated tick at the same instant is idempotent: no second catch-up.
    ctx.runtime.schedules.tick();
    const again = ctx.runtime.scheduleExecutor.tick();
    assert.equal(again.claimed, 0);
    assert.equal(runRows(ctx, catchUp.id).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  });
});

// ===========================================================================
// 9b. Observation probe: a catch-up at wake is queued before an on-time
//     occurrence in the same tick; default overlap=skip skips the on-time one.
// ===========================================================================
test('SW-362 independent observation probe: catch-up precedence at wake skips the same-tick on-time occurrence under overlap skip', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 catchup overlap probe');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 catchup overlap probe', instructions: 'SW-362 catchup overlap probe instructions.',
    });
    // Wake at 09:00:30Z on Jan 3: Jan 1 and Jan 2 are overdue; Jan 3 09:00 is
    // still on time because it is 30s old, inside the 60s default late grace.
    ctx.clock.now = T('2026-01-03T09:00:30Z');
    const tick = ctx.runtime.schedules.tick();
    assert.equal(tick.catchUps, 1);
    assert.equal(tick.queued, 1);
    assert.ok(tick.missed >= 1);
    const occurrences = occurrenceRows(ctx, schedule.id);
    const day2 = occurrences.find((row) => row.nominal_at === '2026-01-02T09:00:00.000Z');
    const day3 = occurrences.find((row) => row.nominal_at === '2026-01-03T09:00:00.000Z');
    assert.equal(day2.status, 'queued', 'latest missed occurrence (Jan 2) is the catch-up');
    assert.equal(day2.catch_up, 1);
    assert.equal(day3.status, 'skipped_overlap',
      'OBSERVATION: the on-time Jan 3 occurrence is treated as overlapping the same-tick catch-up and skipped');
    assert.equal(tick.skippedOverlap, 1);
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].occurrence_id, day2.id);
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.catchUp, true);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'catch-up precedence probe ran the catch-up');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1, 'the same-tick on-time occurrence produced no prompt');
  });
});

// ===========================================================================
// 10. DST spring-forward gap (preview + execution)
// ===========================================================================
test('SW-362 independent: DST spring-forward gap moves 02:30 New York to 03:30 local (07:30Z) and executes once', async () => {
  await withRuntime({ clock: '2026-03-07T06:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 DST gap project');
    const body = {
      timezone: 'America/New_York', startsAt: '2026-03-07T07:30:00Z',
      recurrence: { freq: 'daily', hour: 2, minute: 30 },
      from: '2026-03-07T00:00:00Z', count: 3,
    };
    const preview = await previewSchedule(ctx, projectId, body);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const slots = preview.body.preview.occurrences;
    assert.equal(slots[0].nominalAt, '2026-03-07T07:30:00.000Z');
    assert.equal(slots[0].localNominal, '2026-03-07T02:30:00');
    assert.equal(slots[0].utcOffsetMinutes, -300);
    assert.equal(slots[1].nominalAt, '2026-03-08T07:30:00.000Z', 'gap wall time resolves forward');
    assert.equal(slots[1].localNominal, '2026-03-08T03:30:00', '02:30 gap → 03:30 local');
    assert.equal(slots[1].utcOffsetMinutes, -240);
    assert.equal(slots[1].quietDeferred, false);
    assert.equal(slots[2].nominalAt, '2026-03-09T06:30:00.000Z', 'after DST the 02:30 local slot is back to 06:30Z');
    assert.equal(slots[2].localNominal, '2026-03-09T02:30:00');

    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 DST gap schedule', instructions: 'SW-362 DST gap instructions.',
      timezone: 'America/New_York', startsAt: '2026-03-07T07:30:00Z',
      recurrence: { freq: 'daily', hour: 2, minute: 30 },
    });
    assert.equal(schedule.nextOccurrences[1].nominalAt, '2026-03-08T07:30:00.000Z');
    assert.equal(schedule.nextOccurrences[1].localNominal, '2026-03-08T03:30:00');

    ctx.clock.now = T('2026-03-07T07:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'DST eve occurrence succeeded');

    ctx.clock.now = T('2026-03-08T07:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[1]?.status === 'completed', 'DST gap occurrence succeeded');
    const occurrences = occurrenceRows(ctx, schedule.id);
    assert.equal(occurrences[1].nominal_at, '2026-03-08T07:30:00.000Z');
    assert.equal(occurrences[1].scheduled_for, '2026-03-08T07:30:00.000Z');
    assert.equal(occurrences[1].status, 'succeeded');
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(ctx.workerState.calls.length, 2);
    assert.equal(promptRows(ctx, projectId).length, 2);
  });
});

// ===========================================================================
// 11. DST fall-back fold (preview + execution; only one occurrence at 01:30)
// ===========================================================================
test('SW-362 independent: DST fall-back fold chooses the earlier 01:30 New York instant (05:30Z) and does not double-fire', async () => {
  await withRuntime({ clock: '2026-11-01T00:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 DST fold project');
    const preview = await previewSchedule(ctx, projectId, {
      timezone: 'America/New_York', startsAt: '2026-11-01T05:30:00Z',
      recurrence: { freq: 'daily', hour: 1, minute: 30 },
      from: '2026-11-01T00:00:00Z', count: 3,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const slots = preview.body.preview.occurrences;
    assert.equal(slots[0].nominalAt, '2026-11-01T05:30:00.000Z', 'ambiguous 01:30 chooses EDT (earlier) instant');
    assert.equal(slots[0].localNominal, '2026-11-01T01:30:00');
    assert.equal(slots[0].utcOffsetMinutes, -240);
    assert.equal(slots[1].nominalAt, '2026-11-02T06:30:00.000Z', 'next day is EST 06:30Z');
    assert.equal(slots[1].localNominal, '2026-11-02T01:30:00');
    assert.equal(slots[1].utcOffsetMinutes, -300);
    assert.equal(slots[2].nominalAt, '2026-11-03T06:30:00.000Z');

    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 DST fold schedule', instructions: 'SW-362 DST fold instructions.',
      timezone: 'America/New_York', startsAt: '2026-11-01T05:30:00Z',
      recurrence: { freq: 'daily', hour: 1, minute: 30 },
    });
    assert.equal(schedule.nextOccurrences[0].nominalAt, '2026-11-01T05:30:00.000Z');
    assert.equal(schedule.nextOccurrences[0].localNominal, '2026-11-01T01:30:00');

    ctx.clock.now = T('2026-11-01T05:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'fold occurrence succeeded');

    // 06:30Z is the second wall-clock occurrence of 01:30 (EST). It must not
    // produce another run for the same day; the next run is Nov 2 06:30Z.
    ctx.clock.now = T('2026-11-01T06:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 0, 'fold does not double-fire');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    await sleep(40);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);

    ctx.clock.now = T('2026-11-02T06:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[1]?.status === 'completed', 'day after fold occurrence succeeded');
    const occurrences = occurrenceRows(ctx, schedule.id);
    assert.deepEqual(occurrences.filter((row) => row.status === 'succeeded').map((row) => row.nominal_at),
      ['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
    assert.equal(occurrences.some((row) => row.nominal_at === '2026-11-01T06:30:00.000Z'), false,
      'the second 01:30 fold wall time must not become an extra occurrence');
    assert.equal(ctx.workerState.calls.length, 2);
  });
});

// ===========================================================================
// 12. Stop-control pause barrier blocks materialization (and recovery)
// ===========================================================================
test('SW-362 independent: stop-control pause barrier defers schedule prompt materialization; resume executes the same queued run once', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z', fakeV7Clock: true }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 stop barrier materialize');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 barrier materialize', instructions: 'SW-362 barrier materialize instructions.',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    const pause = await api(ctx, '/api/v1/v7/stop-control/request', {
      method: 'POST', body: { kind: 'pause', scope: { type: 'global' }, reason: 'SW-362 operator hold' },
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    assert.equal(pause.body.barrier.kind, 'pause');
    assert.equal(pause.body.view.display, 'paused');

    const blocked = ctx.runtime.scheduleExecutor.tick();
    assert.equal(blocked.claimed, 0, 'a barrier-deferred claim is rolled back, not counted as claimed');
    assert.equal(blocked.promptCreated, 0);
    assert.equal(blocked.failures, 0, 'operator hold is not a failed attempt');
    assert.equal(blocked.barrierDeferred, 1);
    assert.equal(blocked.errors.length, 0, JSON.stringify(blocked.errors));
    assert.equal(promptRows(ctx, projectId).length, 0, 'DB trigger blocked prompt materialization');
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1, 'no retry attempt is created for a transient operator hold');
    assert.equal(runs[0].status, 'queued', 'the original run stays queued for after resume');
    assert.equal(runs[0].attempt, 1);
    assert.equal(runs[0].error, null);
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(ctx.workerState.calls.length, 0);

    // Resume through the real stop-control routes (digest-bound reauth).
    const preview = await api(ctx, '/api/v1/v7/stop-control/preview-resume', { method: 'POST', body: {} });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api(ctx, '/api/v1/v7/stop-control/resume', {
      method: 'POST',
      body: { confirm: true, reauthorization: { id: 'sw362-reauth-materialize', grantedAt: ctx.clock.now, digest: preview.body.resumeToken } },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);

    ctx.runtime.scheduler.start();
    const retried = ctx.runtime.scheduleExecutor.tick();
    assert.equal(retried.errors.length, 0, JSON.stringify(retried.errors));
    assert.equal(retried.claimed, 1);
    assert.equal(retried.promptCreated, 1);
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'retry after barrier resume succeeded');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.deepEqual(runRows(ctx, schedule.id).map((row) => row.status), ['succeeded']);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 1);
  });
});

// ===========================================================================
// 13. Stop-control pause barrier blocks the scheduler claim of a materialized
//     schedule prompt (and releases it once resumed)
// ===========================================================================
test('SW-362 independent: stop-control pause barrier blocks claim of a materialized schedule prompt until resume', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z', fakeV7Clock: true }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 stop barrier claim');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 barrier claim', instructions: 'SW-362 barrier claim instructions.',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    // Materialize the prompt while the scheduler is not started.
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1);
    assert.equal(first.promptCreated, 1);
    const promptRow = promptRows(ctx, projectId)[0];
    assert.equal(promptRow.status, 'queued');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');

    const pause = await api(ctx, '/api/v1/v7/stop-control/request', {
      method: 'POST', body: { kind: 'pause', scope: { type: 'global' }, reason: 'SW-362 claim hold' },
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    ctx.runtime.scheduler.start();
    await sleep(150);
    assert.equal(promptRows(ctx, projectId)[0].status, 'queued', 'barrier must block the scheduler claim');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running', 'schedule run stays claimed/running while claim is blocked');
    assert.equal(ctx.workerState.calls.length, 0, 'barrier prevents the worker from starting');
    const failedTick = ctx.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'scheduler.tick_failed' ORDER BY rowid DESC LIMIT 1").get();
    assert.ok(failedTick, 'scheduler recorded the blocked claim as a tick failure');
    assert.match(JSON.parse(failedTick.payload_json).error, /stop control barrier active/i);
    assert.equal(promptRows(ctx, projectId).length, 1);

    const preview = await api(ctx, '/api/v1/v7/stop-control/preview-resume', { method: 'POST', body: {} });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const resumed = await api(ctx, '/api/v1/v7/stop-control/resume', {
      method: 'POST',
      body: { confirm: true, reauthorization: { id: 'sw362-reauth-claim', grantedAt: ctx.clock.now, digest: preview.body.resumeToken } },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);

    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'claimed schedule prompt completed after resume');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.workerState.calls[0].id, promptRow.id);
    assert.equal(promptRows(ctx, projectId).length, 1, 'no replacement prompt was created');
    assert.equal(runRows(ctx, schedule.id).length, 1);
  });
});

// ===========================================================================
// 14. Repeated stop-control barrier ticks: fixed W362-F1 (hold, not a failure)
// ===========================================================================
test('SW-362 independent: repeated barrier-blocked ticks keep the run queued; resume executes the same run exactly once', async () => {
  await withRuntime({ clock: '2026-01-01T08:00:00Z', fakeV7Clock: true }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 stop barrier retry probe');
    const schedule = await createSchedule(ctx, projectId, {
      title: 'SW-362 barrier retry probe', instructions: 'SW-362 barrier retry probe instructions.',
      failurePolicy: 'retry', failureMaxRetries: 1,
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    const pause = await api(ctx, '/api/v1/v7/stop-control/request', {
      method: 'POST', body: { kind: 'pause', scope: { type: 'global' }, reason: 'SW-362 long operator hold' },
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));

    // Three executor ticks while the operator pause is active (the production
    // opt-in timer would tick every ~30s): every blocked materialization is an
    // operator hold, not a failed attempt, so no retry budget is consumed.
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.failures, 0);
    assert.equal(first.claimed, 0);
    assert.equal(first.barrierDeferred, 1);
    assert.deepEqual(runRows(ctx, schedule.id).map((row) => row.status), ['queued']);
    const second = ctx.runtime.scheduleExecutor.tick();
    assert.equal(second.failures, 0);
    assert.equal(second.claimed, 0);
    assert.equal(second.barrierDeferred, 1);
    const third = ctx.runtime.scheduleExecutor.tick();
    assert.equal(third.barrierDeferred, 1);
    assert.deepEqual(runRows(ctx, schedule.id).map((row) => row.status), ['queued'],
      'W362-F1 fixed: no retry attempts are burned by a transient operator hold');
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(runRows(ctx, schedule.id)[0].error, null);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    const heldEvents = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.equal(heldEvents.filter((type) => type === 'run_failed').length, 0);
    assert.equal(heldEvents.filter((type) => type === 'retry_queued').length, 0);
    assert.equal(heldEvents.filter((type) => type === 'retries_exhausted').length, 0);

    // Releasing the barrier lets the same queued run execute exactly once.
    const preview = await api(ctx, '/api/v1/v7/stop-control/preview-resume', { method: 'POST', body: {} });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const resumed = await api(ctx, '/api/v1/v7/stop-control/resume', {
      method: 'POST',
      body: { confirm: true, reauthorization: { id: 'sw362-reauth-probe', grantedAt: ctx.clock.now, digest: preview.body.resumeToken } },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    ctx.runtime.scheduler.start();
    const after = ctx.runtime.scheduleExecutor.tick();
    assert.equal(after.errors.length, 0, JSON.stringify(after.errors));
    assert.equal(after.claimed, 1, 'the held queued run executes after the barrier is lifted');
    assert.equal(after.promptCreated, 1);
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'held occurrence ran after barrier resume');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    const eventTypes = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.equal(eventTypes.filter((type) => type === 'retries_exhausted').length, 0);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 1);
  });
});

// ===========================================================================
// 15. Schedule update invalidation: pending occurrences are cancelled by rule
//     edits; a queued old-grid occurrence is revalidated before execution
// ===========================================================================
test('SW-362 independent: schedule update invalidates old pending occurrences; a queued old-grid occurrence is cancelled before it can run', async () => {
  // (a) Pending occurrences are reconciled/cancelled on a timezone edit.
  await withRuntime({ clock: '2026-01-01T08:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 update pending invalidation');
    const created = await createSchedule(ctx, projectId, {
      title: 'SW-362 update target', instructions: 'SW-362 original instructions.',
    });
    assert.deepEqual(created.nextOccurrences.map((slot) => slot.nominalAt),
      ['2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z']);

    // Title-only edit: revision bumps, rule shape is unchanged, no reschedule.
    let res = await api(ctx, `/api/v1/schedules/${created.id}`, {
      method: 'PATCH', body: { title: 'SW-362 update target renamed', expectedRevision: 1 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.schedule.revision, 2);
    assert.deepEqual(res.body.schedule.nextOccurrences.map((slot) => slot.nominalAt),
      ['2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z']);
    assert.equal(occurrenceRows(ctx, created.id).every((row) => row.status === 'pending'), true);

    // Timezone edit moves the same 09:00 wall time to Asia/Dubai (05:00Z):
    // all three old pending occurrences are cancelled, not left queueable.
    res = await api(ctx, `/api/v1/schedules/${created.id}`, {
      method: 'PATCH', body: { timezone: 'Asia/Dubai', expectedRevision: 2 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.schedule.revision, 3);
    assert.equal(res.body.schedule.timezone, 'Asia/Dubai');
    assert.deepEqual(res.body.schedule.nextOccurrences.map((slot) => slot.nominalAt),
      ['2026-01-02T05:00:00.000Z', '2026-01-03T05:00:00.000Z', '2026-01-04T05:00:00.000Z']);
    assert.equal(res.body.schedule.nextOccurrences.every((slot) => slot.localNominal.endsWith('T09:00:00')), true);
    const oldPending = ctx.db.prepare("SELECT COUNT(*) AS n FROM schedule_occurrences WHERE schedule_id = ? AND nominal_at IN ('2026-01-01T09:00:00.000Z','2026-01-02T09:00:00.000Z','2026-01-03T09:00:00.000Z') AND status = 'pending'").get(created.id).n;
    assert.equal(oldPending, 0, 'no old-grid pending occurrence stays pending after the timezone edit');
    const oldCancelled = ctx.db.prepare("SELECT COUNT(*) AS n FROM schedule_occurrences WHERE schedule_id = ? AND nominal_at IN ('2026-01-01T09:00:00.000Z','2026-01-02T09:00:00.000Z','2026-01-03T09:00:00.000Z') AND status = 'cancelled'").get(created.id).n;
    assert.equal(oldCancelled, 3);
    const events = ctx.db.prepare('SELECT type, detail_json FROM schedule_events WHERE schedule_id = ?').all(created.id);
    assert.ok(events.some((event) => event.type === 'updated' && JSON.parse(event.detail_json).ruleChanged === true));
    assert.ok(events.some((event) => event.type === 'cancelled' && JSON.parse(event.detail_json).reason === 'rescheduled'));
    // Stale expectedRevision is rejected as 409 without changing revision.
    res = await api(ctx, `/api/v1/schedules/${created.id}`, {
      method: 'PATCH', body: { title: 'stale update', expectedRevision: 2 },
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/stale-revision');

    // The new 09:00 Dubai rule executes at 05:00Z Jan 2; old cancelled slots
    // never become runs.
    ctx.clock.now = T('2026-01-02T05:00:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, created.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'updated Dubai schedule occurrence succeeded');
    const runOccurrence = occurrenceRows(ctx, created.id).find((row) => row.id === runRows(ctx, created.id)[0].occurrence_id);
    assert.equal(runOccurrence.nominal_at, '2026-01-02T05:00:00.000Z');
    assert.equal(runOccurrence.status, 'succeeded');
    assert.equal(runRows(ctx, created.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
  });

  // (b) W362-F2 fixed: an occurrence already queued BEFORE the rule edit is
  // re-validated against the current rule before it can be claimed. The stale
  // old-grid occurrence is cancelled, so the new 10:00 occurrence is not
  // blocked by it under overlapPolicy=skip.
  await withRuntime({ clock: '2026-01-01T08:45:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 update queued probe');
    const created = await createSchedule(ctx, projectId, {
      title: 'SW-362 queued old-grid probe', instructions: 'SW-362 queued old-grid probe instructions.',
      overlapPolicy: 'skip', failurePolicy: 'retry',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1); // old 09:00 occurrence queued
    const oldOccurrence = occurrenceRows(ctx, created.id).find((row) => row.nominal_at === '2026-01-01T09:00:00.000Z');
    assert.equal(oldOccurrence.status, 'queued');
    const oldRun = runRows(ctx, created.id)[0];
    assert.equal(oldRun.status, 'queued');

    // Owner moves the schedule from 09:00 to 10:00 with the real PATCH route
    // before the executor consumes the already-queued 09:00 occurrence.
    let res = await api(ctx, `/api/v1/schedules/${created.id}`, {
      method: 'PATCH', body: { recurrence: { freq: 'daily', hour: 10, minute: 0 }, expectedRevision: 1 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.schedule.revision, 2);
    assert.equal(res.body.schedule.recurrence.hour, 10);
    const stillQueued = runRows(ctx, created.id)[0];
    assert.equal(stillQueued.id, oldRun.id);
    assert.equal(stillQueued.status, 'queued',
      'revalidation happens in the executor tick, not inside the PATCH transaction');

    // Before any claim the executor revalidates queued work against the
    // current rule and cancels the stale old-grid run/occurrence.
    const reconcile = ctx.runtime.scheduleExecutor.tick();
    assert.equal(reconcile.errors.length, 0, JSON.stringify(reconcile.errors));
    assert.equal(reconcile.claimed, 0);
    assert.equal(reconcile.promptCreated, 0);
    assert.equal(reconcile.ruleStaleCancelled, 1);
    const oldAfterReconcile = runRows(ctx, created.id)[0];
    assert.equal(oldAfterReconcile.status, 'cancelled');
    assert.match(oldAfterReconcile.error, /rule changed/i);
    assert.equal(occurrenceRows(ctx, created.id).find((row) => row.id === oldOccurrence.id).status, 'cancelled');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    // At the NEW 10:00 due time the stale blocker is gone: the new occurrence
    // queues and runs once under the edited rule.
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const atNewTime = ctx.runtime.schedules.tick();
    assert.equal(atNewTime.skippedOverlap, 0, 'the stale queued occurrence must not overlap-skip the new slot');
    assert.equal(atNewTime.runsQueued, 1);
    const newOccurrence = occurrenceRows(ctx, created.id).find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
    assert.equal(newOccurrence.status, 'queued');

    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    const promptMeta = JSON.parse(promptRows(ctx, projectId)[0].metadata_json);
    assert.equal(promptMeta.schedule.occurrenceId, newOccurrence.id);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, created.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'new-rule occurrence executed after rule edit');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(occurrenceRows(ctx, created.id).find((row) => row.id === oldOccurrence.id).status, 'cancelled');
    assert.equal(occurrenceRows(ctx, created.id).find((row) => row.id === newOccurrence.id).status, 'succeeded');

    // The next day's occurrence follows the new 10:00 rule and runs once.
    ctx.clock.now = T('2026-01-02T10:00:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => runRows(ctx, created.id)[2]?.status === 'succeeded'
      && promptRows(ctx, projectId)[1]?.status === 'completed', 'new-rule next-day occurrence succeeded');
    assert.equal(ctx.workerState.calls.length, 2);
    assert.equal(promptRows(ctx, projectId).length, 2);
  });
});

// ===========================================================================
// 16. IANA timezone / locale independence / half-hour offset / invalid zones
// ===========================================================================
test('SW-362 independent: IANA timezone correctness (half-hour offset), invalid-zone rejection, locale/TZ-independent preview, execution in zone', async () => {
  await withRuntime({ clock: '2026-01-01T00:00:00Z' }, async (ctx) => {
    const projectId = await createProject(ctx, 'SW-362 timezone project');
    let res = await previewSchedule(ctx, projectId, {
      timezone: '+04:00', startsAt: '2026-01-01T05:00:00Z', recurrence: { freq: 'daily' },
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/invalid-timezone');
    assert.equal(res.body.details.field, 'timezone');
    res = await previewSchedule(ctx, projectId, {
      timezone: 'Mars/Olympus', startsAt: '2026-01-01T05:00:00Z', recurrence: { freq: 'daily' },
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/invalid-timezone');

    // Asia/Kolkata is UTC+05:30 year-round: 09:00 local = 03:30Z.
    const tzBody = {
      timezone: 'Asia/Kolkata', startsAt: '2026-01-01T03:30:00Z',
      recurrence: { freq: 'daily' }, from: '2026-01-01T00:00:00Z', count: 2,
    };
    res = await previewSchedule(ctx, projectId, tzBody);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const firstPreview = res.body.preview;
    assert.equal(firstPreview.timezone, 'Asia/Kolkata');
    assert.equal(firstPreview.occurrences[0].nominalAt, '2026-01-01T03:30:00.000Z');
    assert.equal(firstPreview.occurrences[0].localNominal, '2026-01-01T09:00:00');
    assert.equal(firstPreview.occurrences[0].utcOffsetMinutes, 330);
    assert.equal(firstPreview.occurrences[0].localScheduledFor, '2026-01-01T09:00:00');
    assert.equal(firstPreview.occurrences[1].nominalAt, '2026-01-02T03:30:00.000Z');
    assert.equal(firstPreview.occurrences[1].utcOffsetMinutes, 330);
    assert.equal(firstPreview.occurrences.every((slot) => slot.quietDeferred === false), true);

    // Locale and machine TZ must not affect schedule arithmetic (explicit IANA).
    const savedTz = process.env.TZ;
    const savedLang = process.env.LANG;
    try {
      process.env.TZ = 'Pacific/Kiritimati';
      process.env.LANG = 'ar_AE.UTF-8';
      const again = await previewSchedule(ctx, projectId, tzBody);
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.deepEqual(again.body.preview.occurrences, firstPreview.occurrences,
        'preview must be independent of machine TZ/locale');
    } finally {
      if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz;
      if (savedLang === undefined) delete process.env.LANG; else process.env.LANG = savedLang;
    }

    // Create with no explicit hour/minute: they are defaulted from startsAt's
    // local wall clock and stored explicitly, independent of machine TZ.
    const created = await createSchedule(ctx, projectId, {
      title: 'SW-362 Kolkata schedule', instructions: 'SW-362 Kolkata scheduled instructions.',
      timezone: 'Asia/Kolkata', startsAt: '2026-01-01T03:30:00Z', recurrence: { freq: 'daily' },
    });
    assert.deepEqual(created.recurrence, { freq: 'daily', interval: 1, hour: 9, minute: 0 });
    assert.equal(created.nextOccurrences[0].nominalAt, '2026-01-01T03:30:00.000Z');
    assert.equal(created.nextOccurrences[0].localNominal, '2026-01-01T09:00:00');
    assert.equal(created.nextOccurrences[0].utcOffsetMinutes, 330);

    ctx.clock.now = T('2026-01-01T03:30:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, created.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'Kolkata zone occurrence succeeded');
    const occ = occurrenceRows(ctx, created.id)[0];
    assert.equal(occ.nominal_at, '2026-01-01T03:30:00.000Z');
    assert.equal(occ.status, 'succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
  });
});
