// V7.1 P0-05 / SW-518/P0-05/W374-O1/R05 — INDEPENDENT validation of the SW-514
// consume-once egress approval fix (W374-O1) and the recorded W374-O2 limit.
//
// VALIDATION ONLY. This file is NEW; no source/runtime/test/doc is edited.
// Subject at validation base 60bbdf46:
//   apps/local-runtime/src/egressRuntime.js
//   apps/local-runtime/src/executionBoundaryFacade.js
//   packages/shall-product/src/egressPolicy.js
//   (SW-514 fix commit 8d9f19061acd5139ea0b66b1e6dc047731a994ac;
//    pre-fix parent 139107d5c5914a062ddc7c894fad35c39a73b165)
//
// Independent harness written from the documented W374 contract, not copied
// from the w514 regression test:
//   * real createApp + fresh temp SQLite FILE through all 70 migrations +
//     temp dataDir + fixed clock + legacy local-instance owner + fake counted
//     sink / fake local model / fake execution runner;
//   * approvals and classifications are created through the real owner routes;
//   * the egress gate is driven through the ONE shared final gate
//     `v7Boundary.attemptRemote(args, countedSink)`.
//
// Covered:
//   O1  exact approval consumed at allow with id + digest + operation + channel
//       in the same persisted state as the allowed ledger entry; identical
//       replay -> deny_approval_consumed, sink exactly once; new exact approval
//       allows the next dispatch once
//   O1  wrong digest / operation / channel / classification / expired / revoked
//       attempts denied WITHOUT consuming a valid approval
//   O1  concurrent identical attempts against one fresh temp store: exactly one
//       allow (against the same SQLite file from real worker_threads
//       connections, plus Promise.all on the in-process connection) and one
//       sink call
//   O1  pure decideOutbound is read-only; consumeApproval is bound/idempotent;
//       recordOutbound consumes only with the explicit runtime opt-in
//   O1  the execution-policy approval's consume-once behaviour is unchanged
//   O2  the documented honest limit is still observed: the policy approval is
//       consumed before the egress gate denies and the next attempt needs a
//       fresh policy approval; zero provider calls on the denial
//   pre-fix sensitivity: the 139107d5 egressPolicy has no consume-once, and the
//       same runtime test fails against a temp tree carrying the two pre-fix
//       source files read with `git show`
//
// Fixture only: no network, live provider, owner data, secret, or real DB.
// Evidence output is opt-in (never written by a default focused run):
//   SHALL_W518_EGRESS_VALIDATION_EVIDENCE=<path> \
//     node --test apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { providerCliDestination, V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import * as egressPolicy from '../../../packages/shall-product/src/egressPolicy.js';
const {
  EGRESS_DECISION_CODES,
  EgressPolicyError,
  computeOperationDigest,
  consumeApproval,
  createEgressState,
  decideOutbound,
  grantApproval,
  recordOutbound,
  revokeApproval,
} = egressPolicy;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const SELF_PATH = fileURLToPath(import.meta.url);
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const DEST = providerCliDestination('codex', 'test-region');

const FIX_COMMIT = '8d9f19061acd5139ea0b66b1e6dc047731a994ac';
const PRE_FIX_COMMIT = '139107d5c5914a062ddc7c894fad35c39a73b165';
// Matches only the main runtime consume-once test when the temp-tree child runs.
const PREFIX_CHILD_TEST_NAME = 'W518-O1 runtime consume-once';
const PREFIX_CHILD_ENV = 'SHALL_W518_PREFIX_CHILD';

let opSeq = 0;

function fixedEstimate(estimatedMaxMinor) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w518-validation',
  });
}

function gitShow(commit, path) {
  return execFileSync('git', ['show', `${commit}:${path}`], {
    cwd: REPO_ROOT, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  }).toString();
}

function makeFixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w518-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic w518 fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W518 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return realpathSync(dir);
}

/* -------------------------------------------------------------------------- */
/* Shared real-app harness (fresh temp SQLite through all 70 migrations)       */
/* -------------------------------------------------------------------------- */

async function withHarness(run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w518-egress-'));
  const dbPath = join(dir, 'w518-egress.db');
  const clock = { now: BASE };
  const localCalls = [];
  const executionCalls = [];
  let runtime = null;
  try {
    runtime = createApp({ ...localAIAdmissionTestOptions(['w518-local']),
      dbPath, dataDir: dir, autoStartScheduler: false,
      v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7BoundaryFacade: true,
      v7PromptCostEstimator: fixedEstimate(60),
      v7EgressRegion: 'test-region',
      scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
      executionRunner: async (args) => {
        executionCalls.push(args);
        return { output: 'W518 controlled remote sink reached', exitCode: 0, durationMs: 1 };
      },
      codingModelCall: async (args) => {
        localCalls.push(args);
        return args.chat ? 'W518 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
      },
    });
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'all 70 real migrations applied to the temp SQLite file');

    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON error body */ }
      return { status: res.status, body: data };
    };
    const get = (path) => api('GET', path);
    const post = (path, body) => api('POST', path, body ?? {});

    const workspaceId = bootstrap.workspaceId;
    const ledger = async () => {
      const res = await get('/api/v1/v7/egress/ledger?limit=500');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const approvals = async () => {
      const res = await get('/api/v1/v7/egress/approvals');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.approvals;
    };
    const stateRaw = (key = V7_EGRESS_STATE_KEY) => db.prepare(
      'SELECT value_json FROM workforce_settings WHERE key = ?',
    ).get(key)?.value_json ?? '';

    const createProject = async ({ name = 'W518 egress validation project', repoPath } = {}) => {
      const res = await post('/api/v1/projects', {
        workspaceId, name, ...(repoPath ? { repoPath } : {}),
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project;
    };
    const setBudget = async () => {
      const res = await post('/api/v1/v7/spending/budgets', {
        path: { accountId: bootstrap.owner.id, workspaceId },
        dailyMinor: 100000, monthlyMinor: 100000,
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.budget;
    };
    const drain = async (promptId) => {
      runtime.scheduler.start();
      let row;
      for (let i = 0; i < 500; i += 1) {
        row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (row && !['queued', 'running'].includes(row.status)) break;
        await sleep(20);
      }
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      assert.ok(row, 'prompt row exists');
      return row;
    };

    return await run({
      runtime, app, db, bootstrap, clock, dir, dbPath, workspaceId,
      localCalls, executionCalls, get, post, ledger, approvals, stateRaw,
      createProject, setBudget, drain,
    });
  } finally {
    try { await runtime?.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime?.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function configureEgress(h) {
  const res = await h.post('/api/v1/v7/egress/policy', {
    localOnly: false,
    allowedDestinations: [{
      providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal',
      channels: ['dispatch', 'retry', 'telemetry'],
    }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

async function makeOperation(h, { classification = 'internal' } = {}) {
  opSeq += 1;
  const operationId = `w518-egress-op-${opSeq}`;
  const declared = await h.post('/api/v1/v7/egress/classifications', { operationId, classification });
  assert.equal(declared.status, 201, JSON.stringify(declared.body));
  const content = `W518 synthetic outbound content for ${operationId}`;
  let sinkCalls = 0;
  const attempt = (overrides = {}) => h.runtime.v7Boundary.attemptRemote({
    operationId, content, destination: DEST, channel: 'dispatch',
    sourceId: operationId, sourceKind: 'tool_output', sourceType: 'tool',
    ...overrides,
  }, async () => { sinkCalls += 1; return 'w518-sink-result'; });
  const denied = await attempt();
  assert.equal(denied.allowed, false, 'an unapproved attempt must be denied');
  assert.equal(sinkCalls, 0, 'a denied attempt must not call the sink');
  const ledger = await h.ledger();
  const entry = ledger.entries.filter((item) => item.operationId === operationId).at(-1);
  assert.ok(entry, 'the denied unapproved attempt is recorded in the egress ledger');
  return { operationId, content, attempt, calls: () => sinkCalls, entry };
}

async function grantFor(h, op, overrides = {}) {
  const res = await h.post('/api/v1/v7/egress/approvals', {
    operationDigest: op.entry.operationDigest,
    classification: op.entry.classification,
    destination: op.entry.destination,
    channels: ['dispatch'],
    basis: 'owner_explicit_authorization',
    expiresAt: iso(h.clock.now + 3600_000),
    ...overrides,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.approval;
}

/* -------------------------------------------------------------------------- */
/* 1. Runtime: consume at allow, replay deny, exactly one sink call            */
/* -------------------------------------------------------------------------- */

test('W518-O1 runtime consume-once: exact approval consumed at allow (id+digest+operation+channel), replay denied deny_approval_consumed with exactly one sink call, refreshed approval allows once', async () => {
  await withHarness(async (h) => {
    await h.setBudget();
    await h.createProject();
    await configureEgress(h);

    const op = await makeOperation(h);
    const approval = await grantFor(h, op);
    assert.equal(approval.consumedAt ?? null, null, 'a fresh approval is unconsumed');
    assert.equal(approval.operationDigest, op.entry.operationDigest);
    assert.deepEqual(approval.channels, ['dispatch']);

    const first = await op.attempt();
    assert.equal(first.allowed, true, JSON.stringify(first.decision));
    assert.equal(first.decision.approvalId, approval.id, 'the exact approval is the decision basis');
    assert.equal(first.entry.approvalId, approval.id, 'the allowed ledger entry carries the approval id');
    assert.equal(op.calls(), 1, 'the exact approval allows one sink call');

    // Capture the persisted consumption facts BEFORE the replay so this test is
    // also sensitive to a pre-fix runtime (where the replay would be allowed).
    const afterFirst = (await h.approvals()).find((item) => item.id === approval.id);
    assert.ok(afterFirst, 'approval still listed after allow');
    const persisted = JSON.parse(h.stateRaw());
    const persistedApproval = persisted.egress.approvals.find((item) => item.id === approval.id);
    const persistedAllows = persisted.egress.ledger.filter(
      (item) => item.operationId === op.operationId && item.decision === 'allow',
    );

    // Assert the replay FIRST so the pre-fix sensitivity child fails on the
    // actual consume-once behaviour (not on a missing pre-fix field shape).
    const replay = await op.attempt();
    assert.equal(replay.allowed, false, 'W518 replay must be denied deny_approval_consumed');
    assert.equal(replay.code, 'deny_approval_consumed');
    assert.equal(replay.decision.code, 'deny_approval_consumed');
    assert.equal(op.calls(), 1, 'the same approval authorizes exactly ONE sink call');

    assert.equal(persistedAllows.length, 1, 'one allowed ledger entry persisted');
    assert.equal(persistedAllows[0].approvalId, approval.id);
    assert.equal(persistedApproval.consumedAt, iso(h.clock.now),
      'the consumed mark and the allowed ledger entry are in the SAME persisted egress state');

    // Binding: id + digest + operation + channel are all recorded and stable.
    assert.equal(afterFirst.consumedAt, iso(h.clock.now), 'consumedAt is the allow-time clock');
    assert.equal(afterFirst.consumedOperationId, op.operationId);
    assert.equal(afterFirst.consumedOperationDigest, op.entry.operationDigest);
    assert.equal(afterFirst.consumedChannel, 'dispatch');
    assert.equal(first.decision.operationId, op.operationId);
    assert.equal(first.decision.operationDigest, op.entry.operationDigest);
    assert.equal(first.decision.channel, 'dispatch');

    const replayEntry = (await h.ledger()).entries
      .filter((item) => item.operationId === op.operationId).at(-1);
    assert.equal(replayEntry.decision, 'deny');
    assert.equal(replayEntry.code, 'deny_approval_consumed');
    assert.equal(replayEntry.approvalId, null, 'a consumed replay has no approval basis');
    const afterReplay = (await h.approvals()).find((item) => item.id === approval.id);
    assert.equal(afterReplay.consumedAt, iso(h.clock.now), 'the consumption time is never rewritten');
    assert.equal(afterReplay.consumedOperationDigest, op.entry.operationDigest);
    assert.equal(afterReplay.consumedChannel, 'dispatch');

    // A brand new exact approval for the same digest/channel allows once more.
    const refreshed = await grantFor(h, op);
    assert.notEqual(refreshed.id, approval.id, 'a new approval is a new id');
    assert.equal(refreshed.consumedAt, null);
    const next = await op.attempt();
    assert.equal(next.allowed, true, JSON.stringify(next.decision));
    assert.equal(next.decision.approvalId, refreshed.id);
    assert.equal(op.calls(), 2, 'a new exact approval authorizes exactly one more call');
    const nextReplay = await op.attempt();
    assert.equal(nextReplay.allowed, false);
    assert.equal(nextReplay.code, 'deny_approval_consumed');
    assert.equal(op.calls(), 2, 'the refreshed approval is single-use too');
    const refreshedAfter = (await h.approvals()).find((item) => item.id === refreshed.id);
    assert.equal(refreshedAfter.consumedAt, iso(h.clock.now));
    assert.equal(refreshedAfter.consumedOperationId, op.operationId);

    // Content-free: the synthetic payload never lands in egress state/ledger.
    assert.equal(h.stateRaw().includes(op.content), false, 'egress state stays content-free');
    for (const entry of (await h.ledger()).entries) {
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'content'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'prompt'), false);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Runtime: wrong-scope denials never consume a valid approval              */
/* -------------------------------------------------------------------------- */

test('W518-O1 wrong-scope attempts are denied without consuming a valid approval: wrong digest/operation/channel/classification/expired/revoked', async () => {
  await withHarness(async (h) => {
    await h.setBudget();
    await h.createProject();
    await configureEgress(h);

    // One valid (dispatch-bound) approval that must survive every wrong attempt.
    const valid = await makeOperation(h);
    const validApproval = await grantFor(h, valid);

    const wrongChannel = await valid.attempt({ channel: 'telemetry' });
    assert.equal(wrongChannel.allowed, false);
    assert.equal(wrongChannel.code, 'deny_approval_channel_mismatch');
    assert.equal(valid.calls(), 0, 'wrong channel never reaches the sink');

    const wrongDigest = await valid.attempt({ content: `${valid.content} (mutated bytes)` });
    assert.equal(wrongDigest.allowed, false);
    assert.equal(wrongDigest.code, 'deny_approval_digest_mismatch');
    assert.equal(valid.calls(), 0, 'wrong digest never reaches the sink');

    const other = await makeOperation(h);
    const wrongOperation = await valid.attempt({
      operationId: other.operationId, content: other.content, sourceId: other.operationId,
    });
    assert.equal(wrongOperation.allowed, false);
    assert.equal(wrongOperation.code, 'deny_approval_digest_mismatch');
    assert.equal(valid.calls(), 0, 'wrong operation never reaches the sink');

    // Classification mismatch: an approval that names a different class for the
    // same digest cannot allow and cannot be marked consumed by the attempt.
    const classOp = await makeOperation(h);
    const publicApproval = await grantFor(h, classOp, { classification: 'public' });
    const wrongClass = await classOp.attempt();
    assert.equal(wrongClass.allowed, false);
    assert.equal(wrongClass.code, 'deny_approval_classification_mismatch');
    assert.equal(classOp.calls(), 0, 'wrong classification never reaches the sink');
    assert.equal((await h.approvals()).find((a) => a.id === publicApproval.id).consumedAt, null,
      'a classification-mismatched attempt never consumes its approval');

    const validAfterMismatches = (await h.approvals()).find((a) => a.id === validApproval.id);
    assert.equal(validAfterMismatches.consumedAt, null,
      'wrong channel/digest/operation attempts never consume the valid approval');

    // Expired: a telemetry-only approval past its expiry denies with
    // deny_approval_expired while the still-valid dispatch approval is untouched.
    const expiredOp = await makeOperation(h);
    const expiredValid = await grantFor(h, expiredOp); // dispatch, still valid
    const expiring = await grantFor(h, expiredOp, {
      channels: ['telemetry'], expiresAt: iso(h.clock.now + 1000),
    });
    h.clock.now += 2000;
    const expiredAttempt = await expiredOp.attempt({ channel: 'telemetry' });
    assert.equal(expiredAttempt.allowed, false);
    assert.equal(expiredAttempt.code, 'deny_approval_expired');
    assert.equal(expiredOp.calls(), 0, 'an expired approval never reaches the sink');
    const approvalsAfterExpiry = await h.approvals();
    assert.equal(approvalsAfterExpiry.find((a) => a.id === expiring.id).consumedAt, null);
    assert.equal(approvalsAfterExpiry.find((a) => a.id === expiredValid.id).consumedAt, null,
      'the valid dispatch approval survives the expired-attempt denial');
    const afterExpiry = await expiredOp.attempt(); // dispatch channel uses the valid approval
    assert.equal(afterExpiry.allowed, true, JSON.stringify(afterExpiry.decision));
    assert.equal(afterExpiry.decision.approvalId, expiredValid.id);
    assert.equal(expiredOp.calls(), 1, 'the untouched valid approval still allows exactly once');
    const expiryReplay = await expiredOp.attempt();
    assert.equal(expiryReplay.allowed, false);
    assert.equal(expiryReplay.code, 'deny_approval_consumed');
    assert.equal(expiredOp.calls(), 1);

    // Revoked: a telemetry-only revoked approval denies with
    // deny_approval_revoked while the still-valid dispatch approval is untouched.
    const revokedOp = await makeOperation(h);
    const revokedValid = await grantFor(h, revokedOp);
    const toRevoke = await grantFor(h, revokedOp, { channels: ['telemetry'] });
    const revoked = await h.post(`/api/v1/v7/egress/approvals/${toRevoke.id}/revoke`, { reason: 'w518-revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const revokedAttempt = await revokedOp.attempt({ channel: 'telemetry' });
    assert.equal(revokedAttempt.allowed, false);
    assert.equal(revokedAttempt.code, 'deny_approval_revoked');
    assert.equal(revokedOp.calls(), 0, 'a revoked approval never reaches the sink');
    const approvalsAfterRevoke = await h.approvals();
    assert.equal(approvalsAfterRevoke.find((a) => a.id === revokedValid.id).consumedAt, null,
      'the valid dispatch approval survives the revoked-attempt denial');
    const afterRevoke = await revokedOp.attempt();
    assert.equal(afterRevoke.allowed, true, JSON.stringify(afterRevoke.decision));
    assert.equal(afterRevoke.decision.approvalId, revokedValid.id);
    assert.equal(revokedOp.calls(), 1, 'the untouched valid approval still allows exactly once');
    const revokeReplay = await revokedOp.attempt();
    assert.equal(revokeReplay.allowed, false);
    assert.equal(revokeReplay.code, 'deny_approval_consumed');
    assert.equal(revokedOp.calls(), 1);

    // Finally the original valid approval is still unconsumed and allows once.
    const validAttempt = await valid.attempt();
    assert.equal(validAttempt.allowed, true, JSON.stringify(validAttempt.decision));
    assert.equal(validAttempt.decision.approvalId, validApproval.id);
    assert.equal(valid.calls(), 1);
    const validReplay = await valid.attempt();
    assert.equal(validReplay.allowed, false);
    assert.equal(validReplay.code, 'deny_approval_consumed');
    assert.equal(valid.calls(), 1);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Concurrency: Promise.all and real separate SQLite connections            */
/* -------------------------------------------------------------------------- */

const CONCURRENT_WORKER_CODE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const { DatabaseSync } = require('node:sqlite');",
  '(async () => {',
  '  let db = null;',
  '  let sinkCalls = 0;',
  '  try {',
  '    const mod = await import(workerData.moduleUrl);',
  '    db = new DatabaseSync(workerData.dbPath);',
  "    db.exec('PRAGMA busy_timeout = 10000;');",
  '    const runtime = mod.createV7EgressRuntime({ db, now: () => workerData.now, enabled: true, region: workerData.region });',
  '    const barrier = new Int32Array(workerData.sab);',
  '    Atomics.add(barrier, 0, 1); Atomics.notify(barrier, 0);',
  '    while (Atomics.load(barrier, 1) === 0) Atomics.wait(barrier, 1, 0, 10000);',
  '    const result = await runtime.attemptRemote(workerData.args, async () => {',
  '      sinkCalls += 1;',
  '      await new Promise((resolve) => setTimeout(resolve, 15));',
  "      return 'w518-worker-sink';",
  '    });',
  '    parentPort.postMessage({ allowed: result.allowed === true, code: result.code ?? result.decision?.code ?? null, sinkCalls, approvalId: result.decision?.approvalId ?? null });',
  '  } catch (error) {',
  '    parentPort.postMessage({ error: String((error && error.stack) || error), sinkCalls });',
  '  } finally {',
  '    try { if (db) db.close(); } catch {}',
  '  }',
  '})();',
].join('\n');

function runConcurrentWorker(workerData) {
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(CONCURRENT_WORKER_CODE, { eval: true, workerData });
    let message = null;
    worker.on('message', (value) => { message = value; });
    worker.on('error', rejectPromise);
    worker.on('exit', (code) => {
      if (code === 0 && message) resolvePromise(message);
      else rejectPromise(new Error(`worker exit=${code} message=${JSON.stringify(message)}`));
    });
  });
}

test('W518-O1 concurrency on one fresh temp store: identical attempts get exactly one allow and one sink call (Promise.all, then 6 separate SQLite connections)', async () => {
  await withHarness(async (h) => {
    await h.setBudget();
    await h.createProject();
    await configureEgress(h);

    // (a) in-process Promise.all over the shared final gate.
    {
      const op = await makeOperation(h);
      await grantFor(h, op);
      const results = await Promise.all(Array.from({ length: 6 }, () => op.attempt()));
      const allowed = results.filter((r) => r.allowed === true);
      const denied = results.filter((r) => r.allowed === false);
      assert.equal(allowed.length, 1,
        `Promise.all must allow exactly once: ${JSON.stringify(results.map((r) => ({ allowed: r.allowed, code: r.code })))}`);
      assert.equal(denied.length, 5);
      for (const result of denied) assert.equal(result.code, 'deny_approval_consumed');
      assert.equal(op.calls(), 1, 'Promise.all concurrent attempts call the sink exactly once');
    }

    // (b) real concurrency against the same fresh SQLite file from separate
    // worker_threads connections (each with its own DatabaseSync). A barrier
    // releases them at the same instant; SQLite's BEGIN IMMEDIATE serializes.
    const op = await makeOperation(h);
    const approval = await grantFor(h, op);
    const N = 6;
    const sab = new SharedArrayBuffer(8);
    const barrier = new Int32Array(sab);
    const moduleUrl = pathToFileURL(join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'egressRuntime.js')).href;
    const args = {
      operationId: op.operationId, content: op.content, destination: DEST, channel: 'dispatch',
      sourceId: op.operationId, sourceKind: 'tool_output', sourceType: 'tool',
    };
    const workers = [];
    for (let i = 0; i < N; i += 1) {
      workers.push(runConcurrentWorker({
        dbPath: h.dbPath, now: h.clock.now, region: 'test-region', moduleUrl, sab, args,
      }));
    }
    const deadline = Date.now() + 30000;
    while (Atomics.load(barrier, 0) < N) {
      if (Date.now() > deadline) throw new Error(`workers did not reach the barrier: ${Atomics.load(barrier, 0)}/${N}`);
      await sleep(5);
    }
    Atomics.store(barrier, 1, 1);
    Atomics.notify(barrier, 1, N);
    const results = await Promise.all(workers);

    assert.equal(results.filter((r) => r.error).length, 0, JSON.stringify(results));
    const allowed = results.filter((r) => r.allowed === true);
    const denied = results.filter((r) => r.allowed === false);
    assert.equal(allowed.length, 1,
      `separate-connection concurrency must allow exactly once: ${JSON.stringify(results)}`);
    assert.equal(denied.length, N - 1);
    for (const result of denied) {
      assert.equal(result.code, 'deny_approval_consumed', JSON.stringify(result));
      assert.equal(result.sinkCalls, 0, 'a losing concurrent attempt never calls its sink');
    }
    assert.equal(results.reduce((sum, r) => sum + r.sinkCalls, 0), 1,
      'all separate connections together call the sink exactly once');

    const after = (await h.approvals()).find((a) => a.id === approval.id);
    assert.equal(after.consumedAt, iso(h.clock.now), 'the winner consumed the one approval');
    assert.equal(after.consumedOperationId, op.operationId);
    assert.equal(after.consumedOperationDigest, op.entry.operationDigest);
    assert.equal(after.consumedChannel, 'dispatch');
    const ledger = await h.ledger();
    assert.equal(ledger.entries.filter((e) => e.operationId === op.operationId && e.decision === 'allow').length, 1,
      'exactly one allowed ledger entry exists for the concurrent operation');
    assert.equal(ledger.entries.filter((e) => e.operationId === op.operationId && e.code === 'deny_approval_consumed').length, N - 1,
      'each losing connection recorded deny_approval_consumed');
  });
});

/* -------------------------------------------------------------------------- */
/* 3b. Savepoint branch: allow/consume inside a caller transaction             */
/* -------------------------------------------------------------------------- */

test('W518-O1 savepoint: attemptRemote inside an open caller transaction consumes at allow and the replay is denied after the caller commits', async () => {
  await withHarness(async (h) => {
    await h.setBudget();
    await h.createProject();
    await configureEgress(h);

    const op = await makeOperation(h);
    const approval = await grantFor(h, op);
    h.db.exec('BEGIN IMMEDIATE');
    try {
      assert.equal(h.db.isTransaction, true);
      const inTx = await op.attempt();
      assert.equal(inTx.allowed, true, JSON.stringify(inTx.decision ?? inTx));
      assert.equal(inTx.decision.approvalId, approval.id);
      assert.equal(op.calls(), 1);
      assert.equal(h.db.isTransaction, true, 'the egress savepoint must not commit the caller transaction');
      h.db.exec('COMMIT');
    } catch (error) {
      try { h.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }

    const replay = await op.attempt();
    assert.equal(replay.allowed, false);
    assert.equal(replay.code, 'deny_approval_consumed');
    assert.equal(op.calls(), 1, 'the transaction-scoped allow still consumes exactly once');
    const after = (await h.approvals()).find((item) => item.id === approval.id);
    assert.equal(after.consumedAt, iso(h.clock.now));
    assert.equal(after.consumedOperationId, op.operationId);
    assert.equal(after.consumedOperationDigest, op.entry.operationDigest);
    assert.equal(after.consumedChannel, 'dispatch');
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Pure decision stays non-mutating; consume binding/idempotence           */
/* -------------------------------------------------------------------------- */

function pureFixture() {
  const now = iso(BASE);
  const destination = { id: 'w518-remote', locality: 'remote', providerId: 'provider-alpha', region: 'eu-west-1' };
  const content = 'W518 pure-library synthetic content';
  const operationId = 'w518-pure-op';
  const digest = computeOperationDigest({ operationId, classification: 'internal', content });
  const operation = { id: operationId, digest, classification: 'internal', content };
  const policy = {
    localOnly: false,
    allowedDestinations: [{
      id: destination.id, providerId: destination.providerId, region: destination.region,
      maxClassification: 'internal', channels: ['dispatch', 'telemetry'],
    }],
  };
  const request = { now, destination, operation, policy, channel: 'dispatch' };
  const input = {
    now,
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: digest,
    classification: 'internal',
    destination,
    channels: ['dispatch', 'telemetry'],
    expiresAt: iso(BASE + 60_000),
  };
  const granted = grantApproval(createEgressState(), input);
  return { now, destination, content, operationId, digest, operation, policy, request, input, approvalId: granted.approval.id, state: granted.state };
}

function expectPolicyError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EgressPolicyError, 'EgressPolicyError expected');
    assert.equal(error.code, code);
    return true;
  });
}

test('W518-O1 pure decideOutbound is read-only/repeatable, consumeApproval is bound+idempotent, and recordOutbound consumes only with the explicit runtime opt-in', () => {
  const f = pureFixture();
  const stateBefore = JSON.stringify(f.state);
  const requestBefore = JSON.stringify(f.request);

  // decideOutbound is a pure read: repeated decisions both allow and nothing
  // in state (or the request) changes; the approval is not consumed by a read.
  for (let i = 0; i < 3; i += 1) {
    const decision = decideOutbound(f.state, f.request);
    assert.equal(decision.allowed, true, JSON.stringify(decision));
    assert.equal(decision.approvalId, f.approvalId);
    assert.equal(decision.code, 'allow_remote_with_basis');
    assert.ok(Object.isFrozen(decision));
  }
  assert.equal(JSON.stringify(f.state), stateBefore, 'decideOutbound does not mutate the egress state');
  assert.equal(JSON.stringify(f.request), requestBefore, 'decideOutbound does not mutate its request');
  assert.equal(f.state.approvals[0].consumedAt, null, 'a pure decision is NOT a consumption');

  // The runtime opt-in consumes exactly the selected approval in the same
  // returned state that carries the allowed ledger entry.
  const recorded = recordOutbound(f.state, { ...f.request, consumeApproval: true });
  assert.equal(recorded.decision.allowed, true);
  assert.equal(recorded.decision.approvalId, f.approvalId);
  assert.equal(recorded.state.approvals[0].consumedAt, f.now);
  assert.equal(recorded.state.approvals[0].consumedOperationId, f.operationId);
  assert.equal(recorded.state.approvals[0].consumedOperationDigest, f.digest);
  assert.equal(recorded.state.approvals[0].consumedChannel, 'dispatch');
  assert.equal(recorded.state.ledger.length, 1);
  assert.equal(recorded.state.ledger[0].approvalId, f.approvalId);
  assert.equal(recorded.state.ledger[0].decision, 'allow');
  assert.equal(f.state.approvals[0].consumedAt, null, 'the input state is never mutated');

  const replay = recordOutbound(recorded.state, { ...f.request, consumeApproval: true });
  assert.equal(replay.decision.allowed, false);
  assert.equal(replay.decision.code, EGRESS_DECISION_CODES.DENY_APPROVAL_CONSUMED);
  assert.equal(replay.state.ledger.length, 2, 'the consumed replay appends a deny ledger entry');
  assert.equal(replay.state.approvals[0].consumedAt, f.now, 'the first consumption time is never rewritten');
  const decidedAfter = decideOutbound(recorded.state, f.request);
  assert.equal(decidedAfter.allowed, false);
  assert.equal(decidedAfter.code, 'deny_approval_consumed');
  assert.equal(decidedAfter.approvalId, null);

  // Documented pure-library default stays reusable for existing callers; only
  // the runtime path opts in. This is a recorded limit, not a runtime bypass.
  const dflt = pureFixture();
  const firstDefault = recordOutbound(dflt.state, dflt.request);
  const secondDefault = recordOutbound(firstDefault.state, dflt.request);
  assert.equal(firstDefault.decision.allowed, true);
  assert.equal(secondDefault.decision.allowed, true, 'no opt-in => pure library legacy reusable semantics');
  assert.equal(secondDefault.state.approvals[0].consumedAt, null);
  assert.equal(secondDefault.state.ledger.length, 2);

  // consumeApproval rejects wrong bindings and never partially consumes.
  for (const mismatch of [
    { operationDigest: `sha256:${'e'.repeat(64)}` },
    { channel: 'fallback' },
  ]) {
    const g = pureFixture();
    const before = JSON.stringify(g.state);
    expectPolicyError(() => consumeApproval(g.state, {
      now: g.now, approvalId: g.approvalId, operationDigest: g.digest,
      operationId: g.operationId, channel: 'dispatch', ...mismatch,
    }), 'egress_policy/approval_binding_mismatch');
    assert.equal(JSON.stringify(g.state), before, 'a binding mismatch does not mutate state');
    assert.equal(g.state.approvals[0].consumedAt, null);
  }

  // Expired / revoked approvals fail closed and remain unconsumed.
  const base = pureFixture();
  const expired = grantApproval(createEgressState(), { ...base.input, expiresAt: iso(BASE + 1000) });
  expectPolicyError(() => consumeApproval(expired.state, {
    now: iso(BASE + 2000), approvalId: expired.approval.id, operationDigest: base.digest,
    operationId: base.operationId, channel: 'dispatch',
  }), 'egress_policy/approval_expired');
  assert.equal(expired.state.approvals[0].consumedAt, null);

  const revoked = revokeApproval(base.state, {
    now: base.now, approvalId: base.approvalId, revokedBy: 'owner', reason: 'w518-revoke',
  }).state;
  expectPolicyError(() => consumeApproval(revoked, {
    now: base.now, approvalId: base.approvalId, operationDigest: base.digest,
    operationId: base.operationId, channel: 'dispatch',
  }), 'egress_policy/approval_revoked');
  assert.equal(revoked.approvals[0].consumedAt, null);

  // Idempotent consume: the first marks the approved fields, the second is a
  // changed:false no-op that preserves the first consumption time.
  const consumed = consumeApproval(f.state, {
    now: f.now, approvalId: f.approvalId, operationDigest: f.digest,
    operationId: f.operationId, channel: 'dispatch',
  });
  assert.equal(consumed.changed, true);
  assert.equal(consumed.approval.consumedAt, f.now);
  assert.equal(consumed.approval.consumedOperationId, f.operationId);
  assert.equal(consumed.approval.consumedOperationDigest, f.digest);
  assert.equal(consumed.approval.consumedChannel, 'dispatch');
  const second = consumeApproval(consumed.state, {
    now: iso(BASE + 1000), approvalId: f.approvalId, operationDigest: f.digest,
    operationId: f.operationId, channel: 'dispatch',
  });
  assert.equal(second.changed, false, 'the second consume is an idempotent no-op');
  assert.equal(second.state.approvals[0].consumedAt, f.now, 'the first consumption time is preserved');

  // Documented structural limit: operationId is committed through the digest
  // (computeOperationDigest includes the operationId); consumeApproval itself
  // records consumedOperationId but does not take an independent expected
  // operationId to compare. Note for the report, not a bypass in the runtime.
  assert.equal(f.digest, computeOperationDigest({ operationId: f.operationId, classification: 'internal', content: f.content }));
});

/* -------------------------------------------------------------------------- */
/* 5. Execution-policy approval consume-once unchanged                         */
/* -------------------------------------------------------------------------- */

test('W518-O1 policy approval consume-once unchanged: one allowed local side effect, consumed replay blocked with approval_consumed, model call count stays one', async () => {
  await withHarness(async (h) => {
    await h.setBudget();
    const project = await h.createProject();
    h.db.prepare("INSERT OR REPLACE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w518_local','ollama','w518-local','W518','active')").run();
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'read', policyId: 'w518-require-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const prompt = await h.post('/api/v1/prompts', {
      projectId: project.id, promptText: 'W518 policy approval consume-once probe (local).', mode: 'ask',
    });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    assert.equal(prompt.body.executionPolicy.decision, 'requires_approval');
    assert.match(String(prompt.body.executionPolicy.operationDigest), /^sha256:[0-9a-f]{64}$/);

    const approval = await h.post('/api/v1/v7/policy/approvals', {
      promptId: prompt.body.id, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const policyApprovalId = approval.body.approval.approvalId;

    const retry = await h.post(`/api/v1/prompts/${prompt.body.id}/retry`, { projectId: project.id });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    const completed = await h.drain(prompt.body.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.localCalls.length, 1, 'the exact policy approval allows exactly one local side effect');

    const policyApprovals = await h.get('/api/v1/v7/policy/approvals');
    assert.equal(policyApprovals.status, 200, JSON.stringify(policyApprovals.body));
    assert.ok(policyApprovals.body.consumed.some((entry) => entry.approvalId === policyApprovalId),
      'the policy approval was consumed once');
    assert.ok(policyApprovals.body.approvals.find((entry) => entry.approvalId === policyApprovalId).consumedAt != null);

    // Replay the SAME immutable policy operation revision: the policy gate must
    // refuse with approval_consumed and the local side effect must not repeat.
    h.db.prepare("UPDATE prompt_runs SET status='queued', attempts=0, lease_owner=NULL, lease_expires_at=NULL, completed_at=NULL WHERE id=?")
      .run(prompt.body.id);
    const replay = await h.drain(prompt.body.id);
    assert.equal(replay.status, 'blocked');
    assert.match(String(replay.error), /approval_consumed/);
    assert.equal(h.localCalls.length, 1, 'a consumed policy approval can never authorize a second side effect');
  });
});

/* -------------------------------------------------------------------------- */
/* 6. W374-O2 honest limit remains recorded/observed                          */
/* -------------------------------------------------------------------------- */

test('W518-O2 honest limit observed and recorded: the policy approval is consumed before the egress gate denies (zero provider calls); the next attempt needs a fresh policy approval', async () => {
  const repo = makeFixtureRepo();
  try {
    await withHarness(async (h) => {
      await h.setBudget();
      const project = await h.createProject({ name: 'W518 O2 honest-limit project', repoPath: repo });
      await configureEgress(h);

      const providerAuth = h.db.prepare(
        "UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'",
      ).run();
      assert.ok(Number(providerAuth.changes) >= 1, 'codex provider row authenticated in the fixture store');

      const rule = await h.post('/api/v1/v7/policy/rules', {
        effect: 'requires_approval', workspaceId: h.workspaceId, action: 'execute', policyId: 'w518-require-execute',
      });
      assert.equal(rule.status, 201, JSON.stringify(rule.body));

      const created = await h.post('/api/v1/prompts', {
        projectId: project.id,
        promptText: 'W518 synthetic O2 honest-limit remote prompt',
        mode: 'execute',
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.status, 'waiting');
      assert.equal(created.body.executionPolicy.decision, 'requires_approval');
      const promptId = created.body.id;

      const policyApproval = await h.post('/api/v1/v7/policy/approvals', {
        promptId, expiresAt: iso(h.clock.now + 3600_000),
      });
      assert.equal(policyApproval.status, 201, JSON.stringify(policyApproval.body));
      const policyApprovalId = policyApproval.body.approval.approvalId;

      const retry1 = await h.post(`/api/v1/prompts/${promptId}/retry`, { projectId: project.id });
      assert.equal(retry1.status, 200, JSON.stringify(retry1.body));
      const policyOnly = await h.drain(promptId);
      assert.equal(policyOnly.status, 'blocked', policyOnly.error ?? '');
      assert.equal(h.executionCalls.length, 0, 'policy approval alone never calls the remote provider');

      const ledger = await h.ledger();
      const deniedEntry = ledger.entries.filter((entry) => entry.operationId === `prompt-run:${promptId}`).at(-1);
      assert.ok(deniedEntry, 'an egress ledger denial exists for the policy-approved attempt');
      assert.ok(['deny_approval_required', 'deny_approval_digest_mismatch'].includes(deniedEntry.code),
        `egress denied after policy allowed: ${deniedEntry.code}`);

      const policyAfter = await h.get('/api/v1/v7/policy/approvals');
      assert.ok(policyAfter.body.consumed.some((entry) => entry.approvalId === policyApprovalId),
        'W374-O2 limit: the policy approval is already consumed before the egress gate denies');

      // Grant the exact egress approval for the recorded operation facts. The
      // consumed policy approval still requires a FRESH policy approval next.
      const egressApproval = await h.post('/api/v1/v7/egress/approvals', {
        operationDigest: deniedEntry.operationDigest,
        classification: deniedEntry.classification,
        destination: deniedEntry.destination,
        channels: ['dispatch', 'retry'],
        basis: 'owner_explicit_authorization',
        expiresAt: iso(h.clock.now + 3600_000),
      });
      assert.equal(egressApproval.status, 201, JSON.stringify(egressApproval.body));

      const freshPolicy = await h.post('/api/v1/v7/policy/approvals', {
        promptId, expiresAt: iso(h.clock.now + 3600_000),
      });
      assert.equal(freshPolicy.status, 201, JSON.stringify(freshPolicy.body));
      assert.equal(freshPolicy.body.approval.operationRevision, 2,
        'a fresh policy approval is for the next operation revision');

      const retry2 = await h.post(`/api/v1/prompts/${promptId}/retry`, { projectId: project.id });
      assert.equal(retry2.status, 200, JSON.stringify(retry2.body));
      const allowed = await h.drain(promptId);
      assert.equal(h.executionCalls.length, 1, 'fresh policy + exact egress approval allow one remote provider run');
      assert.ok(['blocked', 'completed'].includes(allowed.status), allowed.error ?? '');

      const allowedLedger = await h.ledger();
      const allowedEntry = allowedLedger.entries.filter((entry) => entry.operationId === `prompt-run:${promptId}`).at(-1);
      assert.equal(allowedEntry.decision, 'allow');
      assert.equal(allowedEntry.approvalId, egressApproval.body.approval.id);

      const usedEgress = (await h.approvals()).find((entry) => entry.id === egressApproval.body.approval.id);
      assert.ok(usedEgress.consumedAt, 'the real provider allow consumed the egress approval at allow time');
      assert.equal(usedEgress.consumedChannel, allowedEntry.channel, 'the consumed channel matches the allowed dispatch channel');
    });
  } finally {
    try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

/* -------------------------------------------------------------------------- */
/* 7. Pre-fix sensitivity: git show the old pure egressPolicy into temp        */
/* -------------------------------------------------------------------------- */

test('W518 pre-fix sensitivity (pure): the 139107d5 egressPolicy has no consume-once; its allow is reusable after the runtime opt-in', async (t) => {
  let source;
  try { source = gitShow(PRE_FIX_COMMIT, 'packages/shall-product/src/egressPolicy.js'); }
  catch { t.skip('pre-fix egressPolicy is not available from local git history'); return; }
  assert.ok(!source.includes('consumeApproval'), 'pre-fix source predates the consumeApproval contract');
  assert.ok(!source.includes('deny_approval_consumed'), 'pre-fix source predates deny_approval_consumed');
  const dir = mkdtempSync(join(tmpdir(), 'shall-w518-prefix-policy-'));
  try {
    const file = join(dir, 'egressPolicy.pre-fix.mjs');
    writeFileSync(file, source);
    const old = await import(pathToFileURL(file).href);
    const f = pureFixture();
    // Build the state with the PRE-FIX module's own grantApproval, so the
    // approval has the pre-fix shape (no consumed fields at all).
    const oldState = old.grantApproval(old.createEgressState(), f.input).state;
    const before = JSON.stringify(oldState);
    assert.equal(old.decideOutbound(oldState, f.request).allowed, true);
    assert.equal(JSON.stringify(oldState), before, 'pre-fix decideOutbound is also a pure read');

    // The same request the fixed code treats as consume-once is reusable here:
    // opt-in flag is ignored and no consumedAt is ever recorded.
    const firstOld = old.recordOutbound(oldState, { ...f.request, consumeApproval: true });
    assert.equal(firstOld.decision.allowed, true);
    const secondOld = old.recordOutbound(firstOld.state, { ...f.request, consumeApproval: true });
    assert.equal(secondOld.decision.allowed, true,
      'pre-fix: the opt-in does not consume; a second identical allow is returned');
    assert.equal(secondOld.state.ledger.length, 2);
    assert.equal(secondOld.state.approvals[0].consumedAt, undefined,
      'pre-fix: approvals have no consumedAt field');
    t.diagnostic('pre-fix egressPolicy: same approval allowed twice; fixed code denies the replay with deny_approval_consumed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* 8. Pre-fix sensitivity: run the SAME runtime test against a temp tree       */
/* -------------------------------------------------------------------------- */

function makePreFixShadowTree() {
  // Copy the worktree (minus git metadata / worktrees) so every relative
  // import (brand, assets, ...) resolves inside the temp tree. node_modules is
  // NOT copied; it is symlinked to the main checkout for bare specifiers.
  const shadow = mkdtempSync(join(tmpdir(), 'shall-w518-prefix-tree-'));
  cpSync(REPO_ROOT, shadow, {
    recursive: true,
    filter: (src) => {
      const rel = relative(REPO_ROOT, src);
      if (!rel) return true;
      return !rel.split(sep).some((part) => part === '.git' || part === '.worktrees' || part === 'node_modules');
    },
  });
  const nodeModules = resolve(REPO_ROOT, 'node_modules');
  assert.ok(existsSync(nodeModules), 'main repo node_modules is available for the temp child');
  symlinkSync(nodeModules, join(shadow, 'node_modules'), 'dir');
  // The two source files changed by SW-514, read from the pre-fix parent.
  writeFileSync(join(shadow, 'packages', 'shall-product', 'src', 'egressPolicy.js'),
    gitShow(PRE_FIX_COMMIT, 'packages/shall-product/src/egressPolicy.js'));
  writeFileSync(join(shadow, 'apps', 'local-runtime', 'src', 'egressRuntime.js'),
    gitShow(PRE_FIX_COMMIT, 'apps/local-runtime/src/egressRuntime.js'));
  // The same NEW validation test, copied into the temp tree.
  copyFileSync(SELF_PATH, join(shadow, 'apps', 'local-runtime', 'test', basename(SELF_PATH)));
  return shadow;
}

test('W518 pre-fix sensitivity (runtime): the same consume-once test FAILS against the 139107d5 egressPolicy/egressRuntime read with git show into a temp tree', (t) => {
  if (process.env[PREFIX_CHILD_ENV] === '1') {
    t.skip('this is the temp pre-fix child run');
    return;
  }
  let shadow = null;
  try {
    shadow = makePreFixShadowTree();
    const childTestPath = join(shadow, 'apps', 'local-runtime', 'test', basename(SELF_PATH));
    const result = spawnSync(process.execPath, [
      '--test', '--test-reporter=tap', `--test-name-pattern=${PREFIX_CHILD_TEST_NAME}`, childTestPath,
    ], {
      cwd: shadow,
      // node:test sets NODE_TEST_CONTEXT in its worker; without removing it the
      // nested `node --test` refuses to run files ("called recursively").
      env: (() => {
        const env = { ...process.env, [PREFIX_CHILD_ENV]: '1' };
        delete env.NODE_TEST_CONTEXT;
        return env;
      })(),
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.notEqual(result.status, 0,
      `the consume-once test must fail on pre-fix sources\n${output.slice(-4000)}`);
    assert.match(output, /W518 replay must be denied deny_approval_consumed/,
      'the child failed on the consume-once replay assertion (not an unrelated setup error)');
    assert.ok(output.includes('W518-O1 runtime consume-once'),
      'the child really ran the targeted runtime consume-once test');
    t.diagnostic(`pre-fix child exit=${result.status}; replay allowed twice on 139107d5; temp tree removed`);
  } finally {
    if (shadow) {
      try { unlinkSync(join(shadow, 'node_modules')); } catch { /* ignore */ }
      try { rmSync(shadow, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});
