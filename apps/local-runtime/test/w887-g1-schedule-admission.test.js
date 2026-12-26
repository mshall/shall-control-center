// W887 — G1 governed local-AI admission regression coverage for prompts
// materialized by the safe schedule executor (mode 'ask' + local_model capacity).
//
// The new admission semantics being protected:
//   * governed default still fails CLOSED for a real model-backed scheduled
//     prompt without trusted qualification evidence (blocked, no model call,
//     no lease/pool state, schedule run settles instead of hanging);
//   * a scheduled prompt that runs with the W876 synthetic trusted fixture +
//     healthy telemetry is admitted through the claim-time gate, reuses the
//     same lease at the per-call chat fence, completes once and releases it;
//   * an unknown-telemetry deferral is queued through scheduled_for, keeps the
//     request waiting (no active lease), and a later retry with healthy
//     telemetry completes and clears the waiter/lease (no leak, no hang).
//
// Only in-process fixtures: temp SQLite, scripted globalThis.fetch answering
// the loopback Ollama /api/chat endpoint, synthetic trusted evidence/telemetry.
// No real model call, no network, no credentials, no spend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  localAIAdmissionTestOptions,
  syntheticLocalAIQualityEvidence,
  syntheticLocalAITelemetry,
} from './localAIAdmissionFixture.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const MODEL_ID = 'qwen2.5-sched:test';
const GIB = 1024 ** 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ollamaBody(content, input, output) {
  return {
    model: 'w887-stub-local-model', created_at: new Date().toISOString(),
    message: { role: 'assistant', content }, done: true, done_reason: 'stop',
    prompt_eval_count: input, eval_count: output,
    total_duration: 1_000_000_000, load_duration: 100_000_000, prompt_eval_duration: 200_000_000, eval_duration: 500_000_000,
  };
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null });
    return handler(String(url), init, calls.length);
  };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}

async function waitFor(predicate, label, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function makeRuntime(extraOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w887-g1-sched-'));
  const clock = { now: T('2026-01-01T08:00:00Z') };
  const runtime = createApp({
    dbPath: join(dir, 'sched.db'), dataDir: dir,
    autoStartScheduler: false, autoRunSchedules: false,
    scheduleNow: () => clock.now, scheduleLateGraceMs: 60_000,
    scheduleTickMs: 60_000, proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
      heartbeatMs: 100, monitorMs: 20,
    },
    ...extraOptions,
  });
  runtime.db.prepare(
    "INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w887_sched','ollama',?, 'Qwen', 'active')",
  ).run(MODEL_ID);
  const projectId = 'p_w887_sched';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W887 schedule admission project', 'greenfield', 'active');
  const schedule = runtime.schedules.create({
    actorId: runtime.bootstrap.owner.id, projectId,
    title: 'W887 governed schedule', instructions: 'Synthetic W887 schedule instruction.',
    timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
  });
  const manualRun = runtime.schedules.runNow({
    actorId: runtime.bootstrap.owner.id, scheduleId: schedule.id, idempotencyKey: 'w887-run-now',
  });
  return { runtime, dir, clock, projectId, schedule, manualRun };
}

async function close(ctx) {
  try { clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { await ctx.runtime.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime.proactiveScheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx.runtime.db?.close?.(); } catch { /* ignore */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

const promptRows = (ctx) => ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY rowid ASC').all(ctx.projectId);
const scheduleRun = (ctx) => ctx.runtime.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(ctx.manualRun.runId);
const stepsOf = (row) => { try { return JSON.parse(row.steps_json ?? '[]'); } catch { return []; } };

test('W887-G1 governed default: schedule-materialized local prompt without trusted quality is blocked (no model call, no lease state, schedule settles)', async () => {
  const ctx = makeRuntime();
  try {
    assert.equal(ctx.runtime.v7LocalAIAdmissionMode, 'governed');
    assert.equal(ctx.runtime.v7LocalAIQuality.configured, false);
    let fetchCalls = 0;
    await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('must not happen', 1, 1)); }, async () => {
      ctx.runtime.scheduler.start();
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.promptCreated, 1);
      const prompts = promptRows(ctx);
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0].mode, 'ask');
      const capacity = JSON.parse(prompts[0].capacity_json);
      assert.equal(capacity.type, 'local_model');
      assert.equal(capacity.modelIdentifier, MODEL_ID);
      await waitFor(() => {
        const row = ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompts[0].id);
        return row?.status === 'blocked';
      }, 'scheduled local prompt to be blocked by governed admission');
      const row = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompts[0].id);
      assert.match(row.error, /local AI admission blocked: model_qualification_unknown/);
      assert.ok(stepsOf(row).some((s) => s.label === 'Local AI admission' && /blocked: model_qualification_unknown/.test(s.detail)),
        JSON.stringify(stepsOf(row).filter((s) => s.label === 'Local AI admission')));
      await waitFor(() => {
        const run = scheduleRun(ctx);
        return run && run.status !== 'queued' && run.status !== 'claimed' && run.status !== 'running';
      }, 'schedule run to settle after the blocked prompt');
      const run = scheduleRun(ctx);
      assert.equal(run.status, 'failed', `blocked local admission must surface as a settled schedule failure, got ${run.status}`);
    });
    assert.equal(fetchCalls, 0, 'no Ollama call before trusted qualification');
    const snap = ctx.runtime.v7LocalAIAdmission.snapshot();
    assert.deepEqual(snap.counts, { waiting: 0, active: 0, completed: 0, cancelled: 0, failed: 0, deadletter: 0 },
      'a claim-time blocked run creates no pool/lease state');
  } finally { await close(ctx); }
});

test('W887-G1 trusted fixture: schedule-materialized local prompt is admitted, completes via the real chat path and releases the claim lease', async () => {
  const ctx = makeRuntime(localAIAdmissionTestOptions([MODEL_ID]));
  try {
    ctx.runtime.scheduler.start();
    let summary;
    let run;
    await withFetch(async (url, init, callNo) => {
      assert.equal(callNo, 1, 'exactly one local model HTTP call');
      assert.equal(url, 'http://127.0.0.1:11434/api/chat');
      const body = JSON.parse(init.body);
      assert.equal(body.model, MODEL_ID);
      return jsonResponse(ollamaBody('W887 trusted scheduled answer.', 210, 45));
    }, async (calls) => {
      summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.promptCreated, 1);
      assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
      const prompts = promptRows(ctx);
      assert.equal(prompts.length, 1);
      await waitFor(() => {
        const row = ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompts[0].id);
        return row?.status === 'completed';
      }, 'trusted scheduled prompt completed');
      run = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompts[0].id);
      assert.equal(calls.length, 1);
    });
    assert.equal(run.status, 'completed', run.error ?? '');
    assert.equal(run.output_text, 'W887 trusted scheduled answer.');
    const steps = stepsOf(run);
    assert.ok(steps.some((s) => s.label === 'Local AI admission' && /admitted: slot/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
    assert.ok(!steps.some((s) => s.label === 'Local AI admission' && /refused|blocked|deferred/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
    await waitFor(() => {
      const r = scheduleRun(ctx);
      return r && r.status === 'succeeded';
    }, 'schedule run succeeded');
    assert.equal(scheduleRun(ctx).status, 'succeeded');
    const usage = ctx.runtime.db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ?').all(run.id);
    assert.equal(usage.length, 1);
    assert.equal(usage[0].provider, 'ollama');
    assert.equal(usage[0].model, MODEL_ID);
    assert.equal(usage[0].agent, 'local-conversation');
    const snap = ctx.runtime.v7LocalAIAdmission.snapshot();
    assert.equal(snap.counts.active, 0, 'no active lease after completion');
    assert.equal(snap.counts.completed, 1, 'claim lease completed once (per-call fence replayed the same request)');
    assert.equal(snap.pools.length, 1);
    assert.deepEqual(snap.pools[0].activeLeases, [], 'lease released');
  } finally { await close(ctx); }
});

test('W887-G1 unknown telemetry: scheduled prompt defers via scheduled_for with no active lease, then completes once telemetry recovers (waiter/lease cleared)', async () => {
  let healthy = false;
  const telemetry = ({ now }) => {
    if (healthy) return syntheticLocalAITelemetry({ now });
    // device-a snapshot with every fact EXCEPT Kiorly (never inspected/faked):
    // the policy must defer_unknown_telemetry, not admit and not block.
    return {
      id: 'device-a', architecture: 'arm64', totalMemoryBytes: 64 * GIB, availableMemoryBytes: 24 * GIB,
      cpuCount: 18, loadAverage1m: 0.5, thermal: 'nominal', power: { onAc: true, source: 'ac' },
      observedAt: now,
    };
  };
  const ctx = makeRuntime({
    localAIQualityEvidence: syntheticLocalAIQualityEvidence([MODEL_ID]),
    localAITelemetry: telemetry,
  });
  try {
    let fetched = 0;
    await withFetch(async () => { fetched += 1; return jsonResponse(ollamaBody('W887 recovered after deferral.', 12, 7)); }, async (calls) => {
      ctx.runtime.scheduler.start();
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.promptCreated, 1);
      const prompts = promptRows(ctx);
      assert.equal(prompts.length, 1);
      await waitFor(() => {
        const row = ctx.runtime.db.prepare('SELECT status, scheduled_for, steps_json FROM prompt_runs WHERE id = ?').get(prompts[0].id);
        return row?.status === 'queued' && typeof row.scheduled_for === 'string' && row.scheduled_for.length > 0;
      }, 'deferred prompt queued with scheduled_for');
      const deferred = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompts[0].id);
      assert.ok(stepsOf(deferred).some((s) => s.label === 'Local AI admission' && /deferred: defer_unknown_telemetry/.test(s.detail) && /missing_telemetry:kiorly/.test(s.detail)),
        JSON.stringify(stepsOf(deferred).filter((s) => s.label === 'Local AI admission')));
      assert.ok(Date.parse(deferred.scheduled_for) > Date.now() - 1000, 'scheduled_for is a real retry timestamp');
      assert.equal(deferred.completed_at, null, 'deferred prompt stays queued, not terminal');
      assert.equal(fetched, 0, 'no model call while telemetry is unknown');
      let snap = ctx.runtime.v7LocalAIAdmission.snapshot();
      assert.equal(snap.counts.waiting, 1, 'waiter stays queued in the coordinator pool');
      assert.equal(snap.counts.active, 0, 'no active lease while deferred');
      assert.deepEqual(snap.pools.flatMap((p) => p.activeLeases), [], 'no active lease across pools');

      // Telemetry recovers before the bounded retry becomes due; the same
      // queued prompt must be re-claimed after scheduled_for, supersede the old
      // pending waiter, run exactly once and leave no active lease/waiting row.
      healthy = true;
      await waitFor(() => {
        const row = ctx.runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompts[0].id);
        return row?.status === 'completed';
      }, 'deferred prompt completed after telemetry recovery', 10000);
      assert.equal(calls.length, 1, 'exactly one model call after recovery');
      const completed = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompts[0].id);
      assert.equal(completed.status, 'completed', completed.error ?? '');
      assert.equal(completed.output_text, 'W887 recovered after deferral.');
      await waitFor(() => (scheduleRun(ctx)?.status === 'succeeded'), 'schedule run succeeded after recovery');
      snap = ctx.runtime.v7LocalAIAdmission.snapshot();
      assert.equal(snap.counts.waiting, 0, 'old pending waiter superseded/cleared');
      assert.equal(snap.counts.active, 0, 'no active lease after completion');
      assert.equal(snap.counts.completed, 1, 'recovered run completed its lease once');
      assert.deepEqual(snap.pools.flatMap((p) => p.activeLeases), [], 'no lease leaked by the retry');
    });
  } finally { await close(ctx); }
});
