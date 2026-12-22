// V7 E3 follow-up fixes (w226) — deterministic regressions for four findings
// from the w225 synthetic stress exercise:
//   1. GET /api/v1/conversations/:id/messages could not read past the first
//      500 messages (no offset/cursor) while preserving the legacy shape and
//      oldest-first ordering;
//   2. POST /api/v1/prompts under SQLITE_FULL returned an unhandled 500 and
//      could leave an orphan conversation row created before the prompt insert;
//   3. v7.runtime.state.v1 watchdog.runs grew ~2.6 KB per claim with no
//      retention bound;
//   4. scheduler.stop() left its race-timeout timer armed for timeoutMs.
//
// Temp SQLite FILE databases only (all migrations, temp dataDir removed in
// finally). No provider, network, UI or owner data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_MAX_WATCHDOG_RUNS, V7_RUNTIME_STATE_KEY } from '../src/v7Runtime.js';
import { DurablePromptScheduler } from '../../../packages/shall-execute/src/scheduler.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { res, status: res.status, body: json, text };
}

function makeRuntime(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-e3-fixes-'));
  const dbPath = join(dir, 'v7.db');
  const runtime = createApp({
    dbPath, dataDir: dir,
    autoStartScheduler: false,
    proactiveScanIntervalMs: 0,
    scheduleTickMs: 0,
    v7WatchdogTickMs: 0,
    ...extra,
  });
  return { runtime, dir, dbPath };
}

function closeRuntime(ctx) {
  try { ctx?.runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

async function createProject(runtime, name = 'V7 E3 Fixes Project') {
  const workspaces = await request(runtime.app, 'GET', '/api/v1/workspaces');
  assert.equal(workspaces.status, 200, workspaces.text);
  const workspaceId = workspaces.body.workspaces[0].id;
  const created = await request(runtime.app, 'POST', '/api/v1/projects', { name, workspaceId });
  assert.equal(created.status, 201, created.text);
  return created.body.project.id;
}

// ---------------------------------------------------------------------------
// 1. Conversation messages: offset + cursor pagination beyond 500
// ---------------------------------------------------------------------------
test('V7 E3 fix: conversation messages paginate beyond 500 via offset and cursor with no duplicate/missing message', async () => {
  const ctx = makeRuntime();
  const { runtime } = ctx;
  const { app, db } = runtime;
  const TOTAL = 1207;
  try {
    const projectId = await createProject(runtime, 'Messages Pagination Project');
    const otherProjectId = await createProject(runtime, 'Messages Other Project');
    const createdConversation = await request(app, 'POST', '/api/v1/conversations', { projectId });
    assert.equal(createdConversation.status, 201, createdConversation.text);
    const conversationId = createdConversation.body.id;

    // Seed > 2 pages directly. Timestamps deliberately tie in groups of three
    // so the (created_at, rowid) tie-break is exercised by every page walk.
    const insert = db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, status, conversation_id, created_at, steps_json, output_text, position)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const base = Date.parse('2026-01-01T00:00:00Z');
    const expectedIds = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < TOTAL; i += 1) {
        const id = `msg_${String(i).padStart(4, '0')}`;
        expectedIds.push(id);
        insert.run(
          id, projectId, `message ${i}`, 'completed', conversationId,
          iso(base + Math.floor(i / 3) * 1000),
          JSON.stringify([{ ts: iso(base), label: 'Prompt received', detail: 'fixture' }]),
          i === 0 ? '**hello**' : null, i,
        );
      }
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* no tx */ } throw error; }
    assert.deepEqual(expectedIds.slice(0, 3), ['msg_0000', 'msg_0001', 'msg_0002']);

    const getMessages = (query) => request(app, 'GET', `/api/v1/conversations/${conversationId}/messages?projectId=${projectId}${query}`);

    // Legacy default shape/order: 200 oldest-first messages, same message keys.
    const legacy = await getMessages('');
    assert.equal(legacy.status, 200, legacy.text);
    assert.equal(legacy.body.messages.length, 200);
    assert.equal(legacy.body.messages[0].id, 'msg_0000');
    assert.equal(legacy.body.messages[199].id, 'msg_0199');
    assert.equal(legacy.body.conversation.id, conversationId);
    assert.equal(legacy.body.conversation.messageCount, TOTAL);
    assert.equal(legacy.body.limit, 200);
    assert.equal(legacy.body.offset, 0);
    assert.equal(legacy.body.total, TOTAL);
    assert.equal(legacy.body.hasMore, true);
    assert.equal(legacy.body.nextOffset, 200);
    assert.equal(typeof legacy.body.nextCursor, 'string');
    assert.deepEqual(legacy.body.messages[0].steps, [{ ts: iso(base), label: 'Prompt received', detail: 'fixture' }]);
    assert.ok(legacy.body.messages[0].output_html.includes('<strong>hello</strong>'));
    assert.equal(legacy.body.messages[0].output_html !== null, true);
    assert.equal(Array.isArray(legacy.body.messages[0].attachments), true);
    assert.equal(legacy.body.messages[0].toolSelection, null);
    assert.equal(Object.prototype.hasOwnProperty.call(legacy.body.messages[0], 'rowid'), false, 'page internals must not leak into the message shape');
    assert.equal(Object.prototype.hasOwnProperty.call(legacy.body.messages[0], 'rid'), false);

    // Offset walk: 500 + 500 + 207 covers every id exactly once, in order.
    const walked = [];
    let offset = 0;
    let pages = 0;
    while (true) {
      const page = await getMessages(`&limit=500&offset=${offset}`);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.limit, 500);
      assert.equal(page.body.offset, offset);
      assert.equal(page.body.total, TOTAL);
      for (const message of page.body.messages) walked.push(message.id);
      pages += 1;
      if (!page.body.hasMore) {
        assert.equal(page.body.nextOffset, null);
        assert.equal(page.body.nextCursor, null);
        break;
      }
      assert.equal(page.body.nextOffset, offset + page.body.messages.length);
      assert.equal(typeof page.body.nextCursor, 'string');
      offset = page.body.nextOffset;
      assert.ok(pages < 10, 'offset walk must terminate');
    }
    assert.equal(pages, 3);
    assert.equal(walked.length, TOTAL);
    assert.equal(new Set(walked).size, TOTAL, 'offset walk must not duplicate a message');
    assert.deepEqual(walked, expectedIds, 'offset walk must not drop or reorder a message');

    // Cursor (keyset) walk: same coverage, and the cursor page reports the same
    // effective ordinal offset so both interfaces agree.
    const cursorWalked = [];
    let cursor = null;
    let cursorPages = 0;
    let expectedOffset = 0;
    while (true) {
      const query = cursor ? `&limit=500&cursor=${encodeURIComponent(cursor)}` : '&limit=500';
      const page = await getMessages(query);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.offset, expectedOffset);
      for (const message of page.body.messages) cursorWalked.push(message.id);
      cursorPages += 1;
      if (!page.body.hasMore) {
        assert.equal(page.body.nextCursor, null);
        break;
      }
      assert.equal(typeof page.body.nextCursor, 'string');
      cursor = page.body.nextCursor;
      expectedOffset += page.body.messages.length;
      assert.ok(cursorPages < 10, 'cursor walk must terminate');
    }
    assert.equal(cursorPages, 3);
    assert.equal(cursorWalked.length, TOTAL);
    assert.equal(new Set(cursorWalked).size, TOTAL, 'cursor walk must not duplicate a message');
    assert.deepEqual(cursorWalked, expectedIds, 'cursor walk must not drop or reorder a message');

    // Last partial page + past-the-end page.
    const lastPage = await getMessages('&limit=500&offset=1000');
    assert.equal(lastPage.status, 200);
    assert.deepEqual(lastPage.body.messages.map((m) => m.id), expectedIds.slice(1000));
    const pastEnd = await getMessages('&limit=500&offset=1207');
    assert.equal(pastEnd.status, 200, pastEnd.text);
    assert.equal(pastEnd.body.messages.length, 0);
    assert.equal(pastEnd.body.hasMore, false);
    assert.equal(pastEnd.body.offset, 1207);
    assert.equal(pastEnd.body.nextOffset, null);
    assert.equal(pastEnd.body.nextCursor, null);

    // Bounds / validation: bad limit, offset, cursor and combined cursor+offset.
    for (const bad of ['0', '501', '1.5', 'abc', '-3']) {
      const res = await getMessages(`&limit=${bad}`);
      assert.equal(res.status, 400, `limit=${bad} must be refused: ${res.text}`);
      assert.equal(typeof res.body.error, 'string');
    }
    for (const bad of ['-1', '1.5', 'abc']) {
      const res = await getMessages(`&offset=${bad}`);
      assert.equal(res.status, 400, `offset=${bad} must be refused: ${res.text}`);
      assert.equal(typeof res.body.error, 'string');
    }
    for (const bad of ['not-a-cursor', 'e30', 'eyJ2IjoxfQ']) {
      const res = await getMessages(`&cursor=${bad}`);
      assert.equal(res.status, 400, `cursor=${bad} must be refused: ${res.text}`);
      assert.equal(typeof res.body.error, 'string');
    }
    const combined = await getMessages(`&limit=10&offset=10&cursor=${encodeURIComponent(legacy.body.nextCursor)}`);
    assert.equal(combined.status, 400, combined.text);
    assert.match(combined.body.error, /cannot be combined/i);

    // Existing project scoping is unchanged: a conversation id is not readable
    // under another project id, and a missing projectId is still 400.
    const wrongProject = await request(app, 'GET', `/api/v1/conversations/${conversationId}/messages?projectId=${otherProjectId}`);
    assert.equal(wrongProject.status, 404, wrongProject.text);
    const noProject = await request(app, 'GET', `/api/v1/conversations/${conversationId}/messages`);
    assert.equal(noProject.status, 400, noProject.text);
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. SQLITE_FULL during POST /api/v1/prompts: safe JSON, no partial rows
// ---------------------------------------------------------------------------
test('V7 E3 fix: POST prompt under SQLITE_FULL rolls back conversation+prompt atomically and returns safe 507 JSON', async () => {
  const ctx = makeRuntime();
  const { runtime } = ctx;
  const { app, db } = runtime;
  try {
    const projectId = await createProject(runtime, 'Disk Full Rollback Project');
    const count = (table) => db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    const originalMaxPageCount = db.prepare('PRAGMA max_page_count').get().max_page_count;
    db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get().page_count}`);
    let restored = false;
    try {
      const promptsBefore = count('prompt_runs');
      const conversationsBefore = count('conversations');
      assert.equal(promptsBefore, 0);
      assert.equal(conversationsBefore, 0);

      // A ~1 MiB prompt cannot fit in the capped page budget: the earlier
      // implementation created the conversation row first and then returned a
      // plain 500 from the failed prompt_runs insert, leaving the orphan row.
      const bigPrompt = `w226-disk-full-${'x'.repeat(1024 * 1024)}`;
      const failed = await request(app, 'POST', '/api/v1/prompts', { projectId, promptText: bigPrompt });
      assert.equal(failed.status, 507, `expected a safe 507 JSON response, got ${failed.status}: ${failed.text.slice(0, 220)}`);
      assert.equal(failed.body?.code, 'storage/full');
      assert.equal(typeof failed.body?.error, 'string');
      assert.match(failed.body.error, /full/i);
      assert.equal(count('prompt_runs'), promptsBefore, 'no prompt row may persist after SQLITE_FULL');
      assert.equal(count('conversations'), conversationsBefore, 'the conversation created by the failed request must be rolled back');
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');

      // Restoring capacity makes the same endpoint healthy again.
      db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`);
      restored = true;
      const recovered = await request(app, 'POST', '/api/v1/prompts', {
        projectId, promptText: 'w226 prompt after capacity restored',
      });
      assert.equal(recovered.status, 201, recovered.text);
      assert.match(recovered.body.conversationId, /^conv_/);
      assert.equal(count('prompt_runs'), promptsBefore + 1);
      assert.equal(count('conversations'), conversationsBefore + 1);
      const storedPrompt = db.prepare('SELECT id, conversation_id, status FROM prompt_runs WHERE id = ?').get(recovered.body.id);
      assert.equal(storedPrompt.conversation_id, recovered.body.conversationId);
      const conversationBeforeFailure = db.prepare('SELECT * FROM conversations WHERE id = ?').get(recovered.body.conversationId);
      assert.equal(conversationBeforeFailure.project_id, projectId);

      // A second SQLITE_FULL request into the EXISTING conversation must also
      // be all-or-nothing: conversation timestamp/title/message link unchanged.
      db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get().page_count}`);
      const failedExisting = await request(app, 'POST', '/api/v1/prompts', {
        projectId, conversationId: recovered.body.conversationId, promptText: bigPrompt,
      });
      assert.equal(failedExisting.status, 507, failedExisting.text.slice(0, 220));
      assert.equal(failedExisting.body.code, 'storage/full');
      assert.equal(count('prompt_runs'), promptsBefore + 1);
      assert.equal(count('conversations'), conversationsBefore + 1);
      const conversationAfterFailure = db.prepare('SELECT * FROM conversations WHERE id = ?').get(recovered.body.conversationId);
      assert.deepEqual(conversationAfterFailure, conversationBeforeFailure, 'a rolled-back prompt must not mutate its existing conversation');
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    } finally {
      if (!restored) db.exec(`PRAGMA max_page_count = ${originalMaxPageCount}`);
    }
  } finally {
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. v7.runtime.state.v1 watchdog run retention bound
// ---------------------------------------------------------------------------
test('V7 E3 fix: watchdog run state is bounded after many observations, active runs are never pruned, and pruning survives restart', async () => {
  const clock = { now: BASE };
  const runtimeOptions = {
    v7Now: () => clock.now,
    // Keep the synthetic observations healthy: we are testing retention, not timeouts.
    v7WatchdogPolicy: { heartbeatTimeoutMs: 60_000_000, noProgressTimeoutMs: 60_000_000 },
  };
  const ctx = makeRuntime(runtimeOptions);
  let reopened = null;
  try {
    const { runtime } = ctx;
    const { db } = runtime;
    const projectId = await createProject(runtime, 'Watchdog Retention Project');

    const activeIds = ['pr_w226_active_0', 'pr_w226_active_1', 'pr_w226_active_2'];
    const insertRunning = db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, status, mode, started_at, updated_at, steps_json)
      VALUES (?,?,?,?,?,?,?,?)`);
    for (const id of activeIds) {
      insertRunning.run(id, projectId, 'active fixture prompt', 'running', 'ask', iso(clock.now), iso(clock.now), '[]');
      const observed = runtime.v7Runtime.observePromptRun(id);
      assert.ok(observed?.decision, `active run ${id} observed`);
    }

    // One oldest synthetic terminal run escalates and records an admission
    // escalation; it must later be evicted together with that map entry.
    const escalatedOldId = 'run_w226_terminal_escalated_old';
    const escalated = runtime.v7Runtime.observeWatchdog({
      seq: 1, at: clock.now, runId: escalatedOldId, provider: 'v7-e3-fixes-fixture',
      progressTokens: 0, sideEffectState: 'none', tokensUsed: 250_000,
    });
    assert.equal(escalated.decision.action, 'escalate');
    assert.ok(runtime.v7Runtime.enforcementStatus().watchdog.escalationEvents[escalatedOldId]);
    const oldTerminalIds = [escalatedOldId];

    let stateBytesAtCap = null;
    let terminalObserved = 0;
    for (let i = 0; i < 320; i += 1) {
      clock.now += 1;
      const runId = `run_w226_terminal_${String(i).padStart(3, '0')}`;
      const result = runtime.v7Runtime.observeWatchdog({
        seq: 1, at: clock.now, runId, provider: 'v7-e3-fixes-fixture',
        progressTokens: 0, sideEffectState: 'none',
      });
      assert.ok(result.decision, 'observation returned a decision');
      oldTerminalIds.push(runId);
      terminalObserved += 1;
      if (i === 259) {
        stateBytesAtCap = db.prepare('SELECT length(value_json) AS n FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).n;
      }
    }
    assert.equal(terminalObserved, 320);

    const state = runtime.v7Runtime.watchdogState;
    const stateIds = Object.keys(state.runs);
    const persisted = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY);
    const stateBytesAfter = Buffer.byteLength(persisted.value_json, 'utf8');

    // Active rows survived every pruning pass, despite being the OLDEST runs.
    for (const id of activeIds) {
      assert.ok(state.runs[id], `active run ${id} must never be pruned`);
      assert.equal(state.runs[id].runId, id);
    }
    // Retention is bounded: at most the configured number of non-active runs.
    assert.ok(stateIds.length <= V7_MAX_WATCHDOG_RUNS + activeIds.length,
      `runtime state must stay bounded: ${stateIds.length} runs (max ${V7_MAX_WATCHDOG_RUNS} terminal + ${activeIds.length} active)`);
    assert.ok(V7_MAX_WATCHDOG_RUNS === 200, 'the retention cap under test stays the documented 200');
    // Most recent decisions survive, oldest terminal records do not.
    assert.ok(state.runs['run_w226_terminal_319'], 'the newest terminal decision is retained');
    assert.ok(state.runs['run_w226_terminal_319'].lastDecision, 'recent lastDecision is preserved');
    assert.equal(state.runs[escalatedOldId], undefined, 'the oldest terminal run is evicted once past the cap');
    assert.equal(state.runs['run_w226_terminal_000'], undefined, 'old terminal runs are evicted once past the cap');
    // The eviction also bounded the admission escalation map.
    const enforcement = runtime.v7Runtime.enforcementStatus();
    assert.equal(enforcement.watchdog.escalationEvents[escalatedOldId], undefined, 'evicted run escalation is dropped');
    assert.ok(Object.keys(enforcement.watchdog.escalationEvents).length <= V7_MAX_WATCHDOG_RUNS);
    assert.ok(runtime.v7Runtime.watchdogEvents.length <= 500, 'watchdogEvents keeps its existing 500 cap');

    // The bounded size stops growing linearly: after 20 more observations
    // (+80 beyond the cap) the persisted JSON is essentially the same size,
    // not +2.6 KB per claim.
    assert.ok(Number.isInteger(stateBytesAtCap) && stateBytesAtCap > 0);
    assert.ok(stateBytesAfter < 2_000_000, `persisted watchdog state must not grow unbounded (${stateBytesAfter} bytes)`);
    assert.ok(stateBytesAfter <= stateBytesAtCap + 40_000,
      `state size must plateau once the cap is reached: ${stateBytesAtCap} -> ${stateBytesAfter} bytes`);

    // Restart safety: prune decisions and retained decisions are rehydrated.
    const countBeforeRestart = stateIds.length;
    runtime.db.close();
    reopened = createApp({
      dbPath: ctx.dbPath, dataDir: ctx.dir,
      autoStartScheduler: false, proactiveScanIntervalMs: 0, scheduleTickMs: 0, v7WatchdogTickMs: 0,
      ...runtimeOptions,
    });
    const after = reopened.v7Runtime.watchdogStatus({ eventLimit: 5 });
    assert.equal(after.runCount, countBeforeRestart, 'restart keeps the bounded run count');
    assert.ok(after.state.runs['run_w226_terminal_319']?.lastDecision, 'newest retained decision survives restart');
    for (const id of activeIds) assert.ok(after.state.runs[id], `active run ${id} survives restart pruning`);
    assert.equal(after.state.runs[escalatedOldId], undefined, 'evicted escalation stays evicted after restart');
    const reopenedBytes = reopened.db.prepare('SELECT length(value_json) AS n FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).n;
    assert.ok(reopenedBytes <= stateBytesAfter + 2_000, `restart must not re-expand the bounded state (${stateBytesAfter} -> ${reopenedBytes})`);
    assert.equal(reopened.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally {
    try { reopened?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { reopened?.db?.close(); } catch { /* already closed */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. scheduler.stop() must clear its settle-vs-timeout race timer
// ---------------------------------------------------------------------------
test('V7 E3 fix: scheduler.stop clears its race timeout immediately instead of leaving an armed timer', async () => {
  const timeoutCount = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  // Real DurablePromptScheduler, minimal stub db: stop() with no active work
  // only races settle() against its timeout timer.
  const idle = new DurablePromptScheduler({ db: {}, worker: async () => ({ status: 'completed' }) });
  const before = timeoutCount();
  const stopResult = await idle.stop({ timeoutMs: 500 });
  assert.deepEqual(stopResult, { settled: true, active: 0 });
  assert.equal(idle.timer, null);
  assert.equal(idle.started, false);
  assert.equal(timeoutCount(), before,
    'the losing race timeout must be cleared before stop() returns (no armed Timeout remains)');
  await sleep(15);
  assert.equal(timeoutCount(), before, 'no timeout resurfaces after stop');

  // The timeout-winning path must also clean up after itself.
  const stuck = new DurablePromptScheduler({ db: {}, worker: async () => ({ status: 'completed' }) });
  stuck.active.set('fake-active', { controller: new AbortController(), promise: new Promise(() => {}) });
  const beforeStuck = timeoutCount();
  const startedAt = Date.now();
  const timedOut = await stuck.stop({ timeoutMs: 25 });
  assert.deepEqual(timedOut, { settled: false, active: 1 });
  assert.ok(Date.now() - startedAt >= 15, 'timeout path waited for its timeout');
  assert.equal(timeoutCount(), beforeStuck, 'a fired timeout leaves no residual Timeout');
  await sleep(15);
  assert.equal(timeoutCount(), beforeStuck, 'timeout-winning stop leaves no delayed residue');
});
