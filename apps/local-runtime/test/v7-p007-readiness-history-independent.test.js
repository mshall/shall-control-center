// SW-423 / P0-07 / R05 — independent validation of the SW-409 durable
// readiness check/recheck history (the w373 F4 fix).
//
// Scope: NEW test file only; no source edits. Every behaviour below goes
// through the real createApp routes with a temp SQLite FILE (all migrations),
// a temp dataDir, injected v7Now clock, labelled synthetic host facts, and —
// for the owner boundary — a real loopback IdP with real session cookies.
//
// Independently re-verified (base 481b2509 = SW-409 merge):
//   * fresh history is empty and history reads never fabricate a row, never
//     invoke the evaluator and never consume a check number;
//   * GET readiness -> 1, POST recheck -> 2, GET -> 3; restart the same DB ->
//     history restored before any evaluation, next GET -> 4, recheck -> 5;
//     first post-restart snapshot has recheck:null (no diff fabricated);
//   * readiness snapshot shape is unchanged (no injected history field);
//   * the 50-entry bound prunes to 6..55 while checkNumber and lastRecheck
//     (#2) survive pruning and restart; numbering continues 56 then 57;
//   * tampered / malformed rows fail closed 503 v7/readiness-history-corrupt
//     on GET/POST readiness and GET history, the evaluator does not run
//     (host facts not read; v7.runtime.state.v1 hardware.evaluatedAt not
//     moved), the corrupt row stays byte-identical (never reset), a restart
//     with the corrupt row stays 503, and restoring the valid row resumes
//     numbering from the same value;
//   * history GET is owner-only via the real loopback IdP: signed-out 401,
//     valid non-owner 403 authz/route-not-wired (query/body spoofs ignored),
//     rejected attempts never advance history or leak a history body;
//   * owner history view shape/summary is content-free: no prompt text,
//     titles, ids, lease owner, paths, evidence, remedy, provenance, inputs,
//     tokens or cookies in the view or the persisted row;
//   * concurrent single-process readiness calls get unique contiguous
//     checkNumbers with no lost history update;
//   * documented limits: the unkeyed SHA-256 envelope is tamper-evident, not
//     a MAC (a well-formed rehashed summary edit is accepted); the entry bound
//     is not stored in the row, so validation assumes the current limit;
//   * residual GAP probe: deleting the history row (or restoring an older
//     valid row) resets/rewinds checkNumber without a 503 — only a present
//     but invalid row fails closed; there is no out-of-DB monotonic anchor.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import {
  V7_READINESS_HISTORY_KEY, V7_READINESS_HISTORY_SCHEMA, V7_READINESS_HISTORY_VIEW_SCHEMA,
  V7_READINESS_HISTORY_VERSION, V7_READINESS_HISTORY_DEFAULT_LIMIT, V7_READINESS_HISTORY_ERROR_CODE,
  createV7ReadinessHistory, validateReadinessHistoryState, readinessHistoryStateDigest,
} from '../src/v7ReadinessHistory.js';
import { READINESS_CHECK_IDS } from '../../../packages/shall-product/src/executionReadiness.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

// ---- deterministic env (same prefixed-env hygiene as the readiness tests) ----
const EVIDENCE_OUT = process.env.SHALL_V7_P007_READINESS_HISTORY_INDEPENDENT_EVIDENCE || '';
const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

const EVIDENCE = {
  schema: 'shall.v7.p007ReadinessHistoryIndependentValidation.v1',
  kind: 'v7-p007-readiness-history-independent-validation',
  task: 'SW-423/P0-07/R05',
  requirement: 'P0-07 Execution Readiness — independent validation of the SW-409 durable readiness history (w373 F4 fix)',
  branch: 'swarm/v7-p007-readiness-history-independent',
  baseCommit: '481b250918a882e9ebf861489759d2503f98bdbe',
  worktree: '.worktrees/worker-423-history-audit',
  generatedAt: null,
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  release: os.release(),
  fixture:
    'All scenarios use labelled synthetic host facts + an injected v7Now clock in a temp SQLite FILE (all migrations) '
    + 'and temp dataDir; the owner boundary uses a real loopback IdP with real session cookies. Synthetic host facts '
    + 'are a fixture, not a readiness claim about this machine or any real credential.',
  observed: {},
  findings: [],
  limits: [],
  verification: {},
};

after(() => {
  if (EVIDENCE_OUT) {
    EVIDENCE.generatedAt = new Date().toISOString();
    const target = resolve(process.cwd(), EVIDENCE_OUT);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(EVIDENCE, null, 2)}\n`);
  }
  for (const [key, value] of savedShallEnv) process.env[key] = value;
});

// ---- helpers ----------------------------------------------------------------
const BASE = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const RAW_SECRET = 'W423_RAW_PROMPT_SECRET_DO_NOT_PERSIST_a91c';
const PATH_SECRET = '/Users/private-owner/.ssh/id_w423';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});
const facts = () => JSON.parse(JSON.stringify(HW_FACTS));

function makeRuntime({ dir = null, clock = null, extra = {}, counters = null } = {}) {
  const base = dir ?? mkdtempSync(join(tmpdir(), 'shall-w423-readiness-history-'));
  const dataDir = join(base, 'data');
  mkdirSync(dataDir, { recursive: true });
  const clk = clock ?? { now: BASE };
  const c = counters ?? { hostFacts: 0 };
  const runtime = createApp({
    dbPath: join(base, 'readiness.sqlite'), dataDir,
    autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clk.now,
    // Counted so a corrupt read can prove the evaluator was not invoked.
    v7HostResourceFacts: () => { c.hostFacts += 1; return facts(); },
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
    ...extra,
  });
  return { runtime, dir: base, clock: clk, counters: c };
}
function closeRuntime(ctx, { remove = true } = {}) {
  if (!ctx) return;
  try { ctx.runtime.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
  try { ctx.runtime.db?.close?.(); } catch { /* best effort */ }
  try { if (remove && ctx.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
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
const writeHistoryText = (db, text) => db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(text, V7_READINESS_HISTORY_KEY);
const runtimeStateText = (db) => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.runtime.state.v1')?.value_json ?? null;

// Independent canonical JSON + SHA-256 (not the module's helper).
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function digestOfState(state) {
  const body = { ...state };
  delete body.integrity;
  return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}
function sealState(state) {
  return { ...state, integrity: digestOfState(state) };
}

const VIEW_KEYS = ['schema', 'key', 'corrupt', 'corruption', 'checkNumber', 'entryCount', 'limit', 'entries', 'range', 'latest', 'lastCheckedAt', 'lastRecheckAt', 'lastRecheck'];
const ENTRY_KEYS = ['checkNumber', 'kind', 'checkedAt', 'summary', 'results', 'recheck'];
const SUMMARY_KEYS = ['status', 'supervisedReady', 'unattendedAllowed', 'unattendedReasonCode', 'needsRecheck', 'checkCount', 'enabledCount', 'notEnabledCount'];
const RESULT_KEYS = ['id', 'status', 'reasonCode'];
const RECHECK_SUMMARY_KEYS = [
  'previousEvaluatedAt', 'checkedAt', 'changedCount', 'unchangedCount', 'invalidatedCount',
  'previousUnattendedAllowed', 'becameUnattendedAllowed', 'lostUnattendedAllowed',
  'previousSupervisedReady', 'becameSupervisedReady', 'lostSupervisedReady', 'invalidated', 'changed',
];
const CHANGE_KEYS = ['id', 'from', 'to', 'fromReasonCode', 'toReasonCode'];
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

// ===========================================================================
// 1. Fresh history is empty and side-effect free; 1 -> 2 -> 3 -> restart -> 4
//    -> recheck 5; response shapes stay exactly as before.
// ===========================================================================
test('SW-423 independent: empty initial history -> 1 -> recheck 2 -> 3 -> restart 4 -> recheck 5; no fabricated history/diff', { timeout: 180_000 }, async () => {
  const counters = { hostFacts: 0 };
  let ctx1 = makeRuntime({ counters });
  const baseDir = ctx1.dir;
  let ctx2 = null;
  try {
    // Initial history: fresh DB, zero entries, no row, no evaluation.
    let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    let history = res.body.history;
    assert.deepEqual(Object.keys(history).sort(), [...VIEW_KEYS].sort());
    assert.equal(history.schema, V7_READINESS_HISTORY_VIEW_SCHEMA);
    assert.equal(history.key, V7_READINESS_HISTORY_KEY);
    assert.equal(history.corrupt, false);
    assert.equal(history.corruption, null);
    assert.equal(history.checkNumber, 0);
    assert.equal(history.entryCount, 0);
    assert.equal(history.limit, V7_READINESS_HISTORY_DEFAULT_LIMIT);
    assert.equal(history.limit, 50);
    assert.deepEqual(history.entries, []);
    assert.equal(history.range, null);
    assert.equal(history.latest, null);
    assert.equal(history.lastCheckedAt, null);
    assert.equal(history.lastRecheckAt, null);
    assert.equal(history.lastRecheck, null);
    assert.equal(historyText(ctx1.runtime.db), null, 'history GET on a fresh DB must not fabricate a row');
    assert.equal(counters.hostFacts, 0, 'history GET must not invoke the readiness evaluator');

    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    assert.equal(res.body.history.checkNumber, 0, 'history reads never consume check numbers');
    assert.equal(res.body.history.entryCount, 0);
    assert.equal(historyText(ctx1.runtime.db), null);

    // GET readiness -> 1
    const factsBefore = counters.hostFacts;
    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(counters.hostFacts > factsBefore, 'a healthy check invokes the host-facts collector');
    assert.deepEqual(Object.keys(res.body), ['readiness']);
    const first = res.body.readiness;
    assert.deepEqual(Object.keys(first).sort(), [...READINESS_KEYS].sort(), 'readiness snapshot shape unchanged (no history field)');
    assert.equal(first.checkNumber, 1);
    assert.equal(first.recheck, null);
    assert.equal(first.evaluatedAt, iso(BASE));

    // POST recheck -> 2
    ctx1.clock.now += 1000;
    res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const second = res.body.readiness;
    assert.deepEqual(Object.keys(second).sort(), [...READINESS_KEYS].sort());
    assert.equal(second.checkNumber, 2);
    assert.ok(isRecord(second.recheck));
    assert.deepEqual(Object.keys(second.recheck).sort(), [...RECHECK_KEYS].sort());
    assert.equal(second.recheck.previousEvaluatedAt, first.evaluatedAt);
    assert.equal(second.recheck.checkedAt, iso(BASE + 1000));
    assert.equal(second.recheck.changed.length + second.recheck.unchanged, READINESS_CHECK_IDS.length);

    // GET -> 3
    ctx1.clock.now += 1000;
    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const third = res.body.readiness;
    assert.equal(third.checkNumber, 3);
    assert.equal(third.recheck, null);
    assert.equal(third.evaluatedAt, iso(BASE + 2000));

    // Owner-visible history after 3 checks.
    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    history = res.body.history;
    assert.deepEqual(Object.keys(history).sort(), [...VIEW_KEYS].sort());
    assert.equal(history.checkNumber, 3);
    assert.equal(history.entryCount, 3);
    assert.equal(history.limit, 50);
    assert.equal(history.corrupt, false);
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
    assert.equal(history.lastRecheck.recheck.invalidatedCount, second.recheck.invalidated.length);

    for (const entry of history.entries) {
      assert.deepEqual(Object.keys(entry).sort(), [...ENTRY_KEYS].sort());
      assert.deepEqual(Object.keys(entry.summary).sort(), [...SUMMARY_KEYS].sort());
      assert.deepEqual(Object.keys(entry.recheck ?? {}).sort(), entry.recheck === null ? [] : [...RECHECK_SUMMARY_KEYS].sort());
      for (const result of entry.results) assert.deepEqual(Object.keys(result).sort(), [...RESULT_KEYS].sort());
      if (entry.recheck) for (const change of entry.recheck.changed) assert.deepEqual(Object.keys(change).sort(), [...CHANGE_KEYS].sort());
      assert.equal(entry.summary.checkCount, READINESS_CHECK_IDS.length);
      assert.equal(entry.summary.enabledCount + entry.summary.notEnabledCount, entry.summary.checkCount);
    }
    assert.deepEqual(history.entries[0].results, first.checks.map((check) => ({ id: check.id, status: check.status, reasonCode: check.reasonCode ?? null })));
    assert.deepEqual(history.entries[1].results, second.checks.map((check) => ({ id: check.id, status: check.status, reasonCode: check.reasonCode ?? null })));
    assert.equal(history.entries[0].summary.status, first.overall.status);
    assert.equal(history.entries[0].summary.unattendedAllowed, first.unattendedAllowed);
    assert.equal(history.entries[0].summary.unattendedReasonCode, first.unattendedReasonCode);
    assert.equal(history.entries[1].summary.status, second.overall.status);

    const storedText = historyText(ctx1.runtime.db);
    assert.ok(storedText);
    const stored = JSON.parse(storedText);
    assert.equal(stored.schema, V7_READINESS_HISTORY_SCHEMA);
    assert.equal(stored.version, V7_READINESS_HISTORY_VERSION);
    assert.equal(stored.checkNumber, 3);
    assert.equal(stored.entries.length, 3);
    assert.equal(stored.integrity, digestOfState(stored), 'independent canonical sha256 matches the stored digest');
    assert.equal(readinessHistoryStateDigest(stored), stored.integrity);
    for (const forbidden of ['"evidence"', '"remedy"', '"inputs"', '"provenance"', '"sources"', '"checks"', '"policy"', '"activeLeases"', '"backups"']) {
      assert.equal(storedText.includes(forbidden), false, `persisted row must not contain ${forbidden}`);
    }

    // ---- restart the same SQLite file + dataDir ----
    const clk = ctx1.clock;
    closeRuntime(ctx1, { remove: false });
    ctx1 = null;
    ctx2 = makeRuntime({ dir: baseDir, clock: clk });
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    history = res.body.history;
    assert.equal(history.checkNumber, 3, 'history is restored from the same DB before any new evaluation');
    assert.equal(history.entryCount, 3);
    assert.deepEqual(history.entries.map((entry) => entry.kind), ['check', 'recheck', 'check']);
    assert.equal(history.lastRecheck.checkNumber, 2);
    assert.equal(history.lastRecheckAt, iso(BASE + 1000));
    assert.equal(historyText(ctx2.runtime.db), storedText, 'a history GET after restart does not rewrite the row');

    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const fourth = res.body.readiness;
    assert.equal(fourth.checkNumber, 4, 'checkNumber continues across restart (4, not 1)');
    assert.equal(fourth.evaluatedAt, iso(BASE + 3000));
    assert.equal(fourth.recheck, null, 'no cross-restart diff is fabricated from persisted summaries');
    assert.deepEqual(Object.keys(fourth).sort(), [...READINESS_KEYS].sort());

    ctx2.clock.now += 1000;
    res = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const fifth = res.body.readiness;
    assert.equal(fifth.checkNumber, 5);
    assert.equal(fifth.recheck.previousEvaluatedAt, fourth.evaluatedAt, 'first post-restart recheck diffs only against the post-restart snapshot');
    assert.notEqual(fifth.recheck.previousEvaluatedAt, third.evaluatedAt);

    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    history = res.body.history;
    assert.equal(history.checkNumber, 5);
    assert.equal(history.entryCount, 5);
    assert.deepEqual(history.entries.map((entry) => entry.checkNumber), [1, 2, 3, 4, 5]);
    assert.deepEqual(history.entries.map((entry) => entry.kind), ['check', 'recheck', 'check', 'check', 'recheck']);
    assert.equal(history.lastRecheck.checkNumber, 5);
    assert.equal(history.lastRecheck.recheck.previousEvaluatedAt, fourth.evaluatedAt);
    assert.equal(history.lastCheckedAt, iso(BASE + 4000));

    EVIDENCE.observed.monotonicAndRestart = {
      initialHistory: {
        checkNumber: 0, entryCount: 0, limit: V7_READINESS_HISTORY_DEFAULT_LIMIT,
        persistedRowAfterHistoryReads: null, evaluatorHostFactCalls: 0,
      },
      ownerSequence: { first: 1, recheck: 2, check: 3 },
      kinds: ['check', 'recheck', 'check', 'check', 'recheck'],
      restart: {
        historyRestoredBeforeEvaluation: 3,
        firstCheckAfterRestart: fourth.checkNumber,
        firstRecheck: fifth.checkNumber,
        firstPostRestartRecheck: fourth.recheck,
        postRestartPreviousEvaluatedAt: fifth.recheck.previousEvaluatedAt,
        postRestartSnapshotEvaluatedAt: fourth.evaluatedAt,
        preRestartLastEvaluatedAt: third.evaluatedAt,
        persistedHistoryRowRewrittenByHistoryGet: false,
      },
      readinessTopLevelKeys: READINESS_KEYS.length,
      readinessKeysUnchanged: true,
      historyFieldInReadinessSnapshot: false,
      entriesResultsEqualReadinessChecks: true,
      storedDigestMatchesIndependentSha256: true,
      persistedFullSnapshotFieldsAbsent: true,
    };
  } finally {
    closeRuntime(ctx1, { remove: false });
    closeRuntime(ctx2, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 2. Bound 50: 55 checks -> entries 6..55, lastRecheck #2 retained (its entry
//    was pruned), restart, numbering continues 56 then recheck 57.
// ===========================================================================
test('SW-423 independent: 50-entry bound prunes to 6..55, lastRecheck #2 survives prune+restart, numbering continues 56/57', { timeout: 300_000 }, async () => {
  const ctx1 = makeRuntime();
  const baseDir = ctx1.dir;
  let ctx2 = null;
  try {
    ctx1.clock.now = BASE;
    let res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const first = res.body.readiness;
    assert.equal(first.checkNumber, 1);

    ctx1.clock.now = BASE + 2000;
    res = await request(ctx1.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const second = res.body.readiness;
    assert.equal(second.checkNumber, 2);
    assert.ok(second.recheck);
    const recheck2 = second.recheck;

    for (let i = 3; i <= 55; i += 1) {
      ctx1.clock.now = BASE + i * 1000;
      res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(res.status, 200, `check ${i}: ${JSON.stringify(res.body).slice(0, 300)}`);
      assert.equal(res.body.readiness.checkNumber, i);
      assert.equal(res.body.readiness.recheck, null);
    }

    res = await request(ctx1.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    let history = res.body.history;
    assert.equal(history.checkNumber, 55);
    assert.equal(history.entryCount, 50);
    assert.equal(history.entries.length, 50);
    assert.equal(history.limit, 50);
    assert.deepEqual(history.entries.map((entry) => entry.checkNumber), Array.from({ length: 50 }, (_, i) => i + 6));
    assert.deepEqual(history.range, { fromCheckNumber: 6, toCheckNumber: 55 });
    assert.equal(history.latest.checkNumber, 55);
    assert.equal(history.lastCheckedAt, iso(BASE + 55_000));
    assert.equal(history.entries.some((entry) => entry.kind === 'recheck'), false, 'the old recheck entry #2 has been pruned');
    assert.equal(history.lastRecheck.checkNumber, 2, 'lastRecheck survives pruning of its own entry');
    assert.equal(history.lastRecheckAt, iso(BASE + 2000));
    assert.equal(history.lastRecheck.checkedAt, iso(BASE + 2000));
    assert.equal(history.lastRecheck.recheck.previousEvaluatedAt, first.evaluatedAt);
    assert.equal(history.lastRecheck.recheck.changedCount, recheck2.changed.length);
    assert.equal(history.lastRecheck.recheck.unchangedCount, recheck2.unchanged);
    assert.equal(history.lastRecheck.recheck.invalidatedCount, recheck2.invalidated.length);

    let stored = JSON.parse(historyText(ctx1.runtime.db));
    assert.equal(stored.checkNumber, 55);
    assert.equal(stored.entries.length, 50);
    assert.equal(stored.entries[0].checkNumber, 6);
    assert.equal(stored.entries[49].checkNumber, 55);
    assert.equal(stored.lastRecheck.checkNumber, 2);
    assert.equal(stored.integrity, digestOfState(stored));
    assert.equal(validateReadinessHistoryState(stored, { limit: 50 }), null);

    // restart same DB/dataDir: bound + lastRecheck restored
    closeRuntime(ctx1, { remove: false });
    ctx2 = makeRuntime({ dir: baseDir, clock: ctx1.clock });
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    history = res.body.history;
    assert.equal(history.checkNumber, 55);
    assert.equal(history.entryCount, 50);
    assert.equal(history.entries[0].checkNumber, 6);
    assert.equal(history.entries[49].checkNumber, 55);
    assert.equal(history.lastRecheck.checkNumber, 2);
    assert.equal(history.lastRecheckAt, iso(BASE + 2000));

    ctx2.clock.now = BASE + 56_000;
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 56);
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    history = res.body.history;
    assert.equal(history.checkNumber, 56);
    assert.equal(history.entryCount, 50);
    assert.equal(history.entries[0].checkNumber, 7);
    assert.equal(history.entries[49].checkNumber, 56);
    assert.equal(history.lastRecheck.checkNumber, 2, 'lastRecheck still retained after restart and prune');

    ctx2.clock.now = BASE + 57_000;
    res = await request(ctx2.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const r57 = res.body.readiness;
    assert.equal(r57.checkNumber, 57);
    res = await request(ctx2.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    history = res.body.history;
    assert.equal(history.checkNumber, 57);
    assert.equal(history.entryCount, 50);
    assert.deepEqual(history.range, { fromCheckNumber: 8, toCheckNumber: 57 });
    assert.equal(history.entries[49].kind, 'recheck');
    assert.equal(history.lastRecheck.checkNumber, 57);
    assert.equal(history.lastRecheckAt, iso(BASE + 57_000));
    assert.equal(history.lastRecheck.recheck.previousEvaluatedAt, iso(BASE + 56_000));

    EVIDENCE.observed.boundAndLastRecheck = {
      totalChecksAtPruneObservation: 55,
      entryCount: 50,
      limit: 50,
      range: { fromCheckNumber: 6, toCheckNumber: 55 },
      recheckEntryPruned: true,
      lastRecheckCheckNumber: 2,
      lastRecheckAt: iso(BASE + 2000),
      lastRecheckSurvivedPrune: true,
      afterRestartCheckNumber: 56,
      afterRestartEntries: [7, 56],
      recheckAfterRestartCheckNumber: 57,
      recheckAfterRestartLastRecheck: 57,
      afterRecheckRange: { fromCheckNumber: 8, toCheckNumber: 57 },
      persistedCheckNumber: 55,
      persistedEntryCount: 50,
    };
  } finally {
    closeRuntime(ctx1, { remove: false });
    closeRuntime(ctx2, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 3. Tamper / malformed row -> readiness GET, POST recheck and history GET are
//    503 v7/readiness-history-corrupt; evaluator not run; row byte-identical;
//    restart still 503; restore valid text -> numbering resumes.
// ===========================================================================
test('SW-423 independent: tampered/malformed history fails closed 503 on all readiness routes, never resets, evaluator not run; restore resumes numbering', { timeout: 240_000 }, async () => {
  let ctx = makeRuntime();
  const baseDir = ctx.dir;
  try {
    ctx.clock.now = BASE;
    let res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 1);
    ctx.clock.now = BASE + 1000;
    res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 2);

    let expected = 2;
    const observations = [];

    const corruptRound = async (label, code, tamper, { restart = false } = {}) => {
      const validText = historyText(ctx.runtime.db);
      ctx.clock.now += 1000;
      const tamperedText = tamper(validText);
      assert.notEqual(tamperedText, validText, `${label}: tamper must change the row`);
      writeHistoryText(ctx.runtime.db, tamperedText);
      const factsBefore = ctx.counters.hostFacts;
      const stateBefore = runtimeStateText(ctx.runtime.db);

      const expect503 = async (method, path, where) => {
        const r = await request(ctx.runtime.app, method, path);
        assert.equal(r.status, 503, `${label} ${where}: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, V7_READINESS_HISTORY_ERROR_CODE, `${label} ${where}: code`);
        if (path === '/api/v1/v7/readiness/history') {
          assert.equal(r.body.history.corrupt, true, `${label}: history.corrupt`);
          assert.equal(r.body.history.corruption.code, code, `${label}: corruption code`);
          assert.equal(r.body.history.checkNumber, null, `${label}: corrupt history never reports a fresh checkNumber`);
          assert.deepEqual(r.body.history.entries, []);
          assert.equal(r.body.history.lastRecheck, null);
          assert.equal(r.body.history.range, null);
        } else {
          assert.equal(r.body.readiness, undefined, `${label} ${where}: no readiness snapshot on corruption`);
        }
        return r;
      };

      let r = await expect503('GET', '/api/v1/v7/readiness/history', 'history GET');
      assert.equal(r.body.history.schema, V7_READINESS_HISTORY_VIEW_SCHEMA);
      assert.equal(r.body.history.key, V7_READINESS_HISTORY_KEY);
      assert.equal(r.body.history.entryCount, 0);
      assert.equal(r.body.history.limit, 50);
      assert.equal(r.body.history.lastCheckedAt, null);
      assert.equal(r.body.history.lastRecheckAt, null);
      assert.equal(r.body.history.latest, null);
      assert.equal(r.body.history.corrupt, true);
      await expect503('GET', '/api/v1/v7/readiness', 'readiness GET');
      await expect503('POST', '/api/v1/v7/readiness/recheck', 'readiness POST');

      assert.equal(historyText(ctx.runtime.db), tamperedText, `${label}: a corrupt row is never rewritten or reset`);
      assert.equal(ctx.counters.hostFacts, factsBefore, `${label}: evaluator host facts were not read (fail-closed before evaluation)`);
      assert.equal(runtimeStateText(ctx.runtime.db), stateBefore, `${label}: v7.runtime.state.v1 unchanged (hardware.evaluatedAt not advanced)`);

      const obs = {
        tamper: label,
        corruptionCode: code,
        readinessGet: 503,
        readinessPost: 503,
        historyGet: 503,
        rowByteIdenticalAfterAllThreeCalls: true,
        evaluatorHostFactCalls: 0,
        runtimeStateChanged: false,
        restartWithCorruptRow: false,
      };

      if (restart) {
        const clk = ctx.clock;
        closeRuntime(ctx, { remove: false });
        ctx = makeRuntime({ dir: baseDir, clock: clk });
        const factsAfterBoot = ctx.counters.hostFacts;
        const stateAfterBoot = runtimeStateText(ctx.runtime.db);
        r = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
        assert.equal(r.status, 503, `restart ${label}: history GET ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, V7_READINESS_HISTORY_ERROR_CODE);
        assert.equal(r.body.history.corrupt, true);
        assert.equal(r.body.history.corruption.code, code);
        assert.equal(r.body.history.checkNumber, null);
        r = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
        assert.equal(r.status, 503, `restart ${label}: readiness GET ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, V7_READINESS_HISTORY_ERROR_CODE);
        assert.equal(r.body.readiness, undefined);
        assert.equal(historyText(ctx.runtime.db), tamperedText, 'restarting with a corrupt row does not reset it');
        assert.equal(ctx.counters.hostFacts, factsAfterBoot, 'evaluator does not run after restart with a corrupt row');
        assert.equal(runtimeStateText(ctx.runtime.db), stateAfterBoot);
        obs.restartWithCorruptRow = true;
        obs.restartStill503 = true;
      }

      // Owner repairs the row with the exact last valid text; numbering resumes.
      writeHistoryText(ctx.runtime.db, validText);
      ctx.clock.now += 1000;
      const healthy = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
      assert.equal(healthy.status, 200, `${label}: after restore: ${JSON.stringify(healthy.body)}`);
      expected += 1;
      assert.equal(healthy.body.readiness.checkNumber, expected, `${label}: numbering resumes at ${expected}`);
      obs.resumedCheckNumber = healthy.body.readiness.checkNumber;
      const hv = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
      assert.equal(hv.status, 200);
      assert.equal(hv.body.history.corrupt, false);
      assert.equal(hv.body.history.checkNumber, expected);
      obs.historyAfterRestore = { checkNumber: hv.body.history.checkNumber, corrupt: hv.body.history.corrupt };
      observations.push(obs);
    };

    await corruptRound('checkNumber edited without re-hashing', 'state-integrity', (text) => {
      const state = JSON.parse(text);
      state.checkNumber += 50;
      return JSON.stringify(state);
    }, { restart: true });

    await corruptRound('invalid JSON text', 'state-parse', () => '{not-json');

    await corruptRound('extra top-level key with a recomputed digest', 'state-schema', (text) => {
      const state = JSON.parse(text);
      state.extra = 'injected';
      return JSON.stringify(sealState(state));
    });

    await corruptRound('dropped oldest entry with a recomputed digest', 'state-sequence', (text) => {
      const state = JSON.parse(text);
      state.entries = state.entries.slice(1);
      return JSON.stringify(sealState(state));
    });

    await corruptRound('inconsistent summary count with a recomputed digest', 'state-entries', (text) => {
      const state = JSON.parse(text);
      state.entries[0].summary.notEnabledCount += 1;
      return JSON.stringify(sealState(state));
    });

    await corruptRound('content-shaped unsafe result string with a recomputed digest', 'state-entries', (text) => {
      const state = JSON.parse(text);
      state.entries[0].results[0].reasonCode = 'contains space and /Users/private-w423';
      return JSON.stringify(sealState(state));
    });

    await corruptRound('lastRecheck disagrees with the newest recheck entry (recomputed digest)', 'state-lastrecheck', (text) => {
      const state = JSON.parse(text);
      assert.ok(state.lastRecheck, 'round precondition: a lastRecheck exists');
      state.lastRecheck = { checkNumber: 1, checkedAt: state.lastRecheck.checkedAt, recheck: null };
      return JSON.stringify(sealState(state));
    });

    const finalDoc = JSON.parse(historyText(ctx.runtime.db));
    assert.equal(finalDoc.checkNumber, expected);
    assert.equal(finalDoc.entries.length, expected);
    assert.equal(finalDoc.integrity, digestOfState(finalDoc));
    assert.equal(validateReadinessHistoryState(finalDoc, { limit: 50 }), null);

    EVIDENCE.observed.corruptionMatrix = {
      initialChecks: [1, 2],
      rounds: observations,
      finalCheckNumber: expected,
      finalEntryCount: expected,
      finalIntegrityValid: true,
      restoreResumesNumbering: true,
      corruptRowNeverReset: true,
      evaluatorNotRunOn503: true,
      v7RuntimeStateUnchangedOn503: true,
      restartWithCorruptRowStill503: true,
    };
  } finally {
    closeRuntime(ctx, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 4. Loopback IdP owner boundary: signed-out 401, non-owner 403 (spoofs
//    ignored), owner history shape, cookie/token never in history output.
// ===========================================================================
const IDP = Object.freeze({
  clientId: '1234567890-w423history.apps.googleusercontent.com',
  clientSecret: 'w423-history-test-only-client-secret',
  issuer: 'https://accounts.google.com',
});
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w423-owner', email: 'w423-owner@example.invalid', email_verified: true,
  name: 'SW-423 History Owner', picture: 'https://example.invalid/w423-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w423-other', email: 'w423-other@example.invalid', email_verified: true,
  name: 'SW-423 History Other', picture: 'https://example.invalid/w423-other.png',
});
const IDP_CALLBACK = 'http://127.0.0.1:43217/api/v1/auth/google/callback';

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
      SHALL_OWNER_EMAIL: 'w423-owner@shall.test',
      SHALL_OWNER_NAME: 'SW-423 History Owner',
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
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w423-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: IDP.issuer, subject, idempotencyKey: `w423-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w423-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w423_second';
  const userId = 'u_w423_second_owner';
  const workspaceId = 'w_w423_second';
  const projectId = 'p_w423_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W423 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w423-other@example.invalid', 'W423 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W423 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W423 Second Project', 'greenfield', 'active');
  return userId;
}

test('SW-423 independent: loopback IdP owner only — 401 signed out, 403 non-owner with spoof ignored, owner history shape, no token/cookie leak', { timeout: 240_000 }, async () => {
  await withLoopbackIdp(IDP_CALLBACK, async (provider) => {
    const ctx = makeRuntime({ extra: { authTestIdp: provider } });
    const baseDir = ctx.dir;
    try {
      await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
      const otherUserId = createSecondAccount(ctx.runtime);
      await linkIdentity(ctx.runtime, { subject: OTHER_USER.sub, ownerUserId: otherUserId });
      const owner = await signIn(ctx.runtime.app);
      const other = await signIn(ctx.runtime.app, { params: { test_user: '1' } });

      // Signed-out: every readiness route is 401 and none may create history.
      let res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
      assert.equal(res.status, 401, JSON.stringify(res.body));
      assert.equal(res.body.code, 'auth/not-signed-in');
      assert.equal(res.body.history, undefined);
      for (const [method, path] of [
        ['GET', '/api/v1/v7/readiness'],
        ['POST', '/api/v1/v7/readiness/recheck'],
        ['POST', '/api/v1/v7/readiness/history'],
      ]) {
        res = await request(ctx.runtime.app, method, path);
        assert.equal(res.status, 401, `${method} ${path}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'auth/not-signed-in');
        assert.equal(res.body.readiness, undefined);
        assert.equal(res.body.history, undefined);
      }
      assert.equal(historyText(ctx.runtime.db), null, 'signed-out attempts do not create a history row');

      // Owner GET readiness -> 1.
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.readiness.checkNumber, 1);

      // Owner history: shape + summary.
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const viewText = JSON.stringify(res.body.history);
      let history = res.body.history;
      assert.deepEqual(Object.keys(history).sort(), [...VIEW_KEYS].sort());
      assert.equal(history.schema, V7_READINESS_HISTORY_VIEW_SCHEMA);
      assert.equal(history.key, V7_READINESS_HISTORY_KEY);
      assert.equal(history.checkNumber, 1);
      assert.equal(history.entryCount, 1);
      assert.equal(history.limit, 50);
      assert.equal(history.corrupt, false);
      assert.equal(history.corruption, null);
      assert.deepEqual(history.entries.map((entry) => entry.checkNumber), [1]);
      assert.deepEqual(history.entries.map((entry) => entry.kind), ['check']);
      assert.deepEqual(history.range, { fromCheckNumber: 1, toCheckNumber: 1 });
      assert.equal(history.latest.checkNumber, 1);
      assert.equal(history.lastRecheck, null);
      assert.equal(history.lastRecheckAt, null);

      const storedText = historyText(ctx.runtime.db);
      for (const needle of [owner.token, owner.cookie, 'shall_web_session', OWNER_USER.email, ctx.runtime.bootstrap.owner.id]) {
        assert.equal(viewText.includes(needle), false, `history view must not contain auth/personal data (${needle.slice(0, 18)}…)`);
        assert.equal(storedText.includes(needle), false, `persisted row must not contain auth/personal data (${needle.slice(0, 18)}…)`);
      }

      // Valid non-owner: all readiness attempts 403, never advance or leak.
      for (const path of [
        '/api/v1/v7/readiness',
        `/api/v1/v7/readiness?ownerId=${encodeURIComponent(ctx.runtime.bootstrap.owner.id)}`,
        '/api/v1/v7/readiness/history',
        `/api/v1/v7/readiness/history?ownerId=${encodeURIComponent(ctx.runtime.bootstrap.owner.id)}`,
      ]) {
        res = await request(ctx.runtime.app, 'GET', path, undefined, { cookie: other.cookie });
        assert.equal(res.status, 403, `${path}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'authz/route-not-wired');
        assert.equal(res.body.readiness, undefined);
        assert.equal(res.body.history, undefined);
      }
      res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck',
        { ownerId: ctx.runtime.bootstrap.owner.id, isOwner: true }, { cookie: other.cookie });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'authz/route-not-wired');
      assert.equal(res.body.readiness, undefined);
      res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/history',
        { ownerId: ctx.runtime.bootstrap.owner.id, isOwner: true, checkNumber: 999 }, { cookie: other.cookie });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'authz/route-not-wired');
      assert.equal(res.body.history, undefined);

      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200);
      assert.equal(res.body.history.checkNumber, 1, 'non-owner 403s never advance or add owner history');
      assert.equal(res.body.history.entryCount, 1);

      // Owner recheck -> 2, owner GET -> 3.
      res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.readiness.checkNumber, 2);
      assert.ok(res.body.readiness.recheck);
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.readiness.checkNumber, 3);
      assert.equal(res.body.readiness.recheck, null);
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history', undefined, { cookie: owner.cookie });
      assert.equal(res.status, 200);
      history = res.body.history;
      assert.equal(history.checkNumber, 3);
      assert.equal(history.entryCount, 3);
      assert.deepEqual(history.entries.map((entry) => entry.kind), ['check', 'recheck', 'check']);
      assert.equal(history.lastRecheck.checkNumber, 2);

      // Signed-out attempt after data still 401 and does not change the row.
      const before = historyText(ctx.runtime.db);
      res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
      assert.equal(res.status, 401);
      assert.equal(historyText(ctx.runtime.db), before);

      EVIDENCE.observed.ownerBoundary = {
        signedOut: { historyGet: 401, readinessGet: 401, readinessPost: 401, historyPost: 401, code: 'auth/not-signed-in' },
        nonOwner: {
          readinessGet: 403, readinessGetOwnerIdSpoof: 403, historyGet: 403, historyGetOwnerIdSpoof: 403,
          readinessPostOwnerIdSpoof: 403, historyPostOwnerIdSpoof: 403, code: 'authz/route-not-wired',
          historyBodyLeaked: false, advancedHistory: false,
        },
        owner: { readinessFirst: 1, historyCheckNumberAfterOneCheck: 1, recheck: 2, getAfterRecheck: 3, kinds: ['check', 'recheck', 'check'] },
        historyViewKeys: VIEW_KEYS.length,
        tokenOrCookieLeaked: false,
        ownerIdentityLeaked: false,
        signedOutAfterDataStill401: true,
      };
    } finally {
      closeRuntime(ctx, { remove: false });
      try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// 5. Content-free in a real runtime: a real prompt (with an active lease whose
//    live snapshot really contains the secret) never reaches the persisted
//    history row or the history view.
// ===========================================================================
test('SW-423 independent: real prompt/active lease — history view and persisted row are content-free (no prompt text, ids, paths, evidence, remedy, provenance, inputs)', { timeout: 180_000 }, async () => {
  const ctx = makeRuntime();
  const baseDir = ctx.dir;
  try {
    ctx.clock.now = BASE;
    const projectRes = await request(ctx.runtime.app, 'POST', '/api/v1/projects', {
      name: `W423 project ${RAW_SECRET}`, workspaceId: ctx.runtime.bootstrap.workspaceId,
    });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const promptRes = await request(ctx.runtime.app, 'POST', '/api/v1/prompts', {
      projectId, promptText: `${RAW_SECRET} do the thing`, title: `W423 secret title ${RAW_SECRET}`, queueOnly: true,
    });
    assert.equal(promptRes.status, 201, JSON.stringify(promptRes.body));
    const promptId = promptRes.body.id;
    ctx.runtime.db.prepare("UPDATE prompt_runs SET status = 'running', lease_owner = ?, lease_expires_at = ?, started_at = ? WHERE id = ?")
      .run(`worker-${RAW_SECRET}`, iso(BASE + 3_600_000), iso(BASE), promptId);
    const target = `?projectId=${encodeURIComponent(projectId)}&promptId=${encodeURIComponent(promptId)}`;

    let res = await request(ctx.runtime.app, 'GET', `/api/v1/v7/readiness${target}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(JSON.stringify(res.body.readiness.inputs).includes(RAW_SECRET), true, 'the live (non-persisted) inputs really contain the secret');
    ctx.clock.now = BASE + 1000;
    res = await request(ctx.runtime.app, 'POST', `/api/v1/v7/readiness/recheck${target}`, { ownerId: ctx.runtime.bootstrap.owner.id });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const viewText = JSON.stringify(res.body.history);
    const storedText = historyText(ctx.runtime.db);
    assert.ok(storedText && storedText.length > 0);

    const forbidden = [
      RAW_SECRET, 'do the thing', promptId, projectId, ctx.runtime.bootstrap.workspaceId,
      ctx.runtime.bootstrap.owner.id, `worker-${RAW_SECRET}`, PATH_SECRET,
      ctx.dir, '/Users/', '/tmp/', 'shall-w423-readiness-history-',
      'promptText', '"prompt_text"', 'lease_owner', 'leaseOwner',
    ];
    for (const needle of forbidden) {
      assert.equal(viewText.includes(needle), false, `history view must not contain ${needle}`);
      assert.equal(storedText.includes(needle), false, `persisted row must not contain ${needle}`);
    }
    for (const key of [
      'evidence', 'remedy', 'reason', 'provenance', 'sources', 'inputs', 'checks', 'policy',
      'activeLeases', 'backups', 'promptText', 'prompt_text', 'lease_owner', 'leaseOwner',
      'token', 'cookie', 'secret',
    ]) {
      assert.equal(storedText.includes(`"${key}"`), false, `persisted row must not contain a ${key} field`);
    }

    const history = res.body.history;
    assert.equal(history.entryCount, 2);
    assert.equal(history.entries[0].summary.checkCount, READINESS_CHECK_IDS.length);
    assert.ok(history.entries[0].results.some((result) => result.id === 'SHALL_V7_HARDWARE_ENFORCEMENT' && result.reasonCode === 'flag_disabled'));
    assert.ok(history.entries[0].results.some((result) => result.id === 'hostPressure' && result.status === 'Enabled'));
    assert.ok(storedText.length < 200_000, 'bounded history row stays small');

    EVIDENCE.observed.contentFree = {
      liveSnapshotInputsContainedSecret: true,
      viewBytes: viewText.length,
      storedBytes: storedText.length,
      entries: history.entryCount,
      summaryCheckCount: history.entries[0].summary.checkCount,
      promptTextOrTitleAbsent: true,
      promptProjectWorkspaceOwnerIdsAbsent: true,
      leaseOwnerAbsent: true,
      tempPathAbsent: true,
      evidenceRemedyReasonProvenanceSourcesInputsChecksPolicyActiveLeasesBackupsAbsent: true,
      tokenCookieSecretKeysAbsent: true,
      stillCarriesResultIdStatusReasonCode: true,
    };
  } finally {
    closeRuntime(ctx, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 6. Concurrent single-process calls: unique contiguous numbers, no lost
//    history update (synchronous read-modify-write inside one Node process).
// ===========================================================================
test('SW-423 independent: 12 concurrent single-process readiness calls get unique contiguous checkNumbers with no lost history update', { timeout: 180_000 }, async () => {
  const ctx = makeRuntime();
  const baseDir = ctx.dir;
  try {
    const N = 12;
    const calls = Array.from({ length: N }, (_, i) => (i % 3 === 2
      ? request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck')
      : request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')));
    const results = await Promise.all(calls);
    for (const r of results) assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const numbers = results.map((r) => r.body.readiness.checkNumber).sort((a, b) => a - b);
    assert.deepEqual(numbers, Array.from({ length: N }, (_, i) => i + 1));
    assert.equal(new Set(numbers).size, N);

    const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    const history = res.body.history;
    assert.equal(history.checkNumber, N);
    assert.equal(history.entryCount, N);
    assert.equal(history.entries.length, N);
    assert.equal(history.limit, 50);
    assert.deepEqual(history.entries.map((entry) => entry.checkNumber), Array.from({ length: N }, (_, i) => i + 1));
    assert.deepEqual(history.range, { fromCheckNumber: 1, toCheckNumber: N });
    const kinds = history.entries.reduce((acc, entry) => { acc[entry.kind] = (acc[entry.kind] ?? 0) + 1; return acc; }, {});
    assert.deepEqual(kinds, { check: 8, recheck: 4 });
    const stored = JSON.parse(historyText(ctx.runtime.db));
    assert.equal(stored.checkNumber, N);
    assert.equal(stored.entries.length, N);
    assert.equal(stored.integrity, digestOfState(stored));

    EVIDENCE.observed.concurrentSingleProcess = {
      calls: N,
      httpStatuses: results.map((r) => r.status),
      checkNumbers: numbers,
      uniqueCheckNumbers: new Set(numbers).size,
      kinds,
      finalHistoryCheckNumber: history.checkNumber,
      entryCount: history.entryCount,
      lostUpdate: false,
      scope: 'single Node process / one app instance / one SQLite file; no cross-process guarantee (documented limit)',
    };
  } finally {
    closeRuntime(ctx, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 7. Documented limit probe: an unkeyed SHA-256 envelope is tamper-evident,
//    not a MAC. A DB writer who edits a summary field and recomputes the
//    digest is accepted (same local model as the other v7.* state rows).
// ===========================================================================
test('SW-423 independent LIMIT (documented): unkeyed SHA-256 accepts a well-formed rehashed summary edit — tamper-evident, not a MAC', { timeout: 120_000 }, async () => {
  const ctx = makeRuntime();
  const baseDir = ctx.dir;
  try {
    ctx.clock.now = BASE;
    let res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 1);

    const validText = historyText(ctx.runtime.db);
    const doc = JSON.parse(validText);
    const originalStatus = doc.entries[0].summary.status;
    const editedStatus = originalStatus === 'Ready' ? 'Degraded' : 'Ready';
    doc.entries[0].summary.status = editedStatus;
    const editedText = JSON.stringify(sealState(doc));
    writeHistoryText(ctx.runtime.db, editedText);

    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, 'a recomputed digest is accepted (unkeyed, by design)');
    assert.equal(res.body.history.corrupt, false);
    assert.equal(res.body.history.entries[0].summary.status, editedStatus, 'the rehashed summary edit is reflected');
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 2, 'numbering continues from the rehashed state');

    EVIDENCE.observed.documentedUnkeyedDigestLimit = {
      originalSummaryStatus: originalStatus,
      editedSummaryStatus: editedStatus,
      rehashedEditAccepted: true,
      historyStatusAfterRehash: 200,
      numberingContinued: 2,
      classification: 'LIMIT — the SHA-256 envelope detects non-rehashed edits; a DB writer who can recompute the unkeyed digest can rewrite a well-formed summary. Documented in SW-409 §6.',
    };
  } finally {
    closeRuntime(ctx, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 8. Documented limit observation: the entry bound (50) is not stored in the
//    row; validation uses the current limit. A future default change would
//    classify an existing valid row as corrupt (fail closed).
// ===========================================================================
test('SW-423 independent LIMIT (observation): the 50-entry bound is not stored; validation assumes the current limit', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  try {
    const snapshotAt = (at) => ({
      evaluatedAt: at, unattendedAllowed: true, unattendedReasonCode: null,
      supervisedReady: true, needsRecheck: false, overall: { status: 'Ready' },
      checks: [{ id: 'hostPressure', status: 'Enabled', reasonCode: null }],
    });
    const store = createV7ReadinessHistory({ db, limit: 3 });
    for (let i = 1; i <= 5; i += 1) store.record(snapshotAt(iso(BASE + i * 1000)), { kind: 'check' });
    const state = JSON.parse(historyText(db));
    assert.equal(state.entries.length, 3);
    assert.equal(state.checkNumber, 5);
    assert.equal(validateReadinessHistoryState(state, { limit: 3 }), null);
    assert.equal(validateReadinessHistoryState(state), 'state-sequence', 'a limit-3 state is rejected by the default limit-50 reader');
    assert.equal(validateReadinessHistoryState(state, { limit: 100 }), 'state-sequence', 'raising the default bound would also invalidate existing rows');
    assert.equal(validateReadinessHistoryState(state, { limit: 2 }), 'state-bounds', 'lowering the default bound would invalidate existing rows');

    EVIDENCE.observed.documentedBoundLimit = {
      rowContainsLimitField: false,
      boundWrittenWith: 3,
      checkNumber: 5,
      entries: 3,
      validatesWithCurrentLimit: true,
      validatesWithDefaultLimit50: false,
      defaultValidationReason: 'state-sequence',
      classification: 'LIMIT — the entry bound (50) is not persisted; changing V7_READINESS_HISTORY_DEFAULT_LIMIT would fail-closed existing valid rows (state-sequence / state-bounds). Current default is a constant, so no runtime impact today.',
    };
  } finally { db.close(); }
});

// ===========================================================================
// 9. GAP probe (residual): deleting the history row, or restoring an older
//    valid row, is not detected as corruption and can reset/reuse numbers.
//    The SW-409 fail-closed contract covers a *present but invalid* row; a
//    missing row is indistinguishable from a first run.
// ===========================================================================
test('SW-423 independent GAP: deleting the history row resets numbering without 503; an older valid-row restore can reissue checkNumbers', { timeout: 180_000 }, async () => {
  const ctx = makeRuntime();
  const baseDir = ctx.dir;
  try {
    ctx.clock.now = BASE;
    let res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 1);
    ctx.clock.now = BASE + 1000;
    res = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 2);
    ctx.clock.now = BASE + 2000;
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 3);
    const validAt3 = historyText(ctx.runtime.db);

    // Delete the row: the store treats it as a fresh history, not corrupt.
    ctx.runtime.db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(V7_READINESS_HISTORY_KEY);
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.history.corrupt, false);
    assert.equal(res.body.history.corruption, null);
    assert.equal(res.body.history.checkNumber, 0);
    assert.equal(res.body.history.entryCount, 0);
    assert.deepEqual(res.body.history.entries, []);
    ctx.clock.now = BASE + 3000;
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, 'a deleted row is treated as a fresh history, not a 503');
    assert.equal(res.body.readiness.checkNumber, 1, 'numbering silently restarts at 1 after row deletion');

    // Restore the older valid row: numbering continues from its number (the
    // documented "restore valid row" behaviour), not from the highest issued.
    writeHistoryText(ctx.runtime.db, validAt3);
    ctx.clock.now = BASE + 4000;
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 4);
    ctx.clock.now = BASE + 5000;
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 5);

    // Roll back to the check-3 snapshot again: #4 is issued a second time.
    writeHistoryText(ctx.runtime.db, validAt3);
    ctx.clock.now = BASE + 6000;
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readiness.checkNumber, 4, 'restoring an older valid snapshot reissues checkNumber 4');
    res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness/history');
    assert.equal(res.status, 200);
    assert.equal(res.body.history.checkNumber, 4);

    EVIDENCE.observed.residualGaps = {
      rowDeletion: {
        historyGet: 200, corrupt: false, checkNumber: 0, entryCount: 0,
        nextReadinessGet: 200, checkNumberAfterDelete: 1, resetWithout503: true,
      },
      olderValidRowRestore: {
        restoredCheckNumber: 3, nextCheck: 4, followingCheck: 5,
        rolledBackThenNextCheck: 4, reissuedCheckNumber: 4, detected: false,
      },
      classification: 'GAP — row absence is indistinguishable from a first run, and restoring an older valid row/backup rewinds the sequence. Only a present-but-invalid row fails closed. No out-of-DB monotonic anchor exists (same local DB-writer trust boundary as the documented unkeyed digest limit).',
    };
  } finally {
    closeRuntime(ctx, { remove: false });
    try { rmSync(baseDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// ---- static evidence summary -------------------------------------------------
EVIDENCE.verification = {
  scope: {
    newFiles: [
      'apps/local-runtime/test/v7-p007-readiness-history-independent.test.js',
      'docs/implementation/workstreams/v7-p007-readiness-history-independent.md',
      'reports/evidence/v7-p007-readiness-history-independent-2026-12-23.json',
    ],
    modifiedExistingFiles: [],
    sourceEdits: 0,
  },
  independentFile: {
    command: 'SHALL_V7_P007_READINESS_HISTORY_INDEPENDENT_EVIDENCE=reports/evidence/v7-p007-readiness-history-independent-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-history-independent.test.js',
    testFile: 'apps/local-runtime/test/v7-p007-readiness-history-independent.test.js',
    tests: 9,
  },
  fullSuite: null,
  secretScan: null,
};
EVIDENCE.findings = [
  {
    id: 'SW-423-PASS',
    severity: 'INFO',
    status: 'PASS',
    title: 'SW-409 durable readiness history independently confirmed on the real routes.',
    summary: 'Fresh history is empty; checkNumber is 1, 2, 3 and continues 4, 5 after a same-DB restart; the bounded 50-entry history prunes to 6..55 while lastRecheck #2 survives; tampered/malformed rows fail closed 503 v7/readiness-history-corrupt on GET/POST readiness and history GET without running the evaluator or resetting the row; a restored valid row resumes numbering; the owner boundary and content-free view/persisted row hold; 12 concurrent single-process calls get unique contiguous numbers.',
    evidenceRefs: [
      'observed.monotonicAndRestart', 'observed.boundAndLastRecheck', 'observed.corruptionMatrix',
      'observed.ownerBoundary', 'observed.contentFree', 'observed.concurrentSingleProcess',
    ],
  },
  {
    id: 'SW-423-F1',
    severity: 'MEDIUM',
    status: 'OPEN — stale existing test, not edited (out of scope)',
    title: 'SW-410 independent F4 test still asserts the pre-SW-409 in-memory history and is red at this base.',
    summary: 'apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:1140 asserts restarted.checkNumber === 1 ("checkNumber resets: history is per app instance"); actual is 5 after SW-409. It would also assert post-restart recheck 2 (actual 6) and readinessSettings [] (actual v7.readiness.history.v1). The w409 handoff updated the w373 independent F4 probe but omitted this SW-410 file and its readiness set. Needs a lead-approved stale-assertion update (out of this new-files-only scope). Full suite is red until then.',
    evidenceRefs: ['verification.readinessSet', 'verification.fullSuite.failures[1]'],
  },
  {
    id: 'SW-423-L1',
    severity: 'LOW',
    status: 'DOCUMENTED LIMIT — confirmed',
    title: 'The history integrity envelope is unkeyed SHA-256: tamper-evident, not a MAC.',
    summary: 'A DB writer who edits a summary field and recomputes the digest is accepted by the history read and the next check continues. This is explicitly documented in SW-409 §6 and matches the other v7.* state rows; structural validation still rejects malformed rows.',
    evidenceRefs: ['observed.documentedUnkeyedDigestLimit'],
  },
  {
    id: 'SW-423-L2',
    severity: 'LOW',
    status: 'DOCUMENTED LIMIT — observation',
    title: 'The 50-entry bound is not stored in the row; validation assumes the current default limit.',
    summary: 'A valid state written with a different bound is rejected (state-sequence/state-bounds) by the current default-limit reader. Changing V7_READINESS_HISTORY_DEFAULT_LIMIT in a future release would fail-closed existing rows. Current default is a fixed constant (50), so no runtime impact today.',
    evidenceRefs: ['observed.documentedBoundLimit'],
  },
  {
    id: 'SW-423-L3',
    severity: 'INFO',
    status: 'DOCUMENTED LIMIT — not tested',
    title: 'Single-process serialisation only; no cross-process lock.',
    summary: '12 concurrent same-process requests lost no update because check() is synchronous. Two processes sharing one SQLite file are not covered by a lock/transaction (documented in SW-409 §6); this validation did not run multi-process writers.',
    evidenceRefs: ['observed.concurrentSingleProcess'],
  },
  {
    id: 'SW-423-G1',
    severity: 'LOW',
    status: 'GAP — residual; not a regression of the stated corrupt-row contract',
    title: 'Deleting the history row, or restoring an older valid row, resets/rewinds checkNumber without a 503.',
    summary: 'readState() treats a missing row as a fresh history: history GET is 200 (checkNumber 0) and the next readiness GET is 1 — no v7/readiness-history-corrupt. Restoring the older check-3 snapshot after check 5 reissues checkNumber 4. Only a present-but-invalid row fails closed; there is no out-of-DB monotonic anchor. Same local DB-writer trust boundary as the documented unkeyed digest limit. A future add could persist an independent anchor or require an explicit owner reset.',
    evidenceRefs: ['observed.residualGaps'],
  },
];
EVIDENCE.limits = [
  'Validation only: no source, UI, migration, dependency or existing-test edits; suggestions are not implemented.',
  'One macOS host and one moment (2026-12-23, darwin arm64, Node v24.15.0); synthetic host facts + injected v7Now clock; no Linux/Windows run, no real credential, no external network (only the loopback IdP).',
  'No UI/browser run; no real model, provider or paid API call.',
  'The concurrency test is single Node process / one app instance / one SQLite file only; cross-process writers are not tested (documented no-lock limit).',
  'The restored valid row must be the last valid text to continue numbering from where it left off; restoring an older valid row rolls the sequence back and can reissue numbers, and deleting the row resets to 1 with no 503 (observed in the GAP test; only a present-but-invalid row fails closed).',
  'The integrity envelope is tamper-evident only (unkeyed SHA-256, documented); a writer who recomputes the digest can rewrite a well-formed summary (observed in the LIMIT test).',
  'checkNumber counts every readiness evaluation through the wrapped runtime, including qualification server-side readiness snapshots (documented in SW-409 §6) — the direct readiness route sequence is the one exercised here.',
];
