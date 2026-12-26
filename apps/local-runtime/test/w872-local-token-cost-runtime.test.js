// W872 — G3 local token/cost runtime capture, synthetic + temp-DB tests.
//
// Proves the default runPromptRun conversational and coding paths capture the
// real prompt_eval_count / eval_count returned by Ollama into resource_usage
// through OutcomeEconomicsService, that the existing token-accounting GET
// reports them as measured, and that missing counts / failures / write errors
// / retries / another project never fabricate or duplicate rows.
//
// No real model call, network or credentials: the only Ollama "server" is an
// injected in-process fetch fixture answering http://127.0.0.1:11434/api/chat.
// No full L4, no Kiorly, no pins/R01 edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { OutcomeEconomicsService } from '../../../packages/shall-product/src/outcomeEconomics.js';
import { createLocalUsageLedger } from '@shall/shall-inference';

const CHAT_URL = 'http://127.0.0.1:11434/api/chat';

// W876 G1 — W873 local-AI runtime admission is now governed by default in
// app.js. These token-capture tests exercise the ALLOWED local-model path, so
// they supply explicit, synthetic, trusted qualification evidence for the exact
// model identifiers seeded below plus a synthetic healthy device telemetry
// fixture (never real model/quality evidence, never Kiorly data). No assertion
// of this file changed.
const W876_GIB = 1024 ** 3;
const W876_TRUSTED_MODELS = [
  'qwen2.5-test:latest', 'failing-model:test', 'a-bad-model', 'b-good-model',
  'shared-local-model:test', 'retry-model:test', 'qwen3-coder:test',
];
const W876_SYNTHETIC_QUALITY = {
  schema: 'shall.localAIQualityEvidence.v1', trusted: true, issuer: 'w872-test-fixture',
  models: W876_TRUSTED_MODELS.map((id) => ({
    id, digest: 'c'.repeat(64), weightsBytes: 5 * W876_GIB, contextTokensPerSlot: 4096,
    qualifiedTaskClasses: ['repo_summary', 'docs_prep', 'review_prep', 'codegen'],
    qualifiedQualityTiers: ['low', 'standard', 'high'],
  })),
};
function w876SyntheticTelemetry({ now }) {
  return {
    id: 'device-a', architecture: 'arm64', totalMemoryBytes: 64 * W876_GIB, availableMemoryBytes: 24 * W876_GIB,
    cpuCount: 18, loadAverage1m: 0.5, thermal: 'nominal', power: { onAc: true, source: 'ac' },
    kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 }, observedAt: now,
  };
}

function boot() {
  return createApp({
    dbPath: ':memory:', autoStartScheduler: true,
    localAIQualityEvidence: W876_SYNTHETIC_QUALITY,
    localAITelemetry: w876SyntheticTelemetry,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15 },
  });
}

async function requestJson(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text };
}

async function waitForRun(db, id, statuses = ['completed', 'failed', 'blocked', 'waiting', 'cancelled'], timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let row;
  while (Date.now() < deadline) {
    row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    if (row && statuses.includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`prompt ${id} did not reach ${statuses.join('/')} (status=${row?.status}; error=${row?.error})`);
}

function seedChatModel(db, { id = 'm_chat', identifier = 'qwen2.5-test:latest' } = {}) {
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES (?, 'ollama', ?, 'active')").run(id, identifier);
}

function seedRoutedModel(db, { id = 'm_code', identifier = 'qwen3-coder:test' } = {}) {
  // Mirrors the fixture in safety.test.js: an active scored Ollama model is
  // what role routing selects for an execute-mode prompt.
  db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES (?, 'ollama', ?, 'Qwen', 'active')").run(id, identifier);
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES (?, 'verified', 'balanced_engineering', 92, 1, 1)").run(id);
}

function ollamaBody(content, input, output) {
  return {
    model: 'stub-local-model', created_at: new Date().toISOString(),
    message: { role: 'assistant', content }, done: true, done_reason: 'stop',
    ...(input === undefined ? {} : { prompt_eval_count: input }),
    ...(output === undefined ? {} : { eval_count: output }),
    total_duration: 1_000_000_000, load_duration: 100_000_000, prompt_eval_duration: 200_000_000, eval_duration: 500_000_000,
  };
}

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

// The only network seam in these tests: replace globalThis.fetch with a fixture
// for the duration of the scheduler work, then always restore it.
async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null });
    return handler(String(url), init, calls.length);
  };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}

async function createProject(app, bootstrap, name, extra = {}) {
  const res = await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name, kind: 'greenfield', ...extra } });
  assert.equal(res.status, 201, res.text);
  return res.data.project;
}

async function createPrompt(app, body) {
  const res = await requestJson(app, '/api/v1/prompts', { method: 'POST', body });
  assert.equal(res.status, 201, res.text);
  return res.data;
}

function stopRuntime(t, runtime) {
  t.after(async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  });
}

test('W872-1 default conversational runPromptRun records real Ollama counts once; token-accounting GET reports measured local tokens', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W872 Chat Capture');
  const created = await createPrompt(app, { projectId: project.id, promptText: 'Measured local question', mode: 'ask', modelId: 'm_chat' });

  let run;
  await withFetch(async (url, init, callNo) => {
    assert.equal(callNo, 1, 'exactly one local model HTTP call');
    assert.equal(url, CHAT_URL);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['content-type'], 'application/json');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'qwen2.5-test:latest');
    assert.equal(body.stream, false);
    assert.equal(body.options.num_ctx, 16384);
    assert.equal(body.options.temperature, 0.2);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[1].role, 'user');
    assert.match(body.messages[1].content, /Measured local question/);
    return jsonResponse(ollamaBody('Measured local answer.', 321, 87));
  }, async (calls) => {
    run = await waitForRun(db, created.id, ['completed', 'failed', 'waiting', 'blocked']);
    assert.equal(calls.length, 1);
  });

  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.output_text, 'Measured local answer.');
  assert.equal(run.model, 'qwen2.5-test:latest');
  assert.equal(run.attempts, 1);
  const steps = JSON.parse(run.steps_json);
  assert.equal(steps[steps.length - 1].label, 'Answered', 'the model answer stays the final step');
  assert.ok(!steps.some((s) => s.label === 'Token usage unavailable' || s.label === 'Token usage capture failed'));

  const rows = db.prepare('SELECT * FROM resource_usage WHERE project_id = ?').all(project.id);
  assert.equal(rows.length, 1, 'exactly one measured usage row for one actual inference');
  const row = rows[0];
  assert.match(row.id, /^ru_[0-9a-f]{24}$/, 'deterministic idempotent primary key');
  assert.equal(row.project_id, project.id);
  assert.equal(row.prompt_id, run.id);
  assert.equal(row.agent, 'local-conversation');
  assert.equal(row.provider, 'ollama');
  assert.equal(row.model, 'qwen2.5-test:latest');
  assert.equal(row.role, null);
  assert.equal(row.task_type, 'chat');
  assert.equal(row.cost_class, 'existing_subscription');
  assert.equal(row.amount_usd, 0);
  assert.equal(row.allocation_method, 'local_ollama_unmetered');
  assert.equal(row.tokens_input, 321);
  assert.equal(row.tokens_output, 87);
  assert.equal(row.retry_count, 0);
  assert.ok(Number.isSafeInteger(row.duration_ms) && row.duration_ms >= 0, 'real wall-clock duration_ms');
  assert.equal(typeof row.recorded_at, 'string');
  assert.equal(new Date(row.recorded_at).toISOString(), row.recorded_at);
  assert.equal(row.created_by, 'runtime:local-ollama');
  const evidence = JSON.parse(row.evidence);
  assert.equal(evidence.schema, 'shall.localModelUsage.v1');
  assert.equal(evidence.capture, 'app_recorded_provider_returned_counts');
  assert.equal(evidence.branch, 'chat');
  assert.equal(evidence.runId, run.id);
  assert.equal(evidence.attempt, 1);
  assert.equal(evidence.callOrdinal, 1);
  assert.equal(evidence.model, 'qwen2.5-test:latest');
  assert.deepEqual(evidence.providerFields, { prompt_eval_count: 321, eval_count: 87 });
  assert.equal(evidence.tokensInput, 321);
  assert.equal(evidence.tokensOutput, 87);
  assert.deepEqual(evidence.extra, { candidateIndex: 0 });
  assert.match(evidence.note, /not estimated/);

  // Existing token-accounting GET reflects the measured local row for this project.
  const ta = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${project.id}`);
  assert.equal(ta.status, 200, ta.text);
  assert.equal(ta.data.ok, true);
  const view = ta.data.view;
  assert.equal(view.source.includedRows, 1);
  assert.equal(view.recordsWithCounts, 1);
  assert.equal(view.recordsWithoutTokenCounts, 0);
  assert.deepEqual(view.provenance, { measured: 1, estimated: 0, unavailable: 0 });
  assert.equal(view.provenanceSemantics.appRecorded, true);
  assert.equal(view.provenanceSemantics.providerReported, false);
  assert.equal(view.totals.measured.records, 1);
  assert.equal(view.totals.measured.inputTokens, 321);
  assert.equal(view.totals.measured.outputTokens, 87);
  assert.equal(view.totals.measured.totalTokens, 408);
  assert.equal(view.totals.measured.cachedInputTokens, null, 'cached counts remain not recorded (null, never 0)');
  assert.equal(view.totals.measured.cacheWriteInputTokens, null);
  assert.equal(view.totals.measured.reasoningTokens, null);
  assert.equal(view.totals.estimated.records, 0);
  assert.equal(view.totals.unavailable.records, 0);
  assert.equal(view.fieldCoverage.inputTokens.recordsWithValue, 1);
  assert.equal(view.fieldCoverage.outputTokens.recordsWithValue, 1);
  assert.equal(view.fieldCoverage.cachedInputTokens.available, false);
  const providers = Object.fromEntries(view.groups.byProvider.map((b) => [b.key, b]));
  assert.equal(providers.ollama.measured.records, 1);
  assert.equal(providers.ollama.measured.totalTokens, 408);
  assert.equal(providers.ollama.estimated.records, 0);
  const models = Object.fromEntries(view.groups.byModel.map((b) => [b.key, b]));
  assert.equal(models['ollama / qwen2.5-test:latest'].measured.totalTokens, 408);
  const agents = Object.fromEntries(view.groups.byAgent.map((b) => [b.key, b]));
  assert.equal(agents['local-conversation'].measured.totalTokens, 408);
  const taskTypes = Object.fromEntries(view.groups.byTaskType.map((b) => [b.key, b]));
  assert.equal(taskTypes.chat.measured.records, 1);
  assert.ok(view.limitations.some((line) => /cachedInputTokens/, 'default limitations still disclose cached/reasoning are not recorded'));

  // The outcome-economics usage read exposes the same app-recorded row for the project.
  const usage = await requestJson(app, `/api/v1/outcome-economics/usage?projectId=${project.id}`);
  assert.equal(usage.status, 200, usage.text);
  assert.equal(usage.data.usage.length, 1);
  assert.equal(usage.data.usage[0].tokensInput, 321);
  assert.equal(usage.data.usage[0].tokensOutput, 87);
  assert.equal(usage.data.usage[0].costClass, 'existing_subscription');
  assert.equal(usage.data.usage[0].amountUsd, 0);
  assert.equal(usage.data.usage[0].createdBy, 'runtime:local-ollama');
  assert.equal(usage.data.usage[0].provider, 'ollama');
});

test('W872-2 responses without real integer counts record no row and never fabricate zero tokens', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W872 Missing Counts');
  const variants = [
    { name: 'missing-fields', response: { message: { role: 'assistant', content: 'No counts here.' }, done: true } },
    { name: 'malformed-types', response: { message: { role: 'assistant', content: 'Strings are not counts.' }, done: true, prompt_eval_count: '42', eval_count: -7 } },
    { name: 'incomplete-done-false', response: { message: { role: 'assistant', content: 'Partial stream frame.' }, done: false, prompt_eval_count: 10, eval_count: 2 } },
  ];
  const runIds = [];
  await withFetch(async () => jsonResponse(variants[runIds.length].response), async () => {
    for (const variant of variants) {
      const created = await createPrompt(app, { projectId: project.id, promptText: `Question ${variant.name}`, mode: 'ask', modelId: 'm_chat' });
      const run = await waitForRun(db, created.id, ['completed', 'failed', 'waiting', 'blocked']);
      assert.equal(run.status, 'completed', `${variant.name}: ${run.error}`);
      assert.ok(run.output_text.length > 0, `${variant.name}: content is still answered`);
      const steps = JSON.parse(run.steps_json);
      assert.ok(steps.some((s) => s.label === 'Token usage unavailable'), `${variant.name}: unavailable is explicit`);
      assert.match(steps.find((s) => s.label === 'Token usage unavailable').detail, /no integer token counts/);
      assert.equal(steps[steps.length - 1].label, 'Answered', `${variant.name}: answer remains the final step`);
      runIds.push(created.id);
    }
  });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0, 'no row (and no zero-filled row) without real counts');
  const ta = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${project.id}`);
  assert.equal(ta.status, 200);
  assert.equal(ta.data.view.source.totalRows, 0);
  assert.equal(ta.data.view.totals.measured.records, 0);
  assert.equal(ta.data.view.recordsWithCounts, 0);
  assert.ok(ta.data.view.notes.some((line) => /No provider token usage recorded/.test(line)));
});

test('W872-3 local chat HTTP failure or abort/timeout rejection records no row', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_fail', identifier: 'failing-model:test' });
  const project = await createProject(app, bootstrap, 'W872 Failures');
  let first; let second;
  await withFetch(async (url, init, callNo) => {
    if (callNo === 1) return new Response('upstream unavailable', { status: 503 });
    throw new DOMException('The operation was aborted', 'AbortError');
  }, async () => {
    const c1 = await createPrompt(app, { projectId: project.id, promptText: 'first question', mode: 'ask', modelId: 'm_fail' });
    first = await waitForRun(db, c1.id, ['failed', 'completed', 'waiting', 'blocked']);
    assert.equal(first.status, 'failed');
    assert.match(first.error, /local chat HTTP 503/);
    assert.equal(JSON.parse(first.steps_json).some((s) => s.label === 'Token usage capture failed' || s.label === 'Token usage unavailable'), false, 'a failed HTTP call never reaches usage capture');

    const c2 = await createPrompt(app, { projectId: project.id, promptText: 'second question', mode: 'ask', modelId: 'm_fail' });
    second = await waitForRun(db, c2.id, ['failed', 'completed', 'waiting', 'blocked']);
    assert.equal(second.status, 'failed');
    assert.match(second.error, /aborted/i);
    assert.equal(JSON.parse(second.steps_json).some((s) => s.label === 'Token usage capture failed' || s.label === 'Token usage unavailable'), false);
  });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
});

test('W872-4 automatic local fallback records only the actual successful inference', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_bad','ollama','a-bad-model','qualified')").run();
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_good','ollama','b-good-model','qualified')").run();
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_bad','verified','balanced_engineering',99,1,1)").run();
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_good','verified','balanced_engineering',50,1,1)").run();
  const project = await createProject(app, bootstrap, 'W872 Auto Fallback');
  let run;
  await withFetch(async (url, init, callNo) => {
    const body = JSON.parse(init.body);
    if (callNo === 1) { assert.equal(body.model, 'a-bad-model'); return new Response('model unavailable', { status: 500 }); }
    assert.equal(callNo, 2);
    assert.equal(body.model, 'b-good-model');
    return jsonResponse(ollamaBody('Fallback answered.', 77, 13));
  }, async (calls) => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Auto local question', mode: 'ask' });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'waiting', 'blocked']);
    assert.equal(calls.length, 2);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.output_text, 'Fallback answered.');
  const steps = JSON.parse(run.steps_json);
  assert.ok(steps.some((s) => s.label === 'Automatic routing fallback' && /b-good-model/.test(s.detail)));
  assert.ok(steps.some((s) => s.label === 'Model attempt failed' && /a-bad-model/.test(s.detail)));
  const rows = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ?').all(run.id);
  assert.equal(rows.length, 1, 'only the successful inference returned counts and is recorded');
  assert.equal(rows[0].model, 'b-good-model');
  assert.equal(rows[0].tokens_input, 77);
  assert.equal(rows[0].tokens_output, 13);
  assert.deepEqual(JSON.parse(rows[0].evidence).extra, { candidateIndex: 1 });
});

test('W872-5 captured local usage is attributed to the run project only (two-project isolation)', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'shared-local-model:test' });
  const projectA = await createProject(app, bootstrap, 'W872 Project A');
  const projectB = await createProject(app, bootstrap, 'W872 Project B');
  const projectC = await createProject(app, bootstrap, 'W872 Project C Empty');
  let runA; let runB;
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    const text = body.messages[1].content;
    if (/Project A question/.test(text)) return jsonResponse(ollamaBody('Answer A', 111, 22));
    if (/Project B question/.test(text)) return jsonResponse(ollamaBody('Answer B', 5, 6));
    throw new Error(`unexpected prompt text ${text}`);
  }, async () => {
    const a = await createPrompt(app, { projectId: projectA.id, promptText: 'Project A question', mode: 'ask', modelId: 'm_chat' });
    runA = await waitForRun(db, a.id, ['completed', 'failed', 'waiting', 'blocked']);
    const b = await createPrompt(app, { projectId: projectB.id, promptText: 'Project B question', mode: 'ask', modelId: 'm_chat' });
    runB = await waitForRun(db, b.id, ['completed', 'failed', 'waiting', 'blocked']);
  });
  assert.equal(runA.status, 'completed', runA.error ?? '');
  assert.equal(runB.status, 'completed', runB.error ?? '');
  const rows = db.prepare('SELECT * FROM resource_usage ORDER BY project_id').all();
  assert.equal(rows.length, 2);
  const rowA = rows.find((r) => r.project_id === projectA.id);
  const rowB = rows.find((r) => r.project_id === projectB.id);
  assert.ok(rowA && rowB);
  assert.equal(rowA.prompt_id, runA.id);
  assert.equal(rowB.prompt_id, runB.id);
  assert.deepEqual([rowA.tokens_input, rowA.tokens_output], [111, 22]);
  assert.deepEqual([rowB.tokens_input, rowB.tokens_output], [5, 6]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage WHERE project_id = ?').get(projectC.id).c, 0);

  const taA = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${projectA.id}`);
  const taB = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${projectB.id}`);
  const taC = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${projectC.id}`);
  assert.equal(taA.status, 200); assert.equal(taB.status, 200); assert.equal(taC.status, 200);
  assert.equal(taA.data.view.totals.measured.records, 1);
  assert.equal(taA.data.view.totals.measured.inputTokens, 111);
  assert.equal(taA.data.view.totals.measured.outputTokens, 22);
  assert.equal(taA.data.view.totals.measured.totalTokens, 133);
  assert.equal(taB.data.view.totals.measured.records, 1);
  assert.equal(taB.data.view.totals.measured.inputTokens, 5);
  assert.equal(taB.data.view.totals.measured.outputTokens, 6);
  assert.equal(taB.data.view.totals.measured.totalTokens, 11);
  assert.equal(taC.data.view.source.totalRows, 0);
  assert.equal(taC.data.view.totals.measured.records, 0);
  const usageA = await requestJson(app, `/api/v1/outcome-economics/usage?projectId=${projectA.id}`);
  const usageB = await requestJson(app, `/api/v1/outcome-economics/usage?projectId=${projectB.id}`);
  assert.deepEqual(usageA.data.usage.map((u) => [u.projectId, u.tokensInput, u.tokensOutput]), [[projectA.id, 111, 22]]);
  assert.deepEqual(usageB.data.usage.map((u) => [u.projectId, u.tokensInput, u.tokensOutput]), [[projectB.id, 5, 6]]);
});

test('W872-6 usage-record write failure is surfaced as a bounded step and never fails the prompt', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W872 Record Failure');
  db.exec("CREATE TRIGGER w872_block_usage BEFORE INSERT ON resource_usage BEGIN SELECT RAISE(ABORT, 'w872 simulated usage write failure'); END;");
  let run;
  await withFetch(async () => jsonResponse(ollamaBody('Answer survives capture failure.', 9, 3)), async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Capture failure question', mode: 'ask', modelId: 'm_chat' });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'waiting', 'blocked']);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.output_text, 'Answer survives capture failure.');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
  const steps = JSON.parse(run.steps_json);
  const failedStep = steps.find((s) => s.label === 'Token usage capture failed');
  assert.ok(failedStep, 'the failed capture is visible in the action log');
  assert.match(failedStep.detail, /local chat usage was not recorded/);
  assert.match(failedStep.detail, /w872 simulated usage write failure/);
  assert.ok(failedStep.detail.length <= 1000, 'bounded diagnostic detail');
  assert.equal(steps[steps.length - 1].label, 'Answered', 'prompt completion output and final step are unaffected');
});

test('W872-7 a run retried after failure records each completed inference honestly (attempt-scoped keys, no double count)', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_retry', identifier: 'retry-model:test' });
  const project = await createProject(app, bootstrap, 'W872 Retry');
  let calls = 0;
  let runId;
  await withFetch(async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(ollamaBody('', 10, 2)); // real completed inference, output rejected as empty
    return jsonResponse(ollamaBody('Second attempt answer.', 20, 4));
  }, async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Retry question', mode: 'ask', modelId: 'm_retry' });
    runId = created.id;
    const firstRun = await waitForRun(db, created.id, ['failed', 'completed', 'waiting', 'blocked']);
    assert.equal(firstRun.status, 'failed');
    assert.match(firstRun.error, /empty response/);
    assert.equal(firstRun.attempts, 1);
    // First attempt's completed inference is still real usage and stays recorded.
    assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage WHERE prompt_id = ?').get(runId).c, 1);
    await new Promise((resolve) => setTimeout(resolve, 40)); // let scheduler finalization settle
    // Simulate a durable retry claim of the same run: queued again; the scheduler increments attempts to 2.
    db.prepare("UPDATE prompt_runs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, cancel_requested = 0, error = NULL WHERE id = ?").run(runId);
    const secondRun = await waitForRun(db, runId, ['completed']);
    assert.equal(secondRun.attempts, 2);
    assert.equal(secondRun.output_text, 'Second attempt answer.');
  });
  assert.equal(calls, 2);
  const rows = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ? ORDER BY rowid ASC').all(runId);
  assert.equal(rows.length, 2, 'one row per actual completed inference across the two attempts');
  const ev1 = JSON.parse(rows[0].evidence);
  const ev2 = JSON.parse(rows[1].evidence);
  assert.equal(ev1.attempt, 1); assert.equal(ev2.attempt, 2);
  assert.equal(ev1.branch, 'chat'); assert.equal(ev2.branch, 'chat');
  assert.equal(ev1.callOrdinal, 1); assert.equal(ev2.callOrdinal, 1);
  assert.deepEqual([rows[0].tokens_input, rows[0].tokens_output], [10, 2]);
  assert.deepEqual([rows[1].tokens_input, rows[1].tokens_output], [20, 4]);
  assert.notEqual(rows[0].id, rows[1].id, 'attempt-scoped deterministic ids are distinct');
  assert.equal(rows[0].retry_count, 0);
  assert.equal(rows[1].retry_count, 0);
});

test('W872-8 replaying the identical capture key returns the existing row; conflicting facts for the key are rejected', async (t) => {
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W872 Idempotent Replay');
  let run;
  await withFetch(async () => jsonResponse(ollamaBody('Replayable answer.', 40, 8)), async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Replay question', mode: 'ask', modelId: 'm_chat' });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'waiting', 'blocked']);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  const row = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ?').get(run.id);
  assert.ok(row);
  const evidence = JSON.parse(row.evidence);
  const finishedAtMs = Date.parse(row.recorded_at);
  const replayUsage = {
    available: true, reason: 'ok', tokensInput: row.tokens_input, tokensOutput: row.tokens_output,
    promptEvalCount: evidence.providerFields.prompt_eval_count, evalCount: evidence.providerFields.eval_count,
    timingsMs: evidence.ollamaTimingsMs, startedAtMs: finishedAtMs - row.duration_ms, finishedAtMs, durationMs: row.duration_ms,
  };
  const svc = new OutcomeEconomicsService(db);
  const ledger = createLocalUsageLedger({ recordUsage: (input) => svc.recordUsage(input) });
  const input = {
    runId: run.id, projectId: project.id, attempt: 1, branch: 'chat', model: 'qwen2.5-test:latest',
    agent: 'local-conversation', role: null, taskType: 'chat', callOrdinal: 1, usage: replayUsage, extra: { candidateIndex: 0 },
  };
  const replay = ledger.capture(input);
  assert.equal(replay.recorded, true);
  assert.equal(replay.row.id, row.id, 'same key + same facts returns the existing row id');
  assert.equal(replay.row.tokensInput, 40);
  assert.equal(replay.row.tokensOutput, 8);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage WHERE prompt_id = ?').get(run.id).c, 1, 'replay does not insert a duplicate');
  // replay again, still one row
  assert.equal(ledger.capture(input).row.id, row.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage WHERE prompt_id = ?').get(run.id).c, 1);
  // same deterministic key with different usage facts must not overwrite or add a row
  const conflictKey = `local-ollama:${run.id}:attempt-1:chat:qwen2.5-test:latest:call-1`;
  assert.throws(() => svc.recordUsage({
    projectId: project.id, promptId: run.id, agent: 'local-conversation', provider: 'ollama', model: 'qwen2.5-test:latest',
    role: null, taskType: 'chat', costClass: 'existing_subscription', amountUsd: 0, allocationMethod: 'local_ollama_unmetered',
    tokensInput: 999, tokensOutput: 8, durationMs: row.duration_ms, retryCount: 0, evidence: row.evidence,
    recordedAt: row.recorded_at, createdBy: 'runtime:local-ollama', idempotencyKey: conflictKey,
  }), /different values for this idempotency key/);
  assert.equal(db.prepare('SELECT tokens_input FROM resource_usage WHERE id = ?').get(row.id).tokens_input, 40);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage WHERE prompt_id = ?').get(run.id).c, 1);
});

// ---------------------------------------------------------------------------
// Coding branch (execute mode) — real LocalCodingAgent tool loop + temp git repo
// ---------------------------------------------------------------------------
function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function fixtureRepo(label = 'w872') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `shall-${label}-`)));
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node --test' } }, null, 2));
  writeFileSync(join(dir, 'calc.js'), 'export function add(a, b) {\n  return a - b;\n}\n');
  writeFileSync(join(dir, 'test', 'calc.test.js'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../calc.js';",
    "test('adds', () => assert.equal(add(2, 3), 5));",
    '',
  ].join('\n'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@shall.local']);
  git(dir, ['config', 'user.name', 'Shall Test']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture baseline']);
  return dir;
}

test('W872-9 default local coding branch captures real token usage for every actual model turn', async (t) => {
  const repo = fixtureRepo('w872-coding');
  t.after(() => { try { rmSync(repo, { recursive: true, force: true }); } catch { /* best effort temp cleanup */ } });
  const runtime = boot(); stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedRoutedModel(db, { id: 'm_code', identifier: 'qwen3-coder:test' });
  const project = await createProject(app, bootstrap, 'W872 Coding Capture', { repoPath: repo });

  const turns = [
    { content: JSON.stringify({ tool: 'read_file', args: { path: 'calc.js' } }), input: 50, output: 10 },
    { content: JSON.stringify({ tool: 'write_file', args: { path: 'calc.js', content: 'export function add(a, b) {\n  return a + b;\n}\n' } }), input: 60, output: 12 },
    { content: JSON.stringify({ tool: 'finish', args: { summary: 'Fixed add() to return the sum.' } }), input: 70, output: 14 },
  ];
  let turn = 0; let run;
  await withFetch(async (url, init, callNo) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'qwen3-coder:test');
    assert.equal(body.stream, false);
    assert.equal(body.format, 'json');
    assert.equal(body.options.num_ctx, 16384);
    assert.equal(body.options.temperature, 0.1);
    assert.equal(body.options.num_predict, 2048);
    assert.equal(body.messages[0].role, 'system');
    const reply = turns[Math.min(turn, turns.length - 1)];
    turn += 1;
    return jsonResponse(ollamaBody(reply.content, reply.input, reply.output));
  }, async (calls) => {
    const created = await createPrompt(app, {
      projectId: project.id, mode: 'execute', role: 'backend-engineer', promptText: 'Fix add() so the failing test passes.',
      executionPolicy: { maxIterations: 5 },
    });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled'], 20000);
    assert.equal(calls.length, 3, `three actual model turns (read, write, finish): status=${run?.status} error=${run?.error} steps=${run?.steps_json}`);
  });

  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.role, 'backend-engineer');
  assert.equal(turn, 3);
  assert.match(readFileSync(join(repo, 'calc.js'), 'utf8'), /return a \+ b/, 'the real LocalCodingAgent loop ran and verified the change');
  const steps = JSON.parse(run.steps_json);
  assert.ok(steps.some((s) => s.label === 'Verified implementation'));
  assert.ok(!steps.some((s) => s.label === 'Token usage unavailable' || s.label === 'Token usage capture failed'));

  const rows = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ? ORDER BY rowid ASC').all(run.id);
  assert.equal(rows.length, 3, 'one measured row per actual model turn');
  const expected = [[50, 10], [60, 12], [70, 14]];
  rows.forEach((row, index) => {
    assert.equal(row.project_id, project.id);
    assert.equal(row.prompt_id, run.id);
    assert.equal(row.agent, 'local-coding-agent');
    assert.equal(row.provider, 'ollama');
    assert.equal(row.model, 'qwen3-coder:test');
    assert.equal(row.role, 'backend-engineer');
    assert.equal(row.task_type, 'coding');
    assert.equal(row.cost_class, 'existing_subscription');
    assert.equal(row.amount_usd, 0);
    assert.equal(row.allocation_method, 'local_ollama_unmetered');
    assert.equal(row.tokens_input, expected[index][0]);
    assert.equal(row.tokens_output, expected[index][1]);
    assert.equal(row.retry_count, 0);
    assert.equal(row.created_by, 'runtime:local-ollama');
    const evidence = JSON.parse(row.evidence);
    assert.equal(evidence.branch, 'coding');
    assert.equal(evidence.runId, run.id);
    assert.equal(evidence.attempt, 1);
    assert.equal(evidence.callOrdinal, index + 1);
    assert.deepEqual(evidence.providerFields, { prompt_eval_count: expected[index][0], eval_count: expected[index][1] });
  });
  assert.equal(new Set(rows.map((r) => r.id)).size, 3, 'distinct deterministic ids per call ordinal');

  const ta = await requestJson(app, `/api/v1/outcome-economics/token-accounting?projectId=${project.id}`);
  assert.equal(ta.status, 200);
  const view = ta.data.view;
  assert.deepEqual(view.provenance, { measured: 3, estimated: 0, unavailable: 0 });
  assert.equal(view.totals.measured.records, 3);
  assert.equal(view.totals.measured.inputTokens, 180);
  assert.equal(view.totals.measured.outputTokens, 36);
  assert.equal(view.totals.measured.totalTokens, 216);
  const agents = Object.fromEntries(view.groups.byAgent.map((b) => [b.key, b]));
  assert.equal(agents['local-coding-agent'].measured.records, 3);
  assert.equal(agents['local-coding-agent'].measured.totalTokens, 216);
  const models = Object.fromEntries(view.groups.byModel.map((b) => [b.key, b]));
  assert.equal(models['ollama / qwen3-coder:test'].measured.totalTokens, 216);
  const roles = Object.fromEntries(view.groups.byOverhead.map((b) => [b.key, b]));
  assert.equal(roles.unknown.records, 3, 'overheadKind remains honestly unknown (not inferred)');
});
