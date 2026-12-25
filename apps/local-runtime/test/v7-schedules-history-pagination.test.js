// V7 B1 — opt-in bounded schedule history pagination.
//
// GET /api/v1/schedules/:id/history keeps its legacy unpaginated response when
// there is no query. With ?limit=/&cursor= it returns the same three ledgers as
// bounded, keyset-paged slices (strict validation, stable legacy ordering, no
// mutation). Read-only: SELECT only, no tick, claim, prompt, network or write.
//
// Every test uses a TEMP SQLite file and the real createApp/ScheduleService.
// No provider, network, external write or owner data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  SCHEDULE_HISTORY_CURSOR_MAX_LENGTH, SCHEDULE_HISTORY_DEFAULT_LIMIT, SCHEDULE_HISTORY_MAX_LIMIT,
} from '../../../packages/shall-product/src/schedules.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const HOUR = 3_600_000;

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_TEST_ONLY_IDP', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
];

function makeRuntime({ clock = '2026-01-01T08:00:00Z', lateGraceMs = 0, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-schedule-history-'));
  const clockState = { now: T(clock) };
  const options = {
    dbPath: join(dir, 'schedules.db'), dataDir: dir, autoStartScheduler: false,
    scheduleNow: () => clockState.now, ...extra,
  };
  if (lateGraceMs !== undefined) options.scheduleLateGraceMs = lateGraceMs;
  const runtime = createApp(options);
  return {
    runtime, clock: clockState, dir,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId,
    db: runtime.db, svc: runtime.schedules,
  };
}

async function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.db.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function projectRow(ctx, name = 'History pagination project') {
  const id = `p_w730_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function createSchedule(ctx, extra = {}) {
  const { projectId, ...rest } = extra;
  return ctx.svc.create({
    actorId: ctx.actorId,
    workspaceId: ctx.workspaceId,
    ...(projectId ? { projectId } : {}),
    title: 'Pagination synthetic schedule',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...rest,
  });
}

/** Tick an hourly queueing schedule 12 times => events/occurrences/runs ledgers. */
function seedLedgers(ctx, projectId) {
  const schedule = createSchedule(ctx, {
    projectId, title: 'Hourly paginated schedule',
    recurrence: { freq: 'hourly', interval: 1 }, overlapPolicy: 'queue',
  });
  for (let i = 0; i < 12; i += 1) {
    ctx.clock.now = T(DUE) + i * HOUR;
    ctx.svc.tick();
  }
  return schedule;
}

function dbSnapshot(db) {
  const tables = ['schedules', 'schedule_occurrences', 'schedule_runs', 'schedule_events', 'audit_events', 'prompt_runs'];
  const out = {};
  for (const table of tables) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  return JSON.stringify(out);
}

function expectInvalid(fn, field) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ScheduleError');
    assert.equal(error.code, 'schedules/invalid-input');
    assert.equal(error.status, 400);
    if (field) assert.equal(error.details?.field, field);
    return true;
  });
}

async function api(runtime, path, { method = 'GET', body, cookie, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

async function withAuthEnv(overrides, fn) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) process.env[key] = value;
    }
    return await fn();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function authEnv() {
  return {
    SHALL_GOOGLE_CLIENT_ID: '1234567890-w730test.apps.googleusercontent.com',
    SHALL_GOOGLE_CLIENT_SECRET: 'w730-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43170/api/v1/auth/google/callback',
  };
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

/** Create project + schedule through the real HTTP API as the authenticated owner. */
async function httpSetup(ctx, { startsAt = DUE } = {}) {
  const ownerCookie = sessionCookie(ctx.runtime, ctx.actorId);
  const projectRes = await api(ctx.runtime, '/api/v1/projects', {
    method: 'POST', cookie: ownerCookie,
    body: { name: 'History API project', workspaceId: ctx.workspaceId },
  });
  assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
  const projectId = projectRes.body.project.id;
  const scheduleRes = await api(ctx.runtime, '/api/v1/schedules', {
    method: 'POST', cookie: ownerCookie,
    body: {
      projectId, title: 'History API schedule', timezone: 'UTC',
      recurrence: { freq: 'hourly', interval: 1 }, startsAt,
    },
  });
  assert.equal(scheduleRes.status, 201, JSON.stringify(scheduleRes.body));
  const scheduleId = scheduleRes.body.schedule.id;
  return { ownerCookie, projectId, scheduleId, path: `/api/v1/schedules/${scheduleId}/history` };
}

const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url');

// ---------------------------------------------------------------------------
// 1. Bounded page slices: legacy order, totals, cursor walk round-trips
// ---------------------------------------------------------------------------

test('V7 B1 history pagination: bounded pages follow legacy order and the cursor walk reconstructs every ledger', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const schedule = seedLedgers(ctx, projectId);

    const legacy = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.ok(legacy.events.length >= 12, `events=${legacy.events.length}`);
    assert.ok(legacy.occurrences.length >= 12, `occurrences=${legacy.occurrences.length}`);
    assert.equal(legacy.runs.length, 12);
    assert.ok(!('readOnly' in legacy), 'legacy response shape is unchanged (no query)');
    assert.equal(legacy.limit, undefined);

    const snapshot = dbSnapshot(ctx.db);
    const first = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=5' });
    assert.equal(first.readOnly, true);
    assert.equal(first.scheduleId, schedule.id);
    assert.equal(first.status, 'active');
    assert.equal(first.revision, 1);
    assert.equal(first.limit, 5);
    assert.equal(first.generatedAt, new Date(ctx.clock.now).toISOString());
    for (const ledger of ['events', 'occurrences', 'runs']) {
      assert.equal(first[ledger].total, legacy[ledger].length, `${ledger}.total`);
      assert.equal(first[ledger].returned, 5, `${ledger}.returned`);
      assert.equal(first[ledger].items.length, 5);
      assert.equal(first[ledger].hasMore, true);
      assert.deepEqual(first[ledger].items, legacy[ledger].slice(0, 5), `${ledger} keeps legacy order`);
    }
    assert.equal(typeof first.nextCursor, 'string');
    assert.ok(first.nextCursor.length > 0 && first.nextCursor.length <= SCHEDULE_HISTORY_CURSOR_MAX_LENGTH);
    assert.ok(!first.nextCursor.includes('='), 'cursor is unpadded base64url');

    // Walk the whole history one bounded page at a time.
    const seen = { events: [], occurrences: [], runs: [] };
    let page = first;
    let pages = 0;
    while (page) {
      pages += 1;
      assert.ok(pages < 25, 'cursor walk terminates');
      for (const ledger of ['events', 'occurrences', 'runs']) {
        assert.ok(page[ledger].returned <= page.limit, 'page never exceeds limit');
        assert.equal(page[ledger].returned, page[ledger].items.length);
        seen[ledger].push(...page[ledger].items);
      }
      if (!page.nextCursor) break;
      page = ctx.svc.history({
        scheduleId: schedule.id, actorId: ctx.actorId, query: `limit=5&cursor=${encodeURIComponent(page.nextCursor)}`,
      });
    }
    assert.equal(pages, 3, 'events 5+5+3, occurrences/runs covered in the same three pages');
    assert.deepEqual(seen.events, legacy.events, 'events reconstructed exactly, no dup/skip');
    assert.deepEqual(seen.occurrences, legacy.occurrences, 'occurrences reconstructed exactly');
    assert.deepEqual(seen.runs, legacy.runs, 'runs reconstructed exactly');
    assert.equal(page.nextCursor, null, 'no cursor on the final page');
    assert.ok(page.events.hasMore === false && page.occurrences.hasMore === false && page.runs.hasMore === false);

    // Determinism: a repeated read is byte-identical, and nothing was written.
    const again = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=5' });
    assert.deepEqual(again, first);
    assert.equal(dbSnapshot(ctx.db), snapshot, 'paged history is SELECT-only: no DB mutation');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n, 0);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE status = 'running'").get().n, 0);

    // Default limit applies when a cursor is supplied without a limit.
    const viaCursorOnly = ctx.svc.history({
      scheduleId: schedule.id, actorId: ctx.actorId, query: `cursor=${encodeURIComponent(first.nextCursor)}`,
    });
    assert.equal(viaCursorOnly.limit, SCHEDULE_HISTORY_DEFAULT_LIMIT);
    assert.deepEqual(viaCursorOnly.events.items, legacy.events.slice(5, 5 + SCHEDULE_HISTORY_DEFAULT_LIMIT));

    // Bound edges accepted.
    const one = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=1' });
    assert.equal(one.limit, 1);
    assert.equal(one.events.returned, 1);
    const max = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: `limit=${SCHEDULE_HISTORY_MAX_LIMIT}` });
    assert.equal(max.limit, SCHEDULE_HISTORY_MAX_LIMIT);
    assert.equal(max.events.returned, legacy.events.length);
    assert.equal(max.nextCursor, null);

    // An empty query string is the legacy unpaginated read, not a page.
    const emptyQuery = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: '' });
    assert.deepEqual(emptyQuery, legacy);
    const emptyParams = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: new URLSearchParams() });
    assert.deepEqual(emptyParams, legacy);

    // Non-member / missing id still 404 (no existence oracle).
    assert.throws(
      () => ctx.svc.history({ scheduleId: schedule.id, actorId: 'u_w730_stranger', query: 'limit=5' }),
      (error) => error.name === 'ScheduleError' && error.code === 'schedules/not-found' && error.status === 404,
    );
    assert.throws(
      () => ctx.svc.history({ scheduleId: 'sched_missing', actorId: ctx.actorId, query: 'limit=5' }),
      (error) => error.name === 'ScheduleError' && error.code === 'schedules/not-found' && error.status === 404,
    );
    assert.equal(dbSnapshot(ctx.db), snapshot);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Strict query bounds (400) and cursor shape validation
// ---------------------------------------------------------------------------

test('V7 B1 history pagination: strict limit/cursor validation rejects malformed input with 400 and never echoes it', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const schedule = seedLedgers(ctx, projectId);
    const call = (query) => ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query });
    const invalid = (query, field) => expectInvalid(() => call(query), field);

    for (const query of [
      'limit=0', 'limit=201', 'limit=abc', 'limit=1.5', 'limit=-1', 'limit=', 'limit=01',
      'limit=1&limit=2', 'limit=%2B5', 'limit=%205%20x',
    ]) invalid(query, 'limit');
    for (const query of ['foo=1', 'limit=5&actorId=u_attacker', 'limit=5&scheduleId=sched_other', 'ledger=runs']) {
      invalid(query, 'query');
    }
    invalid('a=1&b=2&c=3&d=4&e=5', 'query');
    invalid(`limit=${'9'.repeat(600)}`, 'query');
    invalid({ limit: '5' }, 'query');
    invalid('cursor=', 'cursor');
    invalid('cursor=has.dot', 'cursor');
    invalid('cursor=has%2Fslash', 'cursor');
    invalid('cursor=not-a-cursor', 'cursor');

    // Structurally wrong cursors (valid base64url, wrong JSON shape).
    const badCursors = [
      '[]',
      'null',
      '{"v":1,"e":null,"o":null,"r":null,"extra":0}',
      '{"v":2,"e":null,"o":null,"r":null}',
      '{"v":1,"e":"2026-01-01T00:00:00.000Z","o":null,"r":null}',
      '{"v":1,"e":["2026-01-01T00:00:00.000Z",1.5],"o":null,"r":null}',
      '{"v":1,"e":["2026-01-01T00:00:00.000Z",0],"o":null,"r":null}',
      '{"v":1,"e":["",1],"o":null,"r":null}',
      '{"v":1,"e":[1,1],"o":null,"r":null}',
    ];
    for (const payload of badCursors) {
      const token = b64url(payload);
      const error = (() => {
        try { call(`cursor=${encodeURIComponent(token)}`); return null; } catch (caught) { return caught; }
      })();
      assert.ok(error, `cursor payload must be rejected: ${payload}`);
      assert.equal(error.name, 'ScheduleError');
      assert.equal(error.code, 'schedules/invalid-input');
      assert.equal(error.status, 400);
      assert.equal(error.details?.field, 'cursor');
      assert.ok(!String(error.message).includes(token), 'the raw cursor value is not echoed');
    }

    // A cursor far longer than the query ceiling still fails as a bounded 400.
    const huge = 'A'.repeat(SCHEDULE_HISTORY_CURSOR_MAX_LENGTH + 100);
    invalid(`cursor=${huge}`, 'query');

    // Still nothing was written by any rejected read.
    const legacy = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId });
    const still = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=1' });
    assert.equal(still.events.total, legacy.events.length);
    const after = ctx.db.prepare('SELECT COUNT(*) AS n FROM schedule_events').get().n;
    assert.equal(after, legacy.events.length);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Keyset stability: equal sort keys (rowid tie-break) and rows appended
//    between pages are neither skipped nor duplicated
// ---------------------------------------------------------------------------

test('V7 B1 history pagination: keyset cursor survives tied sort keys and rows appended between pages', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const schedule = seedLedgers(ctx, projectId);
    const call = (query) => ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId, query });
    const legacyBefore = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId });

    const first = call('limit=5');
    const firstEventIds = first.events.items.map((entry) => entry.id);
    const lastEvent = first.events.items[first.events.items.length - 1];
    assert.equal(first.events.returned, 5);
    assert.equal(first.events.hasMore, true);

    // Append an event with the SAME created_at as the page's last event: only
    // the rowid tie-break can order it after that cursor position.
    const nowIso = new Date(ctx.clock.now).toISOString();
    ctx.db.prepare(`INSERT INTO schedule_events
        (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
        VALUES (?,?,?,?,?,?,?,?)`)
      .run('sevt_w730_tie', schedule.id, null, null, 'synthetic_tie', null, '{}', lastEvent.createdAt);
    // And a genuinely later row (existing insert path: tick at the next hour).
    ctx.clock.now = T(DUE) + 12 * HOUR;
    ctx.svc.tick();
    const legacyAfter = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(legacyAfter.events.length, legacyBefore.events.length + 2);

    // Continue from the pre-append cursor: the tied row and the appended tick
    // rows must show up, and no earlier row may repeat.
    const seenEvents = [...first.events.items];
    const seenRuns = [...first.runs.items];
    let page = first;
    let guard = 0;
    while (page.nextCursor) {
      guard += 1;
      assert.ok(guard < 25);
      page = call(`limit=5&cursor=${encodeURIComponent(page.nextCursor)}`);
      seenEvents.push(...page.events.items);
      seenRuns.push(...page.runs.items);
    }
    const ids = seenEvents.map((entry) => entry.id);
    assert.equal(new Set(ids).size, ids.length, 'no event repeated across pages');
    assert.ok(seenEvents.some((entry) => entry.id === 'sevt_w730_tie'), 'tied created_at row reached via rowid cursor');
    assert.deepEqual(seenEvents, legacyAfter.events, 'append-only ledgers walked in legacy order with no loss');

    const runIds = seenRuns.map((entry) => entry.id);
    assert.equal(new Set(runIds).size, runIds.length, 'no run repeated across pages');
    assert.deepEqual(seenRuns, legacyAfter.runs, 'appended run reached after the cursor');

    // A cursor taken from schedule A used on schedule B only walks B's own rows.
    const other = createSchedule(ctx, { projectId, title: 'Other paginated schedule' });
    ctx.clock.now = T(DUE) + 13 * HOUR;
    ctx.svc.tick();
    const legacyOther = ctx.svc.history({ scheduleId: other.id, actorId: ctx.actorId });
    const crossed = ctx.svc.history({
      scheduleId: other.id, actorId: ctx.actorId, query: `limit=5&cursor=${encodeURIComponent(first.nextCursor)}`,
    });
    const otherIds = new Set(legacyOther.events.map((entry) => entry.id));
    assert.ok(crossed.events.items.every((entry) => otherIds.has(entry.id)), 'cursor is a position, never a row capability');
    assert.ok(crossed.events.items.every((entry) => !firstEventIds.includes(entry.id)));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. HTTP API: legacy default + paged mode, auth 401/200/403/404, 400, no writes
// ---------------------------------------------------------------------------

test('V7 B1 history pagination API: legacy default unchanged, paged mode auth 401/403/404, strict 400, zero mutation', async () => {
  await withAuthEnv(authEnv(), async () => {
    const ctx = makeRuntime();
    try {
      const { ownerCookie, scheduleId, path } = await httpSetup(ctx);

      // Signed-out is 401 before any schedule lookup (both legacy and paged).
      let r = await api(ctx.runtime, path);
      assert.equal(r.status, 401);
      assert.equal(r.body.code, 'auth/not-signed-in');
      r = await api(ctx.runtime, `${path}?limit=5`);
      assert.equal(r.status, 401);

      // Seed realistic ledger rows through the normal deterministic tick.
      for (let i = 0; i < 6; i += 1) {
        ctx.clock.now = T(DUE) + i * HOUR;
        ctx.runtime.schedules.tick();
      }
      const snapshot = dbSnapshot(ctx.db);

      // Legacy no-query read: arrays exactly as existing clients expect.
      r = await api(ctx.runtime, path, { cookie: ownerCookie });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(Array.isArray(r.body.events));
      assert.ok(Array.isArray(r.body.occurrences));
      assert.ok(Array.isArray(r.body.runs));
      assert.ok(r.body.events.length > 2);
      const legacy = r.body;

      // Paged read: bounded per-ledger objects, total preserved, items equal.
      r = await api(ctx.runtime, `${path}?limit=2`, { cookie: ownerCookie });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.readOnly, true);
      assert.equal(r.body.scheduleId, scheduleId);
      assert.equal(r.body.limit, 2);
      assert.equal(r.body.generatedAt, new Date(ctx.clock.now).toISOString());
      for (const ledger of ['events', 'occurrences', 'runs']) {
        assert.equal(r.body[ledger].total, legacy[ledger].length);
        assert.equal(r.body[ledger].returned, Math.min(2, legacy[ledger].length));
        assert.ok(r.body[ledger].items.length <= 2);
        assert.deepEqual(r.body[ledger].items, legacy[ledger].slice(0, 2));
      }
      assert.equal(typeof r.body.nextCursor, 'string');
      const page1 = r.body;

      // Walking the cursor over HTTP yields the same full ledger as legacy.
      const collected = { events: [...page1.events.items], occurrences: [...page1.occurrences.items], runs: [...page1.runs.items] };
      let cursor = page1.nextCursor;
      let guard = 0;
      while (cursor) {
        guard += 1;
        assert.ok(guard < 25);
        r = await api(ctx.runtime, `${path}?limit=2&cursor=${encodeURIComponent(cursor)}`, { cookie: ownerCookie });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        for (const ledger of ['events', 'occurrences', 'runs']) collected[ledger].push(...r.body[ledger].items);
        cursor = r.body.nextCursor;
      }
      assert.deepEqual(collected.events, legacy.events);
      assert.deepEqual(collected.occurrences, legacy.occurrences);
      assert.deepEqual(collected.runs, legacy.runs);

      // Repeated reads are identical and write nothing.
      const again = await api(ctx.runtime, `${path}?limit=2`, { cookie: ownerCookie });
      assert.deepEqual(again.body, page1);
      assert.equal(dbSnapshot(ctx.db), snapshot, 'history reads never mutate');

      // Non-GET is not an endpoint for the owner.
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        r = await api(ctx.runtime, `${path}?limit=2`, {
          method, cookie: ownerCookie, ...(method === 'DELETE' ? {} : { body: {} }),
        });
        assert.equal(r.status, 404, `${method}: ${JSON.stringify(r.body)}`);
      }

      // Strict query validation over HTTP: only bounded limit + valid cursor.
      for (const qs of [
        '?limit=0', '?limit=201', '?limit=abc', '?limit=1.5', '?limit=-1', '?limit=',
        '?limit=1&limit=2', '?foo=1', '?actorId=u_attacker', '?ledger=runs',
        '?limit=2&cursor=not-a-cursor',
      ]) {
        r = await api(ctx.runtime, `${path}${qs}`, { cookie: ownerCookie });
        assert.equal(r.status, 400, `${qs}: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, 'schedules/invalid-input');
      }
      r = await api(ctx.runtime, `${path}?limit=1`, { cookie: ownerCookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.limit, 1);
      assert.equal(r.body.events.returned, 1);
      r = await api(ctx.runtime, `${path}?limit=${SCHEDULE_HISTORY_MAX_LIMIT}`, { cookie: ownerCookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.limit, SCHEDULE_HISTORY_MAX_LIMIT);
      assert.equal(dbSnapshot(ctx.db), snapshot, 'rejected and valid reads wrote nothing');

      // Missing schedule id: 404 from the central gate (both modes).
      r = await api(ctx.runtime, '/api/v1/schedules/sched_missing/history', { cookie: ownerCookie });
      assert.equal(r.status, 404);
      r = await api(ctx.runtime, '/api/v1/schedules/sched_missing/history?limit=2', { cookie: ownerCookie });
      assert.equal(r.status, 404);
      r = await api(ctx.runtime, '/api/v1/schedules/sched_missing/history?limit=0', { cookie: ownerCookie });
      assert.equal(r.status, 404, 'gate resolves the schedule before query validation');

      // Observer (active org member, read-only role): paged read 200, write 403.
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run('u_w730_observer', ctx.tenantId, 'w730-observer@example.invalid',
        'W730 Observer', 'engineer', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(ctx.orgId, 'u_w730_observer', 'observer');
      const observerCookie = sessionCookie(ctx.runtime, 'u_w730_observer');
      const principalsSnapshot = dbSnapshot(ctx.db);
      r = await api(ctx.runtime, `${path}?limit=2`, { cookie: observerCookie });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, page1);
      r = await api(ctx.runtime, `${path}?limit=2`, { method: 'POST', cookie: observerCookie, body: {} });
      assert.equal(r.status, 403);

      // Cross-tenant signed-in account: 404 without an existence oracle.
      const otherTenant = 't_w730_other';
      const otherOrg = 'o_w730_other';
      const otherUser = 'u_w730_other_owner';
      const otherWorkspace = 'w_w730_other';
      ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
        .run(otherTenant, 'w730-other-tenant', 'W730 Other Tenant');
      ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
        .run(otherOrg, otherTenant, 'W730 Other Org');
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(otherUser, otherTenant, 'w730-other@example.invalid',
        'W730 Other Owner', 'org_owner', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(otherOrg, otherUser, 'org_owner');
      ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
        .run(otherWorkspace, otherOrg, 'W730 Other Workspace');
      const otherCookie = sessionCookie(ctx.runtime, otherUser);
      r = await api(ctx.runtime, `${path}?limit=2`, { cookie: otherCookie });
      assert.equal(r.status, 404);
      r = await api(ctx.runtime, path, { cookie: otherCookie });
      assert.equal(r.status, 404);

      assert.equal(dbSnapshot(ctx.db), principalsSnapshot, 'reads and denied attempts wrote nothing');
      const after = ctx.db.prepare('SELECT revision, state, deleted_at FROM schedules WHERE id = ?').get(scheduleId);
      assert.deepEqual({ ...after }, { revision: 1, state: 'active', deleted_at: null });
    } finally { await closeRuntime(ctx); }
  });
});

// ---------------------------------------------------------------------------
// 5. Static wiring contract
// ---------------------------------------------------------------------------

test('V7 B1 history pagination wiring: one history route passes searchParams, no extra route, SELECT-only page method', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal((appSource.match(/app\.get\('\/api\/v1\/schedules\/:id\/history'/g) ?? []).length, 1,
    'the history route is still registered exactly once');
  const historyStart = appSource.indexOf("app.get('/api/v1/schedules/:id/history'");
  const historyBlock = appSource.slice(historyStart, historyStart + 500);
  assert.ok(historyBlock.includes('schedules.history({'));
  assert.ok(historyBlock.includes('new URL(c.req.url).searchParams'));
  assert.ok(!historyBlock.includes('c.req.json'), 'the route has no request body');
  assert.ok(!historyBlock.includes('c.req.query('), 'only the raw searchParams are passed through');

  const source = readFileSync(new URL('../../../packages/shall-product/src/schedules.js', import.meta.url), 'utf8');
  const start = source.indexOf('  #historyPage(row, { limit, cursor }, nowMs) {');
  assert.ok(start > 0, 'ScheduleService.#historyPage exists');
  const end = source.indexOf('\n  /**\n   * Read-only delivery projection', start);
  assert.ok(end > start, 'history page method ends before delivery projection');
  const method = source.slice(start, end);
  assert.ok(method.length > 1000);
  for (const forbidden of [
    /\bINSERT\b/, /\bUPDATE\b/, /\bDELETE\b/, /\bfetch\s*\(/, /\bDate\.now\b/,
    /\bMath\.random\b/, /node:http/, /writeFileSync/, /\.run\s*\(/,
  ]) assert.ok(!forbidden.test(method), `history pagination must stay read-only: ${String(forbidden)}`);
  assert.ok(method.includes('LIMIT ?'), 'page queries are bounded by SQL LIMIT');
  assert.ok(method.includes('limit + 1'), 'hasMore comes from a limit+1 probe');
  assert.ok(method.includes('rowid > ?'), 'keyset walk uses (sortValue, rowid) not OFFSET');
  assert.ok(!/OFFSET/i.test(method), 'no OFFSET pagination');

  const parseStart = source.indexOf('function parseScheduleHistoryQuery(query) {');
  assert.ok(parseStart > 0);
  const parse = source.slice(parseStart, parseStart + 3200);
  assert.ok(parse.includes("key !== 'limit' && key !== 'cursor'"), 'only limit and cursor are accepted');
  assert.ok(parse.includes('SCHEDULE_HISTORY_MAX_LIMIT'), 'limit is capped by an explicit constant');
});
