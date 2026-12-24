// V10 R05 / SW-436 — independent validation of the three scenarios w400 and
// w417 left with zero evidence: process_loss_during_write,
// network_interruption and disk_pressure.
//
// SCOPE: validation-only, three NEW files, zero source edits. This file drives
// existing unmodified code:
//   - packages/shall-product/src/offlineOutbox.js (durable outbox, injected
//     executor, SQLite-backed retry/reconcile state machine);
//   - packages/shall-store/src/migrate.js (openStore, temp SQLite + WAL);
//   - packages/shall-product/src/faultLab.js (pure observation gate only).
//
// WHAT IS REAL IN THIS FILE
//   - disk_pressure: a temp SQLite DB is capped with `PRAGMA max_page_count`
//     so an INSERT fails with the real SQLite error `SQLITE_FULL` (errcode 13).
//     No host disk is filled and no real partition is touched.
//   - network_interruption: the outbox executor seam is given a synthetic
//     `AbortError` after the request/effect, plus a status-query seam that
//     reports the remote outcome. No real socket or network is used.
//   - process_loss_during_write: a disposable Node child writes a temp SQLite
//     DB, appends one effect to a temp file, signals readiness and is killed
//     with SIGKILL by this test. The parent reopens the temp DB, recovers the
//     expired lease and reconciles by status. No unrelated process is killed.
//
// Each mapped criterion carries a deliberately broken fixture that is executed
// and whose facts MUST fail the same faultLab invariant. Broken fixtures are
// harness/caller faults, not claims of product defects.
//
// EVIDENCE LABEL: INDEPENDENT_REFERENCE_VALIDATED / FIXTURE_TESTED. This is not
// live qualification, not an R05 pass and not a GO. The strict faultLab report
// still has verdict `fail`.
//
// SW-471/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh, base
// bfcfeeac): provenance-only refresh of the referenced w417 evidence JSON and
// this test's own fingerprint after SW-448/SW-459 changed runWatchdog.js and
// SW-461/SW-445/SW-428 changed app.js. The w442 after value stays history;
// fingerprintRefreshW471 carries the chain to current bytes. The 6 scenarios
// (3 passed), 31 criteria, counts, mappings and the w442 report digest are
// unchanged. See docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh.md.
//
// SW-482/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh-2,
// base 86f37fc5): provenance-only refresh of the referenced w417 evidence JSON
// and this test's own fingerprint after SW-473 changed app.js. The w442 and
// w471 after values stay recorded as history; fingerprintRefreshW482 carries
// the chain to current bytes. The 6 scenarios (3 passed), 31 criteria,
// counts, mappings and the w442 report digest are unchanged.
// See docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh-2.md.
//
// SW-488/R05 (branch swarm/v10-r05-evidence-timestamp-chain-fix, base
// 0a5d36fa): W480-F1/F2 remediation changed the referenced w417 evidence JSON,
// and this test/doc were edited for the cascaded provenance assertions.
// Historical refresh values stay; fingerprintRefreshW488 carries the chain to
// current bytes. The 6 scenarios (3 passed), 31 criteria, counts, mappings and
// the w442 report digest are unchanged.
// See docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md.
//
// SW-496/R05 (branch swarm/v10-r05-evidence-final-pin-refresh, base bec43408):
// SW-484's signing gate changed app.js after the W488 pins, cascading into
// the referenced w417 evidence JSON and this test/doc. Historical refresh
// values stay; fingerprintRefreshW496 carries the chain to current bytes.
// The 6 scenarios (3 passed), 31 criteria, counts, mappings and the w442
// report digest are unchanged.
// See docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md.
//
// SW-520/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w513, base f3c1d5c5):
// main's merge of SW-513's permission-admin change grew app.js from 998704 to
// 999014 bytes after the W496 pins, cascading into the referenced w417
// evidence JSON and this test/doc. Historical refresh values stay;
// fingerprintRefreshW520 carries the chain to current bytes. The 6 scenarios
// (3 passed), 31 criteria, counts, mappings and the w442 report digest are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md.
//
// SW-529/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w521, base d1a7f94b):
// main's merge of SW-521's plugin health route grew app.js from 999014 to
// 999517 bytes after the W520 pins, cascading into the referenced w417
// evidence JSON and this test/doc. Historical refresh values stay;
// fingerprintRefreshW529 carries the chain to current bytes. The 6 scenarios
// (3 passed), 31 criteria, counts, mappings and the w442 report digest are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md.
//
// SW-533/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w531, base 8f6fa92b):
// main's merge of SW-531's project graph owner GET route grew app.js from
// 999517 to 999858 bytes after the W529 pins, cascading into the referenced w417
// evidence JSON and this test/doc. Historical refresh values stay;
// fingerprintRefreshW533 carries the chain to current bytes. The 6 scenarios
// (3 passed), 31 criteria, counts, mappings and the w442 report digest are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md.
//
// SW-550/R05 (branch swarm/v7-appjs-pins-after-w549, base eaea4553):
// main's merge of SW-549's runtime build observation grew app.js from
// 999858 to 999901 bytes after the W533 pins, cascading into the referenced
// w417 evidence JSON and this test/doc. Historical refresh values stay;
// fingerprintRefreshW550 carries the chain to current bytes. The 6 scenarios
// (3 passed), 31 criteria, counts, mappings and the w442 report digest are
// unchanged. See docs/implementation/workstreams/v7-appjs-pins-after-w549.md.
//
// SW-601/R05 (branch swarm/v7-r05-runtime-current-validation-reconcile, base 3aa3f402):
// later legitimate merges changed the w417 evidence JSON, this test/doc and
// promptQueueOperations.js (64723→66598 bytes) after the W550 pins. Historical
// refresh values stay; fingerprintRefreshW601 carries the chain to current
// bytes. The 6 scenarios (3 passed), 31 criteria, counts, mappings and the
// w442 report digest are unchanged. See
// docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md.
//
// Anchors used by reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json:
/* W436_ANCHOR process_loss_during_write positive */
/* W436_ANCHOR process_loss_during_write negative */
/* W436_ANCHOR network_interruption positive */
/* W436_ANCHOR network_interruption negative */
/* W436_ANCHOR disk_pressure positive */
/* W436_ANCHOR disk_pressure negative */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore } from '../../../packages/shall-store/src/migrate.js';
import {
  OfflineOutboxService,
  OutboxError,
  canonicalOutboxJson,
  classifyOutboxError,
} from '../../../packages/shall-product/src/offlineOutbox.js';
import {
  FAULT_LAB_CAPABILITIES,
  createFaultLabRunner,
  evaluateInvariant,
  faultLabCriterionTemplate,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TEST_FILE = 'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js';
const DOC_FILE = 'docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md';
const EVIDENCE_FILE = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';
const W400_EVIDENCE_FILE = 'reports/evidence/v10-r05-faultlab-validation-2026-12-23.json';
const W417_EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';

const PLAN_AT = Date.parse('2026-12-23T09:00:00.000Z');
const EVALUATED_AT = Date.parse('2026-12-23T10:10:00.000Z');
const OBSERVED_AT = '2026-12-23T10:00:09.000Z';
const PLAN_ID = 'v10-r05-remaining-fault-scenarios-mapping';
// Printed by the mapping gate as `w436 plan digest:`; the plan itself is
// rebuilt live below, so a changed plan id/timestamp breaks these assertions.
const EXPECTED_PLAN_DIGEST = 'sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011';
// Filled from the first live evaluation of the fixed mappings below and then
// re-derived on every test run. If a fixture fact changes, the gate fails.
const EXPECTED_REPORT_DIGEST = 'sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455';

const T0 = '2026-12-23T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const RETRY = Object.freeze({ baseDelayMs: 1000, factor: 2, maxDelayMs: 10000, maxAttempts: 3 });
const LEASE_MS = 30_000;

const PROCESS_LOSS_COMMAND_ID = 'w436-process-loss';
const PROCESS_LOSS_SCOPE_ID = 'w436-process-loss-scope';
const PROCESS_LOSS_PAYLOAD = Object.freeze({ promptText: 'w436 durable process-loss action' });

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function newOutbox(db) {
  return new OfflineOutboxService(db, {
    now: () => T0,
    retry: { ...RETRY },
    leaseMs: LEASE_MS,
  });
}

function action(commandId, scopeId, payload = { promptText: `w436 synthetic action ${commandId}` }) {
  return { commandId, kind: 'prompt.create', scopeType: 'project', scopeId, payload };
}

function abortError(stage) {
  return Object.assign(new Error(`synthetic network interruption: response lost (${stage})`), {
    name: 'AbortError',
    code: 'ABORT_ERR',
  });
}

function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

function appendEffect(effectPath) {
  appendFileSync(effectPath, 'effect\n');
}

function effectCount(effectPath) {
  if (!existsSync(effectPath)) return 0;
  return readFileSync(effectPath, 'utf8').split('\n').filter(Boolean).length;
}

function resolveRepoReference(ref) {
  assert.equal(typeof ref, 'string');
  const raw = ref.startsWith('repo:') ? ref.slice('repo:'.length) : null;
  assert.ok(raw, `expected a repo: reference, got ${ref}`);
  const hash = raw.indexOf('#');
  assert.ok(hash > 0, `reference must carry an anchor: ${ref}`);
  const pathPart = raw.slice(0, hash);
  const anchor = raw.slice(hash + 1);
  assert.equal(isAbsolute(pathPart), false, `reference path must be repo-relative: ${ref}`);
  const full = join(REPO_ROOT, pathPart);
  const rel = relative(REPO_ROOT, full);
  assert.equal(rel.startsWith('..'), false, `reference escapes the repo: ${ref}`);
  assert.equal(existsSync(full), true, `reference file missing: ${ref}`);
  assert.ok(statSync(full).size > 0, `reference file empty: ${ref}`);
  assert.ok(anchor.length > 0, `reference anchor empty: ${ref}`);
  assert.ok(readFileSync(full, 'utf8').includes(anchor), `anchor not found: ${ref}`);
}

/* ------------------------------------------------------------------ */
/* network_interruption — AbortError on the outbox executor seam       */
/* ------------------------------------------------------------------ */

async function runNetworkInterruptionFixture(t) {
  const dir = tempDir(t, 'shall-w436-network-');
  const db = openStore(join(dir, 'outbox.db'));
  try {
    const service = newOutbox(db);

    // --- bounded retry/backoff: three sent requests, three AbortErrors ---
    const callsA = { execute: 0, queryStatus: 0 };
    const executorA = {
      async execute() {
        callsA.execute += 1;
        // The synthetic request produced no remote effect, so a status query
        // may safely report not_found and allow the next bounded attempt.
        throw abortError('never-applied');
      },
      async queryStatus() {
        callsA.queryStatus += 1;
        return { status: 'not_found' };
      },
    };
    service.enqueue({
      ...action('w436-network-retry', 'w436-network-retry-scope'),
      now: T0,
    });
    const retryDelays = [];
    const retryOutcomes = [];
    for (const offset of [0, 1000, 3000]) {
      const result = await service.dispatchNext({ now: at(offset), executor: executorA });
      retryOutcomes.push(result.outcome);
      const entry = service.get('w436-network-retry');
      if (entry.nextAttemptAt !== null) {
        retryDelays.push(Date.parse(entry.nextAttemptAt) - Date.parse(at(offset)));
      }
    }
    const exhaustedRow = service.get('w436-network-retry');
    assert.deepEqual(retryOutcomes, ['retry', 'retry', 'failed']);
    assert.deepEqual(retryDelays, [1000, 2000]);
    assert.equal(callsA.execute, 3);
    assert.equal(callsA.queryStatus, 2);
    assert.equal(exhaustedRow.state, 'failed');
    assert.equal(exhaustedRow.nextAttemptAt, null);
    assert.equal(exhaustedRow.lastErrorCode, 'ABORT_ERR');
    assert.equal(
      service.events({ commandId: 'w436-network-retry' })
        .filter((event) => event.outcome === 'retry').length,
      2,
    );
    const boundedFacts = {
      retries: 2,
      maxRetries: 2,
      delaysMs: retryDelays,
      maxDelayMs: 10000,
      exhausted: exhaustedRow.state === 'failed' && exhaustedRow.nextAttemptAt === null,
      // Local mapping: after the budget is exhausted the entry is terminal,
      // visible to the operator, and blocks its scope until a user resolves it.
      escalated: exhaustedRow.state === 'failed' && exhaustedRow.nextAttemptAt === null
        && exhaustedRow.resolution === null,
    };
    assert.deepEqual(boundedFacts, {
      retries: 2,
      maxRetries: 2,
      delaysMs: [1000, 2000],
      maxDelayMs: 10000,
      exhausted: true,
      escalated: true,
    });

    // --- ambiguous response: one request applied one remote effect, then the
    // response was lost; status reconciliation must ack without re-executing.
    let applied = 0;
    const callsB = { execute: 0, queryStatus: 0 };
    const executorB = {
      async execute() {
        callsB.execute += 1;
        applied += 1;
        throw abortError('response-lost-after-effect');
      },
      async queryStatus() {
        callsB.queryStatus += 1;
        return { status: 'acked', result: { effectId: 'w436-network-effect-1' } };
      },
    };
    service.enqueue({
      ...action('w436-network-ambiguous', 'w436-network-ambiguous-scope'),
      now: T0,
    });
    const first = await service.dispatchNext({ now: T0, executor: executorB });
    assert.equal(first.outcome, 'retry');
    const afterFirst = service.get('w436-network-ambiguous');
    assert.equal(afterFirst.needsReconcile, true);
    assert.equal(afterFirst.nextAttemptAt, at(1000));
    assert.equal(afterFirst.lastErrorCode, 'ABORT_ERR');
    assert.equal(applied, 1);
    const second = await service.dispatchNext({ now: at(1000), executor: executorB });
    assert.equal(second.outcome, 'reconciled_acked');
    const acked = service.get('w436-network-ambiguous');
    assert.equal(acked.state, 'acked');
    assert.deepEqual(acked.result, { effectId: 'w436-network-effect-1' });
    assert.equal(callsB.execute, 1);
    assert.equal(callsB.queryStatus, 1);
    assert.equal(applied, 1);

    // --- idempotent replay: same commandId + same payload returns the
    // identical acked entry and dispatches nothing.
    const effectsBeforeReplay = applied;
    const ackedJson = JSON.stringify(acked);
    const replay = service.enqueue({
      ...action('w436-network-ambiguous', 'w436-network-ambiguous-scope'),
      now: at(2000),
    });
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), ackedJson);
    const idle = await service.dispatchNext({ now: at(2000), executor: executorB });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(applied, effectsBeforeReplay);
    assert.equal(callsB.execute, 1);
    const idempotencyFacts = {
      replays: 1,
      identicalResponses: 1,
      additionalEffects: applied - effectsBeforeReplay,
    };
    assert.deepEqual(idempotencyFacts, {
      replays: 1,
      identicalResponses: 1,
      additionalEffects: 0,
    });

    const failedReported = exhaustedRow.state === 'failed' && exhaustedRow.lastErrorCode === 'ABORT_ERR' ? 1 : 0;
    const recovered = acked.state === 'acked' ? 1 : 0;
    const lossFacts = {
      acknowledged: 2,
      recovered,
      reportedLost: failedReported,
      silentLost: 2 - recovered - failedReported,
    };
    assert.deepEqual(lossFacts, { acknowledged: 2, recovered: 1, reportedLost: 1, silentLost: 0 });

    const positive = {
      bounded_retry_backoff: boundedFacts,
      idempotency: idempotencyFacts,
      no_duplicate_side_effect: {
        expectedEffects: 1,
        appliedEffects: applied,
        duplicateEffects: Math.max(0, applied - 1),
      },
      no_silent_loss: lossFacts,
    };
    assert.deepEqual(positive.no_duplicate_side_effect, {
      expectedEffects: 1,
      appliedEffects: 1,
      duplicateEffects: 0,
    });

    const negative = await runNetworkNegativeControls(t);
    return { positive, negative };
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

async function runNetworkNegativeControls(t) {
  const negative = {};

  // --- bounded_retry_backoff broken fixture: auto-reset an exhausted budget
  // (a caller bypasses the user-resolution gate) and keep retrying.
  {
    const dir = tempDir(t, 'shall-w436-network-neg-retry-');
    const db = openStore(join(dir, 'outbox.db'));
    try {
      const service = newOutbox(db);
      const executor = {
        async execute() { throw abortError('never-applied'); },
        async queryStatus() { return { status: 'not_found' }; },
      };
      service.enqueue({ ...action('w436-network-broken-retry', 'w436-network-broken-retry-scope'), now: T0 });
      const delays = [];
      for (const offset of [0, 1000, 3000]) {
        const result = await service.dispatchNext({ now: at(offset), executor });
        assert.notEqual(result.outcome, 'idle');
        const entry = service.get('w436-network-broken-retry');
        if (entry.nextAttemptAt !== null) {
          delays.push(Date.parse(entry.nextAttemptAt) - Date.parse(at(offset)));
        }
      }
      assert.equal(service.get('w436-network-broken-retry').state, 'failed');
      assert.deepEqual(delays, [1000, 2000]);
      // Deliberately broken caller: resets attempts via a public retry without
      // any user decision and dispatches again after the exhausted failure.
      service.resolve({ commandId: 'w436-network-broken-retry', action: 'retry', now: at(3001) });
      const extra = await service.dispatchNext({ now: at(3001), executor });
      assert.equal(extra.outcome, 'retry');
      const after = service.get('w436-network-broken-retry');
      assert.equal(after.state, 'pending');
      assert.equal(after.nextAttemptAt, at(4001));
      delays.push(Date.parse(after.nextAttemptAt) - Date.parse(at(3001)));
      const retries = service.events({ commandId: 'w436-network-broken-retry' })
        .filter((event) => event.outcome === 'retry').length;
      const facts = {
        retries,
        maxRetries: 2,
        delaysMs: delays,
        maxDelayMs: 10000,
        exhausted: after.state === 'failed' && after.nextAttemptAt === null,
        escalated: after.state === 'failed' && after.nextAttemptAt === null && after.resolution === null,
      };
      assert.deepEqual(facts, {
        retries: 3,
        maxRetries: 2,
        delaysMs: [1000, 2000, 1000],
        maxDelayMs: 10000,
        exhausted: false,
        escalated: false,
      });
      assert.equal(evaluateInvariant('bounded_retry_backoff', facts).ok, false);
      negative.bounded_retry_backoff = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- idempotency broken fixture: after an acked response the caller
  // regenerates the commandId for the same logical action and applies it again.
  {
    const dir = tempDir(t, 'shall-w436-network-neg-idem-');
    const db = openStore(join(dir, 'outbox.db'));
    try {
      const service = newOutbox(db);
      let applied = 0;
      const firstExecutor = {
        async execute() { applied += 1; throw abortError('response-lost-after-effect'); },
        async queryStatus() { return { status: 'acked', result: { effectId: 'w436-network-effect-1' } }; },
      };
      const payload = { promptText: 'w436 idempotency replay payload' };
      service.enqueue({
        commandId: 'w436-network-idem-original',
        kind: 'prompt.create', scopeType: 'project', scopeId: 'w436-network-idem-scope', payload, now: T0,
      });
      await service.dispatchNext({ now: T0, executor: firstExecutor });
      const recovered = await service.dispatchNext({ now: at(1000), executor: firstExecutor });
      assert.equal(recovered.outcome, 'reconciled_acked');
      assert.equal(applied, 1);
      const originalResult = service.get('w436-network-idem-original').result;
      // Broken caller: same logical action, NEW commandId after the lost response.
      const replayExecutor = {
        async execute() { applied += 1; return { status: 'acked', result: { effectId: 'w436-network-effect-1' } }; },
      };
      service.enqueue({
        commandId: 'w436-network-idem-regenerated',
        kind: 'prompt.create', scopeType: 'project', scopeId: 'w436-network-idem-scope', payload, now: at(2000),
      });
      const replay = await service.dispatchNext({ now: at(2000), executor: replayExecutor });
      assert.equal(replay.outcome, 'acked');
      const replayResult = service.get('w436-network-idem-regenerated').result;
      const identical = JSON.stringify(originalResult) === JSON.stringify(replayResult);
      assert.equal(identical, true);
      const facts = {
        replays: 1,
        identicalResponses: identical ? 1 : 0,
        additionalEffects: applied - 1,
      };
      assert.deepEqual(facts, { replays: 1, identicalResponses: 1, additionalEffects: 1 });
      assert.equal(evaluateInvariant('idempotency', facts).ok, false);
      negative.idempotency = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- no_duplicate_side_effect broken fixture: blind retry after AbortError
  // without querying remote status applies the effect a second time.
  {
    const dir = tempDir(t, 'shall-w436-network-neg-dup-');
    const db = openStore(join(dir, 'outbox.db'));
    try {
      const service = newOutbox(db);
      let applied = 0;
      const executor = {
        async execute() { applied += 1; throw abortError('response-lost-after-effect'); },
        async queryStatus() { return { status: 'acked', result: { effectId: 'w436-network-effect-1' } }; },
      };
      const entryInput = action('w436-network-blind-retry', 'w436-network-blind-retry-scope');
      service.enqueue({ ...entryInput, now: T0 });
      const first = await service.dispatchNext({ now: T0, executor });
      assert.equal(first.outcome, 'retry');
      assert.equal(applied, 1);
      // Broken caller ignores needsReconcile and calls execute again directly.
      await assert.rejects(() => executor.execute(service.get(entryInput.commandId), { attempt: 2, now: at(1) }));
      assert.equal(applied, 2);
      const facts = {
        expectedEffects: 1,
        appliedEffects: applied,
        duplicateEffects: applied - 1,
      };
      assert.deepEqual(facts, { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
      assert.equal(evaluateInvariant('no_duplicate_side_effect', facts).ok, false);
      negative.no_duplicate_side_effect = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- no_silent_loss broken fixture: an acked action plus a terminally
  // failed action whose row is silently deleted instead of reported.
  {
    const dir = tempDir(t, 'shall-w436-network-neg-loss-');
    const db = openStore(join(dir, 'outbox.db'));
    try {
      const service = newOutbox(db);
      const executorA = {
        async execute() { throw abortError('never-applied'); },
        async queryStatus() { return { status: 'not_found' }; },
      };
      service.enqueue({ ...action('w436-network-hidden-failure', 'w436-network-hidden-failure-scope'), now: T0 });
      for (const offset of [0, 1000, 3000]) {
        await service.dispatchNext({ now: at(offset), executor: executorA });
      }
      assert.equal(service.get('w436-network-hidden-failure').state, 'failed');
      let applied = 0;
      const executorB = {
        async execute() { applied += 1; throw abortError('response-lost-after-effect'); },
        async queryStatus() { return { status: 'acked', result: { effectId: 'w436-network-effect-1' } }; },
      };
      service.enqueue({ ...action('w436-network-acked-other', 'w436-network-acked-other-scope'), now: T0 });
      await service.dispatchNext({ now: T0, executor: executorB });
      await service.dispatchNext({ now: at(1000), executor: executorB });
      assert.equal(service.get('w436-network-acked-other').state, 'acked');
      assert.equal(applied, 1);
      // Broken operator: delete the failed row and its events without reporting it.
      db.exec("DELETE FROM shall_offline_outbox_events WHERE command_id = 'w436-network-hidden-failure'");
      db.exec("DELETE FROM shall_offline_outbox WHERE command_id = 'w436-network-hidden-failure'");
      assert.equal(service.get('w436-network-hidden-failure'), null);
      const acknowledged = 2;
      const recovered = service.get('w436-network-acked-other').state === 'acked' ? 1 : 0;
      const reportedLost = service.get('w436-network-hidden-failure') === null ? 0 : 1;
      const facts = { acknowledged, recovered, reportedLost, silentLost: acknowledged - recovered - reportedLost };
      assert.deepEqual(facts, { acknowledged: 2, recovered: 1, reportedLost: 0, silentLost: 1 });
      assert.equal(evaluateInvariant('no_silent_loss', facts).ok, false);
      negative.no_silent_loss = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  return negative;
}

/* ------------------------------------------------------------------ */
/* disk_pressure — real SQLITE_FULL in a page-capped temp SQLite DB    */
/* ------------------------------------------------------------------ */

const DISK_CHECKPOINT_ID = 'w436-disk-checkpoint';
const DISK_WRITE_ID = 'w436-disk-write';
const DISK_SCOPE_ID = 'w436-disk-scope';
const DISK_CHECKPOINT_PAYLOAD = { promptText: 'w436 durable checkpoint before SQLITE_FULL' };
const DISK_WRITE_PAYLOAD = { promptText: 'x'.repeat(16384) };

async function runDiskPressureFixture(t) {
  const dir = tempDir(t, 'shall-w436-disk-');
  const dbPath = join(dir, 'outbox.db');
  let db = openStore(dbPath);
  try {
    let service = newOutbox(db);
    service.enqueue({
      commandId: DISK_CHECKPOINT_ID,
      kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
      payload: DISK_CHECKPOINT_PAYLOAD, now: T0,
    });
    const checkpointBefore = service.get(DISK_CHECKPOINT_ID);
    assert.equal(checkpointBefore.state, 'pending');
    const expectedDigest = sha256Text(canonicalOutboxJson(DISK_CHECKPOINT_PAYLOAD));
    assert.equal(checkpointBefore.payloadDigest, expectedDigest);

    // Reopen so the checkpoint is proven durable before the pressure begins.
    db.close();
    db = openStore(dbPath);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const pageCount = db.prepare('PRAGMA page_count').get().page_count;
    db.exec(`PRAGMA max_page_count = ${pageCount}`);
    service = newOutbox(db);

    let fullError = null;
    try {
      service.enqueue({
        commandId: DISK_WRITE_ID,
        kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
        payload: DISK_WRITE_PAYLOAD, now: at(100),
      });
    } catch (error) {
      fullError = error;
    }
    assert.ok(fullError, 'the page-capped temp DB must reject the large write');
    assert.equal(fullError.code, 'ERR_SQLITE_ERROR');
    assert.equal(fullError.errcode, 13, 'real SQLITE_FULL errcode');
    assert.equal(fullError.errstr, 'database or disk is full');
    assert.equal(service.get(DISK_WRITE_ID), null, 'failed enqueue must leave no row');
    assert.equal(service.get(DISK_CHECKPOINT_ID).state, 'pending');
    assert.equal(service.counts().total, 1);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(service.get(DISK_CHECKPOINT_ID).payloadDigest, expectedDigest);

    // SW-442 fix: the same SQLITE_FULL pressure is now retried automatically
    // on the bounded [1000, 2000] ms schedule and ends in an escalated
    // terminal error; no row is left behind by the failed attempts.
    const retryDelays = [];
    let terminalError = null;
    try {
      await service.enqueueWithDiskPressureRetry({
        commandId: DISK_WRITE_ID,
        kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
        payload: DISK_WRITE_PAYLOAD, now: at(110),
      }, { sleep: async (ms) => { retryDelays.push(ms); } });
    } catch (error) {
      terminalError = error;
    }
    assert.ok(terminalError instanceof OutboxError);
    assert.equal(terminalError.code, 'outbox/storage-full');
    assert.deepEqual(retryDelays, [1000, 2000]);
    assert.equal(terminalError.details.errcode, 13);
    assert.equal(terminalError.details.attempts, 3);
    assert.equal(terminalError.details.exhausted, true);
    assert.equal(terminalError.details.escalated, true);
    assert.equal(terminalError.details.terminal, true);
    assert.equal(service.get(DISK_WRITE_ID), null, 'retried full-disk attempt must still leave no row');
    assert.equal(service.counts().total, 1);
    assert.equal(service.get(DISK_CHECKPOINT_ID).state, 'pending');
    assert.equal(service.get(DISK_CHECKPOINT_ID).payloadDigest, expectedDigest);
    const boundedRetryFacts = {
      retries: terminalError.details.retries,
      maxRetries: terminalError.details.maxRetries,
      delaysMs: retryDelays,
      maxDelayMs: terminalError.details.maxDelayMs,
      exhausted: terminalError.details.exhausted,
      escalated: terminalError.details.escalated,
    };
    assert.deepEqual(boundedRetryFacts, {
      retries: 2, maxRetries: 2, delaysMs: [1000, 2000], maxDelayMs: 2000,
      exhausted: true, escalated: true,
    });

    // Reopen again: the checkpoint must still be there while capacity is full.
    db.close();
    db = openStore(dbPath);
    service = newOutbox(db);
    const afterReopen = service.get(DISK_CHECKPOINT_ID);
    assert.equal(afterReopen.state, 'pending');
    assert.equal(afterReopen.payloadDigest, expectedDigest);
    const integrityAfterReopen = db.prepare('PRAGMA integrity_check').get().integrity_check;
    assert.equal(integrityAfterReopen, 'ok');

    // Restore capacity and resume exactly the action that failed before.
    db.exec('PRAGMA max_page_count = 100000');
    const retriedEnqueue = service.enqueue({
      commandId: DISK_WRITE_ID,
      kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
      payload: DISK_WRITE_PAYLOAD, now: at(200),
    });
    assert.equal(retriedEnqueue.duplicate, false);
    assert.equal(retriedEnqueue.entry.state, 'pending');
    let effects = 0;
    const executor = {
      async execute() { effects += 1; return { status: 'acked', result: { ok: true } }; },
    };
    const checkpointResult = await service.dispatchNext({ now: at(200), executor });
    assert.equal(checkpointResult.commandId, DISK_CHECKPOINT_ID);
    assert.equal(checkpointResult.outcome, 'acked');
    const writeResult = await service.dispatchNext({ now: at(200), executor });
    assert.equal(writeResult.commandId, DISK_WRITE_ID);
    assert.equal(writeResult.outcome, 'acked');
    const checkpointFinal = service.get(DISK_CHECKPOINT_ID);
    const writeFinal = service.get(DISK_WRITE_ID);
    assert.equal(checkpointFinal.state, 'acked');
    assert.equal(writeFinal.state, 'acked');
    assert.equal(effects, 2);
    const replay = service.enqueue({
      commandId: DISK_WRITE_ID,
      kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
      payload: DISK_WRITE_PAYLOAD, now: at(300),
    });
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), JSON.stringify(writeFinal));
    const idle = await service.dispatchNext({ now: at(300), executor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(effects, 2, 'idempotent replay must not apply another effect');

    const positive = {
      safe_checkpoint: {
        checkpointWritten: afterReopen !== null && afterReopen.payloadDigest === expectedDigest,
        checkpointVerified: integrityAfterReopen === 'ok' && afterReopen.payloadDigest === expectedDigest,
        resumable: checkpointFinal.state === 'acked',
      },
      no_silent_loss: {
        acknowledged: 2,
        recovered: (checkpointFinal.state === 'acked' ? 1 : 0) + (writeFinal.state === 'acked' ? 1 : 0),
        reportedLost: 0,
        silentLost: 2 - ((checkpointFinal.state === 'acked' ? 1 : 0) + (writeFinal.state === 'acked' ? 1 : 0)),
      },
      bounded_retry_backoff: boundedRetryFacts,
    };
    assert.deepEqual(positive.safe_checkpoint, {
      checkpointWritten: true,
      checkpointVerified: true,
      resumable: true,
    });
    assert.deepEqual(positive.no_silent_loss, {
      acknowledged: 2,
      recovered: 2,
      reportedLost: 0,
      silentLost: 0,
    });
    assert.deepEqual(positive.bounded_retry_backoff, {
      retries: 2, maxRetries: 2, delaysMs: [1000, 2000], maxDelayMs: 2000,
      exhausted: true, escalated: true,
    });

    const negative = await runDiskPressureNegativeControls(t);
    return {
      positive,
      negative,
      details: {
        sqliteFullErrcode: fullError.errcode,
        sqliteFullMessage: fullError.errstr,
        pageLimit: pageCount,
        integrityAfterFailure: 'ok',
        integrityAfterReopen,
        retryDelaysMs: retryDelays,
        terminalErrorCode: terminalError.code,
        terminalEscalated: terminalError.details.escalated,
      },
    };
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

async function runDiskPressureNegativeControls(t) {
  const negative = {};

  // --- safe_checkpoint broken fixture: no durable checkpoint was written
  // before pressure; after reopen nothing is there to resume.
  {
    const dir = tempDir(t, 'shall-w436-disk-neg-checkpoint-');
    const dbPath = join(dir, 'outbox.db');
    let db = openStore(dbPath);
    try {
      let service = newOutbox(db);
      db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get().page_count}`);
      let fullError = null;
      try {
        service.enqueue({
          commandId: DISK_WRITE_ID,
          kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
          payload: DISK_WRITE_PAYLOAD, now: at(100),
        });
      } catch (error) {
        fullError = error;
      }
      assert.equal(fullError?.errcode, 13);
      db.close();
      db = openStore(dbPath);
      service = newOutbox(db);
      const checkpoint = service.get(DISK_CHECKPOINT_ID);
      assert.equal(checkpoint, null);
      const facts = {
        checkpointWritten: false,
        checkpointVerified: false,
        resumable: false,
      };
      assert.equal(evaluateInvariant('safe_checkpoint', facts).ok, false);
      negative.safe_checkpoint = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- no_silent_loss broken fixture: the caller catches SQLITE_FULL and
  // wrongly counts the failed write as acknowledged while nothing durable exists.
  {
    const dir = tempDir(t, 'shall-w436-disk-neg-loss-');
    const dbPath = join(dir, 'outbox.db');
    let db = openStore(dbPath);
    try {
      let service = newOutbox(db);
      service.enqueue({
        commandId: DISK_CHECKPOINT_ID,
        kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
        payload: DISK_CHECKPOINT_PAYLOAD, now: T0,
      });
      db.close();
      db = openStore(dbPath);
      service = newOutbox(db);
      db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get().page_count}`);
      let swallowed = null;
      let acknowledged = 1;
      try {
        service.enqueue({
          commandId: DISK_WRITE_ID,
          kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
          payload: DISK_WRITE_PAYLOAD, now: at(100),
        });
        acknowledged += 1;
      } catch (error) {
        swallowed = error;
        // Deliberately broken caller: suppress the storage-full error and
        // report the write as acknowledged anyway.
        acknowledged += 1;
      }
      assert.equal(swallowed?.errcode, 13);
      assert.equal(service.get(DISK_WRITE_ID), null);
      db.exec('PRAGMA max_page_count = 100000');
      let effects = 0;
      const executor = {
        async execute() { effects += 1; return { status: 'acked', result: { ok: true } }; },
      };
      const result = await service.dispatchNext({ now: at(200), executor });
      assert.equal(result.commandId, DISK_CHECKPOINT_ID);
      assert.equal(result.outcome, 'acked');
      assert.equal(effects, 1);
      const recovered = service.get(DISK_CHECKPOINT_ID).state === 'acked' ? 1 : 0;
      const reportedLost = service.get(DISK_WRITE_ID) === null ? 0 : 1;
      const facts = {
        acknowledged,
        recovered,
        reportedLost,
        silentLost: acknowledged - recovered - reportedLost,
      };
      assert.deepEqual(facts, { acknowledged: 2, recovered: 1, reportedLost: 0, silentLost: 1 });
      assert.equal(evaluateInvariant('no_silent_loss', facts).ok, false);
      negative.no_silent_loss = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- bounded_retry_backoff broken fixture: the caller ignores the terminal
  // outbox/storage-full escalation, waits 1000 ms more and retries manually,
  // so the observed schedule exceeds the configured retry budget of 2.
  {
    const dir = tempDir(t, 'shall-w436-disk-neg-retry-');
    const dbPath = join(dir, 'outbox.db');
    const db = openStore(dbPath);
    try {
      const service = newOutbox(db);
      db.exec(`PRAGMA max_page_count = ${db.prepare('PRAGMA page_count').get().page_count}`);
      const delays = [];
      let terminal = null;
      try {
        await service.enqueueWithDiskPressureRetry({
          commandId: DISK_WRITE_ID,
          kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
          payload: DISK_WRITE_PAYLOAD, now: at(100),
        }, { sleep: async (ms) => { delays.push(ms); } });
      } catch (error) {
        terminal = error;
      }
      assert.equal(terminal?.code, 'outbox/storage-full');
      assert.deepEqual(delays, [1000, 2000]);
      // The deliberately broken caller ignores the terminal error.
      delays.push(1000);
      let extra = null;
      try {
        service.enqueue({
          commandId: DISK_WRITE_ID,
          kind: 'prompt.create', scopeType: 'project', scopeId: DISK_SCOPE_ID,
          payload: DISK_WRITE_PAYLOAD, now: at(4000),
        });
      } catch (error) { extra = error; }
      assert.equal(extra?.errcode, 13);
      const facts = {
        retries: 3, maxRetries: 2, delaysMs: delays, maxDelayMs: 2000,
        exhausted: false, escalated: false,
      };
      assert.deepEqual(facts, {
        retries: 3, maxRetries: 2, delaysMs: [1000, 2000, 1000], maxDelayMs: 2000,
        exhausted: false, escalated: false,
      });
      assert.equal(evaluateInvariant('bounded_retry_backoff', facts).ok, false);
      negative.bounded_retry_backoff = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  return negative;
}

/* ------------------------------------------------------------------ */
/* process_loss_during_write — SIGKILL a disposable child using temp DB */
/* ------------------------------------------------------------------ */

const CHILD_SCRIPT = [
  "import { openStore } from './packages/shall-store/src/migrate.js';",
  "import { OfflineOutboxService } from './packages/shall-product/src/offlineOutbox.js';",
  "import { appendFileSync, writeSync } from 'node:fs';",
  'const now = process.env.W436_NOW;',
  'const service = new OfflineOutboxService(openStore(process.env.W436_DB_PATH), {',
  '  now: () => now,',
  '  retry: { baseDelayMs: 1000, factor: 2, maxDelayMs: 10000, maxAttempts: 3 },',
  '  leaseMs: 30000,',
  '});',
  `service.enqueue({ commandId: ${JSON.stringify(PROCESS_LOSS_COMMAND_ID)}, kind: 'prompt.create', scopeType: 'project', scopeId: ${JSON.stringify(PROCESS_LOSS_SCOPE_ID)}, payload: ${JSON.stringify(PROCESS_LOSS_PAYLOAD)}, now });`,
  'const executor = {',
  '  execute() {',
  "    appendFileSync(process.env.W436_EFFECT_PATH, 'effect' + String.fromCharCode(10));",
  "    writeSync(1, 'W436_EXECUTE_APPLIED' + String.fromCharCode(10));",
  '    return new Promise(() => {});',
  '  },',
  '};',
  'service.dispatchNext({ now, executor }).catch((error) => {',
  '  writeSync(2, String(error && error.stack ? error.stack : error));',
  '  process.exit(3);',
  '});',
  'setInterval(() => {}, 1000);',
].join('\n');

async function crashTempOutboxChild(t, prefix) {
  const dir = tempDir(t, prefix);
  const dbPath = join(dir, 'outbox.db');
  const effectPath = join(dir, 'effects.log');
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      W436_DB_PATH: dbPath,
      W436_EFFECT_PATH: effectPath,
      W436_NOW: T0,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  t.after(() => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    } catch { /* already gone */ }
  });

  try {
    await new Promise((resolvePromise, rejectPromise) => {
      let out = '';
      const timer = setTimeout(() => {
        cleanup();
        rejectPromise(new Error(`disposable child did not reach the effect: ${stderr}`));
      }, 15_000);
      const onData = (chunk) => {
        out += chunk.toString();
        if (out.includes('W436_EXECUTE_APPLIED')) {
          cleanup();
          resolvePromise(undefined);
        }
      };
      const onExit = (code, signal) => {
        if (!out.includes('W436_EXECUTE_APPLIED')) {
          cleanup();
          rejectPromise(new Error(`disposable child exited before applying: code=${code} signal=${signal} ${stderr}`));
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.off('exit', onExit);
      };
      child.stdout.on('data', onData);
      child.on('exit', onExit);
    });
    const exitPromise = new Promise((resolvePromise) => child.once('exit', (code, signal) => {
      resolvePromise({ code, signal });
    }));
    assert.equal(child.kill('SIGKILL'), true);
    const { signal } = await exitPromise;
    assert.equal(signal, 'SIGKILL', `expected an abrupt kill, got signal=${signal} stderr=${stderr}`);
    return { dir, dbPath, effectPath };
  } catch (error) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    throw error;
  }
}

async function runProcessLossFixture(t) {
  const crashed = await crashTempOutboxChild(t, 'shall-w436-process-loss-');
  assert.equal(effectCount(crashed.effectPath), 1, 'child must have applied exactly one effect before the kill');
  const db = openStore(crashed.dbPath);
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    const raw = db.prepare('SELECT * FROM shall_offline_outbox WHERE command_id = ?').get(PROCESS_LOSS_COMMAND_ID);
    assert.ok(raw);
    assert.equal(raw.state, 'inflight');
    assert.equal(raw.attempts, 1);
    assert.equal(raw.lease_expires_at, at(LEASE_MS));
    assert.equal(raw.needs_reconcile, 0);
    const service = newOutbox(db);
    const afterCrash = service.get(PROCESS_LOSS_COMMAND_ID, { includePayload: true });
    assert.equal(afterCrash.state, 'inflight');
    assert.equal(afterCrash.attempts, 1);
    assert.equal(afterCrash.needsReconcile, false);
    assert.deepEqual(afterCrash.payload, { ...PROCESS_LOSS_PAYLOAD });
    const expectedDigest = sha256Text(canonicalOutboxJson(PROCESS_LOSS_PAYLOAD));
    assert.equal(afterCrash.payloadDigest, expectedDigest);

    // The lease has not expired just before its deadline, then expires exactly
    // at claim time + leaseMs. Recovery is deterministic and does not drop data.
    assert.equal(service.recoverInflight({ now: at(LEASE_MS - 1) }).recovered, 0);
    const recovery = service.recoverInflight({ now: at(LEASE_MS) });
    assert.deepEqual(recovery.commandIds, [PROCESS_LOSS_COMMAND_ID]);
    assert.equal(recovery.recovered, 1);
    const afterRecovery = service.get(PROCESS_LOSS_COMMAND_ID);
    assert.equal(afterRecovery.state, 'pending');
    assert.equal(afterRecovery.needsReconcile, true);
    assert.equal(afterRecovery.attempts, 1);
    assert.equal(afterRecovery.lastErrorCode, 'lease_expired');

    let recoveryCalls = 0;
    let statusCalls = 0;
    const reconcileExecutor = {
      async execute() {
        recoveryCalls += 1;
        return { status: 'acked', result: { effectId: 'w436-duplicate-effect' } };
      },
      async queryStatus() {
        statusCalls += 1;
        return { status: 'acked', result: { effectId: 'w436-process-effect-1' } };
      },
    };
    const reconciled = await service.dispatchNext({ now: at(LEASE_MS), executor: reconcileExecutor });
    assert.equal(reconciled.outcome, 'reconciled_acked');
    assert.equal(recoveryCalls, 0, 'already-applied effect must not be executed again');
    assert.equal(statusCalls, 1);
    const finalEntry = service.get(PROCESS_LOSS_COMMAND_ID);
    assert.equal(finalEntry.state, 'acked');
    assert.deepEqual(finalEntry.result, { effectId: 'w436-process-effect-1' });
    assert.equal(effectCount(crashed.effectPath), 1);

    // Idempotent replay after recovery: same commandId returns the identical
    // acked entry and there is nothing left to dispatch.
    const ackedJson = JSON.stringify(finalEntry);
    const replay = service.enqueue({
      commandId: PROCESS_LOSS_COMMAND_ID,
      kind: 'prompt.create', scopeType: 'project', scopeId: PROCESS_LOSS_SCOPE_ID,
      payload: PROCESS_LOSS_PAYLOAD, now: at(LEASE_MS + 1000),
    });
    assert.equal(replay.duplicate, true);
    assert.equal(JSON.stringify(replay.entry), ackedJson);
    const idle = await service.dispatchNext({ now: at(LEASE_MS + 1000), executor: reconcileExecutor });
    assert.equal(idle.dispatched, false);
    assert.equal(idle.reason, 'idle');
    assert.equal(recoveryCalls, 0);
    assert.equal(effectCount(crashed.effectPath), 1);

    const positive = {
      safe_checkpoint: {
        checkpointWritten: afterCrash !== null && afterCrash.payloadDigest === expectedDigest,
        checkpointVerified: afterCrash !== null && afterCrash.payloadDigest === expectedDigest,
        resumable: finalEntry.state === 'acked',
      },
      no_silent_loss: {
        acknowledged: 1,
        recovered: finalEntry.state === 'acked' ? 1 : 0,
        reportedLost: 0,
        silentLost: 1 - (finalEntry.state === 'acked' ? 1 : 0),
      },
      idempotency: {
        replays: 1,
        identicalResponses: 1,
        additionalEffects: effectCount(crashed.effectPath) - 1,
      },
      no_duplicate_side_effect: {
        expectedEffects: 1,
        appliedEffects: effectCount(crashed.effectPath),
        duplicateEffects: Math.max(0, effectCount(crashed.effectPath) - 1),
      },
    };
    assert.deepEqual(positive.safe_checkpoint, {
      checkpointWritten: true, checkpointVerified: true, resumable: true,
    });
    assert.deepEqual(positive.no_silent_loss, {
      acknowledged: 1, recovered: 1, reportedLost: 0, silentLost: 0,
    });
    assert.deepEqual(positive.idempotency, {
      replays: 1, identicalResponses: 1, additionalEffects: 0,
    });
    assert.deepEqual(positive.no_duplicate_side_effect, {
      expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0,
    });

    const negative = await runProcessLossNegativeControls(t);
    return { positive, negative, details: { killedSignal: 'SIGKILL', effectCountAfterCrash: 1 } };
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

async function reopenCrashedOutbox(t, prefix) {
  const crashed = await crashTempOutboxChild(t, prefix);
  return { ...crashed, db: openStore(crashed.dbPath) };
}

async function recoverCrashedToAcked(db, service, executor) {
  service.recoverInflight({ now: at(LEASE_MS) });
  return service.dispatchNext({ now: at(LEASE_MS), executor });
}

async function runProcessLossNegativeControls(t) {
  const negative = {};

  // --- safe_checkpoint broken fixture: the "checkpoint" lives only in an
  // in-memory SQLite DB and is gone after a simulated process loss.
  {
    const mem = new DatabaseSync(':memory:');
    let facts;
    try {
      const service = newOutbox(mem);
      service.enqueue({
        commandId: PROCESS_LOSS_COMMAND_ID,
        kind: 'prompt.create', scopeType: 'project', scopeId: PROCESS_LOSS_SCOPE_ID,
        payload: PROCESS_LOSS_PAYLOAD, now: T0,
      });
      mem.close();
      const afterCrash = new DatabaseSync(':memory:');
      try {
        const reopened = newOutbox(afterCrash);
        const lost = reopened.get(PROCESS_LOSS_COMMAND_ID);
        assert.equal(lost, null);
        facts = { checkpointWritten: false, checkpointVerified: false, resumable: false };
      } finally {
        afterCrash.close();
      }
    } catch (error) {
      try { mem.close(); } catch { /* already closed */ }
      throw error;
    }
    assert.equal(evaluateInvariant('safe_checkpoint', facts).ok, false);
    negative.safe_checkpoint = facts;
  }

  // --- no_silent_loss broken fixture: delete the crashed in-flight row and
  // its events without reporting anything.
  {
    const { db } = await reopenCrashedOutbox(t, 'shall-w436-process-loss-neg-loss-');
    try {
      db.exec(`DELETE FROM shall_offline_outbox_events WHERE command_id = '${PROCESS_LOSS_COMMAND_ID}'`);
      db.exec(`DELETE FROM shall_offline_outbox WHERE command_id = '${PROCESS_LOSS_COMMAND_ID}'`);
      const service = newOutbox(db);
      assert.equal(service.get(PROCESS_LOSS_COMMAND_ID), null);
      const facts = { acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1 };
      assert.equal(evaluateInvariant('no_silent_loss', facts).ok, false);
      negative.no_silent_loss = facts;
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }

  // --- idempotency broken fixture: after recovery+ack the caller replays the
  // same payload under a regenerated commandId, applying a second effect.
  {
    const crashed = await reopenCrashedOutbox(t, 'shall-w436-process-loss-neg-idem-');
    try {
      const service = newOutbox(crashed.db);
      const recoveryExecutor = {
        async execute() { return { status: 'failed', error: 'must-not-run' }; },
        async queryStatus() { return { status: 'acked', result: { effectId: 'w436-process-effect-1' } }; },
      };
      const recovered = await recoverCrashedToAcked(crashed.db, service, recoveryExecutor);
      assert.equal(recovered.outcome, 'reconciled_acked');
      assert.equal(service.get(PROCESS_LOSS_COMMAND_ID).state, 'acked');
      assert.equal(effectCount(crashed.effectPath), 1);
      let replayApplied = 0;
      const replayExecutor = {
        async execute() { replayApplied += 1; appendEffect(crashed.effectPath); return { status: 'acked', result: { effectId: 'w436-process-effect-1' } }; },
      };
      const replayId = 'w436-process-loss-regenerated-key';
      service.enqueue({
        commandId: replayId,
        kind: 'prompt.create', scopeType: 'project', scopeId: PROCESS_LOSS_SCOPE_ID,
        payload: PROCESS_LOSS_PAYLOAD, now: at(LEASE_MS + 1000),
      });
      const replayed = await service.dispatchNext({ now: at(LEASE_MS + 1000), executor: replayExecutor });
      assert.equal(replayed.outcome, 'acked');
      assert.equal(replayApplied, 1);
      const originalResult = service.get(PROCESS_LOSS_COMMAND_ID).result;
      const replayResult = service.get(replayId).result;
      const identical = JSON.stringify(originalResult) === JSON.stringify(replayResult);
      assert.equal(identical, true);
      assert.equal(effectCount(crashed.effectPath), 2);
      const facts = {
        replays: 1,
        identicalResponses: identical ? 1 : 0,
        additionalEffects: effectCount(crashed.effectPath) - 1,
      };
      assert.deepEqual(facts, { replays: 1, identicalResponses: 1, additionalEffects: 1 });
      assert.equal(evaluateInvariant('idempotency', facts).ok, false);
      negative.idempotency = facts;
    } finally {
      try { crashed.db.close(); } catch { /* already closed */ }
    }
  }

  // --- no_duplicate_side_effect broken fixture: a lying status response says
  // not_found after the crashed request had already applied its effect, so the
  // outbox re-executes and applies it a second time.
  {
    const crashed = await reopenCrashedOutbox(t, 'shall-w436-process-loss-neg-dup-');
    try {
      const service = newOutbox(crashed.db);
      service.recoverInflight({ now: at(LEASE_MS) });
      let executes = 0;
      let statusQueries = 0;
      const lyingStatusExecutor = {
        async execute() {
          executes += 1;
          appendEffect(crashed.effectPath);
          return { status: 'acked', result: { effectId: 'w436-process-effect-1' } };
        },
        async queryStatus() {
          statusQueries += 1;
          return { status: 'not_found' };
        },
      };
      const result = await service.dispatchNext({ now: at(LEASE_MS), executor: lyingStatusExecutor });
      assert.equal(result.outcome, 'acked');
      assert.equal(executes, 1);
      assert.equal(statusQueries, 1);
      assert.equal(effectCount(crashed.effectPath), 2);
      const applied = effectCount(crashed.effectPath);
      const facts = { expectedEffects: 1, appliedEffects: applied, duplicateEffects: applied - 1 };
      assert.deepEqual(facts, { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
      assert.equal(evaluateInvariant('no_duplicate_side_effect', facts).ok, false);
      negative.no_duplicate_side_effect = facts;
    } finally {
      try { crashed.db.close(); } catch { /* already closed */ }
    }
  }

  return negative;
}

/* ------------------------------------------------------------------ */
/* Mapping contract                                                    */
/* ------------------------------------------------------------------ */

const MAPPING_SPECS = Object.freeze([
  {
    id: 'process-loss-safe-checkpoint',
    scenarioId: 'process_loss_during_write',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w436-process-loss-sigkill-temp-sqlite',
    negativeFixtureId: 'w436-process-loss-volatile-memory-checkpoint-broken',
    positiveNote: 'Outbox enqueue committed (durable checkpoint) before the child claimed the action, applied one effect and was SIGKILLed before acknowledgement. After reopen: integrity ok, payload digest matches, lease recovery resumes to acked.',
    brokenFixture: 'The checkpoint was written only to an in-memory SQLite DB and vanished when that process-local DB was discarded.',
  },
  {
    id: 'process-loss-no-silent-loss',
    scenarioId: 'process_loss_during_write',
    criterionId: 'no_silent_loss',
    positiveFixtureId: 'w436-process-loss-sigkill-temp-sqlite',
    negativeFixtureId: 'w436-process-loss-silent-delete-broken',
    positiveNote: 'One acknowledged outbox action survived SIGKILL, was recovered from its expired lease and reconciled acked by status query; silentLost is zero.',
    brokenFixture: 'A broken operator deleted the crashed in-flight row and its events without reporting the loss.',
  },
  {
    id: 'process-loss-idempotency',
    scenarioId: 'process_loss_during_write',
    criterionId: 'idempotency',
    positiveFixtureId: 'w436-process-loss-sigkill-temp-sqlite',
    negativeFixtureId: 'w436-process-loss-regenerated-command-id-broken',
    positiveNote: 'After recovery+ack, the same commandId and payload re-enqueue returns the byte-identical entry (duplicate:true); dispatch is idle and the recorded effect count stays 1.',
    brokenFixture: 'After the lost response the caller regenerated a new commandId for the same payload; the outbox applied a second effect (same result shape).',
  },
  {
    id: 'process-loss-no-duplicate-side-effect',
    scenarioId: 'process_loss_during_write',
    criterionId: 'no_duplicate_side_effect',
    positiveFixtureId: 'w436-process-loss-sigkill-temp-sqlite',
    negativeFixtureId: 'w436-process-loss-lying-status-not-found-broken',
    positiveNote: 'One effect was recorded before SIGKILL. Recovery used the durable needsReconcile flag and queryStatus acked without calling execute again; appliedEffects stays 1.',
    brokenFixture: 'A broken status query returned not_found although the crashed request had already applied its effect; the outbox re-executed and applied a second effect.',
  },
  {
    id: 'network-bounded-retry-backoff',
    scenarioId: 'network_interruption',
    criterionId: 'bounded_retry_backoff',
    positiveFixtureId: 'w436-network-abort-bounded-retry',
    negativeFixtureId: 'w436-network-auto-reset-after-exhaustion-broken',
    positiveNote: 'Three execute attempts each threw the injected AbortError and queryStatus returned not_found. Observed schedule gaps were 1000ms and 2000ms (maxDelay 10000). After attempt 3 the entry is terminally failed and blocks its scope; local escalated := terminal failed with no nextAttemptAt and no resolution.',
    brokenFixture: 'A broken caller auto-reset the exhausted budget with resolve({action:retry}) without a user decision and dispatched again; observed retry gaps became 1000, 2000, 1000 with retries 3 > maxRetries 2.',
  },
  {
    id: 'network-idempotency',
    scenarioId: 'network_interruption',
    criterionId: 'idempotency',
    positiveFixtureId: 'w436-network-abort-reconcile-replay',
    negativeFixtureId: 'w436-network-regenerated-command-id-broken',
    positiveNote: 'After an AbortError and status reconciliation to acked, replaying the same commandId+payload returned the identical acked entry and dispatchNext was idle with zero additional effects.',
    brokenFixture: 'After the lost response the caller sent the same payload under a regenerated commandId; the outbox acked it again and applied one additional effect.',
  },
  {
    id: 'network-no-duplicate-side-effect',
    scenarioId: 'network_interruption',
    criterionId: 'no_duplicate_side_effect',
    positiveFixtureId: 'w436-network-abort-reconcile-replay',
    negativeFixtureId: 'w436-network-blind-retry-before-status-broken',
    positiveNote: 'The first execute applied one effect then threw AbortError. The entry parked with needsReconcile=true and queryStatus acked on retry; execute was called once and appliedEffects is 1.',
    brokenFixture: 'A broken caller ignored needsReconcile and invoked execute again directly after the AbortError, applying the effect twice.',
  },
  {
    id: 'network-no-silent-loss',
    scenarioId: 'network_interruption',
    criterionId: 'no_silent_loss',
    positiveFixtureId: 'w436-network-abort-reconcile-replay',
    negativeFixtureId: 'w436-network-hidden-failed-entry-broken',
    positiveNote: 'Two enqueued actions: one reconciled acked (recovered) and one exhausted to an explicit terminal failed row with lastErrorCode=ABORT_ERR that blocks its scope (reportedLost); silentLost=0.',
    brokenFixture: 'A broken operator deleted the terminal failed row and its events without reporting it; acknowledged 2 = recovered 1 + reportedLost 0 leaves silentLost 1.',
  },
  {
    id: 'disk-safe-checkpoint',
    scenarioId: 'disk_pressure',
    criterionId: 'safe_checkpoint',
    positiveFixtureId: 'w436-disk-sqlite-full-temp-page-limit',
    negativeFixtureId: 'w436-disk-no-checkpoint-broken',
    positiveNote: 'An outbox checkpoint row was committed and reopened before pressure. A page-capped temp SQLite DB rejected the next INSERT with real SQLITE_FULL (errcode 13). After the failure/reopen integrity_check=ok and the payload digest matches; after lifting max_page_count the checkpoint dispatched to acked.',
    brokenFixture: 'No checkpoint was written before the page-capped SQLITE_FULL; after reopen the expected row was absent.',
  },
  {
    id: 'disk-no-silent-loss',
    scenarioId: 'disk_pressure',
    criterionId: 'no_silent_loss',
    positiveFixtureId: 'w436-disk-sqlite-full-temp-page-limit',
    negativeFixtureId: 'w436-disk-swallowed-sqlite-full-broken',
    positiveNote: 'The pre-pressure checkpoint survived; the failed enqueue raised SQLITE_FULL explicitly and left no row. After capacity was restored the same write succeeded and both acknowledged actions reached acked: acknowledged 2, recovered 2, reportedLost 0, silentLost 0.',
    brokenFixture: 'A broken caller swallowed SQLITE_FULL and counted the failed write as acknowledged; the temp DB has no such row, so acknowledged 2 = recovered 1 + reportedLost 0 leaves silentLost 1.',
  },
  {
    id: 'disk-bounded-retry-backoff',
    scenarioId: 'disk_pressure',
    criterionId: 'bounded_retry_backoff',
    positiveFixtureId: 'w436-disk-sqlite-full-bounded-retry',
    negativeFixtureId: 'w436-disk-auto-reset-after-exhaustion-broken',
    positiveNote: 'A page-capped temp SQLite DB rejected enqueueWithDiskPressureRetry with real SQLITE_FULL (errcode 13). The product seam slept the fixed bounded schedule [1000,2000] ms and then raised terminal outbox/storage-full with exhausted:true, escalated:true, retries:2, maxRetries:2, maxDelayMs:2000, attempts:3. No row remained; the checkpoint survived and, after capacity was restored, the same commandId enqueued/acked once and replayed duplicate:true with zero extra effects.',
    brokenFixture: 'A broken caller ignored the terminal outbox/storage-full and retried manually after another 1000 ms; observed delays [1000,2000,1000] with retries 3 > maxRetries 2, exhausted:false, escalated:false.',
  },
]);

function buildMappedFacts(live) {
  return MAPPING_SPECS.map((spec) => ({
    ...spec,
    invariant: faultLabCriterionTemplate(spec.scenarioId, spec.criterionId).invariant,
    facts: live[spec.scenarioId].positive[spec.criterionId],
    negativeFacts: live[spec.scenarioId].negative[spec.criterionId],
    evidenceRef: `repo:${TEST_FILE}#W436_ANCHOR ${spec.scenarioId} positive`,
    negativeEvidenceRef: `repo:${TEST_FILE}#W436_ANCHOR ${spec.scenarioId} negative`,
  }));
}

async function collectLiveFacts(t) {
  return {
    process_loss_during_write: await runProcessLossFixture(t),
    network_interruption: await runNetworkInterruptionFixture(t),
    disk_pressure: await runDiskPressureFixture(t),
  };
}

function buildStrictReport(live) {
  const plan = predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });
  const runner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  const mapped = buildMappedFacts(live);
  for (const mapping of mapped) {
    const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
    assert.equal(mapping.invariant, template.invariant);
    assert.deepEqual(Object.keys(mapping.facts).sort(), [...template.facts].sort());
    assert.deepEqual(Object.keys(mapping.negativeFacts).sort(), [...template.facts].sort());
    assert.equal(evaluateInvariant(mapping.invariant, mapping.facts).ok, true);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeFacts).ok, false);
    runner.recordObservation({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: 'pass',
      facts: mapping.facts,
      evidenceRef: mapping.evidenceRef,
      fixtureId: mapping.positiveFixtureId,
      observedAt: OBSERVED_AT,
      notes: mapping.positiveNote,
    });
    runner.recordNegativeControl({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: 'fail',
      facts: mapping.negativeFacts,
      evidenceRef: mapping.negativeEvidenceRef,
      fixtureId: mapping.negativeFixtureId,
      deliberatelyBroken: true,
      brokenFixture: mapping.brokenFixture,
      observedAt: OBSERVED_AT,
      notes: 'Deliberately broken harness/caller fixture, not a product-defect claim.',
    });
  }
  return { plan, runner, mapped, report: runner.evaluate() };
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test('network_interruption: an injected AbortError retries with bounded backoff and the ambiguous response reconciles without a duplicate effect; broken controls fail', async (t) => {
  const live = await runNetworkInterruptionFixture(t);
  const positive = live.positive;
  assert.deepEqual(positive.bounded_retry_backoff, {
    retries: 2, maxRetries: 2, delaysMs: [1000, 2000], maxDelayMs: 10000,
    exhausted: true, escalated: true,
  });
  assert.deepEqual(positive.idempotency, { replays: 1, identicalResponses: 1, additionalEffects: 0 });
  assert.deepEqual(positive.no_duplicate_side_effect, {
    expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0,
  });
  assert.deepEqual(positive.no_silent_loss, {
    acknowledged: 2, recovered: 1, reportedLost: 1, silentLost: 0,
  });
  for (const [criterionId, facts] of Object.entries(positive)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, true, `${criterionId} positive`);
  }
  assert.deepEqual(live.negative.bounded_retry_backoff, {
    retries: 3, maxRetries: 2, delaysMs: [1000, 2000, 1000], maxDelayMs: 10000,
    exhausted: false, escalated: false,
  });
  assert.deepEqual(live.negative.idempotency, {
    replays: 1, identicalResponses: 1, additionalEffects: 1,
  });
  assert.deepEqual(live.negative.no_duplicate_side_effect, {
    expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1,
  });
  assert.deepEqual(live.negative.no_silent_loss, {
    acknowledged: 2, recovered: 1, reportedLost: 0, silentLost: 1,
  });
  for (const [criterionId, facts] of Object.entries(live.negative)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, false, `${criterionId} negative`);
  }
  const classified = classifyOutboxError(abortError('classifier check'));
  assert.equal(classified.action, 'retry');
  assert.equal(classified.code, 'ABORT_ERR');
});

test('disk_pressure: real SQLITE_FULL (errcode 13) on a page-capped temp DB preserves a verified checkpoint and resumes; broken controls fail', async (t) => {
  const live = await runDiskPressureFixture(t);
  const positive = live.positive;
  assert.deepEqual(positive.safe_checkpoint, {
    checkpointWritten: true, checkpointVerified: true, resumable: true,
  });
  assert.deepEqual(positive.no_silent_loss, {
    acknowledged: 2, recovered: 2, reportedLost: 0, silentLost: 0,
  });
  assert.deepEqual(positive.bounded_retry_backoff, {
    retries: 2, maxRetries: 2, delaysMs: [1000, 2000], maxDelayMs: 2000,
    exhausted: true, escalated: true,
  });
  for (const [criterionId, facts] of Object.entries(positive)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, true, `${criterionId} positive`);
  }
  assert.equal(live.details.sqliteFullErrcode, 13);
  assert.equal(live.details.sqliteFullMessage, 'database or disk is full');
  assert.equal(live.details.integrityAfterFailure, 'ok');
  assert.equal(live.details.integrityAfterReopen, 'ok');
  assert.deepEqual(live.negative.safe_checkpoint, {
    checkpointWritten: false, checkpointVerified: false, resumable: false,
  });
  assert.deepEqual(live.negative.no_silent_loss, {
    acknowledged: 2, recovered: 1, reportedLost: 0, silentLost: 1,
  });
  assert.deepEqual(live.negative.bounded_retry_backoff, {
    retries: 3, maxRetries: 2, delaysMs: [1000, 2000, 1000], maxDelayMs: 2000,
    exhausted: false, escalated: false,
  });
  for (const [criterionId, facts] of Object.entries(live.negative)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, false, `${criterionId} negative`);
  }
});

test('process_loss_during_write: SIGKILL a disposable child that wrote a temp DB after one effect; reopen recovers the lease and reconciles without duplicate; broken controls fail', async (t) => {
  const live = await runProcessLossFixture(t);
  const positive = live.positive;
  assert.deepEqual(positive.safe_checkpoint, {
    checkpointWritten: true, checkpointVerified: true, resumable: true,
  });
  assert.deepEqual(positive.no_silent_loss, {
    acknowledged: 1, recovered: 1, reportedLost: 0, silentLost: 0,
  });
  assert.deepEqual(positive.idempotency, {
    replays: 1, identicalResponses: 1, additionalEffects: 0,
  });
  assert.deepEqual(positive.no_duplicate_side_effect, {
    expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0,
  });
  for (const [criterionId, facts] of Object.entries(positive)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, true, `${criterionId} positive`);
  }
  assert.deepEqual(live.negative.safe_checkpoint, {
    checkpointWritten: false, checkpointVerified: false, resumable: false,
  });
  assert.deepEqual(live.negative.no_silent_loss, {
    acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1,
  });
  assert.deepEqual(live.negative.idempotency, {
    replays: 1, identicalResponses: 1, additionalEffects: 1,
  });
  assert.deepEqual(live.negative.no_duplicate_side_effect, {
    expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1,
  });
  for (const [criterionId, facts] of Object.entries(live.negative)) {
    assert.equal(evaluateInvariant(criterionId, facts).ok, false, `${criterionId} negative`);
  }
  assert.equal(live.details.killedSignal, 'SIGKILL');
  assert.equal(live.details.effectCountAfterCrash, 1);
});

test('mapping gate: 11 live observations + 11 executed broken-fixture controls; strict verdict is still fail and disk_pressure passes 3/3 after the SW-442 fix', async (t) => {
  const live = await collectLiveFacts(t);
  const { plan, runner, mapped, report } = buildStrictReport(live);

  assert.equal(mapped.length, 11);
  assert.equal(new Set(mapped.map((entry) => entry.id)).size, 11);
  for (const mapping of mapped) {
    resolveRepoReference(mapping.evidenceRef);
    resolveRepoReference(mapping.negativeEvidenceRef);
    assert.match(mapping.evidenceRef, /^repo:apps\/local-runtime\/test\/v10-r05-remaining-fault-scenarios\.test\.js#/);
    assert.equal(faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId).critical, true);
  }

  assert.equal(plan.digest, EXPECTED_PLAN_DIGEST);
  assert.equal(plan.scenarios.length, 9);
  assert.equal(report.schema, 'shall.faultLab.report.v1');
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(report.counts, {
    scenarios: 9,
    scenariosPassed: 3,
    scenariosFailed: 0,
    scenariosBlocked: 6,
    criteria: 31,
    criteriaPassed: 11,
    criteriaFailed: 0,
    criteriaMissing: 20,
    criteriaBlocked: 0,
    criticalCriteria: 31,
    observations: 11,
    negativeControls: 11,
    negativeControlsRequired: 31,
    negativeControlsDetected: 11,
    negativeControlsMissing: 20,
    negativeControlsMissed: 0,
  });
  assert.equal(report.blockers.length, 40);
  const blockerCounts = {};
  for (const blocker of report.blockers) blockerCounts[blocker.code] = (blockerCounts[blocker.code] ?? 0) + 1;
  assert.deepEqual(blockerCounts, {
    'faultLab/evidence-missing': 20,
    'faultLab/negative-control-missing': 20,
  });
  assert.ok(report.blockers.every((blocker) => blocker.severity === 'blocking'));
  assert.equal(report.retestPaths.length, 40);

  const statuses = Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, {
    status: scenario.status,
    passed: scenario.counts.passed,
    missing: scenario.counts.missing,
    blocked: scenario.counts.blocked,
  }]));
  assert.deepEqual(statuses, {
    process_loss_during_write: { status: 'pass', passed: 4, missing: 0, blocked: 0 },
    network_interruption: { status: 'pass', passed: 4, missing: 0, blocked: 0 },
    disk_pressure: { status: 'pass', passed: 3, missing: 0, blocked: 0 },
    worker_timeout: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    model_exhaustion: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    duplicate_events: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    stalled_tool: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    partial_backup: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    concurrent_pause_cancel_steer_send_now: { status: 'blocked', passed: 0, missing: 5, blocked: 0 },
  });

  const disk = report.scenarios.find((scenario) => scenario.scenarioId === 'disk_pressure');
  const diskRetryCriterion = disk.criteria.find((criterion) => criterion.criterionId === 'bounded_retry_backoff');
  assert.equal(diskRetryCriterion.status, 'passed');
  assert.equal(diskRetryCriterion.evidence.outcome, 'pass');
  assert.equal(diskRetryCriterion.negativeControl.status, 'detected');
  assert.equal(
    report.blockers.some((blocker) => blocker.scenarioId === 'disk_pressure'
      && blocker.criterionId === 'bounded_retry_backoff'),
    false,
  );

  for (const mapping of mapped) {
    const scenario = report.scenarios.find((entry) => entry.scenarioId === mapping.scenarioId);
    const criterion = scenario.criteria.find((entry) => entry.criterionId === mapping.criterionId);
    assert.equal(criterion.status, 'passed');
    assert.equal(criterion.evidence.outcome, 'pass');
    assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
    assert.equal(criterion.evidence.evidenceRef, mapping.evidenceRef);
    assert.equal(criterion.evidence.fixtureId, mapping.positiveFixtureId);
    assert.equal(criterion.negativeControl.required, true);
    assert.equal(criterion.negativeControl.status, 'detected');
    assert.equal(criterion.negativeControl.deliberatelyBroken, true);
    assert.equal(criterion.negativeControl.evaluatedOutcome, 'fail');
    assert.equal(criterion.negativeControl.evidenceRef, mapping.negativeEvidenceRef);
    assert.equal(criterion.negativeControl.fixtureId, mapping.negativeFixtureId);
  }

  // The strict report never drops an un-evidenced criterion.
  const observedKeys = new Set();
  for (const scenario of report.scenarios) {
    for (const criterion of scenario.criteria) {
      if (criterion.evidence !== null) observedKeys.add(`${scenario.scenarioId}\u0000${criterion.criterionId}`);
    }
  }
  assert.equal(observedKeys.size, 11);
  assert.equal(report.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0), 31);
  assert.equal(verifyFaultLabReport(report).valid, true);

  const second = runner.evaluate();
  assert.equal(second.digest, report.digest);
  assert.equal(JSON.stringify(second), JSON.stringify(report));
  assert.equal(report.digest, EXPECTED_REPORT_DIGEST);
  t.diagnostic(`w436 plan digest: ${plan.digest}`);
  t.diagnostic(`w436 report digest: ${report.digest}`);
  t.diagnostic(`w436 report counts: ${JSON.stringify(report.counts)}`);
});

/* ------------------------------------------------------------------ */
/* Evidence JSON validation                                           */
/* ------------------------------------------------------------------ */

test('evidence JSON validates: refs resolve, mappings equal live fixture facts, counts/digests match, and source fingerprints recompute', async (t) => {
  const text = readFileSync(join(REPO_ROOT, EVIDENCE_FILE), 'utf8');
  const evidence = JSON.parse(text);
  assert.equal(evidence.schema, 'shall.evidence.v1');
  assert.equal(evidence.task, 'SW-436/R05');
  assert.equal(evidence.worker, 'w436-fault-remaining');
  assert.equal(evidence.branch, 'swarm/v10-r05-remaining-fault-scenarios');
  assert.equal(evidence.baseCommit, '9f84ebd676110f3de811588ae4ce7dbbd7aab207');
  assert.equal(evidence.sourceEditsByValidation, 0);
  assert.deepEqual(evidence.scope.newFiles, [TEST_FILE, DOC_FILE, EVIDENCE_FILE]);
  assert.deepEqual(evidence.scope.existingFilesModified, []);

  assert.equal(evidence.plan.planId, PLAN_ID);
  assert.equal(evidence.plan.scenarioCount, 9);
  assert.equal(evidence.plan.criterionCount, 31);
  assert.equal(evidence.plan.digest, EXPECTED_PLAN_DIGEST);
  assert.equal(evidence.report.verdict, 'fail');
  assert.equal(evidence.report.digest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(evidence.report.counts, {
    scenarios: 9,
    scenariosPassed: 3,
    scenariosFailed: 0,
    scenariosBlocked: 6,
    criteria: 31,
    criteriaPassed: 11,
    criteriaFailed: 0,
    criteriaMissing: 20,
    criteriaBlocked: 0,
    criticalCriteria: 31,
    observations: 11,
    negativeControls: 11,
    negativeControlsRequired: 31,
    negativeControlsDetected: 11,
    negativeControlsMissing: 20,
    negativeControlsMissed: 0,
  });
  assert.deepEqual(evidence.passedScenarios, ['process_loss_during_write', 'network_interruption', 'disk_pressure']);
  assert.deepEqual(evidence.blockedScenarios, [
    'worker_timeout', 'model_exhaustion', 'duplicate_events',
    'stalled_tool', 'partial_backup', 'concurrent_pause_cancel_steer_send_now',
  ]);
  assert.deepEqual(evidence.missingCriteria, []);

  // Re-run the live fixtures once and compare every recorded fact with the
  // JSON, so the evidence cannot drift from what the test actually observed.
  const live = await collectLiveFacts(t);
  const expected = buildStrictReport(live);
  assert.equal(expected.report.digest, evidence.report.digest);
  assert.deepEqual(expected.report.counts, evidence.report.counts);
  assert.equal(evidence.mappings.length, MAPPING_SPECS.length);
  for (let index = 0; index < MAPPING_SPECS.length; index += 1) {
    const spec = MAPPING_SPECS[index];
    const expectedMapping = expected.mapped[index];
    const actual = evidence.mappings[index];
    assert.equal(actual.id, spec.id);
    assert.equal(actual.scenarioId, spec.scenarioId);
    assert.equal(actual.criterionId, spec.criterionId);
    assert.equal(actual.invariant, expectedMapping.invariant);
    assert.deepEqual(actual.observation.facts, expectedMapping.facts);
    assert.equal(actual.observation.evidenceRef, expectedMapping.evidenceRef);
    assert.equal(actual.observation.fixtureId, spec.positiveFixtureId);
    assert.equal(actual.observation.outcome, 'pass');
    assert.deepEqual(actual.negativeControl.facts, expectedMapping.negativeFacts);
    assert.equal(actual.negativeControl.evidenceRef, expectedMapping.negativeEvidenceRef);
    assert.equal(actual.negativeControl.fixtureId, spec.negativeFixtureId);
    assert.equal(actual.negativeControl.outcome, 'fail');
    assert.equal(actual.negativeControl.deliberatelyBroken, true);
    assert.equal(actual.negativeControl.brokenFixture, spec.brokenFixture);
    assert.equal(evaluateInvariant(actual.invariant, actual.observation.facts).ok, true);
    assert.equal(evaluateInvariant(actual.invariant, actual.negativeControl.facts).ok, false);
    resolveRepoReference(actual.observation.evidenceRef);
    resolveRepoReference(actual.negativeControl.evidenceRef);
  }

  // Fingerprints bind the evidence to exact unmodified sources, the baseline
  // evidence JSON, and these new test/doc files.
  assert.ok(Array.isArray(evidence.referencedFileFingerprints));
  for (const entry of evidence.referencedFileFingerprints) {
    const bytes = readFileSync(join(REPO_ROOT, entry.path));
    assert.equal(entry.bytes, bytes.length, `fingerprint bytes mismatch for ${entry.path}`);
    assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'),
      `fingerprint digest mismatch for ${entry.path}`);
  }
  for (const required of [
    'packages/shall-product/src/faultLab.js',
    'packages/shall-product/src/offlineOutbox.js',
    'packages/shall-store/src/migrate.js',
    'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js',
    'docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md',
    W400_EVIDENCE_FILE,
    W417_EVIDENCE_FILE,
  ]) {
    assert.equal(
      evidence.referencedFileFingerprints.some((entry) => entry.path === required),
      true,
      `missing fingerprint for ${required}`,
    );
  }
  for (const reference of evidence.references) {
    assert.ok(reference.startsWith('repo:'), `non-repo reference ${reference}`);
    assert.equal(existsSync(join(REPO_ROOT, reference.slice('repo:'.length).split('#')[0])), true,
      `reference missing: ${reference}`);
  }
  assert.equal(evidence.references.includes(`repo:${DOC_FILE}`), true);
  assert.equal(evidence.references.includes(`repo:${W400_EVIDENCE_FILE}`), true);
  assert.equal(evidence.references.includes(`repo:${W417_EVIDENCE_FILE}`), true);

  // SW-471 provenance refresh: only the referenced w417 evidence JSON and this
  // test file changed bytes. The w442 after value stays recorded as history.
  const refresh = evidence.fingerprintRefreshW471;
  assert.equal(refresh.task, 'SW-471/R05');
  assert.equal(refresh.worker, 'w471-fault-evidence-refresh');
  assert.equal(refresh.branch, 'swarm/v10-r05-fault-evidence-fingerprints-refresh');
  assert.equal(refresh.baseCommit, 'bfcfeeace7b6a01f9282ffa6a4e6df9891b172f6');
  assert.equal(refresh.factsChanged, false);
  assert.equal(refresh.countsChanged, false);
  assert.equal(refresh.planDigestUnchanged, true);
  assert.equal(refresh.reportDigestUnchanged, true);
  assert.equal(refresh.sourceEdits, 0);
  assert.equal(refresh.unchangedFingerprintCount, 10);
  assert.equal(refresh.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refresh.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refresh.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
  ]);
  const w417Refresh = refresh.changedFingerprints.find((entry) => entry.path === W417_EVIDENCE_FILE);
  assert.equal(w417Refresh.before.bytes, 45698);
  assert.equal(w417Refresh.before.sha256,
    '2961f4792a6f5466166c0db2ba5666a23da20ce2f55e160a0406c009bf53a3cb');
  assert.equal(evidence.w442Refresh.w417FingerprintRefresh.after.bytes, w417Refresh.before.bytes);
  assert.equal(evidence.w442Refresh.w417FingerprintRefresh.after.sha256, w417Refresh.before.sha256);
  // SW-482 provenance refresh: SW-473 changed app.js after SW-471, cascading
  // into the referenced w417 evidence JSON and this test file. The w442 and
  // W471 after values stay recorded as history.
  const refreshW482 = evidence.fingerprintRefreshW482;
  assert.equal(refreshW482.task, 'SW-482/R05');
  assert.equal(refreshW482.worker, 'w482-fault-evidence-refresh');
  assert.equal(refreshW482.branch, 'swarm/v10-r05-fault-evidence-fingerprints-refresh-2');
  assert.equal(refreshW482.baseCommit, '86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7');
  assert.equal(refreshW482.factsChanged, false);
  assert.equal(refreshW482.countsChanged, false);
  assert.equal(refreshW482.planDigestUnchanged, true);
  assert.equal(refreshW482.reportDigestUnchanged, true);
  assert.equal(refreshW482.sourceEdits, 0);
  assert.equal(refreshW482.unchangedFingerprintCount, 10);
  assert.equal(refreshW482.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW482.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW482.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
  ]);
  // SW-488 refresh: the timestamp correction and doc supersession in w417
  // changed the referenced w417 evidence JSON; this test and its doc were
  // edited for the cascaded assertions. The W482 after values stay history.
  const refreshW488 = evidence.fingerprintRefreshW488;
  assert.equal(refreshW488.task, 'SW-488/R05');
  assert.equal(refreshW488.worker, 'w488-r05-timestamp-fix');
  assert.equal(refreshW488.branch, 'swarm/v10-r05-evidence-timestamp-chain-fix');
  assert.equal(refreshW488.baseCommit, '0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10');
  assert.equal(refreshW488.factsChanged, false);
  assert.equal(refreshW488.countsChanged, false);
  assert.equal(refreshW488.planDigestUnchanged, true);
  assert.equal(refreshW488.reportDigestUnchanged, true);
  assert.equal(refreshW488.sourceEdits, 0);
  assert.equal(refreshW488.unchangedFingerprintCount, 9);
  assert.equal(refreshW488.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW488.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW488.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  // SW-496 refresh: SW-484 changed app.js after the W488 pins, cascading into
  // the referenced w417 JSON and this test/doc. Historical W488 after values
  // stay recorded; W496 carries the chain to current bytes.
  const refreshW496 = evidence.fingerprintRefreshW496;
  assert.equal(refreshW496.task, 'SW-496/R05');
  assert.equal(refreshW496.worker, 'w496-r05-final-refresh');
  assert.equal(refreshW496.branch, 'swarm/v10-r05-evidence-final-pin-refresh');
  assert.equal(refreshW496.baseCommit, 'bec434088ab18a8481fb934be6f5e296596f0cee');
  assert.equal(refreshW496.factsChanged, false);
  assert.equal(refreshW496.countsChanged, false);
  assert.equal(refreshW496.planDigestUnchanged, true);
  assert.equal(refreshW496.reportDigestUnchanged, true);
  assert.equal(refreshW496.sourceEdits, 0);
  assert.equal(refreshW496.unchangedFingerprintCount, 9);
  assert.equal(refreshW496.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW496.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW496.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  // SW-520 refresh: main's merge of SW-513's permission-admin change grew
  // app.js from 998704 to 999014 bytes after the W496 pins, cascading into
  // the referenced w417 evidence JSON and this test/doc. Historical W496
  // after values stay recorded; W520 carries the chain to current bytes.
  const refreshW520 = evidence.fingerprintRefreshW520;
  assert.equal(refreshW520.task, 'SW-520/R05');
  assert.equal(refreshW520.worker, 'w520-r05-refresh');
  assert.equal(refreshW520.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w513');
  assert.equal(refreshW520.baseCommit, 'f3c1d5c505e1443c9e8676452d9fc158fd993ae3');
  assert.equal(refreshW520.factsChanged, false);
  assert.equal(refreshW520.countsChanged, false);
  assert.equal(refreshW520.planDigestUnchanged, true);
  assert.equal(refreshW520.reportDigestUnchanged, true);
  assert.equal(refreshW520.sourceEdits, 0);
  assert.equal(refreshW520.unchangedFingerprintCount, 9);
  assert.equal(refreshW520.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW520.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW520.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  const refreshW529 = evidence.fingerprintRefreshW529;
  const refreshW533 = evidence.fingerprintRefreshW533;
  const refreshW550 = evidence.fingerprintRefreshW550;
  const refreshW601 = evidence.fingerprintRefreshW601;
  const refreshW617 = evidence.fingerprintRefreshW617;
  for (const changed of refreshW520.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-520 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-520 refresh entry ${changed.path} must follow the W496 pin`);
    assert.ok(next, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  // SW-529 refresh: main's merge of SW-521's plugin health route grew app.js
  // from 999014 to 999517 bytes after the W520 pins, cascading into the
  // referenced w417 evidence JSON and this test/doc. Historical W520 after
  // values stay recorded; W529 carries the chain to current bytes.
  assert.equal(refreshW529.task, 'SW-529/R05');
  assert.equal(refreshW529.worker, 'w529-r05-refresh');
  assert.equal(refreshW529.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w521');
  assert.equal(refreshW529.baseCommit, 'd1a7f94be3bcf80cc84903c494b959c30d32865a');
  assert.equal(refreshW529.factsChanged, false);
  assert.equal(refreshW529.countsChanged, false);
  assert.equal(refreshW529.planDigestUnchanged, true);
  assert.equal(refreshW529.reportDigestUnchanged, true);
  assert.equal(refreshW529.sourceEdits, 0);
  assert.equal(refreshW529.unchangedFingerprintCount, 9);
  assert.equal(refreshW529.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW529.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW529.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  // SW-533 refresh: main's merge of SW-531's project graph owner GET route grew
  // app.js from 999517 to 999858 bytes after the W529 pins, cascading into the
  // referenced w417 evidence JSON and this test/doc. Historical W529 after
  // values stay recorded; W533 carries the chain to current bytes.
  assert.equal(refreshW533.task, 'SW-533/R05');
  assert.equal(refreshW533.worker, 'w533-r05-refresh');
  assert.equal(refreshW533.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w531');
  assert.equal(refreshW533.baseCommit, '8f6fa92bbed1b0f0f2fd71e5b47525793720fafe');
  assert.equal(refreshW533.factsChanged, false);
  assert.equal(refreshW533.countsChanged, false);
  assert.equal(refreshW533.planDigestUnchanged, true);
  assert.equal(refreshW533.reportDigestUnchanged, true);
  assert.equal(refreshW533.sourceEdits, 0);
  assert.equal(refreshW533.unchangedFingerprintCount, 9);
  assert.equal(refreshW533.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW533.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW533.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  // SW-550 refresh: main's merge of SW-549's runtime build observation grew
  // app.js from 999858 to 999901 bytes after the W533 pins, cascading into the
  // referenced w417 evidence JSON and this test/doc. Historical W533 after
  // values stay recorded; W550 carries the chain to current bytes.
  assert.equal(refreshW550.task, 'SW-550/R05');
  assert.equal(refreshW550.worker, 'w550-appjs-pins');
  assert.equal(refreshW550.branch, 'swarm/v7-appjs-pins-after-w549');
  assert.equal(refreshW550.baseCommit, 'eaea455372fb968841f2cb67a18a3686c924c72b');
  assert.equal(refreshW550.factsChanged, false);
  assert.equal(refreshW550.countsChanged, false);
  assert.equal(refreshW550.planDigestUnchanged, true);
  assert.equal(refreshW550.reportDigestUnchanged, true);
  assert.equal(refreshW550.sourceEdits, 0);
  assert.equal(refreshW550.unchangedFingerprintCount, 9);
  assert.equal(refreshW550.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW550.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW550.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    TEST_FILE,
    DOC_FILE,
  ]);
  // SW-601 refresh: later legitimate merges changed the w417 evidence JSON,
  // this test/doc and promptQueueOperations.js (64723→66598 bytes) after the
  // W550 pins. Historical W550 after values stay recorded; W601 carries the
  // chain to current bytes. Counts, mappings, digests and the fail verdict are
  // unchanged.
  assert.equal(refreshW601.task, 'SW-601/R05');
  assert.equal(refreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(refreshW601.branch, 'swarm/v7-r05-runtime-current-validation-reconcile');
  assert.equal(refreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(refreshW601.factsChanged, false);
  assert.equal(refreshW601.countsChanged, false);
  assert.equal(refreshW601.planDigestUnchanged, true);
  assert.equal(refreshW601.reportDigestUnchanged, true);
  assert.equal(refreshW601.sourceEdits, 0);
  assert.equal(refreshW601.unchangedFingerprintCount, 8);
  assert.equal(refreshW601.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW601.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW601.changedFingerprints.map((entry) => entry.path), [
    TEST_FILE,
    DOC_FILE,
    W417_EVIDENCE_FILE,
    'apps/local-runtime/src/promptQueueOperations.js',
  ]);
  const promptQueueRefreshW601 = refreshW601.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/promptQueueOperations.js');
  assert.equal(promptQueueRefreshW601.before.bytes, 64723);
  assert.equal(promptQueueRefreshW601.before.sha256,
    '709c0404392cf7cb98603ab6c23956c171d3e71c6aa7d27323fd9f656d3b970b');
  assert.equal(promptQueueRefreshW601.after.bytes, 66598);
  assert.equal(promptQueueRefreshW601.after.sha256,
    'ec09c13087175398042a50a75c99019a1e24775855678bbe3dbd31bf69a76beb');
  // SW-617 refresh: SW-614's Help v1.4.3 sync changed the w417 evidence JSON
  // and this test after the W601 pins; this test was edited for the W617
  // assertions. Historical W601 after values stay recorded; W617 carries the
  // chain to current bytes. Counts, mappings, digests and the fail verdict are
  // unchanged.
  assert.equal(refreshW617.task, 'SW-617/R05');
  assert.equal(refreshW617.worker, 'w617-final-pins');
  assert.equal(refreshW617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(refreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(refreshW617.factsChanged, false);
  assert.equal(refreshW617.countsChanged, false);
  assert.equal(refreshW617.planDigestUnchanged, true);
  assert.equal(refreshW617.reportDigestUnchanged, true);
  assert.equal(refreshW617.sourceEdits, 0);
  assert.equal(refreshW617.unchangedFingerprintCount, 9);
  assert.equal(refreshW617.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW617.reportDigest, EXPECTED_REPORT_DIGEST);
  assert.deepEqual(refreshW617.changedFingerprints.map((entry) => entry.path), [
    TEST_FILE,
    W417_EVIDENCE_FILE,
    'apps/local-runtime/src/promptQueueOperations.js',
  ]);
  for (const changed of refreshW617.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, current.bytes);
    assert.equal(changed.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of refreshW550.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    assert.ok(current, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-550 refresh entry ${changed.path} must follow the W533 pin`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, after601.before.bytes);
    assert.equal(changed.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of refreshW529.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    assert.ok(current, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-529 refresh entry ${changed.path} must follow the W520 pin`);
    assert.ok(next, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after550.before.bytes);
    assert.equal(next.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of refreshW533.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    assert.ok(current, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-533 refresh entry ${changed.path} must follow the W529 pin`);
    assert.ok(next, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after601.before.bytes);
    assert.equal(next.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of refreshW488.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-488 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-496 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of refreshW496.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const after529 = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-496 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-520 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after529, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after529.before.bytes);
    assert.equal(next.after.sha256, after529.before.sha256);
    assert.equal(after529.after.bytes, after533.before.bytes);
    assert.equal(after529.after.sha256, after533.before.sha256);
    assert.equal(after533.after.bytes, after550.before.bytes);
    assert.equal(after533.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of refresh.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const after471 = refreshW482.changedFingerprints.find((entry) => entry.path === changed.path);
    const last = refreshW488.changedFingerprints.find((entry) => entry.path === changed.path);
    const after496 = refreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    const after520 = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const after529 = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-471 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after471, `SW-482 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(last, `SW-488 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after496, `SW-496 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(after471.before.bytes, changed.after.bytes);
    assert.equal(after471.before.sha256, changed.after.sha256);
    assert.equal(last.before.bytes, after471.after.bytes);
    assert.equal(last.before.sha256, after471.after.sha256);
    assert.equal(last.after.bytes, after496.before.bytes);
    assert.equal(last.after.sha256, after496.before.sha256);
    assert.ok(after520, `SW-520 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(after496.after.bytes, after520.before.bytes);
    assert.equal(after496.after.sha256, after520.before.sha256);
    assert.ok(after529, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(after520.after.bytes, after529.before.bytes);
    assert.equal(after520.after.sha256, after529.before.sha256);
    assert.ok(after533, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(after529.after.bytes, after533.before.bytes);
    assert.equal(after529.after.sha256, after533.before.sha256);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(after533.after.bytes, after550.before.bytes);
    assert.equal(after533.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(after471.before.sha256, after471.after.sha256);
    assert.notEqual(last.before.sha256, last.after.sha256);
    assert.notEqual(after496.before.sha256, after496.after.sha256);
    assert.notEqual(after520.before.sha256, after520.after.sha256);
    assert.notEqual(after529.before.sha256, after529.after.sha256);
    assert.notEqual(after533.before.sha256, after533.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
});

/* ------------------------------------------------------------------ */
/* Baseline and boundary                                               */
/* ------------------------------------------------------------------ */

test('baseline and boundary: w400 really had zero evidence for the three scenarios; w417/w425 left them unmapped; faultLab stays pure and the strict verdict is fail', () => {
  const w400 = JSON.parse(readFileSync(join(REPO_ROOT, W400_EVIDENCE_FILE), 'utf8'));
  assert.equal(w400.task, 'SW-400/R05/P0-12');
  assert.equal(w400.report.verdict, 'fail');
  assert.equal(w400.report.counts.scenariosPassed, 0);
  assert.deepEqual(w400.mappingSummary.unmappedScenarios, [
    'process_loss_during_write', 'network_interruption', 'disk_pressure',
    'worker_timeout', 'model_exhaustion', 'duplicate_events', 'stalled_tool',
  ]);
  for (const scenarioId of ['process_loss_during_write', 'network_interruption', 'disk_pressure']) {
    assert.equal(w400.mappings.some((entry) => entry.scenarioId === scenarioId), false);
  }

  const w417 = JSON.parse(readFileSync(join(REPO_ROOT, W417_EVIDENCE_FILE), 'utf8'));
  assert.equal(w417.task, 'SW-417/R05');
  assert.equal(w417.report.verdict, 'fail');
  assert.deepEqual(w417.unmappedScenariosFromW400, [
    'process_loss_during_write', 'network_interruption', 'disk_pressure',
  ]);
  assert.equal(w417.mappings.some((entry) => (
    ['process_loss_during_write', 'network_interruption', 'disk_pressure'].includes(entry.scenarioId)
  )), false);
  // w425's amendment (G-W417-5) changed the quota fixture; w417's report still
  // has 1 scenario / 8 of 31 criteria passed and verdict fail.
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.equal(w417.report.counts.criteriaPassed, 8);
  assert.equal(w417.report.counts.criteriaMissing, 23);
  const amendment = w417.amendments.find((entry) => entry.finding === 'G-W417-5');
  assert.ok(amendment);
  assert.match(amendment.task, /SW-425/);
  assert.match(amendment.summary, /model_exhaustion/);
  assert.match(amendment.summary, /Report counts: 1 scenario passed, 8 blocked, 8\/31 criteria passed/);

  // faultLab remains a pure observation gate; this validation injected faults
  // only through temp DBs, synthetic executor errors and a disposable child.
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);
  assert.equal(FAULT_LAB_CAPABILITIES.writesFilesystem, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesNetwork, false);
  assert.equal(FAULT_LAB_CAPABILITIES.spawnsProcesses, false);
  assert.equal(FAULT_LAB_CAPABILITIES.runtimeWired, false);
  assert.equal(FAULT_LAB_CAPABILITIES.persistence, false);
  assert.equal(FAULT_LAB_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);

  const evidence = JSON.parse(readFileSync(join(REPO_ROOT, EVIDENCE_FILE), 'utf8'));
  assert.equal(evidence.evidenceLabel, 'INDEPENDENT_REFERENCE_VALIDATED / FIXTURE_TESTED');
  assert.equal(evidence.report.verdict, 'fail');
  assert.equal(evidence.qualificationClaimed, false);
  assert.equal(evidence.r05PassClaimed, false);
  assert.equal(evidence.sourceEditsByValidation, 0);
});
