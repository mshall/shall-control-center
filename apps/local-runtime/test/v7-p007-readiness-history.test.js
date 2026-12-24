// SW-409 / P0-07 / F4 — durable Execution Readiness check / recheck history.
//
// The w373 independent validation found that readiness history was in-memory
// only: a restart reset checkNumber to 1 and lost the last recheck. This file
// proves the SW-409 behaviour on the REAL createApp routes with a temp SQLite
// file (all migrations) and a temp dataDir:
//   * check 1 -> recheck 2 -> check 3, restart, next check is 4 (monotonic);
//   * the recheck summary + last-recheck time are persisted and restored;
//   * history is bounded (default last 50) while checkNumber keeps climbing;
//   * a tampered / malformed history fails closed with an explicit corruption
//     flag and is NEVER silently reset, overwritten or reported as fresh;
//   * the history endpoint is owner-only (signed-out 401, non-owner 403);
//   * entries are content-free: no prompt text, ids, paths, evidence, remedy,
//     provenance or inputs are stored;
//   * app.js stays a thin wiring layer under its 16,277-line gate.
//
// Fixtures: synthetic healthy host facts + an injected v7Now clock (same
// labelled fixture as the w373/w401 readiness tests). Everything is temp.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import {
  V7_READINESS_HISTORY_KEY, V7_READINESS_HISTORY_SCHEMA, V7_READINESS_HISTORY_VIEW_SCHEMA,
  V7_READINESS_HISTORY_VERSION, V7_READINESS_HISTORY_DEFAULT_LIMIT, V7_READINESS_HISTORY_ERROR_CODE,
  V7ReadinessHistoryError, buildReadinessHistoryEntry, createV7ReadinessHistory,
  createV7ReadinessHistoryRuntime, validateReadinessHistoryState, readinessHistoryStateDigest,
} from '../src/v7ReadinessHistory.js';
import { READINESS_CHECK_IDS } from '../../../packages/shall-product/src/executionReadiness.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

// ---- deterministic env (same approach as the w373/w401 readiness files) -----
const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
after(() => { for (const [key, value] of savedShallEnv) process.env[key] = value; });

const BASE = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const RAW_SECRET = 'W409_RAW_PROMPT_SECRET_DO_NOT_PERSIST_7f3a';
const PATH_SECRET = '/Users/private-owner/.ssh/id_w409';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});
const facts = () => JSON.parse(JSON.stringify(HW_FACTS));

function makeRuntime({ dir = null, clock = null, extra = {} } = {}) {
  const base = dir ?? mkdtempSync(join(tmpdir(), 'shall-w409-readiness-history-'));
  const dataDir = join(base, 'data');
  mkdirSync(dataDir, { recursive: true });
  const clk = clock ?? { now: BASE };
  const runtime = createApp({
    dbPath: join(base, 'readiness.sqlite'), dataDir,
    autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clk.now,
    v7HostResourceFacts: () => facts(),
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
    ...extra,
  });
  return { runtime, dir: base, clock: clk };
}
function closeRuntime(ctx, { remove = true } = {}) {
  try { ctx?.runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
  try { ctx?.runtime?.db?.close?.(); } catch { /* best effort */ }
  try { if (remove && ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}
async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}
const historyRow = (db) => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_READINESS_HISTORY_KEY) ?? null;
const historyText = (db) => historyRow(db)?.value_json ?? null;

// ===========================================================================
// 1. Pure module: content-free entry whitelist, integrity envelope, bounded
//    prune, last-recheck retention
// ===========================================================================
function fixtureSnapshot(at, { recheck = null } = {}) {
  return {
    evaluatedAt: at,
    unattendedAllowed: false,
    unattendedReasonCode: 'required_controls_blocked',
    supervisedReady: false,
    needsRecheck: false,
    overall: { status: 'Blocked' },
    checks: [
      {
        id: 'SHALL_V7_HARDWARE_ENFORCEMENT', status: 'Disabled', reasonCode: 'flag_disabled',
        reason: RAW_SECRET, remedy: { action: RAW_SECRET, code: RAW_SECRET },
        evidence: { prompt: RAW_SECRET, path: PATH_SECRET }, requiredForUnattended: true, effective: false,
      },
      { id: 'hostPressure', status: 'Enabled', reasonCode: null, evidence: { path: PATH_SECRET } },
      { id: 'backup', status: 'Degraded', reasonCode: 'backup_missing', evidence: { prompt: RAW_SECRET } },
    ],
    inputs: { observations: { permissions: { projectId: RAW_SECRET, userId: PATH_SECRET } } },
    provenance: [{ detail: RAW_SECRET, option: PATH_SECRET }],
    sources: [{ basis: RAW_SECRET }],
    recheck,
  };
}
function fixtureRecheck(at, previousAt) {
  return {
    previousEvaluatedAt: previousAt, checkedAt: at,
    changed: [{ id: 'backup', from: 'Degraded', to: 'Enabled', fromReasonCode: 'backup_missing', toReasonCode: null }],
    unchanged: 2, invalidated: [],
    previousUnattendedAllowed: false, becameUnattendedAllowed: false, lostUnattendedAllowed: false,
    previousSupervisedReady: false, becameSupervisedReady: false, lostSupervisedReady: false,
  };
}
function memoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

test('SW-409 helper: persisted entries use a strict content-free whitelist (no evidence/remedy/inputs/paths)', () => {
  const at = iso(BASE);
  const snapshot = fixtureSnapshot(at, { recheck: fixtureRecheck(at, iso(BASE - 1000)) });
  const entry = buildReadinessHistoryEntry(snapshot, { kind: 'recheck', checkNumber: 2 });
  assert.equal(entry.checkNumber, 2);
  assert.equal(entry.kind, 'recheck');
  assert.equal(entry.checkedAt, at);
  assert.deepEqual(Object.keys(entry).sort(), ['checkNumber', 'checkedAt', 'kind', 'recheck', 'results', 'summary']);
  assert.deepEqual(Object.keys(entry.summary).sort(), ['checkCount', 'enabledCount', 'needsRecheck', 'notEnabledCount', 'status', 'supervisedReady', 'unattendedAllowed', 'unattendedReasonCode']);
  assert.equal(entry.summary.status, 'Blocked');
  assert.equal(entry.summary.checkCount, 3);
  assert.equal(entry.summary.enabledCount, 1);
  assert.equal(entry.summary.notEnabledCount, 2);
  assert.equal(entry.summary.unattendedReasonCode, 'required_controls_blocked');
  assert.deepEqual(entry.results.map((result) => result.id), ['SHALL_V7_HARDWARE_ENFORCEMENT', 'hostPressure', 'backup']);
  for (const result of entry.results) assert.deepEqual(Object.keys(result).sort(), ['id', 'reasonCode', 'status']);
  assert.equal(entry.results[1].reasonCode, null);

  const text = JSON.stringify(entry);
  for (const forbidden of [RAW_SECRET, PATH_SECRET, '"evidence"', '"remedy"', '"inputs"', '"provenance"', '"sources"', '"checks"', '"reason"']) {
    assert.equal(text.includes(forbidden), false, `entry must not contain ${forbidden}`);
  }

  // Recheck summary is content-free too: ids/statuses/reason codes + counts.
  assert.equal(entry.recheck.previousEvaluatedAt, iso(BASE - 1000));
  assert.equal(entry.recheck.changedCount, 1);
  assert.equal(entry.recheck.unchangedCount, 2);
  assert.deepEqual(entry.recheck.changed, [{ id: 'backup', from: 'Degraded', to: 'Enabled', fromReasonCode: 'backup_missing', toReasonCode: null }]);
  for (const forbidden of [RAW_SECRET, PATH_SECRET, '"evidence"', '"remedy"']) assert.equal(JSON.stringify(entry.recheck).includes(forbidden), false);
});

test('SW-409 helper: durable checkNumber is monotonic, entries are pruned to the bound, last recheck survives prune', () => {
  const db = memoryDb();
  try {
    const store = createV7ReadinessHistory({ db, limit: 3 });
    let at = BASE;
    for (let i = 1; i <= 5; i += 1) {
      at += 1000;
      const recheck = i === 2 ? fixtureRecheck(iso(at), iso(at - 1000)) : null;
      const recorded = store.record(fixtureSnapshot(iso(at), { recheck }), { kind: recheck ? 'recheck' : 'check' });
      assert.equal(recorded.checkNumber, i, 'checkNumber is assigned monotonically by the store');
    }
    const view = store.view();
    assert.equal(view.schema, V7_READINESS_HISTORY_VIEW_SCHEMA);
    assert.equal(view.corrupt, false);
    assert.equal(view.corruption, null);
    assert.equal(view.checkNumber, 5);
    assert.equal(view.entryCount, 3);
    assert.equal(view.limit, 3);
    assert.deepEqual(view.entries.map((entry) => entry.checkNumber), [3, 4, 5], 'only the last 3 entries are retained');
    assert.deepEqual(view.range, { fromCheckNumber: 3, toCheckNumber: 5 });
    assert.equal(view.latest.checkNumber, 5);
    assert.equal(view.lastCheckedAt, iso(BASE + 5000));
    // The last recheck is kept even though its entry was pruned by bound.
    assert.equal(view.lastRecheck.checkNumber, 2);
    assert.equal(view.lastRecheckAt, iso(BASE + 2000));
    assert.equal(view.lastRecheck.recheck.changedCount, 1);
    assert.equal(view.entries.some((entry) => entry.kind === 'recheck'), false);

    const persisted = JSON.parse(historyText(db));
    assert.equal(persisted.schema, V7_READINESS_HISTORY_SCHEMA);
    assert.equal(persisted.version, V7_READINESS_HISTORY_VERSION);
    assert.equal(persisted.checkNumber, 5);
    assert.equal(persisted.entries.length, 3);
    assert.equal(typeof persisted.integrity, 'string');
    assert.equal(readinessHistoryStateDigest(persisted), persisted.integrity);
    assert.equal(V7_READINESS_HISTORY_DEFAULT_LIMIT, 50);
    assert.equal(store.limit, 3);
    assert.equal(V7_READINESS_HISTORY_KEY, 'v7.readiness.history.v1');
  } finally { db.close(); }
});

test('SW-409 helper: hash/schema/sequence/entry tampering yields an explicit corruption code; record fails closed and never overwrites', () => {
  const db = memoryDb();
  try {
    const store = createV7ReadinessHistory({ db, limit: 3 });
    store.record(fixtureSnapshot(iso(BASE)), { kind: 'check' });
    store.record(fixtureSnapshot(iso(BASE + 1000), { recheck: fixtureRecheck(iso(BASE + 1000), iso(BASE)) }), { kind: 'recheck' });
    const validText = historyText(db);
    const original = JSON.parse(validText);
    const write = (text) => db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(text, V7_READINESS_HISTORY_KEY);
    const assertCorrupt = (code) => {
      const view = store.view();
      assert.equal(view.corrupt, true, `view corrupt for ${code}`);
      assert.equal(view.corruption.code, code);
      assert.equal(view.checkNumber, null, 'a corrupt store is never reported as checkNumber 0/1');
      assert.deepEqual(view.entries, []);
      assert.equal(view.latest, null);
      assert.equal(view.lastRecheck, null);
    };
    const assertRecordFails = () => assert.throws(
      () => store.record(fixtureSnapshot(iso(BASE + 2000)), { kind: 'check' }),
      (error) => error instanceof V7ReadinessHistoryError && error.code === V7_READINESS_HISTORY_ERROR_CODE && error.status === 503,
    );

    // 1. tampered field without re-hash -> integrity
    const tampered = JSON.parse(validText); tampered.checkNumber = 99; const tamperedText = JSON.stringify(tampered);
    write(tamperedText);
    assertCorrupt('state-integrity');
    assertRecordFails();
    assert.equal(historyText(db), tamperedText, 'record never overwrites a tampered row');

    // 2. not JSON -> parse
    write('{not-json'); assertCorrupt('state-parse'); assertRecordFails(); assert.equal(historyText(db), '{not-json');

    // 3. wrong schema -> schema
    write(JSON.stringify({ schema: 'something-else', version: 1 })); assertCorrupt('state-schema'); assertRecordFails();

    // 4. unknown field even WITH a recomputed integrity -> schema
    const extra = JSON.parse(validText); extra.extra = RAW_SECRET; extra.integrity = readinessHistoryStateDigest(extra); write(JSON.stringify(extra));
    assertCorrupt('state-schema'); assertRecordFails();

    // 5. pruned sequence (entry dropped) WITH a recomputed integrity -> sequence
    const seq = JSON.parse(validText); seq.entries = [seq.entries[1]]; seq.integrity = readinessHistoryStateDigest(seq); write(JSON.stringify(seq));
    assertCorrupt('state-sequence'); assertRecordFails();

    // 6. invalid content-shaped field WITH a recomputed integrity -> entry
    const badEntry = JSON.parse(validText); badEntry.entries[0].results[0].reasonCode = 'this is not a code'; badEntry.integrity = readinessHistoryStateDigest(badEntry); write(JSON.stringify(badEntry));
    assertCorrupt('state-entries'); assertRecordFails();

    // 7. the untouched valid row still validates (no fake 'fresh' state was generated by the failures)
    write(validText);
    const restored = store.view();
    assert.equal(restored.corrupt, false);
    assert.equal(restored.checkNumber, 2);
    assert.equal(restored.entries.length, 2);
    assert.equal(validateReadinessHistoryState(original, { limit: 3 }), null);
    assert.equal(store.record(fixtureSnapshot(iso(BASE + 2000)), { kind: 'check' }).checkNumber, 3);
  } finally { db.close(); }
});

// ===========================================================================
// 2. Real createApp routes: 1 -> 2 -> 3, restart, 4; recheck summary survives
// ===========================================================================
const READINESS_KEYS = [
  'schema', 'version', 'evaluatedAt', 'evaluatedAtMs', 'evidenceValidUntil', 'evidenceValidUntilMs',
  'unattendedAllowed', 'unattendedReasonCode', 'supervisedReady', 'requiredForUnattended', 'statusByFlag',
  'checks', 'activeLeases', 'backups', 'overall', 'policy', 'inputs', 'viewSchema', 'adapterSchema',
  'needsRecheck', 'recheck', 'checkNumber', 'provenance', 'sources', 'collectionErrors',
];
const RECHECK_KEYS = [
  'previousEvaluatedAt', 'previousEvaluatedAtMs', 'checkedAt', 'checkedAtMs', 'changed', 'unchanged',
  'invalidated', 'previousUnattendedAllowed', 'becameUnattendedAllowed', 'lostUnattendedAllowed',
  'previousSupervisedReady', 'becameSupervisedReady', 'lostSupervisedReady',
];

test('SW-409 routes: checks 1->2->3 then restart continues at 4; recheck summary/time persisted; readiness response shape unchanged', { timeout: 120_000 }, async () => {
  const ctx1 = makeRuntime();
  let ctx2 = null;
  try {
    // GET 1
    let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(Object.keys(res.body), ['readiness'], 'readiness response stays exactly { readiness }');
    const first = res.body.readiness;
    assert.equal(first.checkNumber, 1);
    assert.equal(first.recheck, null);
    assert.deepEqual(Object.keys(first), READINESS_KEYS, 'no history field is injected into the readiness snapshot');
    assert.equal(first.evaluatedAt, iso(BASE));

    // POST recheck -> 2
    ctx1.clock.now += 1000;
    res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const second = res.body.readiness;
    assert.equal(second.checkNumber, 2);
    assert.ok(isRecord(second.recheck));
    assert.deepEqual(Object.keys(second.recheck), RECHECK_KEYS, 'the pure recheck diff shape is unchanged');
    assert.equal(second.recheck.previousEvaluatedAt, first.evaluatedAt);
    assert.equal(second.recheck.checkedAt, iso(BASE + 1000));
    assert.equal(second.recheck.changed.length + second.recheck.unchanged, READINESS_CHECK_IDS.length);

    // GET -> 3
    ctx1.clock.now += 1000;
    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200);
    const third = res.body.readiness;
    assert.equal(third.checkNumber, 3);
    assert.equal(third.recheck, null);

    // History owner GET: latest status + full bounded history.
    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    let history = res.body.history;
    assert.equal(history.schema, V7_READINESS_HISTORY_VIEW_SCHEMA);
    assert.equal(history.key, V7_READINESS_HISTORY_KEY);
    assert.equal(history.corrupt, false);
    assert.equal(history.corruption, null);
    assert.equal(history.checkNumber, 3);
    assert.equal(history.entryCount, 3);
    assert.equal(history.limit, 50);
    assert.deepEqual(history.entries.map((entry) => entry.checkNumber), [1, 2, 3]);
    assert.deepEqual(history.entries.map((entry) => entry.kind), ['check', 'recheck', 'check']);
    assert.deepEqual(history.range, { fromCheckNumber: 1, toCheckNumber: 3 });
    assert.equal(history.latest.checkNumber, 3);
    assert.equal(history.lastCheckedAt, iso(BASE + 2000));
    assert.equal(history.lastRecheck.checkNumber, 2);
    assert.equal(history.lastRecheckAt, iso(BASE + 1000));
    assert.equal(history.lastRecheck.checkedAt, iso(BASE + 1000));
    assert.equal(history.lastRecheck.recheck.previousEvaluatedAt, first.evaluatedAt);
    assert.equal(history.lastRecheck.recheck.changedCount, second.recheck.changed.length);
    assert.equal(history.lastRecheck.recheck.unchangedCount, second.recheck.unchanged);
    assert.deepEqual(history.lastRecheck.recheck.invalidated, second.recheck.invalidated);

    // Entry results equal the readiness checks' id/status/reasonCode exactly
    // (and nothing from evidence/remedy).
    assert.deepEqual(history.entries[1].results, second.checks.map((check) => ({ id: check.id, status: check.status, reasonCode: check.reasonCode ?? null })));
    assert.equal(history.entries[2].summary.status, third.overall.status);
    assert.equal(history.entries[2].summary.unattendedAllowed, third.unattendedAllowed);
    assert.equal(history.entries[2].summary.unattendedReasonCode, third.unattendedReasonCode);
    assert.equal(history.entries[2].summary.enabledCount, third.checks.filter((check) => check.status === 'Enabled').length);

    // Persisted row: only summaries, never the full snapshot.
    const storedText = historyText(ctx1.runtime.db);
    assert.ok(storedText && storedText.length > 0);
    for (const forbidden of ['"evidence"', '"remedy"', '"inputs"', '"provenance"', '"sources"', '"checks"', '"policy"', '"activeLeases"']) {
      assert.equal(storedText.includes(forbidden), false, `persisted row must not contain ${forbidden}`);
    }
    const storedDoc = JSON.parse(storedText);
    assert.equal(storedDoc.schema, V7_READINESS_HISTORY_SCHEMA);
    assert.equal(storedDoc.version, V7_READINESS_HISTORY_VERSION);
    assert.equal(storedDoc.checkNumber, 3);
    assert.equal(storedDoc.entries.length, 3);
    assert.equal(typeof storedDoc.integrity, 'string');
    assert.equal(readinessHistoryStateDigest(storedDoc), storedDoc.integrity);

    // ---- restart same SQLite file/dataDir: history is restored on boot ----
    const beforeRestart = { checkNumber: third.checkNumber, evaluatedAt: third.evaluatedAt };
    closeRuntime(ctx1, { remove: false });
    ctx2 = makeRuntime({ dir: ctx1.dir, clock: ctx1.clock });

    // History is available from the restored row BEFORE any new evaluation.
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    history = res.body.history;
    assert.equal(history.checkNumber, 3, 'history is restored on boot, not reset');
    assert.equal(history.entryCount, 3);
    assert.equal(history.lastRecheck.checkNumber, 2);
    assert.equal(history.lastRecheckAt, iso(BASE + 1000));

    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const fourth = res.body.readiness;
    assert.equal(fourth.checkNumber, beforeRestart.checkNumber + 1, 'restart continues at 4, not 1');
    assert.equal(fourth.checkNumber, 4);
    assert.equal(fourth.recheck, null, 'no cross-restart diff is fabricated from summaries');
    assert.deepEqual(Object.keys(fourth), READINESS_KEYS);

    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const fifth = res.body.readiness;
    assert.equal(fifth.checkNumber, 5, 'recheck after restart also stays monotonic');
    assert.equal(fifth.recheck.previousEvaluatedAt, fourth.evaluatedAt, 'post-restart recheck diffs against the first post-restart snapshot');
    assert.equal(fifth.recheck.checkedAt, iso(ctx2.clock.now));

    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    history = res.body.history;
    assert.equal(history.checkNumber, 5);
    assert.equal(history.entryCount, 5);
    assert.deepEqual(history.entries.map((entry) => entry.checkNumber), [1, 2, 3, 4, 5]);
    assert.equal(history.lastRecheck.checkNumber, 5);
    assert.equal(history.lastRecheckAt, iso(ctx2.clock.now));
    assert.equal(history.lastRecheck.recheck.previousEvaluatedAt, fourth.evaluatedAt);
  } finally {
    closeRuntime(ctx1, { remove: false });
    closeRuntime(ctx2, { remove: true });
  }
});

// ===========================================================================
// 3. Bound via real routes: 55 checks -> last 50 entries, numbers 6..55
// ===========================================================================
test('SW-409 routes: history is bounded to the last 50 entries while checkNumber keeps increasing', { timeout: 180_000 }, async () => {
  const ctx = makeRuntime();
  try {
    let last = null;
    for (let i = 1; i <= 55; i += 1) {
      ctx.clock.now = BASE + i * 1000;
      const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(res.status, 200, `check ${i}: ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.equal(res.body.readiness.checkNumber, i);
      last = res.body.readiness;
    }
    assert.equal(last.checkNumber, 55);
    const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    const history = res.body.history;
    assert.equal(history.checkNumber, 55);
    assert.equal(history.entryCount, 50);
    assert.equal(history.entries.length, 50);
    assert.deepEqual(history.range, { fromCheckNumber: 6, toCheckNumber: 55 });
    assert.equal(history.entries[0].checkNumber, 6);
    assert.equal(history.entries[49].checkNumber, 55);
    assert.equal(history.latest.checkNumber, 55);
    assert.equal(history.lastCheckedAt, iso(BASE + 55_000));
    assert.equal(JSON.parse(historyText(ctx.runtime.db)).entries.length, 50, 'persisted row is bounded too');
    assert.equal(JSON.parse(historyText(ctx.runtime.db)).checkNumber, 55);
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 4. Corruption via real routes: fail closed, explicit flag, never reset
// ===========================================================================
test('SW-409 routes: tampered/malformed history fails closed (503), exposes corruption flag, never resets or overwrites', { timeout: 120_000 }, async () => {
  const ctx1 = makeRuntime();
  let ctx2 = null;
  try {
    let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200);
    assert.equal(res.body.readiness.checkNumber, 1);
    res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200);
    assert.equal(res.body.readiness.checkNumber, 2);
    const validText = historyText(ctx1.runtime.db);

    // Tamper a field without recomputing the integrity digest.
    const tampered = JSON.parse(validText);
    tampered.checkNumber = 99;
    const tamperedText = JSON.stringify(tampered);
    ctx1.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(tamperedText, V7_READINESS_HISTORY_KEY);
    closeRuntime(ctx1, { remove: false });

    // Restore on boot sees the tampered row (never a silent reset to fresh).
    ctx2 = makeRuntime({ dir: ctx1.dir, clock: ctx1.clock });
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 503, JSON.stringify(res.body));
    assert.equal(res.body.code, V7_READINESS_HISTORY_ERROR_CODE);
    assert.match(res.body.error, /integrity validation/i);
    assert.equal(res.body.readiness, undefined, 'no readiness snapshot is served from a corrupt history');
    assert.equal(res.body.checkNumber, undefined);

    res = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 503);
    assert.equal(res.body.code, V7_READINESS_HISTORY_ERROR_CODE);
    assert.equal(res.body.readiness, undefined);

    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 503);
    assert.equal(res.body.code, V7_READINESS_HISTORY_ERROR_CODE);
    assert.equal(res.body.history.corrupt, true, 'history GET exposes an explicit corruption flag');
    assert.equal(res.body.history.corruption.code, 'state-integrity');
    assert.equal(res.body.history.checkNumber, null, 'corrupt history never reports a fresh checkNumber');
    assert.deepEqual(res.body.history.entries, []);
    assert.equal(historyText(ctx2.runtime.db), tamperedText, 'a corrupt row is never silently reset or overwritten');

    // Owner repairs the row (restore the exact valid text): numbering resumes at 3.
    ctx2.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(validText, V7_READINESS_HISTORY_KEY);
    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 3, 'after repair the monotonic history continues; nothing was faked or reset');
    const valid3Text = historyText(ctx2.runtime.db);

    // Parse corruption also fails closed with an explicit flag.
    ctx2.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', V7_READINESS_HISTORY_KEY);
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 503);
    assert.equal(res.body.history.corrupt, true);
    assert.equal(res.body.history.corruption.code, 'state-parse');
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 503);
    assert.equal(res.body.code, V7_READINESS_HISTORY_ERROR_CODE);
    assert.equal(historyText(ctx2.runtime.db), '{not-json', 'parse-corrupt row is not overwritten');

    // Repair again -> next check is 4 (the failed calls evaluated nothing).
    ctx2.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(valid3Text, V7_READINESS_HISTORY_KEY);
    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200);
    assert.equal(res.body.readiness.checkNumber, 4);
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    assert.equal(res.body.history.corrupt, false);
    assert.equal(res.body.history.checkNumber, 4);
    assert.deepEqual(res.body.history.entries.map((entry) => entry.checkNumber), [1, 2, 3, 4]);
  } finally {
    closeRuntime(ctx1, { remove: false });
    closeRuntime(ctx2, { remove: true });
  }
});

// ===========================================================================
// 5. Owner-only history API through the real loopback IdP
// ===========================================================================
const IDP = Object.freeze({
  clientId: '1234567890-w409history.apps.googleusercontent.com',
  clientSecret: 'w409-history-test-only-client-secret',
  issuer: 'https://accounts.google.com',
});
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w409-owner', email: 'w409-owner@example.invalid', email_verified: true,
  name: 'SW-409 History Owner', picture: 'https://example.invalid/w409-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w409-other', email: 'w409-other@example.invalid', email_verified: true,
  name: 'SW-409 History Other', picture: 'https://example.invalid/w409-other.png',
});
const IDP_CALLBACK = 'http://127.0.0.1:43174/api/v1/auth/google/callback';

async function withEnv(overrides, run) {
  const saved = new Map(Object.keys(overrides).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withLoopbackIdp(redirectUri, run) {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: IDP.clientId, clientSecret: IDP.clientSecret,
      redirectUri, users: [OWNER_USER, OTHER_USER], issuer: IDP.issuer,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    return await withEnv({
      SHALL_GOOGLE_CLIENT_ID: IDP.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: IDP.clientSecret,
      SHALL_GOOGLE_REDIRECT_URI: redirectUri,
      SHALL_AUTH_TEST_IDP: '1',
      SHALL_AUTH_TEST_DATA: '1',
      SHALL_AUTH_COOKIE_SECURE: undefined,
      NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
      SHALL_OWNER_EMAIL: 'w409-owner@shall.test',
      SHALL_OWNER_NAME: 'SW-409 History Owner',
    }, () => run(provider));
  } finally {
    try { await provider?.close?.(); } catch { /* best effort */ }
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

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start sets the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback IdP authorize status ${idpResponse.status}`);
  const callbackUrl = new URL(idpResponse.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback sets a session cookie');
  return `shall_web_session=${session.value}`;
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w409-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: IDP.issuer, subject, idempotencyKey: `w409-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w409-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w409_second';
  const userId = 'u_w409_second_owner';
  const workspaceId = 'w_w409_second';
  const projectId = 'p_w409_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W409 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w409-other@example.invalid', 'W409 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W409 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W409 Second Project', 'greenfield', 'active');
  return userId;
}

test('SW-409 owner-only: history endpoint is 401 signed-out and 403 non-owner; rejected requests never advance history', { timeout: 180_000 }, async () => {
  await withLoopbackIdp(IDP_CALLBACK, async (provider) => {
    const ctx = makeRuntime({ extra: { authTestIdp: provider } });
    try {
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const ownerCookie = await signIn(ctx.runtime.app);
      const otherCookie = await signIn(ctx.runtime.app, { params: { test_user: '1' } });

      let res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
      assert.equal(res.status, 401);
      assert.equal(res.body.code, 'auth/not-signed-in');
      assert.equal(res.body.history, undefined);

      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.readiness.checkNumber, 1);
      assert.equal(res.body.readiness.recheck, null);

      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: ownerCookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.history.checkNumber, 1);
      assert.equal(res.body.history.entries.length, 1);

      // Valid non-owner session: 403 authz/route-not-wired; no history leak.
      for (const path of ['/api/v1/v7/readiness/history', `/api/v1/v7/readiness/history?ownerId=${encodeURIComponent(ctx.runtime.bootstrap.owner.id)}`]) {
        res = await request(ctx.runtime.app, 'GET', path, undefined, { cookie: otherCookie });
        assert.equal(res.status, 403, `${path}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'authz/route-not-wired');
        assert.equal(res.body.history, undefined);
      }
      res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck',
        { ownerId: ctx.runtime.bootstrap.owner.id, isOwner: true }, { cookie: otherCookie });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'authz/route-not-wired');
      res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/history', {}, { cookie: otherCookie });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'authz/route-not-wired');

      // Non-owner 403s never reached the readiness runtime or the history store.
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: ownerCookie });
      assert.equal(res.status, 200);
      assert.equal(res.body.history.checkNumber, 1, 'rejected requests never advance the owner history');
      assert.equal(res.body.history.entryCount, 1);

      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: ownerCookie });
      assert.equal(res.status, 200);
      assert.equal(res.body.readiness.checkNumber, 2);
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: ownerCookie });
      assert.equal(res.body.history.checkNumber, 2);
      assert.equal(res.body.history.entries.length, 2);
    } finally { closeRuntime(ctx); }
  });
});

// ===========================================================================
// 6. Content-free in a real runtime: raw prompt text, ids, paths never stored
// ===========================================================================
test('SW-409 content-free: a real prompt and targeted readiness checks never persist prompt text, ids or paths', { timeout: 120_000 }, async () => {
  const ctx = makeRuntime();
  try {
    const projectRes = await request(ctx.runtime.app, 'POST', '/api/v1/projects', { name: `W409 project ${RAW_SECRET}`, workspaceId: ctx.runtime.bootstrap.workspaceId });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const promptRes = await request(ctx.runtime.app, 'POST', '/api/v1/prompts', {
      projectId, promptText: `${RAW_SECRET} do the thing`, title: `W409 secret title ${RAW_SECRET}`, queueOnly: true,
    });
    assert.equal(promptRes.status, 201, JSON.stringify(promptRes.body));
    const promptId = promptRes.body.id;
    // Make the prompt an active lease so the live snapshot's inputs really do
    // contain the prompt row/lease owner (and the permission observation
    // contains the project/user ids): none of that may leak into history.
    ctx.runtime.db.prepare("UPDATE prompt_runs SET status = 'running', lease_owner = ?, lease_expires_at = ?, started_at = ? WHERE id = ?")
      .run(`worker-${RAW_SECRET}`, iso(BASE + 3_600_000), iso(BASE), promptId);
    const target = `?projectId=${encodeURIComponent(projectId)}&promptId=${encodeURIComponent(promptId)}`;

    const first = await request(ctx.runtime.app, 'GET', `/api/v1/v7/readiness${target}`);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    // Sanity: the live snapshot (not persisted) does contain the secrets.
    assert.equal(JSON.stringify(first.body.readiness.inputs).includes(RAW_SECRET), true);
    ctx.clock.now += 1000;
    const second = await request(ctx.runtime.app, 'POST', `/api/v1/v7/readiness/recheck${target}`, { ownerId: ctx.runtime.bootstrap.owner.id });
    assert.equal(second.status, 200, JSON.stringify(second.body));

    const historyRes = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(historyRes.status, 200);
    const viewText = JSON.stringify(historyRes.body.history);
    const stored = historyText(ctx.runtime.db);
    assert.ok(stored && stored.length > 0);
    const forbidden = [
      RAW_SECRET, 'do the thing', promptId, projectId, ctx.runtime.bootstrap.workspaceId,
      ctx.runtime.bootstrap.owner.id, `worker-${RAW_SECRET}`, PATH_SECRET,
      ctx.runtime.dir, '/Users/', '/tmp/', 'shall-w409-readiness-history-',
      'promptText', '"prompt_text"', 'lease_owner', 'leaseOwner',
    ];
    for (const needle of forbidden) {
      assert.equal(viewText.includes(needle), false, `history view must not contain ${needle}`);
      assert.equal(stored.includes(needle), false, `persisted row must not contain ${needle}`);
    }
    for (const key of ['evidence', 'remedy', 'reason', 'provenance', 'sources', 'inputs', 'checks', 'policy', 'activeLeases', 'backups']) {
      assert.equal(stored.includes(`"${key}"`), false, `persisted row must not contain a ${key} field`);
    }
    // It still carries the content-free result summary / reason codes.
    assert.equal(historyRes.body.history.entries.length, 2);
    assert.equal(historyRes.body.history.entries[0].summary.checkCount, READINESS_CHECK_IDS.length);
    assert.ok(historyRes.body.history.entries[0].results.some((result) => result.id === 'SHALL_V7_HARDWARE_ENFORCEMENT' && result.reasonCode === 'flag_disabled'));
    assert.ok(historyRes.body.history.entries[0].results.some((result) => result.id === 'hostPressure' && result.status === 'Enabled'));
    assert.ok(stored.length < 200_000, 'bounded history row stays small');
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 7. Extraction / app.js line gate
// ===========================================================================
test('SW-409 extraction: app.js only wires the new module (under 16,291 lines) and the helper owns persistence + integrity', () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const SRC = join(HERE, '..', 'src');
  const appSource = readFileSync(join(SRC, 'app.js'), 'utf8');
  const helperSource = readFileSync(join(SRC, 'v7ReadinessHistory.js'), 'utf8');

  const appLines = appSource.split('\n').length - 1;
  assert.ok(appLines < 16291, `app.js must stay below the 16,291-line gate, got ${appLines}`);
  assert.equal(appSource.split("from './v7ReadinessHistory.js'").length - 1, 1, 'app.js imports the helper exactly once');
  assert.equal(appSource.split('createV7ReadinessHistory({ db })').length - 1, 1, 'the durability store is constructed exactly once');
  assert.equal(appSource.split('createV7ReadinessHistoryRuntime({').length - 1, 1, 'the history runtime wrapper is constructed exactly once');
  assert.equal(appSource.split("app.get('/api/v1/v7/readiness/history'").length - 1, 1, 'the owner history route is registered exactly once');
  assert.equal(appSource.split("app.get('/api/v1/v7/readiness'").length - 1, 1, 'the existing readiness GET is unchanged and registered once');
  assert.equal(appSource.split("app.post('/api/v1/v7/readiness/recheck'").length - 1, 1, 'the existing readiness POST is unchanged and registered once');

  // Persistence, canonical digest, schema validation, pruning and the response
  // whitelist live in the helper — not inline in app.js.
  for (const token of [V7_READINESS_HISTORY_KEY, V7_READINESS_HISTORY_SCHEMA, 'readinessHistoryStateDigest', 'canonicalJson', 'buildReadinessHistoryEntry']) {
    assert.equal(appSource.includes(token), false, `app.js must not inline ${token}`);
  }
  assert.ok(helperSource.includes(V7_READINESS_HISTORY_KEY));
  assert.ok(helperSource.includes('workforce_settings'));
  assert.ok(helperSource.includes('integrity'));
  assert.ok(helperSource.includes('sha256'));
  for (const token of ['createHash', "'node:crypto'"]) assert.ok(helperSource.includes(token));
  assert.equal(/from\s+['"][^'"]*app\.js['"]/.test(helperSource), false, 'the helper must not import app.js');
  assert.equal(helperSource.includes('node:fs'), false, 'the helper reads no filesystem paths');
  assert.equal(helperSource.includes('node:http'), false, 'the helper makes no network calls');
  assert.deepEqual(helperSource.match(/^import .*$/gm) ?? [], ["import { createHash } from 'node:crypto';"]);
});
