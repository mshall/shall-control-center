// V6.4 O01 — offline outbox wired into the local runtime.
//
// Real Hono routes over real temp SQLite files: the unconfigured (legacy
// local) mode and the configured loopback-IdP mode with two signed-in accounts.
// No live Google sign-in, no production secrets, no real accounts or data.
//
// Covers: runtime schema + runtime.offlineOutbox, shape/secret rejection,
// same-commandId delivery through the existing in-process POST /api/v1/prompts
// (scheduler kick + dedupe), conflict/failed user resolution, pause/resume
// (server-verified session when auth is configured), attachment progress and
// per-account isolation (list/counts/events/resolve/flush).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { OfflineOutboxService, OUTBOX_TABLES } from '../../../packages/shall-product/src/offlineOutbox.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w123test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w123-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43123/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w123-owner', email: 'w123-owner@example.invalid', email_verified: true,
  name: 'W123 Owner', picture: 'https://example.invalid/w123-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w123-second', email: 'w123-second@example.invalid', email_verified: true,
  name: 'W123 Second', picture: 'https://example.invalid/w123-second.png',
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

function tempDatabase(prefix = 'shall-w123-outbox-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    dbPath: join(dir, 'outbox.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function request(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}
const get = (app, path, cookie) => request(app, 'GET', path, { cookie });
const post = (app, path, body, cookie) => request(app, 'POST', path, { body, cookie });

async function jsonOf(response) {
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, headers: response.headers, data, text };
}

function insertProject(runtime, id, workspaceId, name = 'Outbox Project') {
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(id, workspaceId, name, 'greenfield', 'active');
  return id;
}

function outboxTables(runtime) {
  return runtime.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('shall_offline_outbox', 'shall_offline_outbox_attachments',
                 'shall_offline_outbox_events', 'shall_offline_outbox_state') ORDER BY name`).all().map((row) => row.name);
}

function outboxBody(commandId, projectId, promptText, extra = {}) {
  return {
    commandId, kind: 'prompt.create', scopeType: 'project', scopeId: projectId,
    payload: { promptText, mode: 'ask', ...(extra.payload || {}) },
    ...(extra.maxAttempts !== undefined ? { maxAttempts: extra.maxAttempts } : {}),
    ...(extra.attachments !== undefined ? { attachments: extra.attachments } : {}),
  };
}

async function withLegacyRuntime(run, { outboxNow } = {}) {
  return withAuthEnv({}, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false,
      ...(outboxNow ? { outboxNow } : {}),
    });
    try {
      await run(runtime);
    } finally {
      try { runtime.closeOfflineOutboxes(); } catch { /* best effort */ }
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
}

// ---------------------------------------------------------------------------
// 1. Legacy local mode: schema, validation, delivery, idempotency
// ---------------------------------------------------------------------------

test('V6.4 outbox runtime (legacy): createApp instantiates runtime.offlineOutbox and ensures its four additive tables', async () => {
  await withLegacyRuntime(async (runtime) => {
    assert.ok(runtime.offlineOutbox instanceof OfflineOutboxService, 'runtime.offlineOutbox is the real service');
    assert.deepEqual(outboxTables(runtime), [...OUTBOX_TABLES].sort(), 'all four outbox tables exist before any route call');
    assert.equal(typeof runtime.closeOfflineOutboxes, 'function', 'per-account handles can be closed by the host/tests');
    // The outbox schema is additive and idempotent: a second createApp over the same db keeps working.
    const ready = await get(runtime.app, '/api/v1/readiness');
    assert.equal(ready.status, 200);
    const legacy = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc'));
    assert.equal(legacy.status, 200, 'legacy local mode has no auth gate');
    assert.equal(legacy.data.total, 0);
    assert.deepEqual(legacy.data.counts, { pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0, total: 0 });
    assert.equal(legacy.data.paused, false);
    assert.equal(legacy.headers.get('cache-control'), 'no-store');
  });
});

test('V6.4 outbox runtime (legacy): enqueue validation rejects bad shape/secrets without echoing values; same commandId replays idempotently', async () => {
  await withLegacyRuntime(async (runtime) => {
    const projectId = insertProject(runtime, 'p_w123_legacy', runtime.bootstrap.workspaceId);

    // Bad shape: unknown field / wrong kind / missing prompt / wrong project.
    let res = await jsonOf(await post(runtime.app, '/api/v1/outbox', { ...outboxBody('c-shape', projectId, 'hello'), actor: 'owner' }));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-input', 'client-supplied actor fields are rejected, never trusted');

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', { ...outboxBody('c-kind', projectId, 'hello'), kind: 'prompt.cancel' }));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/unsupported-kind');

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-empty', projectId, '   ')));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-input');

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-mismatch', projectId, 'hello', { payload: { projectId: 'p_other' } })));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/scope-mismatch');

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-project', 'p_does_not_exist', 'hello')));
    assert.equal(res.status, 404);
    assert.equal(res.data.code, 'outbox/not-found');

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', '{not-json'));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-input');

    // Secret-shaped key: rejected with the JSON path only, the value is never echoed.
    const sentinel = 'w123-not-a-real-credential-value';
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-secret', projectId, 'hello', { payload: { accessToken: sentinel } })));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/secret-rejected');
    assert.equal(res.text.includes(sentinel), false, 'secret value is not echoed');
    assert.match(String(res.data.details?.path || ''), /\$\.accessToken$/, 'only the JSON path is reported, never the value');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox').get().n, 0, 'rejected enqueue wrote nothing');

    // Bounds: commandId and maxAttempts.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('x'.repeat(161), projectId, 'hello')));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-command-id');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-attempts', projectId, 'hello', { maxAttempts: 21 })));
    assert.equal(res.status, 400);

    // Enqueue one text-only prompt.
    const body = outboxBody('c-legacy-1', projectId, 'hello from the legacy outbox');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', body));
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.duplicate, false);
    assert.equal(res.data.entry.state, 'pending');
    assert.equal(res.data.entry.createdAt, '2026-12-22T00:00:00.000Z', 'the outboxNow seam is wired to the service');
    assert.equal(res.data.entry.commandId, 'c-legacy-1');
    assert.equal(res.data.entry.scopeType, 'project');
    assert.equal(res.data.entry.scopeId, projectId);
    assert.equal(Object.hasOwn(res.data.entry, 'payload'), false, 'list/enqueue views omit the payload text');
    assert.equal(res.text.includes('hello from the legacy outbox'), false);

    // Same commandId + same action = replay (200, duplicate:true), no second row.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', body));
    assert.equal(res.status, 200);
    assert.equal(res.data.duplicate, true);
    assert.equal(res.data.entry.commandId, 'c-legacy-1');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox').get().n, 1);

    // Same commandId + different action = local 409 conflict, no rewrite.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-legacy-1', projectId, 'a different prompt')));
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'outbox/command-id-conflict');

    // List + counts metadata.
    res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc&limit=10'));
    assert.equal(res.status, 200);
    assert.equal(res.data.entries.length, 1);
    assert.equal(res.data.counts.pending, 1);
    assert.equal(res.data.total, 1);
    assert.deepEqual(res.data.conflicts, []);
    assert.equal(res.data.limit, 10);
    assert.equal(res.data.offset, 0);
    assert.equal(res.data.order, 'desc');
    res = await jsonOf(await get(runtime.app, '/api/v1/outbox?state=nope'));
    assert.equal(res.status, 400);
  }, { outboxNow: () => '2026-12-22T00:00:00.000Z' });
});

test('V6.4 outbox runtime (legacy): flush delivers prompt.create in-process through POST /api/v1/prompts, keeps commandId dedupe, and records a redacted audit trail', async () => {
  await withLegacyRuntime(async (runtime) => {
    const projectId = insertProject(runtime, 'p_w123_flush', runtime.bootstrap.workspaceId);
    const commandId = 'c-flush-1';
    let res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody(commandId, projectId, 'flush me')));
    assert.equal(res.status, 201);

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.processed, 1);
    assert.equal(res.data.stopped, 'idle');
    assert.equal(res.data.results[0].outcome, 'acked');
    assert.equal(res.data.results[0].entry.state, 'acked');
    assert.equal(res.data.results[0].entry.attempts, 1);
    assert.equal(res.data.counts.acked, 1);
    assert.ok(res.data.results[0].entry.result?.id, 'the created prompt id is returned');

    const rows = runtime.db.prepare('SELECT id, project_id, prompt_text, metadata_json FROM prompt_runs WHERE project_id = ?').all(projectId);
    assert.equal(rows.length, 1, 'exactly one prompt row exists');
    assert.equal(rows[0].prompt_text, 'flush me');
    assert.equal(JSON.parse(rows[0].metadata_json).commandId, commandId, 'the same commandId keyed the queue row');

    // A second flush is a no-op (acked is terminal): no duplicate prompt row.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.status, 200);
    assert.equal(res.data.processed, 0);
    assert.equal(res.data.stopped, 'idle');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n, 1);

    // The server-side prompt dedupe still applies to the same commandId: a fresh
    // outbox row that replays the same commandId+text (e.g. after a reset queue)
    // reaches the existing route and is acknowledged idempotently.
    runtime.db.prepare("DELETE FROM shall_offline_outbox WHERE command_id = ?").run(commandId);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody(commandId, projectId, 'flush me')));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'acked');
    assert.equal(res.data.results[0].entry.result?.idempotent, true, 'the prompt route answered the dedupe path');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n, 1, 'still one prompt row');

    // Events: audit only — no payload text, result body or conflict message.
    res = await jsonOf(await get(runtime.app, `/api/v1/outbox/events?commandId=${commandId}`));
    assert.equal(res.status, 200);
    const outcomes = res.data.events.map((event) => event.outcome);
    assert.ok(outcomes.includes('enqueued') && outcomes.includes('acked'));
    assert.equal(res.text.includes('flush me'), false, 'events never contain payload text');
    for (const event of res.data.events) {
      assert.deepEqual(Object.keys(event).sort(), ['at', 'commandId', 'errorCode', 'fromState', 'outcome', 'seq', 'toState']);
    }

    // Resolve is only for failed/conflict entries; an acked entry is final.
    res = await jsonOf(await post(runtime.app, `/api/v1/outbox/${commandId}/resolve`, { action: 'retry' }));
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'outbox/not-resolvable');
    res = await jsonOf(await post(runtime.app, `/api/v1/outbox/${commandId}/resolve`, { action: 'nope' }));
    assert.equal(res.status, 400);
    res = await jsonOf(await post(runtime.app, `/api/v1/outbox/unknown-command/resolve`, { action: 'retry' }));
    assert.equal(res.status, 404);
    assert.equal(res.data.code, 'outbox/not-found');
  });
});

test('V6.4 outbox runtime: conflicts and failures are user-visible and resolve via retry/discard/accept_remote; the queue unblocks', async () => {
  await withLegacyRuntime(async (runtime) => {
    const projectId = insertProject(runtime, 'p_w123_resolve', runtime.bootstrap.workspaceId);

    // A server-side row already owns this commandId with different prompt text.
    runtime.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, metadata_json) VALUES (?,?,?,?,?)')
      .run('pr_w123_existing', projectId, 'the server version', 'queued', JSON.stringify({ commandId: 'c-conflict' }));

    let res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-conflict', projectId, 'the client version')));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.status, 200);
    assert.equal(res.data.results[0].outcome, 'conflict');
    assert.equal(res.data.results[0].entry.state, 'conflict');
    assert.equal(res.data.results[0].entry.conflict.code, 'command_conflict');
    assert.deepEqual(res.data.results[0].entry.conflict.resolutionOptions, ['retry', 'discard', 'accept_remote']);
    assert.equal(typeof res.data.results[0].entry.conflict.message, 'string');
    assert.ok(res.data.results[0].entry.conflict.message.length <= 320);

    // Metadata shows it as a conflict needing a decision; the conflict blocks its scope.
    res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=asc'));
    assert.equal(res.data.counts.conflict, 1);
    assert.equal(res.data.conflicts.length, 1);
    assert.equal(res.data.conflicts[0].commandId, 'c-conflict');
    assert.equal(res.data.conflicts[0].conflict.resolutionOptions.length, 3);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-after-conflict', projectId, 'queued behind the conflict')));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.processed, 0, 'a conflict head blocks later entries in the same scope');
    assert.equal(res.data.stopped, 'blocked');

    // retry → pending; flushing again hits the same conflict (server row is unchanged).
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-conflict/resolve', { action: 'retry' }));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.entry.state, 'pending');
    assert.equal(res.data.entry.attempts, 0);
    assert.equal(res.data.entry.needsReconcile, false);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'conflict');

    // discard → failed with resolution discarded, which unblocks the scope.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-conflict/resolve', { action: 'discard' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.entry.state, 'failed');
    assert.equal(res.data.entry.resolution, 'discarded');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.processed, 1, 'the next entry in the scope is now dispatchable');
    assert.equal(res.data.results[0].commandId, 'c-after-conflict');
    assert.equal(res.data.results[0].outcome, 'acked');

    // accept_remote on a second conflict acks it without re-sending.
    runtime.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, metadata_json) VALUES (?,?,?,?,?)')
      .run('pr_w123_existing2', projectId, 'another server version', 'queued', JSON.stringify({ commandId: 'c-conflict-2' }));
    const promptRowsBeforeAccept = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n;
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-conflict-2', projectId, 'another client version')));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'conflict');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-conflict-2/resolve', { action: 'accept_remote' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.entry.state, 'acked');
    assert.equal(res.data.entry.resolution, 'accepted_remote');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n, promptRowsBeforeAccept,
      'accept_remote does not create a prompt row');
    res = await jsonOf(await get(runtime.app, '/api/v1/outbox?state=conflict'));
    assert.equal(res.data.counts.conflict, 0);
    assert.deepEqual(res.data.conflicts, []);

    // A permanent validation failure (unknown model) becomes failed, then the
    // user can retry it (fresh attempt budget) or discard it.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-fail', projectId, 'bad model', { payload: { modelId: 'no-such-model' }, maxAttempts: 2 })));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'failed');
    assert.equal(res.data.results[0].entry.state, 'failed');
    assert.equal(res.data.results[0].entry.lastErrorCode, 'model/not-found');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-fail/resolve', { action: 'accept_remote' }));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-resolution');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-fail/resolve', { action: 'retry' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.entry.state, 'pending');
    assert.equal(res.data.entry.attempts, 0);
    // retry gave a fresh budget; the same bad model fails it again.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'failed');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-fail/resolve', { action: 'discard' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.entry.state, 'failed');
    assert.equal(res.data.entry.resolution, 'discarded');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-fail/resolve', { action: 'retry' }));
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'outbox/already-resolved');
  });
});

test('V6.4 outbox runtime: pause/gate/resume with legacy authVerified semantics and attachment progress gating', async () => {
  await withLegacyRuntime(async (runtime) => {
    const projectId = insertProject(runtime, 'p_w123_pause', runtime.bootstrap.workspaceId);

    // Manual pause blocks dispatch and keeps the entry.
    let res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-paused', projectId, 'held while paused')));
    assert.equal(res.status, 201);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/pause', { reason: 'manual' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.gate.paused, true);
    assert.equal(res.data.gate.reason, 'manual');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.processed, 0);
    assert.equal(res.data.stopped, 'paused');
    assert.equal(res.data.pauseReason, 'manual');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n, 0, 'paused flush created no prompt');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', {}));
    assert.equal(res.status, 200);
    assert.equal(res.data.resumed, true);
    assert.equal(res.data.gate.paused, false);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'acked');

    // Manual gate toggle (POST /gate) also works; invalid booleans / reasons are refused.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/gate', { paused: true, reason: 'manual' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.gate.paused, true);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/gate', { paused: false }));
    assert.equal(res.status, 200);
    assert.equal(res.data.gate.paused, false);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/gate', { paused: 'yes' }));
    assert.equal(res.status, 400);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/pause', { reason: 'because' }));
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'outbox/invalid-pause-reason');

    // Auth-kind pause in legacy (auth-unconfigured) mode requires the explicit
    // local authVerified assertion, matching the module contract.
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/pause', { reason: 'session_expired' }));
    assert.equal(res.status, 200);
    assert.equal(res.data.gate.reason, 'session_expired');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', {}));
    assert.equal(res.status, 403);
    assert.equal(res.data.code, 'outbox/auth-required');
    res = await jsonOf(await get(runtime.app, '/api/v1/outbox'));
    assert.equal(res.data.gate.paused, true, 'a refused resume leaves the gate paused');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', { authVerified: true }));
    assert.equal(res.status, 200);
    assert.equal(res.data.resumed, true);
    assert.equal(res.data.gate.paused, false);

    // Attachments: enqueue with metadata, flush is blocked until the host
    // reports the full byte count. Progress is monotonic and validated.
    const sha = 'a'.repeat(64);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-attach', projectId, 'with an attachment', {
      attachments: [{ attachmentId: 'att-w123', sizeBytes: 4, sha256: sha }],
    })));
    assert.equal(res.status, 201, res.text);
    assert.equal(res.data.entry.attachments.length, 1);
    assert.equal(res.data.entry.attachments[0].state, 'pending');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.processed, 0);
    assert.equal(res.data.stopped, 'blocked', 'an incomplete attachment blocks execution');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE metadata_json LIKE ?').get('%c-attach%').n, 0);

    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-attach/attachments/att-w123/progress', { uploadedBytes: 2 }));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.attachment.state, 'uploading');
    assert.equal(res.data.attachment.uploadedBytes, 2);
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-attach/attachments/att-w123/progress', { uploadedBytes: 1 }));
    assert.equal(res.status, 409);
    assert.equal(res.data.code, 'outbox/attachment-progress-regression');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-attach/attachments/att-w123/progress', { uploadedBytes: 4, complete: true, checksum: sha }));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.attachment.state, 'complete');
    res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}));
    assert.equal(res.data.results[0].outcome, 'acked', res.text);
    assert.equal(res.data.results[0].entry.attachments[0].state, 'complete');
  });
});

// ---------------------------------------------------------------------------
// Configured loopback-IdP mode — two accounts
// ---------------------------------------------------------------------------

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

async function signIn(app, { params = {} } = {}) {
  const startRes = await post(app, '/api/v1/auth/google/start', { returnTo: '/v3' });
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
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w123-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w123-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w123-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const ids = { orgId: 'o_w123_second', userId: 'u_w123_second_owner', workspaceId: 'w_w123_second', projectId: 'p_w123_second' };
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(ids.orgId, owner.tenant_id, 'W123 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(ids.userId, owner.tenant_id, SECOND_USER.email, 'W123 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ids.orgId, ids.userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(ids.workspaceId, ids.orgId, 'W123 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(ids.projectId, ids.workspaceId, 'W123 Second Project', 'greenfield', 'active');
  return ids;
}

async function prepareTwoAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const ownerMe = await (await get(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await get(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  return {
    second, owner, other,
    ownerAccountId: ownerMe.principal.accountId, otherAccountId: otherMe.principal.accountId,
  };
}

async function withAuthRuntime(provider, run) {
  await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const temp = tempDatabase('shall-w123-outbox-auth-');
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false,
      authTestIdp: provider, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try {
      await run(runtime, temp);
    } finally {
      try { runtime.closeOfflineOutboxes(); } catch { /* best effort */ }
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
}

test('V6.4 outbox runtime (auth, two accounts): signed-in users only; scope checks deny the other account; per-account queues never leak or flush each other', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime, temp) => {
      const accounts = await prepareTwoAccounts(runtime);
      const ownerProject = insertProject(runtime, 'p_w123_owner', runtime.bootstrap.workspaceId, 'W123 Owner Project');

      // Unauthenticated calls never reach the outbox (auth gate first).
      let res = await jsonOf(await get(runtime.app, '/api/v1/outbox'));
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', { ...outboxBody('c-anon', ownerProject, 'anon'), authVerified: true }));
      assert.equal(res.status, 401);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-anon', ownerProject, 'anon'), 'shall_web_session=not-a-session'));
      assert.equal(res.status, 401);

      // The owner (instance owner) enqueues into the owner project.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-owner', ownerProject, 'owner prompt'), accounts.owner.cookie));
      assert.equal(res.status, 201, res.text);
      assert.equal(res.data.entry.state, 'pending');

      // The second org owner enqueues into its own project and is denied the owner's project.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-second', accounts.second.projectId, 'second prompt'), accounts.other.cookie));
      assert.equal(res.status, 201, res.text);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-cross', ownerProject, 'cross-tenant write'), accounts.other.cookie));
      assert.ok([403, 404].includes(res.status), `cross-account enqueue must be denied, got ${res.status}`);
      assert.match(String(res.data.code || ''), /^authz\//);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_offline_outbox WHERE command_id = 'c-cross'").get().n, 0);

      // Each session sees only its own queue and counts.
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc', accounts.other.cookie));
      assert.equal(res.status, 200);
      assert.deepEqual(res.data.entries.map((entry) => entry.commandId), ['c-second']);
      assert.equal(res.data.total, 1);
      assert.equal(res.data.counts.total, 1);
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc', accounts.owner.cookie));
      assert.deepEqual(res.data.entries.map((entry) => entry.commandId), ['c-owner']);
      assert.equal(res.data.total, 1);

      // The other account cannot resolve the owner's entry (it is not in its queue).
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-owner/resolve', { action: 'discard' }, accounts.other.cookie));
      assert.equal(res.status, 404);
      assert.equal(res.data.code, 'outbox/not-found');
      // Events are filtered by the caller's accessible entries too.
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox/events?limit=500', accounts.other.cookie));
      assert.equal(res.status, 200);
      assert.equal(res.data.events.some((event) => event.commandId === 'c-owner'), false);
      assert.equal(res.data.events.some((event) => event.commandId === 'c-second'), true);

      // The second account's flush only dispatches its own entry.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}, accounts.other.cookie));
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.processed, 1);
      assert.equal(res.data.results[0].commandId, 'c-second');
      assert.equal(res.data.results[0].outcome, 'acked');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(accounts.second.projectId).n, 1);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(ownerProject).n, 0,
        'the other account flush must not execute the owner entry');
      assert.equal(runtime.offlineOutbox.get('c-second'), null, 'the second account queue is NOT the owner canonical outbox');
      assert.ok(runtime.offlineOutbox.get('c-owner'), 'the owner queue lives on runtime.offlineOutbox');

      // Owner flush then dispatches only the owner entry, same commandId metadata.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}, accounts.owner.cookie));
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.processed, 1);
      assert.equal(res.data.results[0].commandId, 'c-owner');
      const ownerRow = runtime.db.prepare('SELECT prompt_text, metadata_json FROM prompt_runs WHERE project_id = ?').get(ownerProject);
      assert.equal(ownerRow.prompt_text, 'owner prompt');
      assert.equal(JSON.parse(ownerRow.metadata_json).commandId, 'c-owner');

      // A durable per-account queue file exists for the non-owner account.
      const accountDir = join(temp.dir, 'outbox-accounts');
      assert.ok(existsSync(accountDir), 'per-account outbox storage directory exists');
      assert.equal(readdirSync(accountDir).filter((file) => file.endsWith('.sqlite')).length, 1);
      assert.equal((await jsonOf(await get(runtime.app, '/api/v1/outbox', accounts.owner.cookie))).data.total, 1);
    });
  } finally { await provider.close(); }
});

test('V6.4 outbox runtime (auth): resume of an auth pause uses the live server session, never a client authVerified boolean; gates are per account', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const ownerProject = insertProject(runtime, 'p_w123_owner_gate', runtime.bootstrap.workspaceId, 'W123 Owner Gate Project');

      // Gate paused for an auth reason by the signed-in owner.
      let res = await jsonOf(await post(runtime.app, '/api/v1/outbox/pause', { reason: 'session_expired' }, accounts.owner.cookie));
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.gate.paused, true);
      assert.equal(res.data.gate.reason, 'session_expired');

      // A body claiming authVerified:true WITHOUT a session is still 401 (gate first).
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', { authVerified: true }));
      assert.equal(res.status, 401);
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox', accounts.owner.cookie));
      assert.equal(res.data.gate.paused, true, 'the unauthenticated claim changed nothing');

      // The same body claim from the OTHER account does not lift the owner's pause.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', { authVerified: true }, accounts.other.cookie));
      assert.equal(res.status, 200);
      assert.equal(res.data.resumed, false, 'the other account has its own (unpaused) gate');
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox', accounts.owner.cookie));
      assert.equal(res.data.gate.paused, true);

      // A live verified server session lifts it even though the client sends
      // authVerified:false — the server's own session check is the proof.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', { authVerified: false }, accounts.owner.cookie));
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.resumed, true);
      assert.equal(res.data.gate.paused, false);

      // A paused auth gate blocks dispatch until that verified resume.
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-gated', ownerProject, 'gated prompt'), accounts.owner.cookie));
      assert.equal(res.status, 201);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/pause', { reason: 'revoked' }, accounts.owner.cookie));
      assert.equal(res.data.gate.reason, 'revoked');
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}, accounts.owner.cookie));
      assert.equal(res.data.processed, 0);
      assert.equal(res.data.stopped, 'paused');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(ownerProject).n, 0);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/resume', {}, accounts.owner.cookie));
      assert.equal(res.status, 200);
      assert.equal(res.data.resumed, true);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/flush', {}, accounts.owner.cookie));
      assert.equal(res.data.processed, 1);
      assert.equal(res.data.results[0].outcome, 'acked');

      // POST /gate paused:false behaves like resume (server-verified session).
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/gate', { paused: true, reason: 'session_expired' }, accounts.owner.cookie));
      assert.equal(res.data.gate.paused, true);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/gate', { paused: false }, accounts.owner.cookie));
      assert.equal(res.status, 200);
      assert.equal(res.data.gate.paused, false);
    });
  } finally { await provider.close(); }
});

test('V6.4 outbox runtime (auth): project-scoped write share can queue for the shared project; revocation removes it from list and blocks resolve', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const sharedProject = insertProject(runtime, 'p_w123_shared', runtime.bootstrap.workspaceId, 'W123 Shared Project');

      // Create an explicit read+write share for the second account via the real route.
      const shareRes = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.otherAccountId, resourceType: 'project', resourceId: sharedProject,
        actions: ['read', 'write'],
      }, accounts.owner.cookie);
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      const share = (await shareRes.json()).share;

      // The shared account may queue for the shared project through its own queue.
      let res = await jsonOf(await post(runtime.app, '/api/v1/outbox', outboxBody('c-shared', sharedProject, 'shared prompt'), accounts.other.cookie));
      assert.equal(res.status, 201, res.text);
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc', accounts.other.cookie));
      assert.equal(res.data.entries.some((entry) => entry.commandId === 'c-shared'), true);
      assert.equal(res.data.counts.total, 1);

      // Revoke the share: the queue row is no longer visible to the account and
      // resolve is refused on the stored entry's own scope.
      const revokeRes = await post(runtime.app, `/api/v1/shares/${share.id}/revoke`, { reason: 'w123 test revoke' }, accounts.owner.cookie);
      assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
      res = await jsonOf(await get(runtime.app, '/api/v1/outbox?order=desc', accounts.other.cookie));
      assert.equal(res.status, 200);
      assert.equal(res.data.entries.some((entry) => entry.commandId === 'c-shared'), false, 'revoked scope entries are hidden');
      assert.equal(res.data.counts.total, 0);
      res = await jsonOf(await post(runtime.app, '/api/v1/outbox/c-shared/resolve', { action: 'discard' }, accounts.other.cookie));
      assert.ok([403, 404].includes(res.status), `resolve after revoke is denied, got ${res.status}`);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?").get(sharedProject).n, 0);
    });
  } finally { await provider.close(); }
});
