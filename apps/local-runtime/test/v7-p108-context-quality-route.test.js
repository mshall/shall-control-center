// V7.1 P1-08 / SW-429 — owner-only Context Quality route handler tests.
//
// Uses the real pure Context Quality adapter with a real ContextManager
// snapshot and a real temp SQLite file. Auth/context is injected as a fake
// session context (the same shape the app's central auth gate resolves) and
// the owner predicate is injected exactly as app.js would inject
// authIsInstanceOwner. No app.js edit, HTTP server, provider or owner data is
// used; the Hono registration test is an isolated in-process adapter test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  createContextManager,
  contextStableStringify,
} from '../../../packages/shall-product/src/contextManager.js';
import {
  buildContextQualityBundle,
  assessContextQualityFromSqlite,
  CONTEXT_QUALITY_ADAPTER_SCHEMA,
} from '../src/contextQualityAdapter.js';
import {
  V7_CONTEXT_STATE_KEY,
  V7_CONTEXT_STATE_SCHEMA,
  V7_CONTEXT_STATE_VERSION,
} from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ROUTE_ERROR_CODES,
  CONTEXT_QUALITY_ROUTE_LIMITATIONS,
  CONTEXT_QUALITY_ROUTE_METHOD,
  CONTEXT_QUALITY_ROUTE_PATH,
  CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,
  CONTEXT_QUALITY_ROUTE_SCHEMA,
  CONTEXT_QUALITY_ROUTE_VERSION,
  createContextQualityRouteHandler,
  registerContextQualityRoute,
} from '../src/contextQualityRoute.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const SENTINEL = 'W429_SENTINEL_RAW_CONTEXT_BODY';
const PRIVATE_EMAIL = 'w429-private-owner@example.invalid';
const PRIVATE_NAME = 'W429 PRIVATE OWNER NAME';
const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W429';
const ATTACK_WORKSPACE = 'ATTACKER_WORKSPACE_ID_W429';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W429/private.db';

const OWNER_ACCOUNT_ID = 'acct-w429-owner';
const OWNER_USER_ID = 'user-w429-owner';
const OTHER_ACCOUNT_ID = 'acct-w429-other';

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

const OWNER_CONTEXT = freezeDeep({
  kind: 'session',
  principal: {
    accountId: OWNER_ACCOUNT_ID,
    userId: OWNER_USER_ID,
    tenantId: 'tenant-w429',
    displayName: PRIVATE_NAME,
    email: PRIVATE_EMAIL,
    platformRole: 'owner',
    status: 'active',
    roles: ['org_owner'],
    isOwner: true,
  },
  session: {
    id: 'session-w429-owner',
    accountId: OWNER_ACCOUNT_ID,
    revokedAt: null,
  },
});

const OTHER_CONTEXT = freezeDeep({
  kind: 'session',
  principal: {
    accountId: OTHER_ACCOUNT_ID,
    userId: 'user-w429-other',
    tenantId: 'tenant-w429',
    displayName: 'W429 Other',
    email: 'w429-other@example.invalid',
    platformRole: 'member',
    status: 'active',
    roles: [],
    isOwner: false,
  },
  session: {
    id: 'session-w429-other',
    accountId: OTHER_ACCOUNT_ID,
    revokedAt: null,
  },
});

const isOwner = (authContext) => authContext?.principal?.accountId === OWNER_ACCOUNT_ID;

function persistedDocument(managerState) {
  return {
    schema: V7_CONTEXT_STATE_SCHEMA,
    version: V7_CONTEXT_STATE_VERSION,
    savedAt: iso(NOW),
    digest: sha256Hex(contextStableStringify(managerState)),
    managerState,
  };
}

function makeDocument() {
  const clock = { now: NOW - 5 * DAY };
  const manager = createContextManager({ clock: () => clock.now });
  const base = {
    layer: 'project_knowledge',
    category: 'decision',
    owner: 'owner',
    scope: { projectId: 'p1' },
    approved: true,
    pinned: false,
  };
  manager.createEntry({
    ...base, id: 'ctx-w429-active', pinned: true, topic: 'deploy-policy',
    title: `${SENTINEL}_TITLE_ACTIVE`, content: `${SENTINEL} BODY active deployment policy`,
    reviewAt: iso(NOW + 30 * DAY), reviewIntervalDays: 90,
  });
  manager.createEntry({
    ...base, id: 'ctx-w429-overdue', topic: 'deploy-policy',
    title: `${SENTINEL}_TITLE_OVERDUE`, content: `${SENTINEL} BODY overdue deployment policy`,
    reviewAt: iso(NOW - DAY), reviewIntervalDays: 30,
  });
  manager.createEntry({
    ...base, id: 'ctx-w429-missing-topic',
    title: `${SENTINEL}_TITLE_NO_TOPIC`, content: `${SENTINEL} BODY entry with no topic`,
  });
  manager.createEntry({
    ...base, id: 'ctx-w429-revoked', topic: 'old-policy',
    title: `${SENTINEL}_TITLE_REVOKED`, content: `${SENTINEL} BODY revoked entry`,
  });
  manager.revoke('ctx-w429-revoked');
  const managerState = manager.exportState();
  return { managerState, document: persistedDocument(managerState) };
}

const { managerState, document } = makeDocument();
const BUNDLE = buildContextQualityBundle(document, {}, { now: NOW });
const EXPECTED_REPORT = buildContextQualityBundle(document, {}, { now: NOW }).report;

function writeDb(dbPath, { createTable = true, value } = {}) {
  const db = new DatabaseSync(dbPath);
  try {
    if (createTable) {
      db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT)');
    }
    if (value !== undefined) {
      db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run(V7_CONTEXT_STATE_KEY, value, iso(NOW));
    }
  } finally {
    db.close();
  }
}

function assertFailClosed(outcome, status, code) {
  assert.equal(outcome.status, status);
  assert.equal(outcome.body.code, code);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal('report' in outcome.body, false, 'an error must never include a partial report');
  assert.equal('provenance' in outcome.body, false, 'an error must never include provenance');
  assert.equal('correctionRoutes' in outcome.body, false, 'an error must never include route hints');
  assert.deepEqual(JSON.parse(JSON.stringify(outcome.body)), outcome.body);
}

test('route: owner GET returns report + provenance + limitations + correction hints, derived actor only, and ignores request-supplied scope', async () => {
  const reads = [];
  const bundleWithExtras = {
    ...BUNDLE,
    rawContent: `${SENTINEL}_TOP_LEVEL_EXTRA`,
    input: { raw: `${SENTINEL}_INPUT_EXTRA` },
  };
  const before = JSON.stringify(bundleWithExtras);
  const handler = createContextQualityRouteHandler({
    readQuality: (...args) => {
      reads.push(args);
      return bundleWithExtras;
    },
    isOwner,
  });

  const outcome = await handler({
    method: 'GET',
    authContext: OWNER_CONTEXT,
    // None of these may be consulted: the handler only reads method/authContext.
    query: { ownerId: ATTACK_OWNER, workspaceId: ATTACK_WORKSPACE, path: ATTACK_PATH },
    body: { owner: ATTACK_OWNER, ownerId: ATTACK_OWNER, workspaceId: ATTACK_WORKSPACE, path: ATTACK_PATH },
    headers: { 'x-owner-id': ATTACK_OWNER, authorization: 'Bearer W429_SECRET_TOKEN' },
    owner: ATTACK_OWNER,
    ownerId: ATTACK_OWNER,
    workspaceId: ATTACK_WORKSPACE,
    path: ATTACK_PATH,
  });

  assert.equal(outcome.status, 200);
  assert.deepEqual(outcome.headers, { 'cache-control': 'no-store' });
  assert.equal(reads.length, 1, 'one GET reads the injected adapter once');
  assert.equal(reads[0].length, 0, 'readQuality must receive no request-derived arguments');
  assert.equal(JSON.stringify(bundleWithExtras), before, 'the injected bundle must not be mutated');

  const body = outcome.body;
  assert.equal(body.schema, CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, CONTEXT_QUALITY_ROUTE_VERSION);
  assert.deepEqual(body.route, { method: CONTEXT_QUALITY_ROUTE_METHOD, path: CONTEXT_QUALITY_ROUTE_PATH });
  assert.equal(CONTEXT_QUALITY_ROUTE_SCHEMA, 'shall.contextQualityRoute.v1');
  assert.equal(CONTEXT_QUALITY_ROUTE_PATH, '/api/v1/v7/context/quality');
  assert.equal(CONTEXT_QUALITY_ROUTE_METHOD, 'GET');
  assert.equal(body.readOnly, true);
  assert.equal(body.autoApply, false);
  assert.deepEqual(body.actor, {
    source: 'verified_session',
    userId: OWNER_USER_ID,
    accountId: OWNER_ACCOUNT_ID,
  });
  assert.deepEqual(body.adapter, {
    schema: CONTEXT_QUALITY_ADAPTER_SCHEMA,
    version: BUNDLE.version,
  });
  assert.deepEqual(body.report, EXPECTED_REPORT);
  assert.deepEqual(body.provenance, BUNDLE.provenance);
  assert.deepEqual(body.limitations, [...CONTEXT_QUALITY_ROUTE_LIMITATIONS]);
  assert.deepEqual(body.correctionRoutes, BUNDLE.correctionRoutes);
  assert.ok(body.limitations.length > 0);
  assert.match(body.limitations[0], /Read-only/);
  assert.ok(body.report.corrections.length > 0, 'fixture must exercise correction route hints');
  assert.equal(body.correctionRoutes.length, body.report.corrections.length);
  for (const hint of body.correctionRoutes) {
    assert.equal(hint.requiresOwnerAction, true);
    assert.equal(hint.autoApply, false);
  }

  // Explicit allowlist: extra reader fields and private auth fields never leak.
  assert.deepEqual(Object.keys(body).sort(), [
    'actor', 'adapter', 'autoApply', 'correctionRoutes', 'limitations', 'provenance',
    'readOnly', 'report', 'route', 'schema', 'version',
  ].sort());
  const serialized = JSON.stringify(body);
  for (const forbidden of [
    SENTINEL, ATTACK_OWNER, ATTACK_WORKSPACE, ATTACK_PATH, PRIVATE_EMAIL, PRIVATE_NAME,
    'Bearer W429_SECRET_TOKEN',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `response must not contain ${forbidden}`);
  }
  assert.equal(body.report.digest, EXPECTED_REPORT.digest);
  assert.deepEqual(JSON.parse(serialized), body);
});

test('route: missing and malformed auth contexts are rejected; non-owner is forbidden; provenance/owner are never trusted from the context beyond the injected predicate', async () => {
  let reads = 0;
  let ownerCalls = 0;
  const handler = createContextQualityRouteHandler({
    readQuality: () => { reads += 1; return BUNDLE; },
    isOwner: (ctx) => { ownerCalls += 1; return isOwner(ctx); },
  });

  const missing = await handler({ method: 'GET' });
  assertFailClosed(missing, 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired);
  assert.deepEqual(missing.body, { error: 'not signed in', code: 'auth/not-signed-in' });
  const missingNull = await handler({ method: 'GET', authContext: null });
  assertFailClosed(missingNull, 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired);

  const invalidContexts = [
    'not-an-object',
    [],
    {},
    { kind: 'legacy', principal: OWNER_CONTEXT.principal, session: OWNER_CONTEXT.session },
    { kind: 'session' },
    { kind: 'session', principal: null, session: {} },
    { kind: 'session', principal: OWNER_CONTEXT.principal },
    { kind: 'session', principal: { ...OWNER_CONTEXT.principal, userId: '' }, session: OWNER_CONTEXT.session },
    { kind: 'session', principal: { ...OWNER_CONTEXT.principal, accountId: '   ' }, session: OWNER_CONTEXT.session },
    { kind: 'session', principal: { ...OWNER_CONTEXT.principal, status: 'disabled' }, session: OWNER_CONTEXT.session },
    { kind: 'session', principal: OWNER_CONTEXT.principal, session: { accountId: 'acct-other-than-principal' } },
    { kind: 'session', principal: OWNER_CONTEXT.principal, session: { ...OWNER_CONTEXT.session, revokedAt: iso(NOW) } },
    { kind: 'session', principal: [], session: [] },
  ];
  for (const authContext of invalidContexts) {
    const out = await handler({ method: 'GET', authContext });
    assertFailClosed(out, 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid);
    assert.equal(JSON.stringify(out.body).includes(PRIVATE_EMAIL), false);
  }
  assert.equal(reads, 0, 'missing/invalid auth must never read');
  assert.equal(ownerCalls, 0, 'missing/invalid auth must never evaluate the owner predicate');

  const nonOwner = await handler({ method: 'GET', authContext: OTHER_CONTEXT });
  assertFailClosed(nonOwner, 403, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
  assert.equal(reads, 0);
  assert.equal(ownerCalls, 1);

  // Only strictly true grants access; truthy values fail closed.
  for (const answer of [false, undefined, null, 'true', 1, {}, []]) {
    const h = createContextQualityRouteHandler({
      readQuality: () => { reads += 1; return BUNDLE; },
      isOwner: () => answer,
    });
    const out = await h({ method: 'GET', authContext: OWNER_CONTEXT });
    assertFailClosed(out, 403, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
  }
  // A throwing/rejecting predicate denies access and never leaks its error text.
  for (const predicate of [
    () => { throw new Error('SECRET_PREDICATE_ERROR /tmp/w429'); },
    async () => { throw new Error('SECRET_PREDICATE_ERROR /tmp/w429'); },
  ]) {
    const h = createContextQualityRouteHandler({ readQuality: () => BUNDLE, isOwner: predicate });
    const out = await h({ method: 'GET', authContext: OWNER_CONTEXT });
    assertFailClosed(out, 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError);
    assert.equal(JSON.stringify(out.body).includes('SECRET_PREDICATE_ERROR'), false);
  }
  assert.equal(reads, 0, 'rejected callers must never reach the adapter reader');
});

test('route: only GET is allowed for an authenticated owner; other methods return 405 and never read; auth checks precede method', async () => {
  let reads = 0;
  const handler = createContextQualityRouteHandler({
    readQuality: () => { reads += 1; return BUNDLE; },
    isOwner,
  });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get', undefined, '']) {
    const out = await handler({ method, authContext: OWNER_CONTEXT });
    assertFailClosed(out, 405, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.equal(out.headers.allow, 'GET');
    assert.equal(reads, 0, `${String(method)} must not read the adapter`);
  }
  const missingAuthPost = await handler({ method: 'POST' });
  assertFailClosed(missingAuthPost, 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired);
  const nonOwnerPost = await handler({ method: 'POST', authContext: OTHER_CONTEXT });
  assertFailClosed(nonOwnerPost, 403, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
  assert.equal(reads, 0);

  const ok = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
  assert.equal(ok.status, 200);
  assert.equal(reads, 1);
});

test('route: real temp SQLite state is read through the readOnly adapter; owner response is deterministic, content-free and leaves DB bytes unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w429-quality-route-'));
  const dbPath = join(dir, 'quality-route.db');
  try {
    writeDb(dbPath, { value: JSON.stringify(document) });
    const before = sha256File(dbPath);
    let reads = 0;
    const handler = createContextQualityRouteHandler({
      readQuality: () => {
        reads += 1;
        return assessContextQualityFromSqlite(dbPath, {}, { now: NOW });
      },
      isOwner,
    });
    const direct = buildContextQualityBundle(document, {}, { now: NOW });
    const out = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(reads, 1);
    assert.equal(out.body.provenance.state.digestVerified, true);
    assert.equal(out.body.provenance.state.digest, document.digest);
    assert.equal(out.body.provenance.state.savedAt, iso(NOW));
    assert.equal(out.body.report.summary.entries, managerState.entries.length);
    assert.equal(out.body.report.summary.excludedEntries.revoked, 1);
    assert.equal(out.body.report.assessedAt, iso(NOW));
    assert.deepEqual(out.body.report, direct.report);
    assert.deepEqual(out.body.provenance, direct.provenance);
    assert.deepEqual(out.body.correctionRoutes, direct.correctionRoutes);
    assert.equal(out.body.actor.userId, OWNER_USER_ID);
    const serialized = JSON.stringify(out.body);
    assert.equal(serialized.includes(SENTINEL), false, 'raw persisted content must never be returned');
    assert.equal(serialized.includes(PRIVATE_EMAIL), false);
    assert.equal(sha256File(dbPath), before, 'the handler must not change the SQLite file bytes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('route: corrupt and missing persisted state fail closed as 503 JSON errors with no report source leak', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w429-quality-corrupt-'));
  try {
    const rows = [
      {
        name: 'missing-row.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable, setup: () => {},
      },
      {
        name: 'invalid-json.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
        setup: (path) => writeDb(path, { value: '{not-json W429_CORRUPT_SECRET' }),
      },
    ];
    const tampered = JSON.parse(JSON.stringify(document));
    tampered.managerState.entries.find((entry) => entry.id === 'ctx-w429-active').topic = 'tampered-topic';
    rows.push({
      name: 'tampered-digest.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      setup: (path) => writeDb(path, { value: JSON.stringify(tampered) }),
    });
    // SW-444: a malformed stored digest (not 64 lowercase hex) is corrupt state,
    // never a 500 internal error.
    const malformedDigest = JSON.parse(JSON.stringify(document));
    malformedDigest.digest = 'W444-not-a-64-hex-digest';
    rows.push({
      name: 'malformed-digest.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      setup: (path) => writeDb(path, { value: JSON.stringify(malformedDigest) }),
    });
    // SW-444: persisted entries/scopes that the pure assessor rejects are also
    // corrupt persisted state (valid digest over a structurally invalid state).
    const invalidEntry = JSON.parse(JSON.stringify(document));
    invalidEntry.managerState.entries[0].status = 'W444-not-a-status';
    invalidEntry.digest = sha256Hex(contextStableStringify(invalidEntry.managerState));
    rows.push({
      name: 'invalid-entry-status.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      setup: (path) => writeDb(path, { value: JSON.stringify(invalidEntry) }),
    });
    const duplicateEntry = JSON.parse(JSON.stringify(document));
    duplicateEntry.managerState.entries[1].id = duplicateEntry.managerState.entries[0].id;
    duplicateEntry.digest = sha256Hex(contextStableStringify(duplicateEntry.managerState));
    rows.push({
      name: 'duplicate-entry-id.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      setup: (path) => writeDb(path, { value: JSON.stringify(duplicateEntry) }),
    });
    rows.push({
      name: 'not-a-database.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      setup: (path) => writeFileSync(path, 'W444 not a SQLite database file'),
    });
    rows.push({
      name: 'no-settings-table.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable,
      setup: (path) => writeDb(path, { createTable: false }),
    });
    rows.push({
      name: 'does-not-exist.db', code: CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable,
      // no file: assessContextQualityFromSqlite opens readOnly and fails closed
    });

    for (const row of rows) {
      const dbPath = join(dir, row.name);
      if (row.setup) row.setup(dbPath);
      let before = null;
      try { before = sha256File(dbPath); } catch { /* nonexistent-file case */ }
      const handler = createContextQualityRouteHandler({
        readQuality: () => assessContextQualityFromSqlite(dbPath, {}, { now: NOW }),
        isOwner,
      });
      const out = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
      assertFailClosed(out, 503, row.code);
      assert.deepEqual(Object.keys(out.body).sort(), ['code', 'error']);
      assert.equal(JSON.stringify(out.body).includes('W429_CORRUPT_SECRET'), false);
      assert.equal(JSON.stringify(out.body).includes(dbPath), false, 'no filesystem path may be echoed');
      assert.equal(JSON.stringify(out.body).includes('workforce_settings'), false, 'no SQL/schema detail may be echoed');
      if (before !== null) assert.equal(sha256File(dbPath), before, 'failed reads must not change bytes');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('route: injected reader errors map fail-closed by whitelisted code; unknown errors never expose raw text; malformed bundles are rejected', async () => {
  const cases = [
    ['context_quality/state_digest_mismatch', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['context_quality/state_invalid_json', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['context_quality/invalid_state_digest', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['contextQuality/invalid-entry', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['contextQuality/duplicate-entry-id', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['contextQuality/invalid-scope', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt],
    ['context_quality/state_not_found', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable],
    ['context_quality/sqlite_read_failed', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable],
    ['context_quality/sqlite_open_failed', 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable],
    ['context_quality/invalid_options', 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidConfiguration],
    ['contextQuality/missing-clock', 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidConfiguration],
    ['not/a-real-code', 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError],
  ];
  for (const [code, status, expectedCode] of cases) {
    const error = Object.assign(new Error(`SECRET_READER_ERROR /tmp/w429/${code}`), { code });
    const handler = createContextQualityRouteHandler({
      readQuality: () => { throw error; },
      isOwner,
    });
    const out = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
    assertFailClosed(out, status, expectedCode);
    const text = JSON.stringify(out.body);
    assert.equal(text.includes('SECRET_READER_ERROR'), false);
    assert.equal(text.includes('/tmp/w429'), false);
  }
  // SW-444: the adapter keeps the driver text of a corrupt SQLite container
  // ("file is not a database"). That shape is corrupt state, not unavailable,
  // and the driver text must not be echoed.
  for (const code of ['context_quality/sqlite_read_failed', 'context_quality/sqlite_open_failed']) {
    const handler = createContextQualityRouteHandler({
      readQuality: () => {
        throw Object.assign(new Error('file is not a database W444_SECRET_DRIVER_TEXT'), { code });
      },
      isOwner,
    });
    const out = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
    assertFailClosed(out, 503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(JSON.stringify(out.body).includes('W444_SECRET_DRIVER_TEXT'), false);
  }
  const rejecting = createContextQualityRouteHandler({
    readQuality: async () => { throw new Error('SECRET_ASYNC_ERROR'); },
    isOwner,
  });
  const rejected = await rejecting({ method: 'GET', authContext: OWNER_CONTEXT });
  assertFailClosed(rejected, 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(rejected.body).includes('SECRET_ASYNC_ERROR'), false);

  const hintWithWrongSchema = BUNDLE.correctionRoutes.map((hint, index) =>
    index === 0 ? { ...hint, schema: 'shall.not.a.route.hint' } : hint);
  const invalidBundles = [
    null,
    {},
    { ...BUNDLE, schema: 'shall.other.adapter' },
    { ...BUNDLE, version: 2 },
    { ...BUNDLE, readOnly: false },
    { ...BUNDLE, autoApply: true },
    { ...BUNDLE, report: null },
    { ...BUNDLE, report: { ...BUNDLE.report, schema: 'shall.other.report' } },
    { ...BUNDLE, report: { ...BUNDLE.report, readOnly: false } },
    { ...BUNDLE, report: { ...BUNDLE.report, corrections: 'not-an-array' } },
    { ...BUNDLE, provenance: null },
    { ...BUNDLE, provenance: { ...BUNDLE.provenance, schema: 'shall.other.provenance' } },
    { ...BUNDLE, correctionRoutes: [] },
    { ...BUNDLE, correctionRoutes: hintWithWrongSchema },
    { ...BUNDLE, correctionRoutes: [...BUNDLE.correctionRoutes, BUNDLE.correctionRoutes[0]] },
    { ...BUNDLE, rawContent: `${SENTINEL}_INVALID_BUNDLE` , report: { ...BUNDLE.report, schema: 'wrong' } },
  ];
  for (const invalidBundle of invalidBundles) {
    const handler = createContextQualityRouteHandler({
      readQuality: () => invalidBundle,
      isOwner,
    });
    const out = await handler({ method: 'GET', authContext: OWNER_CONTEXT });
    assertFailClosed(out, 500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.equal(JSON.stringify(out.body).includes(SENTINEL), false);
  }

  // A structurally valid bundle that cannot be JSON-serialized also fails closed.
  const cyclic = { ...BUNDLE, report: { ...BUNDLE.report } };
  cyclic.report.self = cyclic.report;
  const cyclicHandler = createContextQualityRouteHandler({
    readQuality: () => cyclic,
    isOwner,
  });
  assertFailClosed(await cyclicHandler({ method: 'GET', authContext: OWNER_CONTEXT }),
    500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidReaderResult);

  // Factory validation: missing/invalid injected dependencies fail at wiring time.
  assert.throws(() => createContextQualityRouteHandler(), TypeError);
  assert.throws(() => createContextQualityRouteHandler({ readQuality: () => BUNDLE }), TypeError);
  assert.throws(() => createContextQualityRouteHandler({ readQuality: () => BUNDLE, isOwner: true }), TypeError);
  assert.throws(() => createContextQualityRouteHandler({ readQuality: null, isOwner }), TypeError);
});

test('route: Hono registration is exact-path GET-only through the injected auth context; owner 200, non-owner 403, missing/invalid 401, non-GET 405', async () => {
  const app = new Hono();
  let reads = 0;
  let readArgs = null;
  app.use('*', async (c, next) => {
    const role = c.req.header('x-test-session');
    if (role === 'owner') c.set('authContext', OWNER_CONTEXT);
    else if (role === 'other') c.set('authContext', OTHER_CONTEXT);
    else if (role === 'invalid') c.set('authContext', { kind: 'session', principal: null, session: {} });
    await next();
  });
  registerContextQualityRoute(app, {
    readQuality: (...args) => { reads += 1; readArgs = args; return BUNDLE; },
    isOwner,
  });
  const url = `http://localhost${CONTEXT_QUALITY_ROUTE_PATH}`;
  const get = (headers = {}) => app.request(url, { headers });

  const ownerRes = await get({ 'x-test-session': 'owner' });
  assert.equal(ownerRes.status, 200);
  assert.match(ownerRes.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(ownerRes.headers.get('cache-control'), 'no-store');
  const ownerBody = await ownerRes.json();
  assert.equal(ownerBody.schema, CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA);
  assert.equal(ownerBody.actor.userId, OWNER_USER_ID);
  assert.equal(ownerBody.actor.accountId, OWNER_ACCOUNT_ID);
  assert.deepEqual(ownerBody.report, EXPECTED_REPORT);
  assert.equal(reads, 1);
  assert.deepEqual(readArgs, []);

  for (const [role, status, code] of [
    [undefined, 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired],
    ['invalid', 401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid],
    ['other', 403, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner],
  ]) {
    const headers = role === undefined ? {} : { 'x-test-session': role };
    const res = await get(headers);
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.equal(body.code, code);
    assert.equal('report' in body, false);
  }
  assert.equal(reads, 1, 'rejected Hono requests must not read the adapter');

  const postRes = await app.request(url, { method: 'POST', headers: { 'x-test-session': 'owner' } });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET');
  assert.equal(postRes.headers.get('cache-control'), 'no-store');
  const postBody = await postRes.json();
  assert.equal(postBody.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed);
  assert.equal(reads, 1);

  const headRes = await app.request(url, { method: 'HEAD', headers: { 'x-test-session': 'owner' } });
  assert.equal(headRes.status, 405);
  assert.equal(headRes.headers.get('allow'), 'GET');
  assert.equal(reads, 1);

  // Spoofed query/header scope never changes the server-derived actor or read arguments.
  const spoofUrl = `${url}?ownerId=${encodeURIComponent(ATTACK_OWNER)}&workspaceId=${encodeURIComponent(ATTACK_WORKSPACE)}&path=${encodeURIComponent(ATTACK_PATH)}`;
  const spoofRes = await app.request(spoofUrl, {
    headers: {
      'x-test-session': 'owner',
      'x-owner-id': ATTACK_OWNER,
      'x-workspace-id': ATTACK_WORKSPACE,
    },
  });
  assert.equal(spoofRes.status, 200);
  const spoofBody = await spoofRes.json();
  assert.deepEqual(spoofBody.actor, {
    source: 'verified_session', userId: OWNER_USER_ID, accountId: OWNER_ACCOUNT_ID,
  });
  assert.equal(JSON.stringify(spoofBody).includes(ATTACK_OWNER), false);
  assert.equal(JSON.stringify(spoofBody).includes(ATTACK_WORKSPACE), false);
  assert.equal(JSON.stringify(spoofBody).includes(ATTACK_PATH), false);
  assert.equal(reads, 2);
  assert.deepEqual(readArgs, []);

  const extraPathRes = await app.request(`${url}/extra`, { headers: { 'x-test-session': 'owner' } });
  assert.equal(extraPathRes.status, 404);
  assert.equal(reads, 2);

  assert.throws(() => registerContextQualityRoute({}, { readQuality: () => BUNDLE, isOwner }), TypeError);
  assert.throws(() => registerContextQualityRoute(app, { readQuality: () => BUNDLE }), TypeError);
});

test('route: module stays pure/injected (no db/fs/network/wall-clock/request-input code); constants are frozen and documented', () => {
  const source = readFileSync(new URL('../src/contextQualityRoute.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s+['"]node:(?:sqlite|fs|child_process|net|http|https)['"]/);
  assert.doesNotMatch(source, /from\s+['"][^'"]*\/app\.js['"]/);
  assert.doesNotMatch(source, /Date\.now\s*\(/);
  assert.doesNotMatch(source, /new\s+Date\s*\(/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /c\.req\.(?:query|json|header|param|path)\b/);
  assert.doesNotMatch(source, /\b(?:writeFileSync|appendFileSync|execFileSync|spawnSync)\b/);

  assert.equal(Object.isFrozen(CONTEXT_QUALITY_ROUTE_ERROR_CODES), true);
  assert.equal(Object.isFrozen(CONTEXT_QUALITY_ROUTE_LIMITATIONS), true);
  assert.ok(CONTEXT_QUALITY_ROUTE_LIMITATIONS.every((line) => typeof line === 'string' && line.length > 0));
  for (const key of ['authRequired', 'authInvalid', 'notOwner', 'methodNotAllowed', 'stateUnavailable', 'stateCorrupt', 'invalidConfiguration', 'invalidReaderResult', 'internalError']) {
    assert.equal(typeof CONTEXT_QUALITY_ROUTE_ERROR_CODES[key], 'string');
  }
});
